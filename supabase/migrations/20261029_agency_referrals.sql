-- ============================================================================
-- Sensoria AAC — AGENCY REFERRALS (sekolah / terapis) + COMMISSION LEDGER
-- Companion to 20261028_discount_codes.sql, 20260913_manual_refunds.sql,
-- 20260913_admin_roles.sql and the qris-api checkout (/pay/:token).
--
-- RUN ORDER: after 20261028_discount_codes.sql and 20260913_manual_refunds.sql.
-- Idempotent — safe to re-run.
--
-- WHY A SEPARATE LEDGER FROM discount_redemptions
--   discount_redemptions answers "which promo reduced this price".
--   agency_referrals  answers "who introduced this paying customer".
--   They are deliberately NOT the same table:
--     • an agency code may be issued with the DISCOUNT TOGGLE OFF — the code
--       still has to be accepted at checkout (0 discount) and still has to
--       record attribution, so attribution cannot live behind an `is_active`
--       check;
--     • attribution is a LIFETIME fact per device ("first purchase only"),
--       while discount redemption is per order and can be released on expiry;
--     • commission survives refunds as a VOID row for audit, whereas the
--       discount counter is simply decremented.
--
-- MONEY DISCIPLINE (same doctrine as the discount migration)
--   • the browser still sends only a CODE STRING; every amount is computed
--     here from public.plans;
--   • a referral is RESERVED under a row lock before the order is created,
--     RELEASED when the order expires/fails, SETTLED when the order is paid;
--   • commission is derived from the PAID transactions row (actual money),
--     never from the order total — a refunded order can never earn;
--   • commission_amount is capped at the paid amount, so a bad rate can never
--     turn a sale into a negative-margin row;
--   • rates are SNAPSHOTTED on each commission row: changing an agency's rate
--     later cannot rewrite history.
--
-- AGENCY CODE INVARIANT
--   Every agency code is created with discount_codes.is_active = FALSE on
--   purpose. That makes the legacy promo path (discount_evaluate) reject it
--   hard, so an agency code can only ever be applied through
--   agency_reserve_referral(), which enforces first-purchase, blocklists and
--   quotas. The agency's own discount is computed by this migration from
--   agencies.discount_* and is not delegated to the promo engine.
--
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1) agencies — the appointed school / therapist partner
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agencies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'school'
    CHECK (kind IN ('school', 'therapist', 'clinic', 'other')),
  contact_name  text,
  -- Login identity for the partner dashboard (lowercase, unique per agency
  -- via agency_users). Not an admin: it can only read its own numbers.
  contact_email text NOT NULL CHECK (contact_email = lower(btrim(contact_email))),
  contact_phone text,
  city text,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused', 'terminated')),
  -- Commercial terms. Snapshot per commission; edits only affect future sales.
  commission_kind text NOT NULL DEFAULT 'percent'
    CHECK (commission_kind IN ('percent', 'amount')),
  commission_value numeric(12, 2) NOT NULL DEFAULT 10 CHECK (commission_value > 0),
  -- Days a commission stays "pending" so a refund can void it before payout.
  commission_hold_days integer NOT NULL DEFAULT 7
    CHECK (commission_hold_days BETWEEN 0 AND 90),
  min_payout numeric(12, 2) NOT NULL DEFAULT 0 CHECK (min_payout >= 0),
  -- NULL = no cap. Enforced against agency_referrals, not discount counters.
  max_referrals integer CHECK (max_referrals IS NULL OR max_referrals > 0),
  -- Discount arm — toggled from the admin dashboard, independent of the code.
  discount_enabled boolean NOT NULL DEFAULT true,
  discount_kind text NOT NULL DEFAULT 'percent'
    CHECK (discount_kind IN ('percent', 'amount')),
  discount_value numeric(12, 2) NOT NULL DEFAULT 10 CHECK (discount_value > 0),
  discount_max numeric(12, 2),
  -- Anti-abuse knobs (see §12): a device younger than this at payment time, or
  -- more than daily_review_threshold commissions in 24h, goes to 'review'
  -- instead of 'pending' — money is held, never silently approved.
  min_device_age_hours integer NOT NULL DEFAULT 0 CHECK (min_device_age_hours >= 0),
  daily_review_threshold integer NOT NULL DEFAULT 5 CHECK (daily_review_threshold > 0),
  -- Slot packs are small one-time add-ons; paying commission on them usually
  -- costs more than it buys. Off by default, deliberate opt-in per agency.
  commission_slots_packs boolean NOT NULL DEFAULT false,
  -- The permanent code row (created by trigger §3). NULL only mid-insert.
  code_id uuid UNIQUE REFERENCES public.discount_codes(id) ON DELETE RESTRICT,
  started_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz,
  note text,
  created_by_email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agencies_commission_percent CHECK (commission_kind <> 'percent' OR commission_value <= 100),
  CONSTRAINT agencies_discount_percent CHECK (discount_kind <> 'percent' OR discount_value <= 100),
  CONSTRAINT agencies_window CHECK (ends_at IS NULL OR ends_at > started_at)
);

CREATE INDEX IF NOT EXISTS idx_agencies_status ON public.agencies (status);

-- ---------------------------------------------------------------------------
-- 2) agency_users — who can log into the partner dashboard (one agency each)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agency_users (
  email text PRIMARY KEY CHECK (email = lower(btrim(email))),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'staff')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agency_users_agency ON public.agency_users (agency_id);

-- ---------------------------------------------------------------------------
-- 3) Code ownership + issuance. One code per agency, generated by the DB and
--    then IMMUTABLE (§4). The human never types or edits the code.
-- ---------------------------------------------------------------------------
ALTER TABLE public.discount_codes
  ADD COLUMN IF NOT EXISTS agency_id uuid REFERENCES public.agencies(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_discount_codes_agency
  ON public.discount_codes (agency_id)
  WHERE agency_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.agency_issue_code()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code text;
  v_tries integer := 0;
  v_id uuid;
BEGIN
  -- 'AGT-XXXXXX' is inside the checkout CODE_RE (^[A-Z0-9_-]{3,32}$) and is
  -- unguessable enough (36^6) that enumeration is not a practical attack;
  -- the real anti-leak control is the quota + first-purchase rule below.
  LOOP
    v_tries := v_tries + 1;
    v_code := 'AGT-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.discount_codes WHERE code = v_code);
    IF v_tries >= 25 THEN
      RAISE EXCEPTION 'Could not allocate a unique agency code — retry.';
    END IF;
  END LOOP;

  -- is_active is ALWAYS false: the promo engine must never apply this code.
  -- The agency's discount is computed by agency_evaluate() instead.
  -- AFTER INSERT on purpose: discount_codes.agency_id has an immediate FK to
  -- agencies(id), so the agency row MUST already exist when this runs — a
  -- BEFORE INSERT trigger would violate that FK.
  INSERT INTO public.discount_codes (
    code, kind, value, currency, min_amount, max_discount,
    max_redemptions, per_device_limit, is_active, note, agency_id
  ) VALUES (
    v_code, NEW.discount_kind, NEW.discount_value, 'IDR', 0, NEW.discount_max,
    NULL, 1, false, 'Agency referral code — applied via agency reserve path', NEW.id
  ) RETURNING id INTO v_id;

  UPDATE public.agencies
     SET code_id = v_id, updated_at = now()
   WHERE id = NEW.id;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_agency_issue_code ON public.agencies;
CREATE TRIGGER trg_agency_issue_code
  AFTER INSERT ON public.agencies
  FOR EACH ROW EXECUTE FUNCTION public.agency_issue_code();

-- Keep the code row's display/limits in sync; is_active stays false forever.
CREATE OR REPLACE FUNCTION public.agency_sync_code()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.discount_codes
     SET kind = NEW.discount_kind,
         value = NEW.discount_value,
         max_discount = NEW.discount_max,
         note = 'Agency referral code — ' || NEW.name,
         updated_at = now()
   WHERE id = NEW.code_id;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_agency_sync_code ON public.agencies;
CREATE TRIGGER trg_agency_sync_code
  AFTER UPDATE OF discount_kind, discount_value, discount_max, name ON public.agencies
  FOR EACH ROW EXECUTE FUNCTION public.agency_sync_code();

-- ---------------------------------------------------------------------------
-- 4) Code immutability — "kode otomatis, hanya bisa dinonaktifkan".
--    Deactivation = agencies.status / discount_enabled, never a code edit.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_code_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.agency_id IS NOT NULL THEN
      RAISE EXCEPTION 'Agency referral codes cannot be deleted — pause the agency instead.';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.agency_id IS NOT NULL THEN
    IF NEW.code IS DISTINCT FROM OLD.code THEN
      RAISE EXCEPTION 'Agency referral codes are permanent — the code text cannot be edited.';
    END IF;
    IF NEW.agency_id IS DISTINCT FROM OLD.agency_id THEN
      RAISE EXCEPTION 'An agency code cannot be re-assigned to another agency.';
    END IF;
    IF NEW.per_device_limit <> 1 THEN
      RAISE EXCEPTION 'Agency codes are one redemption per device, permanently.';
    END IF;
    IF NEW.is_active THEN
      RAISE EXCEPTION 'Agency codes must stay inactive in the promo engine — use the agency record.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_agency_code_guard ON public.discount_codes;
CREATE TRIGGER trg_agency_code_guard
  BEFORE UPDATE OR DELETE ON public.discount_codes
  FOR EACH ROW EXECUTE FUNCTION public.agency_code_guard();

-- ---------------------------------------------------------------------------
-- 5) agency_referrals — attribution ("who introduced this device"), recorded
--    at checkout time, independent of the discount ledger.
--
--    status: reserved (order pending) → settled (paid) | released (expired)
--            void (refunded before it ever counted)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agency_referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE RESTRICT,
  code_id uuid NOT NULL REFERENCES public.discount_codes(id) ON DELETE RESTRICT,
  -- One claim per order, ever. Replays are no-ops.
  transaction_ref text NOT NULL UNIQUE,
  child_device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  plan_id uuid REFERENCES public.plans(id) ON DELETE SET NULL,
  original_amount numeric(12, 2) NOT NULL CHECK (original_amount >= 0),
  discount_amount numeric(12, 2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  final_amount numeric(12, 2) NOT NULL CHECK (final_amount >= 0),
  status text NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'settled', 'released', 'void')),
  settled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agency_referrals_agency
  ON public.agency_referrals (agency_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agency_referrals_device
  ON public.agency_referrals (child_device_id);

-- THE first-purchase rule at DB level: a device can hold at most ONE live
-- referral, across ALL agencies. Expired/released rows free the slot again;
-- settled rows never do.
CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_referrals_device_live
  ON public.agency_referrals (child_device_id)
  WHERE status IN ('reserved', 'settled');

-- ---------------------------------------------------------------------------
-- 6) agency_device_blocks — hard blocklist (self-referral, fraud, chargeback).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agency_device_blocks (
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  child_device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  reason text NOT NULL DEFAULT 'self_referral',
  created_by_email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agency_id, child_device_id)
);

-- ---------------------------------------------------------------------------
-- 7) agency_evaluate — the ONLY place an agency discount is computed, and the
--    ONLY place first-purchase eligibility is decided.
--
--    Reasons: INVALID | AGENCY_INACTIVE | NOT_STARTED | EXPIRED | PLAN |
--             CURRENCY | SELF_REFERRAL | NOT_FIRST_PURCHASE | DEVICE_LIMIT |
--             EXHAUSTED
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_evaluate(
  p_code text,
  p_plan_id uuid,
  p_device_id uuid,
  p_lock boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_norm text := upper(btrim(coalesce(p_code, '')));
  v_agency public.agencies;
  v_code public.discount_codes;
  v_plan public.plans;
  v_used integer;
  v_live integer;
  v_disc numeric(12, 2);
  v_final numeric(12, 2);
BEGIN
  IF v_norm = '' OR v_norm !~ '^[A-Z0-9_-]{3,32}$' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'INVALID');
  END IF;

  SELECT * INTO v_code FROM public.discount_codes WHERE code = v_norm;
  IF NOT FOUND OR v_code.agency_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'INVALID');
  END IF;

  IF p_lock THEN
    SELECT * INTO v_agency FROM public.agencies WHERE id = v_code.agency_id FOR UPDATE;
  ELSE
    SELECT * INTO v_agency FROM public.agencies WHERE id = v_code.agency_id;
  END IF;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'INVALID');
  END IF;

  IF v_agency.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'AGENCY_INACTIVE');
  END IF;
  IF v_agency.started_at > now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'NOT_STARTED');
  END IF;
  IF v_agency.ends_at IS NOT NULL AND v_agency.ends_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'EXPIRED');
  END IF;

  SELECT * INTO v_plan FROM public.plans WHERE id = p_plan_id AND is_active;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'PLAN');
  END IF;
  IF v_code.currency <> coalesce(v_plan.currency, 'IDR') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'CURRENCY');
  END IF;

  -- (a) Blocklist — the agency's own devices, fraud cases, chargebacks.
  IF p_device_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.agency_device_blocks b
     WHERE b.agency_id = v_agency.id
       AND b.child_device_id = p_device_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'SELF_REFERRAL');
  END IF;

  -- (b) The customer's phone is the agency's own contact number → the agency
  --     is buying for itself. Best-effort (child_devices only covers parents),
  --     so it is an extra gate on top of the blocklist, not the only one.
  --     Compared on the last 9 digits so '+62 812…' and '0812…' still match;
  --     the agency phone is kept out of the agency's own dashboard, but it is
  --     the same number an admin already holds on the contract.
  IF p_device_id IS NOT NULL
     AND length(regexp_replace(coalesce(v_agency.contact_phone, ''), '\D', '', 'g')) >= 9
     AND EXISTS (
       SELECT 1
         FROM public.family_links fl
         JOIN public.child_devices cd ON cd.parent_device_id = fl.parent_device_id
        WHERE fl.child_device_id = p_device_id
          AND length(regexp_replace(coalesce(cd.parent_phone, ''), '\D', '', 'g')) >= 9
          AND right(regexp_replace(coalesce(cd.parent_phone, ''), '\D', '', 'g'), 9)
              = right(regexp_replace(v_agency.contact_phone, '\D', '', 'g'), 9)
     ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'SELF_REFERRAL');
  END IF;

  -- (c) FIRST PURCHASE ONLY. If this device has EVER paid us anything
  --     (with or without a code), no agency can claim it.
  IF p_device_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.transactions t
     WHERE t.child_device_id = p_device_id
       AND t.status = 'paid'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'NOT_FIRST_PURCHASE');
  END IF;

  -- (d) One live referral per device, across agencies. The unique index is
  --     the backstop; this read produces the friendly reason.
  IF p_device_id IS NOT NULL THEN
    SELECT count(*) INTO v_live
      FROM public.agency_referrals r
     WHERE r.child_device_id = p_device_id
       AND r.status IN ('reserved', 'settled');
    IF v_live > 0 THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'DEVICE_LIMIT');
    END IF;
  END IF;

  -- (e) Agency quota (code leak control): counts claims, not discount counter.
  IF v_agency.max_referrals IS NOT NULL THEN
    SELECT count(*) INTO v_used
      FROM public.agency_referrals r
     WHERE r.agency_id = v_agency.id
       AND r.status IN ('reserved', 'settled');
    IF v_used >= v_agency.max_referrals THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'EXHAUSTED');
    END IF;
  END IF;

  -- Discount arm — recomputed from the agency row every time, never trusted
  -- from the browser. Toggle off → 0 discount, attribution still valid.
  IF v_agency.discount_enabled THEN
    IF v_agency.discount_kind = 'percent' THEN
      v_disc := round(v_plan.price * v_agency.discount_value / 100.0, 2);
    ELSE
      v_disc := v_agency.discount_value;
    END IF;
    IF v_agency.discount_max IS NOT NULL THEN
      v_disc := least(v_disc, v_agency.discount_max);
    END IF;
    v_disc := least(v_disc, v_plan.price);
  ELSE
    v_disc := 0;
  END IF;

  v_final := v_plan.price - v_disc;
  IF v_final < 1 THEN
    v_final := 1;
    v_disc := greatest(v_plan.price - 1, 0);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'reason', NULL,
    'agency_id', v_agency.id,
    'agency_name', v_agency.name,
    'code_id', v_code.id,
    'code', v_code.code,
    'original_amount', v_plan.price,
    'discount_amount', v_disc,
    'final_amount', v_final,
    'discount_enabled', v_agency.discount_enabled
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 8) agency_reserve_referral — validate under lock, record the claim.
--    Called BEFORE the order row exists, with the ref it will carry.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_reserve_referral(
  p_code text,
  p_transaction_ref text,
  p_plan_id uuid,
  p_device_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v jsonb;
BEGIN
  IF p_transaction_ref IS NULL OR btrim(p_transaction_ref) = '' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'INVALID_REF');
  END IF;
  IF p_device_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'INVALID');
  END IF;

  v := public.agency_evaluate(p_code, p_plan_id, p_device_id, true);
  IF NOT coalesce((v->>'ok')::boolean, false) THEN
    RETURN v;
  END IF;

  BEGIN
    INSERT INTO public.agency_referrals (
      agency_id, code_id, transaction_ref, child_device_id, plan_id,
      original_amount, discount_amount, final_amount, status
    ) VALUES (
      (v->>'agency_id')::uuid,
      (v->>'code_id')::uuid,
      p_transaction_ref,
      p_device_id,
      p_plan_id,
      (v->>'original_amount')::numeric,
      (v->>'discount_amount')::numeric,
      (v->>'final_amount')::numeric,
      'reserved'
    );
  EXCEPTION WHEN unique_violation THEN
    -- The unique index is the authority on "one live claim per device": it
    -- holds even when two checkouts race past the read in agency_evaluate.
    RETURN jsonb_build_object('ok', false, 'reason', 'DEVICE_LIMIT');
  END;

  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_release_referral(p_transaction_ref text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.agency_referrals
     SET status = 'released', updated_at = now()
   WHERE transaction_ref = p_transaction_ref
     AND status = 'reserved';
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_settle_referral(p_transaction_ref text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.agency_referrals
     SET status = 'settled', settled_at = now(), updated_at = now()
   WHERE transaction_ref = p_transaction_ref
     AND status = 'reserved';
  RETURN FOUND;
END;
$$;

-- ---------------------------------------------------------------------------
-- 9) Commission payouts + ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agency_commission_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE RESTRICT,
  period_start date NOT NULL,
  period_end date NOT NULL,
  amount numeric(12, 2) NOT NULL CHECK (amount > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'paid', 'cancelled')),
  method text,
  reference text,
  paid_at timestamptz,
  note text,
  created_by_email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payout_period CHECK (period_end >= period_start)
);

CREATE INDEX IF NOT EXISTS idx_agency_payouts_agency
  ON public.agency_commission_payouts (agency_id, status);

CREATE TABLE IF NOT EXISTS public.agency_commissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE RESTRICT,
  referral_id uuid UNIQUE REFERENCES public.agency_referrals(id) ON DELETE SET NULL,
  -- One commission per order, ever.
  transaction_ref text NOT NULL UNIQUE,
  -- Device link is kept for the first-purchase guarantee, but the row must
  -- survive device cleanup, so it is SET NULL and the amount is snapshotted.
  child_device_id uuid REFERENCES public.devices(id) ON DELETE SET NULL,
  plan_id uuid REFERENCES public.plans(id) ON DELETE SET NULL,
  gross_amount numeric(12, 2) NOT NULL CHECK (gross_amount >= 0),
  discount_amount numeric(12, 2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  -- What the customer actually paid: the commission base.
  paid_amount numeric(12, 2) NOT NULL CHECK (paid_amount >= 0),
  -- Snapshot of the rate at settlement time — history is immutable.
  commission_kind text NOT NULL CHECK (commission_kind IN ('percent', 'amount')),
  commission_value numeric(12, 2) NOT NULL CHECK (commission_value > 0),
  commission_amount numeric(12, 2) NOT NULL CHECK (commission_amount >= 0),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'eligible', 'paid', 'void', 'review')),
  risk_flags text[] NOT NULL DEFAULT '{}',
  hold_until timestamptz NOT NULL DEFAULT now(),
  payout_id uuid REFERENCES public.agency_commission_payouts(id) ON DELETE SET NULL,
  paid_at timestamptz,
  void_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- A rate bug can never exceed what the customer paid.
  CONSTRAINT commission_not_above_paid CHECK (commission_amount <= paid_amount)
);

CREATE INDEX IF NOT EXISTS idx_agency_commissions_agency
  ON public.agency_commissions (agency_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agency_commissions_payout
  ON public.agency_commissions (payout_id);

-- First purchase ONLY, at ledger level: a device can be paid commission once.
-- A voided row (refund) releases the slot for a genuine later purchase.
CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_commissions_device
  ON public.agency_commissions (child_device_id)
  WHERE child_device_id IS NOT NULL AND status <> 'void';

-- Commission amounts are frozen once they leave 'pending'/'review'.
CREATE OR REPLACE FUNCTION public.agency_commission_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('eligible', 'paid') THEN
      RAISE EXCEPTION 'Settled commissions cannot be deleted — void them instead.';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status IN ('eligible', 'paid')
     AND (NEW.commission_amount IS DISTINCT FROM OLD.commission_amount
          OR NEW.paid_amount IS DISTINCT FROM OLD.paid_amount
          OR NEW.agency_id IS DISTINCT FROM OLD.agency_id) THEN
    RAISE EXCEPTION 'Commission amount is frozen once eligible/paid.';
  END IF;

  IF NEW.status = 'paid' AND (NEW.payout_id IS NULL OR NEW.paid_at IS NULL) THEN
    RAISE EXCEPTION 'A commission can only be paid through a payout row.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_agency_commission_guard ON public.agency_commissions;
CREATE TRIGGER trg_agency_commission_guard
  BEFORE UPDATE OR DELETE ON public.agency_commissions
  FOR EACH ROW EXECUTE FUNCTION public.agency_commission_guard();

-- ---------------------------------------------------------------------------
-- 10) Referral lifecycle follows the order, exactly like the discount trigger
--     already does — every settlement path stays correct without changes.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_on_order_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'paid' THEN
      PERFORM public.agency_settle_referral(NEW.transaction_ref);
    ELSIF NEW.status IN ('expired', 'failed') THEN
      PERFORM public.agency_release_referral(NEW.transaction_ref);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_agency_on_order_status ON public.qris_orders;
CREATE TRIGGER trg_agency_on_order_status
  AFTER UPDATE OF status ON public.qris_orders
  FOR EACH ROW EXECUTE FUNCTION public.agency_on_order_status();

-- ---------------------------------------------------------------------------
-- 11) Commission creation is driven by the MONEY LEDGER (transactions), not by
--     the order: it books only what was actually received.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_on_transaction()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ref public.agency_referrals;
  v_agency public.agencies;
  v_amount numeric(12, 2);
  v_base numeric(12, 2);
  v_flags text[] := '{}';
  v_recent integer;
  v_device_age_hours numeric;
BEGIN
  -- Refund → claw the commission back before it is ever paid out. The claim
  -- itself is voided too: a refunded sale is not a completed first purchase,
  -- so the same device may legitimately be re-attributed later. Voiding the
  -- referral frees the uq_agency_referrals_device_live slot; voiding the
  -- commission frees the uq_agency_commissions_device slot.
  IF NEW.status = 'refunded' THEN
    UPDATE public.agency_commissions
       SET status = 'void',
           void_reason = coalesce(void_reason, 'refunded'),
           updated_at = now()
     WHERE transaction_ref = NEW.transaction_ref
       AND status <> 'void';

    UPDATE public.agency_referrals
       SET status = 'void', updated_at = now()
     WHERE transaction_ref = NEW.transaction_ref
       AND status = 'settled';

    RETURN NULL;
  END IF;

  IF NEW.status <> 'paid' THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_ref
    FROM public.agency_referrals
   WHERE transaction_ref = NEW.transaction_ref;
  IF NOT FOUND THEN
    RETURN NULL; -- organic sale, no agency claim
  END IF;

  -- Replays are no-ops.
  IF EXISTS (SELECT 1 FROM public.agency_commissions WHERE transaction_ref = NEW.transaction_ref) THEN
    PERFORM public.agency_settle_referral(NEW.transaction_ref);
    RETURN NULL;
  END IF;

  PERFORM public.agency_settle_referral(NEW.transaction_ref);

  SELECT * INTO v_agency FROM public.agencies WHERE id = v_ref.agency_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Slot packs are an add-on, deliberately out of the commission base unless
  -- the agency explicitly opted in. The referral still counts as settled.
  IF NOT v_agency.commission_slots_packs AND EXISTS (
    SELECT 1 FROM public.plans p WHERE p.id = NEW.plan_id AND p.kind = 'slots'
  ) THEN
    RETURN NULL;
  END IF;

  v_amount := coalesce(NEW.amount, 0);
  v_base := v_amount;  -- commission is on money received, not list price

  IF v_agency.commission_kind = 'percent' THEN
    v_base := round(v_amount * v_agency.commission_value / 100.0, 2);
  ELSE
    v_base := v_agency.commission_value;
  END IF;
  v_base := least(v_base, v_amount);

  -- Risk review: brand-new devices and bursts are held, not auto-approved.
  IF v_agency.min_device_age_hours > 0 AND NEW.child_device_id IS NOT NULL THEN
    SELECT extract(epoch FROM (coalesce(NEW.paid_at, now()) - d.created_at)) / 3600.0
      INTO v_device_age_hours
      FROM public.devices d WHERE d.id = NEW.child_device_id;
    IF v_device_age_hours IS NOT NULL AND v_device_age_hours < v_agency.min_device_age_hours THEN
      v_flags := array_append(v_flags, 'fresh_device');
    END IF;
  END IF;

  SELECT count(*) INTO v_recent
    FROM public.agency_commissions c
   WHERE c.agency_id = v_agency.id
     AND c.created_at > now() - interval '24 hours';
  IF v_recent >= v_agency.daily_review_threshold THEN
    v_flags := array_append(v_flags, 'velocity');
  END IF;

  INSERT INTO public.agency_commissions (
    agency_id, referral_id, transaction_ref, child_device_id, plan_id,
    gross_amount, discount_amount, paid_amount,
    commission_kind, commission_value, commission_amount,
    status, risk_flags, hold_until
  ) VALUES (
    v_agency.id, v_ref.id, NEW.transaction_ref, NEW.child_device_id, NEW.plan_id,
    coalesce(v_ref.original_amount, v_amount), coalesce(v_ref.discount_amount, 0), v_amount,
    v_agency.commission_kind, v_agency.commission_value, v_base,
    CASE WHEN cardinality(v_flags) > 0 THEN 'review' ELSE 'pending' END,
    v_flags,
    now() + make_interval(days => v_agency.commission_hold_days)
  )
  ON CONFLICT (transaction_ref) DO NOTHING;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_agency_on_transaction ON public.transactions;
CREATE TRIGGER trg_agency_on_transaction
  AFTER INSERT OR UPDATE OF status, amount ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.agency_on_transaction();

-- ---------------------------------------------------------------------------
-- 12) Payout release: pending → eligible after the hold window. Call from the
--     dashboard (or cron) before building a payout batch.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_release_commissions(p_agency_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.agency_commissions
     SET status = 'eligible', updated_at = now()
   WHERE status = 'pending'
     AND hold_until <= now()
     AND (p_agency_id IS NULL OR agency_id = p_agency_id);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- ---------------------------------------------------------------------------
-- 13) RLS. Writes are service-role only (dashboard server actions); the
--     partner dashboard reads its OWN rows through an allowlist of emails.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_agency_ids()
RETURNS SETOF uuid
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT agency_id
    FROM public.agency_users
   WHERE email = lower(coalesce(current_setting('request.jwt.claim.email', true), ''));
$$;

ALTER TABLE public.agencies                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_users              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_referrals          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_commissions        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_commission_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_device_blocks      ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agencies_select ON public.agencies;
CREATE POLICY agencies_select ON public.agencies
  FOR SELECT TO authenticated
  USING (public.is_admin() OR id IN (SELECT public.current_agency_ids()));

DROP POLICY IF EXISTS agency_users_select ON public.agency_users;
CREATE POLICY agency_users_select ON public.agency_users
  FOR SELECT TO authenticated
  USING (public.is_admin() OR agency_id IN (SELECT public.current_agency_ids()));

DROP POLICY IF EXISTS agency_referrals_select ON public.agency_referrals;
CREATE POLICY agency_referrals_select ON public.agency_referrals
  FOR SELECT TO authenticated
  USING (public.is_admin() OR agency_id IN (SELECT public.current_agency_ids()));

DROP POLICY IF EXISTS agency_commissions_select ON public.agency_commissions;
CREATE POLICY agency_commissions_select ON public.agency_commissions
  FOR SELECT TO authenticated
  USING (public.is_admin() OR agency_id IN (SELECT public.current_agency_ids()));

DROP POLICY IF EXISTS agency_payouts_select ON public.agency_commission_payouts;
CREATE POLICY agency_payouts_select ON public.agency_commission_payouts
  FOR SELECT TO authenticated
  USING (public.is_admin() OR agency_id IN (SELECT public.current_agency_ids()));

DROP POLICY IF EXISTS agency_device_blocks_select ON public.agency_device_blocks;
CREATE POLICY agency_device_blocks_select ON public.agency_device_blocks
  FOR SELECT TO authenticated
  USING (public.is_admin());

-- Only the service role / SQL editor may write: no INSERT/UPDATE/DELETE
-- policies exist, so anon+authenticated are denied by default.
REVOKE ALL ON FUNCTION public.agency_evaluate(text, uuid, uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.agency_reserve_referral(text, text, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.agency_release_referral(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.agency_settle_referral(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.agency_release_commissions(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 14) Partner dashboard read model (one row per agency)
-- ---------------------------------------------------------------------------
-- security_invoker: without it a view owned by postgres bypasses the RLS of
-- the tables underneath, which would leak every agency's numbers to any
-- authenticated session that can SELECT the view.
CREATE OR REPLACE VIEW public.v_agency_commission_summary
WITH (security_invoker = true) AS
SELECT
  a.id AS agency_id,
  a.name,
  a.status,
  c.code,
  count(r.id) FILTER (WHERE r.status = 'settled')                          AS settled_referrals,
  count(r.id) FILTER (WHERE r.status = 'reserved')                         AS pending_referrals,
  coalesce(sum(m.paid_amount) FILTER (WHERE m.status <> 'void'), 0)        AS gross_paid,
  coalesce(sum(m.commission_amount) FILTER (WHERE m.status = 'pending'), 0) AS commission_pending,
  coalesce(sum(m.commission_amount) FILTER (WHERE m.status = 'eligible'), 0) AS commission_eligible,
  coalesce(sum(m.commission_amount) FILTER (WHERE m.status = 'paid'), 0)   AS commission_paid,
  coalesce(sum(m.commission_amount) FILTER (WHERE m.status = 'review'), 0) AS commission_review
FROM public.agencies a
LEFT JOIN public.discount_codes c ON c.id = a.code_id
LEFT JOIN public.agency_referrals r ON r.agency_id = a.id
LEFT JOIN public.agency_commissions m ON m.agency_id = a.id
GROUP BY a.id, a.name, a.status, c.code;

REVOKE ALL ON public.v_agency_commission_summary FROM PUBLIC;
REVOKE ALL ON public.v_agency_commission_summary FROM anon;
GRANT SELECT ON public.v_agency_commission_summary TO authenticated;

-- ── Verification ────────────────────────────────────────────────────────────
--   INSERT INTO agencies (name, kind, contact_email, contact_phone)
--   VALUES ('SLB Negeri 1', 'school', 'admin@slb1.sch.id', '081200000000')
--   RETURNING id, code_id;
--   SELECT a.name, c.code, c.is_active FROM agencies a JOIN discount_codes c ON c.id = a.code_id;
--   UPDATE discount_codes SET code = 'HACKED' WHERE code LIKE 'AGT-%';  -- must ERROR
--   DELETE FROM discount_codes WHERE code LIKE 'AGT-%';                 -- must ERROR
--   SELECT agency_evaluate('AGT-XXXXXX', '<plan uuid>', '<device uuid>', false);
--   SELECT * FROM v_agency_commission_summary;
-- ============================================================================

-- ============================================================================
-- QRIS checkout — DISCOUNT / REFERRAL CODES
-- Companion to /qris-api (browser checkout page at /pay/:token).
--
-- RUN ORDER: after 20260914_qris_api.sql (qris_orders) and after
-- 20260911_admin_transactions.sql (transactions). Idempotent.
--
-- WHY:
--   The payment page needs a promo/referral field. Money discipline:
--     • a code's VALUE never comes from the browser — the amount is computed
--       here, from the plans row, inside the database;
--     • a redemption is RESERVED when the order is created (so quota and
--       per-device limits are enforced under a row lock, not a read-then-write
--       race), RELEASED when the order expires/fails, and SETTLED when the
--       order is paid — all via triggers on qris_orders, so every existing
--       settlement path (journal worker, instant verify, toyyibpay, admin
--       override) stays correct without touching its code;
--     • qris_orders.amount keeps its meaning: THE amount the QR encodes. The
--       original price and the discount are carried in their own columns, so
--       the FIFO matcher still compares like-for-like.
--
-- SECURITY MODEL (same as 20260914): only the qris-api service role writes
-- these tables. RLS is enabled anyway; admin dashboard sessions may SELECT.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1) discount_codes — one row per promo/referral code
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.discount_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Always stored UPPERCASE (the app normalizes before calling, and the
  -- unique index is on the normalized value — see the CHECK below).
  code text NOT NULL UNIQUE CHECK (code = upper(code)),
  -- percent → value is a percentage (0–100]; amount → value is money off in
  -- the code's currency.
  kind text NOT NULL DEFAULT 'percent' CHECK (kind IN ('percent', 'amount')),
  value numeric(12, 2) NOT NULL CHECK (value > 0),
  -- A code is bound to ONE currency: an IDR code can never discount a MYR
  -- plan (and vice versa) — no implicit FX at checkout.
  currency text NOT NULL DEFAULT 'IDR',
  -- Minimum plan price required to use the code.
  min_amount numeric(12, 2) NOT NULL DEFAULT 0 CHECK (min_amount >= 0),
  -- Optional cap for percent codes (e.g. 20% up to Rp25.000).
  max_discount numeric(12, 2) CHECK (max_discount IS NULL OR max_discount > 0),
  -- NULL = unlimited redemptions.
  max_redemptions integer CHECK (max_redemptions IS NULL OR max_redemptions > 0),
  redemption_count integer NOT NULL DEFAULT 0 CHECK (redemption_count >= 0),
  -- How many times ONE child device may use this code (lifetime).
  per_device_limit integer NOT NULL DEFAULT 1 CHECK (per_device_limit > 0),
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT discount_codes_percent_range CHECK (kind <> 'percent' OR value <= 100),
  CONSTRAINT discount_codes_window CHECK (ends_at IS NULL OR ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_discount_codes_active
  ON public.discount_codes (is_active, starts_at, ends_at);

-- ---------------------------------------------------------------------------
-- 2) discount_redemptions — one row per order that used a code
--    status: reserved (order pending) → settled (paid) | released (expired)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.discount_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_id uuid NOT NULL REFERENCES public.discount_codes(id) ON DELETE CASCADE,
  -- UNIQUE: one redemption per order, ever (replays are no-ops).
  transaction_ref text NOT NULL UNIQUE,
  child_device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  plan_id uuid REFERENCES public.plans(id) ON DELETE SET NULL,
  original_amount numeric(12, 2) NOT NULL CHECK (original_amount >= 0),
  discount_amount numeric(12, 2) NOT NULL CHECK (discount_amount >= 0),
  final_amount numeric(12, 2) NOT NULL CHECK (final_amount >= 0),
  status text NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'settled', 'released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_discount_redemptions_code
  ON public.discount_redemptions (code_id, status);
CREATE INDEX IF NOT EXISTS idx_discount_redemptions_device
  ON public.discount_redemptions (child_device_id, code_id);

-- ---------------------------------------------------------------------------
-- 3) Order + ledger columns. `amount` stays the PAYABLE (discounted) amount;
--    original_price/discount are the audit trail.
-- ---------------------------------------------------------------------------
ALTER TABLE public.qris_orders
  ADD COLUMN IF NOT EXISTS original_amount numeric(12, 2),
  ADD COLUMN IF NOT EXISTS discount_amount numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_code_id uuid REFERENCES public.discount_codes(id) ON DELETE SET NULL;

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS original_amount numeric(12, 2),
  ADD COLUMN IF NOT EXISTS discount_amount numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_code_id uuid REFERENCES public.discount_codes(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- 4) discount_evaluate — the ONLY place a discount amount is computed.
--
--    Reasons returned when not ok (the page maps each to a localized line):
--      INVALID | PLAN_NOT_FOUND | INACTIVE | NOT_STARTED | EXPIRED |
--      CURRENCY | MIN_AMOUNT | EXHAUSTED | DEVICE_LIMIT
--
--    p_lock=true takes a row lock (reserve path) so quota checks and the
--    counter increment are atomic. Preview passes false: a plain read.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.discount_evaluate(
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
  v_code public.discount_codes;
  v_plan public.plans;
  v_used integer;
  v_disc numeric(12, 2);
  v_final numeric(12, 2);
BEGIN
  IF v_norm = '' OR v_norm !~ '^[A-Z0-9_-]{3,32}$' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'INVALID');
  END IF;

  SELECT * INTO v_plan
    FROM public.plans
   WHERE id = p_plan_id AND is_active;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'PLAN_NOT_FOUND');
  END IF;

  IF p_lock THEN
    SELECT * INTO v_code FROM public.discount_codes WHERE code = v_norm FOR UPDATE;
  ELSE
    SELECT * INTO v_code FROM public.discount_codes WHERE code = v_norm;
  END IF;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'INVALID');
  END IF;

  IF NOT v_code.is_active THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'INACTIVE');
  END IF;
  IF v_code.starts_at > now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'NOT_STARTED');
  END IF;
  IF v_code.ends_at IS NOT NULL AND v_code.ends_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'EXPIRED');
  END IF;
  IF v_code.currency <> coalesce(v_plan.currency, 'IDR') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'CURRENCY');
  END IF;
  IF v_plan.price < v_code.min_amount THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'MIN_AMOUNT');
  END IF;
  IF v_code.max_redemptions IS NOT NULL
     AND v_code.redemption_count >= v_code.max_redemptions THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'EXHAUSTED');
  END IF;

  IF p_device_id IS NOT NULL THEN
    SELECT count(*) INTO v_used
      FROM public.discount_redemptions r
     WHERE r.code_id = v_code.id
       AND r.child_device_id = p_device_id
       AND r.status <> 'released';
    IF v_used >= v_code.per_device_limit THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'DEVICE_LIMIT');
    END IF;
  END IF;

  IF v_code.kind = 'percent' THEN
    v_disc := round(v_plan.price * v_code.value / 100.0, 2);
  ELSE
    v_disc := v_code.value;
  END IF;
  IF v_code.max_discount IS NOT NULL THEN
    v_disc := least(v_disc, v_code.max_discount);
  END IF;
  v_disc := least(v_disc, v_plan.price);
  v_final := v_plan.price - v_disc;

  -- QRIS needs a payable amount; never let a code drive it below 1.
  IF v_final < 1 THEN
    v_final := 1;
    v_disc := greatest(v_plan.price - 1, 0);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'reason', NULL,
    'code_id', v_code.id,
    'code', v_code.code,
    'kind', v_code.kind,
    'value', v_code.value,
    'currency', coalesce(v_plan.currency, 'IDR'),
    'original_amount', v_plan.price,
    'discount_amount', v_disc,
    'final_amount', v_final
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 5) reserve_discount_code — validates under lock, records the redemption,
--    and bumps the counter. Called BEFORE the order row is created, with the
--    transaction_ref the order will carry.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reserve_discount_code(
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
  v_code_id uuid;
BEGIN
  IF p_transaction_ref IS NULL OR btrim(p_transaction_ref) = '' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'INVALID_REF');
  END IF;

  v := public.discount_evaluate(p_code, p_plan_id, p_device_id, true);
  IF NOT coalesce((v->>'ok')::boolean, false) THEN
    RETURN v;
  END IF;
  v_code_id := (v->>'code_id')::uuid;

  INSERT INTO public.discount_redemptions (
    code_id, transaction_ref, child_device_id, plan_id,
    original_amount, discount_amount, final_amount, status
  ) VALUES (
    v_code_id, p_transaction_ref, p_device_id, p_plan_id,
    (v->>'original_amount')::numeric,
    (v->>'discount_amount')::numeric,
    (v->>'final_amount')::numeric,
    'reserved'
  );

  UPDATE public.discount_codes
     SET redemption_count = redemption_count + 1,
         updated_at = now()
   WHERE id = v_code_id;

  RETURN v;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6) release / settle — idempotent, keyed by transaction_ref. The trigger
--    below calls them; the API also calls release when order creation fails
--    after a successful reservation.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.release_discount_code(p_transaction_ref text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.discount_redemptions;
BEGIN
  UPDATE public.discount_redemptions
     SET status = 'released', updated_at = now()
   WHERE transaction_ref = p_transaction_ref
     AND status = 'reserved'
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RETURN false; -- nothing reserved (or already released/settled)
  END IF;

  UPDATE public.discount_codes
     SET redemption_count = greatest(0, redemption_count - 1),
         updated_at = now()
   WHERE id = v_row.code_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_discount_code(p_transaction_ref text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.discount_redemptions
     SET status = 'settled', updated_at = now()
   WHERE transaction_ref = p_transaction_ref
     AND status = 'reserved';
  RETURN FOUND;
END;
$$;

-- ---------------------------------------------------------------------------
-- 7) Trigger — keeps redemption state in sync with the order lifecycle for
--    EVERY settlement/expiry path that already exists.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.discount_on_order_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'paid' THEN
      PERFORM public.settle_discount_code(NEW.transaction_ref);
    ELSIF NEW.status IN ('expired', 'failed') THEN
      PERFORM public.release_discount_code(NEW.transaction_ref);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_discount_on_order_status ON public.qris_orders;
CREATE TRIGGER trg_discount_on_order_status
  AFTER UPDATE OF status ON public.qris_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.discount_on_order_status();

-- ---------------------------------------------------------------------------
-- 8) RLS — service role bypasses; admins may read for support.
-- ---------------------------------------------------------------------------
ALTER TABLE public.discount_codes       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discount_redemptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS discount_codes_select_admin ON public.discount_codes;
CREATE POLICY discount_codes_select_admin ON public.discount_codes
  FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS discount_redemptions_select_admin ON public.discount_redemptions;
CREATE POLICY discount_redemptions_select_admin ON public.discount_redemptions
  FOR SELECT TO authenticated
  USING (public.is_admin());

-- Only the service role / SQL editor may write (RLS denies anon+authenticated
-- because no write policy exists), matching the qris_* table posture.
REVOKE ALL ON FUNCTION public.discount_evaluate(text, uuid, uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reserve_discount_code(text, text, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_discount_code(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.settle_discount_code(text) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 9) Example seed (edit before running):
--    INSERT INTO public.discount_codes (code, kind, value, currency, max_discount,
--                                       max_redemptions, per_device_limit, note)
--    VALUES ('HEMAT20', 'percent', 20, 'IDR', 25000, 100, 1, 'Launch referral')
--    ON CONFLICT (code) DO NOTHING;
-- ---------------------------------------------------------------------------

-- ============================================================================
-- Sensoria AAC — Backend Audit Fixes Migration (Idempotent, Review-Before-Apply)
--
-- Applies atomically safe RPCs & RLS fixes identified in backend audit:
--   1. create_qris_order: matches qris-api/src/store.js parameter contract
--   2. admin_tx_stats: aggregate transaction + refund KPIs in one RPC
--   3. create_agency_payout: atomic payout creation + eligible commission claim
--   4. apply_plan_purchase: preserves 20260907 30.4375d + trial_ends_at stacking
--      AND adds INSERT fallback when child has 0 subscription rows
--   5. enforce_parent_slots: fixes off-by-one (> -> >=) for new links while
--      allowing parent_label re-upserts of existing links
--   6. custom_words: restores GRANT DELETE + Child-scoped DELETE RLS policy
--   7. supabase_realtime: ensures devices and app_settings are published
--
-- SECURITY: all financial SECURITY DEFINER RPCs explicitly REVOKE EXECUTE from
-- PUBLIC, anon, authenticated and GRANT EXECUTE exclusively to service_role.
-- ============================================================================

BEGIN;

-- 1) create_qris_order (aligned 1:1 with qris-api/src/store.js createOrderWithLedger)
CREATE OR REPLACE FUNCTION public.create_qris_order(
  p_transaction_ref  text,
  p_child_device_id  uuid,
  p_plan_id          uuid,
  p_plan_kind        text,
  p_amount           numeric,
  p_merchant_db_id   uuid DEFAULT NULL,
  p_expires_at       timestamptz DEFAULT (now() + interval '15 minutes'),
  p_currency         text DEFAULT 'IDR',
  p_payment_gateway  text DEFAULT 'qris',
  p_original_amount  numeric DEFAULT NULL,
  p_discount_amount  numeric DEFAULT 0,
  p_discount_code_id uuid DEFAULT NULL
)
RETURNS public.qris_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_currency text := coalesce(nullif(p_currency, ''), 'IDR');
  v_gateway  text := coalesce(nullif(p_payment_gateway, ''), 'qris');
  v_order    public.qris_orders;
BEGIN
  INSERT INTO public.transactions (
    transaction_ref, child_device_id, plan_id, amount, currency,
    status, payment_gateway, original_amount, discount_amount, discount_code_id
  )
  VALUES (
    p_transaction_ref, p_child_device_id, p_plan_id, p_amount, v_currency,
    'pending', v_gateway, p_original_amount, coalesce(p_discount_amount, 0), p_discount_code_id
  );

  INSERT INTO public.qris_orders (
    transaction_ref, child_device_id, plan_id, plan_kind, amount, currency,
    merchant_db_id, expires_at, status, original_amount, discount_amount, discount_code_id
  )
  VALUES (
    p_transaction_ref, p_child_device_id, p_plan_id, coalesce(nullif(p_plan_kind, ''), 'combo'),
    p_amount, v_currency, p_merchant_db_id, p_expires_at, 'pending',
    p_original_amount, coalesce(p_discount_amount, 0), p_discount_code_id
  )
  RETURNING * INTO v_order;

  RETURN v_order;
END;
$$;

REVOKE ALL ON FUNCTION public.create_qris_order(
  text, uuid, uuid, text, numeric, uuid, timestamptz, text, text, numeric, numeric, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_qris_order(
  text, uuid, uuid, text, numeric, uuid, timestamptz, text, text, numeric, numeric, uuid
) TO service_role;

-- 2) admin_tx_stats
CREATE OR REPLACE FUNCTION public.admin_tx_stats()
RETURNS TABLE (
  pending         bigint,
  paid            bigint,
  failed          bigint,
  volume_paid     numeric,
  refunded_amount numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refunded numeric := 0;
BEGIN
  IF to_regclass('public.refunds') IS NOT NULL THEN
    EXECUTE 'SELECT coalesce(sum(r.amount), 0) FROM public.refunds r' INTO v_refunded;
  END IF;

  RETURN QUERY
  SELECT
    count(*) FILTER (WHERE t.status = 'pending')::bigint AS pending,
    count(*) FILTER (WHERE t.status = 'paid')::bigint    AS paid,
    count(*) FILTER (WHERE t.status = 'failed')::bigint  AS failed,
    coalesce(sum(t.amount) FILTER (WHERE t.status IN ('paid', 'refunded')), 0)::numeric AS volume_paid,
    coalesce(v_refunded, 0)::numeric AS refunded_amount
  FROM public.transactions t;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_tx_stats() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_tx_stats() TO service_role;

-- 3) create_agency_payout
CREATE OR REPLACE FUNCTION public.create_agency_payout(
  p_agency_id   uuid,
  p_period_start date,
  p_period_end  date,
  p_method      text,
  p_reference   text,
  p_note        text,
  p_actor_email text
)
RETURNS TABLE (
  payout_id uuid,
  amount    numeric,
  rows      integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_min_payout numeric := 0;
  v_total      numeric := 0;
  v_count      integer := 0;
  v_payout_id  uuid;
  v_now        timestamptz := now();
BEGIN
  SELECT coalesce(a.min_payout, 0) INTO v_min_payout
    FROM public.agencies a
   WHERE a.id = p_agency_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Agency % not found', p_agency_id;
  END IF;

  SELECT coalesce(sum(c.commission_amount), 0), count(*)::integer
    INTO v_total, v_count
    FROM public.agency_commissions c
   WHERE c.agency_id = p_agency_id
     AND c.status = 'eligible'
     AND c.payout_id IS NULL;

  IF v_count = 0 OR v_total <= 0 THEN
    RAISE EXCEPTION 'No eligible commission for agency %', p_agency_id;
  END IF;

  IF v_total < v_min_payout THEN
    RAISE EXCEPTION 'Eligible amount % below min_payout %', v_total, v_min_payout;
  END IF;

  INSERT INTO public.agency_commission_payouts (
    agency_id, period_start, period_end, amount, status, paid_at,
    method, reference, note, created_by_email
  )
  VALUES (
    p_agency_id, p_period_start, p_period_end, v_total, 'paid', v_now,
    coalesce(nullif(p_method, ''), 'transfer'), p_reference, p_note, p_actor_email
  )
  RETURNING id INTO v_payout_id;

  UPDATE public.agency_commissions c
     SET status = 'paid',
         payout_id = v_payout_id,
         paid_at = v_now,
         updated_at = v_now
   WHERE c.agency_id = p_agency_id
     AND c.status = 'eligible'
     AND c.payout_id IS NULL;

  RETURN QUERY SELECT v_payout_id, v_total, v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.create_agency_payout(
  uuid, date, date, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_agency_payout(
  uuid, date, date, text, text, text, text
) TO service_role;

-- 4) apply_plan_purchase: preserves 20260907 rules (30.4375d months + trial_ends_at stacking)
--    AND inserts a new active subscription row when the child has zero rows (offline setup).
CREATE OR REPLACE FUNCTION public.apply_plan_purchase(
  p_child_device_id uuid,
  p_plan_id         uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_duration_months integer;
  v_sub             public.subscriptions;
  v_current_end     timestamptz;
  v_base            timestamptz;
  v_new_end         timestamptz;
  v_now             timestamptz := now();
  v_one_month       interval    := interval '30.4375 days'; -- 365.25 / 12 (matches entitlement.ts)
BEGIN
  SELECT duration_months
    INTO v_duration_months
    FROM public.plans
   WHERE id = p_plan_id
     AND is_active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'apply_plan_purchase: plan % not found or inactive', p_plan_id;
  END IF;

  SELECT *
    INTO v_sub
    FROM public.subscriptions
   WHERE child_device_id = p_child_device_id
   ORDER BY created_at DESC
   LIMIT 1
   FOR UPDATE;

  IF FOUND THEN
    v_current_end := CASE
      WHEN v_sub.status = 'active' THEN v_sub.expires_at
      WHEN v_sub.status = 'trial'  THEN v_sub.trial_ends_at
      ELSE NULL
    END;

    IF v_current_end IS NOT NULL AND v_current_end > v_now THEN
      v_base := v_current_end;
    ELSE
      v_base := v_now;
    END IF;

    v_new_end := v_base + (v_duration_months * v_one_month);

    UPDATE public.subscriptions
       SET status     = 'active',
           plan_id    = p_plan_id,
           expires_at = v_new_end,
           updated_at = v_now
     WHERE id = v_sub.id;
  ELSE
    v_new_end := v_now + (v_duration_months * v_one_month);

    INSERT INTO public.subscriptions (
      child_device_id, plan_id, status, starts_at, trial_ends_at, expires_at, created_at, updated_at
    )
    VALUES (
      p_child_device_id, p_plan_id, 'active', v_now, NULL, v_new_end, v_now, v_now
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_plan_purchase(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_plan_purchase(uuid, uuid) TO service_role;

-- 5) enforce_parent_slots: fix off-by-one (> -> >=) while preserving Child check,
--    SECURITY DEFINER, and safe UPSERT updates for already-linked parents.
CREATE OR REPLACE FUNCTION public.enforce_parent_slots()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max     integer;
  v_current integer;
BEGIN
  SELECT CASE WHEN d.role = 'Child' THEN d.max_parent_slots ELSE NULL END
    INTO v_max
    FROM public.devices d
   WHERE d.id = NEW.child_device_id;

  IF v_max IS NULL THEN
    RETURN NEW;
  END IF;

  -- Exclude this parent row if already linked so UPSERT updates (parent_label) succeed.
  SELECT count(*)::integer INTO v_current
    FROM public.family_links
   WHERE child_device_id = NEW.child_device_id
     AND parent_device_id IS DISTINCT FROM NEW.parent_device_id;

  IF v_current >= v_max THEN
    RAISE EXCEPTION
      'parent-slot limit reached: child % allows % linked parent(s) (has %). Purchase a slot pack or increase the limit in the dashboard.',
      NEW.child_device_id, v_max, v_current
      USING errcode = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

-- 6) custom_words: restore table-level DELETE grant + Child-scoped DELETE RLS policy
GRANT DELETE ON public.custom_words TO anon, authenticated;

DROP POLICY IF EXISTS custom_words_anon_delete ON public.custom_words;
DROP POLICY IF EXISTS custom_words_delete_anon ON public.custom_words;
CREATE POLICY custom_words_delete_anon
  ON public.custom_words
  FOR DELETE
  TO anon, authenticated
  USING (
    child_device_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.devices d
       WHERE d.id = custom_words.child_device_id AND d.role = 'Child'
    )
  );

-- 7) supabase_realtime publication additions
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'devices'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.devices;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'app_settings'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.app_settings;
  END IF;
END;
$$;

COMMIT;

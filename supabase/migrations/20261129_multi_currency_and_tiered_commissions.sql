-- =============================================================================
-- Migration: 20261129_multi_currency_and_tiered_commissions.sql
-- Purpose  :
--   1. Multi-currency regional pricing (IDR, MYR, SGD, BND, USD) on the single
--      QRIS GoBiz payment rail via `public.currency_configs`,
--      `public.plans (price_myr, price_sgd, price_bnd, price_usd)`, and
--      normalized `public.plan_regional_prices`.
--   2. Display-currency audit snapshot on `public.qris_orders` and
--      `public.transactions` (`display_currency`, `display_amount`, `fx_rate_to_idr`).
--   3. Dynamic tiered agency commissions:
--      - First Purchase (`commission_tier = 'first'`, default 10% or fixed)
--      - Subsequent Renewals (`commission_tier = 'renewal'`, default 5% or fixed)
--        for 1, 6, and 12 month renewals of any child device referred by an agency.
--      - Per-agency & per-country/currency/duration overrides in
--        `public.agency_rate_overrides`.
--   4. Partner Payout Account registration on `public.agencies`
--      (`payout_method`, `payout_bank_name`, `payout_account_number`,
--       `payout_account_holder`, `payout_swift_code`, `payout_updated_at`).
-- =============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Reference Currency & QRIS Global Settlement Rates (`public.currency_configs`)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.currency_configs (
  currency            text PRIMARY KEY,
  label               text NOT NULL,
  symbol              text NOT NULL,
  qris_rate_to_idr    numeric(14, 2) NOT NULL CHECK (qris_rate_to_idr > 0),
  is_default_fallback boolean NOT NULL DEFAULT false,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.currency_configs
  DROP CONSTRAINT IF EXISTS currency_configs_currency_check;
ALTER TABLE public.currency_configs
  ADD CONSTRAINT currency_configs_currency_check
  CHECK (currency IN ('IDR', 'MYR', 'SGD', 'BND', 'USD'));

INSERT INTO public.currency_configs (currency, label, symbol, qris_rate_to_idr, is_default_fallback)
VALUES
  ('IDR', 'Indonesia (Rupiah)',          'Rp', 1,     false),
  ('MYR', 'Malaysia (Ringgit)',          'RM', 3600,  false),
  ('SGD', 'Singapore (Singapore Dollar)','S$', 12000, false),
  ('BND', 'Brunei (Brunei Dollar)',      'B$', 12000, false),
  ('USD', 'International (US Dollar)',   '$',  16000, true)
ON CONFLICT (currency) DO NOTHING;

ALTER TABLE public.currency_configs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "currency_configs_public_select" ON public.currency_configs;
CREATE POLICY "currency_configs_public_select"
  ON public.currency_configs FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "currency_configs_service_all" ON public.currency_configs;
CREATE POLICY "currency_configs_service_all"
  ON public.currency_configs FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ---------------------------------------------------------------------------
-- 2. Regional Plan Prices (`public.plans` + `public.plan_regional_prices`)
-- ---------------------------------------------------------------------------
ALTER TABLE public.plans
  ADD COLUMN IF NOT EXISTS price_myr numeric(12, 2) CHECK (price_myr IS NULL OR price_myr >= 0),
  ADD COLUMN IF NOT EXISTS price_sgd numeric(12, 2) CHECK (price_sgd IS NULL OR price_sgd >= 0),
  ADD COLUMN IF NOT EXISTS price_bnd numeric(12, 2) CHECK (price_bnd IS NULL OR price_bnd >= 0),
  ADD COLUMN IF NOT EXISTS price_usd numeric(12, 2) CHECK (price_usd IS NULL OR price_usd >= 0);

-- Backfill sensible regional prices on existing IDR plans if not yet set
UPDATE public.plans
SET
  price_myr = COALESCE(
    price_myr,
    CASE
      WHEN kind = 'slots' THEN 10.00
      WHEN duration_months >= 12 THEN 179.00
      WHEN duration_months >= 6  THEN 99.00
      ELSE 19.00
    END
  ),
  price_sgd = COALESCE(
    price_sgd,
    CASE
      WHEN kind = 'slots' THEN 3.50
      WHEN duration_months >= 12 THEN 62.90
      WHEN duration_months >= 6  THEN 34.90
      ELSE 6.90
    END
  ),
  price_bnd = COALESCE(
    price_bnd,
    CASE
      WHEN kind = 'slots' THEN 3.50
      WHEN duration_months >= 12 THEN 62.90
      WHEN duration_months >= 6  THEN 34.90
      ELSE 6.90
    END
  ),
  price_usd = COALESCE(
    price_usd,
    CASE
      WHEN kind = 'slots' THEN 2.49
      WHEN duration_months >= 12 THEN 44.99
      WHEN duration_months >= 6  THEN 24.99
      ELSE 4.99
    END
  )
WHERE currency = 'IDR'
  AND (price_myr IS NULL OR price_sgd IS NULL OR price_bnd IS NULL OR price_usd IS NULL);

CREATE TABLE IF NOT EXISTS public.plan_regional_prices (
  plan_id    uuid NOT NULL REFERENCES public.plans(id) ON DELETE CASCADE,
  currency   text NOT NULL,
  price      numeric(12, 2) NOT NULL CHECK (price >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plan_id, currency)
);

ALTER TABLE public.plan_regional_prices
  DROP CONSTRAINT IF EXISTS plan_regional_prices_currency_check;
ALTER TABLE public.plan_regional_prices
  ADD CONSTRAINT plan_regional_prices_currency_check
  CHECK (currency IN ('IDR', 'MYR', 'SGD', 'BND', 'USD'));

ALTER TABLE public.plan_regional_prices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "plan_regional_prices_public_select" ON public.plan_regional_prices;
CREATE POLICY "plan_regional_prices_public_select"
  ON public.plan_regional_prices FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "plan_regional_prices_service_all" ON public.plan_regional_prices;
CREATE POLICY "plan_regional_prices_service_all"
  ON public.plan_regional_prices FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.sync_plan_regional_prices_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.price IS NOT NULL AND NEW.price >= 0 THEN
    INSERT INTO public.plan_regional_prices (plan_id, currency, price, updated_at)
    VALUES (NEW.id, 'IDR', NEW.price, now())
    ON CONFLICT (plan_id, currency)
    DO UPDATE SET price = EXCLUDED.price, updated_at = now();
  END IF;

  IF NEW.price_myr IS NOT NULL AND NEW.price_myr > 0 THEN
    INSERT INTO public.plan_regional_prices (plan_id, currency, price, updated_at)
    VALUES (NEW.id, 'MYR', NEW.price_myr, now())
    ON CONFLICT (plan_id, currency)
    DO UPDATE SET price = EXCLUDED.price, updated_at = now();
  ELSE
    DELETE FROM public.plan_regional_prices WHERE plan_id = NEW.id AND currency = 'MYR';
  END IF;

  IF NEW.price_sgd IS NOT NULL AND NEW.price_sgd > 0 THEN
    INSERT INTO public.plan_regional_prices (plan_id, currency, price, updated_at)
    VALUES (NEW.id, 'SGD', NEW.price_sgd, now())
    ON CONFLICT (plan_id, currency)
    DO UPDATE SET price = EXCLUDED.price, updated_at = now();
  ELSE
    DELETE FROM public.plan_regional_prices WHERE plan_id = NEW.id AND currency = 'SGD';
  END IF;

  IF NEW.price_bnd IS NOT NULL AND NEW.price_bnd > 0 THEN
    INSERT INTO public.plan_regional_prices (plan_id, currency, price, updated_at)
    VALUES (NEW.id, 'BND', NEW.price_bnd, now())
    ON CONFLICT (plan_id, currency)
    DO UPDATE SET price = EXCLUDED.price, updated_at = now();
  ELSE
    DELETE FROM public.plan_regional_prices WHERE plan_id = NEW.id AND currency = 'BND';
  END IF;

  IF NEW.price_usd IS NOT NULL AND NEW.price_usd > 0 THEN
    INSERT INTO public.plan_regional_prices (plan_id, currency, price, updated_at)
    VALUES (NEW.id, 'USD', NEW.price_usd, now())
    ON CONFLICT (plan_id, currency)
    DO UPDATE SET price = EXCLUDED.price, updated_at = now();
  ELSE
    DELETE FROM public.plan_regional_prices WHERE plan_id = NEW.id AND currency = 'USD';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_plan_regional_prices ON public.plans;
CREATE TRIGGER trg_sync_plan_regional_prices
  AFTER INSERT OR UPDATE OF price, price_myr, price_sgd, price_bnd, price_usd ON public.plans
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_plan_regional_prices_fn();

-- Initial sync from existing `public.plans` rows
INSERT INTO public.plan_regional_prices (plan_id, currency, price)
SELECT id, 'IDR', price FROM public.plans WHERE price IS NOT NULL
ON CONFLICT (plan_id, currency) DO UPDATE SET price = EXCLUDED.price, updated_at = now();

INSERT INTO public.plan_regional_prices (plan_id, currency, price)
SELECT id, 'MYR', price_myr FROM public.plans WHERE price_myr IS NOT NULL AND price_myr > 0
ON CONFLICT (plan_id, currency) DO UPDATE SET price = EXCLUDED.price, updated_at = now();

INSERT INTO public.plan_regional_prices (plan_id, currency, price)
SELECT id, 'SGD', price_sgd FROM public.plans WHERE price_sgd IS NOT NULL AND price_sgd > 0
ON CONFLICT (plan_id, currency) DO UPDATE SET price = EXCLUDED.price, updated_at = now();

INSERT INTO public.plan_regional_prices (plan_id, currency, price)
SELECT id, 'BND', price_bnd FROM public.plans WHERE price_bnd IS NOT NULL AND price_bnd > 0
ON CONFLICT (plan_id, currency) DO UPDATE SET price = EXCLUDED.price, updated_at = now();

INSERT INTO public.plan_regional_prices (plan_id, currency, price)
SELECT id, 'USD', price_usd FROM public.plans WHERE price_usd IS NOT NULL AND price_usd > 0
ON CONFLICT (plan_id, currency) DO UPDATE SET price = EXCLUDED.price, updated_at = now();

-- ---------------------------------------------------------------------------
-- 3. Display Currency Audit Snapshot on `qris_orders` & `transactions`
-- ---------------------------------------------------------------------------
ALTER TABLE public.qris_orders
  ADD COLUMN IF NOT EXISTS display_currency text NOT NULL DEFAULT 'IDR',
  ADD COLUMN IF NOT EXISTS display_amount   numeric(12, 2),
  ADD COLUMN IF NOT EXISTS fx_rate_to_idr   numeric(14, 2) NOT NULL DEFAULT 1;

ALTER TABLE public.qris_orders
  DROP CONSTRAINT IF EXISTS qris_orders_display_currency_check;
ALTER TABLE public.qris_orders
  ADD CONSTRAINT qris_orders_display_currency_check
  CHECK (display_currency IN ('IDR', 'MYR', 'SGD', 'BND', 'USD'));

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS display_currency text NOT NULL DEFAULT 'IDR',
  ADD COLUMN IF NOT EXISTS display_amount   numeric(12, 2),
  ADD COLUMN IF NOT EXISTS fx_rate_to_idr   numeric(14, 2) NOT NULL DEFAULT 1;

ALTER TABLE public.transactions
  DROP CONSTRAINT IF EXISTS transactions_display_currency_check;
ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_display_currency_check
  CHECK (display_currency IN ('IDR', 'MYR', 'SGD', 'BND', 'USD'));

-- ---------------------------------------------------------------------------
-- 4. Tiered Agency Commissions, Payout Bank Account, & Per-Country Overrides
-- ---------------------------------------------------------------------------
ALTER TABLE public.agencies
  ADD COLUMN IF NOT EXISTS currency                   text NOT NULL DEFAULT 'IDR',
  ADD COLUMN IF NOT EXISTS renewal_commission_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS renewal_commission_kind    text NOT NULL DEFAULT 'percent' CHECK (renewal_commission_kind IN ('percent', 'amount')),
  ADD COLUMN IF NOT EXISTS renewal_commission_value   numeric(12, 2) NOT NULL DEFAULT 5 CHECK (renewal_commission_value >= 0),
  ADD COLUMN IF NOT EXISTS payout_method              text DEFAULT 'bank_transfer',
  ADD COLUMN IF NOT EXISTS payout_bank_name           text,
  ADD COLUMN IF NOT EXISTS payout_account_number      text,
  ADD COLUMN IF NOT EXISTS payout_account_holder      text,
  ADD COLUMN IF NOT EXISTS payout_swift_code          text,
  ADD COLUMN IF NOT EXISTS payout_updated_at          timestamptz;

ALTER TABLE public.agencies
  DROP CONSTRAINT IF EXISTS agencies_currency_check;
ALTER TABLE public.agencies
  ADD CONSTRAINT agencies_currency_check
  CHECK (currency IN ('IDR', 'MYR', 'SGD', 'BND', 'USD'));

ALTER TABLE public.agencies
  DROP CONSTRAINT IF EXISTS agencies_payout_method_check;
ALTER TABLE public.agencies
  ADD CONSTRAINT agencies_payout_method_check
  CHECK (payout_method IS NULL OR payout_method IN ('bank_transfer', 'ewallet', 'duitnow', 'paynow', 'wise'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'agencies_renewal_commission_percent'
  ) THEN
    ALTER TABLE public.agencies
      ADD CONSTRAINT agencies_renewal_commission_percent
      CHECK (renewal_commission_kind <> 'percent' OR renewal_commission_value <= 100);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.agency_rate_overrides (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id       uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  currency        text NOT NULL,
  duration_months integer CHECK (duration_months IS NULL OR duration_months IN (1, 6, 12)),
  first_kind      text NOT NULL DEFAULT 'percent' CHECK (first_kind IN ('percent', 'amount')),
  first_value     numeric(12, 2) NOT NULL CHECK (first_value >= 0),
  renewal_kind    text NOT NULL DEFAULT 'percent' CHECK (renewal_kind IN ('percent', 'amount')),
  renewal_value   numeric(12, 2) NOT NULL CHECK (renewal_value >= 0),
  discount_kind   text CHECK (discount_kind IS NULL OR discount_kind IN ('percent', 'amount')),
  discount_value  numeric(12, 2) CHECK (discount_value IS NULL OR discount_value >= 0),
  discount_max    numeric(12, 2) CHECK (discount_max IS NULL OR discount_max > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agency_rate_overrides_first_pct CHECK (first_kind <> 'percent' OR first_value <= 100),
  CONSTRAINT agency_rate_overrides_renewal_pct CHECK (renewal_kind <> 'percent' OR renewal_value <= 100),
  CONSTRAINT agency_rate_overrides_discount_pct CHECK (discount_kind IS NULL OR discount_kind <> 'percent' OR discount_value <= 100)
);

ALTER TABLE public.agency_rate_overrides
  DROP CONSTRAINT IF EXISTS agency_rate_overrides_currency_check;
ALTER TABLE public.agency_rate_overrides
  ADD CONSTRAINT agency_rate_overrides_currency_check
  CHECK (currency IN ('IDR', 'MYR', 'SGD', 'BND', 'USD'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_rate_overrides_scope
  ON public.agency_rate_overrides (agency_id, currency, COALESCE(duration_months, 0));

CREATE INDEX IF NOT EXISTS idx_agency_rate_overrides_agency
  ON public.agency_rate_overrides (agency_id, currency);

ALTER TABLE public.agency_rate_overrides ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "agency_rate_overrides_service_all" ON public.agency_rate_overrides;
CREATE POLICY "agency_rate_overrides_service_all"
  ON public.agency_rate_overrides FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

ALTER TABLE public.agency_commissions
  ADD COLUMN IF NOT EXISTS commission_tier     text NOT NULL DEFAULT 'first' CHECK (commission_tier IN ('first', 'renewal')),
  ADD COLUMN IF NOT EXISTS display_currency    text NOT NULL DEFAULT 'IDR',
  ADD COLUMN IF NOT EXISTS display_paid_amount numeric(12, 2);

ALTER TABLE public.agency_commissions
  DROP CONSTRAINT IF EXISTS agency_commissions_display_currency_check;
ALTER TABLE public.agency_commissions
  ADD CONSTRAINT agency_commissions_display_currency_check
  CHECK (display_currency IN ('IDR', 'MYR', 'SGD', 'BND', 'USD'));

DROP INDEX IF EXISTS public.uq_agency_commissions_device;
ALTER TABLE public.agency_commissions
  DROP CONSTRAINT IF EXISTS agency_commissions_referral_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_commissions_first_device
  ON public.agency_commissions (child_device_id)
  WHERE child_device_id IS NOT NULL AND commission_tier = 'first' AND status <> 'void';

CREATE INDEX IF NOT EXISTS idx_agency_commissions_referral_id
  ON public.agency_commissions (referral_id);

-- ---------------------------------------------------------------------------
-- 5. Updated Trigger Function: `public.agency_on_transaction()`
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_on_transaction()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ref            public.agency_referrals%ROWTYPE;
  v_has_ref        boolean := false;
  v_agency         public.agencies%ROWTYPE;
  v_plan           public.plans%ROWTYPE;
  v_has_plan       boolean := false;
  v_override       public.agency_rate_overrides%ROWTYPE;
  v_has_override   boolean := false;
  v_tier           text := 'first';
  v_kind           text;
  v_val            numeric(12, 2);
  v_base           numeric(12, 2);
  v_fx             numeric(14, 2) := 1;
  v_disp_currency  text;
  v_disp_amount    numeric(12, 2);
  v_prior_paid     bigint;
  v_status         text;
  v_hold_until     timestamptz;
BEGIN
  -- 1. Refund transitions: void matching commission for this transaction_ref
  IF NEW.status = 'refunded' AND (OLD.status IS DISTINCT FROM 'refunded') THEN
    UPDATE public.agency_commissions
       SET status = 'void',
           voided_at = now(),
           void_reason = 'refunded'
     WHERE transaction_ref = NEW.transaction_ref
       AND status IN ('pending', 'eligible', 'review');

    UPDATE public.agency_referrals
       SET status = 'void',
           voided_at = now(),
           void_reason = 'refunded'
     WHERE transaction_ref = NEW.transaction_ref
       AND status = 'settled';

    RETURN NEW;
  END IF;

  -- 2. Only act when a transaction transitions to 'paid'
  IF NEW.status <> 'paid' OR (OLD.status IS NOT DISTINCT FROM 'paid') THEN
    RETURN NEW;
  END IF;

  -- Idempotency guard: never book two commissions for the same transaction_ref
  IF EXISTS (
    SELECT 1 FROM public.agency_commissions WHERE transaction_ref = NEW.transaction_ref
  ) THEN
    RETURN NEW;
  END IF;

  -- 3. Locate referral:
  --    a) Exact referral reserved on this transaction_ref (with referral code)
  SELECT * INTO v_ref
    FROM public.agency_referrals
   WHERE transaction_ref = NEW.transaction_ref
   LIMIT 1
   FOR UPDATE;

  IF FOUND THEN
    v_has_ref := true;
    IF v_ref.status = 'reserved' THEN
      UPDATE public.agency_referrals
         SET status = 'settled',
             paid_amount = NEW.amount,
             settled_at = now()
       WHERE id = v_ref.id;
      v_ref.status := 'settled';
    END IF;
  ELSIF NEW.child_device_id IS NOT NULL THEN
    -- b) Automatic renewal attribution: look up earliest settled referral for this child device
    SELECT * INTO v_ref
      FROM public.agency_referrals
     WHERE child_device_id = NEW.child_device_id
       AND status = 'settled'
     ORDER BY settled_at ASC NULLS LAST, created_at ASC
     LIMIT 1;
    IF FOUND THEN
      v_has_ref := true;
    END IF;
  END IF;

  IF NOT v_has_ref OR v_ref.status <> 'settled' THEN
    RETURN NEW;
  END IF;

  -- 4. Load agency
  SELECT * INTO v_agency
    FROM public.agencies
   WHERE id = v_ref.agency_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  -- 5. Determine tier: 'first' vs 'renewal'
  IF NEW.child_device_id IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.agency_commissions
     WHERE child_device_id = NEW.child_device_id
       AND status <> 'void'
       AND transaction_ref <> NEW.transaction_ref
  ) THEN
    v_tier := 'renewal';
  ELSE
    v_tier := 'first';
  END IF;

  IF v_tier = 'renewal' AND NOT COALESCE(v_agency.renewal_commission_enabled, true) THEN
    RETURN NEW;
  END IF;

  -- 6. Load plan metadata (for duration-specific override matching)
  IF NEW.plan_id IS NOT NULL THEN
    SELECT * INTO v_plan FROM public.plans WHERE id = NEW.plan_id;
    IF FOUND THEN
      v_has_plan := true;
    END IF;
  END IF;

  v_disp_currency := COALESCE(NULLIF(NEW.display_currency, ''), 'IDR');
  v_disp_amount   := COALESCE(NEW.display_amount, NEW.amount);

  -- 7. Check per-currency / per-duration agency rate override
  IF v_has_plan AND v_plan.duration_months IS NOT NULL THEN
    SELECT * INTO v_override
      FROM public.agency_rate_overrides
     WHERE agency_id = v_agency.id
       AND currency = v_disp_currency
       AND duration_months = v_plan.duration_months
     LIMIT 1;
    IF FOUND THEN
      v_has_override := true;
    END IF;
  END IF;

  IF NOT v_has_override THEN
    SELECT * INTO v_override
      FROM public.agency_rate_overrides
     WHERE agency_id = v_agency.id
       AND currency = v_disp_currency
       AND duration_months IS NULL
     LIMIT 1;
    IF FOUND THEN
      v_has_override := true;
    END IF;
  END IF;

  -- 8. Resolve commission kind & value for the active tier
  IF v_has_override THEN
    IF v_tier = 'renewal' THEN
      v_kind := v_override.renewal_kind;
      v_val  := v_override.renewal_value;
    ELSE
      v_kind := v_override.first_kind;
      v_val  := v_override.first_value;
    END IF;
    v_fx := COALESCE(NULLIF(NEW.fx_rate_to_idr, 0), 1);
  ELSE
    IF v_tier = 'renewal' THEN
      v_kind := COALESCE(v_agency.renewal_commission_kind, 'percent');
      v_val  := COALESCE(v_agency.renewal_commission_value, 5);
    ELSE
      v_kind := COALESCE(v_agency.commission_kind, 'percent');
      v_val  := COALESCE(v_agency.commission_value, 10);
    END IF;

    IF COALESCE(v_agency.currency, 'IDR') = 'IDR' THEN
      v_fx := 1;
    ELSIF COALESCE(v_agency.currency, 'IDR') = v_disp_currency AND COALESCE(NEW.fx_rate_to_idr, 0) > 0 THEN
      v_fx := NEW.fx_rate_to_idr;
    ELSE
      SELECT COALESCE(qris_rate_to_idr, 1) INTO v_fx
        FROM public.currency_configs
       WHERE currency = COALESCE(v_agency.currency, 'IDR');
      v_fx := COALESCE(v_fx, 1);
    END IF;
  END IF;

  IF COALESCE(v_val, 0) <= 0 THEN
    RETURN NEW;
  END IF;

  -- 9. Calculate commission amount in settlement IDR
  IF v_kind = 'percent' THEN
    v_base := round((NEW.amount * v_val) / 100.0, 2);
  ELSE
    v_base := LEAST(round(v_val * v_fx, 2), NEW.amount);
  END IF;

  IF v_base <= 0 THEN
    RETURN NEW;
  END IF;

  -- 10. Anti-fraud review check:
  --     Only flag 'first' tier if the device already had an earlier non-referred paid tx
  IF v_tier = 'first' AND NEW.child_device_id IS NOT NULL THEN
    SELECT count(*) INTO v_prior_paid
      FROM public.transactions
     WHERE child_device_id = NEW.child_device_id
       AND status = 'paid'
       AND transaction_ref <> NEW.transaction_ref;
  ELSE
    v_prior_paid := 0;
  END IF;

  v_hold_until := now() + make_interval(days => GREATEST(0, v_agency.hold_days));
  IF v_prior_paid > 0 THEN
    v_status := 'review';
  ELSIF v_agency.hold_days = 0 THEN
    v_status := 'eligible';
  ELSE
    v_status := 'pending';
  END IF;

  INSERT INTO public.agency_commissions (
    agency_id, referral_id, discount_code_id, transaction_ref,
    child_device_id, plan_id,
    gross_amount, discount_amount, paid_amount,
    commission_kind, commission_rate, commission_amount,
    commission_tier, display_currency, display_paid_amount,
    status, hold_until, eligible_at
  ) VALUES (
    v_agency.id, v_ref.id, v_ref.discount_code_id, NEW.transaction_ref,
    NEW.child_device_id, NEW.plan_id,
    COALESCE(v_ref.original_amount, NEW.amount),
    CASE WHEN v_ref.transaction_ref = NEW.transaction_ref THEN COALESCE(v_ref.discount_amount, 0) ELSE 0 END,
    NEW.amount,
    v_kind, v_val, v_base,
    v_tier, v_disp_currency, v_disp_amount,
    v_status, v_hold_until,
    CASE WHEN v_status = 'eligible' THEN now() ELSE NULL END
  )
  ON CONFLICT DO NOTHING;

  RETURN NEW;
END;
$$;

COMMIT;

-- ============================================================================
-- Sensoria AAC — Parent Bio RPCs & Device Referral Attribution
--
-- WHY:
--   20260916_enable_core_rls.sql locked down `public.child_devices` from `anon`
--   (`REVOKE ALL ON public.child_devices FROM anon`) so mobile clients cannot
--   dump other families' phone numbers. Because of that, direct client
--   `.from('child_devices').upsert(...)` from ParentBioScreen failed silently.
--
--   These SECURITY DEFINER RPCs let the Parent app save & read ONLY its own
--   device's bio (`upsert_parent_bio`, `get_parent_bio`) while keeping
--   `child_devices` completely closed to bulk anon reads.
--
--   Also adds `devices.referred_by_code` + `record_device_referral` so deep-link
--   and Play Install Referrer affiliate/agent codes are persisted on the device
--   record for backend tracking even before checkout.
--
-- Idempotent: safe to re-run.
-- ============================================================================

BEGIN;

-- 1) Optional affiliate/agent referral attribution column on devices
ALTER TABLE public.devices
  ADD COLUMN IF NOT EXISTS referred_by_code text;

CREATE INDEX IF NOT EXISTS idx_devices_referred_by_code
  ON public.devices (referred_by_code)
  WHERE referred_by_code IS NOT NULL;

-- 2) SECURITY DEFINER RPC: upsert_parent_bio
CREATE OR REPLACE FUNCTION public.upsert_parent_bio(
  p_device_id uuid,
  p_name text,
  p_phone text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name text;
  v_phone text;
BEGIN
  IF p_device_id IS NULL THEN
    RAISE EXCEPTION 'p_device_id wajib diisi';
  END IF;

  v_name := left(btrim(coalesce(p_name, '')), 120);
  IF v_name = '' THEN
    RAISE EXCEPTION 'p_name wajib diisi';
  END IF;

  v_phone := NULLIF(left(btrim(regexp_replace(coalesce(p_phone, ''), '\s+', ' ', 'g')), 32), '');

  -- Ensure parent device row exists so FK child_devices_parent_device_id_fkey succeeds
  INSERT INTO public.devices (id, role, last_seen)
  VALUES (p_device_id, 'Parent', now())
  ON CONFLICT (id) DO UPDATE
    SET last_seen = now();

  INSERT INTO public.child_devices (parent_device_id, parent_name, parent_phone, updated_at)
  VALUES (p_device_id, v_name, v_phone, now())
  ON CONFLICT (parent_device_id) DO UPDATE
    SET parent_name = EXCLUDED.parent_name,
        parent_phone = EXCLUDED.parent_phone,
        updated_at = now();

  RETURN jsonb_build_object(
    'ok', true,
    'parent_device_id', p_device_id,
    'parent_name', v_name,
    'parent_phone', v_phone
  );
END;
$$;

-- 3) SECURITY DEFINER RPC: get_parent_bio (single device lookup only)
CREATE OR REPLACE FUNCTION public.get_parent_bio(
  p_device_id uuid
)
RETURNS TABLE (
  parent_name text,
  parent_phone text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_device_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT cd.parent_name, cd.parent_phone
    FROM public.child_devices cd
   WHERE cd.parent_device_id = p_device_id
   LIMIT 1;
END;
$$;

-- 4) SECURITY DEFINER RPC: record_device_referral (first-touch attribution)
CREATE OR REPLACE FUNCTION public.record_device_referral(
  p_device_id uuid,
  p_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code text;
BEGIN
  IF p_device_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'MISSING_DEVICE');
  END IF;

  v_code := upper(left(btrim(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9_-]', '', 'g')), 40));
  IF v_code = '' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'INVALID_CODE');
  END IF;

  INSERT INTO public.devices (id, role, referred_by_code, last_seen)
  VALUES (p_device_id, 'Parent', v_code, now())
  ON CONFLICT (id) DO UPDATE
    SET referred_by_code = coalesce(public.devices.referred_by_code, EXCLUDED.referred_by_code),
        last_seen = now();

  RETURN jsonb_build_object('ok', true, 'code', v_code);
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_parent_bio(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.upsert_parent_bio(uuid, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_parent_bio(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_parent_bio(uuid) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.record_device_referral(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_device_referral(uuid, text) TO anon, authenticated, service_role;

COMMIT;

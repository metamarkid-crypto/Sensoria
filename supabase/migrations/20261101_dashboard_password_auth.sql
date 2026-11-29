-- ============================================================================
-- Sensoria AAC — Dashboard password auth (database-issued credentials)
--
-- WHY: /admin and /partner used Supabase Auth (GoTrue) for sign-in. That made
-- the dashboard depend on Supabase email delivery (invites, reset links),
-- Supabase's password policy and its MFA, and it split the identity of a
-- dashboard user across `auth.users` + `admin_users` / `agency_users`.
--
-- This migration moves the whole credential to OUR database:
--
--   • admin_users.password_hash   — scrypt hash for Owner / Support admins
--   • agency_users.password_hash  — scrypt hash for partner agencies
--   • dashboard_sessions          — server-side session records; the browser
--                                   only holds an opaque random token whose
--                                   SHA-256 lives in this table (revocable).
--
-- The hash format is produced by admin/lib/password.ts and the operator CLI
-- admin/scripts/set-password.mjs:
--
--   scrypt$<N>$<r>$<p>$<salt base64url>$<key base64url>     (N=16384, r=8, p=1)
--
-- NOTE — this table is SERVICE-ROLE ONLY. RLS is enabled with no policies and
-- the anon/authenticated roles are revoked, so a browser Supabase client can
-- never read a password hash or mint a session. Only the Next.js server (which
-- already holds SUPABASE_SERVICE_ROLE_KEY) touches it.
--
-- Run in the Supabase SQL Editor. Idempotent: safe to re-run.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1) Credential columns on the admin allowlist.
--    `must_change_password` is TRUE for every row that has no hash yet: the
--    moment an Owner sets a first/temporary password, the member is forced to
--    pick their own before the dashboard renders.
-- ---------------------------------------------------------------------------
ALTER TABLE public.admin_users
  ADD COLUMN IF NOT EXISTS password_hash text,
  ADD COLUMN IF NOT EXISTS password_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

COMMENT ON COLUMN public.admin_users.password_hash IS
  'scrypt hash (lib/password.ts format). NULL = password not set yet — cannot sign in.';
COMMENT ON COLUMN public.admin_users.must_change_password IS
  'Force a password change on the next dashboard render (temp password from an Owner).';

-- ---------------------------------------------------------------------------
-- 2) Same credential columns on the partner allowlist.
-- ---------------------------------------------------------------------------
ALTER TABLE public.agency_users
  ADD COLUMN IF NOT EXISTS password_hash text,
  ADD COLUMN IF NOT EXISTS password_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

COMMENT ON COLUMN public.agency_users.password_hash IS
  'scrypt hash (lib/password.ts format). NULL = partner cannot sign in yet.';

-- ---------------------------------------------------------------------------
-- 3) Sessions. The cookie carries a 32-byte random token; only its SHA-256 is
--    stored, so a leaked database dump cannot be replayed against the panels.
--    One table for both panels, separated by `kind` — a partner cookie can
--    never satisfy an admin gate (and vice versa) because the lookup is
--    (kind, token_hash), never token alone.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.dashboard_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('admin', 'partner')),
  email text NOT NULL CHECK (email = lower(btrim(email))),
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  ip_address text,
  user_agent text
);

CREATE INDEX IF NOT EXISTS idx_dashboard_sessions_lookup
  ON public.dashboard_sessions (kind, token_hash);

CREATE INDEX IF NOT EXISTS idx_dashboard_sessions_email
  ON public.dashboard_sessions (kind, email);

CREATE INDEX IF NOT EXISTS idx_dashboard_sessions_expiry
  ON public.dashboard_sessions (expires_at);

ALTER TABLE public.dashboard_sessions ENABLE ROW LEVEL SECURITY;
-- SERVICE-ROLE ONLY: the dashboard server is the sole reader/writer.
-- Explicit grants so the table works even if this project's default
-- privileges differ from the Supabase defaults.
REVOKE ALL ON public.dashboard_sessions FROM anon, authenticated;
GRANT ALL ON public.dashboard_sessions TO service_role;

-- ---------------------------------------------------------------------------
-- 4) Nightly prune. Revoked rows are kept 7 days (useful when investigating a
--    lockout) and expired rows 30 days, so the table stays tiny even with a
--    browser per admin per day.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prune_dashboard_sessions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.dashboard_sessions
   WHERE expires_at < now() - interval '30 days'
      OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days');
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.prune_dashboard_sessions() FROM anon, authenticated;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'prune-dashboard-sessions',
      '17 4 * * *', -- daily 04:17 UTC
      $$SELECT public.prune_dashboard_sessions() WHERE pg_try_advisory_lock(918273647);$$
    );
  ELSE
    RAISE NOTICE 'pg_cron not enabled — schedule prune_dashboard_sessions() manually.';
  END IF;
END;
$cron$;

-- ---------------------------------------------------------------------------
-- 5) Bootstrap check: who can actually sign in right now?
--    Rows without a hash are allowlisted but passwordless — set one with:
--      node admin/scripts/set-password.mjs admin <email> <password> [--role owner|support]
-- ---------------------------------------------------------------------------
--   SELECT email, role, (password_hash IS NOT NULL) AS has_password,
--          must_change_password, last_login_at
--     FROM public.admin_users ORDER BY created_at;
--   SELECT email, agency_id, role, (password_hash IS NOT NULL) AS has_password
--     FROM public.agency_users ORDER BY created_at;
--   SELECT kind, email, expires_at, revoked_at FROM public.dashboard_sessions
--    ORDER BY created_at DESC LIMIT 10;
--
-- ROLLBACK (keep the data, stop new sessions): revoke the service role key
-- from the dashboard host and clear dashboard_sessions. The Supabase Auth
-- identities in auth.users are left untouched by this migration.
-- ============================================================================

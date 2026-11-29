import { createClient } from "@supabase/supabase-js";

/**
 * Server-only Supabase access for the dashboards.
 *
 * The panels no longer use Supabase Auth: sign-in is verified against the
 * password hashes in OUR database and the session lives in `dashboard_sessions`
 * (see lib/auth.ts, lib/session.ts and
 * supabase/migrations/20261101_dashboard_password_auth.sql).
 *
 * That leaves exactly one client:
 *
 *  • createServiceClient — SERVICE ROLE, bypasses RLS. Reserved STRICTLY for
 *    server-side code that has already verified the caller through
 *    requireAdmin() / requirePartner(). Never import this from a client
 *    component; the key lives only in server env vars.
 */

export function createServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    throw new Error(
      "supabase: NEXT_PUBLIC_SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY wajib di-set.",
    );
  }

  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

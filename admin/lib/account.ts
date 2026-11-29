import { createServiceClient } from "@/lib/supabase/server";
import { hashPassword, passwordProblem, verifyPassword } from "@/lib/password";
import { currentSessionToken, getSession, revokeSessions } from "@/lib/session";
import { writeAudit } from "@/lib/audit";
import { checkAllowed, recordFailure, resetFailures } from "@/lib/rate-limit";
import type { SessionKind } from "./sessionConstants";

/**
 * Self-service password change for either panel.
 *
 * Shared by /admin/account and /partner/account so the two dashboards cannot
 * drift apart on policy or session handling:
 *
 *  1. the session must still be live (email comes from the session, never
 *     from the form),
 *  2. the CURRENT password must verify against the stored scrypt hash,
 *  3. the new password must satisfy the policy and differ from the old one,
 *  4. the hash is replaced, `must_change_password` cleared, and every OTHER
 *     session of that email is revoked — the browser doing the change stays
 *     signed in.
 */

export type ChangePasswordCode =
  | "missing"
  | "wrong"
  | "policy"
  | "mismatch"
  | "unchanged"
  | "rate_limited"
  | "server";

export async function changeOwnPassword(
  kind: SessionKind,
  input: { current: string; next: string; confirm: string },
): Promise<{ ok: boolean; code: ChangePasswordCode }> {
  const table = kind === "admin" ? "admin_users" : "agency_users";

  const session = await getSession(kind);
  if (!session) return { ok: false, code: "server" };

  const rlKey = `acct:${kind}:${session.email.toLowerCase()}`;
  if (!checkAllowed("identifier", rlKey).allowed) {
    return { ok: false, code: "rate_limited" };
  }

  const current = input.current;
  const next = input.next;

  if (!current || !next) return { ok: false, code: "missing" };
  if (next !== input.confirm) return { ok: false, code: "mismatch" };

  const problem = passwordProblem(next);
  if (problem) return { ok: false, code: "policy" };
  if (next === current) return { ok: false, code: "unchanged" };

  const db = createServiceClient();
  const { data, error } = await db
    .from(table)
    .select("email, password_hash")
    .eq("email", session.email.toLowerCase())
    .maybeSingle();

  if (error) {
    console.error(`[account] ${table} lookup failed:`, error.message);
    return { ok: false, code: "server" };
  }
  if (!data) return { ok: false, code: "server" };

  // Verifying the current password is what stops a stolen cookie from
  // becoming a permanent account takeover.
  const valid = await verifyPassword(current, data.password_hash);
  if (!valid) {
    recordFailure("identifier", rlKey);
    return { ok: false, code: "wrong" };
  }
  resetFailures(rlKey);

  const now = new Date().toISOString();
  const { error: updateError } = await db
    .from(table)
    .update({
      password_hash: await hashPassword(next),
      password_updated_at: now,
      must_change_password: false,
      updated_at: now,
    })
    .eq("email", session.email.toLowerCase());

  if (updateError) {
    console.error(`[account] ${table} password update failed:`, updateError.message);
    return { ok: false, code: "server" };
  }

  // Keep the browser that just changed the password, drop every other one.
  await revokeSessions(kind, session.email, await currentSessionToken(kind));

  await writeAudit({
    action: "password_changed",
    scope: kind === "admin" ? "auth.login" : "auth.partner",
    description: `${kind === "admin" ? "Admin" : "Partner"} changed their own password: ${session.email}`,
    actorEmail: session.email,
    metadata: { panel: kind },
  });

  return { ok: true, code: "server" };
}

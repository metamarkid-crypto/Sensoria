"use server";

import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
import { checkAllowed, recordFailure, resetFailures } from "@/lib/rate-limit";
import { getLoginClientIp, getLoginUserAgent } from "@/lib/auth";
import { burnPasswordCheck, verifyPassword } from "@/lib/password";
import { createSession, destroySession } from "@/lib/session";
import { writeAudit } from "@/lib/audit";

const LOGIN = "/admin/login";

/**
 * Admin sign-in — verified against `admin_users.password_hash` (scrypt), NOT
 * Supabase Auth.
 *
 * Order matters:
 *   1. rate limit both the email and the IP (and a global failure budget),
 *   2. look the email up on the allowlist — an unknown address never gets a
 *      hash comparison, and still burns one scrypt run so the response time
 *      does not reveal whether the account exists,
 *   3. constant-time password verification,
 *   4. issue a `dashboard_sessions` row + httpOnly cookie (lib/session.ts).
 */
export async function signInAction(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) redirect(`${LOGIN}?error=missing`);

  const ip = await getLoginClientIp();

  // ── 1) Rate limit BEFORE any hashing/DB work ──────────────────────────────
  const pre =
    checkAllowed("identifier", email).allowed &&
    checkAllowed("identifier", ip).allowed &&
    checkAllowed("global", "").allowed;

  if (!pre) {
    await writeAudit({
      action: "login_rate_limited",
      scope: "auth.login",
      description: `Rate limiter blocked a sign-in attempt for ${email}`,
      actorEmail: email,
      metadata: { ip },
    });
    redirect(`${LOGIN}?error=rate_limited`);
  }

  const db = createServiceClient();
  const { data, error } = await db
    .from("admin_users")
    .select("email, role, password_hash, must_change_password")
    .eq("email", email)
    .maybeSingle();

  if (error) {
    // 42703 = the password migration has not been applied. This is an operator
    // problem, not a credential problem — say so in the logs, not to the user.
    console.error(
      error.code === "42703"
        ? "[login] admin_users has no password_hash — run supabase/migrations/20261101_dashboard_password_auth.sql"
        : `[login] admin lookup failed: ${error.message}`,
    );
    recordFailure("global", "");
    redirect(`${LOGIN}?error=server`);
  }

  // ── 2) Allowlist pre-check (no account enumeration) ───────────────────────
  if (!data) {
    await burnPasswordCheck(password);
    recordFailure("identifier", email);
    recordFailure("identifier", ip);
    recordFailure("global", "");
    await writeAudit({
      action: "login_failed",
      scope: "auth.login",
      description: `Sign-in refused — ${email} is not on the admin allowlist`,
      actorEmail: email,
      metadata: { ip, reason: "not_allowlisted" },
    });
    redirect(`${LOGIN}?error=invalid`);
  }

  if (!data.password_hash) {
    await burnPasswordCheck(password);
    recordFailure("identifier", email);
    recordFailure("identifier", ip);
    recordFailure("global", "");
    await writeAudit({
      action: "login_failed",
      scope: "auth.login",
      description: `Sign-in refused — no password set for ${email}`,
      actorEmail: email,
      metadata: { ip, reason: "no_password" },
    });
    redirect(`${LOGIN}?error=no_password`);
  }

  // ── 3) Real credential check ──────────────────────────────────────────────
  const valid = await verifyPassword(password, String(data.password_hash));

  if (!valid) {
    recordFailure("identifier", email);
    recordFailure("identifier", ip);
    recordFailure("global", "");
    await writeAudit({
      action: "login_failed",
      scope: "auth.login",
      description: `Failed sign-in for ${email}`,
      actorEmail: email,
      metadata: { ip, reason: "invalid_credentials" },
    });
    redirect(`${LOGIN}?error=invalid`);
  }

  resetFailures(email);

  // ── 4) Session ────────────────────────────────────────────────────────────
  const now = new Date().toISOString();
  await db
    .from("admin_users")
    .update({ last_login_at: now, updated_at: now })
    .eq("email", email)
    .then(
      () => undefined,
      () => undefined,
    );

  try {
    await createSession("admin", email, { ip, userAgent: await getLoginUserAgent() });
  } catch (err) {
    console.error("[login] could not create session:", err);
    await writeAudit({
      action: "login_failed",
      scope: "auth.login",
      description: `Password accepted but no session could be created for ${email}`,
      actorEmail: email,
      metadata: { ip, reason: "session_store" },
    });
    redirect(`${LOGIN}?error=server`);
  }

  await writeAudit({
    action: "login_succeeded",
    scope: "auth.login",
    description: `Admin signed in: ${email} (${data.role ?? "support"})`,
    actorEmail: email,
    metadata: { ip },
  });

  redirect(data.must_change_password ? "/admin/account?force=1" : "/admin");
}

export async function signOutAction() {
  const { getAdminOrNull } = await import("@/lib/auth");
  // Read the actor BEFORE the session row is revoked, otherwise the audit
  // helper cannot resolve who this was.
  const admin = await getAdminOrNull().catch(() => null);

  await destroySession("admin");

  if (admin) {
    await writeAudit({
      action: "logout",
      scope: "auth.login",
      description: `Admin signed out: ${admin.email}`,
      actorEmail: admin.email,
      metadata: { ip: await getLoginClientIp() },
    }).catch(() => undefined);
  }

  redirect(LOGIN);
}

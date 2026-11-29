"use server";

import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
import { checkAllowed, recordFailure, resetFailures } from "@/lib/rate-limit";
import { getLoginClientIp, getLoginUserAgent } from "@/lib/auth";
import { burnPasswordCheck, verifyPassword } from "@/lib/password";
import { createSession, destroySession } from "@/lib/session";
import { writeAudit } from "@/lib/audit";

const LOGIN = "/partner/login";

/**
 * Partner sign-in — verified against `agency_users.password_hash` (scrypt),
 * with the same rate limiting and allowlist-first ordering as the admin login.
 *
 * An admin account is NOT a partner account: this only ever reads
 * `agency_users`, and the session it mints is a 'partner' session that the
 * /admin gate ignores entirely.
 */
export async function partnerSignInAction(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) redirect(`${LOGIN}?error=missing`);

  const ip = await getLoginClientIp();
  const pre =
    checkAllowed("identifier", `partner:${email}`).allowed &&
    checkAllowed("identifier", `partner:${ip}`).allowed &&
    checkAllowed("global", "").allowed;

  if (!pre) {
    await writeAudit({
      action: "login_rate_limited",
      scope: "auth.partner",
      description: `Partner rate limiter blocked a sign-in attempt for ${email}`,
      actorEmail: email,
      metadata: { ip },
    });
    redirect(`${LOGIN}?error=rate_limited`);
  }

  const db = createServiceClient();
  const { data, error } = await db
    .from("agency_users")
    .select("email, agency_id, role, password_hash, must_change_password")
    .eq("email", email)
    .maybeSingle();

  if (error) {
    console.error(
      error.code === "42703"
        ? "[login] agency_users has no password_hash — run supabase/migrations/20261101_dashboard_password_auth.sql"
        : `[login] agency lookup failed: ${error.message}`,
    );
    recordFailure("global", "");
    redirect(`${LOGIN}?error=server`);
  }

  if (!data) {
    await burnPasswordCheck(password);
    recordFailure("identifier", `partner:${email}`);
    recordFailure("identifier", `partner:${ip}`);
    recordFailure("global", "");
    await writeAudit({
      action: "login_failed",
      scope: "auth.partner",
      description: `Partner sign-in refused — ${email} is not linked to an agency`,
      actorEmail: email,
      metadata: { ip, reason: "not_allowlisted" },
    });
    redirect(`${LOGIN}?error=invalid`);
  }

  if (!data.password_hash) {
    await burnPasswordCheck(password);
    recordFailure("identifier", `partner:${email}`);
    recordFailure("identifier", `partner:${ip}`);
    recordFailure("global", "");
    await writeAudit({
      action: "login_failed",
      scope: "auth.partner",
      description: `Partner sign-in refused — no password set for ${email}`,
      actorEmail: email,
      metadata: { ip, reason: "no_password" },
    });
    redirect(`${LOGIN}?error=no_password`);
  }

  const valid = await verifyPassword(password, String(data.password_hash));

  if (!valid) {
    recordFailure("identifier", `partner:${email}`);
    recordFailure("identifier", `partner:${ip}`);
    recordFailure("global", "");
    await writeAudit({
      action: "login_failed",
      scope: "auth.partner",
      description: `Failed partner sign-in for ${email}`,
      actorEmail: email,
      metadata: { ip, reason: "invalid_credentials" },
    });
    redirect(`${LOGIN}?error=invalid`);
  }

  resetFailures(`partner:${email}`);

  const now = new Date().toISOString();
  await db
    .from("agency_users")
    .update({ last_login_at: now, updated_at: now })
    .eq("email", email)
    .then(
      () => undefined,
      () => undefined,
    );

  try {
    await createSession("partner", email, { ip, userAgent: await getLoginUserAgent() });
  } catch (err) {
    console.error("[login] could not create partner session:", err);
    await writeAudit({
      action: "login_failed",
      scope: "auth.partner",
      description: `Password accepted but no session could be created for ${email}`,
      actorEmail: email,
      metadata: { ip, reason: "session_store" },
    });
    redirect(`${LOGIN}?error=server`);
  }

  await writeAudit({
    action: "login_succeeded",
    scope: "auth.partner",
    description: `Partner signed in: ${email} (agency ${data.agency_id})`,
    actorEmail: email,
    metadata: { ip, agency_id: data.agency_id },
  });

  redirect(data.must_change_password ? "/partner/account?force=1" : "/partner");
}

export async function partnerSignOutAction() {
  const { getPartnerOrNull } = await import("@/lib/agencyAuth");
  const partner = await getPartnerOrNull().catch(() => null);

  await destroySession("partner");

  if (partner) {
    await writeAudit({
      action: "logout",
      scope: "auth.partner",
      description: `Partner signed out: ${partner.email}`,
      actorEmail: partner.email,
      metadata: { ip: await getLoginClientIp() },
    }).catch(() => undefined);
  }

  redirect(LOGIN);
}

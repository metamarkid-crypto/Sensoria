import { cache } from "react";
import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/session";
import { LOGIN_PATH } from "@/lib/sessionConstants";

/**
 * Partner (agency) authentication for /partner — PASSWORD AUTH IN OUR OWN DB.
 *
 * Deliberately separate from admin auth:
 *   • the allowlist is `agency_users` (one agency per email), NOT admin_users,
 *     and the cookie is a different one (`sensoria_partner_session`), so an
 *     agency login can never reach /admin and an admin is not automatically a
 *     partner;
 *   • the agency id returned here is the ONLY agency a partner page may read;
 *     every query filters by it. A browser-supplied id is never trusted.
 *
 * Credentials live in `agency_users.password_hash` (scrypt, lib/password.ts);
 * the session row lives in `dashboard_sessions` with kind='partner'. See
 * supabase/migrations/20261101_dashboard_password_auth.sql.
 */

export interface PartnerUser {
  email: string;
  agencyId: string;
  agencyName: string;
  agencyStatus: "active" | "paused" | "terminated";
  code: string | null;
  role: "owner" | "staff";
  /** True while the account still uses a password set by the Owner. */
  mustChangePassword: boolean;
}

interface MemberRow {
  email: string;
  agency_id: string;
  role: string | null;
  must_change_password: boolean | null;
}

interface AgencyRow {
  id: string;
  name: string;
  status: string;
}

/** Allowlist row for a signed-in partner email, or null. */
const findMember = cache(async (email: string): Promise<{
  member: MemberRow | null;
  agency: AgencyRow | null;
}> => {
  const db = createServiceClient();
  const { data, error } = await db
    .from("agency_users")
    .select("email, agency_id, role, must_change_password")
    .eq("email", email.trim().toLowerCase())
    .maybeSingle();

  if (error) {
    if (error.code === "42703") {
      console.error(
        "[agencyAuth] agency_users has no password columns — run supabase/migrations/20261101_dashboard_password_auth.sql",
      );
    } else {
      console.error("[agencyAuth] member lookup failed:", error.message);
    }
    return { member: null, agency: null };
  }
  if (!data) return { member: null, agency: null };

  const member = data as MemberRow;
  const { data: agency } = await db
    .from("agencies")
    .select("id, name, status")
    .eq("id", member.agency_id)
    .maybeSingle();

  return { member, agency: (agency as AgencyRow | null) ?? null };
});

const partnerCode = cache(async (agencyId: string): Promise<string | null> => {
  const db = createServiceClient();
  const { data } = await db
    .from("discount_codes")
    .select("code")
    .eq("agency_id", agencyId)
    .maybeSingle();
  return data?.code ?? null;
});

/** Redirect to the partner login unless the caller is an allowlisted agency. */
export async function requirePartner(): Promise<PartnerUser> {
  const session = await getSession("partner");
  if (!session) redirect(`${LOGIN_PATH.partner}?expired=1`);

  const { member, agency } = await findMember(session.email);
  if (!member || !agency) redirect(`${LOGIN_PATH.partner}?denied=1`);

  if (member.must_change_password) redirect("/partner/account?force=1");

  return {
    email: String(member.email),
    agencyId: agency.id,
    agencyName: agency.name,
    agencyStatus: agency.status as PartnerUser["agencyStatus"],
    code: await partnerCode(agency.id),
    role: member.role === "owner" ? "owner" : "staff",
    mustChangePassword: false,
  };
}

/**
 * Non-redirecting variant for the account page (`allowMustChangePassword: true`)
 * or API routes (default `false` so un-rotated temp passwords are rejected).
 */
export async function getPartnerOrNull(
  opts: { allowMustChangePassword?: boolean } = {},
): Promise<PartnerUser | null> {
  const session = await getSession("partner");
  if (!session) return null;

  const { member, agency } = await findMember(session.email);
  if (!member || !agency) return null;
  const mustChange = member.must_change_password === true;
  if (mustChange && !opts.allowMustChangePassword) return null;

  return {
    email: String(member.email),
    agencyId: agency.id,
    agencyName: agency.name,
    agencyStatus: agency.status as PartnerUser["agencyStatus"],
    code: await partnerCode(agency.id),
    role: member.role === "owner" ? "owner" : "staff",
    mustChangePassword: mustChange,
  };
}

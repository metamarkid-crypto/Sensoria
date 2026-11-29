import { createServiceClient } from "@/lib/supabase/server";
import { rangePage } from "@/lib/paging";

/**
 * Agency referral partners (sekolah / terapis) — read layer.
 *
 * See supabase/migrations/20261029_agency_referrals.sql. The money rules live
 * in Postgres (agency_evaluate / agency_reserve_referral / commission
 * triggers); this module only shapes reads for the two dashboards and never
 * computes a commission amount itself.
 *
 * Numeric columns arrive from PostgREST as strings — always pass them through
 * Number() before doing arithmetic or formatting.
 */

export const AGENCY_KINDS = ["school", "therapist", "clinic", "other"] as const;
export type AgencyKind = (typeof AGENCY_KINDS)[number];

export const AGENCY_STATUSES = ["active", "paused", "terminated"] as const;
export type AgencyStatus = (typeof AGENCY_STATUSES)[number];

export type CommissionStatus = "pending" | "eligible" | "paid" | "void" | "review";
export type ReferralStatus = "reserved" | "settled" | "released" | "void";

import type { SupportedCurrency } from "@/lib/types";

export type PayoutMethod = "bank_transfer" | "ewallet" | "duitnow" | "paynow" | "wise";

export interface AgencyRow {
  id: string;
  name: string;
  kind: AgencyKind;
  contact_name: string | null;
  contact_email: string;
  contact_phone: string | null;
  city: string | null;
  status: AgencyStatus;
  currency?: SupportedCurrency;
  commission_kind: "percent" | "amount";
  commission_value: string | number;
  renewal_commission_enabled?: boolean;
  renewal_commission_kind?: "percent" | "amount";
  renewal_commission_value?: string | number;
  commission_hold_days: number;
  min_payout: string | number;
  max_referrals: number | null;
  discount_enabled: boolean;
  discount_kind: "percent" | "amount";
  discount_value: string | number;
  discount_max: string | number | null;
  min_device_age_hours: number;
  daily_review_threshold: number;
  commission_slots_packs: boolean;
  payout_method?: PayoutMethod | null;
  payout_bank_name?: string | null;
  payout_account_number?: string | null;
  payout_account_holder?: string | null;
  payout_swift_code?: string | null;
  payout_updated_at?: string | null;
  code_id: string | null;
  started_at: string;
  ends_at: string | null;
  note: string | null;
  created_by_email: string | null;
  created_at: string;
  updated_at: string;
}

export interface AgencyRateOverrideRow {
  id: string;
  agency_id: string;
  currency: SupportedCurrency;
  duration_months: number | null;
  first_kind: "percent" | "amount";
  first_value: string | number;
  renewal_kind: "percent" | "amount";
  renewal_value: string | number;
  discount_kind: "percent" | "amount" | null;
  discount_value: string | number | null;
  discount_max: string | number | null;
  created_at: string;
  updated_at: string;
}

export interface AgencyCodeRow {
  id: string;
  code: string;
  is_active: boolean;
  agency_id: string | null;
}

export interface AgencySummary {
  agency_id: string;
  name: string;
  status: AgencyStatus;
  code: string | null;
  settled_referrals: number | string;
  pending_referrals: number | string;
  gross_paid: number | string;
  commission_pending: number | string;
  commission_eligible: number | string;
  commission_paid: number | string;
  commission_review: number | string;
}

export interface AgencyMemberRow {
  email: string;
  agency_id: string;
  role: "owner" | "staff";
  created_at: string;
  /** Scrypt hash — only its presence is ever rendered, never the value. */
  password_hash?: string | null;
  /** True while the login still uses the Owner-set temporary password. */
  must_change_password?: boolean | null;
  last_login_at?: string | null;
}

export interface AgencyCommissionRow {
  id: string;
  agency_id: string;
  transaction_ref: string;
  child_device_id: string | null;
  plan_id: string | null;
  gross_amount: string | number;
  discount_amount: string | number;
  paid_amount: string | number;
  commission_kind: "percent" | "amount";
  commission_value: string | number;
  commission_rate?: string | number;
  commission_amount: string | number;
  commission_tier?: "first" | "renewal";
  display_currency?: SupportedCurrency;
  display_paid_amount?: string | number;
  status: CommissionStatus;
  risk_flags: string[] | null;
  hold_until: string;
  payout_id: string | null;
  paid_at: string | null;
  void_reason: string | null;
  created_at: string;
}

export interface AgencyReferralRow {
  id: string;
  agency_id: string;
  transaction_ref: string;
  child_device_id: string;
  plan_id: string | null;
  original_amount: string | number;
  discount_amount: string | number;
  final_amount: string | number;
  status: ReferralStatus;
  settled_at: string | null;
  created_at: string;
}

export interface AgencyPayoutRow {
  id: string;
  agency_id: string;
  period_start: string;
  period_end: string;
  amount: string | number;
  status: "draft" | "paid" | "cancelled";
  method: string | null;
  reference: string | null;
  paid_at: string | null;
  note: string | null;
  created_by_email: string | null;
  created_at: string;
}

export const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** Escape user input for a PostgREST `ilike` pattern. */
function likeSafe(raw: string): string {
  return raw.replace(/[,()*%\\]/g, " ").trim().slice(0, 80);
}

/**
 * One page of agencies plus their code and commission rollup.
 * PostgREST cannot join the view in one request without knowing the FK name,
 * so this is three small queries over at most `pageSize` ids.
 */
export async function listAgencies(opts: {
  page: number;
  pageSize: number;
  q?: string;
  status?: string;
}): Promise<{
  agencies: AgencyRow[];
  codes: Record<string, AgencyCodeRow>;
  summaries: Record<string, AgencySummary>;
  total: number;
  page: number;
}> {
  const db = createServiceClient();
  const q = likeSafe(opts.q ?? "");
  const status = (AGENCY_STATUSES as readonly string[]).includes(opts.status ?? "")
    ? opts.status
    : undefined;

  const base = () => {
    let query = db.from("agencies").select("*", { count: "exact" });
    if (status) query = query.eq("status", status);
    if (q) query = query.ilike("name", `%${q}%`);
    return query;
  };

  const result = await rangePage<AgencyRow>({
    page: opts.page,
    pageSize: opts.pageSize,
    fetchRange: (from, to) =>
      base()
        .order("created_at", { ascending: false })
        .range(from, to) as unknown as PromiseLike<{
        data: AgencyRow[] | null;
        count?: number | null;
        error: { code?: string; message: string } | null;
      }>,
    countRows: async () => {
      // A separate builder: the chained builder above lost the `select`
      // overload that accepts head+count, so count from a fresh query with the
      // same filters instead of mutating a single-use builder.
      let query = db.from("agencies").select("id", { count: "exact", head: true });
      if (status) query = query.eq("status", status);
      if (q) query = query.ilike("name", `%${q}%`);
      const { count } = await query;
      return count ?? 0;
    },
  });

  const ids = result.rows.map((a) => a.id);
  const codes: Record<string, AgencyCodeRow> = {};
  const summaries: Record<string, AgencySummary> = {};
  if (ids.length > 0) {
    const [codeRes, summaryRes] = await Promise.all([
      db.from("discount_codes").select("id, code, is_active, agency_id").in("agency_id", ids),
      db.from("v_agency_commission_summary").select("*").in("agency_id", ids),
    ]);
    for (const row of (codeRes.data ?? []) as AgencyCodeRow[]) {
      if (row.agency_id) codes[row.agency_id] = row;
    }
    for (const row of (summaryRes.data ?? []) as AgencySummary[]) {
      summaries[row.agency_id] = row;
    }
  }

  return { agencies: result.rows, codes, summaries, total: result.total, page: result.page };
}

/** Everything the detail page needs for one agency. */
export async function getAgency(id: string): Promise<{
  agency: AgencyRow | null;
  code: AgencyCodeRow | null;
  members: AgencyMemberRow[];
  summary: AgencySummary | null;
  payouts: AgencyPayoutRow[];
}> {
  const db = createServiceClient();
  const { data: agency } = await db.from("agencies").select("*").eq("id", id).maybeSingle();
  if (!agency) {
    return { agency: null, code: null, members: [], summary: null, payouts: [] };
  }

  const [codeRes, membersRes, summaryRes, payoutsRes] = await Promise.all([
    db.from("discount_codes").select("id, code, is_active, agency_id").eq("agency_id", id).maybeSingle(),
    db.from("agency_users").select("*").eq("agency_id", id).order("created_at"),
    db.from("v_agency_commission_summary").select("*").eq("agency_id", id).maybeSingle(),
    db
      .from("agency_commission_payouts")
      .select("*")
      .eq("agency_id", id)
      .order("created_at", { ascending: false })
      .limit(20),
  ]);

  return {
    agency: agency as AgencyRow,
    code: (codeRes.data as AgencyCodeRow | null) ?? null,
    members: (membersRes.data ?? []) as AgencyMemberRow[],
    summary: (summaryRes.data as AgencySummary | null) ?? null,
    payouts: (payoutsRes.data ?? []) as AgencyPayoutRow[],
  };
}

/** Paged commission ledger for one agency. */
export async function getAgencyCommissions(
  agencyId: string,
  opts: { page: number; pageSize: number; status?: string },
): Promise<{ rows: AgencyCommissionRow[]; total: number; page: number }> {
  const db = createServiceClient();
  const statuses = ["pending", "eligible", "paid", "void", "review"];
  const status = statuses.includes(opts.status ?? "") ? opts.status : undefined;

  const base = () => {
    let query = db
      .from("agency_commissions")
      .select("*", { count: "exact" })
      .eq("agency_id", agencyId);
    if (status) query = query.eq("status", status);
    return query;
  };

  const result = await rangePage<AgencyCommissionRow>({
    page: opts.page,
    pageSize: opts.pageSize,
    fetchRange: (from, to) =>
      base()
        .order("created_at", { ascending: false })
        .range(from, to) as unknown as PromiseLike<{
        data: AgencyCommissionRow[] | null;
        count?: number | null;
        error: { code?: string; message: string } | null;
      }>,
    countRows: async () => {
      let query = db
        .from("agency_commissions")
        .select("id", { count: "exact", head: true })
        .eq("agency_id", agencyId);
      if (status) query = query.eq("status", status);
      const { count } = await query;
      return count ?? 0;
    },
  });

  return { rows: result.rows, total: result.total, page: result.page };
}

/** Paged attribution list for one agency. */
export async function getAgencyReferrals(
  agencyId: string,
  opts: { page: number; pageSize: number },
): Promise<{ rows: AgencyReferralRow[]; total: number; page: number }> {
  const db = createServiceClient();

  const base = () =>
    db.from("agency_referrals").select("*", { count: "exact" }).eq("agency_id", agencyId);

  const result = await rangePage<AgencyReferralRow>({
    page: opts.page,
    pageSize: opts.pageSize,
    fetchRange: (from, to) =>
      base()
        .order("created_at", { ascending: false })
        .range(from, to) as unknown as PromiseLike<{
        data: AgencyReferralRow[] | null;
        count?: number | null;
        error: { code?: string; message: string } | null;
      }>,
    countRows: async () => {
      const { count } = await db
        .from("agency_referrals")
        .select("id", { count: "exact", head: true })
        .eq("agency_id", agencyId);
      return count ?? 0;
    },
  });

  return { rows: result.rows, total: result.total, page: result.page };
}

/** Commission rows ready to be paid out (eligible only — never pending/review). */
export async function getEligibleCommissions(agencyId: string): Promise<AgencyCommissionRow[]> {
  const db = createServiceClient();
  const { data } = await db
    .from("agency_commissions")
    .select("*")
    .eq("agency_id", agencyId)
    .eq("status", "eligible")
    .order("created_at")
    .limit(500);
  return (data ?? []) as AgencyCommissionRow[];
}

/** Blocklist entries for one agency (device ids only — no PII shown). */
export async function getAgencyBlocks(agencyId: string) {
  const db = createServiceClient();
  const { data } = await db
    .from("agency_device_blocks")
    .select("agency_id, child_device_id, reason, created_at")
    .eq("agency_id", agencyId)
    .order("created_at", { ascending: false })
    .limit(50);
  return (data ?? []) as Array<{
    agency_id: string;
    child_device_id: string;
    reason: string;
    created_at: string;
  }>;
}

/** Payout history for the partner dashboard (own agency only). */
export async function getPartnerPayouts(agencyId: string): Promise<AgencyPayoutRow[]> {
  const db = createServiceClient();
  const { data } = await db
    .from("agency_commission_payouts")
    .select("*")
    .eq("agency_id", agencyId)
    .order("created_at", { ascending: false })
    .limit(50);
  return (data ?? []) as AgencyPayoutRow[];
}

/** Per-currency / per-duration commission & discount overrides for one agency. */
export async function getAgencyRateOverrides(agencyId: string): Promise<AgencyRateOverrideRow[]> {
  const db = createServiceClient();
  const { data, error } = await db
    .from("agency_rate_overrides")
    .select("*")
    .eq("agency_id", agencyId)
    .order("currency", { ascending: true })
    .order("duration_months", { ascending: true, nullsFirst: true });
  if (error || !data) return [];
  return data as AgencyRateOverrideRow[];
}

/**
 * Partner dashboard aggregate. Uses the same view as the admin, but the caller
 * MUST pass the agency id resolved from the signed-in email — never a value
 * that came from the browser.
 */
export async function getPartnerOverview(agencyId: string) {
  const db = createServiceClient();
  const [agencyRes, codeRes, summaryRes, recentRes, referralsRes] = await Promise.all([
    db.from("agencies").select("*").eq("id", agencyId).maybeSingle(),
    db.from("discount_codes").select("id, code, is_active, agency_id").eq("agency_id", agencyId).maybeSingle(),
    db.from("v_agency_commission_summary").select("*").eq("agency_id", agencyId).maybeSingle(),
    db
      .from("agency_commissions")
      .select("*")
      .eq("agency_id", agencyId)
      .order("created_at", { ascending: false })
      .limit(5),
    db
      .from("agency_referrals")
      .select("*")
      .eq("agency_id", agencyId)
      .order("created_at", { ascending: false })
      .limit(5),
  ]);

  return {
    agency: (agencyRes.data as AgencyRow | null) ?? null,
    code: (codeRes.data as AgencyCodeRow | null) ?? null,
    summary: (summaryRes.data as AgencySummary | null) ?? null,
    recentCommissions: (recentRes.data ?? []) as AgencyCommissionRow[],
    recentReferrals: (referralsRes.data ?? []) as AgencyReferralRow[],
  };
}

export type ApplicationStatus = "pending" | "approved" | "rejected";

export interface AgencyApplicationRow {
  id: string;
  name: string;
  kind: AgencyKind;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  city: string;
  website_or_social: string | null;
  estimated_reach: string | null;
  notes: string | null;
  status: ApplicationStatus;
  rejection_reason: string | null;
  approved_agency_id: string | null;
  reviewed_by_email: string | null;
  reviewed_at: string | null;
  created_at: string;
}

export async function listAgencyApplications({
  status = "pending",
  page = 1,
  pageSize = 10,
}: {
  status?: string;
  page?: number;
  pageSize?: number;
} = {}): Promise<{
  applications: AgencyApplicationRow[];
  total: number;
  pendingCount: number;
  page: number;
  migrated: boolean;
}> {
  const db = createServiceClient();
  const validStatus = ["pending", "approved", "rejected"].includes(status) ? status : "";

  const countPendingRes = await db
    .from("agency_applications")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending");

  if (countPendingRes.error) {
    if (
      countPendingRes.error.code === "42P01" ||
      countPendingRes.error.code === "PGRST205" ||
      /agency_applications/i.test(countPendingRes.error.message ?? "")
    ) {
      return { applications: [], total: 0, pendingCount: 0, page: 1, migrated: false };
    }
    throw new Error(countPendingRes.error.message);
  }

  const paged = await rangePage<AgencyApplicationRow>({
    page,
    pageSize,
    fetchRange: (lo, hi) => {
      let query = db
        .from("agency_applications")
        .select("*", { count: "exact" })
        .order("created_at", { ascending: false })
        .range(lo, hi);
      if (validStatus) query = query.eq("status", validStatus);
      return query;
    },
    countRows: async () => {
      let q = db.from("agency_applications").select("id", { count: "exact", head: true });
      if (validStatus) q = q.eq("status", validStatus);
      const { count } = await q;
      return count ?? 0;
    },
  });

  return {
    applications: paged.rows,
    total: paged.total,
    pendingCount: countPendingRes.count ?? 0,
    page: paged.page,
    migrated: true,
  };
}


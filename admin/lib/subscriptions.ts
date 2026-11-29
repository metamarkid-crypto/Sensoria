import { createServiceClient } from "@/lib/supabase/server";
import { rangePage } from "@/lib/paging";
import type { PlanRow, SubscriptionRow, SubscriptionStatus } from "@/lib/types";

export interface SubOverviewItem {
  subscription: SubscriptionRow;
  childNickname: string | null;
  planName: string | null;
  planPrice: number | null;
  /** Projected expiry if a 1-month plan were stacked today (30.4375d/month). */
  projectedIfPlusOneMonth: string | null;
}

const AVG_DAYS_PER_MONTH = 30.4375;

/**
 * Same stacking rule as computeStackedExpiry() on the mobile client and
 * apply_plan_purchase() on the server — future end appends, past end restarts.
 */
export function computeStackedExpiry(
  currentEndAt: string | null,
  months: number,
  now = Date.now(),
): string {
  const endMs = currentEndAt ? new Date(currentEndAt).getTime() : NaN;
  const base = Number.isFinite(endMs) && endMs > now ? endMs : now;
  return new Date(base + months * AVG_DAYS_PER_MONTH * 86400_000).toISOString();
}

/** Rows per page for the subscriber table. */
export const SUB_PAGE_SIZE = 10;

export interface SubsQuery {
  page?: number;
  pageSize?: number;
  /** trial | active | expired | cancelled — anything else means "all". */
  status?: string;
  /** Child nickname / full name or a full device UUID. */
  q?: string;
}

export interface SubsOverview {
  plans: PlanRow[];
  items: SubOverviewItem[];
  total: number;
  page: number;
  pageSize: number;
}

const SUB_STATUSES = new Set(["trial", "active", "expired", "cancelled"]);

/**
 * Plan catalogue (small, always full) + ONE page of subscribers.
 *
 * The subscriber list used to ship the newest 500 subscriptions plus every
 * child profile on each render; the count and slice now happen in Postgres and
 * profiles are joined for the visible rows only.
 */
export async function getSubscriptionsOverview(
  opts: SubsQuery = {},
): Promise<SubsOverview> {
  const db = createServiceClient();
  const pageSize = Math.min(Math.max(opts.pageSize ?? SUB_PAGE_SIZE, 1), 100);
  const page = Math.max(1, Math.floor(opts.page ?? 1));

  const statusRaw = (opts.status ?? "").toLowerCase();
  const status = SUB_STATUSES.has(statusRaw) ? statusRaw : undefined;
  const q = (opts.q ?? "").replace(/[,()*%\\]/g, " ").trim().slice(0, 80);

  // Name search resolves to device ids first (no join inside a filter).
  let deviceIds: string[] | null = null;
  if (q) {
    const ids = new Set<string>();
    if (/^[0-9a-f-]{36}$/i.test(q)) ids.add(q);
    const { data: profiles } = await db
      .from("child_profiles")
      .select("device_id")
      .or(`nickname.ilike.%${q}%,full_name.ilike.%${q}%`)
      .limit(500);
    for (const p of (profiles ?? []) as Array<{ device_id: string }>) {
      ids.add(p.device_id);
    }
    deviceIds = Array.from(ids);
  }

  const baseSubsQuery = () => {
    let query = db.from("subscriptions").select("*", { count: "exact" });
    if (status) query = query.eq("status", status);
    if (deviceIds) query = query.in("child_device_id", deviceIds);
    return query;
  };

  if (deviceIds) {
    if (deviceIds.length === 0) {
      const plansOnly = await db
        .from("plans")
        .select("*")
        .order("duration_months", { ascending: true });
      if (plansOnly.error) throw plansOnly.error;
      return {
        plans: (plansOnly.data ?? []) as PlanRow[],
        items: [],
        total: 0,
        page,
        pageSize,
      };
    }
  }

  // rangePage() clamps an out-of-range ?page= to the last real page instead of
  // letting PostgREST's 416 (PGRST103) throw.
  const [plansRes, subsPage] = await Promise.all([
    db.from("plans").select("*").order("duration_months", { ascending: true }),
    rangePage<SubscriptionRow>({
      page,
      pageSize,
      fetchRange: (lo, hi) =>
        baseSubsQuery().order("updated_at", { ascending: false }).range(lo, hi),
      countRows: async () => {
        let query = db
          .from("subscriptions")
          .select("id", { count: "exact", head: true });
        if (status) query = query.eq("status", status);
        if (deviceIds) query = query.in("child_device_id", deviceIds);
        const { count } = await query;
        return count ?? 0;
      },
    }),
  ]);
  if (plansRes.error) throw plansRes.error;

  const plans = (plansRes.data ?? []) as PlanRow[];
  const planById = new Map(plans.map((p) => [p.id, p]));
  const subRows = subsPage.rows;

  // Profiles for THIS page only.
  const pageDeviceIds = subRows.map((s) => s.child_device_id);
  const profileByDevice = new Map<string, string>();
  if (pageDeviceIds.length > 0) {
    const { data: profiles } = await db
      .from("child_profiles")
      .select("device_id, nickname, full_name")
      .in("device_id", pageDeviceIds);
    for (const p of (profiles ?? []) as Array<{
      device_id: string;
      nickname: string | null;
      full_name: string | null;
    }>) {
      const label = p.nickname || p.full_name;
      if (label) profileByDevice.set(p.device_id, label);
    }
  }

  const items: SubOverviewItem[] = subRows.map(
    (sub) => {
      const plan = sub.plan_id ? planById.get(sub.plan_id) : undefined;
      const endAt =
        sub.status === "trial" ? sub.trial_ends_at : sub.expires_at;
      return {
        subscription: sub,
        childNickname: profileByDevice.get(sub.child_device_id) ?? null,
        planName: plan?.name ?? null,
        planPrice: plan ? Number(plan.price) : null,
        projectedIfPlusOneMonth:
          sub.status === "active" || sub.status === "trial"
            ? computeStackedExpiry(endAt, 1)
            : null,
      };
    },
  );

  return {
    plans,
    items,
    total: subsPage.total,
    page: subsPage.page,
    pageSize,
  };
}

export const DEFAULT_CURRENCY_CONFIGS: import("@/lib/types").CurrencyConfigRow[] = [
  {
    currency: "IDR",
    label: "Indonesia (Rupiah)",
    symbol: "Rp",
    qris_rate_to_idr: 1,
    is_default_fallback: false,
    updated_at: new Date(0).toISOString(),
  },
  {
    currency: "MYR",
    label: "Malaysia (Ringgit)",
    symbol: "RM",
    qris_rate_to_idr: 3600,
    is_default_fallback: false,
    updated_at: new Date(0).toISOString(),
  },
  {
    currency: "SGD",
    label: "Singapore (Singapore Dollar)",
    symbol: "S$",
    qris_rate_to_idr: 12000,
    is_default_fallback: false,
    updated_at: new Date(0).toISOString(),
  },
  {
    currency: "BND",
    label: "Brunei (Brunei Dollar)",
    symbol: "B$",
    qris_rate_to_idr: 12000,
    is_default_fallback: false,
    updated_at: new Date(0).toISOString(),
  },
  {
    currency: "USD",
    label: "International (US Dollar)",
    symbol: "$",
    qris_rate_to_idr: 16000,
    is_default_fallback: true,
    updated_at: new Date(0).toISOString(),
  },
];

export async function listCurrencyConfigs(): Promise<import("@/lib/types").CurrencyConfigRow[]> {
  const db = createServiceClient();
  const { data, error } = await db
    .from("currency_configs")
    .select("*")
    .order("currency", { ascending: true });
  if (error || !data || data.length === 0) {
    return DEFAULT_CURRENCY_CONFIGS;
  }
  const byCode = new Map(
    (data as import("@/lib/types").CurrencyConfigRow[]).map((r) => [r.currency, r]),
  );
  return DEFAULT_CURRENCY_CONFIGS.map((fallback) => byCode.get(fallback.currency) ?? fallback);
}


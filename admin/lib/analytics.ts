import { createServiceClient } from "@/lib/supabase/server";
import type { TransactionRow } from "@/lib/types";

export interface Kpis {
  mrrThisMonth: number;
  arrRunRate: number;
  activePaid: number;
  activeTrials: number;
  pendingTx: number;
  settledTx: number;
  /** Money refunded this calendar month — gross − refunded = net. */
  refundedThisMonth: number;
}

export interface RoyaltyRecord {
  monthKey: string;
  revenue: number;
  refunded: number;
  net: number;
  royalty: number; // 10% of NET realized revenue
  /** Settlement state from royalty_payments — undefined pre-migration. */
  settlementStatus?: "due" | "paid" | null;
  settlementPaidAt?: string | null;
  settlementProofUrl?: string | null;
  settlementNote?: string | null;
}

export interface DailyActivePoint {
  date: string;
  devices: number;
}

export interface RevenuePoint {
  monthKey: string;
  revenue: number;
  refunded: number;
  net: number;
  royalty: number;
}

export interface ExecutiveData {
  kpis: Kpis;
  revenueSeries: RevenuePoint[];
  activeDevices: DailyActivePoint[];
  royaltyHistory: RoyaltyRecord[];
}

const MONTHLY_ROYALTY_RATE = 0.1;

/** Months of revenue history and days of device activity the charts show. */
const SERIES_MONTHS = 12;
const ACTIVE_DAYS = 30;

const monthKeyOf = (iso: string) => iso.slice(0, 7);

/** Shape returned by public.admin_executive_snapshot()
 *  (supabase/migrations/20261028_executive_aggregates.sql). */
interface SnapshotPayload {
  kpis: {
    mrrThisMonth: number | string;
    refundedThisMonth: number | string;
    activePaid: number | string;
    activeTrials: number | string;
    pendingTx: number | string;
    settledTx: number | string;
  };
  revenueSeries: Array<{
    monthKey: string;
    revenue: number | string;
    refunded: number | string;
  }>;
  activeDevices: Array<{ date: string; devices: number | string }>;
}

const num = (v: number | string | null | undefined): number => Number(v ?? 0) || 0;

/**
 * All executive numbers in one aggregate round-trip.
 *
 * The KPI / revenue / device math happens in Postgres
 * (public.admin_executive_snapshot) — this module no longer pulls the whole
 * transactions ledger into Node, so the page cost stops growing with the
 * ledger. Only <=12 revenue points and <=30 device points cross the wire.
 *
 * Royalty is computed from NET realized revenue (paid − refunded) in the
 * calendar month — pending money is never royalty-eligible, refunded money is
 * deducted back out (20260913_manual_refunds.sql).
 */
export async function getExecutiveData(): Promise<ExecutiveData> {
  const db = createServiceClient();

  const [snapshot, royalty] = await Promise.all([
    db.rpc("admin_executive_snapshot", {
      p_months: SERIES_MONTHS,
      p_days: ACTIVE_DAYS,
    }),
    // royalty_payments may not exist yet (20260913_royalty_payments.sql) —
    // tolerate that and leave settlement state empty instead of failing.
    db.from("royalty_payments").select("period_month, status, paid_at"),
  ]);

  if (snapshot.error) {
    // Function missing = 20261028_executive_aggregates.sql not applied yet.
    console.warn(
      "[analytics] admin_executive_snapshot unavailable — falling back to the " +
        "row-scan KPI path. Apply supabase/migrations/20261028_executive_aggregates.sql:",
      snapshot.error.message,
    );
    return getExecutiveDataByScan();
  }

  const payload = snapshot.data as unknown as SnapshotPayload;

  const kpis: Kpis = {
    mrrThisMonth: num(payload.kpis.mrrThisMonth),
    arrRunRate: num(payload.kpis.mrrThisMonth) * 12,
    activePaid: num(payload.kpis.activePaid),
    activeTrials: num(payload.kpis.activeTrials),
    pendingTx: num(payload.kpis.pendingTx),
    settledTx: num(payload.kpis.settledTx),
    refundedThisMonth: num(payload.kpis.refundedThisMonth),
  };

  const revenueSeries: RevenuePoint[] = (payload.revenueSeries ?? []).map((p) => {
    const revenue = num(p.revenue);
    const refunded = num(p.refunded);
    const net = Math.max(0, revenue - refunded);
    return {
      monthKey: p.monthKey,
      revenue,
      refunded,
      net,
      royalty: net * MONTHLY_ROYALTY_RATE,
    };
  });

  return {
    kpis,
    revenueSeries,
    activeDevices: fillDeviceDays(payload.activeDevices ?? []),
    royaltyHistory: buildRoyaltyHistory(revenueSeries, royalty.data),
  };
}

/** Join the money math with the human settlement state (royalty_payments). */
function buildRoyaltyHistory(
  series: RevenuePoint[],
  royaltyRows: unknown,
): RoyaltyRecord[] {
  const settlementByMonth = new Map(
    ((royaltyRows ?? []) as Array<{
      period_month: string;
      status: string;
      paid_at: string | null;
    }>).map((r) => [r.period_month, r]),
  );

  return series.map((p) => ({
    monthKey: p.monthKey,
    revenue: p.revenue,
    refunded: p.refunded,
    net: p.net,
    royalty: p.royalty,
    settlementStatus: (settlementByMonth.get(p.monthKey)?.status as
      | "due"
      | "paid"
      | undefined) ?? null,
    settlementPaidAt: settlementByMonth.get(p.monthKey)?.paid_at ?? null,
  }));
}

/** Zero-fill every one of the last ACTIVE_DAYS UTC days for the chart. */
function fillDeviceDays(
  points: Array<{ date: string; devices: number | string }>,
): DailyActivePoint[] {
  const perDay = new Map<string, number>();
  for (let i = ACTIVE_DAYS - 1; i >= 0; i--) {
    perDay.set(
      new Date(Date.now() - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      0,
    );
  }
  for (const p of points) {
    if (!perDay.has(p.date)) continue;
    perDay.set(p.date, num(p.devices));
  }
  return [...perDay.entries()].map(([date, devices]) => ({ date, devices }));
}

/**
 * @deprecated Pre-aggregation path — used ONLY when the RPC above is missing.
 * Reads every transaction row and reduces in JS, which is exactly the cost the
 * aggregate function removes. Delete once 20261028_executive_aggregates.sql is
 * applied everywhere.
 */
async function getExecutiveDataByScan(): Promise<ExecutiveData> {
  const db = createServiceClient();

  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);

  const [subs, tx, devices, refunds, royalty] = await Promise.all([
    db.from("subscriptions").select("status"),
    db
      .from("transactions")
      .select("status, amount, currency, created_at, paid_at")
      .order("created_at", { ascending: false }),
    db.from("devices").select("id, role, last_seen").eq("role", "Child"),
    db.from("refunds").select("amount, created_at"),
    db.from("royalty_payments").select("period_month, status, paid_at"),
  ]);

  if (subs.error) throw subs.error;
  if (tx.error) throw tx.error;
  if (devices.error) throw devices.error;
  const refundRows = (refunds.error ? [] : (refunds.data ?? [])) as Array<{
    amount: number;
    created_at: string;
  }>;

  const txRows = (tx.data ?? []) as Array<
    Pick<TransactionRow, "status" | "amount" | "currency" | "created_at" | "paid_at">
  >;

  const paidTx = txRows.filter((t) => t.status === "paid" || t.status === "refunded");
  const mrrThisMonth = paidTx
    .filter((t) => (t.paid_at ?? "") >= monthStart.toISOString())
    .reduce((sum, t) => sum + Number(t.amount), 0);

  const refundedThisMonth = refundRows
    .filter((r) => r.created_at >= monthStart.toISOString())
    .reduce((sum, r) => sum + Number(r.amount), 0);

  const kpis: Kpis = {
    mrrThisMonth,
    arrRunRate: mrrThisMonth * 12,
    activePaid: (subs.data ?? []).filter((s) => s.status === "active").length,
    activeTrials: (subs.data ?? []).filter((s) => s.status === "trial").length,
    pendingTx: txRows.filter((t) => t.status === "pending").length,
    settledTx: paidTx.length,
    refundedThisMonth,
  };

  const byMonth = new Map<string, number>();
  for (const t of paidTx) {
    const key = monthKeyOf(t.paid_at ?? t.created_at);
    byMonth.set(key, (byMonth.get(key) ?? 0) + Number(t.amount));
  }
  const refundsByMonth = new Map<string, number>();
  for (const r of refundRows) {
    const key = monthKeyOf(r.created_at);
    refundsByMonth.set(key, (refundsByMonth.get(key) ?? 0) + Number(r.amount));
  }

  const revenueSeries: RevenuePoint[] = [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-SERIES_MONTHS)
    .map(([monthKey, revenue]) => {
      const refunded = refundsByMonth.get(monthKey) ?? 0;
      const net = Math.max(0, revenue - refunded);
      return {
        monthKey,
        revenue,
        refunded,
        net,
        royalty: net * MONTHLY_ROYALTY_RATE,
      };
    });

  const since = Date.now() - ACTIVE_DAYS * 24 * 60 * 60 * 1000;
  const points = ((devices.data ?? []) as Array<{
    last_seen: string | null;
  }>)
    .filter((d) => d.last_seen)
    .map((d) => {
      const ts = new Date(d.last_seen as string).getTime();
      return { ts, date: new Date(ts).toISOString().slice(0, 10) };
    })
    .filter((d) => d.ts >= since)
    .reduce<Array<{ date: string; devices: number }>>((acc, d) => {
      const hit = acc.find((p) => p.date === d.date);
      if (hit) hit.devices += 1;
      else acc.push({ date: d.date, devices: 1 });
      return acc;
    }, []);

  return {
    kpis,
    revenueSeries,
    activeDevices: fillDeviceDays(points),
    royaltyHistory: buildRoyaltyHistory(revenueSeries, royalty.data),
  };
}

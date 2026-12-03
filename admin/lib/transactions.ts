import { createServiceClient } from "@/lib/supabase/server";
import { rangePage } from "@/lib/paging";
import { sanitizePostgrestSearch } from "@/lib/postgrest";
import type { TransactionRow } from "@/lib/types";

export interface TxListRow {
  id: string;
  transaction_ref: string;
  child_device_id: string;
  plan_name: string | null;
  amount: number;
  currency: string;
  status: TransactionRow["status"];
  payment_gateway: string;
  raw_payload: Record<string, unknown> | null;
  paid_at: string | null;
  refunded_at: string | null;
  created_at: string;
  /** Sum of refund rows for this transaction (0 when never refunded). */
  refundedTotal: number;
  childName: string | null;
  parentName: string | null;
  parentPhone: string | null;
}

export interface TxStats {
  pending: number;
  paid: number;
  failed: number;
  volumePaid: number;
  /** Total money refunded across the ledger. */
  refunded: number;
  /** volumePaid − refunded — the money that actually stayed. */
  netSettledVolume: number;
}

/** Rows per page for the ledger table. */
export const TX_PAGE_SIZE = 10;

export interface TxQuery {
  page?: number;
  pageSize?: number;
  /** pending | paid | failed | refunded — anything else means "all". */
  status?: string;
  /** Free text: transaction ref, plan name, or a full device UUID. */
  q?: string;
  /** YYYY-MM-DD — only rows created on/after this day. */
  from?: string;
}

export interface TxPage {
  rows: TxListRow[];
  stats: TxStats;
  total: number;
  page: number;
  pageSize: number;
  refundsColumnMissing: boolean;
}

const STATUSES = new Set(["pending", "paid", "failed", "refunded"]);
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Fallback stats (RPC missing) — bounded scan of the newest rows. */
const FALLBACK_STATS_SCAN = 5000;
let hasAdminTxStatsRpc: boolean | null = null;

async function loadStats(
  db: ReturnType<typeof createServiceClient>,
): Promise<TxStats> {
  if (hasAdminTxStatsRpc !== false) {
    const rpc = await db.rpc("admin_tx_stats");
    if (!rpc.error && rpc.data) {
      hasAdminTxStatsRpc = true;
      const row = (Array.isArray(rpc.data) ? rpc.data[0] : rpc.data) as
        | Record<string, unknown>
        | null;
      if (row) {
        const volumePaid = Number(row.volume_paid ?? 0);
        const refunded = Number(row.refunded_amount ?? 0);
        return {
          pending: Number(row.pending ?? 0),
          paid: Number(row.paid ?? 0),
          failed: Number(row.failed ?? 0),
          volumePaid,
          refunded,
          netSettledVolume: volumePaid - refunded,
        };
      }
    } else if (rpc.error && (rpc.error.code === "PGRST202" || rpc.error.code === "42883")) {
      hasAdminTxStatsRpc = false;
    }
  }

  // Fallback: head counts + bounded amount & refunds scan until RPC lands.
  const [pending, paid, failed, amounts, refundRows] = await Promise.all([
    db.from("transactions").select("id", { count: "exact", head: true }).eq("status", "pending"),
    db.from("transactions").select("id", { count: "exact", head: true }).eq("status", "paid"),
    db.from("transactions").select("id", { count: "exact", head: true }).eq("status", "failed"),
    db
      .from("transactions")
      .select("amount")
      .in("status", ["paid", "refunded"])
      .limit(FALLBACK_STATS_SCAN),
    db.from("refunds").select("amount").limit(FALLBACK_STATS_SCAN),
  ]);

  const volumePaid = ((amounts.data ?? []) as Array<{ amount: number }>).reduce(
    (s, r) => s + Number(r.amount ?? 0),
    0,
  );
  const refunded = refundRows.error
    ? 0
    : ((refundRows.data ?? []) as Array<{ amount: number }>).reduce(
        (s, r) => s + Number(r.amount ?? 0),
        0,
      );

  return {
    pending: pending.count ?? 0,
    paid: paid.count ?? 0,
    failed: failed.count ?? 0,
    volumePaid,
    refunded,
    netSettledVolume: volumePaid - refunded,
  };
}

interface ResolvedFilter {
  status?: TransactionRow["status"];
  q: string;
  /** `plans.id` values whose name matched `q` (joined in the OR-set by id). */
  planIds: string[];
  /** `child_device_id` values whose child or parent name/phone matched `q`. */
  deviceIds: string[];
  from?: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

async function resolveFilter(
  db: ReturnType<typeof createServiceClient>,
  opts: TxQuery,
): Promise<ResolvedFilter> {
  const statusRaw = (opts.status ?? "").toLowerCase();
  const status = STATUSES.has(statusRaw)
    ? (statusRaw as TransactionRow["status"])
    : undefined;
  const q = sanitizePostgrestSearch(opts.q ?? "");

  let planIds: string[] = [];
  const deviceSet = new Set<string>();
  if (q) {
    const [plansRes, profilesRes, contactsRes] = await Promise.all([
      db.from("plans").select("id").ilike("name", `%${q}%`).limit(25),
      db
        .from("child_profiles")
        .select("device_id")
        .or(`nickname.ilike.%${q}%,full_name.ilike.%${q}%`)
        .limit(50),
      db
        .from("child_devices")
        .select("parent_device_id")
        .or(`parent_name.ilike.%${q}%,parent_phone.ilike.%${q}%`)
        .limit(50),
    ]);
    planIds = ((plansRes.data ?? []) as Array<{ id: string }>).map((p) => p.id);
    for (const p of (profilesRes.data ?? []) as Array<{ device_id: string }>) {
      deviceSet.add(p.device_id);
    }
    const matchedParents = ((contactsRes.data ?? []) as Array<{ parent_device_id: string }>).map(
      (c) => c.parent_device_id,
    );
    if (matchedParents.length > 0) {
      const { data: links } = await db
        .from("family_links")
        .select("child_device_id")
        .in("parent_device_id", matchedParents);
      for (const l of (links ?? []) as Array<{ child_device_id: string }>) {
        deviceSet.add(l.child_device_id);
      }
    }
  }

  const from = DATE_RE.test(opts.from ?? "") ? opts.from : undefined;
  return { status, q, planIds, deviceIds: Array.from(deviceSet), from };
}

function applySearchFilter(f: ResolvedFilter): string | null {
  if (!f.q) return null;
  const ors = [`transaction_ref.ilike.%${f.q}%`];
  if (UUID_RE.test(f.q)) ors.push(`child_device_id.eq.${f.q}`);
  if (f.planIds.length > 0) ors.push(`plan_id.in.(${f.planIds.join(",")})`);
  if (f.deviceIds.length > 0) ors.push(`child_device_id.in.(${f.deviceIds.join(",")})`);
  return ors.join(",");
}

/** Filtered, newest-first query — shared by the table page and the CSV export. */
function txQuery<T extends string>(
  db: ReturnType<typeof createServiceClient>,
  f: ResolvedFilter,
  columns: T,
) {
  let query = db.from("transactions").select(columns, { count: "exact" });
  if (f.status) query = query.eq("status", f.status);
  if (f.from) query = query.gte("created_at", `${f.from}T00:00:00+07:00`);
  const orExpr = applySearchFilter(f);
  if (orExpr) query = query.or(orExpr);
  return query.order("created_at", { ascending: false });
}

/** Same filters as `txQuery`, but head-only — used to clamp an overshooting
 * `?page=` to the real last page (see rangePage). */
async function countTransactions(
  db: ReturnType<typeof createServiceClient>,
  f: ResolvedFilter,
): Promise<number> {
  let query = db.from("transactions").select("id", { count: "exact", head: true });
  if (f.status) query = query.eq("status", f.status);
  if (f.from) query = query.gte("created_at", `${f.from}T00:00:00+07:00`);
  const orExpr = applySearchFilter(f);
  if (orExpr) query = query.or(orExpr);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}

const COLS_WITH_REFUNDS =
  "id, transaction_ref, child_device_id, amount, currency, status, payment_gateway, raw_payload, paid_at, refunded_at, created_at, plans(name)";
const COLS_LEGACY =
  "id, transaction_ref, child_device_id, amount, currency, status, payment_gateway, raw_payload, paid_at, created_at, plans(name)";
const COLS_EXPORT =
  "transaction_ref, child_device_id, amount, currency, status, payment_gateway, paid_at, created_at, plans(name)";

export async function getTransactionsPage(opts: TxQuery = {}): Promise<TxPage> {
  const db = createServiceClient();
  const pageSize = Math.min(Math.max(opts.pageSize ?? TX_PAGE_SIZE, 1), 100);
  const page = Math.max(1, Math.floor(opts.page ?? 1));
  const filter = await resolveFilter(db, opts);

  // rangePage() clamps an out-of-range ?page= to the last real page instead of
  // letting PostgREST's 416 (PGRST103) throw, and hands back the page it served.
  const pagedAttempt = (columns: string) =>
    rangePage<Record<string, unknown>>({
      page,
      pageSize,
      fetchRange: (lo, hi) =>
        txQuery(db, filter, columns).range(lo, hi) as unknown as PromiseLike<{
          data: Array<Record<string, unknown>> | null;
          count?: number | null;
          error: { code?: string; message: string } | null;
        }>,
      countRows: () => countTransactions(db, filter),
    });

  let raw: Array<Record<string, unknown>> = [];
  let total = 0;
  let effectivePage = page;
  let refundsColumnMissing = false;

  try {
    const withRefunds = await pagedAttempt(COLS_WITH_REFUNDS);
    raw = withRefunds.rows;
    total = withRefunds.total;
    effectivePage = withRefunds.page;
  } catch {
    // Refund columns not migrated yet → retry on the legacy column set
    // (a real failure there throws with its own message).
    const legacy = await pagedAttempt(COLS_LEGACY);
    raw = legacy.rows;
    total = legacy.total;
    effectivePage = legacy.page;
    refundsColumnMissing = true;
  }

  // Refund totals for this page only (tolerates the refunds table missing).
  const refs = raw.map((r) => r.transaction_ref as string);
  const refundedByRef = new Map<string, number>();
  if (!refundsColumnMissing && refs.length > 0) {
    const { data: refundRows } = await db
      .from("refunds")
      .select("transaction_ref, amount")
      .in("transaction_ref", refs);
    for (const r of (refundRows ?? []) as Array<{
      transaction_ref: string;
      amount: number;
    }>) {
      refundedByRef.set(
        r.transaction_ref,
        (refundedByRef.get(r.transaction_ref) ?? 0) + Number(r.amount),
      );
    }
  }

  // Hydrate Child & Parent names for the current page in 2-3 small batched queries.
  const childIds = Array.from(new Set(raw.map((r) => r.child_device_id as string).filter(Boolean)));
  const childNameById = new Map<string, string>();
  const parentContactByChild = new Map<string, { name: string | null; phone: string | null }>();
  if (childIds.length > 0) {
    const [profilesRes, linksRes] = await Promise.all([
      db.from("child_profiles").select("device_id, nickname, full_name").in("device_id", childIds),
      db.from("family_links").select("child_device_id, parent_device_id").in("child_device_id", childIds),
    ]);
    for (const p of (profilesRes.data ?? []) as Array<{
      device_id: string;
      nickname: string | null;
      full_name: string | null;
    }>) {
      const n = p.nickname || p.full_name;
      if (n) childNameById.set(p.device_id, n);
    }
    const links = (linksRes.data ?? []) as Array<{ child_device_id: string; parent_device_id: string }>;
    const parentIds = Array.from(new Set(links.map((l) => l.parent_device_id)));
    if (parentIds.length > 0) {
      const { data: contacts } = await db
        .from("child_devices")
        .select("parent_device_id, parent_name, parent_phone")
        .in("parent_device_id", parentIds);
      const byParent = new Map(
        ((contacts ?? []) as Array<{
          parent_device_id: string;
          parent_name: string | null;
          parent_phone: string | null;
        }>).map((c) => [c.parent_device_id, { name: c.parent_name, phone: c.parent_phone }]),
      );
      for (const l of links) {
        const c = byParent.get(l.parent_device_id);
        if (c && (c.name || c.phone) && !parentContactByChild.has(l.child_device_id)) {
          parentContactByChild.set(l.child_device_id, c);
        }
      }
    }
  }

  const rows: TxListRow[] = raw.map((r) => {
    const cid = r.child_device_id as string;
    const pContact = parentContactByChild.get(cid);
    return {
      id: r.id as string,
      transaction_ref: r.transaction_ref as string,
      child_device_id: cid,
      plan_name: ((r.plans as { name?: string } | null) ?? null)?.name ?? null,
      amount: Number(r.amount),
      currency: r.currency as string,
      status: r.status as TransactionRow["status"],
      payment_gateway: r.payment_gateway as string,
      raw_payload: (r.raw_payload as Record<string, unknown> | null) ?? null,
      paid_at: (r.paid_at as string | null) ?? null,
      refunded_at: (r.refunded_at as string | null) ?? null,
      created_at: r.created_at as string,
      refundedTotal: refundedByRef.get(r.transaction_ref as string) ?? 0,
      childName: childNameById.get(cid) ?? null,
      parentName: pContact?.name ?? null,
      parentPhone: pContact?.phone ?? null,
    };
  });

  const stats = await loadStats(db);

  return {
    rows,
    stats,
    total,
    page: effectivePage,
    pageSize,
    refundsColumnMissing,
  };
}

/** Hard cap on a CSV export — one request must not stream the whole ledger. */
export const TX_EXPORT_LIMIT = 20000;

function csvCell(value: unknown): string {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

/**
 * The SAME filters as the table, but every matching row (up to the cap) instead
 * of page N — the Export button used to dump whatever the browser held, which
 * after server pagination would silently mean "current 10 rows".
 */
export async function exportTransactionsCsv(opts: TxQuery = {}): Promise<{
  csv: string;
  rows: number;
  truncated: boolean;
}> {
  const db = createServiceClient();
  const filter = await resolveFilter(db, opts);

  const res = await txQuery(db, filter, COLS_EXPORT).limit(TX_EXPORT_LIMIT);
  if (res.error) throw res.error;
  const raw = (res.data ?? []) as Array<Record<string, unknown>>;
  const header = [
    "transaction_ref",
    "child_device_id",
    "plan",
    "amount",
    "currency",
    "status",
    "gateway",
    "created_at",
    "paid_at",
  ].join(",");
  const body = raw
    .map((r) =>
      [
        r.transaction_ref,
        r.child_device_id,
        ((r.plans as { name?: string } | null) ?? null)?.name ?? "",
        r.amount,
        r.currency,
        r.status,
        r.payment_gateway,
        r.created_at,
        r.paid_at,
      ]
        .map(csvCell)
        .join(","),
    )
    .join("\n");

  return {
    csv: `${header}\n${body}`,
    rows: raw.length,
    truncated: raw.length >= TX_EXPORT_LIMIT,
  };
}

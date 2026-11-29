import { createServiceClient } from "@/lib/supabase/server";
import { rangePage } from "@/lib/paging";
import { getAdminOrNull } from "@/lib/auth";
import { AUDIT_ACTIONS, type AuditAction, type AuditEntry } from "./auditConstants";

// Client components (audit table filters) must import these from
// ./auditConstants directly — this module is server-only.
export { AUDIT_ACTIONS } from "./auditConstants";
export type { AuditAction, AuditEntry } from "./auditConstants";

/**
 * Admin audit trail (admin_audit_log, see
 * supabase/migrations/20260913_admin_audit_log.sql).
 *
 * Rules:
 *  • Written via the SERVICE ROLE — the table is RLS read-only for admins and
 *    has no UPDATE/DELETE policies at all, so app code can never rewrite it.
 *  • Audit failures must NEVER break the user-facing action: log and carry on.
 *  • Never put credentials or raw webhook PII payloads into metadata.
 */


/**
 * Best-effort request context. Server actions run outside the request scope
 * for headers() in some Next versions, so every field is optional.
 */
export async function getRequestContext(): Promise<{
  ip: string | null;
  userAgent: string | null;
}> {
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    const cfIp = h.get("cf-connecting-ip")?.trim();
    const realIp = h.get("x-real-ip")?.trim();
    const fwd = h.get("x-forwarded-for")?.split(",")[0]?.trim();
    return {
      ip: cfIp || realIp || fwd || null,
      userAgent: h.get("user-agent"),
    };
  } catch {
    return { ip: null, userAgent: null };
  }
}

function sanitizeMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (/password|secret|token|key|nonce/i.test(k)) continue; // paranoia filter
    clean[k] = v;
  }
  return clean;
}

/**
 * Record one privileged action. Fire-and-forget by design — the caller's
 * transaction is already done or refused, and a broken audit sink must not
 * take the dashboard down with it.
 */
export async function writeAudit(opts: {
  action: AuditAction;
  scope: string;
  description: string;
  /** Actor email; falls back to the current admin session, then 'anonymous'. */
  actorEmail?: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const actorEmail =
    opts.actorEmail?.toLowerCase() ??
    (await getAdminOrNull().then((a) => a?.email.toLowerCase() ?? null)) ??
    "anonymous";

  const { ip, userAgent } = await getRequestContext();

  try {
    const db = createServiceClient();
    const { error } = await db.from("admin_audit_log").insert({
      actor_email: actorEmail,
      action: opts.action,
      scope: opts.scope,
      description: opts.description,
      metadata: sanitizeMeta(opts.metadata ?? {}),
      ip_address: ip,
      user_agent: userAgent,
    });
    if (error) throw error;
  } catch (err) {
    console.error("[audit] failed to persist admin_audit_log entry:", err);
  }
}

/** Rows per page for the audit table. */
export const AUDIT_PAGE_SIZE = 10;

/**
 * Newest-first page of the trail for /admin/audit.
 *
 * Filtering, counting (`count: exact`) and slicing all happen in Postgres —
 * the table no longer ships 300 rows to the browser and filters client-side.
 */
export async function getAuditLog(opts: {
  action?: string;
  actor?: string;
  page?: number;
  pageSize?: number;
}): Promise<{
  entries: AuditEntry[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const db = createServiceClient();
  const pageSize = Math.min(Math.max(opts.pageSize ?? AUDIT_PAGE_SIZE, 1), 100);
  const page = Math.max(1, Math.floor(opts.page ?? 1));

  // Only whitelisted actions reach the query — the value comes from the URL.
  const action =
    opts.action && opts.action !== "all" &&
    (AUDIT_ACTIONS as readonly string[]).includes(opts.action)
      ? opts.action
      : undefined;
  const actor = opts.actor?.replace(/[,()*%\\]/g, " ").trim().slice(0, 80);

  // rangePage() clamps an out-of-range ?page= to the last real page instead of
  // letting PostgREST's 416 (PGRST103) throw.
  const result = await rangePage<AuditEntry>({
    page,
    pageSize,
    fetchRange: (lo, hi) => {
      let query = db
        .from("admin_audit_log")
        .select("*", { count: "exact", head: false })
        .order("created_at", { ascending: false })
        .range(lo, hi);
      if (action) query = query.eq("action", action);
      if (actor) query = query.ilike("actor_email", `%${actor}%`);
      return query as unknown as PromiseLike<{
        data: AuditEntry[] | null;
        count?: number | null;
        error: { code?: string; message: string } | null;
      }>;
    },
    countRows: async () => {
      let query = db
        .from("admin_audit_log")
        .select("id", { count: "exact", head: true });
      if (action) query = query.eq("action", action);
      if (actor) query = query.ilike("actor_email", `%${actor}%`);
      const { count } = await query;
      return count ?? 0;
    },
  });

  return {
    entries: result.rows,
    total: result.total,
    page: result.page,
    pageSize,
  };
}

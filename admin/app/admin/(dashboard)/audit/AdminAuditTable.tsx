"use client";

import { useState } from "react";
import Link from "next/link";
import { Search, ScrollText, X } from "lucide-react";
import clsx from "clsx";
import { AUDIT_ACTIONS, type AuditEntry } from "@/lib/auditConstants";
import { Card, EmptyState, fmtDate } from "@/components/ui";
import {
  FilterTabs,
  Pagination,
  PagerBar,
  type QueryParams,
} from "@/components/TableNav";

const GREEN_BADGE =
  "bg-[var(--green-050)] text-[var(--green-strong)] border-[var(--green-line)]";
const RED_BADGE =
  "bg-[var(--red-tint)] text-[var(--red-strong)] border-[var(--red-line)]";
const AMBER_BADGE =
  "bg-[var(--amber-tint)] text-[var(--amber-strong)] border-[var(--amber-line)]";
const VIOLET_BADGE =
  "bg-[var(--primary-050)] text-[var(--primary-strong)] border-[var(--primary-line)]";
const BLUE_BADGE =
  "bg-[var(--blue-tint)] text-[var(--blue-strong)] border-[var(--blue-line)]";
const NEUTRAL_BADGE =
  "bg-[var(--chip)] text-[var(--ink-2)] border-[var(--line-on-cream)]";

const ACTION_STYLES: Record<string, string> = {
  login_succeeded: GREEN_BADGE,
  login_failed: RED_BADGE,
  login_rate_limited: AMBER_BADGE,
  logout: NEUTRAL_BADGE,
  password_changed: NEUTRAL_BADGE,
  password_set: NEUTRAL_BADGE,
  settings_update: BLUE_BADGE,
  plan_upsert: BLUE_BADGE,
  plan_toggle: BLUE_BADGE,
  royalty_mark_paid: GREEN_BADGE,
  transaction_override: AMBER_BADGE,
  transaction_settlement_retry: AMBER_BADGE,
  transaction_refund: VIOLET_BADGE,
  transaction_export: BLUE_BADGE,
  discount_code_upsert: VIOLET_BADGE,
  subscription_extend: GREEN_BADGE,
  subscription_revoke: RED_BADGE,
  team_invite: VIOLET_BADGE,
  team_role_change: BLUE_BADGE,
  team_remove: RED_BADGE,
  role_upsert: VIOLET_BADGE,
  role_delete: RED_BADGE,
  support_lookup: NEUTRAL_BADGE,
  privacy_purge_locations: RED_BADGE,
  emergency_locate: VIOLET_BADGE,
  parent_contact_update: VIOLET_BADGE,
  parent_slot_grant: AMBER_BADGE,
  family_unlink: RED_BADGE,
  qris_merchant_link: BLUE_BADGE,
  qris_static_qr_set: BLUE_BADGE,
  qris_token_refresh: BLUE_BADGE,
  qris_worker_run: BLUE_BADGE,
  app_update_publish: NEUTRAL_BADGE,
  about_content_update: BLUE_BADGE,
  agency_create: GREEN_BADGE,
  agency_update: BLUE_BADGE,
  agency_status: AMBER_BADGE,
  agency_application_approve: GREEN_BADGE,
  agency_application_reject: RED_BADGE,
  agency_member_add: BLUE_BADGE,
  agency_member_remove: NEUTRAL_BADGE,
  agency_device_block: RED_BADGE,
  agency_device_unblock: BLUE_BADGE,
  agency_commission_release: AMBER_BADGE,
  agency_commission_approve: GREEN_BADGE,
  agency_commission_void: RED_BADGE,
  agency_payout_paid: GREEN_BADGE,
};

function ActionBadge({ action }: { action: string }) {
  return (
    <span
      className={clsx(
        "inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-bold",
        ACTION_STYLES[action] ?? NEUTRAL_BADGE,
      )}
    >
      {action}
    </span>
  );
}

export default function AdminAuditTable({
  entries,
  total,
  page,
  pageSize,
  params,
}: {
  entries: AuditEntry[];
  total: number;
  page: number;
  pageSize: number;
  /** Current URL filters — the pager and the tabs keep them. */
  params: QueryParams;
}) {
  const actionFilter =
    typeof params.action === "string" ? params.action : "all";
  const actorSearch = typeof params.actor === "string" ? params.actor : "";
  const [selected, setSelected] = useState<AuditEntry | null>(null);

  return (
    <div className="space-y-6">
      <Card
        title="Activity trail"
        action={
          <span className="flex items-center gap-2 text-xs font-medium text-ink-2">
            <ScrollText size={14} className="text-primary" />
            {total.toLocaleString("id-ID")} total events
          </span>
        }
      >
        {/* Filters are URL state: Postgres does the filtering and the count. */}
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <FilterTabs
            basePath="/admin/audit"
            params={{ ...params, page: undefined }}
            paramKey="action"
            options={AUDIT_ACTIONS.map((a) => ({ value: a, label: a.replace(/_/g, " ") }))}
          />
          <form method="get" action="/admin/audit" className="flex items-center gap-2">
            {actionFilter !== "all" ? (
              <input type="hidden" name="action" value={actionFilter} />
            ) : null}
            <div className="relative">
              <Search
                size={14}
                className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3"
              />
              <input
                name="actor"
                defaultValue={actorSearch}
                placeholder="Filter by actor email"
                className="glass-input w-64 pl-9"
              />
            </div>
            <button type="submit" className="btn-ghost">
              Filter
            </button>
          </form>
        </div>

        <PagerBar
          basePath="/admin/audit"
          params={params}
          page={page}
          pageSize={pageSize}
          total={total}
          label="events"
        />

        {entries.length === 0 ? (
          <EmptyState>
            No audit entries yet — actions taken in the dashboard will appear
            here. (If you just ran the migration, this is expected.)
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-[var(--line-on-white)]">
              <thead>
                <tr>
                  <th className="table-head">When</th>
                  <th className="table-head">Actor</th>
                  <th className="table-head">Action</th>
                  <th className="table-head">Scope</th>
                  <th className="table-head">Description</th>
                  <th className="table-head">IP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line-on-white)]">
                {entries.map((e) => (
                  <tr
                    key={e.id}
                    onClick={() => setSelected(e)}
                    className="cursor-pointer transition hover:bg-[var(--row-hover)]"
                  >
                    <td className="table-cell whitespace-nowrap text-xs text-ink-2">
                      {fmtDate(e.created_at)}
                    </td>
                    <td className="table-cell text-xs font-semibold text-ink">
                      {e.actor_email}
                    </td>
                    <td className="table-cell">
                      <ActionBadge action={e.action} />
                    </td>
                    <td className="table-cell font-mono text-xs text-ink-2">
                      {e.scope}
                    </td>
                    <td className="table-cell max-w-md truncate text-sm text-ink-soft">
                      {e.description}
                    </td>
                    <td className="table-cell font-mono text-xs text-ink-3">
                      {e.ip_address ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination
          basePath="/admin/audit"
          params={params}
          page={page}
          pageSize={pageSize}
          total={total}
          label="events"
        />
      </Card>

      {selected ? (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-[#1E2230]/40 backdrop-blur-[2px]"
          onClick={() => setSelected(null)}
        >
          <aside
            className="h-full w-full max-w-lg overflow-y-auto border-l border-ink-line bg-surface p-6 shadow-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-6 flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-ink">Audit entry</h3>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="rounded-xl p-1.5 text-ink-2 transition hover:bg-surface-2 hover:text-ink"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            <dl className="space-y-3 text-sm">
              {(
                [
                  ["When", fmtDate(selected.created_at)],
                  ["Actor", selected.actor_email],
                  ["Action", selected.action],
                  ["Scope", selected.scope],
                  ["IP address", selected.ip_address ?? "—"],
                  ["User agent", selected.user_agent ?? "—"],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4">
                  <dt className="text-ink-2">{k}</dt>
                  <dd className="text-right font-medium text-ink">{v}</dd>
                </div>
              ))}
            </dl>

            <p className="mt-6 rounded-2xl border border-ink-line bg-surface-2 p-4 text-sm text-ink-soft">
              {selected.description}
            </p>

            <h4 className="mb-2 mt-8 text-xs font-bold uppercase tracking-wider text-ink-2">
              Metadata
            </h4>
            <pre className="max-h-96 overflow-auto rounded-2xl border border-ink-line bg-surface-2 p-4 font-mono text-xs text-ink-soft">
              {selected.metadata && Object.keys(selected.metadata).length > 0
                ? JSON.stringify(selected.metadata, null, 2)
                : "No metadata recorded for this entry."}
            </pre>
          </aside>
        </div>
      ) : null}

      <p className="text-xs text-ink-3">
        Need the raw table? Query{" "}
        <code className="font-mono text-ink-2">public.admin_audit_log</code>{" "}
        in the Supabase SQL editor —{" "}
        <Link
          href="https://supabase.com/docs/guides/database/overview"
          className="font-semibold text-primary-deep hover:underline"
        >
          docs
        </Link>
        . Retention: 365 days (nightly pg_cron prune).
      </p>
    </div>
  );
}

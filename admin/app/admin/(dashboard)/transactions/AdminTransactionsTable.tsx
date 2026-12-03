"use client";

import { useEffect, useState, useTransition } from "react";
import { Download, RefreshCw, X, Search, Undo2 } from "lucide-react";
import type { TxListRow, TxStats } from "@/lib/transactions";
import {
  FilterTabs,
  Pagination,
  PagerBar,
  hrefWith,
  type QueryParams,
} from "@/components/TableNav";
import {
  Card,
  EmptyState,
  StatCard,
  TransactionBadge,
  fmtDate,
  fmtIDR,
} from "@/components/ui";
import ConfirmDialog from "@/components/ConfirmDialog";
import {
  overrideStatusAction,
  retrySettlementAction,
  getRefundsForTransaction,
  type RefundRow,
} from "./actions";
import RefundDialog from "./RefundDialog";

type StatusFilter = "all" | "pending" | "paid" | "failed" | "refunded";

export default function AdminTransactionsTable({
  rows,
  stats,
  dashboardOwner,
  canExport = true,
  canRefund,
  total,
  page,
  pageSize,
  params,
}: {
  rows: TxListRow[];
  stats: TxStats;
  dashboardOwner: boolean;
  canExport?: boolean;
  canRefund: boolean;
  total: number;
  page: number;
  pageSize: number;
  params: QueryParams;
}) {
  const status =
    (typeof params.status === "string" ? params.status : "all") as StatusFilter;
  const search = typeof params.q === "string" ? params.q : "";
  const dateFrom = typeof params.from === "string" ? params.from : "";
  const [selected, setSelected] = useState<TxListRow | null>(null);
  const [drawerRefunds, setDrawerRefunds] = useState<RefundRow[]>([]);
  const [refundTarget, setRefundTarget] = useState<TxListRow | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<{
    row: TxListRow;
    toStatus: "paid" | "failed";
  } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    setDrawerRefunds([]);
    if (!selected) return;
    let cancelled = false;
    getRefundsForTransaction(selected.transaction_ref).then((rs) => {
      if (!cancelled) setDrawerRefunds(rs);
    });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  const runAction = (fn: () => Promise<{ message: string }>) => {
    startTransition(async () => {
      const res = await fn();
      setToast(res.message);
      setTimeout(() => setToast(null), 5000);
    });
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-5">
        <StatCard label="Pending" value={stats.pending} />
        <StatCard label="Paid" value={stats.paid} />
        <StatCard
          label="Refunded"
          value={fmtIDR(stats.refunded)}
          sub="dikembalikan ke pelanggan"
        />
        <StatCard
          accent
          label="Net settled"
          value={fmtIDR(stats.netSettledVolume)}
          sub={`${fmtIDR(stats.volumePaid)} gross`}
        />
        <StatCard label="Failed" value={stats.failed} />
      </div>

      <Card
        title="Transaction ledger"
        action={
          canExport ? (
            <a
              href={hrefWith("/admin/transactions/export", params, { page: undefined })}
              className="btn-ghost"
              title="CSV of every row matching these filters"
            >
              <Download size={14} /> Export CSV
            </a>
          ) : null
        }
      >
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <FilterTabs
            basePath="/admin/transactions"
            params={{ ...params, page: undefined }}
            paramKey="status"
            options={["pending", "paid", "refunded", "failed"].map((s) => ({
              value: s,
              label: s,
            }))}
          />
          <form method="get" action="/admin/transactions" className="flex flex-wrap items-center gap-2.5">
            {status !== "all" ? <input type="hidden" name="status" value={status} /> : null}
            <input
              type="date"
              name="from"
              defaultValue={dateFrom}
              aria-label="Created on or after"
              className="glass-input w-auto"
            />
            <div className="relative">
              <Search size={15} className="absolute left-3.5 top-3 text-ink-3" />
              <input
                name="q"
                defaultValue={search}
                placeholder="Cari ref / nama anak / ortu / paket"
                className="glass-input w-64 pl-9"
              />
            </div>
            <button type="submit" className="btn-ghost h-[42px]">
              Filter
            </button>
            {search || dateFrom ? (
              <a
                href={hrefWith("/admin/transactions", params, {
                  q: undefined,
                  from: undefined,
                  page: undefined,
                })}
                className="text-xs font-semibold text-ink-2 hover:text-primary-deep"
              >
                Reset
              </a>
            ) : null}
          </form>
          <span className="ml-auto text-xs font-medium text-ink-2">
            {total.toLocaleString("id-ID")} transaksi
          </span>
        </div>

        <PagerBar
          basePath="/admin/transactions"
          params={params}
          page={page}
          pageSize={pageSize}
          total={total}
          label="transactions"
        />

        {rows.length === 0 ? (
          <EmptyState>Tidak ada transaksi yang cocok dengan filter.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-[var(--line-on-white)]">
              <thead>
                <tr>
                  <th className="table-head">Ref</th>
                  <th className="table-head">Keluarga / Perangkat</th>
                  <th className="table-head">Paket</th>
                  <th className="table-head">Nominal</th>
                  <th className="table-head">Status</th>
                  <th className="table-head">Dibuat</th>
                  <th className="table-head">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line-on-white)]">
                {rows.map((r) => (
                  <tr key={r.id} className="hover:bg-[var(--row-hover)]">
                    <td className="table-cell">
                      <button
                        type="button"
                        onClick={() => setSelected(r)}
                        className="font-mono text-xs font-bold text-primary-deep hover:underline"
                      >
                        {r.transaction_ref}
                      </button>
                      <p className="mt-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-ink-3">
                        {r.payment_gateway}
                      </p>
                    </td>
                    <td className="table-cell">
                      <p className="text-xs font-bold text-ink">
                        {r.childName ?? "Perangkat Anak"}
                      </p>
                      {r.parentName || r.parentPhone ? (
                        <p className="mt-0.5 text-[11px] font-medium text-ink-2">
                          {[r.parentName ? `Ortu: ${r.parentName}` : null, r.parentPhone]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      ) : null}
                      <p className="mt-0.5 font-mono text-[10.5px] text-ink-3">
                        {r.child_device_id.slice(0, 8)}…
                      </p>
                    </td>
                    <td className="table-cell font-medium text-ink">{r.plan_name ?? "—"}</td>
                    <td className="table-cell font-bold text-ink tabular-nums">
                      {fmtIDR(r.amount)}
                    </td>
                    <td className="table-cell">
                      <TransactionBadge status={r.status} />
                      {r.refundedTotal > 0 && r.status !== "refunded" ? (
                        <span className="mt-0.5 block text-[10.5px] font-semibold text-[var(--primary-strong)]">
                          {fmtIDR(r.refundedTotal)} refunded
                        </span>
                      ) : null}
                    </td>
                    <td className="table-cell text-xs text-ink-2">{fmtDate(r.created_at)}</td>
                    <td className="table-cell">
                      <div className="flex gap-2">
                        {dashboardOwner && r.status === "pending" ? (
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              runAction(() => retrySettlementAction(r.transaction_ref))
                            }
                            className="btn-ghost"
                            title="Verifikasi & replay settlement"
                          >
                            <RefreshCw size={13} /> Retry
                          </button>
                        ) : dashboardOwner && r.status === "paid" ? (
                          canRefund ? (
                            <button
                              type="button"
                              disabled={pending}
                              onClick={() => setRefundTarget(r)}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--primary-line)] bg-[var(--primary-050)] px-3 py-1.5 text-xs font-bold text-[var(--primary-strong)] transition hover:opacity-85"
                              title="Catat refund manual"
                            >
                              <Undo2 size={13} /> Refund
                            </button>
                          ) : null
                        ) : dashboardOwner && r.status === "failed" ? (
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              setConfirmTarget({ row: r, toStatus: "paid" })
                            }
                            className="btn-ghost"
                          >
                            Mark paid
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination
          basePath="/admin/transactions"
          params={params}
          page={page}
          pageSize={pageSize}
          total={total}
          label="transactions"
        />
      </Card>

      {toast ? (
        <div className="fixed bottom-6 right-6 z-50 rounded-[16px] border border-[var(--primary-line)] bg-surface px-4 py-3 text-sm font-semibold text-ink shadow-pop">
          {toast}
        </div>
      ) : null}

      {/* Detail drawer — raw webhook payload inspection */}
      {selected ? (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-[#1E2230]/35 backdrop-blur-[2px]"
          onClick={() => setSelected(null)}
        >
          <aside
            className="h-full w-full max-w-lg overflow-y-auto border-l border-[var(--card-border)] bg-surface p-6 shadow-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-6 flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-ink">Transaction detail</h3>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="rounded-full p-1.5 text-ink-3 hover:bg-[var(--chip)] hover:text-ink"
              >
                <X size={18} />
              </button>
            </div>

            <dl className="space-y-3 rounded-[16px] bg-surface-2 p-4 text-sm">
              {[
                ["Reference", selected.transaction_ref],
                ["Device", selected.child_device_id],
                ["Plan", selected.plan_name ?? "—"],
                ["Amount", fmtIDR(selected.amount)],
                ["Status", selected.status],
                ["Gateway", selected.payment_gateway],
                ["Created", fmtDate(selected.created_at)],
                ["Paid at", fmtDate(selected.paid_at)],
                ["Refunded", selected.refundedTotal > 0 ? fmtIDR(selected.refundedTotal) : "—"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4">
                  <dt className="text-ink-2">{k}</dt>
                  <dd className="text-right font-semibold text-ink">{v}</dd>
                </div>
              ))}
            </dl>

            {drawerRefunds.length > 0 ? (
              <div className="mt-6">
                <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-2">
                  Refund history ({drawerRefunds.length})
                </h4>
                <ul className="space-y-2">
                  {drawerRefunds.map((rf) => (
                    <li
                      key={rf.id}
                      className="rounded-[14px] border border-[var(--primary-line)] bg-[var(--primary-050)] p-3 text-xs"
                    >
                      <div className="flex justify-between">
                        <span className="font-bold text-[var(--primary-strong)]">
                          {fmtIDR(rf.amount)}
                        </span>
                        <span className="text-ink-2">{fmtDate(rf.created_at)}</span>
                      </div>
                      <p className="mt-1 text-ink">{rf.reason}</p>
                      <p className="mt-1 text-ink-2">
                        by {rf.created_by_email}
                        {rf.gateway_reference
                          ? ` · gateway ref ${rf.gateway_reference}`
                          : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <h4 className="mb-2 mt-6 text-xs font-bold uppercase tracking-wider text-ink-2">
              Raw webhook payload
            </h4>
            <pre className="max-h-96 overflow-auto rounded-[16px] border border-[var(--line-on-cream)] bg-surface-2 p-4 font-mono text-xs text-ink-soft">
              {selected.raw_payload
                ? JSON.stringify(selected.raw_payload, null, 2)
                : "No payload stored for this transaction."}
            </pre>
          </aside>
        </div>
      ) : null}

      {refundTarget ? (
        <RefundDialog
          tx={refundTarget}
          onClose={() => setRefundTarget(null)}
          onCompleted={(msg) => {
            setRefundTarget(null);
            setToast(msg);
            setTimeout(() => setToast(null), 6000);
          }}
        />
      ) : null}

      {confirmTarget ? (
        <ConfirmDialog
          open
          tone="danger"
          busy={pending}
          title={`Mark as ${confirmTarget.toStatus}?`}
          body={
            <span>
              Transaction <code className="font-mono">{confirmTarget.row.transaction_ref}</code>{" "}
              will be marked <strong>{confirmTarget.toStatus}</strong>.
            </span>
          }
          confirmLabel={confirmTarget.toStatus === "failed" ? "Mark failed" : "Mark paid & apply plan"}
          onCancel={() => setConfirmTarget(null)}
          onConfirm={() => {
            const { row, toStatus } = confirmTarget;
            setConfirmTarget(null);
            runAction(() => overrideStatusAction(row.transaction_ref, toStatus));
          }}
        />
      ) : null}
    </div>
  );
}

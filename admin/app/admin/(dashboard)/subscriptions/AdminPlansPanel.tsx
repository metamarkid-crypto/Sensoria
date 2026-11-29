"use client";

import { useState, useTransition } from "react";
import { Save, Power, BadgeCheck, Users, Search, Plus, Globe } from "lucide-react";
import clsx from "clsx";
import type { PlanRow, CurrencyConfigRow } from "@/lib/types";
import type { SubOverviewItem } from "@/lib/subscriptions";
import {
  FilterTabs,
  Pagination,
  PagerBar,
  type QueryParams,
} from "@/components/TableNav";
import {
  Card,
  EmptyState,
  SubscriptionBadge,
  fmtDate,
  fmtIDR,
} from "@/components/ui";
import ConfirmDialog from "@/components/ConfirmDialog";
import Modal from "@/components/Modal";
import {
  upsertPlanAction,
  upsertCurrencyRatesAction,
  togglePlanActiveAction,
  markRoyaltyPaidAction,
} from "./actions";
import type { RoyaltyRecord } from "@/lib/analytics";

type PlanDraft = {
  id?: string;
  name: string;
  description: string;
  /** "combo" = subscription time · "slots" = one-time parent-slot pack. */
  kind: "combo" | "slots";
  duration_months: number;
  slot_count: number;
  price: string;
  price_myr: string;
  price_sgd: string;
  price_bnd: string;
  price_usd: string;
};

const EMPTY_DRAFT: PlanDraft = {
  name: "",
  description: "",
  kind: "combo",
  duration_months: 1,
  slot_count: 1,
  price: "",
  price_myr: "",
  price_sgd: "",
  price_bnd: "",
  price_usd: "",
};

export default function AdminPlansPanel({
  plans,
  currencyConfigs = [],
  items,
  royaltyHistory,
  royaltyTotal,
  royaltyPage,
  royaltyPageSize,
  dashboardOwner,
  subTotal,
  subPage,
  subPageSize,
  params,
}: {
  plans: PlanRow[];
  currencyConfigs?: CurrencyConfigRow[];
  /** ONE page of subscribers (server-paginated, 10 by default). */
  items: SubOverviewItem[];
  /** ONE page of royalty months + their settlement state (lib/royalty.ts). */
  royaltyHistory: RoyaltyRecord[];
  royaltyTotal: number;
  royaltyPage: number;
  royaltyPageSize: number;
  /** Viewer has `subscriptions:pricing` capability (Owner or granted custom role). */
  dashboardOwner: boolean;
  subTotal: number;
  subPage: number;
  subPageSize: number;
  /** URL filters for the subscriber table (?status=&q=&page=). */
  params: QueryParams;
}) {
  const myrCfg = currencyConfigs.find((c) => c.currency === "MYR");
  const sgdCfg = currencyConfigs.find((c) => c.currency === "SGD");
  const bndCfg = currencyConfigs.find((c) => c.currency === "BND");
  const usdCfg = currencyConfigs.find((c) => c.currency === "USD");
  const activeMyrRate = Number(myrCfg?.qris_rate_to_idr || 3600);
  const activeSgdRate = Number(sgdCfg?.qris_rate_to_idr || 12000);
  const activeBndRate = Number(bndCfg?.qris_rate_to_idr || 12000);
  const activeUsdRate = Number(usdCfg?.qris_rate_to_idr || 16000);

  const [draft, setDraft] = useState<PlanDraft>(EMPTY_DRAFT);
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [ratesModalOpen, setRatesModalOpen] = useState(false);
  const [myrRateInput, setMyrRateInput] = useState(String(activeMyrRate));
  const [sgdRateInput, setSgdRateInput] = useState(String(activeSgdRate));
  const [bndRateInput, setBndRateInput] = useState(String(activeBndRate));
  const [usdRateInput, setUsdRateInput] = useState(String(activeUsdRate));
  const [toast, setToast] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [hideTarget, setHideTarget] = useState<PlanRow | null>(null);
  const [savingMonth, setSavingMonth] = useState<string | null>(null);

  const run = (fn: () => Promise<{ ok: boolean; message: string }>) => {
    startTransition(async () => {
      const res = await fn();
      setToast(res.message);
      setTimeout(() => setToast(null), 4000);
    });
  };

  const savePlan = () => {
    const price = Number(draft.price);
    const parseOpt = (s: string) => {
      const n = s.trim() ? Number(s) : NaN;
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    startTransition(async () => {
      const res = await upsertPlanAction({
        id: draft.id,
        name: draft.name,
        description: draft.description || null,
        kind: draft.kind,
        duration_months: draft.duration_months,
        slot_count: draft.kind === "slots" ? draft.slot_count : null,
        price: Number.isFinite(price) ? price : -1,
        price_myr: parseOpt(draft.price_myr),
        price_sgd: parseOpt(draft.price_sgd),
        price_bnd: parseOpt(draft.price_bnd),
        price_usd: parseOpt(draft.price_usd),
        currency: "IDR",
      });
      setToast(res.message);
      setTimeout(() => setToast(null), 4000);
      if (res.ok) {
        setDraft(EMPTY_DRAFT);
        setPlanModalOpen(false);
      }
    });
  };

  const saveCurrencyRates = () => {
    startTransition(async () => {
      const res = await upsertCurrencyRatesAction({
        myrToIdr: Number(myrRateInput),
        sgdToIdr: Number(sgdRateInput),
        bndToIdr: Number(bndRateInput),
        usdToIdr: Number(usdRateInput),
      });
      setToast(res.message);
      setTimeout(() => setToast(null), 4000);
      if (res.ok) {
        setRatesModalOpen(false);
      }
    });
  };

  const downloadStatement = (r: RoyaltyRecord) => {
    const lines = [
      `Sensoria Developer Royalty Statement — ${r.monthKey}`,
      `Gross realized revenue (paid transactions), IDR,"${Math.round(r.revenue)}"`,
      `Refunded (money returned to customers), IDR,"${Math.round(r.refunded)}"`,
      `Net realized revenue, IDR,"${Math.round(r.net)}"`,
      `Royalty rate,10%`,
      `Royalty payable, IDR,"${Math.round(r.royalty)}"`,
      `Settlement status,${r.settlementStatus === "paid" ? "PAID" : "DUE"}`,
      r.settlementPaidAt ? `Paid at,"${r.settlementPaidAt}"` : null,
      r.settlementProofUrl ? `Proof,${r.settlementProofUrl}` : null,
    ].filter(Boolean);
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sensoria-royalty-${r.monthKey}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <Card
        title="Plans & multi-region pricing (IDR · MYR · SGD · BND · USD)"
        action={
          dashboardOwner ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setMyrRateInput(String(activeMyrRate));
                  setSgdRateInput(String(activeSgdRate));
                  setBndRateInput(String(activeBndRate));
                  setUsdRateInput(String(activeUsdRate));
                  setRatesModalOpen(true);
                }}
                className="btn-ghost text-xs"
              >
                <Globe size={14} /> Kurs QRIS Global
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraft(EMPTY_DRAFT);
                  setPlanModalOpen(true);
                }}
                className="btn-primary text-xs"
              >
                <Plus size={14} /> Buat Paket
              </button>
            </div>
          ) : null
        }
      >
        <p className="mb-3 text-xs text-ink-2">
          Gateway aktif: <strong>QRIS GoBiz (Global)</strong> · Kurs Settlement:{" "}
          <strong>1 MYR = {fmtIDR(activeMyrRate)}</strong> ·{" "}
          <strong>1 SGD = {fmtIDR(activeSgdRate)}</strong> ·{" "}
          <strong>1 BND = {fmtIDR(activeBndRate)}</strong> ·{" "}
          <strong>1 USD = {fmtIDR(activeUsdRate)}</strong>
        </p>
        {plans.length === 0 ? (
          <EmptyState>No plans yet — click &ldquo;Buat Paket&rdquo; to create the first one.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-[var(--line-on-white)]">
              <thead>
                <tr>
                  <th className="table-head">Name</th>
                  <th className="table-head">Type</th>
                  <th className="table-head">IDR (ID)</th>
                  <th className="table-head">MYR (MY)</th>
                  <th className="table-head">SGD (SG)</th>
                  <th className="table-head">BND (BN)</th>
                  <th className="table-head">USD (Global)</th>
                  <th className="table-head">Status</th>
                  {dashboardOwner ? <th className="table-head">Actions</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line-on-white)]">
                {plans.map((p) => (
                  <tr key={p.id} className="transition hover:bg-[var(--row-hover)]">
                    <td className="table-cell">
                      <p className="font-semibold text-ink">{p.name}</p>
                      {p.description ? (
                        <p className="text-xs text-ink-3">{p.description}</p>
                      ) : null}
                    </td>
                    <td className="table-cell">
                      {p.kind === "slots" ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-primary-deep">
                          <Users size={12} /> +{p.slot_count ?? 1} slot
                          {(p.slot_count ?? 1) > 1 ? "s" : ""} · one-time
                        </span>
                      ) : (
                        <span className="text-xs font-medium text-ink-soft">
                          {p.duration_months} mo subscription
                        </span>
                      )}
                    </td>
                    <td className="table-cell font-semibold text-ink">
                      {fmtIDR(Number(p.price))}
                    </td>
                    <td className="table-cell">
                      {p.price_myr != null && Number(p.price_myr) > 0 ? (
                        <div>
                          <span className="font-semibold text-ink">
                            RM {Number(p.price_myr).toLocaleString("en-MY")}
                          </span>
                          <p className="text-[11px] text-ink-3">
                            ≈ {fmtIDR(Math.round(Number(p.price_myr) * activeMyrRate))}
                          </p>
                        </div>
                      ) : (
                        <span className="text-xs text-ink-3">—</span>
                      )}
                    </td>
                    <td className="table-cell">
                      {p.price_sgd != null && Number(p.price_sgd) > 0 ? (
                        <div>
                          <span className="font-semibold text-ink">
                            S$ {Number(p.price_sgd).toLocaleString("en-SG")}
                          </span>
                          <p className="text-[11px] text-ink-3">
                            ≈ {fmtIDR(Math.round(Number(p.price_sgd) * activeSgdRate))}
                          </p>
                        </div>
                      ) : (
                        <span className="text-xs text-ink-3">—</span>
                      )}
                    </td>
                    <td className="table-cell">
                      {p.price_bnd != null && Number(p.price_bnd) > 0 ? (
                        <div>
                          <span className="font-semibold text-ink">
                            B$ {Number(p.price_bnd).toLocaleString("en-BN")}
                          </span>
                          <p className="text-[11px] text-ink-3">
                            ≈ {fmtIDR(Math.round(Number(p.price_bnd) * activeBndRate))}
                          </p>
                        </div>
                      ) : (
                        <span className="text-xs text-ink-3">—</span>
                      )}
                    </td>
                    <td className="table-cell">
                      {p.price_usd != null && Number(p.price_usd) > 0 ? (
                        <div>
                          <span className="font-semibold text-ink">
                            $ {Number(p.price_usd).toLocaleString("en-US")}
                          </span>
                          <p className="text-[11px] text-ink-3">
                            ≈ {fmtIDR(Math.round(Number(p.price_usd) * activeUsdRate))}
                          </p>
                        </div>
                      ) : (
                        <span className="text-xs text-ink-3">—</span>
                      )}
                    </td>
                    <td className="table-cell">
                      <span
                        className={clsx(
                          "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold capitalize",
                          p.is_active
                            ? "border-[var(--green-line)] bg-[var(--green-050)] text-[var(--green-strong)]"
                            : "border-ink-line bg-surface-2 text-ink-3",
                        )}
                      >
                        {p.is_active ? "active" : "hidden"}
                      </span>
                    </td>
                    {dashboardOwner ? (
                      <td className="table-cell">
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setDraft({
                                id: p.id,
                                name: p.name,
                                description: p.description ?? "",
                                kind: p.kind ?? "combo",
                                duration_months: p.duration_months,
                                slot_count: p.slot_count ?? 1,
                                price: String(p.price),
                                price_myr: p.price_myr != null ? String(p.price_myr) : "",
                                price_sgd: p.price_sgd != null ? String(p.price_sgd) : "",
                                price_bnd: p.price_bnd != null ? String(p.price_bnd) : "",
                                price_usd: p.price_usd != null ? String(p.price_usd) : "",
                              });
                              setPlanModalOpen(true);
                            }}
                            className="btn-ghost"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              p.is_active
                                ? setHideTarget(p)
                                : run(() => togglePlanActiveAction(p.id, true))
                            }
                            className="btn-ghost"
                          >
                            <Power size={13} /> {p.is_active ? "Hide" : "Enable"}
                          </button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card
        title="Developer royalty ledger (10% of net realized revenue)"
        action={
          <span className="rounded-full border border-[var(--line-on-cream)] bg-surface-2 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-ink-2">
            {dashboardOwner ? "Settles monthly" : "Read-only"}
          </span>
        }
      >
        {royaltyHistory.length === 0 ? (
          <EmptyState>
            No realized revenue yet — royalty rows appear after the first paid
            transaction.
          </EmptyState>
        ) : (
          <>
            <PagerBar
              basePath="/admin/subscriptions"
              params={params}
              page={royaltyPage}
              total={royaltyTotal}
              pageSize={royaltyPageSize}
              label="months"
              pageParam="rpage"
            />
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-[var(--line-on-white)]">
                <thead>
                  <tr>
                    <th className="table-head">Month</th>
                    <th className="table-head">Gross</th>
                    <th className="table-head">Refunded</th>
                    <th className="table-head">Net</th>
                    <th className="table-head">Royalty (10%)</th>
                    <th className="table-head">Settlement</th>
                    <th className="table-head">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--line-on-white)]">
                  {royaltyHistory.map((r) => {
                    const isPaid = r.settlementStatus === "paid";
                    return (
                      <tr key={r.monthKey} className="transition hover:bg-[var(--row-hover)]">
                        <td className="table-cell font-semibold text-ink">{r.monthKey}</td>
                        <td className="table-cell text-ink-soft">{fmtIDR(r.revenue)}</td>
                        <td className="table-cell font-medium text-[var(--red-strong)]">
                          {r.refunded > 0 ? `−${fmtIDR(r.refunded)}` : "—"}
                        </td>
                        <td className="table-cell font-medium text-ink">{fmtIDR(r.net)}</td>
                        <td className="table-cell font-bold text-primary-deep">
                          {fmtIDR(r.royalty)}
                        </td>
                        <td className="table-cell">
                          {isPaid ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--green-line)] bg-[var(--green-050)] px-2.5 py-0.5 text-[11px] font-bold uppercase text-[var(--green-strong)]">
                              <BadgeCheck size={12} /> paid
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full border border-[var(--amber-line)] bg-[var(--amber-tint)] px-2.5 py-0.5 text-[11px] font-bold uppercase text-[var(--amber-strong)]">
                              due
                            </span>
                          )}
                        </td>
                        <td className="table-cell">
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => downloadStatement(r)}
                              className="btn-ghost text-xs"
                              title="Download CSV statement"
                            >
                              Statement
                            </button>
                            {dashboardOwner && !isPaid ? (
                              <button
                                type="button"
                                disabled={pending || savingMonth === r.monthKey}
                                onClick={() => {
                                  setSavingMonth(r.monthKey);
                                  run(async () => {
                                    const res = await markRoyaltyPaidAction(
                                      r.monthKey,
                                      r.royalty,
                                    );
                                    setSavingMonth(null);
                                    return res;
                                  });
                                }}
                                className="btn-ghost border-[var(--green-line)] bg-[var(--green-050)] text-xs text-[var(--green-strong)] hover:opacity-90"
                                title="Mark this month as settled to the developer"
                              >
                                Mark paid
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination
              basePath="/admin/subscriptions"
              params={params}
              page={royaltyPage}
              total={royaltyTotal}
              pageSize={royaltyPageSize}
              label="months"
              pageParam="rpage"
            />
          </>
        )}
        <p className="mt-3 text-xs text-ink-3">
          Royalty counts only <strong className="text-ink-2">paid</strong> money,
          minus refunds — pending or failed transactions are never royalty-eligible.
          “Statement” downloads the monthly CSV breakdown as settlement proof.
        </p>
      </Card>

      <Card title="Current subscriptions — stacking preview (+1 month)">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <FilterTabs
            basePath="/admin/subscriptions"
            params={{ ...params, page: undefined }}
            paramKey="status"
            options={["active", "trial", "expired", "cancelled"].map((s) => ({
              value: s,
              label: s,
            }))}
          />
          <form method="get" action="/admin/subscriptions" className="flex items-center gap-2">
            {typeof params.status === "string" && params.status ? (
              <input type="hidden" name="status" value={params.status} />
            ) : null}
            <div className="relative">
              <Search
                size={14}
                className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3"
              />
              <input
                name="q"
                defaultValue={typeof params.q === "string" ? params.q : ""}
                placeholder="Search child name"
                className="glass-input w-56 pl-9"
              />
            </div>
            <button type="submit" className="btn-ghost">
              Filter
            </button>
          </form>
          <span className="ml-auto text-xs font-medium text-ink-3">
            {subTotal.toLocaleString("id-ID")} subscription
            {subTotal === 1 ? "" : "s"}
          </span>
        </div>

        <PagerBar
          basePath="/admin/subscriptions"
          params={params}
          page={subPage}
          pageSize={subPageSize}
          total={subTotal}
          label="subscriptions"
        />

        {items.length === 0 ? (
          <EmptyState>No subscription rows match.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-[var(--line-on-white)]">
              <thead>
                <tr>
                  <th className="table-head">Child</th>
                  <th className="table-head">Status</th>
                  <th className="table-head">Plan</th>
                  <th className="table-head">Current end</th>
                  <th className="table-head">If +1 month stacked now</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line-on-white)]">
                {items.map((s) => (
                  <tr
                    key={s.subscription.id}
                    className="transition hover:bg-[var(--row-hover)]"
                  >
                    <td className="table-cell">
                      <p className="font-semibold text-ink">{s.childNickname ?? "—"}</p>
                      <p className="font-mono text-[11px] text-ink-3">
                        {s.subscription.child_device_id.slice(0, 8)}…
                      </p>
                    </td>
                    <td className="table-cell">
                      <SubscriptionBadge status={s.subscription.status} />
                    </td>
                    <td className="table-cell text-xs font-medium text-ink">
                      {s.planName ?? "—"}
                      {s.planPrice ? (
                        <span className="text-ink-3"> · {fmtIDR(s.planPrice)}</span>
                      ) : null}
                    </td>
                    <td className="table-cell text-xs text-ink-2">
                      {fmtDate(
                        s.subscription.status === "trial"
                          ? s.subscription.trial_ends_at
                          : s.subscription.expires_at,
                      )}
                    </td>
                    <td className="table-cell text-xs font-semibold text-primary-deep">
                      {s.projectedIfPlusOneMonth
                        ? fmtDate(s.projectedIfPlusOneMonth)
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination
          basePath="/admin/subscriptions"
          params={params}
          page={subPage}
          pageSize={subPageSize}
          total={subTotal}
          label="subscriptions"
        />
      </Card>

      {/* Create / Edit Plan Modal */}
      <Modal
        open={planModalOpen}
        onClose={() => setPlanModalOpen(false)}
        busy={pending}
        size="lg"
        title={draft.id ? "Edit Paket" : "Buat Paket Baru"}
        subtitle={
          draft.kind === "slots"
            ? "Slot pack bersifat pembelian satu kali permanen."
            : "Combo plan menambah durasi aktif anak secara akumulatif (30.4375 hari/bulan)."
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">Plan name *</span>
              <input
                placeholder="mis. Combo 1 Bulan"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className="glass-input"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">Type</span>
              <select
                value={draft.kind}
                onChange={(e) =>
                  setDraft({ ...draft, kind: e.target.value as PlanDraft["kind"] })
                }
                className="glass-input"
              >
                <option value="combo">Combo subscription (recurring time)</option>
                <option value="slots">Parent-slot pack (one-time, permanent)</option>
              </select>
            </label>
            {draft.kind === "combo" ? (
              <label>
                <span className="mb-1 block text-xs font-semibold text-ink-soft">Duration</span>
                <select
                  value={draft.duration_months}
                  onChange={(e) =>
                    setDraft({ ...draft, duration_months: Number(e.target.value) })
                  }
                  className="glass-input"
                >
                  {[1, 6, 12].map((m) => (
                    <option key={m} value={m}>
                      {m} month{m > 1 ? "s" : ""}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label>
                <span className="mb-1 block text-xs font-semibold text-ink-soft">Slot count</span>
                <select
                  value={draft.slot_count}
                  onChange={(e) =>
                    setDraft({ ...draft, slot_count: Number(e.target.value) })
                  }
                  className="glass-input"
                >
                  {[1, 2].map((n) => (
                    <option key={n} value={n}>
                      +{n} parent slot{n > 1 ? "s" : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Harga Indonesia (IDR) *
              </span>
              <input
                placeholder="35000"
                inputMode="numeric"
                value={draft.price}
                onChange={(e) => setDraft({ ...draft, price: e.target.value })}
                className="glass-input"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Harga Malaysia (MYR)
              </span>
              <input
                placeholder="19.00"
                inputMode="decimal"
                value={draft.price_myr}
                onChange={(e) => setDraft({ ...draft, price_myr: e.target.value })}
                className="glass-input"
              />
              {draft.price_myr && Number(draft.price_myr) > 0 ? (
                <span className="mt-1 block text-[11px] text-ink-3">
                  Settlement QRIS ≈ {fmtIDR(Math.round(Number(draft.price_myr) * activeMyrRate))}
                </span>
              ) : null}
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Harga Singapura (SGD)
              </span>
              <input
                placeholder="6.90"
                inputMode="decimal"
                value={draft.price_sgd}
                onChange={(e) => setDraft({ ...draft, price_sgd: e.target.value })}
                className="glass-input"
              />
              {draft.price_sgd && Number(draft.price_sgd) > 0 ? (
                <span className="mt-1 block text-[11px] text-ink-3">
                  Settlement QRIS ≈ {fmtIDR(Math.round(Number(draft.price_sgd) * activeSgdRate))}
                </span>
              ) : null}
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Harga Brunei (BND)
              </span>
              <input
                placeholder="6.90"
                inputMode="decimal"
                value={draft.price_bnd}
                onChange={(e) => setDraft({ ...draft, price_bnd: e.target.value })}
                className="glass-input"
              />
              {draft.price_bnd && Number(draft.price_bnd) > 0 ? (
                <span className="mt-1 block text-[11px] text-ink-3">
                  Settlement QRIS ≈ {fmtIDR(Math.round(Number(draft.price_bnd) * activeBndRate))}
                </span>
              ) : null}
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Harga Internasional Default (USD)
              </span>
              <input
                placeholder="4.99"
                inputMode="decimal"
                value={draft.price_usd}
                onChange={(e) => setDraft({ ...draft, price_usd: e.target.value })}
                className="glass-input"
              />
              {draft.price_usd && Number(draft.price_usd) > 0 ? (
                <span className="mt-1 block text-[11px] text-ink-3">
                  Settlement QRIS ≈ {fmtIDR(Math.round(Number(draft.price_usd) * activeUsdRate))}
                </span>
              ) : null}
            </label>
            <label className="sm:col-span-2">
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Description (optional)
              </span>
              <input
                placeholder="Keterangan singkat pada paywall..."
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                className="glass-input"
              />
            </label>
          </div>
          <div className="flex justify-end gap-2 border-t border-[var(--line-on-white)] pt-4">
            <button
              type="button"
              onClick={() => setPlanModalOpen(false)}
              disabled={pending}
              className="btn-ghost"
            >
              Batal
            </button>
            <button type="button" onClick={savePlan} disabled={pending} className="btn-primary">
              <Save size={14} /> {draft.id ? "Simpan Perubahan" : "Simpan Paket"}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={ratesModalOpen}
        onClose={() => setRatesModalOpen(false)}
        title="Pengaturan Kurs Settlement QRIS Global"
        subtitle="Seluruh transaksi Malaysia (MYR), Singapura (SGD), Brunei (BND), dan Internasional (USD) tetap diproses melalui satu gateway QRIS GoBiz dengan nominal IDR hasil konversi kurs ini."
        size="md"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                1 MYR (Ringgit Malaysia) = IDR
              </span>
              <input
                type="number"
                min={1}
                step="10"
                value={myrRateInput}
                onChange={(e) => setMyrRateInput(e.target.value)}
                className="glass-input"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                1 SGD (Dollar Singapura) = IDR
              </span>
              <input
                type="number"
                min={1}
                step="50"
                value={sgdRateInput}
                onChange={(e) => setSgdRateInput(e.target.value)}
                className="glass-input"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                1 BND (Dollar Brunei) = IDR
              </span>
              <input
                type="number"
                min={1}
                step="50"
                value={bndRateInput}
                onChange={(e) => setBndRateInput(e.target.value)}
                className="glass-input"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                1 USD (US Dollar Default) = IDR
              </span>
              <input
                type="number"
                min={1}
                step="50"
                value={usdRateInput}
                onChange={(e) => setUsdRateInput(e.target.value)}
                className="glass-input"
              />
            </label>
          </div>
          <p className="rounded-xl border border-[var(--line-on-white)] bg-surface-2 px-3 py-2 text-xs text-ink-2">
            Saat pengguna luar negeri membuka checkout, halaman menampilkan harga lokal (<strong>RM</strong> / <strong>S$</strong> / <strong>B$</strong> / <strong>$</strong>) beserta transparansi tagihan QRIS Global dalam <strong>IDR</strong> agar mutasi GoBiz terverifikasi otomatis.
          </p>
          <div className="flex justify-end gap-2 border-t border-[var(--line-on-white)] pt-4">
            <button
              type="button"
              onClick={() => setRatesModalOpen(false)}
              disabled={pending}
              className="btn-ghost"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={saveCurrencyRates}
              disabled={pending}
              className="btn-primary"
            >
              <Save size={14} /> Simpan Kurs
            </button>
          </div>
        </div>
      </Modal>

      {hideTarget ? (
        <ConfirmDialog
          open
          tone="danger"
          busy={pending}
          title="Hide this plan?"
          body={
            <span>
              <strong>{hideTarget.name}</strong> disappears from the paywall
              immediately. Existing subscriptions are unaffected; re-enable it
              any time.
            </span>
          }
          confirmLabel="Hide plan"
          onCancel={() => setHideTarget(null)}
          onConfirm={() => {
            const target = hideTarget;
            setHideTarget(null);
            run(() => togglePlanActiveAction(target.id, false));
          }}
        />
      ) : null}

      {toast ? (
        <div className="fixed bottom-24 right-4 z-50 rounded-2xl border border-primary-line bg-surface px-4 py-3 text-sm font-medium text-ink shadow-pop sm:right-6 md:bottom-6">
          {toast}
        </div>
      ) : null}
    </div>
  );
}

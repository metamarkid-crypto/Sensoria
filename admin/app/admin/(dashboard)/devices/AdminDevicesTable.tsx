"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Search, CalendarClock, Ban, Tablets, X, Loader2, Phone } from "lucide-react";
import clsx from "clsx";
import type { DeviceListItem, FleetStats } from "@/lib/devices";
import { Pagination, PagerBar, type QueryParams } from "@/components/TableNav";
import type { DeviceDossier } from "@/lib/lookup";
import {
  Card,
  EmptyState,
  StatCard,
  SubscriptionBadge,
  fmtDate,
} from "@/components/ui";
import ConfirmDialog from "@/components/ConfirmDialog";
import DeviceDossierPanel from "@/components/DeviceDossierPanel";
import { extendTrialAction, revokePlanAction } from "./actions";
import {
  getDeviceDossierAction,
  emergencyLocateAction,
  purgeDeviceLocationsAction,
} from "../lookup/actions";

export default function AdminDevicesTable({
  items,
  stats,
  dossiers,
  dashboardOwner,
  canEditEntitlement,
  total,
  page,
  pageSize,
  params,
}: {
  items: DeviceListItem[];
  stats: FleetStats;
  /** Optional pre-fetched dossiers (defaults empty for fast SSR; fetched on click). */
  dossiers: DeviceDossier[];
  dashboardOwner: boolean;
  canEditEntitlement?: boolean;
  /** Matched rows across all pages (server count) — drives the pager. */
  total: number;
  page: number;
  pageSize: number;
  /** Current URL filters — the pager re-links with them, not client state. */
  params: QueryParams;
}) {
  const allowEntitlement = canEditEntitlement ?? dashboardOwner;
  const router = useRouter();
  const roleFilter =
    params.role === "Child" || params.role === "Parent" ? params.role : "all";
  const search = typeof params.q === "string" ? params.q : "";
  const [toast, setToast] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [revokeTarget, setRevokeTarget] = useState<DeviceListItem | null>(null);

  // Row-click dossier.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [fallbackDossier, setFallbackDossier] = useState<DeviceDossier | null>(null);
  const [loadingDossier, setLoadingDossier] = useState(false);
  const drawerRef = useRef<HTMLDivElement | null>(null);

  // Emergency locate + purge (both Owner-only, both audited).
  const [emergencyBusy, setEmergencyBusy] = useState(false);
  const [purgeTarget, setPurgeTarget] = useState<DeviceDossier | null>(null);
  const [purgePending, startPurge] = useTransition();

  const dossierById = useMemo(
    () => new Map(dossiers.map((d) => [d.device.id, d])),
    [dossiers],
  );

  const showToast = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 5000);
  };

  const runAction = (fn: () => Promise<{ ok: boolean; message: string }>) => {
    startTransition(async () => {
      const res = await fn();
      showToast(res.message);
      if (selectedId && !dossierById.has(selectedId)) {
        getDeviceDossierAction(selectedId).then(setFallbackDossier);
      }
      router.refresh();
    });
  };

  const openDossier = (deviceId: string) => {
    setSelectedId(deviceId);
    setFallbackDossier(dossierById.get(deviceId) ?? null);
    if (!dossierById.has(deviceId)) {
      setLoadingDossier(true);
      getDeviceDossierAction(deviceId)
        .then(setFallbackDossier)
        .finally(() => setLoadingDossier(false));
    }
    requestAnimationFrame(() =>
      drawerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  };

  const selectedDossier = selectedId
    ? dossierById.get(selectedId) ?? fallbackDossier
    : null;
  const selectedItem = selectedId
    ? items.find((i) => i.device.id === selectedId) ?? null
    : null;

  const handleEmergencyLocate = async (deviceId: string, reason: string) => {
    setEmergencyBusy(true);
    try {
      return await emergencyLocateAction(deviceId, reason);
    } finally {
      setEmergencyBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard label="Total devices" value={stats.totalDevices} />
        <StatCard label="Children" value={stats.children} />
        <StatCard label="Parents" value={stats.parents} />
        <StatCard accent label="Online (24h)" value={stats.online24h} />
      </div>

      <Card
        title="Device fleet"
        action={<Tablets size={16} className="text-primary" />}
      >
        {/* Filters are a plain GET form: the server filters and pages the
            rows, so the browser never holds the whole fleet. */}
        <form
          method="get"
          action="/admin/devices"
          className="mb-4 flex flex-wrap items-center gap-3"
        >
          <div className="flex gap-1 rounded-full border border-ink-line bg-surface-2 p-1">
            {(["all", "Child", "Parent"] as const).map((r) => {
              const on = roleFilter === r;
              return (
                <button
                  key={r}
                  type="submit"
                  name="role"
                  value={r === "all" ? "" : r}
                  className={clsx(
                    "rounded-full px-3.5 py-1.5 text-xs font-semibold transition",
                    on
                      ? "bg-surface text-primary-deep shadow-sm"
                      : "text-ink-2 hover:text-ink",
                    on && "cursor-default",
                  )}
                  aria-pressed={on}
                >
                  {r}
                </button>
              );
            })}
          </div>
          <div className="relative">
            <Search
              size={14}
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3"
            />
            <input
              name="q"
              defaultValue={search}
              placeholder="Search id / child name / parent"
              className="glass-input w-72 pl-9"
            />
          </div>
          <button type="submit" className="btn-ghost">
            Filter
          </button>
          <span className="ml-auto text-xs font-medium text-ink-3">
            {total.toLocaleString("id-ID")} device
            {total === 1 ? "" : "s"} · click a row for the full dossier
          </span>
        </form>

        <PagerBar
          basePath="/admin/devices"
          params={params}
          page={page}
          pageSize={pageSize}
          total={total}
          label="devices"
        />

        {items.length === 0 ? (
          <EmptyState>No devices match.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-[var(--line-on-white)]">
              <thead>
                <tr>
                  <th className="table-head">Device / Name</th>
                  <th className="table-head">Role</th>
                  <th className="table-head">Parents / children</th>
                  <th className="table-head">Subscription</th>
                  <th className="table-head">Ends</th>
                  <th className="table-head">Custom words</th>
                  <th className="table-head">Last seen</th>
                  <th className="table-head">Quick actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line-on-white)]">
                {items.map((i) => (
                  <tr
                    key={i.device.id}
                    onClick={() => openDossier(i.device.id)}
                    className={clsx(
                      "cursor-pointer transition hover:bg-[var(--row-hover)]",
                      selectedId === i.device.id && "bg-primary-soft/55",
                    )}
                    title="Open device dossier"
                  >
                    <td className="table-cell">
                      <p className="font-semibold text-ink">
                        {i.device.role === "Parent"
                          ? i.parentContact?.name ?? "Orang Tua"
                          : i.profile?.nickname ?? i.profile?.full_name ?? "—"}
                      </p>
                      {i.device.role === "Parent" && i.parentContact?.phone ? (
                        <p className="mt-0.5 flex items-center gap-1 text-[10.5px] font-medium text-primary-deep">
                          <Phone size={9} /> {i.parentContact.phone}
                        </p>
                      ) : null}
                      <p className="font-mono text-[11px] text-ink-3">
                        {i.device.id.slice(0, 8)}…
                      </p>
                    </td>
                    <td className="table-cell text-xs font-semibold uppercase tracking-wide text-ink-2">
                      {i.device.role}
                    </td>
                    <td className="table-cell">
                      {i.device.role === "Parent" ? (
                        i.children.length > 0 ? (
                          <div className="text-xs text-ink-soft">
                            <p className="font-medium">
                              {i.children
                                .map((c) => c.nickname ?? c.fullName ?? "—")
                                .join(", ")}
                            </p>
                            <p className="text-[10px] text-ink-3">
                              monitors {i.children.length} child
                              {i.children.length > 1 ? "ren" : ""}
                            </p>
                          </div>
                        ) : (
                          <span className="text-xs text-ink-3">—</span>
                        )
                      ) : (
                        <div className="text-xs">
                          <span
                            className={clsx(
                              "rounded-full border px-2 py-0.5 font-semibold",
                              i.slotsUsed >= i.maxParentSlots
                                ? "border-[var(--amber-line)] bg-[var(--amber-tint)] text-[var(--amber-strong)]"
                                : "border-ink-line bg-surface-2 text-ink-soft",
                            )}
                            title={
                              i.slotsUsed >= i.maxParentSlots
                                ? "At capacity — additional parents require a Slot Parent pack"
                                : undefined
                            }
                          >
                            {i.slotsUsed}/{i.maxParentSlots}
                          </span>
                          {i.parentContact?.name || i.parentLabels.length > 0 ? (
                            <p className="mt-0.5 text-[10.5px] font-medium text-ink-2">
                              {[i.parentContact?.name, ...i.parentLabels]
                                .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx)
                                .join(" · ")}
                            </p>
                          ) : null}
                          {i.parentContact?.phone ? (
                            <p className="mt-0.5 flex items-center gap-1 text-[10px] font-medium text-primary-deep">
                              <Phone size={9} /> {i.parentContact.phone}
                            </p>
                          ) : null}
                        </div>
                      )}
                    </td>
                    <td className="table-cell">
                      {i.subscription ? (
                        <SubscriptionBadge status={i.subscription.status} />
                      ) : (
                        <span className="text-xs text-ink-3">none</span>
                      )}
                    </td>
                    <td className="table-cell text-xs text-ink-2">
                      {fmtDate(
                        i.subscription?.status === "trial"
                          ? i.subscription.trialEndsAt
                          : i.subscription?.expiresAt ?? null,
                      )}
                    </td>
                    <td className="table-cell text-xs font-medium text-ink">
                      {i.customWordCount}
                    </td>
                    <td className="table-cell text-xs text-ink-2">
                      {fmtDate(i.device.last_seen)}
                    </td>
                    <td className="table-cell">
                      {allowEntitlement && i.device.role === "Child" ? (
                        <div className="flex gap-2" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              runAction(() => extendTrialAction(i.device.id, 7))
                            }
                            className="btn-ghost"
                            title="Grant a 7-day manual extension"
                          >
                            <CalendarClock size={13} /> +7d
                          </button>
                          {i.subscription && i.subscription.status !== "cancelled" ? (
                            <button
                              type="button"
                              disabled={pending}
                              onClick={() => setRevokeTarget(i)}
                              className="btn-ghost border-[var(--red-line)] bg-[var(--red-tint)] text-[var(--red-strong)] hover:opacity-90"
                            >
                              <Ban size={13} /> Revoke
                            </button>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-xs text-ink-3">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination
          basePath="/admin/devices"
          params={params}
          page={page}
          pageSize={pageSize}
          total={total}
          label="devices"
        />
      </Card>

      {/* ── Row-click dossier — same shared panel as /admin/lookup ─────────── */}
      {selectedId ? (
        <div ref={drawerRef} className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-lg font-bold text-ink">Device dossier</h2>
            <button
              type="button"
              onClick={() => {
                setSelectedId(null);
                setFallbackDossier(null);
              }}
              className="btn-ghost"
            >
              <X size={14} /> Close
            </button>
          </div>

          {loadingDossier && !selectedDossier ? (
            <Card>
              <div className="flex items-center gap-3 py-8 text-ink-2">
                <Loader2 size={18} className="animate-spin text-primary" />
                Loading device story…
              </div>
            </Card>
          ) : selectedDossier ? (
            <>
              {/* Entitlement actions for the selected child (gated by capability). */}
              {allowEntitlement && selectedItem?.device.role === "Child" ? (
                <Card>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="mr-2 text-xs font-bold uppercase tracking-wide text-ink-3">
                      Entitlement actions
                    </span>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() =>
                        runAction(() => extendTrialAction(selectedItem.device.id, 7))
                      }
                      className="btn-ghost"
                    >
                      <CalendarClock size={13} /> Extend +7 days
                    </button>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() =>
                        runAction(() => extendTrialAction(selectedItem.device.id, 30))
                      }
                      className="btn-ghost"
                    >
                      <CalendarClock size={13} /> Extend +30 days
                    </button>
                    {selectedItem.subscription &&
                    selectedItem.subscription.status !== "cancelled" ? (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => setRevokeTarget(selectedItem)}
                        className="btn-ghost border-[var(--red-line)] bg-[var(--red-tint)] text-[var(--red-strong)] hover:opacity-90"
                      >
                        <Ban size={13} /> Revoke plan
                      </button>
                    ) : null}
                  </div>
                </Card>
              ) : null}

              <DeviceDossierPanel
                key={selectedDossier.device.id}
                dossier={selectedDossier}
                dashboardOwner={dashboardOwner}
                canEditEntitlement={allowEntitlement}
                onPurge={(d) => setPurgeTarget(d)}
                onEmergencyLocate={handleEmergencyLocate}
                emergencyBusy={emergencyBusy}
                onRefreshDossier={() => {
                  const id = selectedDossier.device.id;
                  getDeviceDossierAction(id).then(setFallbackDossier);
                  router.refresh();
                }}
              />
            </>
          ) : (
            <Card>
              <EmptyState>Device not found.</EmptyState>
            </Card>
          )}
        </div>
      ) : null}

      {/* Revoke is irreversible from the dashboard — confirm explicitly. */}
      {revokeTarget ? (
        <ConfirmDialog
          open
          tone="danger"
          busy={pending}
          title="Revoke this plan?"
          body={
            <span>
              The plan for{" "}
              <strong>
                {revokeTarget.profile?.nickname ?? revokeTarget.device.id}
              </strong>{" "}
              will be cancelled and the child&apos;s devices will lock on their
              next sync. This cannot be undone from the dashboard — a new
              purchase is required to restore access.
            </span>
          }
          confirmLabel="Revoke plan"
          onCancel={() => setRevokeTarget(null)}
          onConfirm={() => {
            const target = revokeTarget;
            setRevokeTarget(null);
            runAction(() => revokePlanAction(target.device.id));
          }}
        />
      ) : null}

      {/* Purge (Owner-only, audited) — same semantics as on /admin/lookup. */}
      {purgeTarget ? (
        <ConfirmDialog
          open
          tone="danger"
          busy={purgePending}
          title="Purge all location data?"
          body={
            <span>
              Every GPS history row and the live coordinates of{" "}
              <strong>
                {purgeTarget.profile?.nickname ?? purgeTarget.device.id}
              </strong>{" "}
              will be permanently deleted (privacy / data-deletion request).
              The child&apos;s map simply shows “no location yet” afterwards.
              This action is logged in the audit trail.
            </span>
          }
          confirmLabel="Purge location data"
          onCancel={() => setPurgeTarget(null)}
          onConfirm={() => {
            const target = purgeTarget;
            setPurgeTarget(null);
            startPurge(async () => {
              const res = await purgeDeviceLocationsAction(target.device.id);
              showToast(res.message);
              router.refresh();
            });
          }}
        />
      ) : null}

      {toast ? (
        <div className="fixed bottom-24 right-4 z-50 max-w-md rounded-2xl border border-primary-line bg-surface px-4 py-3 text-sm font-medium text-ink shadow-pop sm:right-6 md:bottom-6">
          {toast}
        </div>
      ) : null}
    </div>
  );
}

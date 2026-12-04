"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Search, Loader2 } from "lucide-react";
import clsx from "clsx";
import { Card, EmptyState, fmtDate } from "@/components/ui";
import ConfirmDialog from "@/components/ConfirmDialog";
import DeviceDossierPanel from "@/components/DeviceDossierPanel";
import {
  searchDevicesAction,
  getDeviceDossierAction,
  purgeDeviceLocationsAction,
  emergencyLocateAction,
} from "./actions";
import type { LookupResultItem, DeviceDossier } from "@/lib/lookup";

export default function LookupClient({
  dashboardOwner,
  canEditEntitlement,
  initialQuery = "",
  initialDeviceId = null,
}: {
  dashboardOwner: boolean;
  canEditEntitlement?: boolean;
  initialQuery?: string;
  initialDeviceId?: string | null;
}) {
  const allowEntitlement = canEditEntitlement ?? dashboardOwner;
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<LookupResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(initialDeviceId);
  const [dossier, setDossier] = useState<DeviceDossier | null>(null);
  const [loadingDossier, setLoadingDossier] = useState(Boolean(initialDeviceId));
  const [purgeTarget, setPurgeTarget] = useState<DeviceDossier | null>(null);
  const [purgePending, startPurge] = useTransition();
  const [emergencyBusy, setEmergencyBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchSeqRef = useRef(0);

  const runSearch = useCallback((q: string) => {
    const trimmed = q.trim();
    const seq = ++searchSeqRef.current;
    if (trimmed.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    searchDevicesAction(trimmed)
      .then((rows) => {
        if (seq === searchSeqRef.current) setResults(rows);
      })
      .finally(() => {
        if (seq === searchSeqRef.current) setSearching(false);
      });
  }, []);

  const selectDevice = useCallback((deviceId: string) => {
    setSelectedId(deviceId);
    setDossier(null);
    setLoadingDossier(true);
    getDeviceDossierAction(deviceId)
      .then(setDossier)
      .finally(() => setLoadingDossier(false));
  }, []);

  // Sync URL navigation from Topbar quick-lookup (?id=... or ?q=...)
  useEffect(() => {
    if (initialQuery !== undefined) setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    if (initialDeviceId) selectDevice(initialDeviceId);
  }, [initialDeviceId, selectDevice]);

  // Debounced live search — 350ms after the last keystroke.
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => runSearch(query), 350);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, runSearch]);

  const showToast = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 6000);
  };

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
      {/* Search box */}
      <Card>
        <div className="relative">
          <Search
            size={16}
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Pairing code, device id, child nickname, or full name…"
            className="glass-input w-full pl-10 pr-10"
            autoFocus={!initialDeviceId}
          />
          {searching ? (
            <Loader2
              size={16}
              className="absolute right-3.5 top-1/2 -translate-y-1/2 animate-spin text-primary"
            />
          ) : null}
        </div>
        {query.trim().length > 0 && query.trim().length < 2 ? (
          <p className="mt-2 text-xs text-ink-3">Type at least 2 characters.</p>
        ) : null}
      </Card>

      {/* Result cards */}
      {results.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {results.map((r) => (
            <button
              key={r.deviceId}
              type="button"
              onClick={() => selectDevice(r.deviceId)}
              className={clsx(
                "glass-card p-4 text-left transition hover:border-primary-line hover:bg-[var(--hover-soft)]",
                selectedId === r.deviceId && "border-primary bg-primary-soft/55",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold text-ink">
                  {r.role === "Parent"
                    ? (r.contact?.name ?? "Parent device")
                    : (r.nickname ?? r.fullName ?? "Unnamed child")}
                </p>
                <span className="rounded-full border border-[var(--line-on-cream)] bg-surface-2 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-ink-2">
                  {r.role}
                </span>
              </div>
              <p className="mt-1 font-mono text-[11px] text-ink-3">
                {r.pairingCode ?? r.deviceId.slice(0, 8)}
              </p>
              <p className="mt-2 truncate text-xs text-ink-2">
                {r.lastAddress ?? "No location recorded"}
              </p>
              <p className="mt-1 text-[11px] text-ink-3">
                last seen {fmtDate(r.lastSeen)} · matched on {r.matchOn.replaceAll("_", " ")}
              </p>
            </button>
          ))}
        </div>
      ) : null}

      {/* Dossier — THE shared panel (identical to the Devices row-click view). */}
      {selectedId && loadingDossier && !dossier ? (
        <Card>
          <div className="flex items-center gap-3 py-8 text-ink-2">
            <Loader2 size={18} className="animate-spin text-primary" />
            Loading device story…
          </div>
        </Card>
      ) : null}

      {selectedId && dossier ? (
        <DeviceDossierPanel
          key={dossier.device.id}
          dossier={dossier}
          dashboardOwner={dashboardOwner}
          canEditEntitlement={allowEntitlement}
          onPurge={(d) => setPurgeTarget(d)}
          onEmergencyLocate={handleEmergencyLocate}
          emergencyBusy={emergencyBusy}
          onRefreshDossier={() => selectDevice(dossier.device.id)}
        />
      ) : null}

      {/* Purge confirmation */}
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
              if (res.ok) selectDevice(target.device.id);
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

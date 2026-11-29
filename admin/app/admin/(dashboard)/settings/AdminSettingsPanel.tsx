"use client";

import { useState, useTransition } from "react";
import { ShieldAlert, Megaphone, Wrench, Hourglass } from "lucide-react";
import clsx from "clsx";
import type { AppSettingsRow } from "@/lib/types";
import { Card } from "@/components/ui";
import { updateSettingsAction, type SettingsPatch } from "./actions";

function Toggle({
  on,
  onChange,
  disabled,
}: {
  on: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={clsx(
        "relative h-6 w-11 shrink-0 rounded-full transition",
        on ? "bg-primary" : "bg-[var(--track)]",
        disabled && "opacity-50",
      )}
    >
      <span
        className={clsx(
          "absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-all",
          on ? "left-[22px]" : "left-0.5",
        )}
      />
    </button>
  );
}

export default function AdminSettingsPanel({
  settings,
  isOwner = true,
}: {
  settings: AppSettingsRow;
  isOwner?: boolean;
}) {
  const [announcement, setAnnouncement] = useState(
    settings.announcement_text ?? "",
  );
  const [trialDays, setTrialDays] = useState(String(settings.trial_duration_days));
  const [graceDays, setGraceDays] = useState(String(settings.child_grace_period_days));
  const [toast, setToast] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const push = (patch: SettingsPatch) => {
    if (!isOwner) return;
    startTransition(async () => {
      const res = await updateSettingsAction(patch);
      setToast(res.message);
      setTimeout(() => setToast(null), 4000);
    });
  };

  const saveNumbers = () => {
    push({
      trial_duration_days: Number(trialDays),
      child_grace_period_days: Number(graceDays),
    });
  };

  return (
    <div className="space-y-6">
      {/* ── Stealth kill-switch ─────────────────────────────────────────── */}
      <Card title="Stealth mode — App Review kill-switch">
        <div className="flex items-start justify-between gap-6">
          <div className="max-w-3xl">
            <p className="flex items-center gap-2 text-sm font-semibold text-ink">
              <ShieldAlert
                size={15}
                className={
                  settings.web_payment_active
                    ? "text-[var(--green-strong)]"
                    : "text-[var(--amber-strong)]"
                }
              />
              web_payment_active = {String(settings.web_payment_active)}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-ink-2">
              OFF: paywall hidden and upgrade banners suppressed on every live
              app — the App Review posture. ON: QRIS paywall and upgrade
              banners go live. Locked parents always keep their hard lock;
              only the payment view is switched.
            </p>
          </div>
          <Toggle
            on={settings.web_payment_active}
            disabled={pending || !isOwner}
            onChange={(next) => push({ web_payment_active: next })}
          />
        </div>
      </Card>

      {/* ── Maintenance mode ────────────────────────────────────────────── */}
      <Card title="Maintenance mode">
        <div className="flex items-start justify-between gap-6">
          <div className="max-w-3xl">
            <p className="flex items-center gap-2 text-sm font-semibold text-ink">
              <Wrench
                size={15}
                className={
                  settings.maintenance_mode ? "text-[var(--red-strong)]" : "text-ink-3"
                }
              />
              maintenance_mode = {String(settings.maintenance_mode)}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-ink-2">
              Global flag for the mobile clients and landing page. Currently
              advisory — screens that read app_settings may show a maintenance
              notice; enforcement grows as clients adopt it.
            </p>
          </div>
          <Toggle
            on={settings.maintenance_mode}
            disabled={pending || !isOwner}
            onChange={(next) => push({ maintenance_mode: next })}
          />
        </div>
      </Card>

      {/* ── Announcement banner ─────────────────────────────────────────── */}
      <Card title="System announcement">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <p className="flex items-center gap-2 text-sm font-semibold text-ink">
              <Megaphone
                size={15}
                className={settings.announcement_active ? "text-primary" : "text-ink-3"}
              />
              broadcast to all apps
            </p>
            <Toggle
              on={settings.announcement_active}
              disabled={pending || !isOwner}
              onChange={(next) => push({ announcement_active: next })}
            />
          </div>
          <textarea
            rows={3}
            value={announcement}
            disabled={pending || !isOwner}
            onChange={(e) => setAnnouncement(e.target.value)}
            placeholder="e.g. Server maintenance Sun 02:00–03:00 WIB. Terima kasih atas pengertiannya!"
            className="glass-input resize-none"
          />
          {isOwner ? (
            <button
              type="button"
              disabled={pending}
              onClick={() => push({ announcement_text: announcement })}
              className="btn-primary"
            >
              Save announcement text
            </button>
          ) : null}
          <p className="text-xs text-ink-3">
            Saving text does not activate the banner — use the toggle to
            broadcast (id-ID copy recommended; users are Indonesian parents).
          </p>
        </div>
      </Card>

      {/* ── Trial & grace ───────────────────────────────────────────────── */}
      <Card title="Trial & grace windows">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-ink-2">
              <Hourglass size={13} className="text-primary" /> Free trial duration (days)
            </label>
            <input
              inputMode="numeric"
              value={trialDays}
              disabled={pending || !isOwner}
              onChange={(e) => setTrialDays(e.target.value)}
              className="glass-input"
            />
            <p className="mt-1 text-xs text-ink-3">
              Applied to NEW trial injections at child setup.
            </p>
          </div>
          <div>
            <label className="mb-1.5 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-ink-2">
              <Hourglass size={13} className="text-primary" /> Child grace period (days)
            </label>
            <input
              inputMode="numeric"
              value={graceDays}
              disabled={pending || !isOwner}
              onChange={(e) => setGraceDays(e.target.value)}
              className="glass-input"
            />
            <p className="mt-1 text-xs text-ink-3">
              Compassionate window after expiry. Parents always get zero.
            </p>
          </div>
        </div>
        {isOwner ? (
          <button
            type="button"
            onClick={saveNumbers}
            disabled={pending}
            className="btn-primary mt-4"
          >
            Save windows
          </button>
        ) : (
          <p className="mt-4 text-xs font-medium text-ink-3">
            Role akun Anda hanya memiliki akses baca pada pengaturan ini.
          </p>
        )}
      </Card>

      {toast ? (
        <div className="fixed bottom-24 right-4 z-50 rounded-2xl border border-primary-line bg-surface px-4 py-3 text-sm font-medium text-ink shadow-pop sm:right-6 md:bottom-6">
          {toast}
        </div>
      ) : null}
    </div>
  );
}

"use client";

import type { ReactNode } from "react";
import { TriangleAlert, Loader2 } from "lucide-react";
import clsx from "clsx";

export default function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel = "Ya, lanjutkan",
  tone = "danger",
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  tone?: "danger" | "default";
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1E2230]/40 p-4 backdrop-blur-[2px]"
      onClick={busy ? undefined : onCancel}
      role="presentation"
    >
      <div
        className="w-full max-w-md rounded-[24px] border border-[var(--card-border)] bg-surface p-6 shadow-pop"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="flex items-start gap-3.5">
          <div
            className={clsx(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-[14px]",
              tone === "danger"
                ? "bg-[var(--red-tint)] text-[var(--red-strong)]"
                : "bg-[var(--primary-050)] text-[var(--primary-strong)]",
            )}
          >
            <TriangleAlert size={18} />
          </div>
          <div className="min-w-0">
            <h3 className="font-display text-lg font-bold text-ink">{title}</h3>
            <div className="mt-1.5 text-sm leading-relaxed text-ink-2">{body}</div>
          </div>
        </div>

        <div className="mt-6 flex justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="btn-ghost"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={clsx(tone === "danger" ? "btn-danger" : "btn-primary")}
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : null}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

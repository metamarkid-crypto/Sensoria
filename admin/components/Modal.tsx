"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { Loader2, X } from "lucide-react";
import clsx from "clsx";

/**
 * Responsive Admin Template modal dialog:
 *  • Mobile (<640px): docks cleanly from bottom like a tall sheet so fields are effortless to fill.
 *  • Tablet/Desktop (>=640px): centered elevated card with soft backdrop blur.
 */
export default function Modal({
  open,
  onClose,
  title,
  subtitle,
  size = "lg",
  busy = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: string;
  size?: "md" | "lg" | "xl";
  busy?: boolean;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const widthClass =
    size === "xl"
      ? "sm:max-w-2xl"
      : size === "md"
        ? "sm:max-w-md"
        : "sm:max-w-xl";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#1E2230]/40 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={() => (busy ? undefined : onClose())}
      role="presentation"
    >
      <div
        className={clsx(
          "max-h-[92vh] w-full overflow-y-auto rounded-t-[24px] border border-[var(--card-border)] bg-surface p-5 shadow-pop sm:rounded-[24px] sm:p-6",
          widthClass,
        )}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="mb-4 flex items-start justify-between gap-4 border-b border-[var(--line-on-white)] pb-3.5">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-bold text-ink">{title}</h2>
            {subtitle ? <p className="mt-0.5 text-xs text-ink-2">{subtitle}</p> : null}
          </div>
          <button
            type="button"
            onClick={() => (busy ? undefined : onClose())}
            disabled={busy}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-ink-line bg-surface-2 text-ink-2 transition hover:bg-[var(--hover-soft)] hover:text-ink disabled:opacity-45"
            aria-label="Tutup modal"
          >
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/**
 * Watches a parent <form action={serverAction}> transition inside a Modal
 * and automatically triggers `onComplete()` as soon as submission finishes.
 */
export function FormSubmitWatcher({ onComplete }: { onComplete: () => void }) {
  const { pending } = useFormStatus();
  const prevPending = useRef(false);

  useEffect(() => {
    if (prevPending.current && !pending) {
      onComplete();
    }
    prevPending.current = pending;
  }, [pending, onComplete]);

  return null;
}

export function ModalSubmitButton({
  idleLabel,
  pendingLabel = "Menyimpan…",
  icon,
}: {
  idleLabel: string;
  pendingLabel?: string;
  icon?: ReactNode;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className="btn-primary">
      {pending ? <Loader2 size={15} className="animate-spin" /> : icon}
      {pending ? pendingLabel : idleLabel}
    </button>
  );
}

"use client";

import { useState, useTransition } from "react";
import { Loader2, X, Undo2 } from "lucide-react";
import type { TxListRow } from "@/lib/transactions";
import { fmtIDR } from "@/components/ui";
import { refundTransactionAction } from "./actions";

export default function RefundDialog({
  tx,
  onClose,
  onCompleted,
}: {
  tx: TxListRow;
  onClose: () => void;
  onCompleted: (message: string) => void;
}) {
  const remaining = Math.max(0, tx.amount - tx.refundedTotal);
  const [amount, setAmount] = useState(String(remaining));
  const [reason, setReason] = useState("");
  const [gwRef, setGwRef] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit() {
    setError(null);
    const parsed = Number(amount);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setError("Amount must be a positive number.");
      return;
    }
    if (parsed > remaining + 0.001) {
      setError(`Amount exceeds the remaining balance (${fmtIDR(remaining)}).`);
      return;
    }
    if (!reason.trim()) {
      setError("Reason is required — it goes into the audit trail.");
      return;
    }

    startTransition(async () => {
      const res = await refundTransactionAction(
        tx.transaction_ref,
        parsed,
        reason,
        gwRef || undefined,
      );
      if (res.ok) {
        onCompleted(res.message);
      } else {
        setError(res.message);
      }
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1E2230]/40 p-4 backdrop-blur-[2px]"
      onClick={pending ? undefined : onClose}
      role="presentation"
    >
      <div
        className="w-full max-w-md rounded-[24px] border border-[var(--card-border)] bg-surface p-6 shadow-pop"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-[14px] bg-[var(--primary-050)] text-[var(--primary-strong)]">
              <Undo2 size={18} />
            </div>
            <div>
              <h3 className="font-display text-base font-bold text-ink">Record refund</h3>
              <p className="font-mono text-[11px] text-ink-3">{tx.transaction_ref}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            className="rounded-full p-1.5 text-ink-3 hover:bg-[var(--chip)] hover:text-ink"
          >
            <X size={16} />
          </button>
        </div>

        <dl className="mt-4 space-y-1.5 rounded-[16px] border border-[var(--line-on-white)] bg-surface-2 p-3.5 text-xs">
          <div className="flex justify-between">
            <dt className="text-ink-2">Paid</dt>
            <dd className="font-bold text-ink">{fmtIDR(tx.amount)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-ink-2">Already refunded</dt>
            <dd className="font-semibold text-ink-soft">{fmtIDR(tx.refundedTotal)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-ink-2">Remaining</dt>
            <dd className="font-bold text-[var(--primary-strong)]">{fmtIDR(remaining)}</dd>
          </div>
        </dl>

        <div className="mt-4 space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-soft">
              Refund amount (IDR)
            </span>
            <input
              type="number"
              min={1}
              max={remaining}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              disabled={pending}
              className="glass-input"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-soft">
              Reason (required)
            </span>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. duplicate payment, requested cancellation"
              disabled={pending}
              className="glass-input"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-soft">
              Gateway refund reference (optional)
            </span>
            <input
              value={gwRef}
              onChange={(e) => setGwRef(e.target.value)}
              placeholder="refund leg id from the gateway dashboard"
              disabled={pending}
              className="glass-input"
            />
          </label>
        </div>

        {error ? (
          <p className="mt-3 rounded-[12px] border border-[var(--red-line)] bg-[var(--red-tint)] px-3 py-2 text-xs font-semibold text-[var(--red-strong)]">
            {error}
          </p>
        ) : null}

        <p className="mt-3 text-[11px] leading-relaxed text-ink-3">
          Kembalikan dana lewat dashboard gateway terlebih dahulu, lalu catat di sini. Sistem
          otomatis mencabut/mengurangi masa langganan anak terkait.
        </p>

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={pending} className="btn-ghost">
            Batal
          </button>
          <button type="button" onClick={submit} disabled={pending} className="btn-primary">
            {pending ? <Loader2 size={14} className="animate-spin" /> : <Undo2 size={14} />}
            Record refund
          </button>
        </div>
      </div>
    </div>
  );
}

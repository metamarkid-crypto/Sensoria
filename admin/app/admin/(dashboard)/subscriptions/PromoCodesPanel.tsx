"use client";

import { useState, useTransition } from "react";
import { Tag, Power, Plus, Loader2 } from "lucide-react";
import clsx from "clsx";
import { Card, EmptyState, fmtDate, fmtIDR } from "@/components/ui";
import Modal from "@/components/Modal";
import {
  upsertPromoCodeAction,
  togglePromoCodeAction,
  type PromoCodeRow,
} from "./actions";

export default function PromoCodesPanel({
  codes,
  dashboardOwner,
}: {
  codes: PromoCodeRow[];
  dashboardOwner: boolean;
}) {
  const [modalOpen, setModalOpen] = useState(false);
  const [code, setCode] = useState("");
  const [kind, setKind] = useState<"percent" | "amount">("percent");
  const [value, setValue] = useState("");
  const [maxDiscount, setMaxDiscount] = useState("");
  const [maxRedemptions, setMaxRedemptions] = useState("");
  const [perDeviceLimit, setPerDeviceLimit] = useState("1");
  const [endsAt, setEndsAt] = useState("");
  const [note, setNote] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    startTransition(async () => {
      const res = await upsertPromoCodeAction({
        code,
        kind,
        value: Number(value),
        max_discount: maxDiscount ? Number(maxDiscount) : null,
        max_redemptions: maxRedemptions ? Number(maxRedemptions) : null,
        per_device_limit: perDeviceLimit ? Number(perDeviceLimit) : 1,
        ends_at: endsAt || null,
        note: note || null,
      });
      if (res.ok) {
        setCode("");
        setValue("");
        setMaxDiscount("");
        setMaxRedemptions("");
        setEndsAt("");
        setNote("");
        setModalOpen(false);
        setToast(res.message);
        setTimeout(() => setToast(null), 4000);
      } else {
        setModalError(res.message);
      }
    });
  };

  return (
    <Card
      title={
        <span className="flex items-center gap-2 font-display text-[17px] font-bold text-ink">
          <Tag size={17} className="text-primary" /> Promo codes (non-agency)
        </span>
      }
      action={
        dashboardOwner ? (
          <button
            type="button"
            onClick={() => {
              setModalError(null);
              setModalOpen(true);
            }}
            className="btn-primary text-xs"
          >
            <Plus size={14} /> Tambah Kode Promo
          </button>
        ) : null
      }
    >
      {toast ? (
        <p className="mb-4 rounded-2xl border border-primary-line bg-primary-soft/65 px-3.5 py-2.5 text-xs font-medium text-primary-deep">
          {toast}
        </p>
      ) : null}

      {codes.length === 0 ? (
        <EmptyState>No general promo codes yet.</EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-[var(--line-on-white)]">
            <thead>
              <tr>
                <th className="table-head">Code</th>
                <th className="table-head">Discount</th>
                <th className="table-head">Used</th>
                <th className="table-head">Ends</th>
                <th className="table-head">Status</th>
                {dashboardOwner ? <th className="table-head" /> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line-on-white)]">
              {codes.map((c) => (
                <tr key={c.id} className="transition hover:bg-[var(--row-hover)]">
                  <td className="table-cell font-mono font-bold text-primary-deep">
                    {c.code}
                  </td>
                  <td className="table-cell font-medium text-ink">
                    {c.kind === "percent" ? `${c.value}%` : fmtIDR(c.value)}
                    {c.max_discount ? ` (max ${fmtIDR(c.max_discount)})` : ""}
                  </td>
                  <td className="table-cell text-ink-soft">
                    {c.redemption_count}
                    {c.max_redemptions ? ` / ${c.max_redemptions}` : ""}
                  </td>
                  <td className="table-cell text-xs text-ink-2">
                    {c.ends_at ? fmtDate(c.ends_at) : "No expiry"}
                  </td>
                  <td className="table-cell">
                    <span
                      className={clsx(
                        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold",
                        c.is_active
                          ? "border-[var(--green-line)] bg-[var(--green-050)] text-[var(--green-strong)]"
                          : "border-ink-line bg-surface-2 text-ink-3",
                      )}
                    >
                      {c.is_active ? "Active" : "Disabled"}
                    </span>
                  </td>
                  {dashboardOwner ? (
                    <td className="table-cell text-right">
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() =>
                          startTransition(async () => {
                            const res = await togglePromoCodeAction(c.id, !c.is_active);
                            setToast(res.message);
                            setTimeout(() => setToast(null), 4000);
                          })
                        }
                        className="btn-ghost text-xs"
                      >
                        <Power size={12} /> {c.is_active ? "Disable" : "Enable"}
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        busy={pending}
        size="lg"
        title="Tambah Kode Promo Umum"
        subtitle="Kode promo berlaku pada checkout web QRIS (di luar kode referal agency)."
      >
        <form onSubmit={submit} className="space-y-4">
          {modalError ? (
            <p className="rounded-[14px] border border-[var(--red-line)] bg-[var(--red-tint)] px-3.5 py-2.5 text-xs font-semibold text-[var(--red-strong)]">
              {modalError}
            </p>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">Code *</span>
              <input
                required
                placeholder="HEMAT20"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                className="glass-input font-mono uppercase"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">Type</span>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value === "amount" ? "amount" : "percent")}
                className="glass-input"
              >
                <option value="percent">Percent (%)</option>
                <option value="amount">Fixed (IDR)</option>
              </select>
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                {kind === "percent" ? "Value (%) *" : "Value (IDR) *"}
              </span>
              <input
                type="number"
                required
                min="1"
                placeholder={kind === "percent" ? "20" : "10000"}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                className="glass-input"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Max discount (IDR, optional)
              </span>
              <input
                type="number"
                min="1"
                placeholder="no cap"
                value={maxDiscount}
                onChange={(e) => setMaxDiscount(e.target.value)}
                className="glass-input"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Max redemptions (optional)
              </span>
              <input
                type="number"
                min="1"
                placeholder="unlimited"
                value={maxRedemptions}
                onChange={(e) => setMaxRedemptions(e.target.value)}
                className="glass-input"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Per-device limit
              </span>
              <input
                type="number"
                min="1"
                value={perDeviceLimit}
                onChange={(e) => setPerDeviceLimit(e.target.value)}
                className="glass-input"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">Ends at</span>
              <input
                type="date"
                value={endsAt}
                onChange={(e) => setEndsAt(e.target.value)}
                className="glass-input"
                aria-label="Ends at"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Note (optional)
              </span>
              <input
                placeholder="Promo khusus..."
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="glass-input"
              />
            </label>
          </div>

          <div className="flex justify-end gap-2 border-t border-[var(--line-on-white)] pt-4">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              disabled={pending}
              className="btn-ghost"
            >
              Batal
            </button>
            <button type="submit" disabled={pending} className="btn-primary">
              {pending ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
              Simpan Kode Promo
            </button>
          </div>
        </form>
      </Modal>
    </Card>
  );
}

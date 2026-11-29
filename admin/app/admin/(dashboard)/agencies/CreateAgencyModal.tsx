"use client";

import { useState } from "react";
import { Building2, Info, Plus } from "lucide-react";
import Modal, { FormSubmitWatcher, ModalSubmitButton } from "@/components/Modal";
import { createAgencyAction } from "./actions";

export default function CreateAgencyModal() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn-primary">
        <Plus size={16} /> Tambah Agency
      </button>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        size="xl"
        title={
          <span className="flex items-center gap-2">
            <Building2 size={18} className="text-primary" /> Appoint Agency Baru
          </span>
        }
        subtitle="Kode referal (AGT-XXXXXX) diterbitkan otomatis dan email kontak langsung menjadi akun login Partner."
      >
        <form action={createAgencyAction} className="space-y-4">
          <FormSubmitWatcher onComplete={() => setOpen(false)} />

          <div className="grid gap-3 sm:grid-cols-2">
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Agency name *
              </span>
              <input
                name="name"
                required
                className="glass-input"
                placeholder="SLB Negeri 1 Jakarta"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">Type</span>
              <select name="kind" className="glass-input" defaultValue="school">
                <option value="school">School (SLB / inklusi)</option>
                <option value="therapist">Therapist (terapis anak)</option>
                <option value="clinic">Clinic / center</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Contact email (partner login) *
              </span>
              <input
                name="contact_email"
                type="email"
                required
                className="glass-input"
                placeholder="admin@slb1.sch.id"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Temporary password *
              </span>
              <input
                name="password"
                type="password"
                required
                minLength={12}
                autoComplete="new-password"
                className="glass-input"
                placeholder="min. 12 karakter, Aa1 simbol"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Contact phone
              </span>
              <input name="contact_phone" className="glass-input" placeholder="0812…" />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">PIC name</span>
              <input name="contact_name" className="glass-input" placeholder="Ibu Sari" />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">City</span>
              <input name="city" className="glass-input" placeholder="Jakarta / Kuala Lumpur" />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Mata Uang Default Mitra
              </span>
              <select name="currency" className="glass-input" defaultValue="IDR">
                <option value="IDR">IDR — Indonesia (Rupiah)</option>
                <option value="MYR">MYR — Malaysia (Ringgit)</option>
                <option value="SGD">SGD — Singapura (Singapore Dollar)</option>
                <option value="BND">BND — Brunei (Brunei Dollar)</option>
                <option value="USD">USD — Internasional (US Dollar)</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Fee Pembelian Pertama
              </span>
              <select name="commission_kind" className="glass-input" defaultValue="percent">
                <option value="percent">Percent (%)</option>
                <option value="amount">Fixed (Nominal)</option>
              </select>
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Nilai Fee Pertama
              </span>
              <input
                name="commission_value"
                type="number"
                step="0.01"
                min="0.01"
                defaultValue="10"
                className="glass-input"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">Hold (days)</span>
              <input
                name="commission_hold_days"
                type="number"
                min="0"
                max="90"
                defaultValue="7"
                className="glass-input"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">Max referrals</span>
              <input
                name="max_referrals"
                type="number"
                min="1"
                placeholder="unlimited"
                className="glass-input"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3 rounded-[14px] border border-[var(--line-on-white)] bg-surface-2 p-3 sm:grid-cols-4">
            <label className="flex items-center gap-2 pt-3 text-xs font-semibold text-ink sm:col-span-2">
              <input
                type="checkbox"
                name="renewal_commission_enabled"
                defaultChecked
                className="h-4 w-4 accent-[#7C5AE8]"
              />
              Aktifkan Fee Perpanjangan Berikutnya (1, 6, &amp; 12 Bulan)
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Tipe Fee Perpanjangan
              </span>
              <select name="renewal_commission_kind" className="glass-input" defaultValue="percent">
                <option value="percent">Percent (%)</option>
                <option value="amount">Fixed (Nominal)</option>
              </select>
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Nilai Fee Perpanjangan
              </span>
              <input
                name="renewal_commission_value"
                type="number"
                step="0.01"
                min="0"
                defaultValue="5"
                className="glass-input"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="flex items-center gap-2 pt-4 text-sm font-medium text-ink">
              <input
                type="checkbox"
                name="discount_enabled"
                defaultChecked
                className="h-4 w-4 accent-[#7C5AE8]"
              />
              Discount on
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">Discount</span>
              <select name="discount_kind" className="glass-input" defaultValue="percent">
                <option value="percent">Percent (%)</option>
                <option value="amount">Fixed (IDR)</option>
              </select>
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Discount value
              </span>
              <input
                name="discount_value"
                type="number"
                step="0.01"
                min="0.01"
                defaultValue="10"
                className="glass-input"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Max discount (IDR)
              </span>
              <input
                name="discount_max"
                type="number"
                min="1"
                placeholder="no cap"
                className="glass-input"
              />
            </label>
          </div>

          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-soft">Internal note</span>
            <input
              name="note"
              className="glass-input"
              placeholder="MoU signed 2026-10, PIC Ibu Sari"
            />
          </label>

          <p className="flex items-start gap-2 rounded-[14px] bg-surface-2 px-3 py-2.5 text-xs text-ink-2">
            <Info size={14} className="mt-0.5 shrink-0 text-primary" />
            Akun Partner wajib mengganti sandi sementara saat login pertama.
          </p>

          <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--line-on-white)] pt-4">
            <button type="button" onClick={() => setOpen(false)} className="btn-ghost">
              Batal
            </button>
            <ModalSubmitButton
              idleLabel="Simpan Agency & Login"
              pendingLabel="Menyimpan…"
              icon={<Building2 size={15} />}
            />
          </div>
        </form>
      </Modal>
    </>
  );
}

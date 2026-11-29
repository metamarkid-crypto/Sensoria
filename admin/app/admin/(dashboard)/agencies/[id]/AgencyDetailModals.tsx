"use client";

import { useState } from "react";
import { Ban, Globe, KeyRound, Plus, Save, Users } from "lucide-react";
import Modal, { FormSubmitWatcher, ModalSubmitButton } from "@/components/Modal";
import {
  addMemberAction,
  blockDeviceAction,
  upsertAgencyRateOverrideAction,
} from "../actions";

export function AddMemberModalButton({ agencyId }: { agencyId: string }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn-ghost">
        <Plus size={14} /> Tambah Login
      </button>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        size="md"
        title={
          <span className="flex items-center gap-2">
            <Users size={17} className="text-primary" /> Tambah / Reset Login Mitra
          </span>
        }
        subtitle="Password di-hash scrypt. Memasukkan email yang sudah ada akan mereset sandinya dan mencabut sesi lama."
      >
        <form action={addMemberAction} className="space-y-4">
          <FormSubmitWatcher onComplete={() => setOpen(false)} />
          <input type="hidden" name="agency_id" value={agencyId} />

          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-soft">Email *</span>
            <input
              name="email"
              type="email"
              required
              className="glass-input"
              placeholder="guru@slb1.sch.id"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-soft">Role</span>
            <select name="role" className="glass-input" defaultValue="staff">
              <option value="staff">Staff</option>
              <option value="owner">Owner</option>
            </select>
          </label>

          <label className="block">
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
              placeholder="min. 12 chars, Aa1 symbol"
            />
          </label>

          <div className="flex justify-end gap-2 border-t border-[var(--line-on-white)] pt-4">
            <button type="button" onClick={() => setOpen(false)} className="btn-ghost">
              Batal
            </button>
            <ModalSubmitButton
              idleLabel="Simpan Login"
              pendingLabel="Menyimpan…"
              icon={<KeyRound size={14} />}
            />
          </div>
        </form>
      </Modal>
    </>
  );
}

export function BlockDeviceModalButton({ agencyId }: { agencyId: string }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn-ghost">
        <Plus size={14} /> Blokir Device
      </button>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        size="md"
        title={
          <span className="flex items-center gap-2">
            <Ban size={17} className="text-[var(--red-strong)]" /> Tambah Device ke Blocklist
          </span>
        }
        subtitle="Perangkat anak di blocklist tidak pernah bisa mengklaim kode referal agency ini."
      >
        <form action={blockDeviceAction} className="space-y-4">
          <FormSubmitWatcher onComplete={() => setOpen(false)} />
          <input type="hidden" name="agency_id" value={agencyId} />

          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-soft">
              Child device id (UUID) *
            </span>
            <input name="child_device_id" required className="glass-input font-mono" placeholder="uuid" />
          </label>

          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-soft">Reason</span>
            <input name="reason" className="glass-input" placeholder="self_referral" />
          </label>

          <div className="flex justify-end gap-2 border-t border-[var(--line-on-white)] pt-4">
            <button type="button" onClick={() => setOpen(false)} className="btn-ghost">
              Batal
            </button>
            <ModalSubmitButton
              idleLabel="Blokir Device"
              pendingLabel="Memblokir…"
              icon={<Ban size={14} />}
            />
          </div>
        </form>
      </Modal>
    </>
  );
}

export function AddRateOverrideModalButton({ agencyId }: { agencyId: string }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn-ghost">
        <Plus size={14} /> Tarif Negara / Durasi
      </button>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        size="lg"
        title={
          <span className="flex items-center gap-2">
            <Globe size={17} className="text-primary" /> Atur Fee Khusus per Negara &amp; Durasi
          </span>
        }
        subtitle="Aturan khusus ini meng-override fee default mitra ketika transaksi terjadi pada mata uang negara atau durasi paket (1, 6, atau 12 bulan) yang cocok."
      >
        <form action={upsertAgencyRateOverrideAction} className="space-y-4">
          <FormSubmitWatcher onComplete={() => setOpen(false)} />
          <input type="hidden" name="agency_id" value={agencyId} />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Mata Uang Negara *
              </span>
              <select name="currency" className="glass-input" defaultValue="MYR">
                <option value="IDR">IDR — Indonesia (Rupiah)</option>
                <option value="MYR">MYR — Malaysia (Ringgit)</option>
                <option value="SGD">SGD — Singapura (Singapore Dollar)</option>
                <option value="BND">BND — Brunei (Brunei Dollar)</option>
                <option value="USD">USD — Internasional (US Dollar)</option>
              </select>
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Durasi Paket
              </span>
              <select name="duration_months" className="glass-input" defaultValue="">
                <option value="">Semua Durasi (1, 6, &amp; 12 Bulan)</option>
                <option value="1">Khusus Paket 1 Bulan</option>
                <option value="6">Khusus Paket 6 Bulan</option>
                <option value="12">Khusus Paket 12 Bulan</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Fee Pertama
              </span>
              <select name="first_kind" className="glass-input" defaultValue="percent">
                <option value="percent">Percent (%)</option>
                <option value="amount">Fixed (Mata Uang)</option>
              </select>
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Nilai Fee Pertama *
              </span>
              <input
                name="first_value"
                type="number"
                step="0.01"
                min="0"
                defaultValue="10"
                required
                className="glass-input"
              />
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Fee Perpanjangan
              </span>
              <select name="renewal_kind" className="glass-input" defaultValue="percent">
                <option value="percent">Percent (%)</option>
                <option value="amount">Fixed (Mata Uang)</option>
              </select>
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold text-ink-soft">
                Nilai Perpanjangan *
              </span>
              <input
                name="renewal_value"
                type="number"
                step="0.01"
                min="0"
                defaultValue="5"
                required
                className="glass-input"
              />
            </label>
          </div>

          <div className="flex justify-end gap-2 border-t border-[var(--line-on-white)] pt-4">
            <button type="button" onClick={() => setOpen(false)} className="btn-ghost">
              Batal
            </button>
            <ModalSubmitButton
              idleLabel="Simpan Tarif Khusus"
              pendingLabel="Menyimpan…"
              icon={<Save size={14} />}
            />
          </div>
        </form>
      </Modal>
    </>
  );
}


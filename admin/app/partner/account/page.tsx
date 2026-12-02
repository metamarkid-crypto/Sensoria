import { redirect } from "next/navigation";
import Link from "next/link";
import { Building2, CheckCircle2, KeyRound, Landmark, ShieldAlert } from "lucide-react";
import { getPartnerOrNull } from "@/lib/agencyAuth";
import { createServiceClient } from "@/lib/supabase/server";
import type { AgencyRow } from "@/lib/agencies";
import { fmtIDR } from "@/components/ui";
import { partnerSignOutAction } from "@/app/partner/login/actions";
import { changePartnerPasswordAction, updatePartnerPayoutAccountAction } from "./actions";

export const metadata = { title: "Akun & Rekening Mitra — Sensoria Partner" };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  missing: "Isi password lama dan password baru.",
  wrong: "Password lama salah.",
  policy:
    "Password baru terlalu lemah — minimal 12 karakter dengan huruf besar, huruf kecil, angka, dan simbol.",
  mismatch: "Konfirmasi password tidak sama.",
  unchanged: "Password baru harus berbeda dari password lama.",
  rate_limited: "Terlalu banyak percobaan salah — tunggu 15 menit lalu coba lagi.",
  payout_invalid: "Lengkapi nama bank/e-wallet, nomor rekening, dan nama pemilik rekening.",
  payout_migration: "Kolom rekening belum aktif di database — hubungi Admin Sensoria.",
  server: "Perubahan gagal — hubungi tim Sensoria.",
};

export default async function PartnerAccountPage({
  searchParams,
}: {
  searchParams: Promise<{ err?: string; ok?: string; force?: string }>;
}) {
  const params = await searchParams;
  const partner = await getPartnerOrNull({ allowMustChangePassword: true });
  if (!partner) redirect("/partner/login?expired=1");

  const forced = partner.mustChangePassword || params.force === "1";
  const error = params.err ? ERRORS[params.err] ?? "Terjadi kesalahan." : null;
  const savedPayout = params.ok === "payout_saved";

  const db = createServiceClient();
  const { data: agencyRow } = await db
    .from("agencies")
    .select("*")
    .eq("id", partner.agencyId)
    .maybeSingle();
  const agency = agencyRow as AgencyRow | null;

  const commissionLabel = agency
    ? agency.commission_kind === "percent"
      ? `${Number(agency.commission_value)}%`
      : fmtIDR(Number(agency.commission_value))
    : "—";

  const discountLabel = agency
    ? agency.discount_enabled
      ? agency.discount_kind === "percent"
        ? `${Number(agency.discount_value)}%`
        : fmtIDR(Number(agency.discount_value))
      : "Nonaktif"
    : "—";

  return (
    <main className="min-h-screen bg-cream px-4 py-6 sm:px-6 sm:py-10">
      <div className={forced ? "mx-auto w-full max-w-md" : "mx-auto w-full max-w-5xl"}>
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-bold text-ink">Akun &amp; Rekening Mitra</h1>
            <p className="mt-1 truncate text-sm text-ink-2">
              {partner.email} · {agency?.name ?? partner.agencyName}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {forced ? null : (
              <Link href="/partner" className="btn-ghost text-xs">
                ← Kembali ke Dashboard
              </Link>
            )}
            <form action={partnerSignOutAction}>
              <button type="submit" className="btn-ghost text-xs">
                Keluar
              </button>
            </form>
          </div>
        </div>

        {forced ? (
          <div className="mb-4 flex items-start gap-2.5 rounded-[16px] border border-[var(--amber-line)] bg-[var(--amber-tint)] px-4 py-3 text-sm font-medium text-[var(--amber-strong)]">
            <ShieldAlert size={16} className="mt-0.5 shrink-0" />
            <span>
              Login ini masih memakai password sementara. Ganti dulu sebelum melihat ringkasan
              komisi — halaman lain terkunci sampai password diganti.
            </span>
          </div>
        ) : null}

        {error ? (
          <p className="mb-4 rounded-[14px] border border-[var(--red-line)] bg-[var(--red-tint)] px-3.5 py-2.5 text-sm font-semibold text-[var(--red-strong)]">
            {error}
          </p>
        ) : null}

        {savedPayout ? (
          <p className="mb-4 flex items-center gap-2 rounded-[14px] border border-[var(--green-line)] bg-[var(--green-050)] px-3.5 py-2.5 text-sm font-semibold text-[var(--green-strong)]">
            <CheckCircle2 size={16} /> Rekening penerima pencairan komisi berhasil disimpan.
          </p>
        ) : null}

        {!forced ? (
          <section className="glass-card mb-6 p-5 sm:p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 font-display text-base font-bold text-ink">
                <Building2 size={16} className="text-primary" /> Profil &amp; Ketentuan Kemitraan
              </h2>
              <span
                className={
                  agency?.status === "active"
                    ? "rounded-full border border-[var(--green-line)] bg-[var(--green-050)] px-3 py-0.5 text-[11px] font-bold text-[var(--green-strong)]"
                    : "rounded-full border border-[var(--amber-line)] bg-[var(--amber-tint)] px-3 py-0.5 text-[11px] font-bold text-[var(--amber-strong)]"
                }
              >
                {agency?.status === "active" ? "Mitra Aktif" : agency?.status ?? "Aktif"}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-[14px] border border-[var(--line)] bg-[var(--surface-soft)] p-3.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-ink-3">Nama Lembaga / Mitra</p>
                <p className="mt-1 truncate text-sm font-bold text-ink">{agency?.name ?? partner.agencyName}</p>
                <p className="mt-0.5 truncate text-xs text-ink-2">{agency?.contact_name ?? "—"}</p>
              </div>
              <div className="rounded-[14px] border border-[var(--line)] bg-[var(--surface-soft)] p-3.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-ink-3">Kode Referal</p>
                <p className="mt-1 font-mono text-base font-extrabold text-primary-deep">{partner.code ?? "—"}</p>
                <p className="mt-0.5 text-xs text-ink-2">Diskon pembeli: {discountLabel}</p>
              </div>
              <div className="rounded-[14px] border border-[var(--line)] bg-[var(--surface-soft)] p-3.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-ink-3">Kontak &amp; Email</p>
                <p className="mt-1 truncate text-xs font-semibold text-ink">{agency?.contact_email ?? partner.email}</p>
                <p className="mt-0.5 text-xs text-ink-2">{agency?.contact_phone ?? "Belum ada nomor WA"}</p>
              </div>
              <div className="rounded-[14px] border border-[var(--line)] bg-[var(--surface-soft)] p-3.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-ink-3">Skema Komisi</p>
                <p className="mt-1 text-base font-extrabold text-[var(--green-strong)]">{commissionLabel}</p>
                <p className="mt-0.5 text-xs text-ink-2">
                  Min. cair: {agency ? fmtIDR(Number(agency.min_payout ?? 0)) : "—"}
                </p>
              </div>
            </div>
          </section>
        ) : null}

        <div className={forced ? "space-y-6" : "grid grid-cols-1 gap-6 lg:grid-cols-2"}>
          {forced ? null : (
            <div id="payout-account" className="glass-card p-6">
              <h2 className="mb-1 flex items-center gap-2 font-display text-base font-bold text-ink">
                <Landmark size={16} className="text-primary" /> Rekening Penerima Pencairan Komisi
              </h2>
              <p className="mb-4 text-xs leading-relaxed text-ink-2">
                Daftarkan rekening bank atau e-wallet resmi Anda. Tim Sensoria akan mentransfer saldo
                komisi yang sudah berstatus <strong>Siap Cair</strong> ke rekening ini.
              </p>

              <form action={updatePartnerPayoutAccountAction} className="space-y-3.5">
                <label className="block">
                  <span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">
                    Metode Pencairan *
                  </span>
                  <select
                    name="payout_method"
                    defaultValue={agency?.payout_method ?? "bank_transfer"}
                    className="glass-input"
                  >
                    <option value="bank_transfer">Transfer Bank Lokal (ID / MY / SG / BN)</option>
                    <option value="ewallet">E-Wallet (GoPay / OVO / DANA / Touch &apos;n Go)</option>
                    <option value="duitnow">DuitNow (Malaysia)</option>
                    <option value="paynow">PayNow (Singapura)</option>
                    <option value="wise">Wise / Transfer Internasional</option>
                  </select>
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">
                    Nama Bank / Penyedia E-Wallet *
                  </span>
                  <input
                    name="payout_bank_name"
                    required
                    defaultValue={agency?.payout_bank_name ?? ""}
                    placeholder="mis. BCA / Mandiri / Maybank / DBS / BIBD / GoPay"
                    className="glass-input"
                  />
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">
                    Nomor Rekening / No. HP E-Wallet / ID DuitNow-PayNow *
                  </span>
                  <input
                    name="payout_account_number"
                    required
                    defaultValue={agency?.payout_account_number ?? ""}
                    placeholder="mis. 1234567890"
                    className="glass-input font-mono"
                  />
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">
                    Nama Pemilik Rekening (Atas Nama) *
                  </span>
                  <input
                    name="payout_account_holder"
                    required
                    defaultValue={agency?.payout_account_holder ?? ""}
                    placeholder="Sesuai buku tabungan / akun resmi"
                    className="glass-input"
                  />
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">
                    Kode SWIFT / BIC (opsional — khusus transfer luar negeri)
                  </span>
                  <input
                    name="payout_swift_code"
                    defaultValue={agency?.payout_swift_code ?? ""}
                    placeholder="mis. MBBEMYKL / DBSSSGSG / BIBDBNBB"
                    className="glass-input font-mono uppercase"
                  />
                </label>

                <button type="submit" className="btn-primary w-full">
                  Simpan Rekening Pencairan
                </button>
              </form>
            </div>
          )}

          <div className="glass-card p-6">
            <h2 className="mb-4 flex items-center gap-2 font-display text-base font-bold text-ink">
              <KeyRound size={16} className="text-primary" /> Ganti password
            </h2>

            <form action={changePartnerPasswordAction} className="space-y-4">
              <label className="block">
                <span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">
                  Password sekarang
                </span>
                <input
                  name="current"
                  type="password"
                  required
                  autoComplete="current-password"
                  className="glass-input"
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">
                  Password baru
                </span>
                <input
                  name="next"
                  type="password"
                  required
                  minLength={12}
                  autoComplete="new-password"
                  placeholder="min. 12 karakter, Aa1 + simbol"
                  className="glass-input"
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">
                  Ulangi password baru
                </span>
                <input
                  name="confirm"
                  type="password"
                  required
                  minLength={12}
                  autoComplete="new-password"
                  className="glass-input"
                />
              </label>
              <button type="submit" className="btn-primary w-full">
                Simpan password
              </button>
            </form>

            <p className="mt-4 text-xs leading-relaxed text-ink-3">
              Password disimpan sebagai hash scrypt di database Sensoria. Lupa password? Minta tim
              Sensoria mengatur ulang dari dashboard admin.
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}

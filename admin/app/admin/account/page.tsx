import { redirect } from "next/navigation";
import Link from "next/link";
import { KeyRound, ShieldAlert } from "lucide-react";
import { getAdminOrNull } from "@/lib/auth";
import { firstAllowedHref } from "@/lib/permissions";
import { signOutAction } from "@/app/admin/login/actions";
import { changeAdminPasswordAction } from "./actions";

export const metadata = { title: "Account — Sensoria Admin" };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  missing: "Isi password lama dan password baru.",
  wrong: "Password lama salah.",
  policy:
    "Password baru terlalu lemah — minimal 12 karakter dengan huruf besar, huruf kecil, angka, dan simbol.",
  mismatch: "Konfirmasi password tidak sama.",
  unchanged: "Password baru harus berbeda dari password lama.",
  rate_limited: "Terlalu banyak percobaan salah — tunggu 15 menit lalu coba lagi.",
  server: "Perubahan gagal — cek log server (mungkin migration belum dijalankan).",
};

export default async function AdminAccountPage({
  searchParams,
}: {
  searchParams: Promise<{ err?: string; force?: string; ok?: string }>;
}) {
  const params = await searchParams;
  const admin = await getAdminOrNull({ allowMustChangePassword: true });
  if (!admin) redirect("/admin/login?expired=1");

  const forced = admin.mustChangePassword || params.force === "1";
  const error = params.err ? ERRORS[params.err] ?? "Terjadi kesalahan." : null;
  const homeHref = firstAllowedHref(admin);

  return (
    <main className="min-h-screen bg-cream px-4 py-10">
      <div className="mx-auto w-full max-w-md">
        <div className="mb-6 flex items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-xl font-bold text-ink">Akun &amp; password</h1>
            <p className="mt-1 text-sm text-ink-2">
              {admin.email} ·{" "}
              <span className="font-bold uppercase text-primary-deep">{admin.roleLabel}</span>
            </p>
          </div>
          <form action={signOutAction}>
            <button type="submit" className="btn-ghost text-xs">
              Keluar
            </button>
          </form>
        </div>

        {forced ? (
          <div className="mb-4 flex items-start gap-2.5 rounded-[16px] border border-[var(--amber-line)] bg-[var(--amber-tint)] px-4 py-3 text-sm font-medium text-[var(--amber-strong)]">
            <ShieldAlert size={16} className="mt-0.5 shrink-0" />
            <span>
              Akun ini masih memakai password sementara dari Owner. Ganti dulu sebelum
              melanjutkan — halaman lain terkunci sampai password diganti.
            </span>
          </div>
        ) : null}

        {error ? (
          <p className="mb-4 rounded-[14px] border border-[var(--red-line)] bg-[var(--red-tint)] px-3.5 py-2.5 text-sm font-semibold text-[var(--red-strong)]">
            {error}
          </p>
        ) : null}

        <div className="glass-card p-6">
          <h2 className="mb-4 flex items-center gap-2 font-display text-base font-bold text-ink">
            <KeyRound size={16} className="text-primary" /> Ganti password
          </h2>

          <form action={changeAdminPasswordAction} className="space-y-4">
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
            Password disimpan sebagai hash scrypt di database Sensoria. Setelah disimpan, semua
            sesi lain milik akun ini langsung dikeluarkan.
          </p>
        </div>

        <p className="mt-6 text-center text-xs text-ink-2">
          {forced ? null : (
            <Link href={homeHref} className="font-semibold text-primary-deep hover:underline">
              ← Kembali ke dashboard
            </Link>
          )}
        </p>
      </div>
    </main>
  );
}

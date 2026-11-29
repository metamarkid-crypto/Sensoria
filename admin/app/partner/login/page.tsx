import { Building2 } from "lucide-react";
import { partnerSignInAction } from "./actions";

export const metadata = { title: "Partner Sign In — Sensoria" };

const ERRORS: Record<string, string> = {
  missing: "Email dan password wajib diisi.",
  invalid: "Kredensial salah, atau email belum tertaut sebagai agency.",
  denied: "Akun ini belum tertaut ke mitra agency Sensoria.",
  expired: "Sesi berakhir. Silakan login kembali.",
  no_password: "Password belum diset — hubungi tim Sensoria untuk mengatur sandi.",
  rate_limited: "Terlalu banyak percobaan gagal. Coba lagi dalam beberapa menit.",
  server: "Dashboard belum dapat menyelesaikan login saat ini. Coba beberapa saat lagi.",
};

export default async function PartnerLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; denied?: string }>;
}) {
  const params = await searchParams;
  const key = params.denied ? "denied" : params.error;
  const message = key ? ERRORS[key] ?? "Terjadi kesalahan." : null;

  return (
    <main className="flex min-h-screen items-center justify-center bg-cream px-4 py-8">
      <div className="w-full max-w-[440px] rounded-[22px] border border-[var(--card-border)] bg-surface p-7 shadow-panel">
        <div className="mb-6 flex items-center gap-3.5">
          <div
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[15px] text-white shadow-nav"
            style={{ background: "var(--grad-accent)" }}
          >
            <Building2 size={24} />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-ink">Sensoria Partner</h1>
            <p className="mt-0.5 text-[13px] text-ink-2">
              Portal referal &amp; komisi sekolah / terapis mitra
            </p>
          </div>
        </div>

        {message ? (
          <p className="mb-4 rounded-[12px] border border-[var(--red-line)] bg-[var(--red-tint)] px-3.5 py-2.5 text-[13px] font-semibold text-[var(--red-strong)]">
            {message}
          </p>
        ) : null}

        <form action={partnerSignInAction} className="space-y-4">
          <div>
            <label
              htmlFor="email"
              className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft"
            >
              Email
            </label>
            <input
              id="email"
              name="email"
              type="email"
              required
              autoComplete="email"
              placeholder="admin@slb1.sch.id"
              className="glass-input"
            />
          </div>
          <div>
            <label
              htmlFor="password"
              className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft"
            >
              Sandi
            </label>
            <input
              id="password"
              name="password"
              type="password"
              required
              autoComplete="current-password"
              placeholder="••••••••"
              className="glass-input"
            />
          </div>
          <button type="submit" className="btn-primary w-full">
            Masuk Partner
          </button>
        </form>

        <p className="mt-5 text-center text-xs leading-relaxed text-ink-3">
          Akun dan sandi awal disiapkan oleh tim Sensoria setelah pendaftaran mitra disetujui.
        </p>
      </div>
    </main>
  );
}

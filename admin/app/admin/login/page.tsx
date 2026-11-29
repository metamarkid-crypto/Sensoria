import { ShieldCheck } from "lucide-react";
import { signInAction } from "./actions";

const ERRORS: Record<string, string> = {
  missing: "Email and password are required.",
  invalid: "Invalid credentials, or this email is not an admin yet.",
  denied: "Access denied — this account is not on the admin allowlist.",
  expired: "Your session ended. Sign in again to continue.",
  no_password:
    "No password is set for this account yet — ask the dashboard Owner to set one.",
  rate_limited:
    "Too many failed attempts. Try again in a few minutes — further attempts are temporarily blocked.",
  server:
    "The dashboard could not complete the sign-in just now. Try again in a moment; if it keeps failing, check the server logs.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; denied?: string }>;
}) {
  const params = await searchParams;
  const errorKey = params.denied ? "denied" : params.error;
  const errorMsg = errorKey ? ERRORS[errorKey] ?? "Something went wrong." : null;

  return (
    <main className="flex min-h-screen items-center justify-center bg-cream px-4 py-8">
      <div className="w-full max-w-[440px] rounded-[22px] border border-[var(--card-border)] bg-surface p-7 shadow-panel">
        <div className="mb-6 flex items-center gap-3.5">
          <div
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[15px] text-white shadow-nav"
            style={{ background: "var(--grad-accent)" }}
          >
            <ShieldCheck size={24} />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-ink">Sensoria Admin</h1>
            <p className="mt-0.5 text-[13px] text-ink-2">
              aacsensoria.id control plane · Masuk untuk melanjutkan
            </p>
          </div>
        </div>

        {errorMsg ? (
          <p className="mb-4 rounded-[12px] border border-[var(--red-line)] bg-[var(--red-tint)] px-3.5 py-2.5 text-[13px] font-semibold text-[var(--red-strong)]">
            {errorMsg}
          </p>
        ) : null}

        <form action={signInAction} className="space-y-4">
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
              placeholder="admin@aacsensoria.id"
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
            Masuk
          </button>
        </form>
      </div>
    </main>
  );
}

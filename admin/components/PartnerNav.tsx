"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import clsx from "clsx";
import {
  LayoutDashboard,
  Users,
  HandCoins,
  KeyRound,
  LogOut,
  Building2,
} from "lucide-react";
import { partnerSignOutAction } from "@/app/partner/login/actions";

const PARTNER_TABS = [
  { href: "/partner", label: "Ringkasan", mobileLabel: "Home", icon: LayoutDashboard },
  { href: "/partner/referrals", label: "Pendaftar", mobileLabel: "Pendaftar", icon: Users },
  { href: "/partner/commissions", label: "Komisi", mobileLabel: "Komisi", icon: HandCoins },
  { href: "/partner/account", label: "Akun & Sandi", mobileLabel: "Akun", icon: KeyRound },
] as const;

function initialsFrom(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase();
  return label.slice(0, 2).toUpperCase() || "MP";
}

export default function PartnerShell({
  agencyName,
  code,
  email,
}: {
  agencyName: string;
  code: string | null;
  email: string;
}) {
  const pathname = usePathname();
  const [profileOpen, setProfileOpen] = useState(false);
  const popRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setProfileOpen(false);
  }, [pathname]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) {
        setProfileOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const isActive = (href: string) =>
    href === "/partner" ? pathname === "/partner" : pathname.startsWith(href);

  return (
    <>
      <header className="w-full rounded-[22px] border border-[var(--card-border)] bg-surface px-4 py-3.5 shadow-panel sm:px-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <div
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] text-white shadow-nav"
              style={{ background: "var(--grad-accent)" }}
            >
              <Building2 size={20} />
            </div>
            <div className="min-w-0">
              <p className="truncate font-display text-base font-bold text-ink">{agencyName}</p>
              <p className="text-xs text-ink-2">
                Kode referal{" "}
                <span className="ml-1 inline-flex items-center rounded-full bg-[var(--primary-050)] px-2.5 py-0.5 font-mono text-[11.5px] font-bold text-[var(--primary-strong)]">
                  {code ?? "—"}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <nav className="hidden items-center gap-1 text-sm md:flex">
              {PARTNER_TABS.map(({ href, label }) => {
                const active = isActive(href);
                return (
                  <Link
                    key={href}
                    href={href}
                    className={clsx(
                      "rounded-full px-4 py-2 text-[13.5px] font-semibold transition",
                      active
                        ? "text-white shadow-nav"
                        : "text-ink-soft hover:bg-[var(--hover-soft)] hover:text-primary-deep",
                    )}
                    style={active ? { background: "var(--grad-accent)" } : undefined}
                  >
                    {label}
                  </Link>
                );
              })}
            </nav>

            {/* Profile avatar right corner */}
            <div ref={popRef} className="relative">
              <button
                type="button"
                onClick={() => setProfileOpen((o) => !o)}
                className="flex h-[42px] w-[42px] items-center justify-center rounded-full font-display text-sm font-bold text-white shadow-card ring-2 ring-white transition hover:-translate-y-0.5 hover:shadow-nav"
                style={{ background: "var(--grad-accent)" }}
                aria-label="Profil mitra"
              >
                {initialsFrom(agencyName)}
              </button>

              {profileOpen ? (
                <div className="absolute right-0 top-[52px] z-50 w-[250px] rounded-[20px] border border-[var(--card-border)] bg-surface p-3.5 shadow-pop">
                  <div className="rounded-[14px] bg-surface-2 p-3">
                    <p className="truncate text-xs font-bold text-ink">{agencyName}</p>
                    <p className="mt-0.5 truncate text-[11px] text-ink-2">{email}</p>
                  </div>
                  <div className="mt-2.5 space-y-1">
                    <Link
                      href="/partner/account"
                      onClick={() => setProfileOpen(false)}
                      className="flex items-center gap-2 rounded-[12px] px-3 py-2 text-xs font-semibold text-ink-soft transition hover:bg-[var(--hover-soft)] hover:text-primary-deep"
                    >
                      <KeyRound size={14} className="text-ink-3" />
                      Akun &amp; Ubah Sandi
                    </Link>
                    <form action={partnerSignOutAction}>
                      <button
                        type="submit"
                        className="flex w-full items-center gap-2 rounded-[12px] px-3 py-2 text-left text-xs font-bold text-[var(--red-strong)] transition hover:bg-[var(--red-tint)]"
                      >
                        <LogOut size={14} />
                        Keluar
                      </button>
                    </form>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </header>

      {/* Mobile bottom navigation (<md) matching Admin Template */}
      <nav
        aria-label="Navigasi partner mobile"
        className="fixed bottom-0 left-0 right-0 z-40 flex h-[68px] items-center gap-1 rounded-t-[20px] border-t border-[var(--card-border)] bg-surface px-2 shadow-pop md:hidden"
      >
        {PARTNER_TABS.map(({ href, mobileLabel, icon: Icon }) => {
          const active = isActive(href);
          return (
            <Link
              key={href}
              href={href}
              className={clsx(
                "flex h-[48px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-[14px] px-1 text-[10.5px] font-semibold transition",
                active ? "text-white shadow-nav" : "text-ink-2 hover:bg-[var(--hover-soft)]",
              )}
              style={active ? { background: "var(--grad-accent)" } : undefined}
            >
              <Icon size={18} className={active ? "text-white" : "text-ink-3"} />
              <span className="truncate">{mobileLabel}</span>
            </Link>
          );
        })}
      </nav>
    </>
  );
}

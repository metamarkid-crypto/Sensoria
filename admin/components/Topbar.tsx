"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Search,
  Bell,
  Loader2,
  X,
  KeyRound,
  LogOut,
  Building2,
  Smartphone,
  ShieldCheck,
} from "lucide-react";
import clsx from "clsx";
import { searchDevicesAction } from "@/app/admin/(dashboard)/lookup/actions";
import { signOutAction } from "@/app/admin/login/actions";
import type { LookupResultItem } from "@/lib/lookup";

function initialsFromEmail(email: string): string {
  const local = email.split("@")[0] ?? "A";
  const parts = local.split(/[._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return local.slice(0, 2).toUpperCase();
}

export default function Topbar({
  email,
  roleLabel,
  isOwner,
  canLookup,
  canManageAgencies,
  pendingApplicationsCount,
}: {
  email: string;
  roleLabel: string;
  isOwner: boolean;
  canLookup: boolean;
  canManageAgencies: boolean;
  pendingApplicationsCount: number;
}) {
  const router = useRouter();

  // Global quick-lookup search bar
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LookupResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const seqRef = useRef(0);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);

  // Notification & Profile popovers
  const [bellOpen, setBellOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const rightWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!canLookup) return;
    const trimmed = query.trim();
    const seq = ++seqRef.current;
    if (trimmed.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = setTimeout(() => {
      searchDevicesAction(trimmed)
        .then((rows) => {
          if (seq === seqRef.current) {
            setResults(rows);
            setSearchOpen(true);
          }
        })
        .finally(() => {
          if (seq === seqRef.current) setSearching(false);
        });
    }, 280);
    return () => clearTimeout(timer);
  }, [query, canLookup]);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (searchWrapRef.current && !searchWrapRef.current.contains(target)) {
        setSearchOpen(false);
      }
      if (rightWrapRef.current && !rightWrapRef.current.contains(target)) {
        setBellOpen(false);
        setProfileOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, []);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      router.push("/admin/lookup");
      return;
    }
    setSearchOpen(false);
    router.push(`/admin/lookup?q=${encodeURIComponent(trimmed)}`);
  };

  const initials = initialsFromEmail(email);
  const hasNotifications = canManageAgencies && pendingApplicationsCount > 0;

  return (
    <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
      {/* Left: mobile brand pill (since left sidebar docks to bottom on <md) + desktop workspace pill */}
      <div className="flex items-center gap-2.5">
        <Link href="/admin" className="flex items-center gap-2.5 md:hidden">
          <div
            className="flex h-10 w-10 items-center justify-center rounded-[13px] font-display text-base font-bold text-white shadow-nav"
            style={{ background: "var(--grad-accent)" }}
          >
            S
          </div>
          <div>
            <p className="font-display text-base font-bold leading-tight text-ink">Sensoria</p>
            <p className="text-[11px] font-medium text-ink-3">Admin Dashboard</p>
          </div>
        </Link>

        <div className="hidden items-center gap-2 rounded-full border border-[var(--line-on-cream)] bg-surface px-3.5 py-1.5 text-xs font-semibold text-ink-2 shadow-sm md:inline-flex">
          <span className="h-2 w-2 rounded-full bg-[var(--green)]" />
          <span>Sensoria Live</span>
          <span className="text-ink-3">·</span>
          <span
            className={clsx(
              "font-bold",
              isOwner ? "text-primary-strong" : "text-[var(--blue-strong)]",
            )}
          >
            {roleLabel}
          </span>
        </div>
      </div>

      {/* Right: global Lookup Search + Notification Bell + Profile Avatar */}
      <div
        ref={rightWrapRef}
        className="flex w-full items-center justify-end gap-2.5 sm:w-auto sm:gap-3"
      >
        {canLookup ? (
          <div ref={searchWrapRef} className="relative flex-1 sm:w-[270px] sm:flex-none lg:w-[320px]">
            <form onSubmit={handleSearchSubmit} className="relative">
              <Search
                size={16}
                className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3"
              />
              <input
                type="search"
                value={query}
                onFocus={() => {
                  if (results.length > 0 || query.trim().length >= 2) setSearchOpen(true);
                }}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (e.target.value.trim().length >= 2) setSearchOpen(true);
                }}
                placeholder="Cari anak, pairing, device..."
                aria-label="Cari perangkat atau pelanggan"
                className="h-[44px] w-full rounded-full border border-[var(--line-on-cream)] bg-surface pl-10 pr-9 text-[13.5px] text-ink shadow-sm outline-none transition placeholder:text-ink-3 focus:border-primary-light focus:shadow-[0_0_0_3px_var(--primary-glow)]"
              />
              {searching ? (
                <Loader2
                  size={15}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 animate-spin text-primary"
                />
              ) : query ? (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setResults([]);
                    setSearchOpen(false);
                  }}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-3 hover:text-ink"
                  aria-label="Hapus pencarian"
                >
                  <X size={14} />
                </button>
              ) : null}
            </form>

            {/* Instant Search Popover Results */}
            {searchOpen && query.trim().length >= 2 ? (
              <div className="fixed left-3 right-3 top-[116px] z-50 max-h-[65vh] overflow-y-auto rounded-[20px] border border-[var(--card-border)] bg-surface p-2 shadow-pop sm:absolute sm:left-auto sm:right-0 sm:top-[52px] sm:w-[380px]">
                <div className="flex items-center justify-between px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider text-ink-3">
                  <span>Hasil Lookup Cepat</span>
                  <Link
                    href={`/admin/lookup?q=${encodeURIComponent(query.trim())}`}
                    onClick={() => setSearchOpen(false)}
                    className="font-semibold text-primary-deep hover:underline"
                  >
                    Buka halaman →
                  </Link>
                </div>

                {searching && results.length === 0 ? (
                  <p className="px-3 py-4 text-center text-xs text-ink-2">Mencari perangkat…</p>
                ) : results.length === 0 ? (
                  <p className="px-3 py-4 text-center text-xs text-ink-2">
                    Tidak ada perangkat cocok untuk &ldquo;{query.trim()}&rdquo;.
                  </p>
                ) : (
                  <ul className="divide-y divide-[var(--line-on-white)]">
                    {results.slice(0, 8).map((r) => (
                      <li key={r.deviceId}>
                        <Link
                          href={`/admin/lookup?id=${encodeURIComponent(r.deviceId)}&q=${encodeURIComponent(query.trim())}`}
                          onClick={() => setSearchOpen(false)}
                          className="flex items-start gap-3 rounded-[14px] px-3 py-2.5 transition hover:bg-[var(--hover-soft)]"
                        >
                          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary-deep">
                            <Smartphone size={14} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <p className="truncate text-[13px] font-bold text-ink">
                                {r.role === "Parent"
                                  ? r.contact?.name ?? "Parent device"
                                  : r.nickname ?? r.fullName ?? "Unnamed child"}
                              </p>
                              <span className="shrink-0 rounded-full border border-[var(--line-on-cream)] bg-surface-2 px-2 py-0.5 text-[10px] font-bold uppercase text-ink-2">
                                {r.role}
                              </span>
                            </div>
                            <p className="mt-0.5 truncate font-mono text-[11px] text-ink-3">
                              {r.pairingCode ?? r.deviceId.slice(0, 8)} ·{" "}
                              {r.lastAddress ?? "Belum ada lokasi"}
                            </p>
                          </div>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Notification Bell */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setBellOpen((o) => !o);
              setProfileOpen(false);
            }}
            className="relative flex h-[44px] w-[44px] items-center justify-center rounded-full border border-[var(--line-on-cream)] bg-surface text-ink-soft shadow-sm transition hover:-translate-y-0.5 hover:shadow-glass"
            aria-label="Notifikasi"
          >
            <Bell size={18} />
            {hasNotifications ? (
              <span className="absolute right-[10px] top-[9px] h-2.5 w-2.5 rounded-full border-2 border-surface bg-[#F0453A]" />
            ) : null}
          </button>

          {bellOpen ? (
            <div className="absolute right-0 top-[54px] z-50 w-[310px] rounded-[20px] border border-[var(--card-border)] bg-surface p-3.5 shadow-pop">
              <div className="mb-2 flex items-center justify-between px-1">
                <h3 className="font-display text-sm font-bold text-ink">Notifikasi</h3>
                <span className="rounded-full bg-[var(--chip)] px-2 py-0.5 text-[10.5px] font-bold text-ink-2">
                  {hasNotifications ? `${pendingApplicationsCount} baru` : "Aktif"}
                </span>
              </div>
              {hasNotifications ? (
                <Link
                  href="/admin/agencies?appStatus=pending"
                  onClick={() => setBellOpen(false)}
                  className="flex items-start gap-3 rounded-[14px] bg-[var(--amber-tint)]/55 p-3 transition hover:bg-[var(--amber-tint)]"
                >
                  <Building2 size={16} className="mt-0.5 shrink-0 text-[var(--amber-strong)]" />
                  <div>
                    <p className="text-[13px] font-bold text-ink">
                      {pendingApplicationsCount} Pengajuan Agency Menunggu
                    </p>
                    <p className="mt-0.5 text-xs text-ink-2">
                      Tinjau pendaftar mitra dari halaman Become Agency.
                    </p>
                  </div>
                </Link>
              ) : (
                <p className="rounded-[14px] bg-surface-2 px-3 py-4 text-center text-xs text-ink-2">
                  Tidak ada antrean notifikasi baru saat ini.
                </p>
              )}
            </div>
          ) : null}
        </div>

        {/* Profile Avatar Menu (top-right corner matching Admin Template) */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setProfileOpen((o) => !o);
              setBellOpen(false);
            }}
            className="flex h-[44px] w-[44px] items-center justify-center rounded-full font-display text-sm font-bold text-white shadow-card ring-2 ring-white transition hover:-translate-y-0.5 hover:shadow-nav"
            style={{ background: "var(--grad-accent)" }}
            aria-label="Profil & akun"
          >
            {initials}
          </button>

          {profileOpen ? (
            <div className="absolute right-0 top-[54px] z-50 w-[264px] rounded-[20px] border border-[var(--card-border)] bg-surface p-3.5 shadow-pop">
              <div className="rounded-[14px] bg-surface-2 p-3">
                <p className="truncate text-xs font-bold text-ink">{email}</p>
                <span
                  className={clsx(
                    "mt-1.5 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider",
                    isOwner
                      ? "bg-[var(--primary-050)] text-[var(--primary-strong)]"
                      : "bg-[var(--blue-tint)] text-[var(--blue-strong)]",
                  )}
                >
                  <ShieldCheck size={11} />
                  {roleLabel}
                </span>
              </div>

              <div className="mt-2.5 space-y-1">
                <Link
                  href="/admin/account"
                  onClick={() => setProfileOpen(false)}
                  className="flex items-center gap-2.5 rounded-[12px] px-3 py-2 text-xs font-semibold text-ink-soft transition hover:bg-[var(--hover-soft)] hover:text-primary-deep"
                >
                  <KeyRound size={14} className="text-ink-3" />
                  Akun &amp; Ubah Sandi
                </Link>
                <form action={signOutAction}>
                  <button
                    type="submit"
                    className="flex w-full items-center gap-2.5 rounded-[12px] px-3 py-2 text-left text-xs font-bold text-[var(--red-strong)] transition hover:bg-[var(--red-tint)]"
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
    </header>
  );
}

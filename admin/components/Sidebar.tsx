"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import clsx from "clsx";
import {
  LayoutDashboard,
  ReceiptText,
  Tablets,
  CreditCard,
  Settings2,
  ScrollText,
  Users,
  SearchCheck,
  QrCode,
  Info,
  Building2,
  MoreHorizontal,
  ShieldCheck,
  X,
} from "lucide-react";
import { canAccessPage, PAGE_PERMISSIONS, type AdminPageKey } from "@/lib/permissions";

const ICON_MAP: Record<AdminPageKey, typeof LayoutDashboard> = {
  executive: LayoutDashboard,
  lookup: SearchCheck,
  agencies: Building2,
  transactions: ReceiptText,
  devices: Tablets,
  subscriptions: CreditCard,
  payment: QrCode,
  about: Info,
  settings: Settings2,
  team: Users,
  audit: ScrollText,
};

const MOBILE_PRIORITY: AdminPageKey[] = [
  "executive",
  "agencies",
  "transactions",
  "devices",
  "subscriptions",
  "payment",
  "about",
  "settings",
  "team",
  "audit",
];

function shortMobileLabel(key: AdminPageKey, fallback: string): string {
  switch (key) {
    case "executive":
      return "Home";
    case "transactions":
      return "Transaksi";
    case "subscriptions":
      return "Paket";
    case "payment":
      return "QRIS";
    case "about":
      return "Tentang";
    case "team":
      return "Tim";
    case "audit":
      return "Audit";
    default:
      return fallback;
  }
}

export default function Sidebar({
  roleLabel,
  isOwner,
  allowedPages,
}: {
  roleLabel: string;
  isOwner: boolean;
  allowedPages: readonly string[];
}) {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);

  // Close mobile "Lainnya" drawer whenever route changes
  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  // "lookup" is served via the global top-right search bar rather than the left sidebar.
  const sidebarNav = PAGE_PERMISSIONS.filter(
    (item) =>
      item.key !== "lookup" && canAccessPage({ isOwner, allowedPages }, item.key),
  );

  // Mobile bottom nav: up to 4 priority tabs + "Lainnya" overflow menu (including /admin/lookup if permitted)
  const prioritized = MOBILE_PRIORITY.flatMap((key) => {
    const item = PAGE_PERMISSIONS.find((p) => p.key === key);
    return item && canAccessPage({ isOwner, allowedPages }, item.key) ? [item] : [];
  });

  const canLookup = canAccessPage({ isOwner, allowedPages }, "lookup");
  const primaryMobile = prioritized.slice(0, 4);
  const overflowItems = [
    ...prioritized.slice(4),
    ...(canLookup ? PAGE_PERMISSIONS.filter((p) => p.key === "lookup") : []),
  ];

  const isRouteActive = (href: string) =>
    href === "/admin" ? pathname === "/admin" : pathname.startsWith(href);

  return (
    <>
      {/* Desktop & Tablet Sidebar (hidden on <md; icon-only 76px on md..lg; full 240px on lg+) */}
      <aside className="hidden shrink-0 flex-col rounded-[24px] border border-[var(--card-border)] bg-surface p-3 shadow-panel md:sticky md:top-5 md:flex md:h-[calc(100vh-40px)] md:w-[76px] lg:top-6 lg:h-[calc(100vh-48px)] lg:w-[240px] lg:rounded-[26px] lg:p-4">
        <div className="mb-5 flex items-center justify-center gap-3 px-1 lg:justify-start lg:px-1.5">
          <div
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] font-display text-lg font-bold text-white shadow-nav"
            style={{ background: "var(--grad-accent)" }}
          >
            S
          </div>
          <div className="hidden min-w-0 lg:block">
            <p className="font-display text-[19px] font-bold tracking-tight text-ink">
              Sensoria
            </p>
            <p className="truncate text-[11.5px] font-medium text-ink-3">aacsensoria.id</p>
          </div>
        </div>

        <nav className="flex flex-1 flex-col gap-1 overflow-y-auto pr-0.5">
          {sidebarNav.map(({ key, href, label }) => {
            const Icon = ICON_MAP[key];
            const active = isRouteActive(href);
            return (
              <Link
                key={key}
                href={href}
                title={label}
                aria-label={label}
                className={clsx(
                  "flex h-[44px] shrink-0 items-center justify-center gap-3 rounded-[14px] text-[14px] font-medium transition lg:justify-start lg:px-3.5",
                  active
                    ? "font-semibold text-white shadow-nav"
                    : "text-ink-soft hover:bg-[var(--hover-soft)]",
                )}
                style={active ? { background: "var(--grad-accent)" } : undefined}
              >
                <Icon size={18} className={active ? "text-white" : "text-ink-3"} />
                <span className="hidden truncate lg:inline">{label}</span>
              </Link>
            );
          })}
        </nav>

        {/* Compact cheer card matching FinTrack sidebar footer (desktop lg+) */}
        <div className="mt-auto hidden pt-4 lg:block">
          <div
            className="relative overflow-hidden rounded-[20px] p-4 text-white shadow-nav"
            style={{ background: "var(--grad-accent)" }}
          >
            <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-white/85">
              <ShieldCheck size={14} />
              <span>Akses Aktif</span>
            </div>
            <p className="mt-1.5 font-display text-base font-bold leading-snug">
              {roleLabel}
            </p>
            <p className="mt-1 text-[11.5px] leading-relaxed text-white/85">
              {isOwner
                ? "Kontrol penuh seluruh modul & RBAC."
                : `${sidebarNav.length + (canLookup ? 1 : 0)} modul tersedia untuk role ini.`}
            </p>
          </div>
        </div>
      </aside>

      {/* Mobile Bottom Navigation (<md / <768px — matches Admin Template .bottom-nav + .more-menu) */}
      {moreOpen && overflowItems.length > 0 ? (
        <>
          <div
            className="fixed inset-0 z-40 bg-[#1E2230]/25 backdrop-blur-[1px] md:hidden"
            onClick={() => setMoreOpen(false)}
          />
          <div
            className="fixed bottom-[78px] left-3 right-3 z-50 rounded-[22px] border border-[var(--card-border)] bg-surface p-2 shadow-pop md:hidden"
            role="dialog"
            aria-label="Menu lainnya"
          >
            <div className="flex items-center justify-between px-3 py-1.5">
              <span className="text-[11px] font-bold uppercase tracking-wider text-ink-3">
                Menu Lainnya
              </span>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                className="rounded-full p-1 text-ink-3 hover:bg-surface-2 hover:text-ink"
                aria-label="Tutup menu lainnya"
              >
                <X size={15} />
              </button>
            </div>
            <div className="mt-1 grid grid-cols-2 gap-1">
              {overflowItems.map(({ key, href, label }) => {
                const Icon = ICON_MAP[key];
                const active = isRouteActive(href);
                return (
                  <Link
                    key={key}
                    href={href}
                    className={clsx(
                      "flex h-[44px] items-center gap-2.5 rounded-[12px] px-3 text-[13px] font-semibold transition",
                      active
                        ? "bg-primary-soft text-primary-strong"
                        : "text-ink-soft hover:bg-[var(--hover-soft)]",
                    )}
                  >
                    <Icon
                      size={16}
                      className={active ? "text-primary-deep" : "text-ink-3"}
                    />
                    <span className="truncate">{label}</span>
                  </Link>
                );
              })}
            </div>
          </div>
        </>
      ) : null}

      <nav
        aria-label="Navigasi bawah"
        className="fixed bottom-0 left-0 right-0 z-40 flex h-[68px] items-center gap-1 rounded-t-[20px] border-t border-[var(--card-border)] bg-surface px-2 shadow-pop md:hidden"
      >
        {primaryMobile.map(({ key, href, label }) => {
          const Icon = ICON_MAP[key];
          const active = isRouteActive(href);
          return (
            <Link
              key={key}
              href={href}
              className={clsx(
                "flex h-[48px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-[14px] px-1 text-[10.5px] font-semibold transition",
                active ? "text-white shadow-nav" : "text-ink-2 hover:bg-[var(--hover-soft)]",
              )}
              style={active ? { background: "var(--grad-accent)" } : undefined}
            >
              <Icon size={18} className={active ? "text-white" : "text-ink-3"} />
              <span className="max-w-full truncate">{shortMobileLabel(key, label)}</span>
            </Link>
          );
        })}

        {overflowItems.length > 0 ? (
          <button
            type="button"
            onClick={() => setMoreOpen((o) => !o)}
            aria-expanded={moreOpen}
            className={clsx(
              "flex h-[48px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-[14px] px-1 text-[10.5px] font-semibold transition",
              moreOpen || overflowItems.some((item) => isRouteActive(item.href))
                ? "bg-primary-soft text-primary-strong"
                : "text-ink-2 hover:bg-[var(--hover-soft)]",
            )}
          >
            <MoreHorizontal size={18} />
            <span>Lainnya</span>
          </button>
        ) : null}
      </nav>
    </>
  );
}

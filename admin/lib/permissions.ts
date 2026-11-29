/**
 * Client-safe RBAC catalog and helpers for Sensoria Admin.
 *
 * Single source of truth consumed by:
 *   • Sidebar.tsx (menu visibility)
 *   • Server Components (gateAdminPage -> 403 ForbiddenView)
 *   • Server Actions & API routes (requirePermission)
 *   • TeamPanel.tsx (Role & RBAC checklist editor)
 *   • Unit tests (admin/test/core.test.mjs)
 */

export const PAGE_PERMISSIONS = [
  {
    key: "executive",
    label: "Executive",
    href: "/admin",
    description: "Ringkasan KPI, grafik pendapatan, perangkat aktif & royalti",
  },
  {
    key: "lookup",
    label: "Lookup",
    href: "/admin/lookup",
    description: "Cari perangkat, profil anak/orang tua & histori",
  },
  {
    key: "agencies",
    label: "Agencies",
    href: "/admin/agencies",
    description: "Mitra agency, referal, komisi & pengajuan baru",
  },
  {
    key: "transactions",
    label: "Transactions",
    href: "/admin/transactions",
    description: "Daftar transaksi, status pembayaran & riwayat",
  },
  {
    key: "devices",
    label: "Devices",
    href: "/admin/devices",
    description: "Daftar perangkat, profil anak & status langganan",
  },
  {
    key: "subscriptions",
    label: "Subscriptions",
    href: "/admin/subscriptions",
    description: "Paket langganan, kode promo umum & royalti",
  },
  {
    key: "payment",
    label: "Payment Gateway",
    href: "/admin/payment",
    description: "Integrasi GoBiz QRIS, OTP & worker settle",
  },
  {
    key: "about",
    label: "Tentang Sensoria",
    href: "/admin/about",
    description: "Kelola konten layar Tentang di aplikasi Android",
  },
  {
    key: "settings",
    label: "Settings",
    href: "/admin/settings",
    description: "Pengumuman aplikasi, trial & konfigurasi umum",
  },
  {
    key: "team",
    label: "Team & RBAC",
    href: "/admin/team",
    description: "Lihat anggota tim admin & daftar role",
  },
  {
    key: "audit",
    label: "Audit Log",
    href: "/admin/audit",
    description: "Catatan aktivitas sensitif admin & sistem",
  },
] as const;

export type AdminPageKey = (typeof PAGE_PERMISSIONS)[number]["key"];

export const CAPABILITY_PERMISSIONS = [
  {
    key: "devices:entitlement",
    label: "Extend / Revoke Langganan",
    page: "devices",
    description: "Menambah masa aktif/trial atau mencabut langganan perangkat",
  },
  {
    key: "agencies:approve",
    label: "Approve / Reject Pengajuan Agency & Review Komisi",
    page: "agencies",
    description: "Menyetujui atau menolak pengajuan Become Agency dan komisi review",
  },
  {
    key: "agencies:payout",
    label: "Payout & Ubah Kontrak Agency",
    page: "agencies",
    description: "Membuat/mengubah terms agency, memblokir device & mencatat pencairan payout",
  },
  {
    key: "transactions:refund",
    label: "Refund & Override Status Transaksi",
    page: "transactions",
    description: "Melakukan refund, settlement manual, dan override transaksi gagal",
  },
  {
    key: "transactions:export",
    label: "Export CSV Transaksi",
    page: "transactions",
    description: "Mengunduh laporan transaksi dalam format CSV",
  },
  {
    key: "subscriptions:pricing",
    label: "Ubah Harga Paket, Promo & Tandai Royalti",
    page: "subscriptions",
    description: "Membuat/mengubah paket harga, kode promo, dan status pembayaran royalti",
  },
  {
    key: "settings:edit",
    label: "Ubah Settings Aplikasi",
    page: "settings",
    description: "Menyimpan perubahan mode pemeliharaan dan pengumuman aplikasi",
  },
] as const;

export type AdminCapabilityKey = (typeof CAPABILITY_PERMISSIONS)[number]["key"];

export const ALL_PAGE_KEYS: AdminPageKey[] = PAGE_PERMISSIONS.map((p) => p.key);
export const ALL_CAPABILITY_KEYS: AdminCapabilityKey[] = CAPABILITY_PERMISSIONS.map((c) => c.key);

export const ROLE_SLUG_RE = /^[a-z][a-z0-9_-]{1,31}$/;

export interface RoleDefinition {
  slug: string;
  label: string;
  description: string | null;
  isSystem: boolean;
  allowedPages: AdminPageKey[];
  allowedCapabilities: AdminCapabilityKey[];
}

export const SYSTEM_ROLE_DEFAULTS: Record<"owner" | "support", RoleDefinition> = {
  owner: {
    slug: "owner",
    label: "Owner",
    description: "Kontrol penuh atas seluruh modul, harga, payout, pengaturan, dan manajemen role.",
    isSystem: true,
    allowedPages: [...ALL_PAGE_KEYS],
    allowedCapabilities: [...ALL_CAPABILITY_KEYS],
  },
  support: {
    slug: "support",
    label: "Support",
    description: "Operasional harian & verifikasi mitra — izin halaman dapat disesuaikan oleh Owner.",
    isSystem: true,
    allowedPages: [
      "executive",
      "lookup",
      "devices",
      "transactions",
      "subscriptions",
      "agencies",
    ],
    allowedCapabilities: ["devices:entitlement", "agencies:approve"],
  },
};

export function sanitizePageList(values: unknown): AdminPageKey[] {
  if (!Array.isArray(values)) return [];
  const valid = new Set<string>(ALL_PAGE_KEYS);
  const out = new Set<AdminPageKey>();
  for (const item of values) {
    const k = String(item ?? "").trim();
    if (valid.has(k)) out.add(k as AdminPageKey);
  }
  return Array.from(out);
}

export function sanitizeCapabilityList(values: unknown): AdminCapabilityKey[] {
  if (!Array.isArray(values)) return [];
  const valid = new Set<string>(ALL_CAPABILITY_KEYS);
  const out = new Set<AdminCapabilityKey>();
  for (const item of values) {
    const k = String(item ?? "").trim();
    if (valid.has(k)) out.add(k as AdminCapabilityKey);
  }
  return Array.from(out);
}

export function normalizeRoleSlug(value: unknown, fallback = "support"): string {
  const s = typeof value === "string" ? value.trim().toLowerCase() : "";
  return ROLE_SLUG_RE.test(s) ? s : fallback;
}

export function canAccessPage(
  subject: { isOwner: boolean; allowedPages: readonly string[] },
  pageKey: AdminPageKey,
): boolean {
  if (subject.isOwner) return true;
  return subject.allowedPages.includes(pageKey);
}

export function hasCapability(
  subject: { isOwner: boolean; allowedCapabilities: readonly string[] },
  capKey: AdminCapabilityKey,
): boolean {
  if (subject.isOwner) return true;
  return subject.allowedCapabilities.includes(capKey);
}

export function firstAllowedHref(subject: {
  isOwner: boolean;
  allowedPages: readonly string[];
}): string {
  if (subject.isOwner) return "/admin";
  for (const page of PAGE_PERMISSIONS) {
    if (subject.allowedPages.includes(page.key)) return page.href;
  }
  return "/admin/account";
}

export function rolesWithPageAccess(
  roles: readonly RoleDefinition[],
  pageKey: AdminPageKey,
): string[] {
  return roles
    .filter((r) => r.slug === "owner" || r.allowedPages.includes(pageKey))
    .map((r) => r.label);
}

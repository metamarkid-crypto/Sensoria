import Link from "next/link";
import { LayoutDashboard } from "lucide-react";
import type { AdminUser } from "@/lib/auth";
import {
  PAGE_PERMISSIONS,
  firstAllowedHref,
  rolesWithPageAccess,
  type AdminPageKey,
  type RoleDefinition,
} from "@/lib/permissions";

/**
 * 403 Akses Ditolak — adopted directly from Admin Template (.forbidden-page /
 * .forbidden-card). Rendered when a role opens an admin URL without the
 * corresponding page permission in `admin_roles.allowed_pages`.
 */
export default function ForbiddenView({
  admin,
  pageKey,
  roles = [],
}: {
  admin: AdminUser;
  pageKey: AdminPageKey;
  roles?: RoleDefinition[];
}) {
  const pageMeta = PAGE_PERMISSIONS.find((p) => p.key === pageKey);
  const allowedRoleLabels = rolesWithPageAccess(roles, pageKey);
  const homeHref = firstAllowedHref(admin);

  return (
    <div className="grid min-h-[min(560px,calc(100vh-110px))] place-items-center py-6">
      <div className="w-full max-w-[460px] rounded-[22px] border border-[var(--card-border)] bg-surface px-7 py-9 text-center shadow-panel">
        <div className="font-display text-[64px] font-bold leading-none tracking-tight text-[var(--red)]">
          403
        </div>
        <h1 className="mt-3 font-display text-xl font-bold text-ink">Akses Ditolak</h1>
        <p className="mt-3 text-[13.5px] leading-relaxed text-ink-2">
          Halaman <strong className="text-ink">{pageMeta?.label ?? pageKey}</strong> hanya dapat
          diakses oleh role{" "}
          <strong className="text-ink">
            {allowedRoleLabels.length > 0 ? allowedRoleLabels.join(", ") : "Owner"}
          </strong>
          . Akun Anda berperan sebagai{" "}
          <strong className="text-primary-strong">{admin.roleLabel}</strong>, sehingga belum
          memiliki izin untuk membuka halaman ini.
        </p>
        <Link href={homeHref} className="btn-primary mt-6 w-full">
          <LayoutDashboard size={17} />
          Kembali ke Halaman Beranda
        </Link>
      </div>
    </div>
  );
}

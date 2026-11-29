import { cache } from "react";
import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/session";
import { LOGIN_PATH } from "@/lib/sessionConstants";
import { getRequestContext } from "@/lib/audit";
import { getRoleBySlug } from "@/lib/roles";
import {
  ALL_CAPABILITY_KEYS,
  ALL_PAGE_KEYS,
  canAccessPage,
  hasCapability,
  normalizeRoleSlug,
  type AdminCapabilityKey,
  type AdminPageKey,
} from "@/lib/permissions";

/**
 * Admin authentication & role-based RBAC for /admin.
 *
 * Sign-in verifies credentials in `admin_users` (`scrypt`) + `dashboard_sessions`
 * (`httpOnly` cookie). Role permissions are resolved from `admin_roles` (with
 * graceful fallback to built-in `owner`/`support` presets if migration 20261128
 * has not been run yet).
 */

export const ADMIN_ROLES = ["owner", "support"] as const;
export type AdminRole = string;

export interface AdminUser {
  email: string;
  /** Role slug from admin_roles (e.g. 'owner', 'support', 'finance'). */
  role: AdminRole;
  roleLabel: string;
  isOwner: boolean;
  allowedPages: AdminPageKey[];
  allowedCapabilities: AdminCapabilityKey[];
  /** True while the account still uses a password set by someone else. */
  mustChangePassword: boolean;
}

export function normalizeAdminRole(value: unknown): AdminRole {
  return normalizeRoleSlug(value, "support");
}

/** Thrown by requireOwner() when a non-Owner attempts an Owner-only mutation. */
export class OwnerRequiredError extends Error {
  constructor() {
    super("Owner role required — this action is restricted to the dashboard Owner.");
    this.name = "OwnerRequiredError";
  }
}

/** Thrown by requirePermission() when the role lacks page or capability access. */
export class PermissionDeniedError extends Error {
  constructor(message = "Akses ditolak — role akun Anda tidak memiliki izin untuk aksi ini.") {
    super(message);
    this.name = "PermissionDeniedError";
  }
}

export function isAuthzError(err: unknown): err is Error {
  return (
    err instanceof Error &&
    (err.name === "OwnerRequiredError" || err.name === "PermissionDeniedError")
  );
}

interface AdminRow {
  email: string;
  role: string | null;
  must_change_password: boolean | null;
}

const findAdmin = cache(async (email: string): Promise<AdminRow | null> => {
  const db = createServiceClient();
  const { data, error } = await db
    .from("admin_users")
    .select("email, role, must_change_password")
    .eq("email", email.trim().toLowerCase())
    .maybeSingle();

  if (error) {
    if (error.code === "42703") {
      console.error(
        "[auth] admin_users has no password columns — run supabase/migrations/20261101_dashboard_password_auth.sql",
      );
    } else {
      console.error("[auth] admin lookup failed:", error.message);
    }
    return null;
  }
  return (data as AdminRow | null) ?? null;
});

async function hydrateAdminUser(row: AdminRow, mustChange: boolean): Promise<AdminUser> {
  const slug = normalizeRoleSlug(row.role ?? "owner", "support");
  const isOwner = slug === "owner";
  if (isOwner) {
    return {
      email: String(row.email),
      role: "owner",
      roleLabel: "Owner",
      isOwner: true,
      allowedPages: [...ALL_PAGE_KEYS],
      allowedCapabilities: [...ALL_CAPABILITY_KEYS],
      mustChangePassword: mustChange,
    };
  }
  const def = await getRoleBySlug(slug);
  return {
    email: String(row.email),
    role: def.slug,
    roleLabel: def.label,
    isOwner: false,
    allowedPages: def.allowedPages,
    allowedCapabilities: def.allowedCapabilities,
    mustChangePassword: mustChange,
  };
}

/**
 * requireAdmin — verifies live session cookie + allowlist + password state.
 */
export async function requireAdmin(): Promise<AdminUser> {
  const session = await getSession("admin");
  if (!session) redirect(`${LOGIN_PATH.admin}?expired=1`);

  const row = await findAdmin(session.email);
  if (!row) redirect(`${LOGIN_PATH.admin}?denied=1`);

  if (row.must_change_password) redirect("/admin/account?force=1");

  return hydrateAdminUser(row, false);
}

/**
 * Page-level RBAC gate used at the top of /admin/(dashboard)/.../page.tsx.
 * Returns { allowed: false, admin } instead of crashing so the caller renders
 * the 403 ForbiddenView cleanly.
 */
export async function gateAdminPage(
  pageKey: AdminPageKey,
): Promise<{ allowed: boolean; admin: AdminUser }> {
  const admin = await requireAdmin();
  return { allowed: canAccessPage(admin, pageKey), admin };
}

/**
 * Non-redirecting variant for route handlers / server actions.
 */
export async function getAdminOrNull(
  opts: { allowMustChangePassword?: boolean } = {},
): Promise<AdminUser | null> {
  const session = await getSession("admin");
  if (!session) return null;

  const row = await findAdmin(session.email);
  if (!row) return null;
  const mustChange = row.must_change_password === true;
  if (mustChange && !opts.allowMustChangePassword) return null;

  return hydrateAdminUser(row, mustChange);
}

/**
 * Server action / route handler RBAC check for page access + optional capability.
 */
export async function requirePermission(
  pageKey: AdminPageKey,
  capabilityKey?: AdminCapabilityKey,
): Promise<AdminUser> {
  const admin = await getAdminOrNull({ allowMustChangePassword: true });
  if (!admin) redirect(`${LOGIN_PATH.admin}?expired=1`);
  if (admin.mustChangePassword) redirect("/admin/account?force=1");

  if (!canAccessPage(admin, pageKey)) {
    throw new PermissionDeniedError(
      `Role "${admin.roleLabel}" tidak memiliki akses ke halaman ${pageKey}.`,
    );
  }
  if (capabilityKey && !hasCapability(admin, capabilityKey)) {
    throw new PermissionDeniedError(
      `Role "${admin.roleLabel}" tidak memiliki izin (${capabilityKey}).`,
    );
  }
  return admin;
}

/**
 * Strictly Owner-only gate (team & RBAC management, emergency location, owner transfer).
 */
export async function requireOwner(): Promise<AdminUser & { isOwner: true }> {
  const admin = await getAdminOrNull({ allowMustChangePassword: true });
  if (!admin) redirect(`${LOGIN_PATH.admin}?expired=1`);
  if (admin.mustChangePassword) redirect("/admin/account?force=1");
  if (!admin.isOwner) throw new OwnerRequiredError();
  return admin as AdminUser & { isOwner: true };
}

export async function getLoginClientIp(): Promise<string> {
  const { ip } = await getRequestContext();
  return ip ?? "unknown";
}

export async function getLoginUserAgent(): Promise<string | null> {
  const { userAgent } = await getRequestContext();
  return userAgent;
}

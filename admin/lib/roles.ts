import { cache } from "react";
import { createServiceClient } from "@/lib/supabase/server";
import {
  ALL_CAPABILITY_KEYS,
  ALL_PAGE_KEYS,
  SYSTEM_ROLE_DEFAULTS,
  normalizeRoleSlug,
  sanitizeCapabilityList,
  sanitizePageList,
  type RoleDefinition,
} from "@/lib/permissions";

interface RoleRow {
  slug: string;
  label: string;
  description: string | null;
  is_system: boolean | null;
  allowed_pages: string[] | null;
  allowed_capabilities: string[] | null;
}

function mapRoleRow(row: RoleRow): RoleDefinition {
  const slug = normalizeRoleSlug(row.slug, "support");
  if (slug === "owner") {
    return {
      slug: "owner",
      label: row.label || "Owner",
      description: row.description ?? SYSTEM_ROLE_DEFAULTS.owner.description,
      isSystem: true,
      allowedPages: [...ALL_PAGE_KEYS],
      allowedCapabilities: [...ALL_CAPABILITY_KEYS],
    };
  }
  return {
    slug,
    label: String(row.label || slug),
    description: row.description ?? null,
    isSystem: row.is_system === true || slug === "support",
    allowedPages: sanitizePageList(row.allowed_pages),
    allowedCapabilities: sanitizeCapabilityList(row.allowed_capabilities),
  };
}

function isMissingRolesTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /admin_roles/i.test(error.message ?? "")
  );
}

export const listAdminRoles = cache(async (): Promise<{
  roles: RoleDefinition[];
  migrated: boolean;
  error?: string;
}> => {
  const db = createServiceClient();
  const { data, error } = await db
    .from("admin_roles")
    .select("slug, label, description, is_system, allowed_pages, allowed_capabilities")
    .order("is_system", { ascending: false })
    .order("created_at", { ascending: true });

  if (error) {
    if (isMissingRolesTableError(error)) {
      return {
        roles: [SYSTEM_ROLE_DEFAULTS.owner, SYSTEM_ROLE_DEFAULTS.support],
        migrated: false,
      };
    }
    return {
      roles: [SYSTEM_ROLE_DEFAULTS.owner, SYSTEM_ROLE_DEFAULTS.support],
      migrated: true,
      error: error.message,
    };
  }

  const mapped = ((data ?? []) as RoleRow[]).map(mapRoleRow);
  const hasOwner = mapped.some((r) => r.slug === "owner");
  const hasSupport = mapped.some((r) => r.slug === "support");
  if (!hasOwner) mapped.unshift(SYSTEM_ROLE_DEFAULTS.owner);
  if (!hasSupport) mapped.push(SYSTEM_ROLE_DEFAULTS.support);

  return { roles: mapped, migrated: true };
});

export const getRoleBySlug = cache(async (slugInput: string): Promise<RoleDefinition> => {
  const slug = normalizeRoleSlug(slugInput, "support");
  if (slug === "owner") return SYSTEM_ROLE_DEFAULTS.owner;

  const db = createServiceClient();
  const { data, error } = await db
    .from("admin_roles")
    .select("slug, label, description, is_system, allowed_pages, allowed_capabilities")
    .eq("slug", slug)
    .maybeSingle();

  if (error || !data) {
    if (slug === "support") return SYSTEM_ROLE_DEFAULTS.support;
    return {
      slug,
      label: slug.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      description: null,
      isSystem: false,
      allowedPages: [],
      allowedCapabilities: [],
    };
  }
  return mapRoleRow(data as RoleRow);
});

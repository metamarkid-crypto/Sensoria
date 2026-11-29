"use server";

import { revalidatePath } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import {
  getAdminOrNull,
  requireOwner,
  normalizeAdminRole,
  isAuthzError,
  type AdminRole,
} from "@/lib/auth";
import { canAccessPage } from "@/lib/permissions";
import {
  ROLE_SLUG_RE,
  sanitizeCapabilityList,
  sanitizePageList,
} from "@/lib/permissions";
import { listAdminRoles } from "@/lib/roles";
import { hashPassword, passwordProblem, passwordProblemMessage } from "@/lib/password";
import { revokeSessions } from "@/lib/session";
import { writeAudit } from "@/lib/audit";
import { rangePage } from "@/lib/paging";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface TeamMember {
  email: string;
  role: AdminRole;
  createdAt: string;
  lastSignInAt: string | null;
  hasPassword: boolean;
  mustChangePassword: boolean;
}

export async function getTeam({
  page = 1,
  pageSize = 10,
}: { page?: number; pageSize?: number } = {}): Promise<{
  members: TeamMember[];
  total: number;
  page: number;
  pageSize: number;
  error?: string;
}> {
  const admin = await getAdminOrNull();
  if (!admin || !canAccessPage(admin, "team")) {
    return { members: [], total: 0, page, pageSize, error: "Unauthorized" };
  }

  const db = createServiceClient();

  let paged: {
    rows: Array<{
      email: string;
      role: string | null;
      created_at: string;
      last_login_at: string | null;
      password_hash: string | null;
      must_change_password: boolean | null;
    }>;
    total: number;
    page: number;
  };
  try {
    paged = await rangePage({
      page,
      pageSize,
      fetchRange: (lo, hi) =>
        db
          .from("admin_users")
          .select(
            "email, role, created_at, last_login_at, password_hash, must_change_password",
            { count: "exact" },
          )
          .order("created_at", { ascending: true })
          .range(lo, hi),
      countRows: async () => {
        const { count, error } = await db
          .from("admin_users")
          .select("email", { count: "exact", head: true });
        if (error) throw error;
        return count ?? 0;
      },
    });
  } catch (err) {
    return {
      members: [],
      total: 0,
      page,
      pageSize,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  return {
    total: paged.total,
    page: paged.page,
    pageSize,
    members: (paged.rows ?? []).map((r) => ({
      email: String(r.email),
      role: normalizeAdminRole(r.role),
      createdAt: String(r.created_at),
      lastSignInAt: r.last_login_at ? String(r.last_login_at) : null,
      hasPassword: Boolean(r.password_hash),
      mustChangePassword: r.must_change_password === true,
    })),
  };
}

export async function inviteAdminAction(
  email: string,
  role: AdminRole,
  password: string,
): Promise<{ ok: boolean; message: string }> {
  try {
    const actor = await requireOwner();

    const normalized = email.trim().toLowerCase();
    if (!EMAIL_RE.test(normalized)) {
      return { ok: false, message: "Format email tidak valid." };
    }
    const roleSlug = normalizeAdminRole(role);
    if (!ROLE_SLUG_RE.test(roleSlug) || roleSlug !== String(role).trim().toLowerCase()) {
      return { ok: false, message: "Role tidak dikenali." };
    }

    const { roles } = await listAdminRoles();
    if (!roles.some((r) => r.slug === roleSlug)) {
      return { ok: false, message: `Role "${roleSlug}" tidak ditemukan.` };
    }

    const problem = passwordProblem(password);
    if (problem) return { ok: false, message: passwordProblemMessage(problem) };

    const db = createServiceClient();
    const { data: existing } = await db
      .from("admin_users")
      .select("email")
      .eq("email", normalized)
      .maybeSingle();

    const now = new Date().toISOString();
    const hash = await hashPassword(password);

    if (existing) {
      const { error } = await db
        .from("admin_users")
        .update({
          password_hash: hash,
          password_updated_at: now,
          must_change_password: true,
          updated_at: now,
        })
        .eq("email", normalized);
      if (error) return { ok: false, message: error.message };

      await revokeSessions("admin", normalized);

      revalidatePath("/admin/team");
      await writeAudit({
        action: "password_set",
        scope: "team",
        description: `Password reset for admin ${normalized}`,
        actorEmail: actor.email,
        metadata: { target_email: normalized },
      });
      return {
        ok: true,
        message: `Password untuk ${normalized} direset dan sesi aktif dicabut.`,
      };
    }

    const { error: insertError } = await db.from("admin_users").insert({
      email: normalized,
      role: roleSlug,
      password_hash: hash,
      password_updated_at: now,
      must_change_password: true,
    });
    if (insertError) return { ok: false, message: insertError.message };

    revalidatePath("/admin/team");
    await writeAudit({
      action: "team_invite",
      scope: "team",
      description: `${normalized} added as ${roleSlug}`,
      actorEmail: actor.email,
      metadata: { invited_email: normalized, role: roleSlug },
    });
    return {
      ok: true,
      message: `${normalized} ditambahkan dengan role ${roleSlug}. Mereka wajib mengganti sandi saat login pertama.`,
    };
  } catch (err) {
    if (isAuthzError(err)) return { ok: false, message: err.message };
    return { ok: false, message: "Gagal menyimpan admin — periksa log server." };
  }
}

export async function changeRoleAction(
  email: string,
  newRole: AdminRole,
): Promise<{ ok: boolean; message: string }> {
  try {
    const actor = await requireOwner();
    const normalized = email.trim().toLowerCase();
    const targetRole = normalizeAdminRole(newRole);

    const { roles } = await listAdminRoles();
    if (!roles.some((r) => r.slug === targetRole)) {
      return { ok: false, message: `Role "${targetRole}" tidak tersedia.` };
    }

    const db = createServiceClient();
    const { data: target } = await db
      .from("admin_users")
      .select("email, role")
      .eq("email", normalized)
      .maybeSingle();
    if (!target) return { ok: false, message: "Admin tidak ditemukan." };

    const currentRole = normalizeAdminRole(target.role);
    if (currentRole === targetRole) {
      return { ok: false, message: `${normalized} sudah memakai role ${targetRole}.` };
    }

    if (currentRole === "owner" && actor.email.toLowerCase() === normalized) {
      return { ok: false, message: "Anda satu-satunya Owner — alihkan kepemilikan ke admin lain dulu." };
    }

    const now = new Date().toISOString();
    if (targetRole === "owner") {
      const { error: demoteErr } = await db
        .from("admin_users")
        .update({ role: "support", updated_at: now })
        .eq("email", actor.email.toLowerCase());
      if (demoteErr) return { ok: false, message: demoteErr.message };

      const { error: promoteErr } = await db
        .from("admin_users")
        .update({ role: "owner", updated_at: now })
        .eq("email", normalized);
      if (promoteErr) {
        await db
          .from("admin_users")
          .update({ role: "owner", updated_at: new Date().toISOString() })
          .eq("email", actor.email.toLowerCase());
        return { ok: false, message: promoteErr.message };
      }
    } else {
      const { error } = await db
        .from("admin_users")
        .update({ role: targetRole, updated_at: now })
        .eq("email", normalized);
      if (error) return { ok: false, message: error.message };
    }

    revalidatePath("/admin/team");
    revalidatePath("/admin", "layout");
    await writeAudit({
      action: "team_role_change",
      scope: "team",
      description: `${normalized}: ${currentRole} → ${targetRole}`,
      actorEmail: actor.email,
      metadata: { target_email: normalized, from_role: currentRole, to_role: targetRole },
    });
    return { ok: true, message: `Role ${normalized} diubah ke ${targetRole}.` };
  } catch (err) {
    if (isAuthzError(err)) return { ok: false, message: err.message };
    return { ok: false, message: "Gagal mengubah role — periksa log server." };
  }
}

export async function removeAdminAction(email: string): Promise<{ ok: boolean; message: string }> {
  try {
    const actor = await requireOwner();
    const normalized = email.trim().toLowerCase();

    if (actor.email.toLowerCase() === normalized) {
      return { ok: false, message: "Tidak dapat menghapus akun sendiri." };
    }

    const db = createServiceClient();
    const { data: target } = await db
      .from("admin_users")
      .select("role")
      .eq("email", normalized)
      .maybeSingle();
    if (!target) return { ok: false, message: "Admin tidak ditemukan." };

    const { error: deleteError } = await db
      .from("admin_users")
      .delete()
      .eq("email", normalized);
    if (deleteError) return { ok: false, message: deleteError.message };

    await revokeSessions("admin", normalized);

    revalidatePath("/admin/team");
    await writeAudit({
      action: "team_remove",
      scope: "team",
      description: `${normalized} removed from the admin team`,
      actorEmail: actor.email,
      metadata: { removed_email: normalized, was_role: normalizeAdminRole(target.role) },
    });
    return { ok: true, message: `Akses admin ${normalized} dihapus dan seluruh sesi dicabut.` };
  } catch (err) {
    if (isAuthzError(err)) return { ok: false, message: err.message };
    return { ok: false, message: "Penghapusan gagal — periksa log server." };
  }
}

/* ──────────────────────── RBAC Role CRUD (Owner-only) ─────────────────────── */

export async function upsertRoleAction(input: {
  slug: string;
  label: string;
  description: string | null;
  allowedPages: string[];
  allowedCapabilities: string[];
  mode: "create" | "edit";
}): Promise<{ ok: boolean; message: string }> {
  try {
    const actor = await requireOwner();

    const slug = input.slug.trim().toLowerCase();
    if (!ROLE_SLUG_RE.test(slug)) {
      return {
        ok: false,
        message: "Slug role harus diawali huruf dan hanya berisi huruf kecil, angka, '-', atau '_' (2–32 karakter).",
      };
    }
    if (slug === "owner") {
      return { ok: false, message: "Role 'owner' adalah role sistem penuh dan tidak dapat dibatasi." };
    }
    const label = input.label.trim().slice(0, 48);
    if (label.length < 2) {
      return { ok: false, message: "Nama tampilan role minimal 2 karakter." };
    }

    const allowedPages = sanitizePageList(input.allowedPages);
    const allowedCapabilities = sanitizeCapabilityList(input.allowedCapabilities);
    const description = input.description?.trim().slice(0, 200) || null;
    const now = new Date().toISOString();

    const db = createServiceClient();
    if (input.mode === "create") {
      const { data: exists, error: chkErr } = await db
        .from("admin_roles")
        .select("slug")
        .eq("slug", slug)
        .maybeSingle();
      if (chkErr) {
        return {
          ok: false,
          message:
            chkErr.code === "42P01" || chkErr.code === "PGRST205"
              ? "Tabel admin_roles belum dimigrasi — jalankan SQL migration 20261128 terlebih dahulu."
              : chkErr.message,
        };
      }
      if (exists) {
        return { ok: false, message: `Role "${slug}" sudah ada.` };
      }

      const { error } = await db.from("admin_roles").insert({
        slug,
        label,
        description,
        is_system: false,
        allowed_pages: allowedPages,
        allowed_capabilities: allowedCapabilities,
        created_at: now,
        updated_at: now,
      });
      if (error) return { ok: false, message: error.message };
    } else {
      const { error } = await db
        .from("admin_roles")
        .update({
          label,
          description,
          allowed_pages: allowedPages,
          allowed_capabilities: allowedCapabilities,
          updated_at: now,
        })
        .eq("slug", slug);
      if (error) {
        return {
          ok: false,
          message:
            error.code === "42P01" || error.code === "PGRST205"
              ? "Tabel admin_roles belum dimigrasi — jalankan SQL migration 20261128 terlebih dahulu."
              : error.message,
        };
      }
    }

    revalidatePath("/admin/team");
    revalidatePath("/admin", "layout");
    await writeAudit({
      action: "role_upsert",
      scope: "team",
      description: `Role ${slug} (${label}) ${input.mode === "create" ? "created" : "updated"} — ${allowedPages.length} pages, ${allowedCapabilities.length} capabilities`,
      actorEmail: actor.email,
      metadata: { slug, label, allowed_pages: allowedPages, allowed_capabilities: allowedCapabilities },
    });
    return {
      ok: true,
      message: `Role "${label}" (${slug}) berhasil disimpan dan langsung aktif.`,
    };
  } catch (err) {
    if (isAuthzError(err)) return { ok: false, message: err.message };
    return { ok: false, message: "Gagal menyimpan role RBAC — periksa log server." };
  }
}

export async function deleteRoleAction(slugInput: string): Promise<{ ok: boolean; message: string }> {
  try {
    const actor = await requireOwner();
    const slug = slugInput.trim().toLowerCase();
    if (slug === "owner" || slug === "support") {
      return { ok: false, message: "Role sistem bawaan (owner/support) tidak boleh dihapus." };
    }

    const db = createServiceClient();
    const { count, error: countErr } = await db
      .from("admin_users")
      .select("email", { count: "exact", head: true })
      .eq("role", slug);
    if (countErr) return { ok: false, message: countErr.message };
    if ((count ?? 0) > 0) {
      return {
        ok: false,
        message: `Role "${slug}" masih dipakai oleh ${count} admin — pindahkan mereka ke role lain dulu.`,
      };
    }

    const { error } = await db
      .from("admin_roles")
      .delete()
      .eq("slug", slug)
      .eq("is_system", false);
    if (error) return { ok: false, message: error.message };

    revalidatePath("/admin/team");
    revalidatePath("/admin", "layout");
    await writeAudit({
      action: "role_delete",
      scope: "team",
      description: `Custom role ${slug} deleted`,
      actorEmail: actor.email,
      metadata: { slug },
    });
    return { ok: true, message: `Role "${slug}" berhasil dihapus.` };
  } catch (err) {
    if (isAuthzError(err)) return { ok: false, message: err.message };
    return { ok: false, message: "Gagal menghapus role — periksa log server." };
  }
}

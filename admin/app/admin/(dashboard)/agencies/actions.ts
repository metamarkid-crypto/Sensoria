"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requirePermission, isAuthzError } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { hashPassword, passwordProblem, passwordProblemMessage } from "@/lib/password";
import { revokeSessions } from "@/lib/session";
import { writeAudit } from "@/lib/audit";
import { getEligibleCommissions, num } from "@/lib/agencies";
import { generateTempPassword, validateApprovalTerms } from "@/lib/agencyApproval";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(path: string, code: string): never {
  redirect(`${path}?err=${encodeURIComponent(code)}`);
}

function done(path: string, code: string): never {
  revalidatePath("/admin/agencies");
  revalidatePath(path);
  redirect(`${path}?ok=${encodeURIComponent(code)}`);
}

function optionalNumber(raw: FormDataEntryValue | null): number | null {
  const s = String(raw ?? "").trim();
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function bool(raw: FormDataEntryValue | null): boolean {
  const s = String(raw ?? "").trim().toLowerCase();
  return s === "on" || s === "true" || s === "1";
}

function str(raw: FormDataEntryValue | null): string {
  return String(raw ?? "").trim();
}

function enforceNumber(raw: FormDataEntryValue | null, min: number, max: number): number | null {
  const n = optionalNumber(raw);
  if (n == null || n < min || n > max) return null;
  return n;
}

const SUPPORTED_CURRENCIES = new Set(["IDR", "MYR", "SGD", "BND", "USD"]);

function parseCurrency(raw: FormDataEntryValue | string | null | undefined): "IDR" | "MYR" | "SGD" | "BND" | "USD" {
  const c = String(raw ?? "").trim().toUpperCase();
  return SUPPORTED_CURRENCIES.has(c) ? (c as "IDR" | "MYR" | "SGD" | "BND" | "USD") : "IDR";
}

/* ───────────────────── public application review (RBAC approve) ──────────── */

export async function approveApplicationAction(input: {
  applicationId: string;
  currency?: "IDR" | "MYR" | "SGD" | "BND" | "USD";
  commissionKind: "percent" | "amount";
  commissionValue: number;
  renewalCommissionEnabled?: boolean;
  renewalCommissionKind?: "percent" | "amount";
  renewalCommissionValue?: number;
  commissionHoldDays: number;
  minPayout: number;
  discountEnabled: boolean;
  discountKind: "percent" | "amount";
  discountValue: number;
  discountMax: number | null;
  password?: string;
}): Promise<{
  ok: boolean;
  message: string;
  agencyId?: string;
  agencyName?: string;
  contactName?: string | null;
  contactPhone?: string | null;
  email?: string;
  referralCode?: string;
  tempPassword?: string;
}> {
  try {
    const actor = await requirePermission("agencies", "agencies:approve");
    if (!UUID_RE.test(input.applicationId)) {
      return { ok: false, message: "ID pengajuan tidak valid." };
    }

    const validated = validateApprovalTerms(input);
    if (!validated.ok) return { ok: false, message: validated.message };
    const t = validated.terms;

    const customPw = (input.password ?? "").trim();
    const tempPassword = customPw || generateTempPassword();
    if (customPw) {
      const prob = passwordProblem(customPw);
      if (prob) return { ok: false, message: passwordProblemMessage(prob) };
    }
    const passwordHash = await hashPassword(tempPassword);

    const db = createServiceClient();
    const { data: app, error: fetchErr } = await db
      .from("agency_applications")
      .select("*")
      .eq("id", input.applicationId)
      .maybeSingle();

    if (fetchErr) return { ok: false, message: fetchErr.message };
    if (!app) return { ok: false, message: "Pengajuan tidak ditemukan." };
    if (app.status !== "pending") {
      return { ok: false, message: `Pengajuan ini sudah berstatus "${app.status}".` };
    }

    const email = String(app.contact_email).trim().toLowerCase();
    const { data: existingUser } = await db
      .from("agency_users")
      .select("agency_id")
      .eq("email", email)
      .maybeSingle();
    if (existingUser) {
      return { ok: false, message: `Email ${email} sudah terdaftar pada agency lain.` };
    }

    const now = new Date().toISOString();
    const baseAgencyInsert = {
      name: app.name,
      kind: app.kind,
      contact_name: app.contact_name,
      contact_email: email,
      contact_phone: app.contact_phone,
      city: app.city,
      commission_kind: t.commissionKind,
      commission_value: t.commissionValue,
      commission_hold_days: t.commissionHoldDays,
      min_payout: t.minPayout,
      discount_enabled: t.discountEnabled,
      discount_kind: t.discountKind,
      discount_value: t.discountValue,
      discount_max: t.discountMax,
      note: [app.estimated_reach ? `Estimasi: ${app.estimated_reach}` : "", app.notes ?? ""]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 500) || null,
      created_by_email: actor.email,
    };

    let { data: inserted, error: insertErr } = await db
      .from("agencies")
      .insert({
        ...baseAgencyInsert,
        currency: t.currency,
        renewal_commission_enabled: t.renewalCommissionEnabled,
        renewal_commission_kind: t.renewalCommissionKind,
        renewal_commission_value: t.renewalCommissionValue,
      })
      .select("id, name")
      .maybeSingle();

    if (insertErr && insertErr.code === "42703") {
      ({ data: inserted, error: insertErr } = await db
        .from("agencies")
        .insert(baseAgencyInsert)
        .select("id, name")
        .maybeSingle());
    }

    if (insertErr || !inserted) {
      return {
        ok: false,
        message:
          insertErr?.code === "23505"
            ? "Email atau agency ini sudah pernah didaftarkan."
            : insertErr?.message || "Gagal membuat akun agency.",
      };
    }

    const { data: codeRow } = await db
      .from("discount_codes")
      .select("code")
      .eq("agency_id", inserted.id)
      .maybeSingle();

    const { error: memberErr } = await db.from("agency_users").insert({
      email,
      agency_id: inserted.id,
      role: "owner",
      password_hash: passwordHash,
      password_updated_at: now,
      must_change_password: true,
    });
    if (memberErr) {
      // Roll back clean if agency_users insert fails
      await db.from("agencies").delete().eq("id", inserted.id);
      return { ok: false, message: `Gagal membuat login partner: ${memberErr.message}` };
    }

    const { error: appUpdErr } = await db
      .from("agency_applications")
      .update({
        status: "approved",
        approved_agency_id: inserted.id,
        reviewed_by_email: actor.email,
        reviewed_at: now,
        updated_at: now,
      })
      .eq("id", input.applicationId)
      .eq("status", "pending");

    if (appUpdErr) {
      return { ok: false, message: `Agency dibuat, tapi gagal update status aplikasi: ${appUpdErr.message}` };
    }

    await writeAudit({
      action: "agency_application_approve",
      scope: "agencies",
      description: `Application "${inserted.name}" (${email}) approved by ${actor.email} — code ${codeRow?.code ?? "pending"}`,
      actorEmail: actor.email,
      metadata: {
        application_id: input.applicationId,
        agency_id: inserted.id,
        contact_email: email,
        code: codeRow?.code ?? null,
      },
    });

    revalidatePath("/admin/agencies");
    return {
      ok: true,
      message: `${inserted.name} resmi disetujui! Bagikan kredensial berikut kepada mitra.`,
      agencyId: inserted.id,
      agencyName: inserted.name,
      contactName: app.contact_name ?? null,
      contactPhone: app.contact_phone ?? null,
      email,
      referralCode: codeRow?.code ?? "AGT-...",
      tempPassword,
    };
  } catch (err) {
    if (isAuthzError(err)) return { ok: false, message: err.message };
    return { ok: false, message: "Persetujuan gagal tak terduga — periksa log server." };
  }
}

export async function rejectApplicationAction(input: {
  applicationId: string;
  reason: string;
}): Promise<{ ok: boolean; message: string }> {
  try {
    const actor = await requirePermission("agencies", "agencies:approve");
    if (!UUID_RE.test(input.applicationId)) {
      return { ok: false, message: "ID pengajuan tidak valid." };
    }
    const reason = input.reason.trim().slice(0, 300);
    if (reason.length < 3) {
      return { ok: false, message: "Tuliskan alasan penolakan singkat (minimal 3 karakter)." };
    }

    const db = createServiceClient();
    const now = new Date().toISOString();
    const { data, error } = await db
      .from("agency_applications")
      .update({
        status: "rejected",
        rejection_reason: reason,
        reviewed_by_email: actor.email,
        reviewed_at: now,
        updated_at: now,
      })
      .eq("id", input.applicationId)
      .eq("status", "pending")
      .select("id, name, contact_email")
      .maybeSingle();

    if (error) return { ok: false, message: error.message };
    if (!data) return { ok: false, message: "Pengajuan tidak ditemukan atau sudah ditinjau." };

    await writeAudit({
      action: "agency_application_reject",
      scope: "agencies",
      description: `Application "${data.name}" (${data.contact_email}) rejected — reason: ${reason}`,
      actorEmail: actor.email,
      metadata: { application_id: input.applicationId, reason },
    });

    revalidatePath("/admin/agencies");
    return { ok: true, message: `Pengajuan dari ${data.name} ditolak.` };
  } catch (err) {
    if (isAuthzError(err)) return { ok: false, message: err.message };
    return { ok: false, message: "Gagal menolak pengajuan — periksa log server." };
  }
}

/* ────────────────────────────── create manually ─────────────────────────── */

export async function createAgencyAction(formData: FormData): Promise<void> {
  const path = "/admin/agencies";
  try {
    const actor = await requirePermission("agencies", "agencies:payout");

    const name = str(formData.get("name"));
    const email = str(formData.get("contact_email")).toLowerCase();
    const kind = str(formData.get("kind")) || "school";
    if (name.length < 2) fail(path, "name");
    if (!EMAIL_RE.test(email)) fail(path, "email");

    const password = str(formData.get("password"));
    if (passwordProblem(password)) fail(path, "password");
    const passwordHash = await hashPassword(password);

    const currency = parseCurrency(formData.get("currency"));
    const commissionKind = str(formData.get("commission_kind")) === "amount" ? "amount" : "percent";
    const commissionValue =
      enforceNumber(formData.get("commission_value"), 0.01, commissionKind === "percent" ? 100 : 100_000_000) ?? 10;
    const renewalEnabled = formData.has("renewal_commission_enabled")
      ? bool(formData.get("renewal_commission_enabled"))
      : true;
    const renewalKind = str(formData.get("renewal_commission_kind")) === "amount" ? "amount" : "percent";
    const renewalValue =
      enforceNumber(formData.get("renewal_commission_value"), 0, renewalKind === "percent" ? 100 : 100_000_000) ?? 5;
    const discountKind = str(formData.get("discount_kind")) === "amount" ? "amount" : "percent";
    const discountValue =
      enforceNumber(formData.get("discount_value"), 0.01, discountKind === "percent" ? 100 : 100_000_000) ?? 10;

    const holdDays = enforceNumber(formData.get("commission_hold_days"), 0, 90) ?? 7;
    const maxReferrals = optionalNumber(formData.get("max_referrals"));
    const discountEnabled = bool(formData.get("discount_enabled"));

    const db = createServiceClient();

    const { data: existingMember } = await db
      .from("agency_users")
      .select("agency_id")
      .eq("email", email)
      .maybeSingle();
    if (existingMember) fail(path, "duplicate");

    const basePayload = {
      name,
      kind: ["school", "therapist", "clinic", "other"].includes(kind) ? kind : "school",
      contact_name: str(formData.get("contact_name")) || null,
      contact_email: email,
      contact_phone: str(formData.get("contact_phone")) || null,
      city: str(formData.get("city")) || null,
      commission_kind: commissionKind,
      commission_value: commissionValue,
      commission_hold_days: holdDays,
      discount_enabled: discountEnabled,
      discount_kind: discountKind,
      discount_value: discountValue,
      discount_max: optionalNumber(formData.get("discount_max")),
      max_referrals: maxReferrals && maxReferrals > 0 ? Math.floor(maxReferrals) : null,
      min_device_age_hours: enforceNumber(formData.get("min_device_age_hours"), 0, 720) ?? 0,
      daily_review_threshold: enforceNumber(formData.get("daily_review_threshold"), 1, 1000) ?? 5,
      commission_slots_packs: bool(formData.get("commission_slots_packs")),
      note: str(formData.get("note")) || null,
      created_by_email: actor.email,
    };

    let { data: inserted, error } = await db
      .from("agencies")
      .insert({
        ...basePayload,
        currency,
        renewal_commission_enabled: renewalEnabled,
        renewal_commission_kind: renewalKind,
        renewal_commission_value: renewalValue,
      })
      .select("id, name")
      .maybeSingle();

    if (error && error.code === "42703") {
      ({ data: inserted, error } = await db
        .from("agencies")
        .insert(basePayload)
        .select("id, name")
        .maybeSingle());
    }

    if (error || !inserted) {
      fail(path, error?.code === "23505" ? "duplicate" : "insert");
    }

    const { error: memberError } = await db.from("agency_users").upsert(
      {
        email,
        agency_id: inserted.id,
        role: "owner",
        password_hash: passwordHash,
        password_updated_at: new Date().toISOString(),
        must_change_password: true,
      },
      { onConflict: "email" },
    );
    if (memberError) {
      await writeAudit({
        action: "agency_create",
        scope: "agencies",
        description: `Agency ${inserted.name} created, but the dashboard login could not be linked`,
        actorEmail: actor.email,
        metadata: { agency_id: inserted.id, error: memberError.message },
      });
      redirect(`/admin/agencies/${inserted.id}?err=member`);
    }

    await writeAudit({
      action: "agency_create",
      scope: "agencies",
      description: `Agency ${inserted.name} created (first: ${commissionKind} ${commissionValue}, renewal: ${renewalEnabled ? `${renewalKind} ${renewalValue}` : "off"}, discount ${discountEnabled ? "on" : "off"})`,
      actorEmail: actor.email,
      metadata: { agency_id: inserted.id, contact_email: email, currency },
    });

    revalidatePath("/admin/agencies");
    redirect(`/admin/agencies/${inserted.id}?ok=created`);
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}

/* ────────────────────────────── update terms ───────────────────────────── */

export async function updateAgencyAction(formData: FormData): Promise<void> {
  const id = str(formData.get("agency_id"));
  const path = `/admin/agencies/${id}`;
  try {
    const actor = await requirePermission("agencies", "agencies:payout");
    if (!UUID_RE.test(id)) fail("/admin/agencies", "id");

    const currency = parseCurrency(formData.get("currency"));
    const commissionKind = str(formData.get("commission_kind")) === "amount" ? "amount" : "percent";
    const commissionValue =
      enforceNumber(formData.get("commission_value"), 0.01, commissionKind === "percent" ? 100 : 100_000_000) ?? null;
    const renewalEnabled = bool(formData.get("renewal_commission_enabled"));
    const renewalKind = str(formData.get("renewal_commission_kind")) === "amount" ? "amount" : "percent";
    const renewalValue =
      enforceNumber(formData.get("renewal_commission_value"), 0, renewalKind === "percent" ? 100 : 100_000_000) ?? 5;
    const discountKind = str(formData.get("discount_kind")) === "amount" ? "amount" : "percent";
    const discountValue =
      enforceNumber(formData.get("discount_value"), 0.01, discountKind === "percent" ? 100 : 100_000_000) ?? null;
    if (commissionValue == null || discountValue == null) fail(path, "value");

    const db = createServiceClient();
    const baseUpdate = {
      contact_name: str(formData.get("contact_name")) || null,
      contact_phone: str(formData.get("contact_phone")) || null,
      city: str(formData.get("city")) || null,
      commission_kind: commissionKind,
      commission_value: commissionValue,
      commission_hold_days: enforceNumber(formData.get("commission_hold_days"), 0, 90) ?? 7,
      min_payout: optionalNumber(formData.get("min_payout")) ?? 0,
      max_referrals: (() => {
        const n = optionalNumber(formData.get("max_referrals"));
        return n && n > 0 ? Math.floor(n) : null;
      })(),
      discount_enabled: bool(formData.get("discount_enabled")),
      discount_kind: discountKind,
      discount_value: discountValue,
      discount_max: optionalNumber(formData.get("discount_max")),
      min_device_age_hours: enforceNumber(formData.get("min_device_age_hours"), 0, 720) ?? 0,
      daily_review_threshold: enforceNumber(formData.get("daily_review_threshold"), 1, 1000) ?? 5,
      commission_slots_packs: bool(formData.get("commission_slots_packs")),
      note: str(formData.get("note")) || null,
      updated_at: new Date().toISOString(),
    };

    let { error } = await db
      .from("agencies")
      .update({
        ...baseUpdate,
        currency,
        renewal_commission_enabled: renewalEnabled,
        renewal_commission_kind: renewalKind,
        renewal_commission_value: renewalValue,
      })
      .eq("id", id);

    if (error && error.code === "42703") {
      ({ error } = await db.from("agencies").update(baseUpdate).eq("id", id));
    }
    if (error) fail(path, "update");

    await writeAudit({
      action: "agency_update",
      scope: "agencies",
      description: `Agency ${id} terms updated (first: ${commissionKind} ${commissionValue}, renewal: ${renewalEnabled ? `${renewalKind} ${renewalValue}` : "off"}, discount ${bool(formData.get("discount_enabled")) ? "on" : "off"})`,
      actorEmail: actor.email,
      metadata: { agency_id: id, currency },
    });
    done(path, "updated");
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}

export async function toggleDiscountAction(formData: FormData): Promise<void> {
  const id = str(formData.get("agency_id"));
  const path = `/admin/agencies/${id}`;
  try {
    const actor = await requirePermission("agencies", "agencies:payout");
    const enabled = bool(formData.get("enabled"));

    const db = createServiceClient();
    const { data: current } = await db.from("agencies").select("discount_enabled, name").eq("id", id).maybeSingle();
    if (!current) fail("/admin/agencies", "missing");

    const { error } = await db
      .from("agencies")
      .update({ discount_enabled: enabled, updated_at: new Date().toISOString() })
      .eq("id", id);
    if (error) fail(path, "update");

    await writeAudit({
      action: "agency_update",
      scope: "agencies",
      description: `Discount ${enabled ? "enabled" : "disabled"} for agency ${current.name}`,
      actorEmail: actor.email,
      metadata: { agency_id: id, discount_enabled: enabled },
    });
    done(path, enabled ? "discount_on" : "discount_off");
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}

export async function setStatusAction(formData: FormData): Promise<void> {
  const id = str(formData.get("agency_id"));
  const path = `/admin/agencies/${id}`;
  try {
    const actor = await requirePermission("agencies", "agencies:payout");
    const status = str(formData.get("status"));
    if (!["active", "paused", "terminated"].includes(status)) fail(path, "status");

    const db = createServiceClient();
    const { data: current } = await db.from("agencies").select("name").eq("id", id).maybeSingle();
    if (!current) fail("/admin/agencies", "missing");

    const { error } = await db
      .from("agencies")
      .update({ status, updated_at: new Date().toISOString() })
      .eq("id", id);
    if (error) fail(path, "update");

    await writeAudit({
      action: "agency_status",
      scope: "agencies",
      description: `Agency ${current.name} → ${status}`,
      actorEmail: actor.email,
      metadata: { agency_id: id, status },
    });
    done(path, `status_${status}`);
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}

/* ────────────────────────────── partner logins ─────────────────────────── */

export async function addMemberAction(formData: FormData): Promise<void> {
  const id = str(formData.get("agency_id"));
  const path = `/admin/agencies/${id}`;
  try {
    const actor = await requirePermission("agencies", "agencies:payout");
    const email = str(formData.get("email")).toLowerCase();
    const role = str(formData.get("role")) === "staff" ? "staff" : "owner";
    if (!EMAIL_RE.test(email)) fail(path, "email");

    const password = str(formData.get("password"));
    if (passwordProblem(password)) fail(path, "password");

    const db = createServiceClient();
    const { data: existing } = await db
      .from("agency_users")
      .select("agency_id")
      .eq("email", email)
      .maybeSingle();
    if (existing && existing.agency_id !== id) {
      fail(path, "invite");
    }

    const { error } = await db.from("agency_users").upsert(
      {
        email,
        agency_id: id,
        role,
        password_hash: await hashPassword(password),
        password_updated_at: new Date().toISOString(),
        must_change_password: true,
      },
      { onConflict: "email" },
    );
    if (error) fail(path, error.code === "23503" ? "invite" : "member");

    await revokeSessions("partner", email);

    await writeAudit({
      action: "agency_member_add",
      scope: "agencies",
      description: `${email} linked to agency ${id} as ${role}`,
      actorEmail: actor.email,
      metadata: { agency_id: id, role },
    });
    done(path, "member_added");
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}

export async function removeMemberAction(formData: FormData): Promise<void> {
  const id = str(formData.get("agency_id"));
  const path = `/admin/agencies/${id}`;
  try {
    const actor = await requirePermission("agencies", "agencies:payout");
    const email = str(formData.get("email")).toLowerCase();
    if (!EMAIL_RE.test(email)) fail(path, "email");

    const db = createServiceClient();
    const { error } = await db
      .from("agency_users")
      .delete()
      .eq("agency_id", id)
      .eq("email", email);
    if (error) fail(path, "member");

    await revokeSessions("partner", email);

    await writeAudit({
      action: "agency_member_remove",
      scope: "agencies",
      description: `${email} unlinked from agency ${id}`,
      actorEmail: actor.email,
      metadata: { agency_id: id },
    });
    done(path, "member_removed");
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}

/* ────────────────────────────── device blocklist ───────────────────────── */

export async function blockDeviceAction(formData: FormData): Promise<void> {
  const id = str(formData.get("agency_id"));
  const path = `/admin/agencies/${id}`;
  try {
    const actor = await requirePermission("agencies", "agencies:payout");
    const deviceId = str(formData.get("child_device_id")).toLowerCase();
    if (!UUID_RE.test(deviceId)) fail(path, "device");

    const db = createServiceClient();
    const { error } = await db.from("agency_device_blocks").insert({
      agency_id: id,
      child_device_id: deviceId,
      reason: str(formData.get("reason")) || "self_referral",
      created_by_email: actor.email,
    });
    if (error && error.code !== "23505") fail(path, "block");

    await writeAudit({
      action: "agency_device_block",
      scope: "agencies",
      description: `Device ${deviceId} blocked for agency ${id}`,
      actorEmail: actor.email,
      metadata: { agency_id: id, child_device_id: deviceId },
    });
    done(path, "blocked");
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}

export async function unblockDeviceAction(formData: FormData): Promise<void> {
  const id = str(formData.get("agency_id"));
  const path = `/admin/agencies/${id}`;
  try {
    const actor = await requirePermission("agencies", "agencies:payout");
    const deviceId = str(formData.get("child_device_id")).toLowerCase();
    if (!UUID_RE.test(deviceId)) fail(path, "device");

    const db = createServiceClient();
    const { error } = await db
      .from("agency_device_blocks")
      .delete()
      .eq("agency_id", id)
      .eq("child_device_id", deviceId);
    if (error) fail(path, "block");

    await writeAudit({
      action: "agency_device_unblock",
      scope: "agencies",
      description: `Device ${deviceId} unblocked for agency ${id}`,
      actorEmail: actor.email,
      metadata: { agency_id: id, child_device_id: deviceId },
    });
    done(path, "unblocked");
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}

/* ────────────────────────────── payouts & reviews ──────────────────────── */

export async function releaseCommissionsAction(formData: FormData): Promise<void> {
  const id = str(formData.get("agency_id"));
  const path = `/admin/agencies/${id}`;
  try {
    const actor = await requirePermission("agencies", "agencies:payout");
    const db = createServiceClient();
    const { data, error } = await db.rpc("agency_release_commissions", { p_agency_id: id });
    if (error) fail(path, "release");

    await writeAudit({
      action: "agency_commission_release",
      scope: "agencies",
      description: `Released ${Number(data ?? 0)} commission(s) past their hold window for agency ${id}`,
      actorEmail: actor.email,
      metadata: { agency_id: id, released: Number(data ?? 0) },
    });
    done(path, "released");
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}

export async function createPayoutAction(formData: FormData): Promise<void> {
  const id = str(formData.get("agency_id"));
  const path = `/admin/agencies/${id}`;
  try {
    const actor = await requirePermission("agencies", "agencies:payout");
    const eligible = await getEligibleCommissions(id);
    if (eligible.length === 0) fail(path, "nothing");

    const amount = eligible.reduce((sum, c) => sum + num(c.commission_amount), 0);
    if (amount <= 0) fail(path, "nothing");

    const db = createServiceClient();
    const { data: agency } = await db
      .from("agencies")
      .select("min_payout")
      .eq("id", id)
      .maybeSingle();
    if (agency && amount < Number(agency.min_payout ?? 0)) {
      fail(path, "min_payout");
    }

    const today = new Date();
    const periodEnd = today.toISOString().slice(0, 10);
    const periodStart =
      str(formData.get("period_start")) ||
      new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const method = str(formData.get("method")) || "transfer";
    const reference = str(formData.get("reference")) || null;
    const note = str(formData.get("note")) || null;

    const rpc = await db.rpc("create_agency_payout", {
      p_agency_id: id,
      p_period_start: periodStart,
      p_period_end: periodEnd,
      p_method: method,
      p_reference: reference,
      p_note: note,
      p_actor_email: actor.email,
    });
    if (!rpc.error && rpc.data) {
      const res = (Array.isArray(rpc.data) ? rpc.data[0] : rpc.data) as {
        payout_id?: string;
        amount?: number;
        rows?: number;
      };
      await writeAudit({
        action: "agency_payout_paid",
        scope: "agencies",
        description: `Payout ${res.payout_id ?? ""} of ${res.amount ?? amount} for agency ${id} (${res.rows ?? eligible.length} commission rows)`,
        actorEmail: actor.email,
        metadata: { agency_id: id, payout_id: res.payout_id, amount: res.amount ?? amount, rows: res.rows ?? eligible.length },
      });
      done(path, "payout");
    }
    if (rpc.error && rpc.error.code !== "PGRST202" && rpc.error.code !== "42883") {
      fail(path, "payout_failed");
    }

    const { data: payout, error: payoutError } = await db
      .from("agency_commission_payouts")
      .insert({
        agency_id: id,
        period_start: periodStart,
        period_end: periodEnd,
        amount,
        status: "draft",
        method,
        reference,
        note,
        created_by_email: actor.email,
      })
      .select("id")
      .maybeSingle();
    if (payoutError || !payout) fail(path, "payout_failed");

    const paidAt = new Date().toISOString();
    const ids = eligible.map((c) => c.id);
    const { data: updatedRows, error: markError } = await db
      .from("agency_commissions")
      .update({ status: "paid", payout_id: payout.id, paid_at: paidAt, updated_at: paidAt })
      .in("id", ids)
      .eq("agency_id", id)
      .eq("status", "eligible")
      .is("payout_id", null)
      .select("id, commission_amount");
    if (markError || !updatedRows || updatedRows.length === 0) {
      await db
        .from("agency_commission_payouts")
        .update({ status: "cancelled", note: `failed: ${markError?.message ?? "concurrent_claim"}` })
        .eq("id", payout.id);
      fail(path, "payout_failed");
    }

    const actualAmount = (updatedRows as Array<{ commission_amount: string | number }>).reduce(
      (sum, row) => sum + num(row.commission_amount),
      0,
    );

    await db
      .from("agency_commission_payouts")
      .update({ status: "paid", paid_at: paidAt, amount: actualAmount })
      .eq("id", payout.id);

    await writeAudit({
      action: "agency_payout_paid",
      scope: "agencies",
      description: `Payout ${payout.id} of ${actualAmount} for agency ${id} (${updatedRows.length} commission rows)`,
      actorEmail: actor.email,
      metadata: { agency_id: id, payout_id: payout.id, amount: actualAmount, rows: updatedRows.length },
    });
    done(path, "payout");
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}

export async function approveReviewCommissionAction(formData: FormData): Promise<void> {
  const id = str(formData.get("agency_id"));
  const commissionId = str(formData.get("commission_id"));
  const path = `/admin/agencies/${id}`;
  try {
    const actor = await requirePermission("agencies", "agencies:approve");
    if (!UUID_RE.test(commissionId)) fail(path, "review");

    const db = createServiceClient();
    const { data: row } = await db
      .from("agency_commissions")
      .select("id, hold_until, status")
      .eq("id", commissionId)
      .eq("agency_id", id)
      .maybeSingle();
    if (!row || row.status !== "review") fail(path, "review");

    const nextStatus =
      row.hold_until && new Date(row.hold_until).getTime() <= Date.now()
        ? "eligible"
        : "pending";
    const { error } = await db
      .from("agency_commissions")
      .update({ status: nextStatus, updated_at: new Date().toISOString() })
      .eq("id", commissionId)
      .eq("agency_id", id)
      .eq("status", "review");
    if (error) fail(path, "review");

    await writeAudit({
      action: "agency_commission_approve",
      scope: "agencies",
      description: `Review commission ${commissionId} approved → ${nextStatus}`,
      actorEmail: actor.email,
      metadata: { agency_id: id, commission_id: commissionId, to_status: nextStatus },
    });
    done(path, "released");
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}

export async function voidReviewCommissionAction(formData: FormData): Promise<void> {
  const id = str(formData.get("agency_id"));
  const commissionId = str(formData.get("commission_id"));
  const path = `/admin/agencies/${id}`;
  try {
    const actor = await requirePermission("agencies", "agencies:approve");
    if (!UUID_RE.test(commissionId)) fail(path, "review");

    const db = createServiceClient();
    const { error } = await db
      .from("agency_commissions")
      .update({
        status: "void",
        void_reason: "rejected_by_review",
        updated_at: new Date().toISOString(),
      })
      .eq("id", commissionId)
      .eq("agency_id", id)
      .eq("status", "review");
    if (error) fail(path, "review");

    await writeAudit({
      action: "agency_commission_void",
      scope: "agencies",
      description: `Review commission ${commissionId} voided`,
      actorEmail: actor.email,
      metadata: { agency_id: id, commission_id: commissionId },
    });
    done(path, "released");
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}

/* ───────────── per-country / per-duration commission overrides ──────────── */

export async function upsertAgencyRateOverrideAction(formData: FormData): Promise<void> {
  const agencyId = str(formData.get("agency_id"));
  const path = `/admin/agencies/${agencyId}`;
  try {
    const actor = await requirePermission("agencies", "agencies:payout");
    if (!UUID_RE.test(agencyId)) fail("/admin/agencies", "id");

    const currency = parseCurrency(formData.get("currency"));
    const rawDuration = optionalNumber(formData.get("duration_months"));
    const durationMonths =
      rawDuration && [1, 6, 12].includes(Math.floor(rawDuration)) ? Math.floor(rawDuration) : null;

    const firstKind = str(formData.get("first_kind")) === "amount" ? "amount" : "percent";
    const firstValue = enforceNumber(
      formData.get("first_value"),
      0,
      firstKind === "percent" ? 100 : 100_000_000,
    );
    const renewalKind = str(formData.get("renewal_kind")) === "amount" ? "amount" : "percent";
    const renewalValue = enforceNumber(
      formData.get("renewal_value"),
      0,
      renewalKind === "percent" ? 100 : 100_000_000,
    );

    if (firstValue == null || renewalValue == null) fail(path, "value");

    const db = createServiceClient();
    const nowIso = new Date().toISOString();

    let matchQuery = db
      .from("agency_rate_overrides")
      .select("id")
      .eq("agency_id", agencyId)
      .eq("currency", currency);
    matchQuery = durationMonths == null
      ? matchQuery.is("duration_months", null)
      : matchQuery.eq("duration_months", durationMonths);

    const { data: existing } = await matchQuery.maybeSingle();

    const payload = {
      agency_id: agencyId,
      currency,
      duration_months: durationMonths,
      first_kind: firstKind,
      first_value: firstValue,
      renewal_kind: renewalKind,
      renewal_value: renewalValue,
      updated_at: nowIso,
    };

    const { error } = existing
      ? await db.from("agency_rate_overrides").update(payload).eq("id", existing.id)
      : await db.from("agency_rate_overrides").insert(payload);

    if (error) fail(path, "update");

    await writeAudit({
      action: "agency_update",
      scope: "agencies",
      description: `Agency ${agencyId} rate override (${currency}, ${durationMonths ? `${durationMonths}mo` : "all durations"}): first=${firstKind} ${firstValue}, renewal=${renewalKind} ${renewalValue}`,
      actorEmail: actor.email,
      metadata: {
        agency_id: agencyId,
        currency,
        duration_months: durationMonths,
        first_kind: firstKind,
        first_value: firstValue,
        renewal_kind: renewalKind,
        renewal_value: renewalValue,
      },
    });
    done(path, "updated");
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}

export async function deleteAgencyRateOverrideAction(formData: FormData): Promise<void> {
  const agencyId = str(formData.get("agency_id"));
  const overrideId = str(formData.get("override_id"));
  const path = `/admin/agencies/${agencyId}`;
  try {
    const actor = await requirePermission("agencies", "agencies:payout");
    if (!UUID_RE.test(agencyId) || !UUID_RE.test(overrideId)) fail(path, "update");

    const db = createServiceClient();
    const { error } = await db
      .from("agency_rate_overrides")
      .delete()
      .eq("id", overrideId)
      .eq("agency_id", agencyId);
    if (error) fail(path, "update");

    await writeAudit({
      action: "agency_update",
      scope: "agencies",
      description: `Agency ${agencyId} rate override ${overrideId} deleted`,
      actorEmail: actor.email,
      metadata: { agency_id: agencyId, override_id: overrideId },
    });
    done(path, "updated");
  } catch (err) {
    if (isAuthzError(err)) fail(path, "owner");
    throw err;
  }
}


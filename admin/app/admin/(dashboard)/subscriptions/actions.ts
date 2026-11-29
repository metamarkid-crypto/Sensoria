"use server";

import { revalidatePath } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { requirePermission, isAuthzError } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";

async function guard() {
  return requirePermission("subscriptions", "subscriptions:pricing");
}

export async function upsertPlanAction(input: {
  id?: string;
  name: string;
  description: string | null;
  /** "combo" = subscription time · "slots" = one-time parent-slot pack. */
  kind?: "combo" | "slots";
  duration_months: number;
  /** For kind="slots": how many extra parent slots the pack grants. */
  slot_count?: number | null;
  price: number;
  price_myr?: number | null;
  price_sgd?: number | null;
  price_bnd?: number | null;
  price_usd?: number | null;
  currency: string;
}): Promise<{ ok: boolean; message: string }> {
  try {
    const actor = await guard();

    const kind = input.kind ?? "combo";
    const durationMonths = kind === "slots" ? 1 : input.duration_months;
    const slotCount = kind === "slots" ? (input.slot_count ?? 1) : null;
    if (!input.name.trim()) return { ok: false, message: "Name is required." };
    if (![1, 6, 12].includes(durationMonths)) {
      return { ok: false, message: "Duration must be 1, 6, or 12 months." };
    }
    if (input.price < 0) return { ok: false, message: "Price must be ≥ 0." };
    const cleanOptPrice = (v: unknown): number | null => {
      const n = Number(v);
      return v != null && Number.isFinite(n) && n > 0 ? Number(n.toFixed(2)) : null;
    };
    const priceMyr = cleanOptPrice(input.price_myr);
    const priceSgd = cleanOptPrice(input.price_sgd);
    const priceBnd = cleanOptPrice(input.price_bnd);
    const priceUsd = cleanOptPrice(input.price_usd);
    if (kind === "slots" && (!slotCount || slotCount < 1 || slotCount > 2)) {
      return { ok: false, message: "Slot packs grant 1 or 2 slots." };
    }

    const db = createServiceClient();
    const basePayload = {
      ...(input.id ? { id: input.id } : {}),
      name: input.name.trim(),
      description: input.description,
      kind,
      duration_months: durationMonths,
      slot_count: slotCount,
      price: input.price,
      currency: input.currency || "IDR",
    };
    let { error } = await db.from("plans").upsert({
      ...basePayload,
      price_myr: priceMyr,
      price_sgd: priceSgd,
      price_bnd: priceBnd,
      price_usd: priceUsd,
    });
    if (error && error.code === "42703") {
      ({ error } = await db.from("plans").upsert(basePayload));
    }

    revalidatePath("/admin/subscriptions");
    if (!error) {
      const priceSummary = `Rp${input.price} / RM${priceMyr ?? "-"} / S$${priceSgd ?? "-"} / B$${priceBnd ?? "-"} / $${priceUsd ?? "-"}`;
      await writeAudit({
        action: "plan_upsert",
        scope: "subscriptions",
        actorEmail: actor.email,
        description:
          kind === "slots"
            ? `Slot pack "${input.name.trim()}" ${input.id ? "updated" : "created"} — +${slotCount} slots @ ${priceSummary}`
            : `Plan "${input.name.trim()}" ${input.id ? "updated" : "created"} — ${durationMonths} mo @ ${priceSummary}`,
        metadata: {
          plan_id: input.id ?? null,
          plan_name: input.name.trim(),
          kind,
          slot_count: slotCount,
          duration_months: durationMonths,
          price: input.price,
          price_myr: priceMyr,
          price_sgd: priceSgd,
          price_bnd: priceBnd,
          price_usd: priceUsd,
          currency: input.currency || "IDR",
        },
      });
    }
    return error
      ? { ok: false, message: error.message }
      : { ok: true, message: `Plan "${input.name}" saved.` };
  } catch (err) {
    if (isAuthzError(err)) return { ok: false, message: err.message };
    return { ok: false, message: "Gagal menyimpan paket." };
  }
}

export async function upsertCurrencyRatesAction(input: {
  myrToIdr: number;
  sgdToIdr: number;
  bndToIdr: number;
  usdToIdr: number;
}): Promise<{ ok: boolean; message: string }> {
  try {
    const actor = await guard();
    const myrRate = Number(input.myrToIdr);
    const sgdRate = Number(input.sgdToIdr);
    const bndRate = Number(input.bndToIdr);
    const usdRate = Number(input.usdToIdr);
    if (!Number.isFinite(myrRate) || myrRate <= 0) {
      return { ok: false, message: "Kurs MYR ke IDR harus > 0." };
    }
    if (!Number.isFinite(sgdRate) || sgdRate <= 0) {
      return { ok: false, message: "Kurs SGD ke IDR harus > 0." };
    }
    if (!Number.isFinite(bndRate) || bndRate <= 0) {
      return { ok: false, message: "Kurs BND ke IDR harus > 0." };
    }
    if (!Number.isFinite(usdRate) || usdRate <= 0) {
      return { ok: false, message: "Kurs USD ke IDR harus > 0." };
    }

    const db = createServiceClient();
    const nowIso = new Date().toISOString();
    const { error } = await db.from("currency_configs").upsert([
      {
        currency: "IDR",
        label: "Indonesia (Rupiah)",
        symbol: "Rp",
        qris_rate_to_idr: 1,
        is_default_fallback: false,
        updated_at: nowIso,
      },
      {
        currency: "MYR",
        label: "Malaysia (Ringgit)",
        symbol: "RM",
        qris_rate_to_idr: Math.round(myrRate * 100) / 100,
        is_default_fallback: false,
        updated_at: nowIso,
      },
      {
        currency: "SGD",
        label: "Singapore (Singapore Dollar)",
        symbol: "S$",
        qris_rate_to_idr: Math.round(sgdRate * 100) / 100,
        is_default_fallback: false,
        updated_at: nowIso,
      },
      {
        currency: "BND",
        label: "Brunei (Brunei Dollar)",
        symbol: "B$",
        qris_rate_to_idr: Math.round(bndRate * 100) / 100,
        is_default_fallback: false,
        updated_at: nowIso,
      },
      {
        currency: "USD",
        label: "International (US Dollar)",
        symbol: "$",
        qris_rate_to_idr: Math.round(usdRate * 100) / 100,
        is_default_fallback: true,
        updated_at: nowIso,
      },
    ]);
    if (error) {
      return {
        ok: false,
        message:
          error.code === "42P01"
            ? "Tabel currency_configs belum dimigrasi. Jalankan 20261129_multi_currency_and_tiered_commissions.sql terlebih dahulu."
            : error.message,
      };
    }

    revalidatePath("/admin/subscriptions");
    await writeAudit({
      action: "plan_upsert",
      scope: "subscriptions",
      actorEmail: actor.email,
      description: `Updated QRIS Global settlement rates: 1 MYR = Rp${myrRate}, 1 SGD = Rp${sgdRate}, 1 BND = Rp${bndRate}, 1 USD = Rp${usdRate}`,
      metadata: {
        myr_to_idr: myrRate,
        sgd_to_idr: sgdRate,
        bnd_to_idr: bndRate,
        usd_to_idr: usdRate,
      },
    });
    return {
      ok: true,
      message: `Kurs QRIS Global disimpan (MYR Rp ${myrRate.toLocaleString("id-ID")} · SGD Rp ${sgdRate.toLocaleString("id-ID")} · BND Rp ${bndRate.toLocaleString("id-ID")} · USD Rp ${usdRate.toLocaleString("id-ID")}).`,
    };
  } catch (err) {
    if (isAuthzError(err)) return { ok: false, message: err.message };
    return { ok: false, message: "Gagal menyimpan pengaturan kurs." };
  }
}

export async function togglePlanActiveAction(
  id: string,
  isActive: boolean,
): Promise<{ ok: boolean; message: string }> {
  try {
    const actor = await guard();

    const db = createServiceClient();
    const { error } = await db
      .from("plans")
      .update({ is_active: isActive })
      .eq("id", id);

    revalidatePath("/admin/subscriptions");
    if (!error) {
      await writeAudit({
        action: "plan_toggle",
        scope: "subscriptions",
        actorEmail: actor.email,
        description: `Plan ${id} ${isActive ? "enabled" : "hidden from the paywall"}`,
        metadata: { plan_id: id, is_active: isActive },
      });
    }
    return error
      ? { ok: false, message: error.message }
      : { ok: true, message: isActive ? "Plan enabled." : "Plan hidden from the paywall." };
  } catch (err) {
    if (isAuthzError(err)) return { ok: false, message: err.message };
    return { ok: false, message: "Gagal mengubah status paket." };
  }
}

/**
 * Mark a month's developer royalty as settled (requires `subscriptions:pricing`).
 * The amount stays derivable from the ledger — this row records human confirmation.
 */
export async function markRoyaltyPaidAction(
  periodMonth: string,
  amount: number,
  proofUrl?: string,
  note?: string,
): Promise<{ ok: boolean; message: string }> {
  try {
    const actor = await guard();

    if (!/^\d{4}-\d{2}$/.test(periodMonth)) {
      return { ok: false, message: "Period must look like YYYY-MM." };
    }
    if (!Number.isFinite(amount) || amount < 0) {
      return { ok: false, message: "Amount must be ≥ 0." };
    }

    const db = createServiceClient();
    const { error } = await db
      .from("royalty_payments")
      .upsert(
        {
          period_month: periodMonth,
          amount,
          status: "paid",
          paid_at: new Date().toISOString(),
          proof_url: proofUrl?.trim() || null,
          note: note?.trim() || null,
          created_by_email: actor.email,
        },
        { onConflict: "period_month" },
      );
    if (error) return { ok: false, message: error.message };

    revalidatePath("/admin/subscriptions");
    revalidatePath("/admin");
    await writeAudit({
      action: "royalty_mark_paid",
      scope: "royalty",
      description: `Royalty ${periodMonth} marked PAID — ${amount} IDR`,
      actorEmail: actor.email,
      metadata: { period_month: periodMonth, amount, proof_url: proofUrl?.trim() || null },
    });
    return { ok: true, message: `Royalty ${periodMonth} marked as paid.` };
  } catch (err) {
    if (isAuthzError(err)) {
      return { ok: false, message: err.message };
    }
    return { ok: false, message: "Could not record the settlement — check the server logs." };
  }
}

export interface PromoCodeRow {
  id: string;
  code: string;
  kind: "percent" | "amount";
  value: number;
  min_amount: number | null;
  max_discount: number | null;
  max_redemptions: number | null;
  per_device_limit: number;
  redemption_count: number;
  ends_at: string | null;
  is_active: boolean;
  note: string | null;
  created_at: string;
}

export async function upsertPromoCodeAction(input: {
  code: string;
  kind: "percent" | "amount";
  value: number;
  min_amount?: number | null;
  max_discount?: number | null;
  max_redemptions?: number | null;
  per_device_limit?: number;
  ends_at?: string | null;
  note?: string | null;
}): Promise<{ ok: boolean; message: string }> {
  try {
    const actor = await guard();
    const code = input.code.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,32}$/.test(code)) {
      return { ok: false, message: "Kode promo harus 3-32 karakter (hanya A-Z, 0-9, -, _)." };
    }
    const kind = input.kind === "amount" ? "amount" : "percent";
    if (!Number.isFinite(input.value) || input.value <= 0) {
      return { ok: false, message: "Nilai diskon harus > 0." };
    }
    if (kind === "percent" && input.value > 100) {
      return { ok: false, message: "Diskon persen maksimal 100%." };
    }

    let endsAtIso: string | null = null;
    if (input.ends_at && input.ends_at.trim()) {
      const rawEnd = input.ends_at.trim();
      const parsedEnd = /^\d{4}-\d{2}-\d{2}$/.test(rawEnd)
        ? new Date(`${rawEnd}T23:59:59+07:00`)
        : new Date(rawEnd);
      if (Number.isNaN(parsedEnd.getTime())) {
        return { ok: false, message: "Format tanggal berakhir tidak valid." };
      }
      endsAtIso = parsedEnd.toISOString();
    }

    const db = createServiceClient();
    const { data: existing } = await db
      .from("discount_codes")
      .select("id, agency_id")
      .eq("code", code)
      .maybeSingle();
    if (existing?.agency_id) {
      return { ok: false, message: `Kode ${code} sudah dimiliki oleh agency.` };
    }

    const payload = {
      code,
      kind,
      value: input.value,
      min_amount: input.min_amount && input.min_amount > 0 ? Math.round(input.min_amount) : 0,
      max_discount: input.max_discount && input.max_discount > 0 ? Math.round(input.max_discount) : null,
      max_redemptions: input.max_redemptions && input.max_redemptions > 0 ? Math.floor(input.max_redemptions) : null,
      per_device_limit: input.per_device_limit && input.per_device_limit > 0 ? Math.floor(input.per_device_limit) : 1,
      ends_at: endsAtIso,
      note: input.note?.trim() || null,
      is_active: true,
    };

    const { error } = existing
      ? await db.from("discount_codes").update(payload).eq("id", existing.id)
      : await db.from("discount_codes").insert(payload);

    if (error) return { ok: false, message: error.message };

    revalidatePath("/admin/subscriptions");
    await writeAudit({
      action: "discount_code_upsert",
      scope: "subscriptions",
      description: `Promo code ${code} (${kind} ${input.value}) ${existing ? "updated" : "created"}`,
      actorEmail: actor.email,
      metadata: { code, kind, value: input.value },
    });
    return { ok: true, message: `Kode promo ${code} disimpan.` };
  } catch (err) {
    if (isAuthzError(err)) {
      return { ok: false, message: err.message };
    }
    return { ok: false, message: "Gagal menyimpan kode promo." };
  }
}

export async function togglePromoCodeAction(
  id: string,
  isActive: boolean,
): Promise<{ ok: boolean; message: string }> {
  try {
    const actor = await guard();
    const db = createServiceClient();
    const { error } = await db
      .from("discount_codes")
      .update({ is_active: isActive })
      .eq("id", id)
      .is("agency_id", null);
    if (error) return { ok: false, message: error.message };

    revalidatePath("/admin/subscriptions");
    await writeAudit({
      action: "discount_code_upsert",
      scope: "subscriptions",
      description: `Promo code ${id} ${isActive ? "enabled" : "disabled"}`,
      actorEmail: actor.email,
      metadata: { promo_id: id, is_active: isActive },
    });
    return { ok: true, message: isActive ? "Kode promo diaktifkan." : "Kode promo dinonaktifkan." };
  } catch (err) {
    if (isAuthzError(err)) {
      return { ok: false, message: err.message };
    }
    return { ok: false, message: "Gagal mengubah status kode promo." };
  }
}

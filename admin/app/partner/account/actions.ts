"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { changeOwnPassword } from "@/lib/account";
import { requirePartner } from "@/lib/agencyAuth";
import { createServiceClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";

const PAGE = "/partner/account";
const VALID_METHODS = new Set(["bank_transfer", "ewallet", "duitnow", "paynow", "wise"]);

/** Self-service password change for the signed-in partner (agency) login. */
export async function changePartnerPasswordAction(formData: FormData) {
  const result = await changeOwnPassword("partner", {
    current: String(formData.get("current") ?? ""),
    next: String(formData.get("next") ?? ""),
    confirm: String(formData.get("confirm") ?? ""),
  });

  if (!result.ok) redirect(`${PAGE}?err=${result.code}`);

  redirect("/partner?ok=password");
}

/**
 * Self-service registration / update of the partner's payout destination
 * (Bank Transfer, E-Wallet, DuitNow MY, PayNow SG, or Wise).
 */
export async function updatePartnerPayoutAccountAction(formData: FormData) {
  const partner = await requirePartner();

  const rawMethod = String(formData.get("payout_method") ?? "bank_transfer").trim().toLowerCase();
  const payoutMethod = VALID_METHODS.has(rawMethod) ? rawMethod : "bank_transfer";
  const bankName = String(formData.get("payout_bank_name") ?? "").trim().slice(0, 80);
  const accountNumber = String(formData.get("payout_account_number") ?? "").trim().slice(0, 64);
  const accountHolder = String(formData.get("payout_account_holder") ?? "").trim().slice(0, 120);
  const swiftCode = String(formData.get("payout_swift_code") ?? "").trim().toUpperCase().slice(0, 32) || null;

  if (bankName.length < 2 || accountNumber.length < 4 || accountHolder.length < 2) {
    redirect(`${PAGE}?err=payout_invalid#payout-account`);
  }

  const db = createServiceClient();
  const nowIso = new Date().toISOString();
  const { error } = await db
    .from("agencies")
    .update({
      payout_method: payoutMethod,
      payout_bank_name: bankName,
      payout_account_number: accountNumber,
      payout_account_holder: accountHolder,
      payout_swift_code: swiftCode,
      payout_updated_at: nowIso,
      updated_at: nowIso,
    })
    .eq("id", partner.agencyId);

  if (error) {
    if (error.code === "42703") {
      redirect(`${PAGE}?err=payout_migration#payout-account`);
    }
    redirect(`${PAGE}?err=server#payout-account`);
  }

  await writeAudit({
    action: "agency_update",
    scope: "agencies",
    actorEmail: partner.email,
    description: `Partner updated payout account for ${partner.agencyName}: ${payoutMethod} · ${bankName} (${accountNumber})`,
    metadata: {
      agency_id: partner.agencyId,
      payout_method: payoutMethod,
      payout_bank_name: bankName,
    },
  });

  revalidatePath("/partner/account");
  revalidatePath("/partner/commissions");
  revalidatePath(`/admin/agencies/${partner.agencyId}`);
  redirect(`${PAGE}?ok=payout_saved#payout-account`);
}

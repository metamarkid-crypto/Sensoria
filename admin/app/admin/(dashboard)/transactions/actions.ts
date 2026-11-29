"use server";

import { revalidatePath } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { getAdminOrNull, requirePermission, isAuthzError } from "@/lib/auth";
import { canAccessPage } from "@/lib/permissions";
import { writeAudit } from "@/lib/audit";
import { runWorkerSweep } from "@/lib/qrisApi";

async function guard() {
  return requirePermission("transactions", "transactions:refund");
}

/**
 * Replay the payment-gateway settlement for one transaction.
 * Verifies against `qris_orders.matched_journal_id` first (running the qris-api
 * worker sweep if not yet matched) so an unpaid pending row is never settled
 * without an actual GoBiz payment.
 */
export async function retrySettlementAction(
  transactionRef: string,
): Promise<{ ok: boolean; settled: boolean; message: string }> {
  try {
    const actor = await guard();

    const db = createServiceClient();
    const { data: initialOrder } = await db
      .from("qris_orders")
      .select("id, matched_journal_id, status")
      .eq("transaction_ref", transactionRef)
      .maybeSingle();

    let matchedJournalId = initialOrder?.matched_journal_id ?? null;

    if (!matchedJournalId) {
      try {
        await runWorkerSweep();
      } catch (err) {
        return {
          ok: false,
          settled: false,
          message: `Gagal memeriksa mutasi GoBiz: ${err instanceof Error ? err.message : String(err)}`,
        };
      }

      const { data: refreshedOrder } = await db
        .from("qris_orders")
        .select("matched_journal_id, status")
        .eq("transaction_ref", transactionRef)
        .maybeSingle();
      matchedJournalId = refreshedOrder?.matched_journal_id ?? null;
    }

    const { data: txRow } = await db
      .from("transactions")
      .select("status")
      .eq("transaction_ref", transactionRef)
      .maybeSingle();

    if (txRow?.status === "paid") {
      revalidatePath("/admin/transactions");
      return {
        ok: true,
        settled: true,
        message: "Transaksi sudah terkonfirmasi paid dan plan aktif.",
      };
    }

    if (!matchedJournalId) {
      return {
        ok: false,
        settled: false,
        message: "Belum ditemukan pembayaran masuk di GoBiz untuk transaksi ini.",
      };
    }

    const { data, error } = await db.rpc("settle_transaction", {
      p_transaction_ref: transactionRef,
    });

    if (error) {
      return { ok: false, settled: false, message: error.message };
    }

    const settled = Boolean(data);
    if (settled) {
      await db
        .from("qris_orders")
        .update({ status: "paid", paid_at: new Date().toISOString() })
        .eq("transaction_ref", transactionRef)
        .neq("status", "paid");
    }

    revalidatePath("/admin/transactions");
    await writeAudit({
      action: "transaction_settlement_retry",
      scope: "transactions",
      actorEmail: actor.email,
      description: settled
        ? `Settlement replayed for ${transactionRef} — plan applied`
        : `Settlement replay for ${transactionRef} was a no-op (not pending)`,
      metadata: { transaction_ref: transactionRef, settled, matched_journal_id: matchedJournalId },
    });

    return {
      ok: true,
      settled,
      message: settled
        ? "Settled — plan applied to the subscription."
        : "No-op: transaction was not in 'pending' (already settled or failed).",
    };
  } catch (err) {
    if (isAuthzError(err)) return { ok: false, settled: false, message: err.message };
    return { ok: false, settled: false, message: "Gagal menjalankan replay settlement." };
  }
}

/**
 * Manual status override (requires `transactions:refund`). Marking 'paid'
 * supports both 'pending' and 'failed' rows (recovering 'failed' -> 'pending'
 * first so settle_transaction can apply the plan & commission atomically).
 */
export async function overrideStatusAction(
  transactionRef: string,
  status: "pending" | "paid" | "failed",
): Promise<{ ok: boolean; message: string }> {
  try {
    const actor = await guard();

    const db = createServiceClient();

    if (status === "paid") {
      const { data: currentTx } = await db
        .from("transactions")
        .select("status, raw_payload")
        .eq("transaction_ref", transactionRef)
        .maybeSingle();

      if (currentTx?.status === "failed") {
        const prevPayload =
          currentTx.raw_payload && typeof currentTx.raw_payload === "object"
            ? (currentTx.raw_payload as Record<string, unknown>)
            : {};
        const { error: resetErr } = await db
          .from("transactions")
          .update({
            status: "pending",
            raw_payload: {
              ...prevPayload,
              manual_override_by: actor.email,
              manual_override_at: new Date().toISOString(),
            },
            updated_at: new Date().toISOString(),
          })
          .eq("transaction_ref", transactionRef)
          .eq("status", "failed");
        if (resetErr) return { ok: false, message: resetErr.message };
      }

      const { data, error } = await db.rpc("settle_transaction", {
        p_transaction_ref: transactionRef,
      });
      if (error) return { ok: false, message: error.message };
      const settled = Boolean(data);
      if (settled) {
        await db
          .from("qris_orders")
          .update({ status: "paid", paid_at: new Date().toISOString() })
          .eq("transaction_ref", transactionRef)
          .neq("status", "paid");
      }
      revalidatePath("/admin/transactions");
      await writeAudit({
        action: "transaction_override",
        scope: "transactions",
        actorEmail: actor.email,
        description: settled
          ? `Transaction ${transactionRef} overridden to 'paid' by ${actor.email} — plan applied`
          : `Override to 'paid' for ${transactionRef} was a no-op (row not pending)`,
        metadata: {
          transaction_ref: transactionRef,
          to_status: "paid",
          applied: settled,
          manual_override_by: actor.email,
        },
      });
      return {
        ok: settled,
        message: settled
          ? "Marked paid — plan applied."
          : "Row was not pending anymore — no change made.",
      };
    }

    const { error } = await db
      .from("transactions")
      .update({ status, updated_at: new Date().toISOString() })
      .eq("transaction_ref", transactionRef);

    revalidatePath("/admin/transactions");
    if (!error) {
      await writeAudit({
        action: "transaction_override",
        scope: "transactions",
        actorEmail: actor.email,
        description: `Transaction ${transactionRef} status overridden to '${status}'`,
        metadata: { transaction_ref: transactionRef, to_status: status },
      });
    }
    return error
      ? { ok: false, message: error.message }
      : { ok: true, message: `Status set to ${status}.` };
  } catch (err) {
    if (isAuthzError(err)) return { ok: false, message: err.message };
    return { ok: false, message: "Gagal mengubah status transaksi." };
  }
}

export interface RefundRow {
  id: string;
  amount: number;
  currency: string;
  gateway_reference: string | null;
  reason: string;
  created_by_email: string;
  created_at: string;
}

/**
 * Manual gateway refund (requires `transactions:refund`).
 *
 * The MONEY is refunded manually in the QRIS gateway dashboard; this action
 * records the refund leg in the ledger and pulls the entitlement back via
 * the refund_transaction RPC (atomic — see
 * supabase/migrations/20260913_manual_refunds.sql):
 *   • refunded purchase was the child's last purchase → plan revoked;
 *   • it was stacked onto an active subscription → expiry shortened by the
 *     refunded plan's duration instead (never revokes the whole sub).
 * Partial refunds are allowed; status flips to 'refunded' on full refund.
 */
export async function refundTransactionAction(
  transactionRef: string,
  amount: number,
  reason: string,
  gatewayReference?: string,
): Promise<{ ok: boolean; message: string; newExpiresAt?: string | null }> {
  try {
    const actor = await guard();

    const trimmedReason = reason.trim();
    if (!trimmedReason) return { ok: false, message: "Refund reason is required." };
    if (!Number.isFinite(amount) || amount <= 0) {
      return { ok: false, message: "Refund amount must be greater than 0." };
    }

    const db = createServiceClient();
    const { data, error } = await db.rpc("refund_transaction", {
      p_transaction_ref: transactionRef,
      p_amount: amount,
      p_reason: trimmedReason,
      p_actor_email: actor.email,
      p_gateway_reference: gatewayReference?.trim() || null,
    });
    if (error) return { ok: false, message: error.message };

    const result = (data ?? {}) as {
      ledger_status?: string;
      new_expires_at?: string | null;
    };
    revalidatePath("/admin/transactions");
    revalidatePath("/admin");
    revalidatePath("/admin/subscriptions");

    const shortenedExpiry = result.new_expires_at != null;
    await writeAudit({
      action: "transaction_refund",
      scope: "transactions",
      description: shortenedExpiry
        ? `Refund of ${amount} recorded for ${transactionRef} (${trimmedReason}) — stacked purchase, subscription expiry shortened`
        : `Refund of ${amount} recorded for ${transactionRef} (${trimmedReason}) — last purchase, plan revoked`,
      actorEmail: actor.email,
      metadata: {
        transaction_ref: transactionRef,
        refund_amount: amount,
        reason: trimmedReason,
        gateway_reference: gatewayReference?.trim() || null,
        ledger_status: result.ledger_status ?? null,
        new_expires_at: result.new_expires_at ?? null,
      },
    });

    return {
      ok: true,
      message: shortenedExpiry
        ? "Refund recorded — stacked purchase, subscription expiry shortened."
        : "Refund recorded — plan revoked, devices lock on next sync.",
      newExpiresAt: result.new_expires_at ?? null,
    };
  } catch (err) {
    if (isAuthzError(err)) {
      return { ok: false, message: err.message };
    }
    return { ok: false, message: "Refund failed unexpectedly — check the server logs." };
  }
}

/** Refund history for the transactions detail drawer. */
export async function getRefundsForTransaction(
  transactionRef: string,
): Promise<RefundRow[]> {
  const admin = await getAdminOrNull();
  if (!admin || !canAccessPage(admin, "transactions")) return [];

  const db = createServiceClient();
  const { data, error } = await db
    .from("refunds")
    .select(
      "id, amount, currency, gateway_reference, reason, created_by_email, created_at",
    )
    .eq("transaction_ref", transactionRef)
    .order("created_at", { ascending: false });
  if (error) return [];
  return (data ?? []) as unknown as RefundRow[];
}

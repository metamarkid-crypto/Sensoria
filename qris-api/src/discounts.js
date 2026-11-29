'use strict';

/**
 * discounts.js — promo / referral codes for the BROWSER checkout.
 *
 * The browser is never trusted with money: the page only carries the CODE
 * STRING. Every amount below comes from `discount_evaluate`
 * (supabase/migrations/20261028_discount_codes.sql), which reads the plans row
 * inside Postgres and applies the code under a row lock.
 *
 * Lifecycle
 *   1. preview  — GET /pay/:token?code=X → per-plan final price, no writes.
 *   2. reserve  — before the order row exists: quota + per-device limit are
 *                 checked under FOR UPDATE and a redemption row is written
 *                 with the transaction_ref the order will carry. This is what
 *                 makes "100 codes" actually mean 100, even under concurrency.
 *   3. release  — order creation failed, or the order expired/failed
 *                 (the DB trigger on qris_orders covers the latter).
 *   4. settle   — order paid (same trigger).
 *
 * Graceful degradation: when the migration is not installed yet the RPC
 * answers 42883/PGRST202. Preview then returns null (the page simply does not
 * offer the promo box) and reserve returns { ok:false, reason:'UNAVAILABLE' }
 * — checkout without a code keeps working exactly as before.
 */

/** Codes are stored uppercase; anything outside this shape is rejected early. */
const CODE_RE = /^[A-Z0-9_-]{3,32}$/;

/** Postgres/PostgREST signatures for "function does not exist". */
const MISSING_RPC = new Set(['42883', 'PGRST202']);

/** Normalize user input → 'HEMAT20' | '' (never throws). */
function normalizeCode(raw) {
  const code = String(raw ?? '').trim().toUpperCase();
  return CODE_RE.test(code) ? code : '';
}

/** Uniform shape for callers (numeric columns may arrive as strings). */
function shape(payload) {
  const row = Array.isArray(payload) ? payload[0] : payload;
  if (!row || typeof row !== 'object') return { ok: false, reason: 'INVALID' };
  if (!row.ok) return { ok: false, reason: String(row.reason || 'INVALID') };
  const currency = row.currency || 'IDR';
  const orig = Number(row.original_amount);
  const rawFinal = Number(row.final_amount);
  const finalAmount = currency === 'IDR' ? Math.max(1, Math.round(rawFinal)) : rawFinal;
  const discountAmount = currency === 'IDR'
    ? Math.max(0, Math.round(orig) - finalAmount)
    : Number(row.discount_amount);
  return {
    ok: true,
    reason: null,
    codeId: row.code_id,
    code: row.code,
    kind: row.kind,
    value: Number(row.value),
    currency,
    originalAmount: currency === 'IDR' ? Math.round(orig) : orig,
    discountAmount,
    finalAmount,
  };
}

/**
 * Validate a code against one plan WITHOUT writing anything.
 * Returns the shaped result, or null when the discount feature is not
 * installed in this database.
 */
async function previewDiscount(db, { code, planId, deviceId }) {
  const normalized = normalizeCode(code);
  if (!normalized) return { ok: false, reason: 'INVALID' };

  const { data, error } = await db.rpc('discount_evaluate', {
    p_code: normalized,
    p_plan_id: planId,
    p_device_id: deviceId || null,
    p_lock: false,
  });
  if (error) {
    if (MISSING_RPC.has(error.code)) return null;
    throw new Error(`discounts.preview: ${error.message}`);
  }
  return shape(data);
}

/**
 * Reserve a redemption for `transactionRef` (the order that is about to be
 * created). Returns the shaped result; ok=false means the caller MUST NOT
 * create an order at the discounted amount.
 */
async function reserveDiscount(db, { code, transactionRef, planId, deviceId }) {
  const normalized = normalizeCode(code);
  if (!normalized) return { ok: false, reason: 'INVALID' };

  const { data, error } = await db.rpc('reserve_discount_code', {
    p_code: normalized,
    p_transaction_ref: transactionRef,
    p_plan_id: planId,
    p_device_id: deviceId || null,
  });
  if (error) {
    if (MISSING_RPC.has(error.code)) return { ok: false, reason: 'UNAVAILABLE' };
    throw new Error(`discounts.reserve: ${error.message}`);
  }
  return shape(data);
}

/** Give a reserved redemption back (order creation failed / order expired). */
async function releaseDiscount(db, transactionRef) {
  if (!transactionRef) return false;
  const { data, error } = await db.rpc('release_discount_code', {
    p_transaction_ref: transactionRef,
  });
  if (error) {
    if (MISSING_RPC.has(error.code)) return false;
    throw new Error(`discounts.release: ${error.message}`);
  }
  return Boolean(data);
}

module.exports = {
  normalizeCode,
  previewDiscount,
  reserveDiscount,
  releaseDiscount,
  CODE_RE,
};

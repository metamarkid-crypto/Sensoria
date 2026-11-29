'use strict';

/**
 * agencies.js — AGENCY referral codes for the BROWSER checkout.
 *
 * Campaign / promo codes live in discounts.js and go through discount_evaluate.
 * Agency codes (schools and child-therapy partners we appoint) are a different
 * thing and deliberately take a different path:
 *
 *   discount_codes            promo engine row; agency codes are stored with
 *                             is_active = FALSE so discount_evaluate can never
 *                             apply them (no bypass of the guards below).
 *   agency_evaluate           computes the agency's own discount + decides
 *                             eligibility (first purchase, blocklist, quota).
 *   agency_reserve_referral   records the claim under a row lock, before the
 *                             order exists.
 *   agency_release_referral   gives the claim back when the order dies.
 *
 * The commission itself is booked by database triggers from the PAID
 * transaction — nothing here can create money.
 *
 * Graceful degradation: when migration 20261029 is not installed the
 * `agency_id` column lookup answers 42703 and the RPCs answer 42883/PGRST202.
 * Both are reported as "feature missing" so a checkout without an agency code
 * behaves exactly as before.
 */

const { CODE_RE } = require('./discounts');

/** Postgres/PostgREST signatures for "function does not exist". */
const MISSING_RPC = new Set(['42883', 'PGRST202']);
/** Postgres "column does not exist" — migration not installed. */
const MISSING_COLUMN = '42703';

function normalizeCode(raw) {
  const code = String(raw ?? '').trim().toUpperCase();
  return CODE_RE.test(code) ? code : '';
}

/**
 * Is this code owned by an agency? Returns { codeId, agencyId, code } or null.
 *
 * One cheap lookup, done BEFORE any amount is computed, so the caller can pick
 * the right authority (agency vs promo). A missing column means the agency
 * migration is not installed: return null and let the promo engine answer —
 * exactly the pre-migration behaviour.
 */
async function resolveAgencyCode(db, rawCode) {
  const code = normalizeCode(rawCode);
  if (!code) return null;
  const { data, error } = await db
    .from('discount_codes')
    .select('id, agency_id, code')
    .eq('code', code)
    .maybeSingle();
  if (error) {
    if (error.code === MISSING_COLUMN || MISSING_RPC.has(error.code)) return null;
    throw new Error(`agencies.resolve: ${error.message}`);
  }
  if (!data || !data.agency_id) return null;
  return { codeId: data.id, agencyId: data.agency_id, code: data.code };
}

/** Uniform shape — same field names discounts.shape() produces. */
function shape(payload, agencyId) {
  const row = Array.isArray(payload) ? payload[0] : payload;
  if (!row || typeof row !== 'object') return { ok: false, reason: 'INVALID' };
  if (!row.ok) return { ok: false, reason: String(row.reason || 'INVALID') };
  const orig = Math.round(Number(row.original_amount));
  const finalAmount = Math.max(1, Math.round(Number(row.final_amount)));
  return {
    ok: true,
    reason: null,
    agencyId: row.agency_id || agencyId || null,
    agencyName: row.agency_name || null,
    codeId: row.code_id,
    code: row.code,
    kind: row.discount_enabled ? 'agency' : 'agency-no-discount',
    value: 0,
    currency: 'IDR',
    originalAmount: orig,
    discountAmount: Math.max(0, orig - finalAmount),
    finalAmount,
  };
}

/**
 * Preview an agency code against one plan, no writes.
 * Returns the shaped result, or null when the agency feature is not installed.
 */
async function previewAgency(db, { code, planId, deviceId }) {
  const normalized = normalizeCode(code);
  if (!normalized) return { ok: false, reason: 'INVALID' };

  const { data, error } = await db.rpc('agency_evaluate', {
    p_code: normalized,
    p_plan_id: planId,
    p_device_id: deviceId || null,
    p_lock: false,
  });
  if (error) {
    if (MISSING_RPC.has(error.code) || error.code === MISSING_COLUMN) return null;
    throw new Error(`agencies.preview: ${error.message}`);
  }
  return shape(data);
}

/**
 * Reserve the referral for `transactionRef`. ok=false means the caller MUST
 * NOT create the order at the discounted amount.
 */
async function reserveAgency(db, { code, transactionRef, planId, deviceId }) {
  const normalized = normalizeCode(code);
  if (!normalized) return { ok: false, reason: 'INVALID' };

  const { data, error } = await db.rpc('agency_reserve_referral', {
    p_code: normalized,
    p_transaction_ref: transactionRef,
    p_plan_id: planId,
    p_device_id: deviceId || null,
  });
  if (error) {
    if (MISSING_RPC.has(error.code) || error.code === MISSING_COLUMN) {
      return { ok: false, reason: 'UNAVAILABLE' };
    }
    throw new Error(`agencies.reserve: ${error.message}`);
  }
  return shape(data);
}

/** Give a reserved claim back (order creation failed / order expired). */
async function releaseAgency(db, transactionRef) {
  if (!transactionRef) return false;
  const { data, error } = await db.rpc('agency_release_referral', {
    p_transaction_ref: transactionRef,
  });
  if (error) {
    if (MISSING_RPC.has(error.code) || error.code === MISSING_COLUMN) return false;
    throw new Error(`agencies.release: ${error.message}`);
  }
  return Boolean(data);
}

module.exports = {
  normalizeCode,
  resolveAgencyCode,
  previewAgency,
  reserveAgency,
  releaseAgency,
};

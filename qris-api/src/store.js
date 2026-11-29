'use strict';

/**
 * store.js — Supabase service-role data access for the Sensoria QRIS API.
 *
 * Owns exactly two of the qris-api tables (migration 20260914_qris_api.sql):
 *
 *   qris_merchants — one row per linked GoBiz merchant account (web session):
 *                    tokens + PERSISTENT device_id + static QRIS payload.
 *   qris_orders    — payment intents: QR state + FIFO matching state. The
 *                    MONEY ledger is public.transactions; this module only
 *                    writes ledger rows at checkout (status='pending') and
 *                    settles them through the settle_transaction RPC.
 *
 * SECURITY: this module requires the SERVICE ROLE key and must only ever be
 * imported from server code (qris-api service / worker). The service role
 * bypasses RLS — the mobile app never touches these tables; it talks to the
 * HTTP endpoints and re-reads its own entitlements.
 *
 * CONCURRENCY contract (FIFO matcher, blueprint §3.2):
 *   One GoBiz journal reference settles exactly one order. The claim is a
 *   conditional UPDATE guarded on `matched_journal_id IS NULL` — under two
 *   workers racing on the same journal, exactly one UPDATE reports count=1
 *   and the loser gets count=0 and skips. Do NOT replace with
 *   select-then-update.
 */

const { createClient } = require('@supabase/supabase-js');
const { GoBizClient, isAuthError } = require('./gobiz');

/**
 * Node 20 (production runtime) has no native WebSocket; @supabase/realtime-js
 * throws "Node.js 20 detected without native WebSocket support" straight from
 * createClient(). Feed it the `ws` package as transport on such runtimes —
 * on Node 22+ (native WebSocket) this resolves to undefined and the client
 * uses its default. Keeps `npm ci` installs bootable across supabase-js
 * versions regardless of their Node engine floor.
 */
function resolveWebSocketTransport() {
  if (typeof WebSocket !== 'undefined') return undefined;
  try {
    // eslint-disable-next-line global-require
    return require('ws');
  } catch (err) {
    throw new Error(
      'store: runtime Node tanpa native WebSocket — upgrade ke Node 22+ atau install package "ws".'
    );
  }
}

const QRIS_CHECKOUT_TTL_MINUTES = parseInt(process.env.QRIS_CHECKOUT_TTL_MINUTES || '15', 10);

/** Injectable for tests — defaults to the real GoBiz SDK client. */
let goBizFactory = (opts) => new GoBizClient(opts);
/** Injectable for tests — default refresh via the SDK (same device id!). */
let defaultRefresh = async (refreshToken, deviceId) => {
  const client = goBizFactory({ deviceId });
  const out = await client.refreshToken(refreshToken);
  return { accessToken: out.accessToken, refreshToken: out.refreshToken };
};

// ---------------------------------------------------------------------------
// Client factory
// ---------------------------------------------------------------------------

/**
 * Build the store. Reads SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and
 * SUPABASE_SERVICE_ROLE_KEY — either from the explicit opts or the env.
 * Throws loudly at boot when the service key is missing: silently running
 * without settlement would be a money bug.
 *
 * @param {{ url?: string, serviceKey?: string, client?: object }} [opts]
 *        `client` injects a ready Supabase client (tests).
 */
function createStore(opts = {}) {
  const url = opts.url || process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = opts.serviceKey || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('store: SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY wajib di-set (service role).');
  }
  const wsTransport = resolveWebSocketTransport();
  const db =
    opts.client ||
    createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { 'X-Client-Info': 'sensoria-qris-api/1.0' } },
      ...(wsTransport ? { realtime: { transport: wsTransport } } : {}),
    });

  let hasCreateOrderRpc = true;

  async function createOrderWithLedgerCached(dbArg, params) {
    const out = await createOrderWithLedger(dbArg, params, {
      useRpc: hasCreateOrderRpc,
      onRpcMissing: () => {
        hasCreateOrderRpc = false;
      },
    });
    return out;
  }

  return {
    db,
    // -- merchants ----------------------------------------------------------
    getMerchantByPhone,
    getMerchantByMerchantId,
    getMerchantByDbId,
    listActiveMerchants,
    listAllMerchants,
    listMerchantsWithPendingOrders,
    saveOtpSession,
    linkMerchant,
    saveMerchantTokens,
    markMerchantTokenExpired,
    setMerchantStaticQris,
    touchMerchantSync,
    setMerchantStatus,
    // -- orders -------------------------------------------------------------
    createOrderWithLedger: createOrderWithLedgerCached,
    getOrderByRef,
    getOrderById,
    getTransactionStatus,
    listPendingOrdersForMerchant,
    listStalePendingOrders,
    expireOrder,
    markOrderFailed,
    attachQrToOrder,
    attachProviderRefToOrder,
    listPendingProviderOrders,
    countRecentOrdersForDevice,
    findReusableOrderForDevice,
    findRecentPaidOrderForDevice,
    // -- settlement ---------------------------------------------------------
    claimJournal,
    settleOrder,
    markOrderPaid,
    listStrandedSettlements,
    // -- checkout (routes) --------------------------------------------------
    getChildDevice,
    resolveCheckoutChildDevice,
    getPlan,
    pickMerchantForCheckout,
    // -- session guard ------------------------------------------------------
    withAccessToken,
    // -- public agency onboarding -------------------------------------------
    submitAgencyApplication,
    // -- checkout helpers (exported module-level too) ------------------------
    orderExpiresAt,
    newTransactionRef,
  };
}

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Uniform Supabase error → Error with the Postgrest code attached (strips HTML error pages). */
function dbErr(operation, error) {
  const rawMsg = String(error?.message || error || 'Database error');
  const cleanMsg = /<!doctype|<html/i.test(rawMsg)
    ? 'Upstream Supabase/Cloudflare HTTP error (HTML response truncated)'
    : rawMsg.slice(0, 300);
  const e = new Error(`store.${operation}: ${cleanMsg}`);
  e.code = error?.code;
  e.details = error?.details;
  e.hint = error?.hint;
  return e;
}

function orderExpiresAt(now = new Date()) {
  return new Date(now.getTime() + QRIS_CHECKOUT_TTL_MINUTES * 60 * 1000).toISOString();
}

/** AAC-<yyyymmdd>-<6 hex> — THE key joining qris_orders ↔ public.transactions. */
function newTransactionRef(now = new Date()) {
  const ymd = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}`;
  return `AAC-${ymd}-${cryptoRandHex(3).toUpperCase()}`;
}

function cryptoRandHex(bytes) {
  // node:crypto without pulling the module into every test context — lazily.
  const { randomBytes } = require('node:crypto');
  return randomBytes(bytes).toString('hex');
}

/** Same field list as the migration, used by every merchant read. */
const MERCHANT_COLUMNS =
  'id, merchant_id, merchant_name, phone, device_id, access_token, refresh_token, token_updated_at, static_qris, static_qris_source, static_qris_set_at, status, last_sync, created_at, updated_at';

const ORDER_COLUMNS =
  'id, transaction_ref, child_device_id, plan_id, plan_kind, amount, currency, merchant_db_id, qr_string, status, matched_journal_id, raw_journal, original_amount, discount_amount, discount_code_id, expires_at, paid_at, created_at, updated_at';

// ---------------------------------------------------------------------------
// Merchants — session & tokens
// ---------------------------------------------------------------------------

/** The row for a phone (bare digits, e.g. '812…'), or null. */
async function getMerchantByPhone(db, phone) {
  const { data, error } = await db
    .from('qris_merchants')
    .select(MERCHANT_COLUMNS)
    .eq('phone', phone)
    .maybeSingle();
  if (error) throw dbErr('getMerchantByPhone', error);
  return data;
}

/** The row for the GoBiz identity (users/me merchant_id), or null. */
async function getMerchantByMerchantId(db, merchantId) {
  const { data, error } = await db
    .from('qris_merchants')
    .select(MERCHANT_COLUMNS)
    .eq('merchant_id', merchantId)
    .maybeSingle();
  if (error) throw dbErr('getMerchantByMerchantId', error);
  return data;
}

async function getMerchantByDbId(db, id) {
  const { data, error } = await db.from('qris_merchants').select(MERCHANT_COLUMNS).eq('id', id).maybeSingle();
  if (error) throw dbErr('getMerchantByDbId', error);
  return data;
}

/** All merchants eligible for polling (active or token-expired-but-retryable). */
async function listActiveMerchants(db) {
  const { data, error } = await db
    .from('qris_merchants')
    .select(MERCHANT_COLUMNS)
    .in('status', ['active', 'token_expired'])
    .order('created_at', { ascending: true });
  if (error) throw dbErr('listActiveMerchants', error);
  return data || [];
}

/** All merchants regardless of status (for dashboard status summary). */
async function listAllMerchants(db) {
  const { data, error } = await db
    .from('qris_merchants')
    .select(MERCHANT_COLUMNS)
    .order('created_at', { ascending: true });
  if (error) throw dbErr('listAllMerchants', error);
  return data || [];
}

/** SMART SELECTION: only merchants that currently hold unexpired PENDING orders. */
async function listMerchantsWithPendingOrders(db) {
  const { data, error } = await db
    .from('qris_orders')
    .select('merchant_db_id')
    .eq('status', 'pending')
    .gt('expires_at', new Date().toISOString())
    .not('merchant_db_id', 'is', null);
  if (error) throw dbErr('listMerchantsWithPendingOrders', error);

  const ids = [...new Set((data || []).map((r) => r.merchant_db_id).filter(Boolean))];
  if (ids.length === 0) return [];

  const { data: merchants, error: mErr } = await db
    .from('qris_merchants')
    .select(MERCHANT_COLUMNS)
    .in('id', ids)
    .neq('status', 'disabled');
  if (mErr) throw dbErr('listMerchantsWithPendingOrders(merchants)', mErr);
  return merchants || [];
}

/**
 * Remember the FRESH device_id of an in-progress OTP link, per phone.
 *
 * "Pola asli" (blueprint §4.3): the otp_token + device_id travel to the
 * admin dashboard and MUST come back on /verify — this call only pre-warms
 * device persistence for ALREADY-LINKED rows. It deliberately does NOT touch
 * access/refresh tokens: an abandoned re-link must leave the live session
 * intact, and the CHECK constraint on qris_merchants.status has no
 * 'pending_link' state for a token-less skeleton row. For a never-linked
 * phone this is a no-op (returns null) — linkMerchant() does the first write.
 */
async function saveOtpSession(db, { phone, deviceId }) {
  const existing = await getMerchantByPhone(db, phone);
  if (!existing) return null;
  const { data, error } = await db
    .from('qris_merchants')
    .update({ device_id: deviceId, updated_at: new Date().toISOString() })
    .eq('id', existing.id)
    .select(MERCHANT_COLUMNS)
    .single();
  if (error) throw dbErr('saveOtpSession', error);
  return data;
}

/**
 * Persist a fully verified link: verifyOtp → getMe succeeded.
 * When the account already exists (same GoBiz merchant_id) we UPDATE the
 * session (tokens + PERSISTENT device_id + status) instead of inserting.
 */
async function linkMerchant(db, { merchantId, merchantName, phone, deviceId, accessToken, refreshToken }) {
  const now = new Date().toISOString();
  const existing = await getMerchantByMerchantId(db, merchantId);
  if (existing) {
    const { data, error } = await db
      .from('qris_merchants')
      .update({
        merchant_name: merchantName,
        phone,
        device_id: deviceId,
        access_token: accessToken,
        refresh_token: refreshToken,
        token_updated_at: now,
        status: 'active',
        updated_at: now,
      })
      .eq('id', existing.id)
      .select(MERCHANT_COLUMNS)
      .single();
    if (error) throw dbErr('linkMerchant(update)', error);
    return { row: data, linked: false };
  }
  const { data, error } = await db
    .from('qris_merchants')
    .insert({
      merchant_id: merchantId,
      merchant_name: merchantName,
      phone,
      device_id: deviceId,
      access_token: accessToken,
      refresh_token: refreshToken,
      token_updated_at: now,
      status: 'active',
    })
    .select(MERCHANT_COLUMNS)
    .single();
  if (error) throw dbErr('linkMerchant(insert)', error);
  return { row: data, linked: true };
}

/** Rotate tokens after a successful refresh. Keeps the old refresh token when GoBiz did not rotate. */
async function saveMerchantTokens(db, merchantDbId, { accessToken, refreshToken }) {
  const now = new Date().toISOString();
  const { data, error } = await db
    .from('qris_merchants')
    .update({
      ...(accessToken ? { access_token: accessToken } : {}),
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
      token_updated_at: now,
      status: 'active',
      updated_at: now,
    })
    .eq('id', merchantDbId)
    .select(MERCHANT_COLUMNS)
    .single();
  if (error) throw dbErr('saveMerchantTokens', error);
  return data;
}

/** Refresh failed hard (401/403) — flag for the dashboard; polling stops. */
async function markMerchantTokenExpired(db, merchantDbId) {
  const { data, error } = await db
    .from('qris_merchants')
    .update({ status: 'token_expired', updated_at: new Date().toISOString() })
    .eq('id', merchantDbId)
    .select('id, status')
    .single();
  if (error) throw dbErr('markMerchantTokenExpired', error);
  return data;
}

/**
 * Validate + store the STATIC QRIS payload for a merchant.
 * `validate` is injected (emv.validateStaticQRIS) to keep this module
 * dependency-light and testable. `source` mirrors the migration's CHECK:
 * 'paste' (default) or 'image' (decoded server-side from an upload).
 * Returns the updated row.
 */
async function setMerchantStaticQris(db, merchantDbId, payload, validate, source = 'paste') {
  const verdict = validate(payload);
  if (!verdict.ok) {
    const e = new Error(verdict.reason);
    e.code = 'INVALID_QRIS';
    throw e;
  }
  const { data, error } = await db
    .from('qris_merchants')
    .update({
      static_qris: payload,
      static_qris_source: source === 'image' ? 'image' : 'paste',
      static_qris_set_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', merchantDbId)
    .select(MERCHANT_COLUMNS)
    .single();
  if (error) throw dbErr('setMerchantStaticQris', error);
  return data;
}

async function touchMerchantSync(db, merchantDbId) {
  const { error } = await db
    .from('qris_merchants')
    .update({ last_sync: new Date().toISOString() })
    .eq('id', merchantDbId);
  if (error) throw dbErr('touchMerchantSync', error);
}

async function setMerchantStatus(db, merchantDbId, status) {
  const { data, error } = await db
    .from('qris_merchants')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', merchantDbId)
    .select('id, status')
    .single();
  if (error) throw dbErr('setMerchantStatus', error);
  return data;
}

// ---------------------------------------------------------------------------
// Checkout-side lookups (routes/mobile.js)
// ---------------------------------------------------------------------------

/**
 * The devices row for a checkout request, or null. Returns id/role only —
 * the route enforces role === 'Child' (payments belong to child devices).
 */
async function getChildDevice(db, deviceId) {
  if (typeof deviceId !== 'string' || !UUID_RE.test(deviceId)) return null;
  const { data, error } = await db
    .from('devices')
    .select('id, role')
    .eq('id', deviceId)
    .maybeSingle();
  if (error) throw dbErr('getChildDevice', error);
  return data;
}

/**
 * Resolve the target Child device for checkout.
 * - If `deviceId` is a Child → returns `{ id, role: 'Child' }`.
 * - If `deviceId` is a Parent → resolves its linked `child_device_id` from
 *   `family_links` so Parent-mode purchases work seamlessly without breaking
 *   existing APK clients.
 * - Returns `{ id, role: 'Parent' }` when unlinked (rejected 403 by route),
 *   or `null` when device does not exist.
 */
async function resolveCheckoutChildDevice(db, deviceId) {
  const device = await getChildDevice(db, deviceId);
  if (!device) return null;
  if (device.role === 'Child') return device;
  if (device.role === 'Parent') {
    const { data: link, error } = await db
      .from('family_links')
      .select('child_device_id')
      .eq('parent_device_id', device.id)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw dbErr('resolveCheckoutChildDevice', error);
    if (link && link.child_device_id) {
      return { id: link.child_device_id, role: 'Child', resolvedFromParent: device.id };
    }
  }
  return device;
}

/** The plans row — server-side pricing source. Never trust a client amount. */
async function getPlan(db, planId) {
  if (typeof planId !== 'string' || !UUID_RE.test(planId)) return null;
  const { data, error } = await db
    .from('plans')
    .select('id, name, kind, price, price_myr, price_sgd, price_bnd, price_usd, currency, is_active, duration_months')
    .eq('id', planId)
    .maybeSingle();
  if (error && error.code === '42703') {
    const legacy = await db
      .from('plans')
      .select('id, name, kind, price, currency, is_active, duration_months')
      .eq('id', planId)
      .maybeSingle();
    if (legacy.error) throw dbErr('getPlan', legacy.error);
    return legacy.data;
  }
  if (error) throw dbErr('getPlan', error);
  return data;
}

/**
 * Which linked merchant should host this checkout? The first ACTIVE merchant
 * carrying a static QRIS payload (oldest first — the deliberate one-account
 * posture of blueprint §5.1). `null` → checkout is refused with NO_MERCHANT;
 * settling existing orders keeps working via withAccessToken regardless.
 */
async function pickMerchantForCheckout(db) {
  const { data, error } = await db
    .from('qris_merchants')
    .select(MERCHANT_COLUMNS)
    .eq('status', 'active')
    .not('static_qris', 'is', null)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw dbErr('pickMerchantForCheckout', error);
  return data;
}

// ---------------------------------------------------------------------------
// Orders — checkout lifecycle
// ---------------------------------------------------------------------------

/**
 * ATOMIC checkout: one ledger row (pending) + one order row, sharing the
 * freshly generated transaction_ref. Uses an RPC when available
 * (create_qris_order), else the two-insert fallback with ref collision retry.
 *
 * `amount` and `planKind` MUST come from the plans row server-side — this
 * function never accepts money data from a client.
 *
 * Returns the created order row.
 */
async function createOrderWithLedger(db, {
  childDeviceId,
  planId,
  planKind,
  amount,
  merchantDbId = null,
  expiresAt = null,
  currency = 'IDR',
  paymentGateway = 'qris',
  transactionRef = null,
  discount = null,
  display = null,
}, rpcOpts = {}) {
  const ref = transactionRef || newTransactionRef();
  const expires = expiresAt || orderExpiresAt();
  const nowIso = new Date().toISOString();
  const discountPatch = discount
    ? {
        original_amount: discount.originalAmount,
        discount_amount: discount.discountAmount,
        discount_code_id: discount.codeId,
      }
    : null;
  const displayPatch = display && display.displayCurrency
    ? {
        display_currency: display.displayCurrency,
        display_amount: display.displayAmount,
        fx_rate_to_idr: display.fxRateToIdr || 1,
      }
    : null;

  async function applyDisplayPatch(targetRef) {
    if (!displayPatch) return;
    const { error: tDispErr } = await db.from('transactions').update(displayPatch).eq('transaction_ref', targetRef);
    if (tDispErr && tDispErr.code !== '42703') throw dbErr('createOrderWithLedger(displayTx)', tDispErr);
    const { error: oDispErr } = await db.from('qris_orders').update(displayPatch).eq('transaction_ref', targetRef);
    if (oDispErr && oDispErr.code !== '42703') throw dbErr('createOrderWithLedger(displayOrder)', oDispErr);
  }

  if (rpcOpts.useRpc !== false) {
    const rpc = await db.rpc('create_qris_order', {
      p_transaction_ref: ref,
      p_child_device_id: childDeviceId,
      p_plan_id: planId,
      p_plan_kind: planKind,
      p_amount: amount,
      p_merchant_db_id: merchantDbId,
      p_expires_at: expires,
    });
    if (!rpc.error) {
      const patch = {};
      if (currency && currency !== 'IDR') patch.currency = currency;
      if (discountPatch) Object.assign(patch, discountPatch);
      if (Object.keys(patch).length > 0) {
        const { error: tPatchErr } = await db.from('transactions').update(patch).eq('transaction_ref', ref);
        if (tPatchErr) throw dbErr('createOrderWithLedger(patchTx)', tPatchErr);
        const { error: oPatchErr } = await db.from('qris_orders').update(patch).eq('transaction_ref', ref);
        if (oPatchErr) throw dbErr('createOrderWithLedger(patchOrder)', oPatchErr);
      }
      await applyDisplayPatch(ref);
      return displayPatch ? { ...rpc.data, ...displayPatch } : rpc.data;
    }
    if (rpc.error.code !== '42883' && rpc.error.code !== 'PGRST202') {
      throw dbErr('createOrderWithLedger(rpc)', rpc.error);
    }
    if (typeof rpcOpts.onRpcMissing === 'function') rpcOpts.onRpcMissing();
  }

  const maxAttempts = transactionRef ? 1 : 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const useRef = attempt === 1 || transactionRef ? ref : newTransactionRef();
    const { error: tErr } = await db.from('transactions').insert({
      transaction_ref: useRef,
      child_device_id: childDeviceId,
      plan_id: planId,
      amount,
      currency: currency || 'IDR',
      status: 'pending',
      payment_gateway: paymentGateway,
      ...(discountPatch || {}),
    });
    if (tErr) {
      if (tErr.code === '23505') continue;
      throw dbErr('createOrderWithLedger(ledger)', tErr);
    }

    const { data: order, error: oErr } = await db
      .from('qris_orders')
      .insert({
        transaction_ref: useRef,
        child_device_id: childDeviceId,
        plan_id: planId,
        plan_kind: planKind,
        amount,
        currency: currency || 'IDR',
        merchant_db_id: merchantDbId,
        status: 'pending',
        expires_at: expires,
        created_at: nowIso,
        updated_at: nowIso,
        ...(discountPatch || {}),
      })
      .select(ORDER_COLUMNS)
      .single();
    if (oErr) {
      // Best-effort cleanup so a failed order insert never leaves an orphan pending ledger row.
      await db.from('transactions').update({ status: 'failed', updated_at: nowIso }).eq('transaction_ref', useRef).eq('status', 'pending');
      throw dbErr('createOrderWithLedger(order)', oErr);
    }
    await applyDisplayPatch(useRef);
    return displayPatch ? { ...order, ...displayPatch } : order;
  }
  throw new Error('createOrderWithLedger: transaction_ref collision berulang (coba lagi).');
}

async function getOrderByRef(db, transactionRef) {
  const { data, error } = await db.from('qris_orders').select(ORDER_COLUMNS).eq('transaction_ref', transactionRef).maybeSingle();
  if (error) throw dbErr('getOrderByRef', error);
  return data;
}

async function getOrderById(db, orderId) {
  const { data, error } = await db.from('qris_orders').select(ORDER_COLUMNS).eq('id', orderId).maybeSingle();
  if (error) throw dbErr('getOrderById', error);
  return data;
}

async function getTransactionStatus(db, transactionRef) {
  const { data, error } = await db
    .from('transactions')
    .select('status, paid_at')
    .eq('transaction_ref', transactionRef)
    .maybeSingle();
  if (error) throw dbErr('getTransactionStatus', error);
  return data;
}

/** FIFO input: pending orders of one merchant, oldest first. */
async function listPendingOrdersForMerchant(db, merchantDbId) {
  const { data, error } = await db
    .from('qris_orders')
    .select(ORDER_COLUMNS)
    .eq('merchant_db_id', merchantDbId)
    .eq('status', 'pending')
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: true });
  if (error) throw dbErr('listPendingOrdersForMerchant', error);
  return data || [];
}

/**
 * EXPIRY PASS input: pending orders whose TTL has passed AND have NO claimed
 * journal (stranded orders with matched_journal_id IS NOT NULL must be
 * reconciled, never expired!). Bounded per sweep.
 */
async function listStalePendingOrders(db, limit = 200) {
  const { data, error } = await db
    .from('qris_orders')
    .select(ORDER_COLUMNS)
    .eq('status', 'pending')
    .is('matched_journal_id', null)
    .lte('expires_at', new Date().toISOString())
    .order('expires_at', { ascending: true })
    .limit(limit);
  if (error) throw dbErr('listStalePendingOrders', error);
  return data || [];
}

/**
 * Expire one unclaimed order: qris_orders.status → 'expired' AND ledger → 'failed'.
 * Guarded on status='pending' AND matched_journal_id IS NULL so a paid-but-unreconciled
 * order can never be overwritten.
 */
async function expireOrder(db, orderId) {
  const nowIso = new Date().toISOString();
  const { data, error } = await db
    .from('qris_orders')
    .update({ status: 'expired', updated_at: nowIso })
    .eq('id', orderId)
    .eq('status', 'pending')
    .is('matched_journal_id', null)
    .select('id, transaction_ref')
    .maybeSingle();
  if (error) throw dbErr('expireOrder', error);
  if (!data) return null;

  const { error: txErr } = await db
    .from('transactions')
    .update({ status: 'failed', updated_at: nowIso })
    .eq('transaction_ref', data.transaction_ref)
    .eq('status', 'pending');
  if (txErr) throw dbErr('expireOrder(ledger)', txErr);
  return data;
}

async function markOrderFailed(db, orderId) {
  const nowIso = new Date().toISOString();
  const { data, error } = await db
    .from('qris_orders')
    .update({ status: 'failed', updated_at: nowIso })
    .eq('id', orderId)
    .eq('status', 'pending')
    .select('id, transaction_ref, status')
    .maybeSingle();
  if (error) throw dbErr('markOrderFailed', error);
  return data;
}

async function attachQrToOrder(db, orderId, qrString, merchantDbId) {
  const { data, error } = await db
    .from('qris_orders')
    .update({ qr_string: qrString, merchant_db_id: merchantDbId, updated_at: new Date().toISOString() })
    .eq('id', orderId)
    .select('id, qr_string')
    .single();
  if (error) throw dbErr('attachQrToOrder', error);
  return data;
}

async function attachProviderRefToOrder(db, orderId, providerRef) {
  const { data, error } = await db
    .from('qris_orders')
    .update({ raw_journal: providerRef, updated_at: new Date().toISOString() })
    .eq('id', orderId)
    .select('id, raw_journal')
    .single();
  if (error) throw dbErr('attachProviderRefToOrder', error);
  return data;
}

async function listPendingProviderOrders(db, provider, limit = 200) {
  const { data, error } = await db
    .from('qris_orders')
    .select(ORDER_COLUMNS)
    .eq('status', 'pending')
    .gt('expires_at', new Date().toISOString())
    .not('raw_journal', 'is', null)
    .order('created_at', { ascending: true })
    .limit(limit);
  if (error) throw dbErr('listPendingProviderOrders', error);
  return (data || []).filter((o) => o.raw_journal && o.raw_journal.provider === provider);
}

/**
 * RELOAD SAFETY — one pending order per (device, plan) [optionally matching discountCodeId].
 * If `discountCodeId` is provided, only reuses an existing pending order that already
 * reserved that exact discount_code_id so reload never consumes a second quota.
 */
async function findReusableOrderForDevice(db, childDeviceId, planId, amount, discountCodeId = null) {
  let query = db
    .from('qris_orders')
    .select(ORDER_COLUMNS)
    .eq('child_device_id', childDeviceId)
    .eq('plan_id', planId)
    .eq('status', 'pending')
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: true })
    .limit(1);
  if (discountCodeId) {
    query = query.eq('discount_code_id', discountCodeId);
  }
  const { data, error } = await query.maybeSingle();
  if (error) throw dbErr('findReusableOrderForDevice', error);
  const order = data || null;
  if (!order) return null;
  if (amount === null || amount === undefined) return order;
  return Number(order.amount) === Number(amount) ? order : null;
}

/** Detect a just-paid order for (device, plan) so a browser reload redirects to /done instead of creating a duplicate. */
async function findRecentPaidOrderForDevice(db, childDeviceId, planId, sinceMs = 2 * 60 * 1000) {
  const since = new Date(Date.now() - sinceMs).toISOString();
  const { data, error } = await db
    .from('qris_orders')
    .select('id, transaction_ref, paid_at')
    .eq('child_device_id', childDeviceId)
    .eq('plan_id', planId)
    .eq('status', 'paid')
    .gte('paid_at', since)
    .order('paid_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw dbErr('findRecentPaidOrderForDevice', error);
  return data || null;
}

/** Simple per-device rate signal for the checkout endpoint. */
async function countRecentOrdersForDevice(db, childDeviceId, sinceMs = 10 * 60 * 1000) {
  const since = new Date(Date.now() - sinceMs).toISOString();
  const { count, error } = await db
    .from('qris_orders')
    .select('id', { count: 'exact', head: true })
    .eq('child_device_id', childDeviceId)
    .gte('created_at', since);
  if (error) throw dbErr('countRecentOrdersForDevice', error);
  return count || 0;
}

// ---------------------------------------------------------------------------
// Settlement — FIFO claim + settle_transaction
// ---------------------------------------------------------------------------

/**
 * Run `fn` with a GoBiz client bound to the merchant's CURRENT access token,
 * implementing the blueprint §3.4 pattern:
 *
 *   try → 401 → refreshToken (SAME persistent device id) → save → retry ONCE
 *
 * `refresh` is injected (default: gobiz.GoBizClient.refreshToken) so tests and
 * callers can reuse it; a null refreshToken or a failed refresh throws
 * MERCHANT_TOKEN_EXPIRED after flagging the merchant token_expired — the
 * worker then skips this merchant until an admin re-links.
 */
async function withAccessToken(db, merchantDbId, fn, { refresh = defaultRefresh } = {}) {
  const merchant = await getMerchantByDbId(db, merchantDbId);
  if (!merchant) {
    const e = new Error(`withAccessToken: merchant ${merchantDbId} tidak ditemukan.`);
    e.code = 'MERCHANT_NOT_FOUND';
    throw e;
  }
  const client = goBizFactory({ deviceId: merchant.device_id, accessToken: merchant.access_token });

  try {
    return await fn(client, 1);
  } catch (err) {
    if (!isAuthError(err)) throw err;
    if (!merchant.refresh_token) {
      await markMerchantTokenExpired(db, merchantDbId);
      const e = new Error(`Merchant ${merchant.merchant_id} kehilangan refresh token — perlu link ulang.`);
      e.code = 'MERCHANT_TOKEN_EXPIRED';
      throw e;
    }
    try {
      const { accessToken, refreshToken } = await refresh(merchant.refresh_token, merchant.device_id);
      await saveMerchantTokens(db, merchantDbId, { accessToken, refreshToken });
      client.setAccessToken(accessToken);
      return await fn(client, 2); // the one and only retry
    } catch (refreshErr) {
      await markMerchantTokenExpired(db, merchantDbId);
      const e = new Error(
        `Refresh token merchant ${merchant.merchant_id} gagal: ${refreshErr.message} — perlu link ulang.`,
      );
      e.code = 'MERCHANT_TOKEN_EXPIRED';
      e.cause = refreshErr;
      throw e;
    }
  }
}
/**
 * Claim a journal reference for one order. ATOMIC under concurrency:
 *   • .is('matched_journal_id', null) — not already settled by another order
 *   • .eq('status', 'pending')        — still payable
 *   • .eq('id', orderId)              — the intended FIFO winner
 * Returns true when THIS call won the journal (count === 1).
 *
 * `amount` is re-checked in the WHERE on purpose: nominal must equal at claim
 * time, not only at candidate-selection time (cheap defence against a stale
 * order being mutated between select and claim). The journal JSON is stored
 * alongside the lock so admin support sees the evidence even if the RPC
 * settlement below fails and must be retried.
 */
async function claimJournal(db, orderId, { journalId, amount, rawJournal = null }) {
  const nowIso = new Date().toISOString();
  // maybeSingle: zero matched rows → data null (the "lost the race" outcome),
  // never an exception.
  const { data, error } = await db
    .from('qris_orders')
    .update({ matched_journal_id: journalId, raw_journal: rawJournal, updated_at: nowIso })
    .eq('id', orderId)
    .eq('status', 'pending')
    .eq('amount', amount)
    .is('matched_journal_id', null)
    .select('id, transaction_ref')
    .maybeSingle();

  if (error) {
    if (error.code === 'PGRST116') return false; // defensive; maybeSingle already maps this
    if (error.code === '23505') return false; // UNIQUE(matched_journal_id): another order already owns this journal
    throw dbErr('claimJournal', error);
  }
  return Boolean(data);
}

/**
 * Settle a claimed order through the kind-aware RPC (migration 20260914):
 * ledger pending→paid + apply_plan_purchase OR apply_parent_slot_purchase.
 * Idempotent — replays return false without touching anything.
 * `rawJournal` is stored on the ledger row for admin inspection.
 */
async function settleOrder(db, transactionRef, rawJournal) {
  const { data, error } = await db.rpc('settle_transaction', {
    p_transaction_ref: transactionRef,
    p_raw_payload: rawJournal ?? null,
  });
  if (error) throw dbErr('settleOrder', error);
  return Boolean(data);
}

/**
 * Mirror the ledger's paid state onto qris_orders after a successful
 * settle_transaction: status='paid' + paid_at, guarded on the journal claim
 * so two racers can't both "finish" the order. The guarded .eq('status',
 * 'pending') makes replays no-ops.
 */
async function markOrderPaid(db, orderId, journalId, paidAt = new Date()) {
  const nowIso = paidAt instanceof Date ? paidAt.toISOString() : String(paidAt);
  const { data, error } = await db
    .from('qris_orders')
    .update({ status: 'paid', paid_at: nowIso, updated_at: nowIso })
    .eq('id', orderId)
    .eq('status', 'pending')
    .eq('matched_journal_id', journalId)
    .select('id, transaction_ref, status, paid_at')
    .maybeSingle();
  if (error) throw dbErr('markOrderPaid', error);
  return data;
}

/**
 * C-5 — STRANDED SETTLEMENT RECONCILIATION.
 *
 * A journal is CLAIMED first (matched_journal_id set) and only THEN settled
 * (settle_transaction RPC). If the RPC throws (e.g. plan deactivated
 * mid-flight — apply_plan_purchase raises), the order stays 'pending' with
 * matched_journal_id set. On the next sweep settle.js skips it (claimedRefs
 * filters it out), so it would NEVER be retried and would eventually expire
 * as 'failed' — customer paid, no subscription delivered.
 *
 * This returns exactly those stranded rows so the worker can re-attempt the
 * idempotent settle_transaction. Both the poll path and this path guard on
 * the same 'pending' state, so a row is settled at most once.
 */
async function listStrandedSettlements(db, limit = 100) {
  const { data, error } = await db
    .from('qris_orders')
    .select(ORDER_COLUMNS)
    .eq('status', 'pending')
    .not('matched_journal_id', 'is', null)
    .order('created_at', { ascending: true })
    .limit(limit);
  if (error) throw dbErr('listStrandedSettlements', error);
  return data || [];
}

/**
 * Submit a public agency application (landing page /become-agency/).
 * Rejects emails already registered as active partners or currently pending review,
 * and surfaces a clean 503 MIGRATION_REQUIRED if agency_applications is not yet migrated.
 */
async function submitAgencyApplication(db, payload) {
  const email = String(payload.contact_email || '').trim().toLowerCase();

  const { data: existingUser, error: userErr } = await db
    .from('agency_users')
    .select('email')
    .eq('email', email)
    .maybeSingle();
  if (userErr && userErr.code !== '42P01' && userErr.code !== 'PGRST205') {
    throw dbErr('submitAgencyApplication.userCheck', userErr);
  }
  if (existingUser) {
    const err = new Error('Email ini sudah terdaftar sebagai akun mitra Sensoria.');
    err.code = 'ALREADY_PARTNER';
    err.status = 409;
    throw err;
  }

  const { data: existingPending, error: pendErr } = await db
    .from('agency_applications')
    .select('id, status')
    .eq('contact_email', email)
    .eq('status', 'pending')
    .maybeSingle();
  if (pendErr) {
    if (pendErr.code === '42P01' || pendErr.code === 'PGRST205') {
      const err = new Error('Layanan pendaftaran mitra belum diaktifkan di database (migrasi tertunda).');
      err.code = 'MIGRATION_REQUIRED';
      err.status = 503;
      throw err;
    }
    throw dbErr('submitAgencyApplication.pendingCheck', pendErr);
  }
  if (existingPending) {
    const err = new Error('Pengajuan untuk email ini sedang menunggu peninjauan tim Sensoria.');
    err.code = 'ALREADY_PENDING';
    err.status = 409;
    throw err;
  }

  const { data, error } = await db
    .from('agency_applications')
    .insert({
      name: payload.name,
      kind: payload.kind,
      contact_name: payload.contact_name,
      contact_email: email,
      contact_phone: payload.contact_phone,
      city: payload.city,
      website_or_social: payload.website_or_social ?? null,
      estimated_reach: payload.estimated_reach ?? null,
      notes: payload.notes ?? null,
      status: 'pending',
      source_ip: payload.source_ip ?? null,
    })
    .select('id, status, created_at')
    .single();

  if (error) {
    if (error.code === '23505') {
      const err = new Error('Pengajuan untuk email ini sedang menunggu peninjauan tim Sensoria.');
      err.code = 'ALREADY_PENDING';
      err.status = 409;
      throw err;
    }
    throw dbErr('submitAgencyApplication.insert', error);
  }
  return data;
}

module.exports = {
  createStore,
  // test seams
  _setGoBizFactory: (fn) => {
    goBizFactory = fn;
  },
  _setDefaultRefresh: (fn) => {
    defaultRefresh = fn;
  },
  // exposed for tests / ad-hoc tooling
  newTransactionRef,
  orderExpiresAt,
  QRIS_CHECKOUT_TTL_MINUTES,
};

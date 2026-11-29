'use strict';

/**
 * providers.js — multi-provider payment gateway layer (Indonesia + Malaysia).
 *
 * One fulfilment contract, many providers:
 *
 *   qris-gobiz   region ID + MY  currency IDR  → dynamic QRIS rendered IN
 *                 the browser page; settlement via GoBiz journal polling
 *                 (existing settle.js machinery — worker + instantVerify).
 *                 MALAYSIA PAYES THROUGH THE SAME QRIS RAIL: QRIS is now
 *                 interoperable cross-border (QRIS Global), so a Malaysian
 *                 bank/e-wallet app (DuitNow) scans the same dynamic QR and
 *                 converts IDR→MYR on the payer's side. The merchant ledger
 *                 stays IDR — no MYR plans, no second gateway.
 *   toyyibpay    DORMANT — kept for rollback only. It was the MY gateway
 *                 (FPX / card / DuitNow QR via toyyibPay) before QRIS went
 *                 global. Not listed as any region's default anymore; it
 *                 still works when a request explicitly passes
 *                 provider=toyyibpay, and its webhook stays registered.
 *
 * Invariants carried over from the QRIS-only build (blueprint §4.5):
 *   • The AMOUNT never comes from the client — resolved from plans.price.
 *   • The device must exist and be a Child device; the plan must be active.
 *   • Ledger rows are created pending and only settle_transaction() (kind-aware,
 *     idempotent RPC) flips them to paid — identical fulfilment for both
 *     providers, so entitlements behave the same in both countries.
 *
 * Currency discipline: BOTH regions list IDR plans (QRIS global converts on
 * the payer's side). A plan's currency selects the provider — a plan row can
 * never be paid through a provider whose currency mismatches the plan (web.js
 * guards this), so an MYR plan can never produce a mislabeled IDR QR.
 */

const { staticToDynamic } = require('./emv');
const toyyibpay = require('./toyyibpay');

/** Human-readable provider + region labels for the checkout page. */
const PROVIDERS = {
  'qris-gobiz': { id: 'qris-gobiz', region: 'ID', currency: 'IDR', label: 'QRIS' },
  // DORMANT: rollback path only — no region defaults to this anymore.
  toyyibpay: { id: 'toyyibpay', region: 'MY', currency: 'MYR', label: 'DuitNow QR / FPX / Card' },
};

const DEFAULT_ID_PROVIDER = 'qris-gobiz';
const DEFAULT_MY_PROVIDER = 'qris-gobiz'; // QRIS global — same rail as ID.

const DEFAULT_CURRENCY_RATES = {
  IDR: 1,
  MYR: 3600,
  SGD: 12000,
  BND: 12000,
  USD: 16000,
};

/** Resolve which provider a (region, providerHint) pair maps to. */
function resolveProvider(region, providerHint) {
  if (providerHint && PROVIDERS[providerHint]) return PROVIDERS[providerHint];
  if (region === 'MY') return PROVIDERS[DEFAULT_MY_PROVIDER];
  return PROVIDERS[DEFAULT_ID_PROVIDER];
}

/**
 * Reads QRIS Global reference conversion rates (`currency_configs.qris_rate_to_idr`)
 * from the database, falling back gracefully to DEFAULT_CURRENCY_RATES when
 * running against a pre-migration database.
 */
async function getCurrencyRates(db) {
  const rates = { ...DEFAULT_CURRENCY_RATES };
  if (!db || typeof db.from !== 'function') return rates;
  try {
    const { data, error } = await db
      .from('currency_configs')
      .select('currency, qris_rate_to_idr');
    if (error || !Array.isArray(data)) return rates;
    for (const row of data) {
      const code = String(row.currency || '').toUpperCase();
      const rate = Number(row.qris_rate_to_idr);
      if (
        (code === 'IDR' || code === 'MYR' || code === 'SGD' || code === 'BND' || code === 'USD')
        && Number.isFinite(rate)
        && rate > 0
      ) {
        rates[code] = rate;
      }
    }
  } catch {
    // Table may not exist yet before migration is applied
  }
  return rates;
}

/**
 * Resolves a plan's regional display price (`IDR` | `MYR` | `SGD` | `BND` | `USD`)
 * and its exact integer IDR settlement amount for QRIS GoBiz.
 */
function resolvePlanRegionalOffer(plan, targetCurrency = 'IDR', rates = DEFAULT_CURRENCY_RATES) {
  const cleanTarget = String(targetCurrency || 'IDR').toUpperCase();
  const myrPrice = Number(plan?.price_myr);
  const sgdPrice = Number(plan?.price_sgd);
  const bndPrice = Number(plan?.price_bnd);
  const usdPrice = Number(plan?.price_usd);

  if (cleanTarget === 'MYR' && Number.isFinite(myrPrice) && myrPrice > 0) {
    const rateToIdr = Number(rates?.MYR) > 0 ? Number(rates.MYR) : DEFAULT_CURRENCY_RATES.MYR;
    return {
      displayCurrency: 'MYR',
      displayPrice: myrPrice,
      rateToIdr,
      priceIdr: Math.max(1, Math.round(myrPrice * rateToIdr)),
    };
  }

  if (cleanTarget === 'SGD' && Number.isFinite(sgdPrice) && sgdPrice > 0) {
    const rateToIdr = Number(rates?.SGD) > 0 ? Number(rates.SGD) : DEFAULT_CURRENCY_RATES.SGD;
    return {
      displayCurrency: 'SGD',
      displayPrice: sgdPrice,
      rateToIdr,
      priceIdr: Math.max(1, Math.round(sgdPrice * rateToIdr)),
    };
  }

  if (cleanTarget === 'BND' && Number.isFinite(bndPrice) && bndPrice > 0) {
    const rateToIdr = Number(rates?.BND) > 0 ? Number(rates.BND) : DEFAULT_CURRENCY_RATES.BND;
    return {
      displayCurrency: 'BND',
      displayPrice: bndPrice,
      rateToIdr,
      priceIdr: Math.max(1, Math.round(bndPrice * rateToIdr)),
    };
  }

  if (cleanTarget === 'USD' && Number.isFinite(usdPrice) && usdPrice > 0) {
    const rateToIdr = Number(rates?.USD) > 0 ? Number(rates.USD) : DEFAULT_CURRENCY_RATES.USD;
    return {
      displayCurrency: 'USD',
      displayPrice: usdPrice,
      rateToIdr,
      priceIdr: Math.max(1, Math.round(usdPrice * rateToIdr)),
    };
  }

  const idrPrice = Number(plan?.price || 0);
  return {
    displayCurrency: plan?.currency || 'IDR',
    displayPrice: idrPrice,
    rateToIdr: 1,
    priceIdr: Math.max(1, Math.round(idrPrice)),
  };
}

/**
 * Shared dynamic-QRIS order creation used by both mobile (/api/qris-checkout)
 * and browser (/pay/:token/plan/:planId). Guarantees exact integer IDR parity
 * between the QRIS payload and qris_orders.amount / transactions.amount.
 */
async function createQrisOrder(store, db, {
  device,
  plan,
  expiresAt = null,
  transactionRef = null,
  discount = null,
  display = null,
  settlementAmountIdr = null,
  reuseExisting = true,
}) {
  const rawAmount = Number.isFinite(Number(settlementAmountIdr)) && Number(settlementAmountIdr) > 0
    ? Number(settlementAmountIdr)
    : (discount ? Number(discount.finalAmount) : Number(plan.price));
  const currency = plan.currency || 'IDR';
  const amount = currency === 'IDR' ? Math.round(rawAmount) : rawAmount;
  if (!Number.isFinite(amount) || amount <= 0 || (currency === 'IDR' && !Number.isInteger(amount))) {
    const e = new Error('Harga paket tidak valid.');
    e.code = 'PLAN_PRICE_INVALID';
    e.status = 500;
    throw e;
  }

  const discountColumns = discount
    ? {
        codeId: discount.codeId,
        originalAmount: currency === 'IDR' ? Math.round(Number(discount.originalAmount)) : Number(discount.originalAmount),
        discountAmount: currency === 'IDR'
          ? Math.max(0, Math.round(Number(discount.originalAmount)) - amount)
          : Number(discount.discountAmount),
      }
    : null;

  if (reuseExisting && !discount) {
    const reusable = await store.findReusableOrderForDevice(db, device.id, plan.id, amount);
    if (reusable && reusable.merchant_db_id) {
      return { order: reusable, qrString: reusable.qr_string || null, payUrl: null, reused: true };
    }
  }

  const merchant = await store.pickMerchantForCheckout(db);
  if (!merchant || !merchant.static_qris) {
    const e = new Error('Sistem pembayaran sedang tidak tersedia. Coba lagi nanti.');
    e.code = 'NO_MERCHANT';
    e.status = 503;
    throw e;
  }

  let qrString;
  try {
    qrString = staticToDynamic(merchant.static_qris, Math.round(amount));
  } catch (err) {
    console.error('[checkout] staticToDynamic gagal:', err.message);
    const e = new Error('Sistem pembayaran sedang tidak tersedia. Coba lagi nanti.');
    e.code = 'MERCHANT_QRIS_INVALID';
    e.status = 503;
    throw e;
  }

  const order = await store.createOrderWithLedger(db, {
    childDeviceId: device.id,
    planId: plan.id,
    planKind: plan.kind || 'combo',
    amount,
    merchantDbId: merchant.id,
    expiresAt,
    currency,
    paymentGateway: 'qris',
    transactionRef,
    discount: discountColumns,
    display,
  });
  await store.attachQrToOrder(db, order.id, qrString, merchant.id);
  return { order, qrString, payUrl: null };
}

/** All active plans for a currency, cheapest first (checkout page list). */
async function listPlansForCurrency(db, currency) {
  let { data, error } = await db
    .from('plans')
    .select('id, name, description, kind, price, price_myr, price_sgd, price_bnd, price_usd, currency, duration_months')
    .eq('is_active', true)
    .eq('kind', 'combo')
    .eq('currency', currency)
    .order('price', { ascending: true });
  if (error && error.code === '42703') {
    ({ data, error } = await db
      .from('plans')
      .select('id, name, description, kind, price, currency, duration_months')
      .eq('is_active', true)
      .eq('kind', 'combo')
      .eq('currency', currency)
      .order('price', { ascending: true }));
  }
  if (error) throw new Error(`providers.listPlansForCurrency: ${error.message}`);
  if (data && data.length > 0) return data;
  if (currency === 'IDR') {
    let legacy = await db
      .from('plans')
      .select('id, name, description, kind, price, price_myr, price_sgd, price_bnd, price_usd, currency, duration_months')
      .eq('is_active', true)
      .eq('kind', 'combo')
      .order('price', { ascending: true });
    if (legacy.error && legacy.error.code === '42703') {
      legacy = await db
        .from('plans')
        .select('id, name, description, kind, price, currency, duration_months')
        .eq('is_active', true)
        .eq('kind', 'combo')
        .order('price', { ascending: true });
    }
    if (legacy.error) throw new Error(`providers.listPlansForCurrency(legacy): ${legacy.error.message}`);
    return legacy.data || [];
  }
  return [];
}

async function createOrderForProvider(store, db, {
  provider,
  device,
  plan,
  expiresAt,
  transactionRef = null,
  discount = null,
  display = null,
  settlementAmountIdr = null,
  checkoutToken = null,
}) {
  if (provider.id === 'qris-gobiz') {
    return createQrisOrder(store, db, {
      device,
      plan,
      expiresAt,
      transactionRef,
      discount,
      display,
      settlementAmountIdr,
      reuseExisting: !discount,
    });
  }

  if (provider.id === 'toyyibpay') {
    const amount = discount ? Number(discount.finalAmount) : Number(plan.price);
    if (!Number.isFinite(amount) || amount <= 0) {
      const e = new Error('Harga paket tidak valid.');
      e.code = 'PLAN_PRICE_INVALID';
      e.status = 500;
      throw e;
    }
    const discountColumns = discount
      ? {
          codeId: discount.codeId,
          originalAmount: Number(discount.originalAmount),
          discountAmount: Number(discount.discountAmount),
        }
      : null;
    const secretKey = process.env.TOYYIBPAY_SECRET_KEY;
    const categoryCode = process.env.TOYYIBPAY_CATEGORY_CODE;
    if (!secretKey || !categoryCode) {
      const e = new Error('Sistem pembayaran sedang tidak tersedia. Coba lagi nanti.');
      e.code = 'TOYYIBPAY_NOT_CONFIGURED';
      e.status = 503;
      throw e;
    }
    const order = await store.createOrderWithLedger(db, {
      childDeviceId: device.id,
      planId: plan.id,
      planKind: plan.kind || 'combo',
      amount,
      merchantDbId: null,
      expiresAt,
      currency: plan.currency || 'IDR',
      paymentGateway: 'toyyibpay',
      transactionRef,
      discount: discountColumns,
    });
    const callbackBase = process.env.PAY_WEBHOOK_BASE_URL || '';
    const pageBase = process.env.PAY_PAGE_BASE_URL || '';
    const amountCents = Math.round(amount * 100);
    const bill = await toyyibpay.createBill({
      secretKey,
      categoryCode,
      amountCents,
      externalRef: order.transaction_ref,
      billName: `Sensoria ${plan.name}`.slice(0, 30),
      description: `Sensoria AAC ${plan.duration_months} month plan`,
      payerName: 'Sensoria Parent',
      payerEmail: 'parent@aacsensoria.id',
      payerPhone: '0123456789',
      returnUrl: pageBase && checkoutToken ? `${pageBase}/pay/${encodeURIComponent(checkoutToken)}` : undefined,
      callbackUrl: callbackBase ? `${callbackBase}/api/webhook/toyyibpay` : undefined,
      expiresAt: new Date(expiresAt),
      duitNow: process.env.TOYYIBPAY_DUITNOW !== '0',
    });
    const providerRef = {
      provider: 'toyyibpay',
      billCode: bill.billCode,
      payUrl: bill.payUrl,
    };
    await store.attachProviderRefToOrder(db, order.id, providerRef);
    return { order: { ...order, raw_journal: providerRef }, qrString: null, payUrl: bill.payUrl };
  }

  const e = new Error('Penyedia pembayaran tidak dikenal.');
  e.code = 'UNKNOWN_PROVIDER';
  e.status = 400;
  throw e;
}

/**
 * MY settlement: a toyyibPay callback (or poll) proved a bill PAID.
 * Mirrors settle.js's claim-then-settle discipline WITHOUT a journal id:
 *   1. guarded claim — .eq(status,'pending'), .is(matched_journal_id,null)
 *      sets matched_journal_id = 'toyyibpay:<billCode>' (UNIQUE column doubles
 *      as a one-time lock so a double callback can never settle twice).
 *   2. settle_transaction RPC (idempotent, kind-aware).
 *   3. markOrderPaid mirror.
 * Returns 'settled' | 'already' | 'race' | 'not-found'.
 */
async function settleToyyibPayOrder(store, db, { transactionRef, billCode, rawPayload }) {
  const nowIso = new Date().toISOString();
  const journalId = `toyyibpay:${billCode || transactionRef}`;

  const existing = await store.getOrderByRef(db, transactionRef);
  if (!existing) return 'not-found';
  if (existing.status !== 'pending') return 'already';

  // Merge the payment evidence INTO the stored provider ref so the billCode
  // (needed for reconciliation/polling) is never lost when the claim lands.
  const mergedRef = {
    ...(existing.raw_journal && typeof existing.raw_journal === 'object' ? existing.raw_journal : {}),
    ...(rawPayload && typeof rawPayload === 'object' ? rawPayload : {}),
    provider: 'toyyibpay',
  };

  // Guarded claim (same shape as store.claimJournal but by ref + journal id).
  const { data: claimed, error: claimErr } = await db
    .from('qris_orders')
    .update({ matched_journal_id: journalId, raw_journal: mergedRef, updated_at: nowIso })
    .eq('transaction_ref', transactionRef)
    .eq('status', 'pending')
    .is('matched_journal_id', null)
    .select('id')
    .maybeSingle();
  if (claimErr) {
    if (claimErr.code === '23505') return 'race'; // another callback owns the bill
    throw new Error(`settleToyyibPayOrder(claim): ${claimErr.message}`);
  }
  if (!claimed) return 'race';

  try {
    await store.settleOrder(db, transactionRef, rawPayload ?? null);
  } catch (err) {
    // Claim stands (evidence saved); the worker's reconcile pass retries the
    // idempotent RPC — identical to the QRIS path's failure posture.
    console.error('[providers] settle_transaction gagal untuk', transactionRef, err.message);
    return 'pending-retry';
  }
  await store.markOrderPaid(db, existing.id, journalId, new Date());
  console.log('[providers] PAID(toyyibpay)', transactionRef, 'bill', billCode);
  return 'settled';
}

/**
 * Poll one toyyibPay bill and settle when paid. Used by (a) the worker for
 * unexpired pending MY orders and (b) an on-demand status check.
 * Never throws for gateway hiccups — returns 'error' and logs.
 */
async function pollToyyibPayOrder(store, db, order, { log = console } = {}) {
  const ref = order.raw_journal && order.raw_journal.provider === 'toyyibpay' ? order.raw_journal : null;
  if (!ref || !ref.billCode) return 'no-ref';
  const secretKey = process.env.TOYYIBPAY_SECRET_KEY;
  if (!secretKey) return 'no-config';
  try {
    const txs = await toyyibpay.getBillTransactions({ secretKey, billCode: ref.billCode });
    const paid = toyyibpay.findPaidTransaction(txs);
    if (!paid) return 'unpaid';
    const outcome = await settleToyyibPayOrder(store, db, {
      transactionRef: order.transaction_ref,
      billCode: ref.billCode,
      rawPayload: { provider: 'toyyibpay', poll: paid },
    });
    return outcome === 'pending-retry' ? 'pending-retry' : outcome;
  } catch (err) {
    log.error('[providers] pollToyyibPayOrder gagal untuk', order.transaction_ref, err.message);
    return 'error';
  }
}

module.exports = {
  PROVIDERS,
  DEFAULT_CURRENCY_RATES,
  resolveProvider,
  getCurrencyRates,
  resolvePlanRegionalOffer,
  listPlansForCurrency,
  createQrisOrder,
  createOrderForProvider,
  settleToyyibPayOrder,
  pollToyyibPayOrder,
};

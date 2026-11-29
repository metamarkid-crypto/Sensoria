'use strict';

/**
 * routes/web.js — BROWSER-facing checkout (authority = signed checkout token).
 *
 *   GET  /pay/:token                → checkout plan list (+ promo/agency code box)
 *   GET  /pay/:token/plan/:planId   → reuse/create order & render dynamic QRIS
 *   GET  /pay/:token/status/:ref    → JSON status poll (+ optional ?verify=1 instantVerify)
 *   GET  /pay/:token/done           → terminal success page + deep link to app
 *   POST /api/webhook/toyyibpay     → dormant gateway callback (MD5 verified)
 */

const express = require('express');
const path = require('path');
const QRCode = require('qrcode');
const { verifyCheckoutToken } = require('../checkoutToken');
const providers = require('../providers');
const toyyibpay = require('../toyyibpay');
const discounts = require('../discounts');
const agencies = require('../agencies');
const { instantVerify } = require('../settle');
const { render, esc } = require('../templates');
const { PAGE_STRINGS } = require('../i18n/checkoutStrings');

const router = express.Router();

const MAX_OPEN_ORDERS = parseInt(process.env.QRIS_MAX_OPEN_ORDERS || '3', 10);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERIFY_COOLDOWN_MS = 4000;
const lastVerifyAt = new Map(); // ref -> ms

router.use(
  '/pay-assets',
  express.static(path.join(__dirname, '..', '..', 'qris-checkout', 'images'), {
    maxAge: '1d',
    fallthrough: false,
  }),
);

function checkoutPageHeaders(res) {
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'none'",
      "style-src 'unsafe-inline'",
      "img-src 'self' data:",
      "script-src 'unsafe-inline'",
      "connect-src 'self'",
      "form-action 'self'",
      "base-uri 'none'",
    ].join('; '),
  );
  res.setHeader('Cache-Control', 'no-store');
}

function formatPrice(amount, currency) {
  const n = Number(amount);
  const symbol =
    currency === 'MYR'
      ? 'RM'
      : currency === 'SGD'
        ? 'S$'
        : currency === 'BND'
          ? 'B$'
          : currency === 'USD'
            ? '$'
            : 'Rp';
  if (!Number.isInteger(n)) {
    return `${symbol}${n.toFixed(2)}`;
  }
  const grouped = Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${symbol}${grouped}`;
}

function computeRegionalPricing(plan, targetCurrency, rates, discount = null) {
  const offer = providers.resolvePlanRegionalOffer(plan, targetCurrency, rates);
  if (!discount) {
    return {
      displayCurrency: offer.displayCurrency,
      rateToIdr: offer.rateToIdr,
      displayOriginalPrice: offer.displayPrice,
      displayFinalPrice: offer.displayPrice,
      settlementOriginalIdr: offer.priceIdr,
      settlementFinalIdr: offer.priceIdr,
    };
  }

  if (offer.displayCurrency === 'IDR') {
    const origIdr = Math.round(Number(discount.originalAmount));
    const finalIdr = Math.max(1, Math.round(Number(discount.finalAmount)));
    return {
      displayCurrency: 'IDR',
      rateToIdr: 1,
      displayOriginalPrice: origIdr,
      displayFinalPrice: finalIdr,
      settlementOriginalIdr: origIdr,
      settlementFinalIdr: finalIdr,
    };
  }

  const origBase = Number(discount.originalAmount);
  const finalBase = Number(discount.finalAmount);
  const ratio = origBase > 0 ? Math.min(1, Math.max(0, finalBase / origBase)) : 1;
  const displayOriginalPrice = offer.displayPrice;
  const rawDisplayFinal = offer.displayPrice * ratio;
  const displayFinalPrice = Number.isInteger(rawDisplayFinal)
    ? rawDisplayFinal
    : Math.max(0.01, Number(rawDisplayFinal.toFixed(2)));
  const settlementOriginalIdr = offer.priceIdr;
  const settlementFinalIdr = Math.max(1, Math.round(displayFinalPrice * offer.rateToIdr));

  return {
    displayCurrency: offer.displayCurrency,
    rateToIdr: offer.rateToIdr,
    displayOriginalPrice,
    displayFinalPrice,
    settlementOriginalIdr,
    settlementFinalIdr,
  };
}

function pageShell(lang, title, bodyHtml) {
  return render('layout', { lang, title, body: bodyHtml });
}

function renderExpiredPage(lang) {
  const s = PAGE_STRINGS[lang] || PAGE_STRINGS.en;
  return render('expired', { expired: s.expired, expiredDesc: s.expiredDesc });
}

async function renderQrisPage(res, {
  lang,
  s,
  token,
  plan,
  order,
  qrString,
  originalAmount,
  displayCurrency: explicitDisplayCurrency,
  displayAmount: explicitDisplayAmount,
  displayOriginalAmount: explicitDisplayOriginal,
}) {
  checkoutPageHeaders(res);
  const dataUrl = await QRCode.toBuffer(qrString, { errorCorrectionLevel: 'M', margin: 2, scale: 6 });
  const qrSrc = `data:image/png;base64,${dataUrl.toString('base64')}`;
  const currency = explicitDisplayCurrency || order.display_currency || plan.currency || 'IDR';
  const shownAmount = Number.isFinite(Number(explicitDisplayAmount))
    ? Number(explicitDisplayAmount)
    : Number(order.display_amount || order.amount);
  const shownOrig = Number.isFinite(Number(explicitDisplayOriginal))
    ? Number(explicitDisplayOriginal)
    : Number(originalAmount);
  const hasStrike = Number.isFinite(shownOrig) && shownOrig > shownAmount;
  const qrisIdrNote = currency !== 'IDR' && typeof s.qrisIdrNote === 'function'
    ? `<div class="qris-idr-note">${esc(s.qrisIdrNote(formatPrice(Number(order.amount), 'IDR')))}</div>`
    : '';

  return res.send(
    render('qris', {
      lang,
      title: s.scanTitle,
      scanTitle: s.scanTitle,
      qrDataUrl: qrSrc,
      statusLabel: s.statusLabel,
      timeLeft: s.timeLeft,
      pendingLabel: s.pendingLabel,
      expiredBadge: s.expiredBadge,
      checkStatus: s.checkStatus,
      loadingText: s.loading,
      downloadQris: s.downloadQris,
      downloadUrl: qrSrc,
      orderRef: s.orderRef,
      amountLabel: s.totalLabel,
      amountText: hasStrike
        ? `<span style="text-decoration:line-through;color:#9ca3af;font-weight:400;margin-right:6px">${esc(formatPrice(shownOrig, currency))}</span>${esc(formatPrice(shownAmount, currency))}`
        : esc(formatPrice(shownAmount, currency)),
      qrisIdrNote,
      ref: order.transaction_ref,
      expiresAtMs: Date.parse(order.expires_at || new Date(Date.now() + 15 * 60 * 1000).toISOString()),
      statusUrl: `/pay/${encodeURIComponent(token)}/status/${encodeURIComponent(order.transaction_ref)}`,
      paidText: s.paid,
      doneUrl: `/pay/${encodeURIComponent(token)}/done`,
    }),
  );
}

/** GET /pay/:token — plan list (IDR/MYR/USD regional pricing settled via QRIS GoBiz). */
async function checkoutPage(req, res, next) {
  try {
    const { token } = req.params;
    const payload = verifyCheckoutToken(token);
    if (!payload) {
      return res.status(403).send(renderExpiredPage('en'));
    }
    const lang = payload.l;
    const targetCurrency = payload.c || 'IDR';
    const s = PAGE_STRINGS[lang] || PAGE_STRINGS.en;
    const store = req.app.get('store');
    const db = store.db;

    const device = await store.getChildDevice(db, payload.d);
    if (!device || device.role !== 'Child') {
      return res.status(403).send(renderExpiredPage(lang));
    }

    const [plans, rates] = await Promise.all([
      providers.listPlansForCurrency(db, 'IDR'),
      providers.getCurrencyRates(db),
    ]);
    const provider = providers.resolveProvider('ID');
    const wantedCode = discounts.normalizeCode(req.query.code);

    let agencyCode = null;
    if (wantedCode) {
      try {
        agencyCode = await agencies.resolveAgencyCode(db, wantedCode);
      } catch (err) {
        console.error('[checkout] agency resolve gagal:', err.message);
      }
    }

    let featureMissing = false;
    let codeReason = null;

    const evaluated = await Promise.all(
      plans.map(async (p) => {
        if (!wantedCode) return { plan: p, discount: null };
        let verdict = null;
        try {
          verdict = agencyCode
            ? await agencies.previewAgency(db, { code: wantedCode, planId: p.id, deviceId: payload.d })
            : await discounts.previewDiscount(db, { code: wantedCode, planId: p.id, deviceId: payload.d });
        } catch (err) {
          console.error('[checkout] code preview gagal:', err.message);
        }
        if (verdict === null) featureMissing = true;
        if (verdict && !verdict.ok && !codeReason) codeReason = verdict.reason;
        return { plan: p, discount: verdict && verdict.ok ? verdict : null };
      }),
    );

    const anyDiscount = evaluated.some((e) => e.discount);
    const applied = evaluated.find((e) => e.discount)?.discount || null;

    const planCards = evaluated
      .map(({ plan: p, discount }) => {
        const pricing = computeRegionalPricing(p, targetCurrency, rates, discount);
        const currency = pricing.displayCurrency;
        const price = pricing.displayFinalPrice;
        const rawPerMonth = price / Math.max(1, p.duration_months);
        const perMonth = currency === 'IDR'
          ? Math.round(rawPerMonth)
          : (Number.isInteger(rawPerMonth) ? rawPerMonth : Number(rawPerMonth.toFixed(2)));
        const action = `/pay/${encodeURIComponent(token)}/plan/${encodeURIComponent(p.id)}`;
        const qrisIdrNote = currency !== 'IDR' && typeof s.qrisIdrNote === 'function'
          ? `<div class="qris-idr-note">${esc(s.qrisIdrNote(formatPrice(pricing.settlementFinalIdr, 'IDR')))}</div>`
          : '';
        return render('plan-card', {
          name: p.name,
          monthsLine: `${p.duration_months} ${p.duration_months > 1 ? s.months : s.month}`,
          descSuffix: p.description ? ` — ${p.description}` : '',
          price: formatPrice(price, currency),
          priceWas:
            discount && discount.discountAmount > 0
              ? `<div class="was">${esc(formatPrice(pricing.displayOriginalPrice, currency))}</div>`
              : '',
          perMonth: formatPrice(perMonth, currency),
          perMonthSuffix: s.perMonth,
          qrisIdrNote,
          action,
          provider: provider.id,
          // Put `code` inside a hidden <input> instead of the form action URL:
          // HTML5 GET form submission strips query strings from `action`.
          codeInput: discount ? `<input type="hidden" name="code" value="${esc(discount.code)}">` : '',
          buttonLabel: `${s.choose} — ${formatPrice(price, currency)}`,
        });
      })
      .join('');

    const discountBox = featureMissing
      ? ''
      : render('discount', {
          action: `/pay/${encodeURIComponent(token)}`,
          title: s.codeTitle,
          code: wantedCode ? esc(wantedCode) : '',
          placeholder: s.codePlaceholder,
          applyLabel: s.codeApply,
          applied: anyDiscount
            ? `<div class="disc-ok">${esc(
                applied && applied.discountAmount > 0 ? s.codeApplied : s.codeReferral,
              )}</div>`
            : '',
          error:
            !anyDiscount && wantedCode && codeReason
              ? `<div class="disc-err">${esc((s.codeReasons && s.codeReasons[codeReason]) || s.errorGeneric)}</div>`
              : '',
        });

    checkoutPageHeaders(res);
    const body = render('checkout', {
      subtitle: s.subtitle,
      plansError: plans.length === 0 ? `<div class="err">${esc(s.errorGeneric)}</div>` : '',
      discountBox,
      planCards,
      secure: s.secure,
    });
    return res.send(pageShell(lang, s.title, body));
  } catch (err) {
    return next(err);
  }
}

/** GET /pay/:token/plan/:planId?provider=… — reuse or create order → render QR / redirect. */
async function createOrderAndRedirect(req, res, next) {
  try {
    const { token, planId } = req.params;
    const payload = verifyCheckoutToken(token);
    if (!payload) return res.status(403).send(renderExpiredPage('en'));
    if (!UUID_RE.test(String(planId))) {
      return res.status(400).send(renderExpiredPage(payload.l));
    }
    const lang = payload.l;
    const targetCurrency = payload.c || 'IDR';
    const s = PAGE_STRINGS[lang] || PAGE_STRINGS.en;
    const store = req.app.get('store');
    const db = store.db;

    const device = await store.getChildDevice(db, payload.d);
    if (!device || device.role !== 'Child') return res.status(403).send(renderExpiredPage(lang));

    const [plan, rates] = await Promise.all([
      store.getPlan(db, planId),
      providers.getCurrencyRates(db),
    ]);
    if (!plan || !plan.is_active) return res.status(404).send(renderExpiredPage(lang));
    const provider = providers.resolveProvider(plan.currency === 'MYR' ? 'MY' : 'ID', req.query.provider);

    if (provider.currency !== (plan.currency || 'IDR')) {
      return res.status(400).send(renderExpiredPage(lang));
    }

    // 1) If this device+plan just completed payment in the last 2 minutes,
    //    do NOT create a duplicate order on browser reload — go to /done.
    if (typeof store.findRecentPaidOrderForDevice === 'function') {
      const justPaid = await store.findRecentPaidOrderForDevice(db, device.id, plan.id);
      if (justPaid) {
        return res.redirect(303, `/pay/${encodeURIComponent(token)}/done`);
      }
    }

    const code = discounts.normalizeCode(req.query.code);
    let agencyCode = null;
    if (code) {
      try {
        agencyCode = await agencies.resolveAgencyCode(db, code);
      } catch (err) {
        console.error('[checkout] agency resolve gagal:', err.message);
      }
    }

    const basePricing = computeRegionalPricing(plan, targetCurrency, rates, null);

    // 2) Reload safety for BOTH plain & discounted checkouts: if a live pending
    //    order already exists for this device+plan (matching codeId when code is
    //    present), reuse it BEFORE calling reserve* so reload never fails DEVICE_LIMIT.
    if (provider.id === 'qris-gobiz') {
      let existingOrder = null;
      let existingPricing = basePricing;
      if (code) {
        const preview = agencyCode
          ? await agencies.previewAgency(db, { code, planId: plan.id, deviceId: device.id })
          : await discounts.previewDiscount(db, { code, planId: plan.id, deviceId: device.id });
        if (preview && preview.ok) {
          existingPricing = computeRegionalPricing(plan, targetCurrency, rates, preview);
          existingOrder = await store.findReusableOrderForDevice(
            db,
            device.id,
            plan.id,
            existingPricing.settlementFinalIdr,
            preview.codeId,
          );
        } else if (preview && preview.reason === 'DEVICE_LIMIT') {
          let codeId = agencyCode?.codeId || null;
          if (!codeId) {
            const { data: codeRow } = await db
              .from('discount_codes')
              .select('id')
              .eq('code', code)
              .maybeSingle();
            codeId = codeRow?.id || null;
          }
          if (codeId) {
            existingOrder = await store.findReusableOrderForDevice(db, device.id, plan.id, null, codeId);
          }
        }
      } else {
        existingOrder = await store.findReusableOrderForDevice(
          db,
          device.id,
          plan.id,
          basePricing.settlementFinalIdr,
        );
      }
      if (existingOrder && existingOrder.merchant_db_id && existingOrder.qr_string) {
        return renderQrisPage(res, {
          lang,
          s,
          token,
          plan,
          order: existingOrder,
          qrString: existingOrder.qr_string,
          originalAmount: Number(existingOrder.original_amount || basePricing.settlementOriginalIdr),
          displayCurrency: existingOrder.display_currency || existingPricing.displayCurrency,
          displayAmount: Number(existingOrder.display_amount || existingPricing.displayFinalPrice),
          displayOriginalAmount: existingPricing.displayOriginalPrice,
        });
      }
    }

    // 3) Per-device pending-order brake (aligned with mobile.js).
    const recent = await store.countRecentOrdersForDevice(db, device.id);
    if (recent >= MAX_OPEN_ORDERS) {
      return res.status(429).send(renderExpiredPage(lang));
    }

    const expiresAt = store.orderExpiresAt();
    const agencyOwned = Boolean(agencyCode);
    let discount = null;
    let transactionRef = null;

    if (code) {
      transactionRef = store.newTransactionRef();
      const reserved = agencyOwned
        ? await agencies.reserveAgency(db, {
            code,
            transactionRef,
            planId: plan.id,
            deviceId: device.id,
          })
        : await discounts.reserveDiscount(db, {
            code,
            transactionRef,
            planId: plan.id,
            deviceId: device.id,
          });
      if (!reserved.ok) {
        const back = `/pay/${encodeURIComponent(token)}`;
        return res.redirect(
          303,
          reserved.reason === 'UNAVAILABLE' ? back : `${back}?code=${encodeURIComponent(code)}`,
        );
      }
      discount = reserved;
    }

    const activePricing = computeRegionalPricing(plan, targetCurrency, rates, discount);
    const ledgerDiscount = discount
      ? {
          ...discount,
          originalAmount: activePricing.settlementOriginalIdr,
          finalAmount: activePricing.settlementFinalIdr,
          discountAmount: Math.max(0, activePricing.settlementOriginalIdr - activePricing.settlementFinalIdr),
        }
      : null;

    let created;
    try {
      created = await providers.createOrderForProvider(store, db, {
        provider,
        device,
        plan,
        expiresAt,
        transactionRef,
        discount: ledgerDiscount,
        settlementAmountIdr: activePricing.settlementFinalIdr,
        display: {
          displayCurrency: activePricing.displayCurrency,
          displayAmount: activePricing.displayFinalPrice,
          fxRateToIdr: activePricing.rateToIdr,
        },
        checkoutToken: token,
      });
    } catch (err) {
      if (transactionRef) {
        try {
          if (agencyOwned) await agencies.releaseAgency(db, transactionRef);
          else await discounts.releaseDiscount(db, transactionRef);
        } catch (releaseErr) {
          console.error('[checkout] release code gagal:', releaseErr.message);
        }
      }
      if (err && (err.code === 'NO_MERCHANT' || err.code === 'MERCHANT_QRIS_INVALID')) {
        return res.status(503).send(renderExpiredPage(lang));
      }
      throw err;
    }

    const { order, qrString } = created;
    if (qrString) {
      return renderQrisPage(res, {
        lang,
        s,
        token,
        plan,
        order,
        qrString,
        originalAmount: activePricing.settlementOriginalIdr,
        displayCurrency: activePricing.displayCurrency,
        displayAmount: activePricing.displayFinalPrice,
        displayOriginalAmount: activePricing.displayOriginalPrice,
      });
    }

    const raw = order.raw_journal || {};
    if (raw.payUrl) return res.redirect(302, raw.payUrl);
    return res.status(502).send(renderExpiredPage(lang));
  } catch (err) {
    return next(err);
  }
}

/** GET /pay/:token/status/:ref — JSON poll source (+ optional ?verify=1 instantVerify). */
async function orderStatusForPage(req, res, next) {
  try {
    const payload = verifyCheckoutToken(req.params.token);
    if (!payload) {
      return res.status(403).json({ error: 'TOKEN_EXPIRED', message: 'Sesi checkout sudah kedaluwarsa.' });
    }
    const ref = String(req.params.ref || '');
    if (!/^AAC-\d{8}-[0-9A-F]{6}$/i.test(ref)) {
      return res.status(400).json({ error: 'BAD_REF', message: 'Referensi transaksi tidak valid.' });
    }
    const store = req.app.get('store');
    const db = store.db;
    let order = await store.getOrderByRef(db, ref);
    if (!order || order.child_device_id !== payload.d) {
      return res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Transaksi tidak ditemukan.' });
    }

    if (order.status === 'pending' && req.query.verify === '1') {
      const now = Date.now();
      const prev = lastVerifyAt.get(ref) || 0;
      if (now - prev >= VERIFY_COOLDOWN_MS) {
        lastVerifyAt.set(ref, now);
        if (lastVerifyAt.size > 5000) lastVerifyAt.clear();
        const fresh = await instantVerify(store, order);
        if (fresh) order = fresh;
      }
    }

    res.setHeader('Cache-Control', 'no-store');
    return res.json({ status: order.status, paid_at: order.paid_at, amount: Number(order.amount), currency: order.currency });
  } catch (err) {
    return next(err);
  }
}

/** GET /pay/:token/done — friendly terminal page (QR path success). */
function donePage(req, res) {
  const payload = verifyCheckoutToken(req.params.token);
  const lang = payload ? payload.l : 'en';
  const s = PAGE_STRINGS[lang] || PAGE_STRINGS.en;
  checkoutPageHeaders(res);
  return res.send(
    pageShell(
      lang,
      s.paid,
      render('done', { paid: s.paid, paidDesc: s.paidDesc, backToApp: s.backToApp }),
    ),
  );
}

/**
 * POST /api/webhook/toyyibpay — dormant gateway callback (MD5 verified).
 */
async function toyyibpayWebhook(req, res) {
  try {
    const secretKey = process.env.TOYYIBPAY_SECRET_KEY;
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const status = String(b.status ?? '');
    const orderId = String(b.order_id ?? '');
    const refno = String(b.refno ?? '');
    const billCode = String(b.billcode ?? b.billCode ?? '');
    const hash = String(b.hash ?? '');

    if (!secretKey) return res.status(503).json({ error: 'NOT_CONFIGURED', message: 'Gateway belum dikonfigurasi.' });
    if (!orderId || !toyyibpay.verifyCallbackHash({ secretKey, status, orderId, refno, hash })) {
      return res.status(403).json({ error: 'BAD_HASH', message: 'Signature webhook tidak valid.' });
    }
    if (status !== '1') return res.status(200).json({ ok: true, ignored: status });

    const store = req.app.get('store');
    const existing = await store.getOrderByRef(store.db, orderId);
    if (existing && b.amount !== undefined && b.amount !== '') {
      const paidAmt = Number(b.amount);
      if (Number.isFinite(paidAmt) && Math.abs(paidAmt - Number(existing.amount)) > 0.01) {
        return res.status(400).json({ ok: false, error: 'AMOUNT_MISMATCH', message: 'Nominal pembayaran tidak sesuai.' });
      }
    }

    const outcome = await providers.settleToyyibPayOrder(store, store.db, {
      transactionRef: orderId,
      billCode,
      rawPayload: { provider: 'toyyibpay', callback: b },
    });
    return res.status(200).json({ ok: true, outcome });
  } catch (err) {
    console.error('[webhook/toyyibpay] gagal:', err.message);
    return res.status(200).json({ ok: false, error: 'INTERNAL', message: 'Kesalahan internal webhook.' });
  }
}

/**
 * Interactive Checkout & Payment Demo Preview (local/staging analysis).
 * Disabled automatically in production unless ENABLE_CHECKOUT_DEMO=1.
 */
const DEMO_PLANS = [
  {
    id: 'demo-1m',
    name: 'Combo 1 Bulan',
    description: '1 Anak + semua Orang Tua terhubung',
    kind: 'combo',
    duration_months: 1,
    currency: 'IDR',
    price: 49000,
    price_myr: 19,
    price_sgd: 6.9,
    price_bnd: 6.9,
    price_usd: 4.99,
  },
  {
    id: 'demo-6m',
    name: 'Combo 6 Bulan',
    description: 'Hemat lebih banyak untuk 6 bulan penuh',
    kind: 'combo',
    duration_months: 6,
    currency: 'IDR',
    price: 249000,
    price_myr: 99,
    price_sgd: 34.9,
    price_bnd: 34.9,
    price_usd: 24.99,
  },
  {
    id: 'demo-12m',
    name: 'Combo 12 Bulan',
    description: 'Paling hemat — akses Premium 1 tahun',
    kind: 'combo',
    duration_months: 12,
    currency: 'IDR',
    price: 449000,
    price_myr: 179,
    price_sgd: 62.9,
    price_bnd: 62.9,
    price_usd: 44.99,
  },
];

function demoEnabled() {
  return process.env.NODE_ENV !== 'production' || process.env.ENABLE_CHECKOUT_DEMO === '1';
}

function demoParams(req) {
  const rawCur = String(req.query.currency || 'IDR').toUpperCase();
  const currency = ['IDR', 'MYR', 'SGD', 'BND', 'USD'].includes(rawCur) ? rawCur : 'IDR';
  const rawLang = String(req.query.lang || (currency === 'MYR' || currency === 'BND' ? 'ms' : currency === 'SGD' || currency === 'USD' ? 'en' : 'id')).toLowerCase();
  const lang = ['id', 'ms', 'en', 'zh'].includes(rawLang) ? rawLang : 'id';
  const code = discounts.normalizeCode(req.query.code) || '';
  return { currency, lang, code };
}

function buildDemoToolbar({ activePage, currency, lang, code }) {
  const currencies = ['IDR', 'MYR', 'SGD', 'BND', 'USD'];
  const langs = ['id', 'ms', 'en', 'zh'];
  const q = (overrides = {}) => {
    const p = new URLSearchParams({
      currency: overrides.currency ?? currency,
      lang: overrides.lang ?? lang,
      ...(overrides.code !== undefined ? (overrides.code ? { code: overrides.code } : {}) : (code ? { code } : {})),
    });
    return p.toString();
  };
  const pill = (href, label, active) =>
    `<a href="${href}" style="display:inline-block;padding:4px 9px;border-radius:999px;font-size:11px;font-weight:700;text-decoration:none;${
      active
        ? 'background:#7C5AE8;color:#fff;'
        : 'background:#F4EEE8;color:#1E2230;border:1px solid #DDD8CE;'
    }">${esc(label)}</a>`;

  return `<div style="margin-bottom:16px;padding:12px 14px;border-radius:16px;background:#FFFFFF;border:1.5px dashed #C4B5FD;box-shadow:0 4px 12px rgba(124,90,232,.07);font-size:11px;color:#4B5563;">
    <div style="font-weight:800;color:#6B46DC;margin-bottom:8px;letter-spacing:.03em;text-transform:uppercase;">Mode Demo Preview (Mock Data)</div>
    <div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin-bottom:6px;">
      <span style="font-weight:700;margin-right:2px;">Mata Uang:</span>
      ${currencies.map((c) => pill(`/pay-demo${activePage === 'qris' ? '/qris' : activePage === 'done' ? '/done' : ''}?${q({ currency: c })}`, c, c === currency)).join('')}
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin-bottom:6px;">
      <span style="font-weight:700;margin-right:2px;">Bahasa:</span>
      ${langs.map((l) => pill(`/pay-demo${activePage === 'qris' ? '/qris' : activePage === 'done' ? '/done' : ''}?${q({ lang: l })}`, l.toUpperCase(), l === lang)).join('')}
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;">
      <span style="font-weight:700;margin-right:2px;">Halaman:</span>
      ${pill(`/pay-demo?${q()}`, '1. Pilih Paket', activePage === 'checkout')}
      ${pill(`/pay-demo/qris?${q()}&plan=demo-6m`, '2. Scan QRIS', activePage === 'qris')}
      ${pill(`/pay-demo/done?${q()}`, '3. Sukses', activePage === 'done')}
      ${pill(`/pay-demo?${q({ code: code === 'SENSORIA10' ? '' : 'SENSORIA10' })}`, code === 'SENSORIA10' ? 'Hapus Promo' : 'Tes Promo 10%', code === 'SENSORIA10')}
    </div>
  </div>`;
}

async function demoCheckoutPage(req, res) {
  if (!demoEnabled()) return res.status(404).send(renderExpiredPage('en'));
  const { currency, lang, code } = demoParams(req);
  const s = PAGE_STRINGS[lang] || PAGE_STRINGS.en;
  const rates = providers.DEFAULT_CURRENCY_RATES;
  const hasPromo = code === 'SENSORIA10' || code === 'AGT-MITRA01';
  const isInvalidCode = Boolean(code && !hasPromo);

  const planCards = DEMO_PLANS.map((p) => {
    const mockDiscount = hasPromo
      ? {
          code,
          originalAmount: p.price,
          discountAmount: code === 'SENSORIA10' ? Math.round(p.price * 0.1) : 0,
          finalAmount: code === 'SENSORIA10' ? Math.round(p.price * 0.9) : p.price,
        }
      : null;
    const pricing = computeRegionalPricing(p, currency, rates, mockDiscount);
    const dispCur = pricing.displayCurrency;
    const price = pricing.displayFinalPrice;
    const rawPerMonth = price / Math.max(1, p.duration_months);
    const perMonth = dispCur === 'IDR'
      ? Math.round(rawPerMonth)
      : (Number.isInteger(rawPerMonth) ? rawPerMonth : Number(rawPerMonth.toFixed(2)));
    const qrisIdrNote = dispCur !== 'IDR' && typeof s.qrisIdrNote === 'function'
      ? `<div class="qris-idr-note">${esc(s.qrisIdrNote(formatPrice(pricing.settlementFinalIdr, 'IDR')))}</div>`
      : '';
    return render('plan-card', {
      name: p.name,
      monthsLine: `${p.duration_months} ${p.duration_months > 1 ? s.months : s.month}`,
      descSuffix: p.description ? ` — ${p.description}` : '',
      price: formatPrice(price, dispCur),
      priceWas:
        mockDiscount && mockDiscount.discountAmount > 0
          ? `<div class="was">${esc(formatPrice(pricing.displayOriginalPrice, dispCur))}</div>`
          : '',
      perMonth: formatPrice(perMonth, dispCur),
      perMonthSuffix: s.perMonth,
      qrisIdrNote,
      action: '/pay-demo/qris',
      provider: 'qris-gobiz',
      codeInput:
        `<input type="hidden" name="plan" value="${esc(p.id)}">`
        + `<input type="hidden" name="currency" value="${esc(currency)}">`
        + `<input type="hidden" name="lang" value="${esc(lang)}">`
        + (hasPromo ? `<input type="hidden" name="code" value="${esc(code)}">` : ''),
      buttonLabel: `${s.choose} — ${formatPrice(price, dispCur)}`,
    });
  }).join('');

  const discountBox = render('discount', {
    action: `/pay-demo?currency=${encodeURIComponent(currency)}&lang=${encodeURIComponent(lang)}`,
    title: s.codeTitle,
    code: code ? esc(code) : '',
    placeholder: `${s.codePlaceholder} (coba: SENSORIA10 / AGT-MITRA01)`,
    applyLabel: s.codeApply,
    applied: hasPromo
      ? `<div class="disc-ok">${esc(code === 'SENSORIA10' ? s.codeApplied : s.codeReferral)}</div>`
      : '',
    error: isInvalidCode ? `<div class="disc-err">${esc(s.codeReasons.INVALID)}</div>` : '',
  });

  checkoutPageHeaders(res);
  const body = buildDemoToolbar({ activePage: 'checkout', currency, lang, code })
    + render('checkout', {
      subtitle: s.subtitle,
      plansError: '',
      discountBox,
      planCards,
      secure: s.secure,
    });
  return res.send(pageShell(lang, s.title, body));
}

async function demoQrisPage(req, res, next) {
  try {
    if (!demoEnabled()) return res.status(404).send(renderExpiredPage('en'));
    const { currency, lang, code } = demoParams(req);
    const s = PAGE_STRINGS[lang] || PAGE_STRINGS.en;
    const plan = DEMO_PLANS.find((p) => p.id === req.query.plan) || DEMO_PLANS[1];
    const hasPromo = code === 'SENSORIA10';
    const mockDiscount = hasPromo
      ? {
          code,
          originalAmount: plan.price,
          discountAmount: Math.round(plan.price * 0.1),
          finalAmount: Math.round(plan.price * 0.9),
        }
      : null;
    const pricing = computeRegionalPricing(plan, currency, providers.DEFAULT_CURRENCY_RATES, mockDiscount);
    const demoQrString = `00020101021226580014ID.CO.QRIS.WWW0215ID10260000000015204581253033605406${pricing.settlementFinalIdr}5802ID5912AAC SENSORIA6007JAKARTA6304DEMO`;
    const dataUrl = await QRCode.toBuffer(demoQrString, { errorCorrectionLevel: 'M', margin: 2, scale: 6 });
    const qrSrc = `data:image/png;base64,${dataUrl.toString('base64')}`;
    const hasStrike = pricing.displayOriginalPrice > pricing.displayFinalPrice;
    const qrisIdrNote = pricing.displayCurrency !== 'IDR' && typeof s.qrisIdrNote === 'function'
      ? `<div class="qris-idr-note">${esc(s.qrisIdrNote(formatPrice(pricing.settlementFinalIdr, 'IDR')))}</div>`
      : '';

    checkoutPageHeaders(res);
    const html = render('qris', {
      lang,
      title: s.scanTitle,
      scanTitle: s.scanTitle,
      qrDataUrl: qrSrc,
      statusLabel: s.statusLabel,
      timeLeft: s.timeLeft,
      pendingLabel: s.pendingLabel,
      expiredBadge: s.expiredBadge,
      checkStatus: s.checkStatus,
      loadingText: s.loading,
      downloadQris: s.downloadQris,
      downloadUrl: qrSrc,
      orderRef: s.orderRef,
      amountLabel: s.totalLabel,
      amountText: hasStrike
        ? `<span style="text-decoration:line-through;color:#9ca3af;font-weight:400;margin-right:6px">${esc(formatPrice(pricing.displayOriginalPrice, pricing.displayCurrency))}</span>${esc(formatPrice(pricing.displayFinalPrice, pricing.displayCurrency))}`
        : esc(formatPrice(pricing.displayFinalPrice, pricing.displayCurrency)),
      qrisIdrNote,
      ref: 'AAC-20261129-DEMO01',
      expiresAtMs: Date.now() + 15 * 60 * 1000,
      statusUrl: '/pay-demo/status',
      paidText: s.paid,
      doneUrl: `/pay-demo/done?currency=${encodeURIComponent(currency)}&lang=${encodeURIComponent(lang)}`,
    });

    const toolbar = buildDemoToolbar({ activePage: 'qris', currency, lang, code });
    return res.send(html.replace('<div class="shell">', `<div class="shell">${toolbar}`));
  } catch (err) {
    return next(err);
  }
}

function demoDonePage(req, res) {
  if (!demoEnabled()) return res.status(404).send(renderExpiredPage('en'));
  const { currency, lang, code } = demoParams(req);
  const s = PAGE_STRINGS[lang] || PAGE_STRINGS.en;
  checkoutPageHeaders(res);
  const body = buildDemoToolbar({ activePage: 'done', currency, lang, code })
    + render('done', { paid: s.paid, paidDesc: s.paidDesc, backToApp: s.backToApp });
  return res.send(pageShell(lang, s.paid, body));
}

function demoStatusEndpoint(req, res) {
  if (!demoEnabled()) return res.status(404).json({ error: 'NOT_FOUND' });
  res.setHeader('Cache-Control', 'no-store');
  const paid = req.query.paid === '1';
  return res.json({ status: paid ? 'paid' : 'pending', demo: true });
}

router.get('/pay-demo', demoCheckoutPage);
router.get('/pay-demo/qris', demoQrisPage);
router.get('/pay-demo/done', demoDonePage);
router.get('/pay-demo/status', demoStatusEndpoint);

router.get('/pay/:token', checkoutPage);
router.get('/pay/:token/plan/:planId', createOrderAndRedirect);
router.get('/pay/:token/status/:ref', orderStatusForPage);
router.get('/pay/:token/done', donePage);
router.post('/api/webhook/toyyibpay', express.urlencoded({ extended: false, limit: '64kb' }), toyyibpayWebhook);

module.exports = { router, renderExpiredPage, PAGE_STRINGS, formatPrice };

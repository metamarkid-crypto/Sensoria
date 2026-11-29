'use strict';

/**
 * checkoutToken.js — Stateless HMAC-SHA256 signed token for the browser
 * checkout flow (`POST /api/checkout-session` → `GET /pay/:token`).
 *
 * Format: `<base64url(JSON)>.<hex(HMAC-SHA256)>`
 * Payload: `{ d: childDeviceId, l: lang, c: currency ('IDR'|'MYR'|'USD'), exp: unixSeconds }`
 */

const crypto = require('crypto');

const DEFAULT_TTL_SECONDS = parseInt(process.env.PAY_CHECKOUT_TTL_SECONDS || '1800', 10);
const VALID_LANGS = new Set(['id', 'en', 'zh', 'ms']);
const VALID_CURRENCIES = new Set(['IDR', 'MYR', 'SGD', 'BND', 'USD']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveSecret(override) {
  const s =
    override
    || process.env.PAY_CHECKOUT_TOKEN_SECRET
    || process.env.QRIS_CHECKOUT_TOKEN_SECRET
    || process.env.QRIS_API_SECRET;
  if (!s) {
    throw new Error('PAY_CHECKOUT_TOKEN_SECRET (or QRIS_API_SECRET) is required');
  }
  return s;
}

/**
 * Resolves the regional display currency ('IDR' | 'MYR' | 'SGD' | 'BND' | 'USD') for checkout:
 * 1. Explicit `currency` ('IDR', 'MYR', 'SGD', 'BND', 'USD')
 * 2. Country / region code (e.g. Cloudflare `CF-IPCountry` or `req.body.region`):
 *    - 'ID' -> 'IDR'
 *    - 'MY' -> 'MYR'
 *    - 'SG' -> 'SGD'
 *    - 'BN' -> 'BND'
 *    - Any other valid 2-letter ISO country (excluding 'XX' / 'T1') -> 'USD'
 * 3. Fallback by app language (`lang`):
 *    - 'id' -> 'IDR'
 *    - 'ms' -> 'MYR'
 *    - 'en' | 'zh' -> 'USD'
 */
function resolveRegionCurrency({ country, currency, lang } = {}) {
  const explicit = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  if (VALID_CURRENCIES.has(explicit)) return explicit;

  const iso = typeof country === 'string' ? country.trim().toUpperCase() : '';
  if (iso === 'ID') return 'IDR';
  if (iso === 'MY') return 'MYR';
  if (iso === 'SG') return 'SGD';
  if (iso === 'BN') return 'BND';
  if (/^[A-Z]{2}$/.test(iso) && iso !== 'XX' && iso !== 'T1') return 'USD';

  const cleanLang = typeof lang === 'string' ? lang.trim().toLowerCase() : 'id';
  if (cleanLang === 'ms') return 'MYR';
  if (cleanLang === 'en' || cleanLang === 'zh') return 'USD';
  return 'IDR';
}

function createCheckoutToken(deviceId, lang = 'id', opts = {}) {
  if (!deviceId || !UUID_RE.test(String(deviceId))) {
    throw new Error('createCheckoutToken requires a valid device UUID');
  }
  const secret = resolveSecret(opts.secret);
  const nowSec = opts.now ?? Math.floor(Date.now() / 1000);
  const ttl = opts.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  const cleanLang = VALID_LANGS.has(lang) ? lang : 'id';
  const currency = resolveRegionCurrency({
    country: opts.country,
    currency: opts.currency,
    lang: cleanLang,
  });
  const exp = nowSec + ttl;

  const payloadB64 = Buffer.from(
    JSON.stringify({ d: String(deviceId), l: cleanLang, c: currency, exp }),
    'utf8',
  ).toString('base64url');

  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest('hex');
  return {
    token: `${payloadB64}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
    currency,
  };
}

function verifyCheckoutToken(token, opts = {}) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const dot = token.indexOf('.');
  const payloadB64 = token.slice(0, dot);
  const sigHex = token.slice(dot + 1);
  if (!payloadB64 || !/^[0-9a-f]{64}$/i.test(sigHex)) return null;

  let secret;
  try {
    secret = resolveSecret(opts.secret);
  } catch {
    return null;
  }

  const expected = crypto.createHmac('sha256', secret).update(payloadB64).digest();
  const actual = Buffer.from(sigHex, 'hex');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return null;
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (!payload || typeof payload !== 'object') return null;
  if (!UUID_RE.test(String(payload.d || ''))) return null;
  if (typeof payload.exp !== 'number') return null;

  const nowSec = opts.now ?? Math.floor(Date.now() / 1000);
  if (nowSec > payload.exp) return null;

  const cleanLang = VALID_LANGS.has(payload.l) ? payload.l : 'id';
  const cleanCurrency = VALID_CURRENCIES.has(payload.c)
    ? payload.c
    : resolveRegionCurrency({ lang: cleanLang });

  return {
    d: payload.d,
    l: cleanLang,
    c: cleanCurrency,
    exp: payload.exp,
  };
}

module.exports = {
  createCheckoutToken,
  verifyCheckoutToken,
  resolveRegionCurrency,
  DEFAULT_TTL_SECONDS,
  VALID_LANGS,
  VALID_CURRENCIES,
};

'use strict';

/**
 * discounts.test.js — promo / referral codes at the BROWSER checkout.
 *
 * Covers the money rules that matter:
 *   • the amount is computed in the database (discount_evaluate), never from
 *     the URL — a tampered ?code= can only ever be refused;
 *   • a code is RESERVED under the order's transaction_ref before the order
 *     exists, so quota means quota;
 *   • an invalid/exhausted code bounces back to the plan list with NO order
 *     and NO ledger row (no silently-charged full price);
 *   • the plan page previews the discounted price and carries the code;
 *   • a database without the migration keeps working, box hidden.
 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

process.env.QRIS_API_SECRET = 'test-secret-discounts';
process.env.PAY_CHECKOUT_TOKEN_SECRET = 'test-token-secret-discounts';
process.env.SUPABASE_URL = 'https://fake.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-key';
process.env.QRIS_CHECKOUT_TTL_MINUTES = '15';

const { createStore } = require('../src/store');
const { signPayload } = require('../src/hmac');
const { buildApp } = require('../app.js');
const { makeFakeDb } = require('./helpers/fakeDb');
const discounts = require('../src/discounts');

const CHILD_ID = '11111111-2222-4333-8444-555555555555';
const ID_PLAN = '33333333-2222-4333-8444-555555555555';
const CODE_ID = '44444444-2222-4333-8444-555555555555';

function seedDb() {
  const db = makeFakeDb();
  db._state.devices = [{ id: CHILD_ID, role: 'Child', pairing_code: null }];
  db._state.plans = [
    {
      id: ID_PLAN,
      name: 'Combo 1 Bulan',
      description: null,
      kind: 'combo',
      price: 35000,
      currency: 'IDR',
      duration_months: 1,
      is_active: true,
      created_at: '2026-01-01T00:00:00Z',
    },
  ];
  db._state.qris_merchants = [
    {
      id: 'merchant-row-1',
      merchant_id: 'go-xyz',
      merchant_name: 'Sensoria',
      phone: '812',
      device_id: 'dev',
      access_token: 'at',
      refresh_token: 'rt',
      token_updated_at: null,
      static_qris: validStaticQris(),
      static_qris_source: 'paste',
      static_qris_set_at: null,
      status: 'active',
      last_sync: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  ];
  db._state.discount_codes = [
    {
      id: CODE_ID,
      code: 'HEMAT20',
      kind: 'percent',
      value: 20,
      currency: 'IDR',
      min_amount: 0,
      max_discount: null,
      max_redemptions: null,
      redemption_count: 0,
      per_device_limit: 1,
      starts_at: '2026-01-01T00:00:00Z',
      ends_at: null,
      is_active: true,
    },
  ];
  return db;
}

function validStaticQris() {
  const entries = [
    ['00', '01'],
    ['01', '11'],
    ['26', '610014ID.CO.QRIS.WWW' + '0118A01B02C03D04E05F06'],
    ['52', '5812'],
    ['53', '360'],
    ['58', 'ID'],
    ['59', 'Warung Sensoria'],
    ['60', 'Jakarta'],
  ];
  const { crc16 } = require('../src/emv');
  const body = entries.map(([t, v]) => `${t}${String(v.length).padStart(2, '0')}${v}`).join('');
  return body + '6304' + crc16(body + '6304');
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function request(server, method, path, { body, sign = false } = {}) {
  return new Promise((resolve, reject) => {
    const headers = {};
    let payload = '';
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
      if (sign) {
        const stamp = Math.floor(Date.now() / 1000);
        headers['X-Sensoria-Timestamp'] = String(stamp);
        headers['X-Sensoria-Sign'] = signPayload(payload, 'test-secret-discounts', stamp);
      }
    }
    const req = http.request(
      { host: '127.0.0.1', port: server.address().port, method, path, headers },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(data); } catch { /* html */ }
          resolve({ status: res.statusCode, body: json, raw: data, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function mintSession(server, lang = 'id') {
  const res = await request(server, 'POST', '/api/checkout-session', {
    body: { device_id: CHILD_ID, lang },
    sign: true,
  });
  assert.equal(res.status, 201, res.raw);
  return res.body;
}

function buildTestApp(db) {
  return buildApp({ store: createStore({ client: db }) });
}

// ---------------------------------------------------------------------------
// unit: normalization is the first line of defense
// ---------------------------------------------------------------------------

test('normalizeCode: uppercases, trims, rejects junk', () => {
  assert.equal(discounts.normalizeCode(' hemat20 '), 'HEMAT20');
  assert.equal(discounts.normalizeCode('ref_2026-x'), 'REF_2026-X');
  assert.equal(discounts.normalizeCode('ab'), '');
  assert.equal(discounts.normalizeCode('DROP TABLE'), '');
  assert.equal(discounts.normalizeCode('<script>'), '');
  assert.equal(discounts.normalizeCode(null), '');
});

test('previewDiscount: missing RPC is a graceful null, not a crash', async () => {
  const db = makeFakeDb();
  db._state.discountInstalled = false;
  const out = await discounts.previewDiscount(db, { code: 'HEMAT20', planId: ID_PLAN, deviceId: CHILD_ID });
  assert.equal(out, null);
});

// ---------------------------------------------------------------------------
// checkout page — preview
// ---------------------------------------------------------------------------

test('checkout page: code box renders, valid code shows the discounted price', async () => {
  const server = await listen(buildTestApp(seedDb()));
  try {
    const { token } = await mintSession(server, 'id');
    const plain = await request(server, 'GET', `/pay/${token}`);
    assert.equal(plain.status, 200);
    assert.match(plain.raw, /name="code"/);
    assert.match(plain.raw, /Rp35\.000/);

    const withCode = await request(server, 'GET', `/pay/${token}?code=hemat20`);
    assert.equal(withCode.status, 200);
    assert.match(withCode.raw, /Rp28\.000/, 'Rp35.000 − 20% = Rp28.000');
    assert.match(withCode.raw, /Rp35\.000/, 'original price still visible');
    assert.match(withCode.raw, /<input type="hidden" name="code" value="HEMAT20">/, 'code rides as hidden form input');
    assert.doesNotMatch(withCode.raw, /action="[^"]*\?code=/, 'action URL must not put code in query string');
    assert.match(withCode.raw, /Kode promo diterapkan/);
  } finally {
    server.close();
  }
});

test('checkout page: invalid code shows a localized error, full price stays', async () => {
  const server = await listen(buildTestApp(seedDb()));
  try {
    const { token } = await mintSession(server, 'en');
    const res = await request(server, 'GET', `/pay/${token}?code=NOPE123`);
    assert.equal(res.status, 200);
    assert.match(res.raw, /Code not found/);
    assert.match(res.raw, /Rp35\.000/);
    assert.doesNotMatch(res.raw, /code=NOPE123/);
  } finally {
    server.close();
  }
});

test('checkout page: database without the migration hides the code box', async () => {
  const db = seedDb();
  db._state.discountInstalled = false;
  const server = await listen(buildTestApp(db));
  try {
    const { token } = await mintSession(server, 'id');
    const res = await request(server, 'GET', `/pay/${token}?code=HEMAT20`);
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.raw, /name="code"/);
    assert.match(res.raw, /Rp35\.000/);
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------------------
// order creation — reserve, amount, and refusals
// ---------------------------------------------------------------------------

test('order with a code: discounted amount, reserved redemption, audit columns', async () => {
  const db = seedDb();
  const server = await listen(buildTestApp(db));
  try {
    const { token } = await mintSession(server, 'en');
    const res = await request(server, 'GET', `/pay/${token}/plan/${ID_PLAN}?provider=qris-gobiz&code=HEMAT20`);
    assert.equal(res.status, 200);
    assert.match(res.raw, /Rp28\.000/, 'the QR page shows the discounted total');

    assert.equal(db._state.qris_orders.length, 1);
    const order = db._state.qris_orders[0];
    assert.equal(Number(order.amount), 28000);
    assert.equal(Number(order.original_amount), 35000);
    assert.equal(Number(order.discount_amount), 7000);
    assert.equal(order.discount_code_id, CODE_ID);
    assert.equal(Number(db._state.transactions[0].amount), 28000);

    assert.equal(db._state.discount_redemptions.length, 1);
    const redemption = db._state.discount_redemptions[0];
    assert.equal(redemption.status, 'reserved');
    assert.equal(redemption.transaction_ref, order.transaction_ref, 'reservation is keyed to the order ref');
    assert.equal(db._state.discount_codes[0].redemption_count, 1);
  } finally {
    server.close();
  }
});

test('exhausted code: bounces back to the plan list, creates nothing', async () => {
  const db = seedDb();
  db._state.discount_codes[0].max_redemptions = 1;
  db._state.discount_codes[0].redemption_count = 1;
  const server = await listen(buildTestApp(db));
  try {
    const { token } = await mintSession(server, 'en');
    const res = await request(server, 'GET', `/pay/${token}/plan/${ID_PLAN}?provider=qris-gobiz&code=HEMAT20`);
    assert.equal(res.status, 303);
    assert.match(res.headers.location, /^\/pay\/.+code=HEMAT20$/);
    assert.equal(db._state.qris_orders.length, 0, 'no order at the discounted price');
    assert.equal(db._state.transactions.length, 0);
    assert.equal(db._state.discount_redemptions.length, 0, 'no orphan reservation');
  } finally {
    server.close();
  }
});

test('second use on the same device is refused (per_device_limit)', async () => {
  const db = seedDb();
  const server = await listen(buildTestApp(db));
  try {
    const { token } = await mintSession(server, 'en');
    const first = await request(server, 'GET', `/pay/${token}/plan/${ID_PLAN}?provider=qris-gobiz&code=HEMAT20`);
    assert.equal(first.status, 200);
    // Simulate completed first order beyond the 2-minute recent-paid redirect window.
    db._state.qris_orders[0].status = 'paid';
    db._state.qris_orders[0].paid_at = new Date(Date.now() - 5 * 60_000).toISOString();
    const second = await request(server, 'GET', `/pay/${token}/plan/${ID_PLAN}?provider=qris-gobiz&code=HEMAT20`);
    assert.equal(second.status, 303);
    assert.equal(db._state.qris_orders.length, 1, 'still only one order');
  } finally {
    server.close();
  }
});

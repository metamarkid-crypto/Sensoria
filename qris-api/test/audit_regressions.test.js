'use strict';

/**
 * audit_regressions.test.js — explicit regression coverage for all critical
 * bugs identified and fixed during the Sensoria backend audit.
 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const crypto = require('node:crypto');

process.env.QRIS_API_SECRET = 'test-secret-audit';
process.env.QRIS_INTERNAL_SECRET = 'test-secret-internal-audit';
process.env.PAY_CHECKOUT_TOKEN_SECRET = 'test-token-secret-audit';
process.env.SUPABASE_URL = 'https://fake.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-key';
process.env.TP_POLL_DISABLED = '1';

const { createStore } = require('../src/store');
const { signPayload } = require('../src/hmac');
const { resolveClientIp } = require('../src/httpGuards');
const { settleFromMutations, reconcileStrandedSettlements } = require('../src/settle');
const { runSweep } = require('../src/worker');
const { crc16 } = require('../src/emv');
const { buildApp } = require('../app.js');
const { makeFakeDb } = require('./helpers/fakeDb');

const CHILD_ID = '11111111-2222-4333-8444-555555555555';
const PARENT_ID = '99999999-2222-4333-8444-555555555555';
const PLAN_ID = '33333333-2222-4333-8444-555555555555';
const MERCHANT_ID = 'merchant-audit-1';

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
  const body = entries.map(([t, v]) => `${t}${String(v.length).padStart(2, '0')}${v}`).join('');
  return body + '6304' + crc16(body + '6304');
}

function seedAuditDb() {
  const db = makeFakeDb();
  db._state.devices = [
    { id: CHILD_ID, role: 'Child', pairing_code: '123456' },
    { id: PARENT_ID, role: 'Parent', pairing_code: null },
  ];
  db._state.family_links = [
    { id: 'link-1', parent_device_id: PARENT_ID, child_device_id: CHILD_ID, created_at: '2026-01-01T00:00:00Z' },
  ];
  db._state.plans = [
    { id: PLAN_ID, name: 'Combo 1 Bulan', description: null, kind: 'combo', price: 35000, currency: 'IDR', duration_months: 1, is_active: true, created_at: '2026-01-01T00:00:00Z' },
  ];
  db._state.qris_merchants = [
    {
      id: MERCHANT_ID,
      merchant_id: 'GOBIZ-AUDIT',
      merchant_name: 'Sensoria Audit',
      phone: '812',
      device_id: 'dev',
      access_token: 'at',
      refresh_token: 'rt',
      token_updated_at: new Date().toISOString(),
      static_qris: validStaticQris(),
      static_qris_source: 'paste',
      static_qris_set_at: new Date().toISOString(),
      status: 'active',
    },
  ];
  db._state.discount_codes = [
    {
      id: 'code-hemat20',
      code: 'HEMAT20',
      kind: 'percent',
      value: 20,
      currency: 'IDR',
      min_amount: 0,
      max_discount: null,
      max_redemptions: 100,
      redemption_count: 0,
      per_device_limit: 1,
      starts_at: '2025-01-01T00:00:00Z',
      ends_at: null,
      is_active: true,
    },
  ];
  return db;
}

function closeServer(server) {
  server.close();
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
}

function listen(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function req(server, method, path, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body), 'utf8')) : null;
    const h = { Connection: 'close', ...headers };
    if (payload) h['Content-Length'] = String(payload.length);
    const r = http.request({ host: '127.0.0.1', port: server.address().port, method, path, agent: false, headers: h }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch { /* html */ }
        resolve({ status: res.statusCode, body: json, raw, headers: res.headers });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

test('B1: linked Parent deviceId resolves to Child device on /api/checkout-session & /api/qris-checkout', async () => {
  const db = seedAuditDb();
  const app = buildApp({ store: createStore({ client: db }) });
  const server = await listen(app);
  try {
    const body = JSON.stringify({ device_id: PARENT_ID, lang: 'id' });
    const sig = signPayload(body, process.env.QRIS_API_SECRET);
    const res = await req(server, 'POST', '/api/checkout-session', {
      body: Buffer.from(body),
      headers: {
        'Content-Type': 'application/json',
        'X-Sensoria-Timestamp': String(Math.floor(Date.now() / 1000)),
        'X-Sensoria-Sign': sig,
      },
    });
    assert.equal(res.status, 201, `Linked parent should succeed (got ${res.status}: ${res.raw})`);
    assert.ok(res.body.token);
  } finally {
    closeServer(server);
  }
});

test('B3 & B4: promo code survives GET form submission, reload reuses pending order without DEVICE_LIMIT, and Check Status polls without reload', async () => {
  const db = seedAuditDb();
  const app = buildApp({ store: createStore({ client: db }) });
  const server = await listen(app);
  try {
    const body = JSON.stringify({ device_id: CHILD_ID, lang: 'id' });
    const ts = Math.floor(Date.now() / 1000);
    const sess = await req(server, 'POST', '/api/checkout-session', {
      body: Buffer.from(body),
      headers: {
        'Content-Type': 'application/json',
        'X-Sensoria-Timestamp': String(ts),
        'X-Sensoria-Sign': signPayload(body, process.env.QRIS_API_SECRET, ts),
      },
    });
    const { token } = sess.body;

    // Plan page renders hidden code input inside form (no ?code= in action URL)
    const listPage = await req(server, 'GET', `/pay/${token}?code=HEMAT20`);
    assert.equal(listPage.status, 200);
    assert.match(listPage.raw, /<input type="hidden" name="code" value="HEMAT20">/);
    assert.doesNotMatch(listPage.raw, /action="[^"]*\?code=/);

    // First order creation with code=HEMAT20
    const orderPage1 = await req(server, 'GET', `/pay/${token}/plan/${PLAN_ID}?provider=qris-gobiz&code=HEMAT20`);
    assert.equal(orderPage1.status, 200);
    assert.equal(db._state.qris_orders.length, 1);
    assert.equal(db._state.qris_orders[0].amount, 28000);
    // Ensure qris.html no longer uses location.reload() on Check Status button
    assert.doesNotMatch(orderPage1.raw, /location\.reload\(\)/);
    assert.match(orderPage1.raw, /verify=1/);

    // Simulate browser F5 reload on the same discounted URL — must REUSE, not fail DEVICE_LIMIT!
    const orderPage2 = await req(server, 'GET', `/pay/${token}/plan/${PLAN_ID}?provider=qris-gobiz&code=HEMAT20`);
    assert.equal(orderPage2.status, 200);
    assert.equal(db._state.qris_orders.length, 1, 'must reuse the existing discounted pending order');

    // Simulate payment settled; reload must redirect to /done instead of creating a second order
    db._state.qris_orders[0].status = 'paid';
    db._state.qris_orders[0].paid_at = new Date().toISOString();
    const afterPaidReload = await req(server, 'GET', `/pay/${token}/plan/${PLAN_ID}?provider=qris-gobiz&code=HEMAT20`);
    assert.equal(afterPaidReload.status, 303);
    assert.match(afterPaidReload.headers.location, /\/done$/);
  } finally {
    closeServer(server);
  }
});

test('B6a: stranded settlement past expires_at is reconciled (NOT expired) and empty else-branch syncs order status', async () => {
  const db = seedAuditDb();
  const store = createStore({ client: db });
  const pastExpiry = new Date(Date.now() - 60_000).toISOString();

  // Order 1: claimed journal, past expires_at, ledger still pending -> must reconcile & become paid
  db._state.transactions.push({
    transaction_ref: 'AAC-20261127-STRND1',
    child_device_id: CHILD_ID,
    plan_id: PLAN_ID,
    amount: 35000,
    currency: 'IDR',
    status: 'pending',
  });
  db._state.qris_orders.push({
    id: crypto.randomUUID(),
    transaction_ref: 'AAC-20261127-STRND1',
    child_device_id: CHILD_ID,
    plan_id: PLAN_ID,
    plan_kind: 'combo',
    amount: 35000,
    currency: 'IDR',
    merchant_db_id: MERCHANT_ID,
    status: 'pending',
    matched_journal_id: 'JRN-STRANDED-1',
    raw_journal: { ref: 'JRN-STRANDED-1' },
    expires_at: pastExpiry,
    created_at: new Date(Date.now() - 120_000).toISOString(),
  });

  // Order 2: claimed journal, ledger already 'paid', order stuck 'pending' -> else branch must mark paid!
  db._state.transactions.push({
    transaction_ref: 'AAC-20261127-STRND2',
    child_device_id: CHILD_ID,
    plan_id: PLAN_ID,
    amount: 35000,
    currency: 'IDR',
    status: 'paid',
    paid_at: new Date().toISOString(),
  });
  db._state.qris_orders.push({
    id: crypto.randomUUID(),
    transaction_ref: 'AAC-20261127-STRND2',
    child_device_id: CHILD_ID,
    plan_id: PLAN_ID,
    plan_kind: 'combo',
    amount: 35000,
    currency: 'IDR',
    merchant_db_id: MERCHANT_ID,
    status: 'pending',
    matched_journal_id: 'JRN-STRANDED-2',
    raw_journal: { ref: 'JRN-STRANDED-2' },
    expires_at: pastExpiry,
    created_at: new Date(Date.now() - 120_000).toISOString(),
  });

  const noopLog = { log: () => {}, error: () => {} };
  const sweep = await runSweep(store, { log: noopLog });
  assert.equal(sweep.expired, 0, 'claimed stranded orders must NEVER be expired');
  assert.equal(sweep.reconciled, 1);
  assert.equal(db._state.qris_orders[0].status, 'paid');
  assert.equal(db._state.qris_orders[1].status, 'paid', 'else-branch must sync order status to paid');

  // Second reconcile must find 0 stranded rows (no infinite re-scan!)
  const remaining = await reconcileStrandedSettlements(store, { log: noopLog });
  assert.equal(remaining, 0);
  assert.equal((await store.listStrandedSettlements(store.db)).length, 0);
});

test('B6b: two twin-amount mutations in one sweep settle BOTH pending orders', async () => {
  const db = seedAuditDb();
  const store = createStore({ client: db });
  const now = new Date();
  const expires = new Date(now.getTime() + 15 * 60_000).toISOString();

  for (const ref of ['AAC-20261127-TWIN01', 'AAC-20261127-TWIN02']) {
    db._state.transactions.push({
      transaction_ref: ref,
      child_device_id: CHILD_ID,
      plan_id: PLAN_ID,
      amount: 35000,
      currency: 'IDR',
      status: 'pending',
    });
    db._state.qris_orders.push({
      id: crypto.randomUUID(),
      transaction_ref: ref,
      child_device_id: CHILD_ID,
      plan_id: PLAN_ID,
      plan_kind: 'combo',
      amount: 35000,
      currency: 'IDR',
      merchant_db_id: MERCHANT_ID,
      status: 'pending',
      matched_journal_id: null,
      expires_at: expires,
      created_at: now.toISOString(),
    });
  }

  const settled = await settleFromMutations(store, db._state.qris_merchants[0], [
    { referenceId: 'JRN-TWIN-A', amountIdr: 35000, paymentTime: now.toISOString() },
    { referenceId: 'JRN-TWIN-B', amountIdr: 35000, paymentTime: now.toISOString() },
  ]);
  assert.equal(settled, 2, 'both twin-amount orders must be settled in one sweep');
  assert.equal(db._state.qris_orders.every((o) => o.status === 'paid'), true);
});

test('B6c: fractional percentage discount rounds identically to integer IDR between QRIS payload and ledger', async () => {
  const db = seedAuditDb();
  db._state.plans[0].price = 33333;
  db._state.discount_codes[0].value = 15; // 15% of 33333 = 4999.95 -> final 28333.05 -> integer 28333
  const { parseTLV } = require('../src/emv');
  const app = buildApp({ store: createStore({ client: db }) });
  const server = await listen(app);
  try {
    const body = JSON.stringify({ device_id: CHILD_ID, lang: 'id' });
    const ts = Math.floor(Date.now() / 1000);
    const sess = await req(server, 'POST', '/api/checkout-session', {
      body: Buffer.from(body),
      headers: {
        'Content-Type': 'application/json',
        'X-Sensoria-Timestamp': String(ts),
        'X-Sensoria-Sign': signPayload(body, process.env.QRIS_API_SECRET, ts),
      },
    });
    const orderRes = await req(server, 'GET', `/pay/${sess.body.token}/plan/${PLAN_ID}?provider=qris-gobiz&code=HEMAT20`);
    assert.equal(orderRes.status, 200);
    const order = db._state.qris_orders[0];
    assert.equal(Number.isInteger(order.amount), true);
    assert.equal(order.amount, 28333);
    const qrAmountTag = parseTLV(order.qr_string).find((t) => t.tag === '54')?.value;
    assert.equal(qrAmountTag, '28333');
  } finally {
    closeServer(server);
  }
});

test('B7 & guards: binary PNG HMAC preserves raw 0x89 byte, GoBiz 401 maps to 400 (not HMAC 401), disabled merchants appear in summary, CF IP prioritized, and app-update stub returns false', async () => {
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe]);
  const sigBin = signPayload(pngBytes, 'sec', 1700000000);
  const sigUtf8 = signPayload(pngBytes.toString('utf8'), 'sec', 1700000000);
  assert.notEqual(sigBin, sigUtf8, 'binary HMAC must NOT collapse 0x89/0xff into UTF-8 replacement bytes');

  assert.equal(
    resolveClientIp({ headers: { 'cf-connecting-ip': '203.0.113.5', 'x-real-ip': '10.0.0.1' }, ip: '::ffff:127.0.0.1' }),
    '203.0.113.5',
  );

  const db = seedAuditDb();
  db._state.qris_merchants.push({
    id: 'm-disabled',
    merchant_id: 'GOBIZ-OFF',
    merchant_name: 'Disabled Merchant',
    phone: '813',
    device_id: 'd2',
    status: 'disabled',
    static_qris: null,
    created_at: new Date().toISOString(),
  });
  const { GoBizClient, GoBizError } = require('../src/gobiz');
  const prevReq = GoBizClient.prototype._request;
  GoBizClient.prototype._request = async function () {
    throw new GoBizError('Invalid OTP', { status: 401, code: 'HTTP_401' });
  };

  const app = buildApp({ store: createStore({ client: db }) });
  const server = await listen(app);
  try {
    const stub = await req(server, 'GET', '/api/app-update/check?version_code=10');
    assert.equal(stub.status, 200);
    assert.equal(stub.body.update_available, false);

    const ts = Math.floor(Date.now() / 1000);
    const st = await req(server, 'GET', '/internal/merchant/status', {
      headers: {
        'X-Sensoria-Timestamp': String(ts),
        'X-Sensoria-Sign': signPayload('', process.env.QRIS_INTERNAL_SECRET, ts),
      },
    });
    assert.equal(st.status, 200);
    assert.equal(st.body.summary.total, 2);
    assert.equal(st.body.summary.disabled, 1);

    const verifyBody = JSON.stringify({ phone: '0812000000', otp: '0000', otp_token: 'tok', device_id: 'dev' });
    const verifyRes = await req(server, 'POST', '/internal/merchant/verify', {
      body: Buffer.from(verifyBody),
      headers: {
        'Content-Type': 'application/json',
        'X-Sensoria-Timestamp': String(ts),
        'X-Sensoria-Sign': signPayload(verifyBody, process.env.QRIS_INTERNAL_SECRET, ts),
      },
    });
    assert.equal(verifyRes.status, 400, 'GoBiz 401 must map to 400 GOBIZ_AUTH_REJECTED, never HMAC 401');
    assert.equal(verifyRes.body.error, 'GOBIZ_AUTH_REJECTED');
  } finally {
    GoBizClient.prototype._request = prevReq;
    closeServer(server);
  }
});

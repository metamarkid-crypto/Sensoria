'use strict';

/**
 * publicAgencyApply.test.js — covers POST /api/public/agency-apply:
 *   • CORS allowlist for https://aacsensoria.id (+ local dev) vs blocked third-party origins
 *   • Happy path: writes pending application into agency_applications with normalized email + IP
 *   • Honeypot trap: returns 200 without polluting database
 *   • Duplicate active agency / duplicate pending email → 409 conflict
 *   • Validation errors → 400
 *   • Existing HMAC-gated mobile routes remain untouched
 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

process.env.QRIS_API_SECRET = 'test-secret-pub';
process.env.QRIS_INTERNAL_SECRET = 'test-secret-internal-pub';
process.env.PAY_CHECKOUT_TOKEN_SECRET = 'test-token-secret-pub';
process.env.SUPABASE_URL = 'https://fake.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-key';
process.env.TP_POLL_DISABLED = '1';

const { createStore } = require('../src/store');
const { buildApp } = require('../app.js');
const { makeFakeDb } = require('./helpers/fakeDb');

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
    const payload =
      body !== undefined
        ? Buffer.isBuffer(body)
          ? body
          : Buffer.from(JSON.stringify(body), 'utf8')
        : null;
    const h = { Connection: 'close', ...headers };
    if (payload) {
      h['Content-Length'] = String(payload.length);
      if (!h['Content-Type']) h['Content-Type'] = 'application/json';
    }
    const r = http.request(
      { host: '127.0.0.1', port: server.address().port, method, path, agent: false, headers: h },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch {
            /* plain */
          }
          resolve({ status: res.statusCode, body: json, raw, headers: res.headers });
        });
      },
    );
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

test('POST /api/public/agency-apply: CORS, honeypot, valid submit, and duplicate guards work cleanly', async () => {
  const db = makeFakeDb({
    agency_users: [{ email: 'existing@slbmadani.id', agency_id: 'ag-1', role: 'owner' }],
  });
  const app = buildApp({ store: createStore({ client: db }) });
  const server = await listen(app);
  try {
    // 1) Preflight OPTIONS allows aacsensoria.id and suppresses unknown origin
    const okOpt = await req(server, 'OPTIONS', '/api/public/agency-apply', {
      headers: { Origin: 'https://aacsensoria.id' },
    });
    assert.equal(okOpt.status, 204);
    assert.equal(okOpt.headers['access-control-allow-origin'], 'https://aacsensoria.id');

    const badOpt = await req(server, 'OPTIONS', '/api/public/agency-apply', {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(badOpt.status, 204);
    assert.equal(badOpt.headers['access-control-allow-origin'], undefined);

    // 2) Honeypot silently succeeds without inserting row
    const botRes = await req(server, 'POST', '/api/public/agency-apply', {
      body: {
        name: 'Bot School',
        kind: 'school',
        contact_name: 'Bot',
        contact_email: 'bot@spam.example',
        contact_phone: '081234567890',
        city: 'Jakarta',
        _hp: 'https://spam-link.example',
      },
    });
    assert.equal(botRes.status, 200);
    assert.equal(db._state.agency_applications.length, 0);

    // 3) Invalid phone / name rejected with 400
    const badRes = await req(server, 'POST', '/api/public/agency-apply', {
      body: {
        name: 'A',
        kind: 'school',
        contact_name: 'Ibu Ani',
        contact_email: 'ani@slb.sch.id',
        contact_phone: '123',
        city: 'Bandung',
      },
    });
    assert.equal(badRes.status, 400);

    // 4) Valid public application persists as pending with CF-Connecting-IP captured
    const validRes = await req(server, 'POST', '/api/public/agency-apply', {
      headers: {
        Origin: 'https://aacsensoria.id',
        'CF-Connecting-IP': '198.51.100.42',
      },
      body: {
        name: 'SLB Harapan Nusantara',
        kind: 'school',
        contact_name: 'Budi Santoso',
        contact_email: '  Budi@Harapan.SCH.ID ',
        contact_phone: '+62 812-3456-7890',
        city: 'Surabaya',
        estimated_reach: '80 keluarga',
        notes: 'Ingin bergabung sebagai mitra terapi anak.',
      },
    });
    assert.equal(validRes.status, 201);
    assert.equal(validRes.body.ok, true);
    assert.equal(validRes.body.status, 'pending');
    assert.equal(db._state.agency_applications.length, 1);
    const saved = db._state.agency_applications[0];
    assert.equal(saved.contact_email, 'budi@harapan.sch.id');
    assert.equal(saved.source_ip, '198.51.100.42');

    // 5) Duplicate pending application rejected with 409
    const dupPending = await req(server, 'POST', '/api/public/agency-apply', {
      body: {
        name: 'SLB Harapan Nusantara',
        kind: 'school',
        contact_name: 'Budi',
        contact_email: 'budi@harapan.sch.id',
        contact_phone: '081234567890',
        city: 'Surabaya',
      },
    });
    assert.equal(dupPending.status, 409);
    assert.equal(dupPending.body.error, 'ALREADY_PENDING');

    // 6) Existing active partner email rejected with 409
    const dupPartner = await req(server, 'POST', '/api/public/agency-apply', {
      body: {
        name: 'SLB Madani',
        kind: 'school',
        contact_name: 'Admin Madani',
        contact_email: 'existing@slbmadani.id',
        contact_phone: '081234567890',
        city: 'Medan',
      },
    });
    assert.equal(dupPartner.status, 409);
    assert.equal(dupPartner.body.error, 'ALREADY_PARTNER');

    // 7) Mobile /api routes stay HMAC-gated
    const hmacCheck = await req(server, 'POST', '/api/qris-checkout', {
      body: { device_id: '111', plan_id: '222' },
    });
    assert.equal(hmacCheck.status, 401);
  } finally {
    closeServer(server);
  }
});

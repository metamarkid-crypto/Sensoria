'use strict';

/**
 * app.js — Sensoria QRIS API (Express, port 3200, api.aacsensoria.id).
 */

const express = require('express');
const { createStore } = require('./src/store');
const { hmacVerify } = require('./src/hmac');
const {
  makeIpRateLimit,
  internalIpAllowlist,
  parseMultipart,
} = require('./src/httpGuards');
const mobileRoutes = require('./src/routes/mobile');
const internalRoutes = require('./src/routes/internal');
const webRoutes = require('./src/routes/web');
const publicAgencyRoutes = require('./src/routes/publicAgency');
const demoTtsRoutes = require('./src/routes/demoTts');

function buildApp(opts = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Behind Cloudflare Edge -> Nginx (2 hops) on VPS.
  app.set('trust proxy', 2);

  // -- helmet-lite ------------------------------------------------------------
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // -- store (real or injected) ----------------------------------------------
  const store = opts.store || createStore();
  app.set('store', store);

  // -- health (before everything) --------------------------------------------
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'qris-api',
      uptime_s: Math.floor(process.uptime()),
      ts: new Date().toISOString(),
    });
  });

  // -- legacy APK compatibility stub (App Update feature removed) -------------
  // Installed Android APKs still poll this endpoint; returning update_available=false
  // lets them resolve cleanly in 1 request instead of 5x exponential retry on 404.
  app.get('/api/app-update/check', (_req, res) => {
    res.json({
      update_available: false,
      latest_version_code: 0,
      latest_version_name: null,
      release_notes: null,
      mandatory: false,
      download_url: null,
      apk_ready: false,
    });
  });

  // -- rate limiting (Cloudflare-aware IP) -----------------------------------
  const ipRateLimit = makeIpRateLimit();
  const webRateLimit = makeIpRateLimit({
    max: parseInt(process.env.QRIS_WEB_RATE_MAX || '60', 10),
  });
  const publicApplyRateLimit = opts.publicApplyRateLimit || makeIpRateLimit({
    windowMs: 60 * 60 * 1000,
    max: parseInt(process.env.QRIS_PUBLIC_APPLY_MAX || '8', 10),
  });
  const demoTtsRateLimit = opts.demoTtsRateLimit || makeIpRateLimit({
    windowMs: 60 * 1000,
    max: parseInt(process.env.QRIS_DEMO_TTS_MAX || '30', 10),
  });
  const ttsRateLimit = makeIpRateLimit({
    windowMs: 60 * 1000,
    max: parseInt(process.env.QRIS_TTS_RATE_MAX || '40', 10),
  });
  const visionRateLimit = opts.visionRateLimit || makeIpRateLimit({
    windowMs: 60 * 1000,
    max: parseInt(process.env.QRIS_VISION_RATE_MAX || '20', 10),
  });
  app.use('/api/qris-checkout', ipRateLimit);
  app.use('/api/qris-status', ipRateLimit);
  app.use('/api/checkout-session', ipRateLimit);
  app.use('/api/tts', ttsRateLimit);
  app.use('/api/webhook/toyyibpay', ipRateLimit);
  app.use('/pay', webRateLimit);

  // -- public demo ElevenLabs TTS (CORS + IP rate limited + whitelisted) -----
  app.use(
    '/api/public/demo-tts',
    demoTtsRateLimit,
    express.json({ limit: '4kb' }),
    demoTtsRoutes.router,
  );

  // -- public agency onboarding (no HMAC, CORS + IP rate limited) -----------
  app.use(
    '/api/public',
    publicApplyRateLimit,
    express.json({ limit: '16kb' }),
    publicAgencyRoutes.router,
  );

  // -- browser checkout (signed checkout token) ------------------------------
  app.use('/', webRoutes.router);

  // -- mobile AI Vision Auto-Tag (HMAC + 6MB payload limit for camera JPEGs) -
  app.post(
    '/api/ai/tag-image',
    visionRateLimit,
    express.raw({ type: 'application/json', limit: '6mb' }),
    hmacVerify(opts.hmac || { secretEnv: 'QRIS_API_SECRET' }),
    mobileRoutes.mobileVisionTag,
  );

  // -- mobile Custom Card Image Upload (HMAC + 1MB payload limit) ------------
  app.post(
    '/api/custom-cards/image',
    visionRateLimit,
    express.raw({ type: 'application/json', limit: '1mb' }),
    hmacVerify(opts.hmac || { secretEnv: 'QRIS_API_SECRET' }),
    mobileRoutes.mobileCustomCardImageUpload,
  );

  // -- mobile API (HMAC with QRIS_API_SECRET) --------------------------------
  app.use(
    '/api',
    express.raw({ type: 'application/json', limit: '64kb' }),
    hmacVerify(opts.hmac || { secretEnv: 'QRIS_API_SECRET' }),
    mobileRoutes.router,
  );

  // -- /internal/* : dashboard server actions (HMAC with QRIS_INTERNAL_SECRET)
  app.use(
    '/internal',
    internalIpAllowlist(opts.internalAllowlist),
    express.raw({ type: '*/*', limit: '8mb' }),
    hmacVerify(opts.internalHmac || opts.hmac || { secretEnv: 'QRIS_INTERNAL_SECRET' }),
    parseMultipart,
    internalRoutes.router,
  );

  // -- 404 + error sink ------------------------------------------------------
  app.use((_req, res) => res.status(404).json({ error: 'NOT_FOUND', message: 'Endpoint tidak ditemukan.' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    console.error('[qris-api] unhandled:', err.code || '', err.message);
    if (process.env.QRIS_DEBUG === '1') console.error(err.stack);
    const status = err.status || 500;
    const message = status < 500 && err.message ? err.message : 'Terjadi kesalahan server. Coba lagi.';
    res.status(status).json({
      error: err.code || 'INTERNAL_ERROR',
      message,
    });
  });

  return app;
}

if (require.main === module) {
  require('dotenv').config();
  if (!process.env.QRIS_INTERNAL_SECRET) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('[qris-api] FATAL: QRIS_INTERNAL_SECRET wajib di-set pada mode produksi.');
    }
    console.warn('[qris-api] PERINGATAN: QRIS_INTERNAL_SECRET belum di-set — fallback ke QRIS_API_SECRET.');
  } else if (process.env.QRIS_INTERNAL_SECRET === process.env.QRIS_API_SECRET) {
    console.warn('[qris-api] PERINGATAN KEAMANAN: QRIS_INTERNAL_SECRET identik dengan QRIS_API_SECRET.');
  }

  const app = buildApp();
  const PORT = parseInt(process.env.PORT || '3200', 10);
  const server = app.listen(PORT, () => {
    console.log(`[qris-api] listening on :${PORT}`);
  });

  let worker = null;
  if (!/^(1|true|yes)$/i.test(process.env.WORKER_DISABLED || '')) {
    const { createWorker } = require('./src/worker');
    worker = createWorker();
    worker.start();
    console.log('[qris-api] worker attached to HTTP process');
  }

  let tpTask = null;
  const tpExplicitlyEnabled = /^(0|false|no)$/i.test(process.env.TP_POLL_DISABLED || '1');
  const tpConfigured = Boolean(process.env.TOYYIBPAY_SECRET_KEY && process.env.TOYYIBPAY_CATEGORY_CODE);
  if (tpExplicitlyEnabled && tpConfigured) {
    const nodeCron = require('node-cron');
    const providers = require('./src/providers');
    const store = app.get('store');
    let tpSweeping = false;
    tpTask = nodeCron.schedule(process.env.TP_POLL_CRON || '*/30 * * * * *', async () => {
      if (tpSweeping) return;
      tpSweeping = true;
      try {
        const orders = await store.listPendingProviderOrders(store.db, 'toyyibpay');
        for (const order of orders) {
          await providers.pollToyyibPayOrder(store, store.db, order);
        }
      } catch (err) {
        console.error('[qris-api] toyyibPay poll gagal:', err.message);
      } finally {
        tpSweeping = false;
      }
    });
    console.log('[qris-api] toyyibPay poller attached (MY orders)');
  }

  const shutdown = () => {
    if (worker) worker.stop();
    if (tpTask) tpTask.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { buildApp, makeIpRateLimit, internalIpAllowlist };

'use strict';

/**
 * routes/mobile.js — mobile-facing checkout endpoints (HMAC-gated).
 *
 *   POST /api/qris-checkout  {device_id, plan_id}
 *   POST /api/qris-status    {order_id}
 *   POST /api/checkout-session {device_id, lang}
 */

const express = require('express');
const QRCode = require('qrcode');
const providers = require('../providers');
const { instantVerify } = require('../settle');
const { createCheckoutToken } = require('../checkoutToken');

const router = express.Router();

const MAX_OPEN_ORDERS = parseInt(process.env.QRIS_MAX_OPEN_ORDERS || '3', 10);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveChildTarget(store, deviceId) {
  if (typeof store.resolveCheckoutChildDevice === 'function') {
    return store.resolveCheckoutChildDevice(store.db, deviceId);
  }
  return store.getChildDevice(store.db, deviceId);
}

async function qrisCheckout(req, res, next) {
  try {
    const { device_id: deviceId, plan_id: planId } = req.body || {};
    const store = req.app.get('store');

    if (!deviceId || !planId) {
      return res.status(400).json({ error: 'BAD_REQUEST', message: 'device_id dan plan_id wajib diisi.' });
    }
    if (!UUID_RE.test(String(deviceId)) || !UUID_RE.test(String(planId))) {
      return res.status(400).json({ error: 'BAD_REQUEST', message: 'Format id tidak valid.' });
    }

    const device = await resolveChildTarget(store, deviceId);
    if (!device) {
      return res.status(404).json({ error: 'DEVICE_NOT_FOUND', message: 'Perangkat tidak ditemukan.' });
    }
    if (device.role !== 'Child') {
      return res.status(403).json({ error: 'NOT_A_CHILD_DEVICE', message: 'Pembayaran hanya untuk perangkat anak.' });
    }

    const plan = await store.getPlan(store.db, planId);
    if (!plan) {
      return res.status(404).json({ error: 'PLAN_NOT_FOUND', message: 'Paket tidak ditemukan.' });
    }
    if (!plan.is_active) {
      return res.status(403).json({ error: 'PLAN_INACTIVE', message: 'Paket tidak tersedia.' });
    }

    const recent = await store.countRecentOrdersForDevice(store.db, device.id);
    if (recent >= MAX_OPEN_ORDERS) {
      return res.status(429).json({
        error: 'TOO_MANY_ORDERS',
        message: 'Terlalu banyak transaksi berjalan. Selesaikan atau tunggu sebelumnya.',
      });
    }

    const { order, qrString } = await providers.createQrisOrder(store, store.db, {
      device,
      plan,
      reuseExisting: false,
    });

    const qrisImageBase64 = await QRCode.toBuffer(qrString, {
      errorCorrectionLevel: 'M',
      margin: 2,
      scale: 6,
    });

    return res.status(201).json({
      order_id: order.id,
      transaction_ref: order.transaction_ref,
      qris_image_base64: qrisImageBase64.toString('base64'),
      qris_expires_at: order.expires_at,
      amount: Number(order.amount),
      plan_name: plan.name,
    });
  } catch (err) {
    return next(err);
  }
}

async function qrisStatus(req, res, next) {
  try {
    const { order_id: orderId } = req.body || {};
    const store = req.app.get('store');

    if (!orderId || !UUID_RE.test(String(orderId))) {
      return res.status(400).json({ error: 'BAD_REQUEST', message: 'order_id wajib diisi.' });
    }

    const order = await store.getOrderById(store.db, orderId);
    if (!order) {
      return res.status(404).json({ error: 'ORDER_NOT_FOUND', message: 'Transaksi tidak ditemukan.' });
    }

    if (order.status === 'pending') {
      const fresh = await instantVerify(store, order);
      return res.json(toStatusBody(fresh || order));
    }

    return res.json(toStatusBody(order));
  } catch (err) {
    return next(err);
  }
}

function toStatusBody(order) {
  return {
    status: order.status,
    paid_at: order.paid_at,
    transaction_ref: order.transaction_ref,
    amount: Number(order.amount),
    expires_at: order.expires_at,
    order_id: order.id,
  };
}

async function checkoutSession(req, res, next) {
  try {
    const {
      device_id: deviceId,
      lang,
      region,
      currency: rawCurrency,
      referral_code: rawRefCode,
      code: rawCode,
    } = req.body || {};
    const store = req.app.get('store');

    if (!deviceId || !UUID_RE.test(String(deviceId))) {
      return res.status(400).json({ error: 'BAD_REQUEST', message: 'device_id wajib diisi.' });
    }

    const device = await resolveChildTarget(store, deviceId);
    if (!device) {
      return res.status(404).json({ error: 'DEVICE_NOT_FOUND', message: 'Perangkat tidak ditemukan.' });
    }
    if (device.role !== 'Child') {
      return res.status(403).json({ error: 'NOT_A_CHILD_DEVICE', message: 'Pembayaran hanya untuk perangkat anak.' });
    }

    const recent = await store.countRecentOrdersForDevice(store.db, device.id);
    if (recent >= MAX_OPEN_ORDERS) {
      return res.status(429).json({
        error: 'TOO_MANY_ORDERS',
        message: 'Terlalu banyak transaksi berjalan. Selesaikan atau tunggu sebelumnya.',
      });
    }

    const cfCountry = req.get('cf-ipcountry') || (typeof region === 'string' ? region : undefined);
    const { token, expiresAt, currency } = createCheckoutToken(device.id, lang, {
      country: cfCountry,
      currency: rawCurrency,
    });
    const cleanRef = String(rawRefCode || rawCode || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '')
      .slice(0, 40);
    const url = cleanRef
      ? `/pay/${token}?code=${encodeURIComponent(cleanRef)}`
      : `/pay/${token}`;
    return res.status(201).json({
      token,
      url,
      expires_at: expiresAt,
      currency,
    });
  } catch (err) {
    return next(err);
  }
}

const ttsCache = require('../ttsCache');

async function mobileTts(req, res, next) {
  try {
    const { text, language = 'id', profile = 'wanita' } = req.body || {};
    const { buffer, cacheStatus } = await ttsCache.synthesize({ text, language, profile });
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-TTS-Cache', cacheStatus);
    return res.status(200).send(buffer);
  } catch (err) {
    if (err && err.status && err.status < 600) {
      return res.status(err.status).json({
        error: err.code || 'TTS_ERROR',
        message: err.message,
      });
    }
    return next(err);
  }
}

const visionTag = require('../visionTag');

async function mobileVisionTag(req, res, next) {
  try {
    const { imageBase64, mimeType = 'image/jpeg' } = req.body || {};
    const result = await visionTag.tagImage({ imageBase64, mimeType });
    return res.status(200).json(result);
  } catch (err) {
    if (err && err.status && err.status < 600) {
      return res.status(err.status).json({
        error: err.code || 'VISION_ERROR',
        message: err.message,
      });
    }
    return next(err);
  }
}

const customCardImages = require('../customCardImages');

async function mobileCustomCardImageUpload(req, res, next) {
  try {
    const { childDeviceId, wordId, imageBase64 } = req.body || {};
    const result = customCardImages.saveCustomCardImage({ childDeviceId, wordId, imageBase64 });
    return res.status(200).json(result);
  } catch (err) {
    if (err && err.status && err.status < 600) {
      return res.status(err.status).json({
        error: err.code || 'IMAGE_UPLOAD_ERROR',
        message: err.message,
      });
    }
    return next(err);
  }
}

async function mobileCustomCardImageDelete(req, res, next) {
  try {
    const { childDeviceId, wordId } = req.body || {};
    const result = customCardImages.deleteCustomCardImage({ childDeviceId, wordId });
    return res.status(200).json(result);
  } catch (err) {
    if (err && err.status && err.status < 600) {
      return res.status(err.status).json({
        error: err.code || 'IMAGE_DELETE_ERROR',
        message: err.message,
      });
    }
    return next(err);
  }
}

router.post('/qris-checkout', qrisCheckout);
router.post('/qris-status', qrisStatus);
router.post('/checkout-session', checkoutSession);
router.post('/tts', mobileTts);
router.delete('/custom-cards/image', mobileCustomCardImageDelete);

module.exports = {
  router,
  mobileVisionTag,
  mobileCustomCardImageUpload,
  MAX_OPEN_ORDERS,
};

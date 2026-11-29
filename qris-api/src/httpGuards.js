'use strict';

/**
 * httpGuards.js — HTTP middleware helpers extracted from app.js:
 *   • resolveClientIp (Cloudflare CF-Connecting-IP + Nginx real-ip aware)
 *   • makeIpRateLimit (sliding window per resolved client IP)
 *   • internalIpAllowlist (optional C-4 IP gate for /internal/*)
 *   • parseMultipart (lightweight parser for /internal/merchant/qr-image)
 */

const IP_SIMPLE_RE = /^[0-9a-fA-F:.]{3,45}$/;

function normalizeIp(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/^::ffff:/i, '');
  return IP_SIMPLE_RE.test(trimmed) ? trimmed : '';
}

/**
 * Resolve the true client IP behind Cloudflare Edge -> Nginx -> Express.
 * Prioritizes `cf-connecting-ip` (set by Cloudflare Edge and stripped/overwritten
 * on proxied requests), then `x-real-ip`, then Express `req.ip`.
 */
function resolveClientIp(req) {
  const cfIp = normalizeIp(typeof req.get === 'function' ? req.get('cf-connecting-ip') : req.headers?.['cf-connecting-ip']);
  if (cfIp) return cfIp;

  const realIp = normalizeIp(typeof req.get === 'function' ? req.get('x-real-ip') : req.headers?.['x-real-ip']);
  if (realIp) return realIp;

  const expressIp = normalizeIp(req.ip || req.socket?.remoteAddress || '');
  return expressIp || 'unknown';
}

/** Minimal sliding-window rate limiter per resolved client IP. */
function makeIpRateLimit(opts = {}) {
  const windowMs = opts.windowMs || parseInt(process.env.QRIS_RATE_WINDOW_MS || '60000', 10);
  const max = opts.max || parseInt(process.env.QRIS_RATE_MAX || '20', 10);
  const hits = new Map(); // ip -> [timestamps]

  return function rateLimit(req, res, next) {
    const ip = resolveClientIp(req);
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter((t) => now - t < windowMs);

    if (recent.length >= max) {
      return res.status(429).json({
        error: 'RATE_LIMITED',
        message: 'Terlalu banyak permintaan. Coba lagi sebentar.',
      });
    }

    recent.push(now);
    hits.set(ip, recent);

    if (hits.size > 10000) {
      // Drop oldest/stale entries boundedly without scanning forever on hot path.
      let removed = 0;
      for (const [k, v] of hits) {
        if (v.every((t) => now - t >= windowMs)) {
          hits.delete(k);
          removed += 1;
        }
        if (removed >= 1000) break;
      }
    }
    return next();
  };
}

/** Optional IP allowlist for /internal/* (HARDENING C-4). */
function internalIpAllowlist(override) {
  const raw = override ?? process.env.QRIS_INTERNAL_ALLOWLIST ?? '';
  const list = String(raw)
    .split(',')
    .map((s) => s.trim().replace(/^::ffff:/i, ''))
    .filter(Boolean);

  if (list.length === 0 || list.includes('*')) {
    return function internalAllowlist(_req, _res, next) {
      return next();
    };
  }

  return function internalAllowlist(req, res, next) {
    const ip = resolveClientIp(req);
    if (list.includes(ip)) return next();
    console.warn('[qris-api] /internal ditolak untuk IP', ip);
    return res.status(403).json({
      error: 'FORBIDDEN',
      message: 'Endpoint internal tidak dapat diakses dari jaringan ini.',
    });
  };
}

/**
 * Multipart/form-data parser for /internal/merchant/qr-image.
 * Extracts the single `file` field's raw bytes and text fields after HMAC
 * verification has already validated the exact raw payload bytes.
 */
function parseMultipart(req, res, next) {
  const contentType = req.headers['content-type'] || '';
  if (!contentType.startsWith('multipart/form-data')) {
    return next();
  }

  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!m) {
    return res.status(400).json({ error: 'BAD_MULTIPART', message: 'Boundary multipart tidak ditemukan.' });
  }

  const boundary = '--' + (m[1] || m[2]).trim();
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
  const bodyBinary = body.toString('binary');
  const parts = bodyBinary.split(boundary).slice(1, -1);

  for (const part of parts) {
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd === -1) continue;

    const headers = part.slice(0, headerEnd);
    const value = part.slice(headerEnd + 4).replace(/\r\n$/, '');
    const nameMatch = /name="([^"]+)"/.exec(headers);
    const fileMatch = /filename="([^"]*)"/.exec(headers);
    const fieldName = nameMatch ? nameMatch[1] : null;

    if (fileMatch) {
      const partStart = bodyBinary.indexOf(part);
      const bufferStart = partStart + headerEnd + 4;
      const bufferEnd = bufferStart + Buffer.byteLength(value, 'binary');
      req.file = { fieldname: fieldName, filename: fileMatch[1], buffer: body.subarray(bufferStart, bufferEnd) };
      continue;
    }

    if (fieldName) {
      if (!req.body || typeof req.body !== 'object' || Buffer.isBuffer(req.body)) {
        req.body = {};
      }
      req.body[fieldName] = Buffer.from(value, 'binary').toString('utf8');
    }
  }

  if (!req.body || Buffer.isBuffer(req.body)) req.body = {};
  return next();
}

module.exports = {
  resolveClientIp,
  makeIpRateLimit,
  internalIpAllowlist,
  parseMultipart,
};

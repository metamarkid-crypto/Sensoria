'use strict';

/**
 * publicAgency.js — Public onboarding route for prospective Sensoria partners
 * submitted from https://aacsensoria.id/become-agency/.
 *
 * Mounted on /api/public BEFORE the HMAC-gated /api mobile router, protected
 * instead by strict origin CORS, Cloudflare-aware IP rate limiting, honeypot
 * filtering, and Postgres partial-unique pending email deduplication.
 */

const express = require('express');
const { resolveClientIp } = require('../httpGuards');

const router = express.Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_KINDS = new Set(['school', 'therapist', 'clinic', 'other']);
const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

function resolveAllowedOrigin(originHeader) {
  if (!originHeader || typeof originHeader !== 'string') return null;
  const origin = originHeader.trim();
  const configured = String(
    process.env.PUBLIC_APPLY_ALLOWED_ORIGINS ||
      'https://aacsensoria.id,https://www.aacsensoria.id',
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (configured.includes(origin) || LOCAL_ORIGIN_RE.test(origin)) {
    return origin;
  }
  return null;
}

function applyPublicCors(req, res, next) {
  const allowedOrigin = resolveAllowedOrigin(req.get('origin'));
  if (allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  return next();
}

function cleanText(val, maxLen) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

router.use(applyPublicCors);

router.post('/agency-apply', async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};

    // Silent honeypot for automated form bots.
    if (cleanText(body._hp, 100) || cleanText(body.company_website_hp, 100)) {
      return res.status(200).json({
        ok: true,
        application_id: null,
        status: 'pending',
        message: 'Terima kasih, pengajuan Anda sudah kami terima.',
      });
    }

    const name = cleanText(body.name, 120);
    const kindRaw = cleanText(body.kind, 24).toLowerCase() || 'school';
    const kind = ALLOWED_KINDS.has(kindRaw) ? kindRaw : '';
    const contactName = cleanText(body.contact_name, 120);
    const contactEmail = cleanText(body.contact_email, 160).toLowerCase();
    const contactPhone = cleanText(body.contact_phone, 40);
    const city = cleanText(body.city, 80);
    const websiteOrSocial = cleanText(body.website_or_social, 200) || null;
    const estimatedReach = cleanText(body.estimated_reach, 120) || null;
    const notes = cleanText(body.notes, 1000) || null;

    if (name.length < 2) {
      return res.status(400).json({ error: 'INVALID_NAME', message: 'Nama institusi / lembaga minimal 2 karakter.' });
    }
    if (!kind) {
      return res.status(400).json({ error: 'INVALID_KIND', message: 'Kategori mitra tidak valid.' });
    }
    if (contactName.length < 2) {
      return res.status(400).json({ error: 'INVALID_CONTACT_NAME', message: 'Nama penanggung jawab wajib diisi.' });
    }
    if (!EMAIL_RE.test(contactEmail)) {
      return res.status(400).json({ error: 'INVALID_EMAIL', message: 'Format email kontak tidak valid.' });
    }
    const phoneDigits = contactPhone.replace(/\D/g, '');
    if (phoneDigits.length < 8 || phoneDigits.length > 20) {
      return res.status(400).json({ error: 'INVALID_PHONE', message: 'Nomor WhatsApp / telepon aktif tidak valid (8–20 digit).' });
    }
    if (city.length < 2) {
      return res.status(400).json({ error: 'INVALID_CITY', message: 'Nama kota / domisili wajib diisi.' });
    }

    const store = req.app.get('store');
    const created = await store.submitAgencyApplication(store.db, {
      name,
      kind,
      contact_name: contactName,
      contact_email: contactEmail,
      contact_phone: contactPhone,
      city,
      website_or_social: websiteOrSocial,
      estimated_reach: estimatedReach,
      notes,
      source_ip: resolveClientIp(req),
    });

    return res.status(201).json({
      ok: true,
      application_id: created.id,
      status: created.status,
      message:
        'Pendaftaran mitra berhasil dikirim. Tim Sensoria akan meninjau pengajuan Anda dan menghubungi via WhatsApp atau email.',
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = { router, resolveAllowedOrigin };

'use strict';

/**
 * demoTts.js — Public Fish Audio TTS proxy for the interactive Child Mode demo
 * on https://aacsensoria.id/#coba.
 *
 * Uses the exact same Fish Audio endpoint, model, prosody, and "Perempuan 2"
 * reference voice (FISH_VOICE_GIRL_2) as the Android app (audioManager.ts),
 * while keeping FISH_AUDIO_API_KEY strictly server-side, rate-limited,
 * origin-restricted, vocabulary-whitelisted, and cached in memory.
 */

const express = require('express');

const router = express.Router();

const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;
const ALLOWED_WORDS = new Set([
  'saya',
  'kamu',
  'mau',
  'suka',
  'makan',
  'minum',
  'tolong',
  'berhenti',
  'main',
  'senang',
  'terima',
  'kasih',
  'halo',
]);

const MAX_WORDS = 8;
const MAX_CACHE_ENTRIES = 200;
const audioCache = new Map(); // normalized key -> Buffer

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

function applyCors(req, res, next) {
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

function validateAndNormalizeText(rawText) {
  if (typeof rawText !== 'string') return null;
  const cleaned = rawText.trim().replace(/\s+/g, ' ');
  if (!cleaned || cleaned.length > 120) return null;

  const tokens = cleaned.split(' ');
  if (tokens.length === 0 || tokens.length > MAX_WORDS) return null;

  const normalized = [];
  for (const tok of tokens) {
    const low = tok.toLowerCase().replace(/[^a-z]/g, '');
    if (!low || !ALLOWED_WORDS.has(low)) {
      return null;
    }
    normalized.push(low);
  }
  return {
    cacheKey: normalized.join(' '),
    // Match Android audioManager.ts: conversational pauses between words
    relaxedText: normalized.join(', '),
  };
}

function getCached(key) {
  if (!audioCache.has(key)) return null;
  const buf = audioCache.get(key);
  audioCache.delete(key);
  audioCache.set(key, buf);
  return buf;
}

function setCached(key, buf) {
  if (audioCache.has(key)) audioCache.delete(key);
  audioCache.set(key, buf);
  if (audioCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = audioCache.keys().next().value;
    audioCache.delete(oldestKey);
  }
}

router.use(applyCors);

router.post('/', async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const parsed = validateAndNormalizeText(body.text);
    if (!parsed) {
      return res.status(400).json({
        error: 'INVALID_DEMO_TEXT',
        message: 'Kalimat demo hanya mendukung kartu kosakata yang tersedia (maksimal 8 kata).',
      });
    }

    const cached = getCached(parsed.cacheKey);
    if (cached) {
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('X-Demo-TTS-Cache', 'HIT');
      return res.status(200).send(cached);
    }

    const apiKey = process.env.FISH_AUDIO_API_KEY;
    const voiceId = process.env.FISH_VOICE_GIRL_2;
    if (!apiKey || !voiceId) {
      return res.status(503).json({
        error: 'TTS_NOT_CONFIGURED',
        message: 'Layanan suara Fish Audio sedang tidak tersedia.',
      });
    }

    const fishRes = await fetch('https://api.fish.audio/v1/tts', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        model: 's2.1-pro-free',
      },
      body: JSON.stringify({
        text: parsed.relaxedText,
        reference_id: voiceId,
        format: 'mp3',
        latency: 'normal',
        prosody: {
          speed: 0.95,
          volume: 0,
          normalize_loudness: true,
        },
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!fishRes.ok) {
      return res.status(502).json({
        error: 'FISH_AUDIO_UPSTREAM_ERROR',
        message: `Gagal menghasilkan suara (${fishRes.status}).`,
      });
    }

    const arrayBuf = await fishRes.arrayBuffer();
    const mp3Buffer = Buffer.from(arrayBuf);
    if (!mp3Buffer.length) {
      return res.status(502).json({
        error: 'FISH_AUDIO_EMPTY',
        message: 'Respons audio kosong.',
      });
    }

    setCached(parsed.cacheKey, mp3Buffer);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Demo-TTS-Cache', 'MISS');
    return res.status(200).send(mp3Buffer);
  } catch (err) {
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return res.status(504).json({
        error: 'FISH_AUDIO_TIMEOUT',
        message: 'Permintaan suara melebihi batas waktu.',
      });
    }
    return next(err);
  }
});

module.exports = { router, validateAndNormalizeText };

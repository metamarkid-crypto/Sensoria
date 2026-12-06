'use strict';

/**
 * ttsCache.js — Shared ElevenLabs TTS synthesis + permanent disk & RAM cache.
 *
 * Used by:
 *   - POST /api/tts            (mobile custom cards & free-text parent replies, HMAC-gated)
 *   - POST /api/public/demo-tts (landing page interactive demo, origin + whitelist gated)
 *
 * If User A requests "Bakso" (id / wanita), ElevenLabs is called ONCE, the MP3
 * is saved to TTS_CACHE_DIR, and Users B..Z receive it directly from VPS disk
 * in ~20ms at zero ElevenLabs character cost.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ELEVENLABS_MODEL = process.env.ELEVENLABS_MODEL_ID || 'eleven_v4_turbo';
const ELEVENLABS_TIMEOUT_MS = parseInt(process.env.ELEVENLABS_TIMEOUT_MS || '12000', 10);
const MAX_RAM_ENTRIES = 500;
const VALID_LANGS = new Set(['id', 'en', 'ms', 'zh']);

function resolveVoiceId(profile) {
  const map = {
    pria: process.env.ELEVENLABS_VOICE_BOY || '6NkFlK6I1cH0S5yobLqM',
    pria2: process.env.ELEVENLABS_VOICE_BOY_2 || 'P46G41dXCHfx0wyuMv9F',
    wanita: process.env.ELEVENLABS_VOICE_GIRL || 'MasnRW9wSmI9kn9Vz97A',
    wanita2: process.env.ELEVENLABS_VOICE_GIRL_2 || 'kwLP9gPrTpG7BXPSi5rf',
    ayah: process.env.ELEVENLABS_VOICE_DAD || process.env.ELEVENLABS_VOICE_BOY || '6NkFlK6I1cH0S5yobLqM',
    ibu: process.env.ELEVENLABS_VOICE_MOM || process.env.ELEVENLABS_VOICE_GIRL || 'MasnRW9wSmI9kn9Vz97A',
  };
  return map[profile] || null;
}

function getCacheDir() {
  return process.env.TTS_CACHE_DIR || path.join(__dirname, '../.tts-cache');
}

const ramCache = new Map(); // hash -> Buffer
const inFlight = new Map(); // hash -> Promise<Buffer>

function getRam(key) {
  if (!ramCache.has(key)) return null;
  const buf = ramCache.get(key);
  ramCache.delete(key);
  ramCache.set(key, buf);
  return buf;
}

function setRam(key, buf) {
  if (ramCache.has(key)) ramCache.delete(key);
  ramCache.set(key, buf);
  if (ramCache.size > MAX_RAM_ENTRIES) {
    const oldest = ramCache.keys().next().value;
    ramCache.delete(oldest);
  }
}

function cacheKeyFor(language, profile, voiceId, normalizedText) {
  return crypto
    .createHash('sha256')
    .update(`${ELEVENLABS_MODEL}:${language}:${profile}:${voiceId}:${normalizedText}`)
    .digest('hex')
    .slice(0, 28);
}

/**
 * Synthesize or return cached MP3 Buffer for (text, language, profile).
 * Returns `{ buffer: Buffer, cacheStatus: 'RAM' | 'DISK' | 'MISS' }`.
 */
async function synthesize({ text, language = 'id', profile = 'wanita' }) {
  const cleaned = String(text || '').trim().replace(/\s+/g, ' ');
  if (!cleaned || cleaned.length > 120) {
    const err = new Error('Teks harus 1 sampai 120 karakter.');
    err.status = 400;
    err.code = 'INVALID_TTS_TEXT';
    throw err;
  }

  const lang = VALID_LANGS.has(language) ? language : 'id';
  const voiceId = resolveVoiceId(profile);
  if (!voiceId) {
    const err = new Error('Profil suara tidak dikenal.');
    err.status = 400;
    err.code = 'INVALID_TTS_PROFILE';
    throw err;
  }

  const normalized = cleaned.toLowerCase();
  const key = cacheKeyFor(lang, profile, voiceId, normalized);

  // 1. Hot RAM cache (< 1 ms)
  const fromRam = getRam(key);
  if (fromRam) {
    return { buffer: fromRam, cacheStatus: 'RAM' };
  }

  // 2. Shared VPS disk cache (< 10 ms, survives restarts, shared across all users)
  const cacheDir = getCacheDir();
  const diskPath = path.join(cacheDir, `${key}.mp3`);
  try {
    if (fs.existsSync(diskPath)) {
      const buf = fs.readFileSync(diskPath);
      if (buf.length >= 400) {
        setRam(key, buf);
        return { buffer: buf, cacheStatus: 'DISK' };
      }
    }
  } catch {
    // Non-fatal: proceed to synthesis
  }

  // 3. Deduplicate concurrent requests for the same word
  if (inFlight.has(key)) {
    const buf = await inFlight.get(key);
    return { buffer: buf, cacheStatus: 'DISK' };
  }

  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    const err = new Error('Layanan suara kustom belum dikonfigurasi di server.');
    err.status = 503;
    err.code = 'TTS_NOT_CONFIGURED';
    throw err;
  }

  const work = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ELEVENLABS_TIMEOUT_MS);
    try {
      const res = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_64`,
        {
          method: 'POST',
          headers: {
            'xi-api-key': apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            text: cleaned,
            model_id: ELEVENLABS_MODEL,
            language_code: lang,
          }),
          signal: controller.signal,
        },
      );

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const err = new Error(`ElevenLabs upstream ${res.status}: ${body.slice(0, 120)}`);
        err.status = 502;
        err.code = 'TTS_UPSTREAM_ERROR';
        throw err;
      }

      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 400) {
        const err = new Error('Audio dari server kosong.');
        err.status = 502;
        err.code = 'TTS_EMPTY';
        throw err;
      }

      // Persist atomically to shared VPS disk cache
      try {
        fs.mkdirSync(cacheDir, { recursive: true });
        const tmpPath = `${diskPath}.${process.pid}.tmp`;
        fs.writeFileSync(tmpPath, buf);
        fs.renameSync(tmpPath, diskPath);
      } catch (diskErr) {
        console.warn('[ttsCache] disk write skipped:', diskErr.message);
      }

      setRam(key, buf);
      return buf;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        const timeoutErr = new Error('Timeout memproses suara.');
        timeoutErr.status = 504;
        timeoutErr.code = 'TTS_TIMEOUT';
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  })();

  inFlight.set(key, work);
  try {
    const buffer = await work;
    return { buffer, cacheStatus: 'MISS' };
  } finally {
    inFlight.delete(key);
  }
}

module.exports = {
  synthesize,
  resolveVoiceId,
  _clearRamCache: () => ramCache.clear(),
};

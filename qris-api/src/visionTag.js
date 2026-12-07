'use strict';

/**
 * visionTag.js — Server-side Gemini Vision proxy for Sensoria AAC Auto-Tag camera cards.
 *
 * Keeps GEMINI_API_KEY(s) strictly on the VPS (never baked into the mobile APK),
 * rotates keys automatically on 400 (API_KEY_INVALID), 403, or 429, and returns
 * a normalized quad-lingual AAC card tag `{ id, en, zh, ms, category }`.
 */

const VALID_TAG_CATEGORIES = new Set([
  'pronoun',
  'verb',
  'noun',
  'emotion',
  'social',
  'body',
  'number',
  'people',
  'food',
  'place',
  'time',
  'animal',
  'clothing',
  'color',
]);

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const MAX_BASE64_LENGTH = 8 * 1024 * 1024; // ~6 MB decoded image
const GEMINI_MODEL = process.env.GEMINI_VISION_MODEL || 'gemini-2.5-flash';
const GEMINI_TIMEOUT_MS = parseInt(process.env.GEMINI_VISION_TIMEOUT_MS || '15000', 10);

const NO_CONFIDENCE_TAG = Object.freeze({
  id: 'Benda',
  en: 'Thing',
  zh: '东西',
  ms: 'Barang',
  category: 'noun',
});

const PROMPT =
  'Identify the main object in this image with a single, simple word suitable for a child. ' +
  'Give the word in Indonesian, English, Mandarin, and Bahasa Melayu (Malay — use proper Malaysian vocabulary, not Indonesian), ' +
  'and classify it into exactly one AAC category. Return ONLY a JSON object in this exact format, with no markdown formatting or backticks: ' +
  '{"id": "word in indonesian", "en": "word in english", "zh": "word in mandarin", "ms": "word in malay", ' +
  '"category": "pronoun|verb|noun|emotion|social|body|number|people|food|place|time|animal|clothing|color"}';

let currentKeyIndex = 0;

function getConfiguredKeys() {
  const raw = [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
    ...String(process.env.GEMINI_API_KEYS || '').split(','),
  ]
    .map((k) => String(k || '').trim())
    .filter(Boolean);
  return Array.from(new Set(raw));
}

function stripJsonFences(text) {
  return String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function parseVisionResult(rawText) {
  try {
    const parsed = JSON.parse(stripJsonFences(rawText));
    if (parsed && typeof parsed.id === 'string' && parsed.id.trim() && typeof parsed.zh === 'string' && parsed.zh.trim()) {
      return {
        id: parsed.id.trim(),
        en: (typeof parsed.en === 'string' && parsed.en.trim()) || parsed.id.trim(),
        zh: parsed.zh.trim(),
        ms: (typeof parsed.ms === 'string' && parsed.ms.trim()) || parsed.id.trim(),
        category: VALID_TAG_CATEGORIES.has(parsed.category) ? parsed.category : 'noun',
      };
    }
    return { ...NO_CONFIDENCE_TAG };
  } catch {
    return { ...NO_CONFIDENCE_TAG };
  }
}

async function callGeminiOnce(apiKey, imageBase64, mimeType, fetchImpl) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { data: imageBase64, mimeType } },
            { text: PROMPT },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
  });

  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    const err = new Error(`Gemini Vision HTTP ${res.status}`);
    err.httpStatus = res.status;
    err.body = bodyText;
    throw err;
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return parseVisionResult(text);
}

async function tagImage({ imageBase64, mimeType = 'image/jpeg' }, opts = {}) {
  const cleanedBase64 = String(imageBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!cleanedBase64 || cleanedBase64.length > MAX_BASE64_LENGTH) {
    const err = new Error('Gambar tidak valid atau terlalu besar.');
    err.status = 400;
    err.code = 'INVALID_IMAGE';
    throw err;
  }

  const safeMime = ALLOWED_MIME_TYPES.has(String(mimeType || '').toLowerCase())
    ? String(mimeType).toLowerCase().replace('image/jpg', 'image/jpeg')
    : 'image/jpeg';

  const keys = opts.keys || getConfiguredKeys();
  if (!keys.length) {
    const err = new Error('Layanan penandaan gambar belum dikonfigurasi di server.');
    err.status = 503;
    err.code = 'VISION_NOT_CONFIGURED';
    throw err;
  }

  const fetchImpl = opts.fetchImpl || global.fetch;
  const startIdx = currentKeyIndex % keys.length;
  let lastErr = null;
  for (let attempt = 0; attempt < keys.length; attempt++) {
    const idx = (startIdx + attempt) % keys.length;
    try {
      const result = await callGeminiOnce(keys[idx], cleanedBase64, safeMime, fetchImpl);
      currentKeyIndex = idx;
      return result;
    } catch (err) {
      lastErr = err;
      const status = err?.httpStatus;
      const isRotatable =
        status === 429 ||
        status === 403 ||
        (status === 400 && /API_KEY_INVALID|API key not valid/i.test(String(err?.body || '')));
      if (!isRotatable) {
        break;
      }
      currentKeyIndex = (idx + 1) % keys.length;
    }
  }

  const outErr = new Error('Layanan pengenalan gambar sedang sibuk. Coba lagi sebentar.');
  outErr.status = 502;
  outErr.code = 'VISION_UPSTREAM_FAILED';
  outErr.cause = lastErr;
  throw outErr;
}

module.exports = {
  tagImage,
  parseVisionResult,
  NO_CONFIDENCE_TAG,
};

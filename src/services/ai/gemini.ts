import { GoogleGenAI } from '@google/genai';
import { logger } from '../../utils/logger';
import * as FileSystem from 'expo-file-system/legacy';
import { sensoriaSignatureHeaders, QRIS_API_SECRET } from '../db/hmac';

const VPS_VISION_URL = `${(process.env.EXPO_PUBLIC_QRIS_API_URL || 'https://api.aacsensoria.id').replace(/\/$/, '')}/api/ai/tag-image`;

const apiKeys = [
  process.env.EXPO_PUBLIC_GEMINI_API_KEY,
  process.env.EXPO_PUBLIC_GEMINI_API_KEY_2,
  process.env.EXPO_PUBLIC_GEMINI_API_KEY_3,
].filter(Boolean) as string[];

let currentKeyIndex = 0;

/**
 * Creates a new GoogleGenAI instance using the current active API key.
 */
const getActiveClient = (): GoogleGenAI => {
  return new GoogleGenAI({ apiKey: apiKeys[currentKeyIndex] || '' });
};

/**
 * Wrapper for Gemini API calls (fallback path when VPS proxy is unavailable).
 * Rotates to the next available key on 429, 403, or 400 API_KEY_INVALID.
 */
const executeWithFallback = async <T>(
  operation: (ai: GoogleGenAI) => Promise<T>,
  retries = apiKeys.length
): Promise<T> => {
  if (apiKeys.length === 0) {
    throw new Error('Gemini API Key is missing. Cannot perform operation.');
  }

  let attempts = 0;
  let lastError: any = null;

  while (attempts < retries) {
    try {
      const ai = getActiveClient();
      return await operation(ai);
    } catch (error: any) {
      lastError = error;
      const status = error?.status || error?.response?.status;
      const msg = String(error?.message || '');
      const isRotatable =
        status === 429 ||
        status === 403 ||
        msg.includes('429') ||
        msg.includes('403') ||
        msg.includes('API_KEY_INVALID') ||
        msg.includes('API key not valid');

      if (isRotatable) {
        console.warn(`[Gemini API] Key ${currentKeyIndex + 1}/${apiKeys.length} failed. Rotating key...`);
        currentKeyIndex = (currentKeyIndex + 1) % apiKeys.length;
        attempts++;
      } else {
        console.error('[Gemini API] Non-retryable error encountered:', error);
        throw error;
      }
    }
  }

  throw new Error(`[Gemini API] All ${apiKeys.length} API keys have been exhausted or failed. Last Error: ${lastError?.message}`);
};

/** Categories a custom card can belong to (mirrors the Child tab bar ids). */
export type ImageTagCategory =
  | 'pronoun'
  | 'verb'
  | 'noun'
  | 'emotion'
  | 'social'
  | 'body'
  | 'number'
  | 'people'
  | 'food'
  | 'place'
  | 'time'
  | 'animal'
  | 'clothing'
  | 'color';

export type ImageTagResult = { id: string; en: string; zh: string; ms: string; category: ImageTagCategory };

const VALID_TAG_CATEGORIES: readonly string[] = [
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
];

/**
 * Returned when the model answer cannot be trusted (parse failure / missing
 * fields). Callers MUST treat this exact tuple as "no confidence" and fall
 * back to the manual form instead of saving it as a real card name.
 */
const NO_CONFIDENCE_TAG: ImageTagResult = { id: 'Benda', en: 'Thing', zh: '东西', ms: 'Barang', category: 'noun' };

export const isNoConfidenceTag = (t: ImageTagResult): boolean =>
  t.id === 'Benda' && t.en === 'Thing' && t.zh === '东西' && t.ms === 'Barang';

const normalizeTagPayload = (result: any): ImageTagResult => {
  if (result && typeof result.id === 'string' && result.id.trim() && typeof result.zh === 'string' && result.zh.trim()) {
    return {
      id: result.id.trim(),
      en: (typeof result.en === 'string' && result.en.trim()) || result.id.trim(),
      zh: result.zh.trim(),
      ms: (typeof result.ms === 'string' && result.ms.trim()) || result.id.trim(),
      category: VALID_TAG_CATEGORIES.includes(result.category)
        ? (result.category as ImageTagCategory)
        : 'noun',
    };
  }
  return NO_CONFIDENCE_TAG;
};

const tagViaVpsProxy = async (base64Data: string): Promise<ImageTagResult | null> => {
  if (!QRIS_API_SECRET) return null;
  const rawBody = JSON.stringify({ imageBase64: base64Data, mimeType: 'image/jpeg' });
  const sigHeaders = sensoriaSignatureHeaders(rawBody);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(VPS_VISION_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...sigHeaders,
      },
      body: rawBody,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = await res.json();
    return normalizeTagPayload(json);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

export const tagImageWithBilingualNames = async (imageUri: string): Promise<ImageTagResult> => {
  const base64Data = await FileSystem.readAsStringAsync(imageUri, {
    encoding: FileSystem.EncodingType.Base64,
  });

  // Primary: HMAC-signed VPS proxy (keeps Gemini API keys server-side and rotatable without APK rebuilds).
  const proxied = await tagViaVpsProxy(base64Data);
  if (proxied && !isNoConfidenceTag(proxied)) {
    return proxied;
  }

  // Fallback: local dev / backup key if configured in environment.
  if (apiKeys.length === 0) {
    return proxied || NO_CONFIDENCE_TAG;
  }

  return executeWithFallback(async (ai) => {
    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                data: base64Data,
                mimeType: 'image/jpeg',
              },
            },
            {
              text: 'Identify the main object in this image with a single, simple word suitable for a child. Give the word in Indonesian, English, Mandarin, and Bahasa Melayu (Malay — use proper Malaysian vocabulary, not Indonesian), and classify it into exactly one AAC category. Return ONLY a JSON object in this exact format, with no markdown formatting or backticks: {"id": "word in indonesian", "en": "word in english", "zh": "word in mandarin", "ms": "word in malay", "category": "pronoun|verb|noun|emotion|social|body|number|people|food|place|time|animal|clothing|color"}',
            },
          ],
        },
      ],
    });

    try {
      const cleaned = String(response.text || '')
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      return normalizeTagPayload(JSON.parse(cleaned || '{}'));
    } catch (error) {
      console.error('Error parsing Gemini Vision response', error);
      logger.logError(error, {
        action: 'ai_image_tagging',
      });
      return NO_CONFIDENCE_TAG;
    }
  });
};

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { tagImage, parseVisionResult, NO_CONFIDENCE_TAG } = require('../src/visionTag');

test('parseVisionResult: parses clean JSON and markdown-fenced JSON', () => {
  const clean = parseVisionResult('{"id":"Apel","en":"Apple","zh":"苹果","ms":"Epal","category":"food"}');
  assert.deepEqual(clean, {
    id: 'Apel',
    en: 'Apple',
    zh: '苹果',
    ms: 'Epal',
    category: 'food',
  });

  const fenced = parseVisionResult('```json\n{"id":"Kucing","en":"Cat","zh":"猫","ms":"Kucing","category":"animal"}\n```');
  assert.deepEqual(fenced, {
    id: 'Kucing',
    en: 'Cat',
    zh: '猫',
    ms: 'Kucing',
    category: 'animal',
  });

  const unknownCat = parseVisionResult('{"id":"Bola","en":"Ball","zh":"球","ms":"Bola","category":"invalid_cat"}');
  assert.equal(unknownCat.category, 'noun');

  const malformed = parseVisionResult('not valid json');
  assert.deepEqual(malformed, NO_CONFIDENCE_TAG);
});

test('tagImage: rejects missing/empty image with 400 and missing keys with 503', async () => {
  await assert.rejects(
    () => tagImage({ imageBase64: '' }, { keys: ['k1'] }),
    (err) => err.status === 400 && err.code === 'INVALID_IMAGE',
  );

  await assert.rejects(
    () => tagImage({ imageBase64: 'AAAA' }, { keys: [] }),
    (err) => err.status === 503 && err.code === 'VISION_NOT_CONFIGURED',
  );
});

test('tagImage: rotates past 400 API_KEY_INVALID and 429 to next valid key', async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    if (url.includes('key=bad1')) {
      return {
        ok: false,
        status: 400,
        text: async () => '{"error":{"message":"API key not valid","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}',
      };
    }
    if (url.includes('key=quota2')) {
      return {
        ok: false,
        status: 429,
        text: async () => 'RESOURCE_EXHAUSTED',
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [{ text: '{"id":"Cangkir","en":"Cup","zh":"杯子","ms":"Cawan","category":"noun"}' }],
            },
          },
        ],
      }),
    };
  };

  const result = await tagImage(
    { imageBase64: 'iVBORw0KGgo=', mimeType: 'image/png' },
    { keys: ['bad1', 'quota2', 'good3'], fetchImpl: fakeFetch },
  );

  assert.equal(calls.length, 3);
  assert.deepEqual(result, {
    id: 'Cangkir',
    en: 'Cup',
    zh: '杯子',
    ms: 'Cawan',
    category: 'noun',
  });
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  saveCustomCardImage,
  deleteCustomCardImage,
} = require('../src/customCardImages');

// Minimal valid 16-byte JPEG header stub
const FAKE_JPEG_B64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0xff, 0xd9,
]).toString('base64');

test('saveCustomCardImage & deleteCustomCardImage: saves valid JPEG, rejects invalid format & bad IDs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sensoria-cards-'));
  try {
    const res = saveCustomCardImage(
      {
        childDeviceId: '11111111-2222-3333-4444-555555555555',
        wordId: 'custom_1733600000',
        imageBase64: FAKE_JPEG_B64,
      },
      { storageDir: tmpDir, publicBaseUrl: 'https://aacsensoria.id/custom-cards' },
    );

    assert.equal(res.ok, true);
    assert.equal(
      res.url,
      'https://aacsensoria.id/custom-cards/11111111-2222-3333-4444-555555555555/custom_1733600000.jpg',
    );
    assert.equal(
      fs.existsSync(path.join(tmpDir, '11111111-2222-3333-4444-555555555555', 'custom_1733600000.jpg')),
      true,
    );

    const del = deleteCustomCardImage(
      {
        childDeviceId: '11111111-2222-3333-4444-555555555555',
        wordId: 'custom_1733600000',
      },
      { storageDir: tmpDir },
    );
    assert.equal(del.deleted, true);

    // Reject path traversal ID
    assert.throws(
      () =>
        saveCustomCardImage(
          { childDeviceId: '../etc', wordId: 'custom_1', imageBase64: FAKE_JPEG_B64 },
          { storageDir: tmpDir },
        ),
      (err) => err.status === 400 && err.code === 'INVALID_CARD_ID',
    );

    // Reject non-image bytes
    assert.throws(
      () =>
        saveCustomCardImage(
          {
            childDeviceId: 'child-abc-123',
            wordId: 'custom_2',
            imageBase64: Buffer.from('not-an-image-at-all-12345').toString('base64'),
          },
          { storageDir: tmpDir },
        ),
      (err) => err.status === 400 && err.code === 'INVALID_IMAGE_FORMAT',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

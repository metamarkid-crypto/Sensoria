'use strict';

/**
 * customCardImages.js — Server-side storage for user-added AAC custom card photos.
 *
 * Saves compressed square JPEG/PNG/WebP photos uploaded by Parent or Child devices
 * under CUSTOM_CARDS_DIR/{childDeviceId}/{wordId}.jpg so the paired device can
 * fetch and cache them offline via HTTPS (https://aacsensoria.id/custom-cards/...).
 */

const fs = require('node:fs');
const path = require('node:path');

const MAX_IMAGE_BYTES = parseInt(process.env.CUSTOM_CARD_MAX_BYTES || String(512 * 1024), 10); // 512 KB cap
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;

function getStorageDir() {
  return process.env.CUSTOM_CARDS_DIR || '/www/wwwroot/aacsensoria.id/custom-cards';
}

function getPublicBaseUrl() {
  return (process.env.CUSTOM_CARDS_PUBLIC_URL || 'https://aacsensoria.id/custom-cards').replace(/\/$/, '');
}

function detectImageExt(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  // WEBP: RIFF....WEBP
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return 'webp';
  }
  return null;
}

function validateIds(childDeviceId, wordId) {
  const cId = String(childDeviceId || '').trim();
  const wId = String(wordId || '').trim();
  if (!SAFE_ID_RE.test(cId) || !SAFE_ID_RE.test(wId)) {
    const err = new Error('ID perangkat atau kartu tidak valid.');
    err.status = 400;
    err.code = 'INVALID_CARD_ID';
    throw err;
  }
  return { cId, wId };
}

function saveCustomCardImage({ childDeviceId, wordId, imageBase64 }, opts = {}) {
  const { cId, wId } = validateIds(childDeviceId, wordId);
  const cleaned = String(imageBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!cleaned || cleaned.length > MAX_IMAGE_BYTES * 1.5) {
    const err = new Error('Ukuran gambar melebihi batas maksimal (512 KB).');
    err.status = 400;
    err.code = 'IMAGE_TOO_LARGE';
    throw err;
  }

  const buf = Buffer.from(cleaned, 'base64');
  if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
    const err = new Error('Ukuran gambar melebihi batas maksimal (512 KB).');
    err.status = 400;
    err.code = 'IMAGE_TOO_LARGE';
    throw err;
  }

  const ext = detectImageExt(buf);
  if (!ext) {
    const err = new Error('Format gambar harus JPEG, PNG, atau WebP.');
    err.status = 400;
    err.code = 'INVALID_IMAGE_FORMAT';
    throw err;
  }

  const rootDir = opts.storageDir || getStorageDir();
  const deviceDir = path.join(rootDir, cId);
  fs.mkdirSync(deviceDir, { recursive: true });

  // Clean up any previous extension for the same wordId so no stale file lingers
  for (const oldExt of ['jpg', 'png', 'webp']) {
    if (oldExt !== ext) {
      const oldPath = path.join(deviceDir, `${wId}.${oldExt}`);
      if (fs.existsSync(oldPath)) {
        try { fs.unlinkSync(oldPath); } catch {}
      }
    }
  }

  const fileName = `${wId}.${ext}`;
  const outPath = path.join(deviceDir, fileName);
  const tmpPath = `${outPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, buf);
  fs.renameSync(tmpPath, outPath);

  const baseUrl = opts.publicBaseUrl || getPublicBaseUrl();
  console.log(`[custom-cards] saved ${cId}/${fileName} (${buf.length} B)`);
  return {
    ok: true,
    url: `${baseUrl}/${encodeURIComponent(cId)}/${encodeURIComponent(fileName)}`,
    bytes: buf.length,
  };
}

function deleteCustomCardImage({ childDeviceId, wordId }, opts = {}) {
  const { cId, wId } = validateIds(childDeviceId, wordId);
  const rootDir = opts.storageDir || getStorageDir();
  const deviceDir = path.join(rootDir, cId);
  let deleted = false;
  for (const ext of ['jpg', 'png', 'webp']) {
    const target = path.join(deviceDir, `${wId}.${ext}`);
    if (fs.existsSync(target)) {
      try {
        fs.unlinkSync(target);
        deleted = true;
      } catch {}
    }
  }
  return { ok: true, deleted };
}

module.exports = {
  saveCustomCardImage,
  deleteCustomCardImage,
  detectImageExt,
  MAX_IMAGE_BYTES,
};

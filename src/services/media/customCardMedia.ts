import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import { sensoriaSignatureHeaders, QRIS_API_SECRET } from '../db/hmac';

const VPS_API_BASE = (process.env.EXPO_PUBLIC_QRIS_API_URL || 'https://api.aacsensoria.id').replace(/\/$/, '');
const LOCAL_CARD_IMAGES_DIR = `${FileSystem.documentDirectory}custom_card_images/`;
const MAX_UPLOAD_BASE64_LEN = 720 * 1024; // ~512 KB decoded JPEG cap

const sanitizeId = (id: string) => String(id || '').replace(/[^a-zA-Z0-9_-]/g, '_');

/**
 * Resize any camera/gallery photo to a crisp 512px-wide JPEG (~20–55 KB) so
 * uploads take <150ms, never trip the 512 KB server cap, and keep VPS lean.
 */
async function compressCardPhoto(sourceUri: string): Promise<string> {
  try {
    const manipulated = await ImageManipulator.manipulateAsync(
      sourceUri,
      [{ resize: { width: 512 } }],
      { compress: 0.7, format: ImageManipulator.SaveFormat.JPEG },
    );
    return manipulated.uri || sourceUri;
  } catch {
    return sourceUri;
  }
}

/**
 * Compress & copy a picked/captured image from OS temp cache into permanent
 * app storage so Android never purges it while offline.
 */
export async function persistLocalCardImage(
  sourceUri: string,
  wordId: string,
): Promise<string> {
  if (!sourceUri || !sourceUri.startsWith('file://')) return sourceUri;
  try {
    const compressedUri = await compressCardPhoto(sourceUri);
    await FileSystem.makeDirectoryAsync(LOCAL_CARD_IMAGES_DIR, { intermediates: true });
    const targetUri = `${LOCAL_CARD_IMAGES_DIR}${sanitizeId(wordId)}.jpg`;
    if (compressedUri === targetUri) return targetUri;
    await FileSystem.copyAsync({ from: compressedUri, to: targetUri });
    return targetUri;
  } catch {
    return sourceUri;
  }
}

/**
 * Upload a local custom card image to the VPS (HMAC-gated) so the paired
 * Parent/Child device can display & cache it offline via HTTPS.
 * Automatically re-compresses oversized legacy/outbox photos before upload.
 */
export async function uploadCustomCardImage(
  localUri: string,
  childDeviceId: string,
  wordId: string,
): Promise<string | null> {
  if (!localUri || !localUri.startsWith('file://')) {
    return localUri && /^https?:\/\//i.test(localUri) ? localUri : null;
  }
  if (!QRIS_API_SECRET || !childDeviceId || !wordId) return null;

  try {
    const info = await FileSystem.getInfoAsync(localUri);
    if (!info.exists) return null;

    let uploadUri = localUri;
    if ((info.size || 0) > 350 * 1024) {
      uploadUri = await compressCardPhoto(localUri);
    }

    let imageBase64 = await FileSystem.readAsStringAsync(uploadUri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    if (!imageBase64) return null;
    if (imageBase64.length > MAX_UPLOAD_BASE64_LEN) {
      const tighter = await ImageManipulator.manipulateAsync(
        uploadUri,
        [{ resize: { width: 384 } }],
        { compress: 0.55, format: ImageManipulator.SaveFormat.JPEG },
      );
      imageBase64 = await FileSystem.readAsStringAsync(tighter.uri, {
        encoding: FileSystem.EncodingType.Base64,
      });
    }
    if (!imageBase64 || imageBase64.length > MAX_UPLOAD_BASE64_LEN) {
      return null;
    }

    const rawBody = JSON.stringify({ childDeviceId, wordId, imageBase64 });
    const sigHeaders = sensoriaSignatureHeaders(rawBody);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetch(`${VPS_API_BASE}/api/custom-cards/image`, {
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
      return typeof json?.url === 'string' && json.url.startsWith('http') ? json.url : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/**
 * Best-effort delete of a custom card image on VPS when the card is removed.
 */
export async function deleteRemoteCustomCardImage(
  childDeviceId: string,
  wordId: string,
): Promise<void> {
  if (!QRIS_API_SECRET || !childDeviceId || !wordId) return;
  try {
    const rawBody = JSON.stringify({ childDeviceId, wordId });
    const sigHeaders = sensoriaSignatureHeaders(rawBody);
    await fetch(`${VPS_API_BASE}/api/custom-cards/image`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        ...sigHeaders,
      },
      body: rawBody,
    });
  } catch {
    /* non-fatal cleanup */
  }
}

/**
 * Download a remote HTTPS custom card image into permanent local storage so the
 * paired device renders it at 0ms even when completely offline.
 */
export async function cacheRemoteCardImage(
  remoteUrl: string,
  wordId: string,
): Promise<string> {
  if (!remoteUrl || !/^https?:\/\//i.test(remoteUrl)) return remoteUrl;
  try {
    await FileSystem.makeDirectoryAsync(LOCAL_CARD_IMAGES_DIR, { intermediates: true });
    const targetUri = `${LOCAL_CARD_IMAGES_DIR}${sanitizeId(wordId)}.jpg`;
    const info = await FileSystem.getInfoAsync(targetUri);
    if (info.exists && !info.isDirectory && (info.size || 0) > 100) {
      return targetUri;
    }
    const dl = await FileSystem.downloadAsync(remoteUrl, targetUri);
    if (dl.status === 200) {
      return dl.uri;
    }
  } catch {
    /* fall back to remoteUrl */
  }
  return remoteUrl;
}

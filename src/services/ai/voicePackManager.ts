import * as FileSystem from 'expo-file-system/legacy';

const VOICE_PACKS_BASE_URL = 'https://aacsensoria.id/voice-packs';
const VOICE_PACKS_DIR = `${FileSystem.documentDirectory}voice_packs/`;
const CUSTOM_AUDIO_DIR = `${FileSystem.documentDirectory}custom_audio/`;
const DOWNLOADABLE_LANGS = ['en', 'ms', 'zh'] as const;

export type DownloadableLang = (typeof DOWNLOADABLE_LANGS)[number];
export type ChildVoiceProfile = 'pria' | 'pria2' | 'wanita' | 'wanita2';

interface VoicePackManifestEntry {
  file: string;
  sizeBytes: number;
  count: number;
}

interface VoicePackManifest {
  version: number;
  packs: Record<string, VoicePackManifestEntry>;
}

/**
 * Normalize a card's spoken text into a safe, deterministic filename key.
 * Matches the pack builder script 1:1.
 */
export function sanitizeVoiceKey(text: string): string {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[\/\\:*?"<>|]/g, '_')
    .replace(/\s+/g, '_');
}

// Fast O(1) in-memory lookup: `${lang}_${profile}/${sanitizedKey}` -> `file://...mp3`
const installedFiles = new Map<string, string>();
const installedPacks = new Set<string>();
const customAudioFiles = new Map<string, string>();
let indexReady = false;
let syncInFlight: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let lastSyncTarget: { profile: ChildVoiceProfile; priorityLang?: string } | null = null;

function packDir(packKey: string): string {
  return `${VOICE_PACKS_DIR}${packKey}/`;
}

function doneMarkerPath(packKey: string, version: number): string {
  return `${packDir(packKey)}.done_v${version}`;
}

function customKey(lang: string, profile: string, wordText: string): string {
  return `${lang}_${profile}__${sanitizeVoiceKey(wordText)}`;
}

/**
 * Synchronous O(1) lookup for a downloaded voice clip URI (EN/MS/ZH built-in packs).
 */
export function getDownloadedVoiceUri(
  lang: string,
  profile: string,
  wordText: string,
): string | null {
  if (lang === 'id') return null;
  const key = sanitizeVoiceKey(wordText);
  if (!key) return null;
  return installedFiles.get(`${lang}_${profile}/${key}`) ?? null;
}

/**
 * Synchronous O(1) lookup for a permanently saved custom card audio URI.
 */
export function getCustomAudioUri(
  lang: string,
  profile: string,
  wordText: string,
): string | null {
  const k = sanitizeVoiceKey(wordText);
  if (!k) return null;
  return customAudioFiles.get(customKey(lang, profile, wordText)) ?? null;
}

export async function saveCustomAudioBase64(
  lang: string,
  profile: string,
  wordText: string,
  base64Mp3: string,
): Promise<string> {
  const k = customKey(lang, profile, wordText);
  await FileSystem.makeDirectoryAsync(CUSTOM_AUDIO_DIR, { intermediates: true });
  const uri = `${CUSTOM_AUDIO_DIR}${k}.mp3`;
  await FileSystem.writeAsStringAsync(uri, base64Mp3, {
    encoding: FileSystem.EncodingType.Base64,
  });
  customAudioFiles.set(k, uri);
  return uri;
}

export async function deleteCustomAudioFile(
  lang: string,
  profile: string,
  wordText: string,
): Promise<void> {
  const k = customKey(lang, profile, wordText);
  const uri = customAudioFiles.get(k) || `${CUSTOM_AUDIO_DIR}${k}.mp3`;
  customAudioFiles.delete(k);
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    /* ignore */
  }
}

export async function getCustomAudioFileUriIfExists(
  lang: string,
  profile: string,
  wordText: string,
): Promise<string | null> {
  const k = customKey(lang, profile, wordText);
  const cached = customAudioFiles.get(k);
  if (cached) return cached;
  const uri = `${CUSTOM_AUDIO_DIR}${k}.mp3`;
  try {
    const info = await FileSystem.getInfoAsync(uri);
    if (info.exists && !info.isDirectory) {
      customAudioFiles.set(k, uri);
      return uri;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function isVoicePackInstalled(lang: string, profile: string): boolean {
  if (lang === 'id') return true;
  return installedPacks.has(`${lang}_${profile}`);
}

let initPromise: Promise<void> | null = null;

/**
 * Scan `documentDirectory/custom_audio/` (fast, first) and
 * `documentDirectory/voice_packs/` once on startup to populate the synchronous
 * in-memory URI maps. Safe to await concurrently from multiple callers.
 */
export async function initVoicePackIndex(): Promise<void> {
  if (indexReady) return;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      // 1. Scan custom_audio FIRST (< 5ms) so greetings & custom cards are
      //    immediately available on cold boot without re-fetching from VPS.
      const customInfo = await FileSystem.getInfoAsync(CUSTOM_AUDIO_DIR);
      if (customInfo.exists) {
        const files = await FileSystem.readDirectoryAsync(CUSTOM_AUDIO_DIR);
        for (const fn of files) {
          if (fn.endsWith('.mp3')) {
            customAudioFiles.set(fn.slice(0, -4), `${CUSTOM_AUDIO_DIR}${fn}`);
          }
        }
      }

      // 2. Scan downloaded EN / MS / ZH voice packs.
      const rootInfo = await FileSystem.getInfoAsync(VOICE_PACKS_DIR);
      if (rootInfo.exists) {
        const entries = await FileSystem.readDirectoryAsync(VOICE_PACKS_DIR);
        for (const packKey of entries) {
          const dir = packDir(packKey);
          const info = await FileSystem.getInfoAsync(dir);
          if (!info.exists || !info.isDirectory) continue;
          const files = await FileSystem.readDirectoryAsync(dir);
          let mp3Count = 0;
          for (const fn of files) {
            if (fn.endsWith('.mp3')) {
              const k = fn.slice(0, -4);
              installedFiles.set(`${packKey}/${k}`, `${dir}${fn}`);
              mp3Count++;
            }
          }
          if (mp3Count > 50) {
            installedPacks.add(packKey);
          }
        }
      }
    } catch (err) {
      console.warn('[voicePacks] init index failed:', err);
    } finally {
      indexReady = true;
      initPromise = null;
    }
  })();

  return initPromise;
}

async function downloadAndExtractPack(
  packKey: string,
  entry: VoicePackManifestEntry,
  version: number,
): Promise<boolean> {
  const dir = packDir(packKey);
  const marker = doneMarkerPath(packKey, version);

  try {
    const markerInfo = await FileSystem.getInfoAsync(marker);
    if (markerInfo.exists && installedPacks.has(packKey)) {
      return true;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    let payload: { v?: number; files?: Record<string, string> };
    try {
      const res = await fetch(`${VOICE_PACKS_BASE_URL}/${entry.file}?v=${version}`, {
        signal: controller.signal,
      });
      if (!res.ok) return false;
      payload = await res.json();
    } finally {
      clearTimeout(timer);
    }

    if (!payload?.files || typeof payload.files !== 'object') return false;

    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });

    const pairs = Object.entries(payload.files);
    const BATCH = 12;
    for (let i = 0; i < pairs.length; i += BATCH) {
      const chunk = pairs.slice(i, i + BATCH);
      await Promise.all(
        chunk.map(async ([key, b64]) => {
          const fileUri = `${dir}${key}.mp3`;
          await FileSystem.writeAsStringAsync(fileUri, b64, {
            encoding: FileSystem.EncodingType.Base64,
          });
          installedFiles.set(`${packKey}/${key}`, fileUri);
        }),
      );
    }

    await FileSystem.writeAsStringAsync(marker, String(Date.now()));
    installedPacks.add(packKey);
    return true;
  } catch (err) {
    // Non-fatal: app stays online-fallback / System TTS until next online sync.
    console.log(`[voicePacks] skipped ${packKey}:`, err instanceof Error ? err.message : err);
    return false;
  }
}

function scheduleRetryIfNeeded(profile: ChildVoiceProfile, priorityLang?: string) {
  const stillMissing = DOWNLOADABLE_LANGS.some(
    (lang) => !installedPacks.has(`${lang}_${profile}`),
  );
  if (!stillMissing) {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    return;
  }
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    const target = lastSyncTarget || { profile, priorityLang };
    void syncVoicePacksInBackground(target.profile, target.priorityLang);
  }, 45_000);
}

/**
 * Silently download missing non-Indonesian voice packs (en, ms, zh) for the
 * active child voice profile in the background. Safe to call on app startup
 * and whenever the user switches voice or language. If the device is offline
 * at install time, queues automatic background retries until complete.
 */
export function syncVoicePacksInBackground(
  activeProfile: ChildVoiceProfile,
  priorityLang?: string,
): Promise<void> {
  lastSyncTarget = { profile: activeProfile, priorityLang };
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    try {
      await initVoicePackIndex();

      // Order languages so the active language downloads first.
      const orderedLangs: DownloadableLang[] = [...DOWNLOADABLE_LANGS].sort((a, b) =>
        a === priorityLang ? -1 : b === priorityLang ? 1 : 0,
      );

      // Quick check: if all 3 packs for activeProfile are already installed, skip network.
      const missingLangs = orderedLangs.filter(
        (lang) => !installedPacks.has(`${lang}_${activeProfile}`),
      );
      if (missingLangs.length === 0) return;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8_000);
      let manifest: VoicePackManifest | null = null;
      try {
        const res = await fetch(`${VOICE_PACKS_BASE_URL}/manifest.json`, {
          signal: controller.signal,
        });
        if (res.ok) manifest = await res.json();
      } finally {
        clearTimeout(timer);
      }

      if (!manifest?.packs) return;

      for (const lang of missingLangs) {
        const packKey = `${lang}_${activeProfile}`;
        const entry = manifest.packs[packKey];
        if (!entry) continue;
        await downloadAndExtractPack(packKey, entry, manifest.version || 1);
      }
    } catch {
      // Offline or unreachable — retry timer below will pick it up once back online.
    } finally {
      syncInFlight = null;
      scheduleRetryIfNeeded(activeProfile, priorityLang);
    }
  })();

  return syncInFlight;
}

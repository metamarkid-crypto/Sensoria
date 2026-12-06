import * as FileSystem from 'expo-file-system/legacy';
import * as Speech from 'expo-speech';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { localAudioMap } from '../../assets/audioMap';
import { useAACStore } from '../../store/useAACStore';
import { recordAudioAccess, getLRUAudioFiles, removeAudioMetadata } from '../db/sqlite';
import { logger } from '../../utils/logger';
import {
  getDownloadedVoiceUri,
  getCustomAudioUri,
  saveCustomAudioBase64,
  deleteCustomAudioFile,
  syncVoicePacksInBackground,
  type ChildVoiceProfile,
} from './voicePackManager';
import { sensoriaSignatureHeaders, QRIS_API_SECRET } from '../db/hmac';

const VPS_TTS_URL = `${(process.env.EXPO_PUBLIC_QRIS_API_URL || 'https://api.aacsensoria.id').replace(/\/$/, '')}/api/tts`;
const CACHE_DIR = FileSystem.cacheDirectory + 'fish_audio/';
const MAX_CACHE_SIZE_MB = parseInt(process.env.EXPO_PUBLIC_MAX_AUDIO_CACHE_MB || '50', 10);

// Configure playback audio session independently from notification setup so
// tapping AAC cards or "Bicara" ALWAYS produces audio even when notification
// permissions are denied or the device ringer is in silent/vibrate mode.
let audioModeReady = false;
const ensurePlaybackAudioMode = async () => {
  if (audioModeReady) return;
  try {
    await setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'duckOthers',
    });
    audioModeReady = true;
  } catch {
    // Non-fatal: playback still proceeds with OS default audio mode.
  }
};

// Explicit TTS locale targets for the offline System TTS fallback tier.
// id → id-ID, en → en-US, zh → zh-CN, ms → ms-MY.
const TTS_LOCALES: Record<'id' | 'en' | 'zh' | 'ms', string> = {
  id: 'id-ID',
  en: 'en-US',
  zh: 'zh-CN',
  ms: 'ms-MY',
};

// All 4 UI voice presets (VoiceSettingsScreen) are backed by bundled offline
// audio folders (wanita / wanita2 / pria / pria2) for instant, zero-network
// playback on both single card taps and multi-word "Bicara" sentences.
type OfflineProfile = 'pria' | 'pria2' | 'wanita' | 'wanita2' | 'ayah' | 'ibu';

const VOICE_PRESETS: Record<string, { referenceId: string; isMale: boolean; offlineProfile: OfflineProfile }> = {
  'id-female-1': { referenceId: process.env.EXPO_PUBLIC_VOICE_GIRL as string, isMale: false, offlineProfile: 'wanita' },
  'id-female-2': { referenceId: process.env.EXPO_PUBLIC_VOICE_GIRL_2 as string, isMale: false, offlineProfile: 'wanita2' },
  'id-male-1': { referenceId: process.env.EXPO_PUBLIC_VOICE_BOY as string, isMale: true, offlineProfile: 'pria' },
  'id-male-2': { referenceId: process.env.EXPO_PUBLIC_VOICE_BOY_2 as string, isMale: true, offlineProfile: 'pria2' },
};

const MALE_ROLE_KEYWORDS = ['ayah', 'papa', 'papi', 'abi', 'bapak', 'kakek', 'paman', 'om'];

// Keep a single module-scoped player reference + sequence counter so rapid
// consecutive taps cleanly replace the previous clip or cancel a running sequence.
let activePlayer: ReturnType<typeof createAudioPlayer> | null = null;
let preloadedPlayer: ReturnType<typeof createAudioPlayer> | null = null;
let activeSequenceId = 0;

const safeRelease = (p: ReturnType<typeof createAudioPlayer> | null) => {
  if (!p) return;
  try {
    p.pause();
    p.remove();
  } catch {
    /* already released */
  }
};

const releaseActivePlayer = () => {
  safeRelease(activePlayer);
  activePlayer = null;
  safeRelease(preloadedPlayer);
  preloadedPlayer = null;
};

const configurePlayer = (
  player: ReturnType<typeof createAudioPlayer>,
  volume: number,
  rate?: number,
) => {
  player.volume = volume;
  if (rate && rate !== 1 && typeof player.setPlaybackRate === 'function') {
    try {
      player.setPlaybackRate(rate);
    } catch {
      /* ignore unsupported rate */
    }
  }
};

const playWithManagedPlayer = async (source: any, volume: number, rate?: number) => {
  activeSequenceId += 1;
  await ensurePlaybackAudioMode();
  releaseActivePlayer();
  const player = createAudioPlayer(source);
  activePlayer = player;
  configurePlayer(player, volume, rate);
  player.play();
};

const waitPlayerFinish = (
  player: ReturnType<typeof createAudioPlayer>,
  seqId: number,
): Promise<boolean> => {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let sub: { remove: () => void } | null = null;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sub?.remove();
      } catch {
        /* ignore */
      }
      resolve(ok);
    };

    const timer = setTimeout(() => finish(seqId === activeSequenceId), 3500);
    try {
      sub = player.addListener('playbackStatusUpdate', (status: any) => {
        if (seqId !== activeSequenceId) {
          finish(false);
          return;
        }
        if (status?.didJustFinish) {
          finish(true);
        }
      });
    } catch {
      // Fallback if listener fails: let timeout resolve
    }

    try {
      player.play();
    } catch {
      finish(false);
    }
  });
};

const playAssetsSequentially = async (assets: any[], volume: number, rate: number) => {
  const seqId = ++activeSequenceId;
  await ensurePlaybackAudioMode();
  if (seqId !== activeSequenceId) return;

  releaseActivePlayer();

  let current = createAudioPlayer(assets[0]);
  configurePlayer(current, volume, rate);
  activePlayer = current;

  for (let i = 0; i < assets.length; i++) {
    if (seqId !== activeSequenceId) {
      releaseActivePlayer();
      return;
    }

    // Preload the next clip while the current clip plays so transition is < 15ms.
    let next: ReturnType<typeof createAudioPlayer> | null = null;
    if (i + 1 < assets.length) {
      try {
        next = createAudioPlayer(assets[i + 1]);
        configurePlayer(next, volume, rate);
        preloadedPlayer = next;
      } catch {
        next = null;
      }
    }

    const ok = await waitPlayerFinish(current, seqId);
    safeRelease(current);
    if (activePlayer === current) activePlayer = null;

    if (!ok || seqId !== activeSequenceId) {
      safeRelease(next);
      if (preloadedPlayer === next) preloadedPlayer = null;
      return;
    }

    if (next) {
      current = next;
      activePlayer = current;
      if (preloadedPlayer === next) preloadedPlayer = null;
    }
  }
};

// Resolve which voice and offline asset profile to use.
// Explicit user pick (store.selectedVoice) wins for Child speech;
// parents keep the smart role-based keyword mapping so defaults are unchanged.
const resolveVoice = (role: string): {
  voiceId: string;
  isMale: boolean;
  offlineProfile: OfflineProfile | null;
} => {
  const store = useAACStore.getState();

  const preset = store.selectedVoice && VOICE_PRESETS[store.selectedVoice];
  if (role === 'Child' && preset) {
    return {
      voiceId: preset.referenceId,
      isMale: preset.isMale,
      offlineProfile: preset.offlineProfile,
    };
  }

  if (role === 'Child') {
    const isMale = store.childProfile?.gender === 'Boy';
    return {
      voiceId: (isMale
        ? process.env.EXPO_PUBLIC_VOICE_BOY
        : process.env.EXPO_PUBLIC_VOICE_GIRL) as string,
      isMale,
      offlineProfile: isMale ? 'pria' : 'wanita',
    };
  }

  // Smart Role-to-Voice Mapping for Parents/Others
  const lowerRole = role.toLowerCase();
  if (MALE_ROLE_KEYWORDS.some(kw => lowerRole.includes(kw))) {
    return {
      voiceId: process.env.EXPO_PUBLIC_VOICE_DAD as string,
      isMale: true,
      offlineProfile: 'ayah',
    };
  }
  return {
    voiceId: process.env.EXPO_PUBLIC_VOICE_MOM as string,
    isMale: false,
    offlineProfile: 'ibu',
  };
};

// Map the speaking role (and the child's gender for Child speech) to the
// pre-recorded asset profile folder: ayah / ibu / pria / wanita, or null
// when the offline tier must be skipped (Child + preset 2 selected).
const resolveAudioProfile = (role: string): string | null =>
  resolveVoice(role).offlineProfile;

// STEP 1 — Local Asset Check: resolve a bundled pre-recorded voice file for
// the active language (id | en | zh), gender/profile and word key. The map is
// generated by scripts/sync-audio.js with keys:
//   "{word}_{profile}_{lang}" (language-aware layout) →
//   "{word}_{profile}"        (legacy flat layout, Indonesian recordings) →
//   "{word}"                  (manual entries)
// Returns null when no local asset exists → caller must fall back to TTS.
const resolveLocalAudio = (
  text: string,
  language: 'id' | 'en' | 'zh' | 'ms',
  role: string
): any | null => {
  const profile = resolveAudioProfile(role);
  if (!profile) return null;

  // For EN / MS / ZH, prefer the permanently downloaded ElevenLabs voice pack,
  // then permanently saved custom card audio.
  if (language !== 'id') {
    const downloadedUri = getDownloadedVoiceUri(language, profile, text);
    if (downloadedUri) return { uri: downloadedUri };
    const customUri = getCustomAudioUri(language, profile, text);
    if (customUri) return { uri: customUri };
    return localAudioMap[`${text}_${profile}_${language}`] ?? null;
  }

  // Indonesian (`id`) is bundled directly inside the app via audioMap.ts,
  // with permanent custom_audio fallback for user-added cards.
  const bundled =
    localAudioMap[`${text}_${profile}_${language}`] ??
    localAudioMap[`${text}_${profile}`] ??
    localAudioMap[text] ??
    null;
  if (bundled) return bundled;

  const customUri = getCustomAudioUri(language, profile, text);
  return customUri ? { uri: customUri } : null;
};

/**
 * Trigger background download of EN/MS/ZH offline voice packs for the currently
 * selected child voice profile (silent no-op if already installed or offline).
 */
export const triggerVoicePackSync = () => {
  const store = useAACStore.getState();
  const profile = resolveVoice('Child').offlineProfile;
  if (profile === 'pria' || profile === 'pria2' || profile === 'wanita' || profile === 'wanita2') {
    void syncVoicePacksInBackground(profile as ChildVoiceProfile, store.language);
  }
};

// Ensure cache directory exists and respect max size limit
const ensureCacheLimit = async () => {
  const dirInfo = await FileSystem.getInfoAsync(CACHE_DIR);
  if (!dirInfo.exists) {
    await FileSystem.makeDirectoryAsync(CACHE_DIR, { intermediates: true });
    return;
  }

  try {
    const files = await FileSystem.readDirectoryAsync(CACHE_DIR);
    let totalSize = 0;

    // Get stats for all files
    for (const file of files) {
      const uri = CACHE_DIR + file;
      const stat = await FileSystem.getInfoAsync(uri);
      if (stat.exists && !stat.isDirectory) {
        totalSize += stat.size || 0;
      }
    }

    const maxBytes = MAX_CACHE_SIZE_MB * 1024 * 1024;
    
    // If over limit, use SQLite LRU to find oldest accessed files
    if (totalSize > maxBytes) {
      console.log(`Cache size (${(totalSize/1024/1024).toFixed(2)}MB) exceeds limit (${MAX_CACHE_SIZE_MB}MB). Cleaning up LRU...`);
      
      const targetSize = maxBytes * 0.8; // Target 80% capacity
      let currentSize = totalSize;
      let deleteCount = 0;
      
      // Get batch of 50 oldest files from DB
      const lruFiles = await getLRUAudioFiles(50);

      for (const file of lruFiles) {
        if (currentSize <= targetSize) break;
        
        try {
          await FileSystem.deleteAsync(file.file_uri, { idempotent: true });
        } catch (e) {
          // File might already be gone
        }
        
        await removeAudioMetadata(file.file_uri);
        currentSize -= file.file_size;
        deleteCount++;
      }
      console.log(`Auto-Cleaned ${deleteCount} old audio files via LRU. New size: ${(currentSize/1024/1024).toFixed(2)}MB`);
    }
  } catch (err) {
    console.error('Error during auto-clean cache:', err);
  }
};

export const clearAudioCache = async (text: string, language: 'id' | 'en' | 'zh' | 'ms', role: string) => {
  const store = useAACStore.getState();
  const { voiceId, offlineProfile } = resolveVoice(role);

  if (offlineProfile) {
    await deleteCustomAudioFile(language, offlineProfile, text);
  }

  const safeText = text.replace(/[^a-zA-Z0-9]/g, '_');
  const fileName = `fish_${language}_${voiceId}_${store.speechRate}_${safeText}.mp3`;
  const fileUri = CACHE_DIR + fileName;

  const fileInfo = await FileSystem.getInfoAsync(fileUri);
  if (fileInfo.exists) {
    await FileSystem.deleteAsync(fileUri);
    await removeAudioMetadata(fileUri);
    console.log(`Deleted cached audio for: ${text}`);
  }
};

const fetchAndSaveVpsTts = async (
  text: string,
  language: 'id' | 'en' | 'zh' | 'ms',
  profile: string,
): Promise<string | null> => {
  const cleaned = text.trim();
  if (!cleaned || cleaned.length > 120 || !QRIS_API_SECRET) return null;

  const rawBody = JSON.stringify({ text: cleaned, language, profile });
  const sigHeaders = sensoriaSignatureHeaders(rawBody);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(VPS_TTS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...sigHeaders,
      },
      body: rawBody,
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`VPS TTS failed: ${response.status}`);
    }

    const blob = await response.blob();
    const base64data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = String(reader.result || '');
        const comma = res.indexOf(',');
        resolve(comma >= 0 ? res.slice(comma + 1) : res);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });

    if (!base64data) return null;
    return await saveCustomAudioBase64(language, profile, cleaned, base64data);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Silently pre-fetch and permanently store ElevenLabs audio for a newly created
 * or renamed custom card via the shared VPS TTS cache so first tap is 0ms.
 */
export const prefetchCustomAudio = async (
  text: string,
  language: 'id' | 'en' | 'zh' | 'ms',
  role: string = 'Child',
): Promise<void> => {
  try {
    if (resolveLocalAudio(text, language, role)) return;
    const profile = resolveAudioProfile(role);
    if (!profile) return;
    await fetchAndSaveVpsTts(text, language, profile);
  } catch {
    // Non-fatal: will retry on tap or fall back to offline System TTS.
  }
};

/**
 * Greedy longest-match tokenizer (3-word -> 2-word -> 1-word) so multi-word
 * sentences received by Parent devices (e.g. "Saya Mau Makan Es Krim") resolve
 * cleanly to bundled/downloaded local clips without truncation or network lag.
 */
const splitSentenceToLocalAssets = (
  text: string,
  language: 'id' | 'en' | 'zh' | 'ms',
  role: string,
): any[] | null => {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) return null;

  const matched: any[] = [];
  let i = 0;
  while (i < tokens.length) {
    let hit: any = null;
    let step = 1;
    const maxSpan = Math.min(3, tokens.length - i);
    for (let span = maxSpan; span >= 1; span--) {
      const phrase = tokens.slice(i, i + span).join(' ');
      const asset = resolveLocalAudio(phrase, language, role);
      if (asset) {
        hit = asset;
        step = span;
        break;
      }
    }
    if (!hit) return null;
    matched.push(hit);
    i += step;
  }
  return matched.length > 0 ? matched : null;
};

export const playWordSequence = async (
  words: string[],
  language: 'id' | 'en' | 'zh' | 'ms',
  role: string,
) => {
  const cleaned = words.map((w) => w.trim()).filter(Boolean);
  if (cleaned.length === 0) return;
  if (cleaned.length === 1) {
    await playTTS(cleaned[0], language, role);
    return;
  }

  // Option 1 (Full Offline Local-First): if every word in the sentence has a
  // bundled/downloaded/custom local recording for the active voice profile,
  // play them sequentially with preloaded gapless transitions.
  const assets = cleaned.map((w) => resolveLocalAudio(w, language, role));
  if (assets.every(Boolean)) {
    const store = useAACStore.getState();
    await playAssetsSequentially(assets, store.volume, store.speechRate);
    return;
  }

  // Fallback for uncached custom cards or voice packs not yet downloaded.
  await playTTS(cleaned.join(' '), language, role);
};

export const playTTS = async (text: string, language: 'id' | 'en' | 'zh' | 'ms', role: string) => {
  const store = useAACStore.getState();
  const { speechRate } = store;

  // STEP 1 — LOCAL ASSET (strict local-first architecture): play the bundled,
  // downloaded voice pack, or permanent custom_audio recording immediately.
  const localAsset = resolveLocalAudio(text, language, role);
  if (localAsset) {
    try {
      await playWithManagedPlayer(localAsset, store.volume, speechRate);
      return;
    } catch (e) {
      console.log('Local asset playback failed, falling back to TTS:', e);
    }
  }

  // STEP 1B — MULTI-WORD LOCAL SENTENCE (covers Parent incoming messages too):
  // split into longest-matching local clips and play gaplessly without network.
  const sentenceAssets = splitSentenceToLocalAssets(text, language, role);
  if (sentenceAssets) {
    try {
      await playAssetsSequentially(sentenceAssets, store.volume, speechRate);
      return;
    } catch (e) {
      console.log('Local sentence playback failed, falling back to TTS:', e);
    }
  }

  // STEP 2 — SHARED VPS ELEVENLABS TTS CACHE (for custom cards & free text):
  // Fast hit (~30ms) if any user has ever requested the same word; persists
  // permanently on device (`documentDirectory/custom_audio/`) for offline reuse.
  const { isMale, offlineProfile } = resolveVoice(role);
  if (offlineProfile && QRIS_API_SECRET) {
    try {
      const savedUri = await fetchAndSaveVpsTts(text, language, offlineProfile);
      if (savedUri) {
        await playWithManagedPlayer({ uri: savedUri }, store.volume, speechRate);
        return;
      }
    } catch (error) {
      console.log('VPS TTS Error, fallback ke Offline TTS:', error);
      logger.logError(error, {
        action: 'vps_tts_generation',
        role,
        text,
        language,
        profile: offlineProfile,
      });
    }
  }

  // STEP 3 — OFFLINE SYSTEM TTS FALLBACK (when device is offline and clip not cached):
  let pitch = 1.0;
  if (role === 'Child') {
    pitch = isMale ? 1.4 : 1.7;
  } else {
    pitch = isMale ? 0.7 : 1.2;
  }

  Speech.speak(text, {
    language: TTS_LOCALES[language],
    rate: speechRate,
    pitch: pitch,
    volume: store.volume
  });
};

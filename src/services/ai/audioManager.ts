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
  getCustomAudioFileUriIfExists,
  initVoicePackIndex,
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

const MALE_ROLE_KEYWORDS = [
  'ayah', 'papa', 'papi', 'abi', 'bapak', 'kakek', 'paman', 'om',
  'dad', 'daddy', 'father',
];

// Case-insensitive mirror of localAudioMap built once on module load so
// casing differences (e.g. "Tunggu sebentar" vs "Tunggu Sebentar.mp3") never
// miss a bundled offline recording.
const localAudioMapLower: Record<string, any> = {};
for (const [k, v] of Object.entries(localAudioMap)) {
  localAudioMapLower[k.toLowerCase()] = v;
}

const lookupBundledAudio = (key: string): any | null =>
  localAudioMap[key] ?? localAudioMapLower[key.toLowerCase()] ?? null;

// Single persistent native ExoPlayer/AVPlayer instance reused across ALL card
// taps and multi-word "Bicara" sequences via `player.replace(source)`.
// Creating a new AudioPlayer on every tap exhausts Android's AudioFlinger /
// MediaCodec track pool (~16-32 tracks) after rapid speech, causing total
// audio silence until native GC catches up. Reusing ONE player eliminates
// track exhaustion completely.
let sharedPlayer: ReturnType<typeof createAudioPlayer> | null = null;
let activeStatusSub: { remove: () => void } | null = null;
let lastPlaybackRate = 1;
let lastLoadedSource: any = null;
let activeSequenceId = 0;

const clearStatusListener = () => {
  if (activeStatusSub) {
    try {
      activeStatusSub.remove();
    } catch {
      /* ignore */
    }
    activeStatusSub = null;
  }
};

const disposeSharedPlayer = () => {
  clearStatusListener();
  if (!sharedPlayer) return;
  try {
    sharedPlayer.pause();
    sharedPlayer.remove();
  } catch {
    /* already released */
  }
  sharedPlayer = null;
  lastLoadedSource = null;
  lastPlaybackRate = 1;
};

const configureSharedPlayer = (
  player: ReturnType<typeof createAudioPlayer>,
  volume: number,
  rate?: number,
) => {
  player.volume = volume;
  const targetRate = rate && rate > 0 ? Math.min(1.6, Math.max(0.4, rate)) : 1;
  if ((targetRate !== 1 || lastPlaybackRate !== 1) && typeof player.setPlaybackRate === 'function') {
    try {
      player.setPlaybackRate(targetRate);
      lastPlaybackRate = targetRate;
    } catch {
      /* ignore unsupported rate */
    }
  }
};

const isSameSource = (a: any, b: any): boolean => {
  if (a === b) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object' && a.uri && b.uri) {
    return a.uri === b.uri;
  }
  return false;
};

const prepareSharedPlayer = (
  source: any,
  volume: number,
  rate?: number,
): ReturnType<typeof createAudioPlayer> => {
  clearStatusListener();
  if (!sharedPlayer) {
    sharedPlayer = createAudioPlayer(source);
    lastPlaybackRate = 1;
    lastLoadedSource = source;
    configureSharedPlayer(sharedPlayer, volume, rate);
    return sharedPlayer;
  }

  try {
    sharedPlayer.pause();
    if (isSameSource(source, lastLoadedSource)) {
      void sharedPlayer.seekTo(0).catch(() => {});
    } else {
      sharedPlayer.replace(source);
      lastLoadedSource = source;
    }
    configureSharedPlayer(sharedPlayer, volume, rate);
    return sharedPlayer;
  } catch {
    // Player invalidated (e.g. OS audio server reset): recreate once cleanly.
    disposeSharedPlayer();
    sharedPlayer = createAudioPlayer(source);
    lastPlaybackRate = 1;
    lastLoadedSource = source;
    configureSharedPlayer(sharedPlayer, volume, rate);
    return sharedPlayer;
  }
};

const playWithManagedPlayer = async (source: any, volume: number, rate?: number) => {
  const seqId = ++activeSequenceId;
  try {
    void Speech.stop();
  } catch {
    /* ignore */
  }
  await ensurePlaybackAudioMode();
  if (seqId !== activeSequenceId) return;

  try {
    const player = prepareSharedPlayer(source, volume, rate);
    player.play();
  } catch {
    // One-shot recovery if native play() threw on a stale player instance.
    disposeSharedPlayer();
    const player = prepareSharedPlayer(source, volume, rate);
    player.play();
  }
};

const waitSharedPlayerFinish = (
  player: ReturnType<typeof createAudioPlayer>,
  seqId: number,
  rate: number = 1,
): Promise<boolean> => {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let hasStarted = false;
    const startedAt = Date.now();

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearStatusListener();
      resolve(ok);
    };

    const safeRate = Math.max(0.4, rate || 1);
    const timeoutMs = Math.min(9000, Math.round(4000 / safeRate));
    const timer = setTimeout(() => finish(seqId === activeSequenceId), timeoutMs);
    try {
      activeStatusSub = player.addListener('playbackStatusUpdate', (status: any) => {
        if (seqId !== activeSequenceId) {
          finish(false);
          return;
        }
        if (status?.playing || (typeof status?.currentTime === 'number' && status.currentTime > 0.02)) {
          hasStarted = true;
        }
        // Guard against a stale `didJustFinish: true` emitted right after
        // `replace(source)` before the new clip has started playing.
        if (status?.didJustFinish && (hasStarted || Date.now() - startedAt > 120)) {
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
  try {
    void Speech.stop();
  } catch {
    /* ignore */
  }
  await ensurePlaybackAudioMode();
  if (seqId !== activeSequenceId) return;

  const effectiveRate = rate && rate > 0 ? Math.min(1.6, Math.max(0.4, rate)) : 1;
  // At normal/fast speeds (>= 1.0x) transitions stay instant (0ms).
  // At slow speeds (< 1.0x) add a calm proportional pause between words (up to ~330ms at 0.4x).
  const slowPauseMs = effectiveRate < 1.0 ? Math.round((1.0 - effectiveRate) * 550) : 0;

  for (let i = 0; i < assets.length; i++) {
    if (seqId !== activeSequenceId) return;

    let player: ReturnType<typeof createAudioPlayer>;
    try {
      player = prepareSharedPlayer(assets[i], volume, effectiveRate);
    } catch {
      return;
    }

    const ok = await waitSharedPlayerFinish(player, seqId, effectiveRate);
    if (!ok || seqId !== activeSequenceId) return;

    if (slowPauseMs > 0 && i + 1 < assets.length) {
      await new Promise((r) => setTimeout(r, slowPauseMs));
      if (seqId !== activeSequenceId) return;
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
// when the offline tier must be skipped.
const resolveAudioProfile = (role: string): string | null =>
  resolveVoice(role).offlineProfile;

// STEP 1 — Local Asset Check: resolve a bundled pre-recorded voice file for
// the active language (id | en | zh | ms), gender/profile and word key.
// Keys generated by scripts/sync-audio.js:
//   "{word}_{profile}_{lang}" (language-aware layout) ->
//   "{word}_{profile}"        (legacy flat layout, Indonesian recordings) ->
//   "{word}"                  (manual entries)
// Returns null when no local asset exists -> caller falls back to VPS TTS / System TTS.
const resolveLocalAudio = (
  text: string,
  language: 'id' | 'en' | 'zh' | 'ms',
  role: string
): any | null => {
  const profile = resolveAudioProfile(role);
  if (!profile) return null;
  const cleaned = text.trim();
  if (!cleaned) return null;

  // For EN / MS / ZH, prefer the permanently downloaded ElevenLabs voice pack,
  // then permanently saved custom card audio, then bundled quick replies.
  if (language !== 'id') {
    const downloadedUri = getDownloadedVoiceUri(language, profile, cleaned);
    if (downloadedUri) return { uri: downloadedUri };
    const customUri = getCustomAudioUri(language, profile, cleaned);
    if (customUri) return { uri: customUri };
    const bundledLang = lookupBundledAudio(`${cleaned}_${profile}_${language}`);
    if (bundledLang) return bundledLang;
    // Malay shares identical Parent quick replies ("Oke", "Ya", "Tidak", "Tunggu sebentar") with Indonesian.
    if (language === 'ms' && (profile === 'ayah' || profile === 'ibu')) {
      const sharedParent = lookupBundledAudio(`${cleaned}_${profile}`);
      if (sharedParent) return sharedParent;
    }
    return null;
  }

  // Indonesian (`id`) is bundled directly inside the app via audioMap.ts,
  // with permanent custom_audio fallback for user-added cards & parent replies.
  const bundled =
    lookupBundledAudio(`${cleaned}_${profile}_${language}`) ??
    lookupBundledAudio(`${cleaned}_${profile}`) ??
    lookupBundledAudio(cleaned) ??
    null;
  if (bundled) return bundled;

  const customUri = getCustomAudioUri(language, profile, cleaned);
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

  // STEP 2 — ENSURE ON-DEVICE CACHE INDEX IS READY BEFORE ANY NETWORK CALL:
  // On cold boot (e.g. greeting "Halo, Via!" 1s after launch), initVoicePackIndex()
  // may still be running. Checking disk-backed custom_audio guarantees greetings,
  // custom cards, and parent replies are NEVER re-fetched once saved on device.
  const { isMale, offlineProfile } = resolveVoice(role);
  if (offlineProfile) {
    await initVoicePackIndex();
    const lateLocal = resolveLocalAudio(text, language, role);
    if (lateLocal) {
      try {
        await playWithManagedPlayer(lateLocal, store.volume, speechRate);
        return;
      } catch {
        /* continue to disk/VPS fallback */
      }
    }
    const existingCustom = await getCustomAudioFileUriIfExists(language, offlineProfile, text);
    if (existingCustom) {
      try {
        await playWithManagedPlayer({ uri: existingCustom }, store.volume, speechRate);
        return;
      } catch {
        /* continue to VPS fallback */
      }
    }
  }

  // STEP 2B — SHARED VPS ELEVENLABS TTS CACHE (for uncached greetings, custom cards & free text):
  // Fast hit (~30ms) if any user has ever requested the same phrase; persists
  // permanently on device (`documentDirectory/custom_audio/`) for offline reuse.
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

import * as FileSystem from 'expo-file-system/legacy';
import * as Speech from 'expo-speech';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { localAudioMap } from '../../assets/audioMap';
import { useAACStore } from '../../store/useAACStore';
import { recordAudioAccess, getLRUAudioFiles, removeAudioMetadata } from '../db/sqlite';
import { logger } from '../../utils/logger';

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
let activeSequenceId = 0;

const releaseActivePlayer = () => {
  if (!activePlayer) return;
  try {
    activePlayer.pause();
    activePlayer.remove();
  } catch {
    /* previous player already released */
  }
  activePlayer = null;
};

const playWithManagedPlayer = async (source: any, volume: number, rate?: number) => {
  activeSequenceId += 1;
  await ensurePlaybackAudioMode();
  releaseActivePlayer();
  const player = createAudioPlayer(source);
  activePlayer = player;
  player.volume = volume;
  if (rate && rate !== 1 && typeof player.setPlaybackRate === 'function') {
    try {
      player.setPlaybackRate(rate);
    } catch {
      /* ignore unsupported rate */
    }
  }
  player.play();
};

const playClipAndWait = async (
  source: any,
  volume: number,
  rate: number,
  seqId: number,
): Promise<boolean> => {
  if (seqId !== activeSequenceId) return false;
  await ensurePlaybackAudioMode();
  if (seqId !== activeSequenceId) return false;

  releaseActivePlayer();
  const player = createAudioPlayer(source);
  activePlayer = player;
  player.volume = volume;
  if (rate && rate !== 1 && typeof player.setPlaybackRate === 'function') {
    try {
      player.setPlaybackRate(rate);
    } catch {
      /* ignore unsupported rate */
    }
  }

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

    const timer = setTimeout(() => finish(seqId === activeSequenceId), 4500);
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
  // Forced-Fish route (preset 2 selected): never touch the bundled clips.
  // Unknown preset id → resolveAudioProfile already fell back to the gender
  // default, matching resolveVoice's fallback.
  if (!profile) return null;
  return (
    localAudioMap[`${text}_${profile}_${language}`] ??
    localAudioMap[`${text}_${profile}`] ??
    localAudioMap[text] ??
    null
  );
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
  const { voiceId } = resolveVoice(role);
  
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
  // bundled local recording for the active voice profile, play them sequentially
  // with 0 ms network latency and 100% consistent voice.
  const assets = cleaned.map((w) => resolveLocalAudio(w, language, role));
  if (assets.every(Boolean)) {
    const store = useAACStore.getState();
    const mySeqId = ++activeSequenceId;
    for (const asset of assets) {
      const ok = await playClipAndWait(asset, store.volume, store.speechRate, mySeqId);
      if (!ok || mySeqId !== activeSequenceId) break;
    }
    return;
  }

  // Fallback for custom user cards or languages without bundled recordings.
  await playTTS(cleaned.join(' '), language, role);
};

export const playTTS = async (text: string, language: 'id' | 'en' | 'zh' | 'ms', role: string) => {
  const store = useAACStore.getState();
  const { speechRate } = store;

  // STEP 1 — LOCAL ASSET (strict local-first architecture): play the bundled
  // recording immediately when it exists for this language + gender + word key.
  // NEVER bypass or replace this tier.
  const localAsset = resolveLocalAudio(text, language, role);
  if (localAsset) {
    try {
      await playWithManagedPlayer(localAsset, store.volume, speechRate);
      return;
    } catch (e) {
      console.log('Local asset playback failed, falling back to TTS:', e);
    }
  }

  // STEP 2 — TTS FALLBACK (only when no local asset exists): Fish Audio AI TTS,
  // then offline System TTS with the explicit locale target.
  const apiKey = process.env.EXPO_PUBLIC_FISH_AUDIO_API_KEY;
  const { voiceId, isMale } = resolveVoice(role);

  // Jika API key Fish Audio tersedia, coba fetch
  if (apiKey) {
    try {
      await ensureCacheLimit();
      const safeText = text.replace(/[^a-zA-Z0-9]/g, '_');
      // Include speechRate in cache filename so different speeds trigger new downloads
      const fileName = `fish_${language}_${voiceId}_${speechRate}_${safeText}.mp3`;
      const fileUri = CACHE_DIR + fileName;

        // Modify text to sound more relaxed/suprasegmental (adding conversational pauses)
        const relaxedText = text.replace(/ /g, ', ');

        // Cek Caching Lokal
        const fileInfo = await FileSystem.getInfoAsync(fileUri);
        
        if (!fileInfo.exists) {
          // Fetch dari Fish Audio REST API (POST request)
          console.log('Fetching from Fish Audio API...');
          
          const response = await fetch('https://api.fish.audio/v1/tts', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
              'model': 's2.1-pro-free'
            },
            body: JSON.stringify({
              text: relaxedText,
              reference_id: voiceId,
              format: 'mp3',
              latency: 'normal',
              prosody: {
                speed: speechRate,
                volume: 0,
                normalize_loudness: true
              }
            })
          });
          
          if (!response.ok) {
            throw new Error(`Fish Audio API failed: ${response.status} ${response.statusText}`);
          }
          
          // Convert binary Blob to Base64 and save to Cache
          const blob = await response.blob();
          const reader = new FileReader();
          reader.readAsDataURL(blob);
          
          await new Promise<void>((resolve, reject) => {
            reader.onloadend = async () => {
              try {
                const base64data = (reader.result as string).split(',')[1];
                await FileSystem.writeAsStringAsync(fileUri, base64data, { encoding: FileSystem.EncodingType.Base64 });
                resolve();
              } catch (err) {
                reject(err);
              }
            };
            reader.onerror = reject;
          });
          
          // Record access and size in SQLite LRU cache metadata
          const newFileInfo = await FileSystem.getInfoAsync(fileUri);
          if (newFileInfo.exists && !newFileInfo.isDirectory) {
            await recordAudioAccess(fileUri, newFileInfo.size || 0);
          }
        } else if (!fileInfo.isDirectory) {
          // Existing file, just update access time
          await recordAudioAccess(fileUri, fileInfo.size || 0);
        }

      // Play cached/downloaded file (volume applied at playback, not baked into the cached file)
      await playWithManagedPlayer(fileUri, store.volume);
      return;

    } catch (error) {
      console.log('Fish Audio Error, fallback ke Offline TTS:', error);
      logger.logError(error, { 
        action: 'ai_voice_generation', 
        role, 
        text, 
        language,
        voiceId 
      });
    }
  }

  // 3. FALLBACK: Auditory Verbal Therapy (Offline System TTS)
  // Manipulasi Pitch & Rate — language code is EXPLICITLY passed:
  // id → id-ID, en → en-US, zh → zh-CN, ms → ms-MY.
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

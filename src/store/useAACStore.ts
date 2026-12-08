import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  DEFAULT_CHILD_GRACE_DAYS,
  evaluateAccess,
  fetchPremiumEntitlement,
} from '../services/db/entitlement';
import { fetchPaywallSettings } from '../services/db/paywall';
import type { SubscriptionStatus } from '../services/db/types';
import type { AccessPhase, EntitlementRole } from '../services/db/entitlement';
import {
  SYNCED_SETTING_KEYS,
  diffSettingsPatch,
  sanitizeSettingsPatch,
  type SettingValue,
  type SettingsRecord,
  type SyncedSettingKey,
} from './settingsMirror';
import {
  DEFAULT_ROUTINES,
  type Routine,
  type ActiveRoutineSession,
  type RoutineCompletionRecord,
} from '../data/routines';

export {
  SYNCED_SETTING_KEYS,
  sanitizeSettingsPatch,
  type SettingValue,
  type SettingsRecord,
  type SyncedSettingKey,
};

export type UserRole = 'None' | 'Child' | 'Parent';
/** Supported UI + AAC languages: Indonesia, English, Mandarin, Bahasa Melayu. */
export type AppLanguage = 'id' | 'en' | 'zh' | 'ms';
export type ChildCommunicationProfile =
  | 'non_verbal'
  | 'minimally_verbal'
  | 'speech_delay'
  | 'autism_aac'
  | 'other';

export interface ChildClinicalProfile {
  /** ISO date YYYY-MM-DD */
  birthDate?: string;
  communicationProfile?: ChildCommunicationProfile;
  therapistOrSchool?: string;
  therapyNotes?: string;
}

export type ChildProfile = { 
  device_id?: string;
  fullName?: string; 
  full_name?: string;
  nickname: string; 
  gender?: 'Boy' | 'Girl';
  birthDate?: string;
  communicationProfile?: ChildCommunicationProfile;
  therapistOrSchool?: string;
  therapyNotes?: string;
  settings?: any;
} | null;

export interface AACWord {
  id: string;
  word_id: string; // Indonesian
  word_en?: string; // English (optional — legacy rows / multilingual fill)
  word_zh: string; // Mandarin
  word_ms?: string; // Bahasa Melayu (optional — legacy rows / multilingual fill)
  imageUrl?: string;
  categoryId: string;
  /**
   * Non-destructive favorite flag (SQLite `is_favorite`). Purely additive:
   * favoriting NEVER touches categoryId, so the card stays in its original
   * tab and the child's motor memory is preserved.
   */
  isFavorite?: boolean;
  isCustom?: boolean;
}

export interface AboutContent {
  description: string;
  contactEmail: string;
  version: string;
  privacyPolicyUrl: string;
}

/**
 * ONE source of truth for resolving a word's display/speech text for the
 * active app language — used by BOTH card labels (visual) and every playTTS
 * trigger, so the English TTS engine never receives Mandarin text:
 *   id → word_id
 *   en → word_en (fallback to word_id when null — legacy rows)
 *   zh → word_zh (fallback to word_id when null)
 *   ms → word_ms (fallback to word_id when null — legacy rows)
 */
export const resolveWordText = (
  word: Pick<AACWord, 'word_id' | 'word_en' | 'word_zh' | 'word_ms'>,
  language: AppLanguage
): string => {
  if (language === 'en') return word.word_en || word.word_id;
  if (language === 'zh') return word.word_zh || word.word_id;
  if (language === 'ms') return word.word_ms || word.word_id;
  return word.word_id;
};

/**
 * Resolve the device id to use for CLOUD WRITES about the child
 * (child_profiles upsert/update).
 *
 * `childProfile.device_id` is the canonical value, but several store writers
 * (Onboarding, recovery) historically omitted it — so profiles persisted
 * before that fix carry NO device id. When THIS device IS the child, fall
 * back to the store's own `deviceId` so saving the profile / syncing voice,
 * appearance and accessibility settings keeps working and self-heals the
 * missing field on the first successful write. A Parent device must resolve
 * the child id via family_links (Pairing/ParentHome already store it in
 * childProfile); with no linked child there is nothing to write → undefined.
 */
export const resolveChildDeviceId = (
  childProfile: ChildProfile,
  deviceId: string | null,
  role: UserRole
): string | undefined => {
  if (childProfile?.device_id) return childProfile.device_id;
  if (role === 'Child' && deviceId) return deviceId;
  return undefined;
};

/**
 * Global premium entitlement (Master Blueprint — Combo rule).
 *
 * Protocol — "Compassionate Child, Strict Parent". The raw expiry boundaries
 * (`status`, `trialEndsAt`, `expiresAt`) plus the dynamic grace length
 * (`childGracePeriodDays`) ARE persisted locally (offline-first mandate): a
 * Child launching offline must still know how long its grace window lasts.
 *
 * Derived booleans (`isPremium`, `loaded`, `lastError`) are NEVER persisted —
 * a stored "premium: true" would go stale while the app is offline. Instead
 * they are recomputed from the raw boundaries against `Date.now()` on every
 * refresh, on rehydration, and by any gate via `evaluateAccess()`. Time can
 * never be fooled by a stale flag.
 */
export interface PremiumState {
  /** Strict entitlement now (active/trial with a future end date). */
  isPremium: boolean;
  /**
   * Lifecycle phase at the last gate evaluation. EPHEMERAL watchdog memory —
   * never persisted (it is derived from the raw boundaries against
   * Date.now()). tickPremiumGate() writes it ONLY on a transition, so gate
   * screens re-render exactly when premium → grace/locked (or back) happens.
   */
  gatePhase: AccessPhase | null;
  /** True once data is known: a fetch resolved, or raw state was rehydrated. */
  loaded: boolean;
  status: SubscriptionStatus | null;
  planId: string | null;
  trialEndsAt: string | null;
  expiresAt: string | null;
  /**
   * Dynamic child grace (days) cached from app_settings — persisted so the
   * Child node can compute its compassionate window entirely offline.
   */
  childGracePeriodDays: number;
  /**
   * Child device ids whose subscription rows back THIS device's entitlement
   * (own id for a Child; family_links resolution for a Parent). EPHEMERAL —
   * never persisted: the realtime watcher uses it to drop foreign-child row
   * events without re-querying family_links on every notification.
   */
  linkedChildIds: string[];
  lastCheckedAt: number | null;
  /** Set when a refresh errors — kept for debug; gate keeps last known value. */
  lastError: string | null;
}

/**
 * SETTINGS MIRROR — the mirrored subset of settings that travel between the
 * Child device and its linked Parent device (`child_profiles.settings`).
 *
 * The whitelist + validation rules live in `./settingsMirror` (pure, no
 * imports) so they can be executed in plain Node; this module re-exports them
 * for every caller and owns the actual state write.
 *
 * WHY a whitelist instead of `setState(remote.settings)`:
 *   • the JSON blob is written by BOTH modes, so an unrestricted merge would
 *     let a stale/foreign key overwrite unrelated store state (or reintroduce
 *     a removed field after an app downgrade);
 *   • only these keys are ever broadcast over the realtime mesh or replayed
 *     from the offline outbox, so visual replies, appearance and voice cannot
 *     drift between the two modes.
 */
/** A partial settings update — only mirrored keys, values already validated. */
export type SyncedSettingsPatch = Partial<Pick<AACState, SyncedSettingKey>>;

export interface AACState {
  hasSeenOnboarding: boolean;
  role: UserRole;
  language: AppLanguage;
  childProfile: ChildProfile;
  deviceId: string | null;
  pairingCode: string | null;
  currentSentence: AACWord[];
  // Voice Settings
  speechRate: number;
  volume: number;
  selectedVoice: string; // LMNT voice id
  speakOnTap: boolean;
  soundFeedback: boolean;
  
  // Appearance Settings
  cardSize: 'S' | 'M' | 'L' | 'XL';
  textSize: 'A-' | 'A' | 'A+';
  cardSpacing: number;
  enableCategoryColors: boolean;
  highContrast: boolean;
  /**
   * Balasan Visual: balasan parent ditampilkan sebagai MODAL GAMBAR
   * (oke/tidak/tunggu/default) alih-alih disuarakan — khusus anak yang
   * tidak bisa mendengar. Diatur dari Tampilan; parent bisa mengaturnya
   * secara remote karena ikut settings mirror `child_profiles.settings`.
   */
  visualRepliesEnabled: boolean;

  /**
   * Notifikasi pesan masuk (banner OS + suara TTS saat app di background).
   * Saat false: banner tetap tampil, suara dibungkam. Ikut settings mirror
   * supaya parent bisa membisukan notifikasi di perangkat anak.
   */
  notificationsEnabled: boolean;

  // Accessibility Settings
  holdDuration: number;
  ignoreRepeat: boolean;
  releaseToSpeak: boolean;
  calmButtonEnabled: boolean;
  hapticFeedbackEnabled: boolean;
  keepScreenAwake: boolean;

  // Vocabulary & Favorites Sync (Parent <-> Child)
  vocabLevel: 'basic' | 'moderate' | 'custom' | 'all';
  favoriteWordIds: string[];

  // Visual Routines & Active Session Sync (Parent <-> Child)
  routines: Routine[];
  activeRoutineSession: ActiveRoutineSession | null;
  routineHistory: RoutineCompletionRecord[];

  // App Content (Offline-First)
  aboutContent: AboutContent | null;

  // Custom Quick Replies
  customQuickReplies: string[];
  
  // Ephemeral Real-Time Status
  childStatus: { 
    isOnline: boolean; 
    lastSeen: string | null;
    lat: number | null;
    lng: number | null;
    lastAddress: string | null;
  };
  
  // Parent Identity & Contact Bio (synced to child_devices)
  localParentName: string;
  parentBio: { name: string; phone: string } | null;

  // Affiliate / Agent referral code captured from deep link or Play Install Referrer
  referralCode: string | null;

  /**
   * Stealth kill-switch from `app_settings.web_payment_active`. EPHEMERAL by
   * design — NEVER persisted: a cached "live" flag surviving a restart would
   * let the paywall render while App Review mode is on. Unknown state is
   * represented by `false` + `webPaymentLoaded: false` (stealth-safe default).
   */
  webPaymentActive: boolean;
  webPaymentLoaded: boolean;

  // Premium Entitlement (Combo rule — evaluated for Child or linked Parent)
  premium: PremiumState;

  // Actions
  setHasSeenOnboarding: (status: boolean) => void;
  setRole: (role: UserRole) => void;
  setLanguage: (lang: AppLanguage) => void;
  setChildProfile: (profile: ChildProfile) => void;
  setDeviceId: (id: string) => void;
  setPairingCode: (code: string) => void;
  addToSentence: (word: AACWord) => void;
  removeFromSentence: (index: number) => void;
  clearSentence: () => void;
  setSpeechRate: (rate: number) => void;
  setVolume: (volume: number) => void;
  setSelectedVoice: (voice: string) => void;
  setSpeakOnTap: (status: boolean) => void;
  setSoundFeedback: (status: boolean) => void;
  setCardSize: (size: 'S' | 'M' | 'L' | 'XL') => void;
  setTextSize: (size: 'A-' | 'A' | 'A+') => void;
  setCardSpacing: (spacing: number) => void;
  setEnableCategoryColors: (status: boolean) => void;
  setHighContrast: (status: boolean) => void;
  setVisualRepliesEnabled: (status: boolean) => void;
  setNotificationsEnabled: (status: boolean) => void;
  setHoldDuration: (duration: number) => void;
  setIgnoreRepeat: (status: boolean) => void;
  setReleaseToSpeak: (status: boolean) => void;
  setCalmButtonEnabled: (status: boolean) => void;
  setHapticFeedbackEnabled: (status: boolean) => void;
  setKeepScreenAwake: (status: boolean) => void;
  setVocabLevel: (level: 'basic' | 'moderate' | 'custom' | 'all') => void;
  setFavoriteWordIds: (ids: string[]) => void;
  setRoutines: (routines: Routine[]) => void;
  setActiveRoutineSession: (session: ActiveRoutineSession | null) => void;
  addRoutineCompletion: (record: RoutineCompletionRecord) => void;
  
  setAboutContent: (content: AboutContent) => void;
  addCustomQuickReply: (text: string) => void;
  removeCustomQuickReply: (text: string) => void;
  
  setChildStatus: (status: Partial<AACState['childStatus']>) => void;
  setLocalParentName: (name: string) => void;
  setParentBio: (bio: { name: string; phone: string } | null) => void;
  setReferralCode: (code: string | null) => void;
  /**
   * Apply a settings patch that came from the PEER device (parent ⇄ child).
   * Whitelisted + validated, writes only values that actually changed, and
   * mirrors them into `childProfile.settings` so the settings screens keep
   * merging over the newest blob. NEVER writes back to the cloud — the
   * originating device is the single writer, which is what prevents an
   * endless mirror loop.
   * @returns the subset that was actually applied (empty when nothing changed).
   */
  applySettingsPatch: (patch: unknown) => SyncedSettingsPatch;
  /** Re-reads the stealth kill-switch; fails safe to `false`. */
  refreshWebPaymentActive: () => Promise<void>;
  refreshEntitlement: () => Promise<void>;
  /**
   * Expiry-watchdog tick: re-derives the gate phase from the persisted raw
   * boundaries against Date.now() and writes ONLY on a phase transition
   * (premium → grace/locked, or back). Idle ticks are pure no-ops — zero
   * re-renders, zero network. Driven by the App-level interval + resume.
   */
  tickPremiumGate: () => void;
  resetPremium: () => void;
}

/** Raw boundary subset that survives persistence — derived booleans never do. */
export type PersistedPremium = Pick<
  PremiumState,
  'status' | 'planId' | 'trialEndsAt' | 'expiresAt' | 'childGracePeriodDays' | 'lastCheckedAt'
>;

const INITIAL_PREMIUM = (): PremiumState => ({
  isPremium: false,
  gatePhase: null,
  loaded: false,
  status: null,
  planId: null,
  trialEndsAt: null,
  expiresAt: null,
  childGracePeriodDays: DEFAULT_CHILD_GRACE_DAYS,
  linkedChildIds: [],
  lastCheckedAt: null,
  lastError: null,
});

/**
 * Full gate evaluation against the CURRENT clock. One shared path for
 * refreshEntitlement, rehydration and the expiry watchdog — a persisted
 * boolean/phase is never trusted across time, always re-derived.
 */
const evaluateGate = (raw: PersistedPremium, role: UserRole) =>
  evaluateAccess({ ...raw, loaded: true }, role as EntitlementRole, Date.now());

const DEFAULT_QUICK_REPLIES_BY_LANG: Record<AppLanguage, string[]> = {
  id: ['Mama di sini', 'Tunggu sebentar ya', 'Makan dulu yuk'],
  en: ['Mom is here', 'Wait a moment', "Let's eat first"],
  ms: ['Mama di sini', 'Tunggu sekejap ya', 'Makan dulu jom'],
  zh: ['妈妈在这里', '等一下哦', '先吃饭吧'],
};

const translateDefaultQuickReplies = (replies: string[], language: AppLanguage): string[] => {
  const allDefaultSets = Object.values(DEFAULT_QUICK_REPLIES_BY_LANG);
  const targetDefaults = DEFAULT_QUICK_REPLIES_BY_LANG[language] || DEFAULT_QUICK_REPLIES_BY_LANG.id;
  const updated = replies.map((reply) => {
    for (const setArr of allDefaultSets) {
      const idx = setArr.indexOf(reply);
      if (idx !== -1 && targetDefaults[idx]) {
        return targetDefaults[idx];
      }
    }
    return reply;
  });
  return Array.from(new Set(updated));
};

export const useAACStore = create<AACState>()(
  persist(
    (set, get) => ({
      hasSeenOnboarding: false,
      role: 'None',
      language: 'id',
      childProfile: null,
      deviceId: null,
      pairingCode: null,
      currentSentence: [],
      speechRate: 1.0,
      volume: 1.0,
      selectedVoice: 'id-female-1',
      speakOnTap: true,
      soundFeedback: true,
      cardSize: 'L',
      textSize: 'A',
      cardSpacing: 10,
      enableCategoryColors: false,
      highContrast: false,
      visualRepliesEnabled: false,
      notificationsEnabled: true,
      holdDuration: 0,
      ignoreRepeat: false,
      releaseToSpeak: false,
      calmButtonEnabled: true,
      hapticFeedbackEnabled: true,
      keepScreenAwake: true,
      vocabLevel: 'custom',
      favoriteWordIds: [],
      routines: DEFAULT_ROUTINES,
      activeRoutineSession: null,
      routineHistory: [],
      
      aboutContent: null,
      customQuickReplies: ['Mama di sini', 'Tunggu sebentar ya', 'Makan dulu yuk'],
      childStatus: { isOnline: false, lastSeen: null, lat: null, lng: null, lastAddress: null },
      localParentName: 'Orang Tua',
      parentBio: null,
      referralCode: null,
      webPaymentActive: false,
      webPaymentLoaded: false,
      premium: INITIAL_PREMIUM(),
      
      setHasSeenOnboarding: (status) => set({ hasSeenOnboarding: status }),
      setRole: (role) => set({ role }),
      setLanguage: (language) => set((state) => ({
        language,
        customQuickReplies: translateDefaultQuickReplies(state.customQuickReplies, language),
      })),
      setChildProfile: (childProfile) => set({ childProfile }),
      setDeviceId: (deviceId) => set({ deviceId }),
      setPairingCode: (pairingCode) => set({ pairingCode }),
      setReferralCode: (referralCode) => set({ referralCode }),
      addToSentence: (word) => set((state) => ({ currentSentence: [...state.currentSentence, word] })),
      removeFromSentence: (index) => set((state) => ({
        currentSentence: state.currentSentence.filter((_, i) => i !== index)
      })),
      clearSentence: () => set({ currentSentence: [] }),
      setSpeechRate: (rate) => set({ speechRate: rate }),
      setVolume: (volume) => set({ volume }),
      setSelectedVoice: (voice) => set({ selectedVoice: voice }),
      setSpeakOnTap: (status) => set({ speakOnTap: status }),
      setSoundFeedback: (status) => set({ soundFeedback: status }),
      setCardSize: (size) => set({ cardSize: size }),
      setTextSize: (size) => set({ textSize: size }),
      setCardSpacing: (spacing) => set({ cardSpacing: spacing }),
      setEnableCategoryColors: (status) => set({ enableCategoryColors: status }),
      setHighContrast: (status) => set({ highContrast: status }),
      setVisualRepliesEnabled: (status) => set({ visualRepliesEnabled: status }),
      setNotificationsEnabled: (status) => set({ notificationsEnabled: status }),
      setHoldDuration: (duration) => set({ holdDuration: duration }),
      setIgnoreRepeat: (status) => set({ ignoreRepeat: status }),
      setReleaseToSpeak: (status) => set({ releaseToSpeak: status }),
      setCalmButtonEnabled: (status) => set({ calmButtonEnabled: status }),
      setHapticFeedbackEnabled: (status) => set({ hapticFeedbackEnabled: status }),
      setKeepScreenAwake: (status) => set({ keepScreenAwake: status }),
      setVocabLevel: (vocabLevel) => set({ vocabLevel }),
      setFavoriteWordIds: (favoriteWordIds) => set({ favoriteWordIds }),
      setRoutines: (routines) => set({ routines }),
      setActiveRoutineSession: (activeRoutineSession) => set({ activeRoutineSession }),
      addRoutineCompletion: (record) => set((state) => ({
        routineHistory: [record, ...(state.routineHistory || [])].slice(0, 100),
      })),
      
      applySettingsPatch: (patch) => {
        const current = get();
        const clean = sanitizeSettingsPatch(patch);
        const changed = diffSettingsPatch(
          current as unknown as Record<string, unknown>,
          clean,
        );
        const applied = changed as SyncedSettingsPatch;
        if (Object.keys(applied).length === 0) return applied;
        set((state) => ({
          ...applied,
          ...(applied.language
            ? {
                customQuickReplies: translateDefaultQuickReplies(
                  state.customQuickReplies,
                  applied.language as AppLanguage,
                ),
              }
            : {}),
          childProfile: state.childProfile
            ? {
                ...state.childProfile,
                settings: { ...(state.childProfile.settings || {}), ...applied },
              }
            : state.childProfile,
        }));
        return applied;
      },

      setAboutContent: (content) => set({ aboutContent: content }),
      addCustomQuickReply: (text) => set((state) => ({ 
        customQuickReplies: [...state.customQuickReplies, text] 
      })),
      removeCustomQuickReply: (text) => set((state) => ({
        customQuickReplies: state.customQuickReplies.filter(reply => reply !== text)
      })),
      setChildStatus: (status) => set((state) => ({ 
        childStatus: { ...state.childStatus, ...status } 
      })),
      setLocalParentName: (name) => set({ localParentName: name }),
      setParentBio: (bio) =>
        set((state) => ({
          parentBio: bio,
          localParentName: bio?.name?.trim() ? bio.name.trim() : state.localParentName,
        })),

      // --- Stealth kill-switch (web_payment_active) ---
      // Shared single source of truth so Paywall / Home banner / Settings row
      // all flip together, and a foreground resume can re-apply the switch
      // live without an app restart. Errors degrade to stealth (false).
      refreshWebPaymentActive: async () => {
        try {
          const settings = await fetchPaywallSettings();
          set({ webPaymentActive: settings.web_payment_active, webPaymentLoaded: true });
        } catch {
          set({ webPaymentActive: false, webPaymentLoaded: true });
        }
      },

      // --- Premium Entitlement ---
      // Child device → evaluates its own subscription row.
      // Parent device → resolves linked child(ren) via family_links first
      // (Combo rule: the child's subscription covers its linked parents).
      refreshEntitlement: async () => {
        const { role, deviceId } = get();
        if (role === 'None' || !deviceId) return; // lifecycle wipes on role change

        try {
          const snapshot = await fetchPremiumEntitlement(deviceId, role);
          // Persist the BOUNDARY row, not the live row: after expiry (no live
          // row) it carries the PAST end date the offline gate needs to judge
          // grace/locked — wiping it would move an expired device to phase
          // 'unknown', which never locks.
          const raw: PersistedPremium = {
            status: snapshot.boundaryRow?.status ?? null,
            planId: snapshot.boundaryRow?.plan_id ?? null,
            trialEndsAt: snapshot.boundaryRow?.trial_ends_at ?? null,
            expiresAt: snapshot.boundaryRow?.expires_at ?? null,
            childGracePeriodDays: snapshot.childGracePeriodDays,
            lastCheckedAt: Date.now(),
          };
          const evaluation = evaluateGate(raw, role);
          set({
            premium: {
              ...raw,
              linkedChildIds: snapshot.linkedChildIds,
              isPremium: evaluation.isPremium,
              gatePhase: evaluation.phase,
              loaded: true,
              lastError: null,
            },
          });
        } catch (e) {
          // Offline or mid-session blip: KEEP the persisted raw boundaries (the
          // offline source of truth) but RE-derive isPremium against now — time
          // passing while offline must move an expired row to locked, never
          // leave a stale "premium" behind.
          set((state) => {
            const evaluation = evaluateGate(state.premium, state.role);
            return {
              premium: {
                ...state.premium,
                isPremium: evaluation.isPremium,
                gatePhase: evaluation.phase,
                loaded: true,
                lastCheckedAt: Date.now(),
                lastError: e instanceof Error ? e.message : String(e),
              },
            };
          });
        }
      },
      // --- Real-time expiry watchdog (tick) ---
      // Local-clock only: re-derives the CURRENT phase from the persisted raw
      // boundaries and writes state ONLY when the phase transitions (e.g.
      // premium → grace/locked the instant a boundary passes). The write
      // flips the `premium` object identity so every gate screen (Parent
      // strict lock, Child grace banner / soft-lock, background-location
      // guard) re-renders on that very tick — no waiting for a refresh, a
      // navigation, or any other render trigger. Idle ticks touch nothing.
      tickPremiumGate: () => {
        const { role, premium } = get();
        if (role === 'None' || !premium.loaded) return;
        const { phase } = evaluateGate(premium, role);
        if (phase === premium.gatePhase) return; // no transition — pure no-op
        set((state) => ({
          premium: {
            ...state.premium,
            gatePhase: phase,
            isPremium: phase === 'premium',
          },
        }));
      },

      resetPremium: () => set({ premium: INITIAL_PREMIUM() }),
    }),
    {
      name: 'aac-storage',
      storage: createJSONStorage(() => AsyncStorage),
      // Persist ONLY the raw entitlement boundaries — derived booleans must
      // never survive a restart, or time spent offline would fool the gate.
      partialize: (state) => {
        const persisted: Partial<AACState> = { ...state };
        // Derived booleans are intentionally omitted — raw boundaries only.
        persisted.premium = {
          status: state.premium.status,
          planId: state.premium.planId,
          trialEndsAt: state.premium.trialEndsAt,
          expiresAt: state.premium.expiresAt,
          childGracePeriodDays: state.premium.childGracePeriodDays,
          lastCheckedAt: state.premium.lastCheckedAt,
        } as unknown as AACState['premium'];
        delete (persisted as Partial<AACState> & { refreshEntitlement?: unknown }).refreshEntitlement;
        delete (persisted as Partial<AACState> & { resetPremium?: unknown }).resetPremium;
        delete (persisted as Partial<AACState> & { tickPremiumGate?: unknown }).tickPremiumGate;
        // Ephemeral kill-switch: never survives a restart (stealth mandate).
        delete (persisted as Partial<AACState> & { webPaymentActive?: unknown }).webPaymentActive;
        delete (persisted as Partial<AACState> & { webPaymentLoaded?: unknown }).webPaymentLoaded;
        delete (persisted as Partial<AACState> & { refreshWebPaymentActive?: unknown }).refreshWebPaymentActive;
        delete (persisted as Partial<AACState> & { applySettingsPatch?: unknown }).applySettingsPatch;
        return persisted;
      },
      // Restore the raw boundaries into a FULL PremiumState and recompute the
      // derived fields against the current time. An offline launch reads this
      // merged state — isPremium here is fresh, not whatever was stored.
      merge: (persisted: any, current: AACState): AACState => {
        const merged: AACState = { ...current, ...persisted };
        const raw = (persisted?.premium ?? {}) as Partial<PersistedPremium>;
        const premium: PremiumState = {
          isPremium: false,
          gatePhase: null,
          loaded: false,
          status: raw.status ?? null,
          planId: raw.planId ?? null,
          trialEndsAt: raw.trialEndsAt ?? null,
          expiresAt: raw.expiresAt ?? null,
          childGracePeriodDays:
            typeof raw.childGracePeriodDays === 'number'
              ? raw.childGracePeriodDays
              : DEFAULT_CHILD_GRACE_DAYS,
          linkedChildIds: [],
          lastCheckedAt: raw.lastCheckedAt ?? null,
          lastError: null,
        };
        // Boundaries restored from storage count as known data.
        premium.loaded = premium.lastCheckedAt !== null || premium.status !== null;
        const evaluation = evaluateAccess(premium, merged.role ?? 'None', Date.now());
        premium.gatePhase = evaluation.phase;
        premium.isPremium = evaluation.isPremium;
        merged.premium = premium;
        return merged;
      },
    }
  )
);

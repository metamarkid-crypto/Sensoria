/**
 * settingsMirror — the pure half of the Parent ⇄ Child settings mirror.
 *
 * Deliberately dependency-free (no store, no Supabase, no React Native): this
 * is the validation gate that every settings payload must pass — locally typed
 * by a screen, broadcast from the peer device, replayed from the offline
 * outbox, or read back from `child_profiles.settings`. Keeping it pure means
 * the rules can be executed/tested in plain Node, and the store stays the only
 * place that owns state.
 *
 * Rules
 *   • Only the mirrored keys below survive; anything else is dropped, so a
 *     stale/foreign blob can never leak into unrelated store state.
 *   • Enums (`cardSize`, `textSize`) accept only their documented values.
 *   • Ranges (`cardSpacing`, `speechRate`, `volume`, `holdDuration`) are
 *     clamped to the same bounds the sliders expose — a corrupt payload can
 *     never put speech rate at 50× or volume at 12.
 *   • Booleans must actually be booleans (a string "true" is rejected);
 *     `selectedVoice` must be a non-empty string.
 *   • null/undefined mean "not provided" and are ignored, never written.
 */

export const SYNCED_SETTING_KEYS = [
  'cardSize',
  'textSize',
  'cardSpacing',
  'enableCategoryColors',
  'highContrast',
  'visualRepliesEnabled',
  'notificationsEnabled',
  'speechRate',
  'volume',
  'selectedVoice',
  'speakOnTap',
  'soundFeedback',
  'holdDuration',
  'ignoreRepeat',
  'releaseToSpeak',
  'calmButtonEnabled',
  'hapticFeedbackEnabled',
  'keepScreenAwake',
  'language',
  'vocabLevel',
  'favoriteWordIds',
  'routines',
  'activeRoutineSession',
  'routineHistory',
] as const;

export type SyncedSettingKey = (typeof SYNCED_SETTING_KEYS)[number];
export type SettingValue = string | number | boolean | string[] | object | object[] | null;
export type SettingsRecord = Partial<Record<SyncedSettingKey, SettingValue>>;

const ENUM_VALUES: Partial<Record<SyncedSettingKey, readonly string[]>> = {
  cardSize: ['S', 'M', 'L', 'XL'],
  textSize: ['A-', 'A', 'A+'],
  language: ['id', 'en', 'zh', 'ms'],
  vocabLevel: ['basic', 'moderate', 'custom', 'all'],
};

const NUMBER_RANGES: Partial<Record<SyncedSettingKey, readonly [number, number]>> = {
  cardSpacing: [0, 40],
  speechRate: [0.4, 1.6],
  volume: [0, 1],
  holdDuration: [0, 2],
};

const BOOLEAN_KEYS: readonly SyncedSettingKey[] = [
  'enableCategoryColors',
  'highContrast',
  'visualRepliesEnabled',
  'notificationsEnabled',
  'speakOnTap',
  'soundFeedback',
  'ignoreRepeat',
  'releaseToSpeak',
  'calmButtonEnabled',
  'hapticFeedbackEnabled',
  'keepScreenAwake',
];

const STRING_KEYS: readonly SyncedSettingKey[] = ['selectedVoice'];
const STRING_ARRAY_KEYS: readonly SyncedSettingKey[] = ['favoriteWordIds'];

/** Coerce one raw value against the rules for `key`; undefined = reject. */
function coerce(key: SyncedSettingKey, value: unknown): SettingValue | undefined {
  // activeRoutineSession explicitly allows `null` (means no routine currently running).
  if (key === 'activeRoutineSession') {
    if (value === null) return null;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const obj = value as Record<string, unknown>;
    if (typeof obj.routineId !== 'string' || !obj.routineId) return undefined;
    const completed = Array.isArray(obj.completedStepIds)
      ? obj.completedStepIds.filter((s): s is string => typeof s === 'string' && s.length > 0)
      : [];
    const startedAt = typeof obj.startedAt === 'number' && Number.isFinite(obj.startedAt)
      ? obj.startedAt
      : Date.now();
    return { routineId: obj.routineId, completedStepIds: completed, startedAt };
  }

  if (key === 'routines') {
    if (!Array.isArray(value) || value.length > 50) return undefined;
    const valid = value.filter(
      (r) =>
        r &&
        typeof r === 'object' &&
        typeof (r as any).id === 'string' &&
        typeof (r as any).title_id === 'string' &&
        Array.isArray((r as any).steps),
    ) as Record<string, unknown>[];
    return valid;
  }

  if (key === 'routineHistory') {
    if (!Array.isArray(value)) return undefined;
    const valid = value
      .filter(
        (r) =>
          r &&
          typeof r === 'object' &&
          typeof (r as any).id === 'string' &&
          typeof (r as any).routineId === 'string' &&
          typeof (r as any).routineTitle === 'string' &&
          typeof (r as any).completedAt === 'number' &&
          Number.isFinite((r as any).completedAt) &&
          typeof (r as any).totalSteps === 'number',
      )
      .slice(-50) as Record<string, unknown>[];
    return valid;
  }

  if (value === undefined || value === null) return undefined;

  const allowed = ENUM_VALUES[key];
  if (allowed) {
    return typeof value === 'string' && allowed.includes(value) ? value : undefined;
  }

  const range = NUMBER_RANGES[key];
  if (range) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    if (value < range[0] || value > range[1]) return undefined;
    return value;
  }

  if (BOOLEAN_KEYS.includes(key)) {
    return typeof value === 'boolean' ? value : undefined;
  }

  if (STRING_KEYS.includes(key)) {
    return typeof value === 'string' && value.length > 0 && value.length <= 64
      ? value
      : undefined;
  }

  if (STRING_ARRAY_KEYS.includes(key)) {
    if (!Array.isArray(value) || value.length > 500) return undefined;
    const cleaned: string[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      if (typeof item === 'string' && item.length > 0 && item.length <= 80 && !seen.has(item)) {
        seen.add(item);
        cleaned.push(item);
      }
    }
    return cleaned;
  }

  return undefined;
}

/**
 * Validate an untrusted settings payload into the mirrored subset.
 * Unknown keys, wrong types and out-of-range values are silently dropped —
 * never coerced — so a partially corrupt blob still applies its valid fields.
 */
export function sanitizeSettingsPatch(raw: unknown): SettingsRecord {
  const clean: SettingsRecord = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return clean;

  const source = raw as Record<string, unknown>;
  for (const key of SYNCED_SETTING_KEYS) {
    const value = coerce(key, source[key]);
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Keep only the keys whose value actually differs from `current` — the diff
 * that decides whether a state write (and a re-render) is needed at all.
 */
export function diffSettingsPatch(
  current: Record<string, unknown>,
  patch: SettingsRecord,
): SettingsRecord {
  const changed: SettingsRecord = {};
  for (const key of SYNCED_SETTING_KEYS) {
    if (!(key in patch)) continue;
    if (valuesEqual(patch[key], current[key])) continue;
    changed[key] = patch[key];
  }
  return changed;
}

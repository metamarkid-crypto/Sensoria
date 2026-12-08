/**
 * childProfileHelpers — Single Source of Truth (SSOT) for ChildProfile & Gender normalization.
 *
 * Eliminates inconsistent gender reads across PairingBottomSheet, RoleSelectionScreen,
 * UserProfileScreen, ParentHomeScreen, ChildAACScreen, and OnboardingScreen.
 */
import type {
  AppLanguage,
  ChildClinicalProfile,
  ChildCommunicationProfile,
  ChildProfile,
} from '../store/useAACStore';

const VALID_COMM_PROFILES = new Set<string>([
  'non_verbal',
  'minimally_verbal',
  'speech_delay',
  'autism_aac',
  'other',
]);

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function normalizeCommunicationProfile(
  raw?: unknown,
): ChildCommunicationProfile | undefined {
  if (typeof raw === 'string' && VALID_COMM_PROFILES.has(raw)) {
    return raw as ChildCommunicationProfile;
  }
  return undefined;
}

export function normalizeBirthDate(raw?: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  const match = ISO_DATE_RE.exec(trimmed);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return undefined;
  }
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return undefined;
  }
  return trimmed;
}

/**
 * Compute exact chronological age (years + months) from an ISO `YYYY-MM-DD` birth date.
 * Returns null if birthDate is missing, invalid, or in the future.
 */
export function computeChronologicalAge(
  birthDate?: string | null,
  lang: AppLanguage = 'id',
  now: Date = new Date(),
): string | null {
  const valid = normalizeBirthDate(birthDate);
  if (!valid) return null;
  const [y, m, d] = valid.split('-').map(Number);

  let years = now.getFullYear() - y;
  let months = now.getMonth() + 1 - m;
  if (now.getDate() < d) {
    months -= 1;
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  if (years < 0) return null;

  if (lang === 'en') {
    if (years === 0) return `${months} mo${months === 1 ? '' : 's'}`;
    return months > 0
      ? `${years} yr${years === 1 ? '' : 's'} ${months} mo${months === 1 ? '' : 's'}`
      : `${years} yr${years === 1 ? '' : 's'}`;
  }
  if (lang === 'zh') {
    if (years === 0) return `${months}个月`;
    return months > 0 ? `${years}岁${months}个月` : `${years}岁`;
  }
  // Indonesian & Malay
  if (years === 0) return `${months} bulan`;
  return months > 0 ? `${years} tahun ${months} bulan` : `${years} tahun`;
}

/**
 * Format ISO `YYYY-MM-DD` into human-friendly `DD/MM/YYYY`.
 */
export function formatBirthDateDisplay(birthDate?: string | null): string | null {
  const valid = normalizeBirthDate(birthDate);
  if (!valid) return null;
  const [y, m, d] = valid.split('-');
  return `${d}/${m}/${y}`;
}

/**
 * Normalize any raw gender representation ('Boy', 'boy', 'Girl', 'girl', etc.)
 * from `childProfile.gender` or legacy JSONB `settings.childProfileGender` /
 * `settings.childVoiceGender` into canonical `'Boy' | 'Girl'`.
 */
export function normalizeChildGender(
  rawGender?: unknown,
  settings?: Record<string, any> | null,
  fallback: 'Boy' | 'Girl' = 'Boy',
): 'Boy' | 'Girl' {
  const candidate =
    rawGender ??
    settings?.childProfileGender ??
    settings?.childVoiceGender;

  if (typeof candidate === 'string') {
    const lower = candidate.trim().toLowerCase();
    if (lower === 'girl' || lower === 'female' || lower === 'perempuan') return 'Girl';
    if (lower === 'boy' || lower === 'male' || lower === 'laki-laki') return 'Boy';
  }
  return fallback;
}

/**
 * Build a clean, canonical ChildProfile object from a raw Supabase `child_profiles` row
 * merged over an optional existing local profile. Ensures `fullName`, `full_name`,
 * `nickname`, `device_id`, `gender`, clinical profile fields, and `settings` stay consistent.
 */
export function buildChildProfileFromRow(
  row: {
    device_id?: string | null;
    full_name?: string | null;
    fullName?: string | null;
    nickname?: string | null;
    gender?: unknown;
    birthDate?: string;
    communicationProfile?: ChildCommunicationProfile;
    therapistOrSchool?: string;
    therapyNotes?: string;
    settings?: Record<string, any> | null;
  },
  existing?: ChildProfile,
  explicitDeviceId?: string | null,
): NonNullable<ChildProfile> {
  const mergedSettings = {
    ...(existing?.settings ?? {}),
    ...(row.settings ?? {}),
  };
  const gender = normalizeChildGender(
    row.gender,
    mergedSettings,
    existing?.gender ?? 'Boy',
  );
  mergedSettings.childProfileGender = gender;

  const rawClinical: ChildClinicalProfile = {
    ...(existing?.settings?.clinicalProfile ?? {}),
    ...(row.settings?.clinicalProfile ?? {}),
  };

  const birthDate = normalizeBirthDate(
    row.birthDate ?? rawClinical.birthDate ?? existing?.birthDate,
  );
  const communicationProfile = normalizeCommunicationProfile(
    row.communicationProfile ??
      rawClinical.communicationProfile ??
      existing?.communicationProfile,
  );
  const therapistOrSchool =
    (typeof row.therapistOrSchool === 'string'
      ? row.therapistOrSchool
      : typeof rawClinical.therapistOrSchool === 'string'
        ? rawClinical.therapistOrSchool
        : existing?.therapistOrSchool) || undefined;
  const therapyNotes =
    (typeof row.therapyNotes === 'string'
      ? row.therapyNotes
      : typeof rawClinical.therapyNotes === 'string'
        ? rawClinical.therapyNotes
        : existing?.therapyNotes) || undefined;

  if (birthDate || communicationProfile || therapistOrSchool || therapyNotes) {
    mergedSettings.clinicalProfile = {
      ...(birthDate ? { birthDate } : {}),
      ...(communicationProfile ? { communicationProfile } : {}),
      ...(therapistOrSchool ? { therapistOrSchool } : {}),
      ...(therapyNotes ? { therapyNotes } : {}),
    };
  }

  const fullName =
    row.full_name ??
    row.fullName ??
    existing?.fullName ??
    existing?.full_name ??
    '';
  const nickname = row.nickname ?? existing?.nickname ?? '';
  const deviceId =
    explicitDeviceId ?? row.device_id ?? existing?.device_id ?? undefined;

  return {
    ...existing,
    device_id: deviceId,
    full_name: fullName,
    fullName: fullName,
    nickname,
    gender,
    birthDate,
    communicationProfile,
    therapistOrSchool,
    therapyNotes,
    settings: mergedSettings,
  };
}

/**
 * Resolve display full name of a child profile with fallback.
 */
export function getChildDisplayName(
  profile: ChildProfile,
  fallback: string,
): string {
  return (
    profile?.fullName ||
    profile?.full_name ||
    profile?.nickname ||
    fallback
  );
}

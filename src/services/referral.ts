import { NativeModules, Platform } from 'react-native';
import * as Linking from 'expo-linking';
import { supabase } from './db/supabase';

const CODE_CLEAN_RE = /^[A-Z0-9_-]{2,40}$/;

/**
 * Normalize & validate an affiliate / agent referral code.
 * Returns uppercase code or null when invalid.
 */
export function normalizeReferralCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  return CODE_CLEAN_RE.test(clean) ? clean : null;
}

/**
 * Extract referral code from:
 *   - sensoria://ref?code=KODE
 *   - sensoria://affiliate?ref=KODE
 *   - https://aacsensoria.id/affiliate/?ref=KODE
 *   - https://aacsensoria.id/r/KODE
 *   - Raw Play Install Referrer string: "ref=KODE" or "utm_source=...&ref=KODE"
 */
export function extractReferralCodeFromInput(input: string | null | undefined): string | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  // 1) Try URL / deep link parsing via Expo Linking
  if (trimmed.includes('://') || trimmed.startsWith('http')) {
    try {
      const parsed = Linking.parse(trimmed);
      const qp = parsed.queryParams ?? {};
      const candidate =
        qp.code ?? qp.ref ?? qp.referral ?? qp.agent ?? null;
      const normalized = normalizeReferralCode(
        Array.isArray(candidate) ? candidate[0] : candidate,
      );
      if (normalized) return normalized;

      // Support short path: /r/<CODE> or /affiliate/<CODE>
      const pathStr = String(parsed.path ?? '').replace(/^\/+|\/+$/g, '');
      const segments = pathStr.split('/').filter(Boolean);
      if (
        segments.length >= 2 &&
        (segments[0].toLowerCase() === 'r' || segments[0].toLowerCase() === 'affiliate')
      ) {
        const fromPath = normalizeReferralCode(segments[1]);
        if (fromPath) return fromPath;
      }
    } catch {
      /* fall through to query string parser */
    }
  }

  // 2) Try Play Install Referrer key=value string ("ref=KODE&utm_medium=affiliate")
  try {
    const decoded = decodeURIComponent(trimmed);
    const params = new URLSearchParams(decoded.includes('?') ? decoded.split('?')[1] : decoded);
    const candidate =
      params.get('ref') ?? params.get('code') ?? params.get('referral') ?? params.get('agent');
    const normalized = normalizeReferralCode(candidate);
    if (normalized) return normalized;
  } catch {
    /* ignore malformed query */
  }

  return null;
}

/**
 * Read Play Store Install Referrer (Android only, safe no-op in dev/Expo Go).
 */
export async function readPlayInstallReferrerCode(): Promise<string | null> {
  if (Platform.OS !== 'android') return null;
  try {
    const mod = NativeModules?.PlayInstallReferrer;
    if (!mod || typeof mod.getReferrerAsync !== 'function') return null;
    const raw: string | null = await mod.getReferrerAsync();
    return extractReferralCodeFromInput(raw);
  } catch {
    return null;
  }
}

/**
 * Persist referral attribution on the device row in Supabase (first-touch,
 * non-blocking). Uses `record_device_referral` SECURITY DEFINER RPC.
 */
export async function syncDeviceReferralToCloud(
  deviceId: string | null | undefined,
  code: string | null | undefined,
): Promise<void> {
  const clean = normalizeReferralCode(code);
  if (!deviceId || !clean) return;
  try {
    await supabase.rpc('record_device_referral', {
      p_device_id: deviceId,
      p_code: clean,
    });
  } catch {
    /* non-fatal — referralCode remains persisted in Zustand & passed at checkout */
  }
}

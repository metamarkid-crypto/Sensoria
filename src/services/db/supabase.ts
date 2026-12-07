import 'react-native-url-polyfill/auto';
import { createClient } from '@supabase/supabase-js';
import { AACWord } from '../../store/useAACStore';
// Static import is Metro-safe (dynamic import() can break in RN bundles).
// No circularity: sqlite.ts never imports this module.
import {
  getPendingMessages,
  deletePendingMessage,
  getCloudOps,
  deleteCloudOp,
  bumpCloudOpAttempts,
  MAX_OUTBOX_ATTEMPTS,
  queueCloudOp,
} from './sqlite';
import {
  uploadCustomCardImage,
  deleteRemoteCustomCardImage,
  persistLocalCardImage,
} from '../media/customCardMedia';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL || '';
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '';

/** True when BOTH public env vars actually made it into this build. */
export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

/**
 * OFFLINE-FIRST GUARD — the "cannot open at all" crash fix.
 *
 * supabase-js v2 (≥2.11x) throws SYNCHRONOUSLY inside createClient when the
 * URL/key is empty ("supabaseUrl is required."). This module sits in the app's
 * import graph, so an unconfigured build used to crash BEFORE the first
 * paint: white screen / force-close with nothing in the UI explaining why
 * (Sentry's ErrorBoundary only covers RENDER errors — module imports run
 * before React ever mounts).
 *
 * The app is explicitly offline-first ("Compassionate Child" mandate): every
 * cloud consumer here degrades gracefully (`if (!supabaseUrl || !supabaseAnonKey)
 * return …`), so an unconfigured build constructs the client against a
 * placeholder URL instead of throwing. Queries then simply fail (handled by
 * the callers) and realtime channels never connect — SQLite stays the source
 * of truth and the app OPENS, offline, exactly like any other
 * unconfigured-but-functional state.
 */
export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey)
  : createClient('https://offline.supabase.invalid', 'public-anon-key-placeholder');

if (!isSupabaseConfigured) {
  // LOUD diagnostic (same doctrine as paywall.ts): an unconfigured build must
  // be visible in logs (adb logcat / Metro console), never silent.
  console.warn(
    '[Supabase] EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY kosong di build ini.\n' +
      'Aplikasi berjalan MODO OFFLINE PENUH (SQLite): pairing, entitlement, dan realtime cloud dinonaktifkan.\n' +
      'Perbaiki dengan men-set kedua env di GitHub Secrets (build CI) atau .env (build lokal), lalu build ulang APK.',
  );
}

/**
 * Mengirim pesan AAC ke Supabase (Sekaligus Insert ke tabel messages dan Broadcast Realtime).
 * Returns true when the row is stored (callers may queue it locally otherwise).
 */
export const sendAACMessage = async (channelId: string, payload: any): Promise<boolean> => {
  if (!supabaseUrl || !supabaseAnonKey) {
    console.warn('Supabase not configured. Message sending skipped.');
    return false;
  }
  
  // Eksekusi Insert ke tabel messages agar tersimpan permanen.
  // Never throws: any transport-level rejection (old fetch semantics, dead
  // socket) resolves to `false` so callers reliably reach the outbox queue.
  try {
    const { error } = await supabase.from('messages').insert({
      channel_id: channelId,
      sender_role: payload.sender,
      sender_name: payload.senderName || payload.sender,
      text_content: payload.text,
      timestamp: payload.timestamp,
      location_lat: payload.location?.latitude || null,
      location_lng: payload.location?.longitude || null,
    });

    if (error) {
      console.error('Gagal menyimpan pesan ke database:', error);
      return false;
    }
    return true;
  } catch (e) {
    console.error('Pengiriman pesan gagal (transport):', e);
    return false;
  }
};

// ── OUTBOX FLUSHER (offline-first messaging) ────────────────────────────────
// Messages whose cloud insert failed (airplane mode, dead socket) live in the
// SQLite outbox; this routine drains it FIFO. Every attempt is idempotent on
// the transport level: `timestamp` mirrors PostgREST's unique constraint, so
// a 409 (row already there — insert landed but the response was lost) counts
// as SUCCESS, never as a permanent failure that would duplicate or wedge.
let isFlushingOutbox = false;

export const flushPendingMessages = async (): Promise<number> => {
  if (!supabaseUrl || !supabaseAnonKey || isFlushingOutbox) return 0;
  isFlushingOutbox = true;
  let sent = 0;
  try {
    const pending = await getPendingMessages();
    for (const row of pending) {
      const { error } = await supabase.from('messages').insert({
        channel_id: row.channel_id,
        sender_role: row.sender_role,
        sender_name: row.sender_name ?? row.sender_role,
        text_content: row.text_content,
        timestamp: row.timestamp,
        location_lat: row.location_lat,
        location_lng: row.location_lng,
      });
      if (error) {
        if (error.code === '23505') {
          // Already stored (insert reached the DB earlier, ack lost) — done.
          await deletePendingMessage(row.id);
          sent++;
          continue;
        }
        console.warn('[Outbox] flush stopped (still offline?):', error.message);
        break; // FIFO — stop at the first failure, retry later
      }
      await deletePendingMessage(row.id);
      sent++;
    }
  } catch (e) {
    console.warn('[Outbox] flush error:', e);
  } finally {
    isFlushingOutbox = false;
  }
  return sent;
};

// ── GENERIC CLOUD OUTBOX FLUSHER (all non-message write-paths) ──────────────
// Replay strategies per op key:
//   plain   → re-run the identical insert/upsert (idempotent by PK)
//   merge   → re-fetch remote settings and merge the queued PARTIAL over it,
//             so a replayed offline edit can never clobber newer cloud fields
//   drop    → never replayed (stale-by-nature data, e.g. presence last_seen)
const replayCloudOp = async (op: string, payload: any): Promise<'done' | 'retry' | 'drop'> => {
  switch (op) {
    case 'locations.insert': {
      const { error } = await supabase.from('locations').insert(payload);
      return error ? 'retry' : 'done';
    }
    case 'custom_words.upsert': {
      const nextPayload = { ...payload };
      if (
        typeof nextPayload.image_url === 'string' &&
        nextPayload.image_url.startsWith('file://') &&
        nextPayload.child_device_id &&
        nextPayload.id
      ) {
        const uploadedUrl = await uploadCustomCardImage(
          nextPayload.image_url,
          nextPayload.child_device_id,
          nextPayload.id,
        );
        if (!uploadedUrl) return 'retry';
        nextPayload.image_url = uploadedUrl;
      }
      const { error } = await supabase.from('custom_words').upsert(nextPayload, { onConflict: 'id' });
      if (error) return 'retry';
      if (nextPayload.child_device_id) {
        void publishCustomWordsChanged(nextPayload.child_device_id);
      }
      return 'done';
    }
    case 'custom_words.delete': {
      let query = supabase.from('custom_words').delete().eq('id', payload.id);
      if (payload.child_device_id) {
        query = query.eq('child_device_id', payload.child_device_id);
      }
      const { error } = await query;
      if (error?.code === '42501') return 'drop';
      if (error) return 'retry';
      if (payload.child_device_id) {
        void deleteRemoteCustomCardImage(payload.child_device_id, payload.id);
        void publishCustomWordsChanged(payload.child_device_id);
      }
      return 'done';
    }
    case 'subscriptions.ensure_trial': {
      if (!payload?.child_device_id) return 'drop';
      const { data: existing, error: selErr } = await supabase
        .from('subscriptions')
        .select('id')
        .eq('child_device_id', payload.child_device_id)
        .maybeSingle();
      if (selErr) return 'retry';
      if (existing) return 'done';
      const { error } = await supabase.from('subscriptions').insert({
        child_device_id: payload.child_device_id,
        plan_id: null,
        status: 'trial',
        starts_at: payload.starts_at,
        trial_ends_at: payload.trial_ends_at,
        expires_at: payload.expires_at,
      });
      return error ? 'retry' : 'done';
    }
    case 'devices.upsert': {
      const { error } = await supabase.from('devices').upsert(payload);
      return error ? 'retry' : 'done';
    }
    case 'child_profiles.upsert': {
      const { error } = await supabase.from('child_profiles').upsert(payload);
      return error ? 'retry' : 'done';
    }
    case 'child_devices.upsert': {
      if (!payload?.parent_device_id || !payload?.parent_name) return 'done';
      const { error } = await supabase.rpc('upsert_parent_bio', {
        p_device_id: payload.parent_device_id,
        p_name: payload.parent_name,
        p_phone: payload.parent_phone || null,
      });
      return error ? 'retry' : 'done';
    }
    case 'child_profiles.settings': {
      // Remote-merge: the queued payload holds ONLY the fields this device
      // edited. Re-fetching first means a settings change made from another
      // device while we were offline survives the replay.
      const { data: current, error: fetchErr } = await supabase
        .from('child_profiles')
        .select('settings')
        .eq('device_id', payload.device_id)
        .maybeSingle();
      if (fetchErr) return 'retry';
      if (!current) return 'retry'; // profile row not created yet — wait for the self-healing profile upsert
      const merged = { ...((current.settings as any) ?? {}), ...(payload.settings ?? {}) };
      const { error } = await supabase
        .from('child_profiles')
        .update({ settings: merged })
        .eq('device_id', payload.device_id);
      return error ? 'retry' : 'done';
    }
    case 'devices.presence':
      // last_seen/coords are stale the moment they were queued — replaying
      // would LIE about the child's presence. Presence self-corrects on the
      // next tracker write instead.
      return 'drop';
    default:
      // Unknown op (older build's queue) — poison guard.
      return 'drop';
  }
};

let isFlushingCloudOps = false;

export const flushCloudOps = async (): Promise<number> => {
  if (!supabaseUrl || !supabaseAnonKey || isFlushingCloudOps) return 0;
  isFlushingCloudOps = true;
  let done = 0;
  try {
    const ops = await getCloudOps();
    for (const row of ops) {
      let payload: any;
      try {
        payload = JSON.parse(row.payload);
      } catch {
        await deleteCloudOp(row.id); // unparseable — poison guard
        continue;
      }
      const verdict = await replayCloudOp(row.op, payload);
      if (verdict === 'done' || verdict === 'drop') {
        await deleteCloudOp(row.id);
        if (verdict === 'done') done++;
      } else {
        const attempts = await bumpCloudOpAttempts(row.id);
        if (attempts >= MAX_OUTBOX_ATTEMPTS) {
          // Poison pill: a persistent failure (RLS misconfig, schema drift) is
          // dropped so it can never wedge the FIFO and starve the ops behind it.
          console.warn(`[CloudOutbox] op '${row.op}' dropped after ${attempts} attempts`);
          await deleteCloudOp(row.id);
        } else {
          break; // FIFO: stop at the first still-offline op, resume next trigger
        }
      }
    }
  } catch (e) {
    console.warn('[CloudOutbox] flush error:', e);
  } finally {
    isFlushingCloudOps = false;
  }
  return done;
};

const customWordsChannelName = (childDeviceId: string) => `custom_words:${childDeviceId}`;

/**
 * Notify the paired Parent/Child device immediately when custom cards change.
 */
export const publishCustomWordsChanged = async (childDeviceId: string | null): Promise<void> => {
  if (!isSupabaseConfigured || !childDeviceId) return;
  try {
    const ch = supabase.channel(customWordsChannelName(childDeviceId));
    await ch.httpSend('custom-words-changed', { ts: Date.now() });
    void supabase.removeChannel(ch);
  } catch {
    /* non-fatal — reconnect fetch handles missed broadcasts */
  }
};

/**
 * Listen for remote custom card additions/edits/deletions from the paired device.
 */
export const subscribeToCustomWordsChanges = (
  childDeviceId: string | null,
  onChange: () => void,
): (() => void) => {
  if (!isSupabaseConfigured || !childDeviceId) return () => {};
  const ch = supabase
    .channel(customWordsChannelName(childDeviceId))
    .on('broadcast', { event: 'custom-words-changed' }, () => {
      onChange();
    })
    .subscribe();
  return () => {
    void supabase.removeChannel(ch);
  };
};

/**
 * Cloud backup & cross-device sync for a custom card (fire-and-forget — UI never blocks).
 * Uploads local `file://` photos to VPS HTTPS storage first so the paired device can
 * download & cache them offline. If offline, queues in `cloud_outbox` for automatic replay.
 */
export const syncCustomWordToCloud = async (
  word: AACWord,
  deviceId: string | null
): Promise<void> => {
  if (!supabaseUrl || !supabaseAnonKey) {
    console.warn('Supabase not configured. Custom card cloud sync skipped.');
    return;
  }
  if (!deviceId) return; // unlinked device — SQLite alone is the source of truth

  let imageUrlForCloud: string | null = word.imageUrl ?? null;
  if (imageUrlForCloud && imageUrlForCloud.startsWith('file://')) {
    const uploadedUrl = await uploadCustomCardImage(imageUrlForCloud, deviceId, word.id);
    if (!uploadedUrl) {
      await queueCloudOp('custom_words.upsert', {
        id: word.id,
        child_device_id: deviceId,
        word_id: word.word_id,
        word_en: word.word_en ?? null,
        word_zh: word.word_zh,
        word_ms: word.word_ms ?? null,
        image_url: imageUrlForCloud,
        category_id: word.categoryId,
        is_favorite: word.isFavorite ? 1 : 0,
      });
      return;
    }
    imageUrlForCloud = uploadedUrl;
  }

  const payload = {
    id: word.id,
    child_device_id: deviceId,
    word_id: word.word_id,
    word_en: word.word_en ?? null,
    word_zh: word.word_zh,
    word_ms: word.word_ms ?? null,
    image_url: imageUrlForCloud,
    category_id: word.categoryId,
    is_favorite: word.isFavorite ? 1 : 0,
  };
  const { error } = await supabase.from('custom_words').upsert(
    payload,
    { onConflict: 'id' }
  );

  if (error) {
    console.error('[CustomWords] cloud sync failed (queued for replay):', error);
    await queueCloudOp('custom_words.upsert', payload);
  } else {
    void publishCustomWordsChanged(deviceId);
  }
};

/**
 * Pull custom cards for `childDeviceId` from Supabase `custom_words`.
 * Returns `null` on offline/transport error so callers never wipe local rows.
 */
export const fetchCloudCustomWords = async (
  childDeviceId: string | null,
): Promise<AACWord[] | null> => {
  if (!isSupabaseConfigured || !childDeviceId) return null;
  try {
    const { data, error } = await supabase
      .from('custom_words')
      .select('id, word_id, word_en, word_zh, word_ms, image_url, category_id, is_favorite')
      .eq('child_device_id', childDeviceId);
    if (error || !data) return null;
    return data.map((row: any) => ({
      id: String(row.id),
      word_id: String(row.word_id || ''),
      word_en: row.word_en || undefined,
      word_zh: String(row.word_zh || row.word_id || ''),
      word_ms: row.word_ms || undefined,
      imageUrl: String(row.image_url || ''),
      categoryId: String(row.category_id || 'noun'),
      isCustom: true,
      isFavorite: Boolean(row.is_favorite),
    }));
  } catch {
    return null;
  }
};

/**
 * Remove a USER-ADDED card from the cloud copy (mirror of
 * syncCustomWordToCloud). Fire-and-forget from the UI: when the device is
 * offline the delete is parked in the cloud outbox and replayed later, so a
 * card deleted on the child device is not resurrected by the next backup dump.
 */
export const deleteCustomWordFromCloud = async (
  wordId: string,
  deviceId: string | null,
): Promise<void> => {
  if (!supabaseUrl || !supabaseAnonKey) return;
  if (!deviceId) return; // unlinked device — SQLite alone is the source of truth

  const { error } = await supabase
    .from('custom_words')
    .delete()
    .eq('id', wordId)
    .eq('child_device_id', deviceId);

  if (error) {
    console.warn('[CustomWords] cloud delete failed (queued for replay):', error.message);
    await queueCloudOp('custom_words.delete', { id: wordId, child_device_id: deviceId });
  } else {
    void deleteRemoteCustomCardImage(deviceId, wordId);
    void publishCustomWordsChanged(deviceId);
  }

  // A card added OFFLINE sits in the outbox as `custom_words.upsert`. Without
  // this purge, the flusher would recreate the row in the cloud right after
  // the local delete succeeded (local stays clean, but the backup copy would
  // reappear on a reinstall). Queued DELETEs are left alone.
  try {
    const ops = await getCloudOps();
    for (const row of ops) {
      if (row.op !== 'custom_words.upsert') continue;
      let queued: any;
      try {
        queued = JSON.parse(row.payload);
      } catch {
        continue;
      }
      if (queued?.id === wordId) await deleteCloudOp(row.id);
    }
  } catch {
    // Outbox unavailable — the delete replay above is still correct ordering-
    // wise for the common case; never fail the user action over this.
  }
};

let legacyMigrationInFlight = false;

/**
 * Silent, idempotent background migration for custom cards created BEFORE the
 * VPS image sync update. For any local `isCustom` card missing in Supabase or
 * still storing a local `file://` path in `custom_words.image_url`:
 *   1. Compresses & persists the photo to 512px JPEG (~20-55 KB).
 *   2. Uploads to VPS HTTPS storage & updates `custom_words`.
 *   3. Updates local SQLite `imageUrl` via callback & notifies the Parent device.
 * Completely offline-safe (no-op when unreachable; resumes next launch).
 */
export const migrateLegacyCustomCardsToCloud = async (
  childDeviceId: string | null,
  localCustomWords: AACWord[],
  onLocalImageUpdated?: (wordId: string, permanentUri: string) => Promise<void>,
): Promise<number> => {
  if (!isSupabaseConfigured || !childDeviceId || localCustomWords.length === 0) return 0;
  if (legacyMigrationInFlight) return 0;
  legacyMigrationInFlight = true;
  let migrated = 0;
  try {
    const remoteRows = await fetchCloudCustomWords(childDeviceId);
    if (remoteRows === null) return 0; // offline — retry next session

    const remoteById = new Map(remoteRows.map((r) => [r.id, r]));

    for (const w of localCustomWords) {
      if (!w.isCustom) continue;
      const remote = remoteById.get(w.id);
      const remoteHasHttps = Boolean(remote?.imageUrl && /^https?:\/\//i.test(remote.imageUrl));
      if (remote && remoteHasHttps) continue; // already migrated

      let nextUri = w.imageUrl || '';
      if (nextUri.startsWith('file://')) {
        const compressedUri = await persistLocalCardImage(nextUri, w.id);
        if (compressedUri && compressedUri !== nextUri) {
          nextUri = compressedUri;
          if (onLocalImageUpdated) {
            await onLocalImageUpdated(w.id, nextUri);
          }
        }
      }

      await syncCustomWordToCloud({ ...w, imageUrl: nextUri }, childDeviceId);
      migrated += 1;
      // Gentle pacing so UI & network stay smooth even with dozens of old cards.
      await new Promise((r) => setTimeout(r, 200));
    }
  } catch {
    /* non-fatal — resumes next session */
  } finally {
    legacyMigrationInFlight = false;
  }
  return migrated;
};

/**
 * Mendengarkan pesan baru secara realtime menggunakan Realtime Postgres Changes
 */
export const subscribeToAACMessages = (
  channelId: string,
  onMessageReceived: (payload: any) => void,
  /**
   * Pemisah topik opsional. `supabase.channel(topic)` mengembalikan channel
   * yang SUDAH ADA untuk topik yang sama, dan `removeChannel` milik pemilik
   * pertama ikut mematikan listener kedua. Pemanggil app-level (notifikasi)
   * memakai suffix agar tidak berbagi topik dengan layar chat.
   */
  topicSuffix?: string,
) => {
  const channel = supabase.channel(
    `public:messages:channel_id=eq.${channelId}${topicSuffix ? `:${topicSuffix}` : ''}`,
  );

  if (!supabaseUrl || !supabaseAnonKey) {
    // Dev/unconfigured: hand back the detached (never-subscribed) channel so
    // every caller holds a real RealtimeChannel; removeChannel is a no-op.
    return channel;
  }

  return channel
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'messages', filter: `channel_id=eq.${channelId}` },
      (payload) => {
        // Konversi bentuk tabel kembali ke struktur payload frontend
        const newMsg = payload.new;
        onMessageReceived({
          sender: newMsg.sender_role,
          senderName: newMsg.sender_name,
          text: newMsg.text_content,
          timestamp: newMsg.timestamp,
          location: newMsg.location_lat ? { latitude: newMsg.location_lat, longitude: newMsg.location_lng } : null
        });
      }
    )
    .subscribe();
};

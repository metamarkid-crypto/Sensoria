import { supabase } from './supabase';
import { queueCloudOp } from './sqlite';

export interface ParentBio {
  name: string;
  phone: string;
}

/**
 * Normalize optional phone/WhatsApp input (trim spaces; empty -> null for DB).
 */
export const normalizeParentPhone = (raw: string | null | undefined): string => {
  if (!raw) return '';
  return raw.trim().replace(/\s+/g, ' ').slice(0, 32);
};

/**
 * Upsert parent contact info into `public.child_devices` via the
 * `upsert_parent_bio` SECURITY DEFINER RPC (20261203_parent_bio_rpc.sql).
 *
 * Why RPC instead of `.from('child_devices').upsert(...)`:
 * `20260916_enable_core_rls.sql` revoked all `anon` privileges on `child_devices`
 * so mobile clients cannot read other families' phone numbers. The RPC updates
 * ONLY the caller's `parent_device_id` row (and auto-ensures the parent `devices`
 * row exists so FK never fails). Offline-first: queues into SQLite outbox if
 * the network/cloud write fails.
 */
export const saveParentBio = async (
  deviceId: string | null | undefined,
  bio: ParentBio,
): Promise<{ synced: boolean }> => {
  const cleanName = bio.name.trim().slice(0, 120);
  const cleanPhone = normalizeParentPhone(bio.phone);

  if (!deviceId || !cleanName) return { synced: false };

  const payload = {
    parent_device_id: deviceId,
    parent_name: cleanName,
    parent_phone: cleanPhone || null,
    updated_at: new Date().toISOString(),
  };

  try {
    const { error } = await supabase.rpc('upsert_parent_bio', {
      p_device_id: deviceId,
      p_name: cleanName,
      p_phone: cleanPhone || null,
    });
    if (error) {
      await queueCloudOp('child_devices.upsert', payload);
      return { synced: false };
    }
    return { synced: true };
  } catch {
    await queueCloudOp('child_devices.upsert', payload);
    return { synced: false };
  }
};

/**
 * Fetch existing parent contact for this device via `get_parent_bio` RPC.
 */
export const fetchParentBio = async (
  deviceId: string | null | undefined,
): Promise<ParentBio | null> => {
  if (!deviceId) return null;
  try {
    const { data, error } = await supabase.rpc('get_parent_bio', {
      p_device_id: deviceId,
    });

    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row?.parent_name?.trim()) return null;
    return {
      name: String(row.parent_name).trim(),
      phone: row.parent_phone ? String(row.parent_phone).trim() : '',
    };
  } catch {
    return null;
  }
};

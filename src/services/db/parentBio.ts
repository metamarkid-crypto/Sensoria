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
 * Upsert parent contact info into `public.child_devices` so Admin Backend
 * Lookup & Dossier can identify and reach the parent. Offline-first: queues
 * into SQLite outbox if the network/cloud write fails.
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
    // Ensure the parent device row exists in `public.devices` first so the
    // foreign key `child_devices.parent_device_id -> devices(id)` never fails
    // when ParentBioScreen runs immediately after RoleSelection.
    await supabase
      .from('devices')
      .upsert(
        { id: deviceId, role: 'Parent', last_seen: new Date().toISOString() },
        { onConflict: 'id', ignoreDuplicates: true },
      );

    const { error } = await supabase
      .from('child_devices')
      .upsert(payload, { onConflict: 'parent_device_id' });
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
 * Fetch existing parent contact from `public.child_devices` (used to hydrate
 * existing installs that already have a record in Supabase).
 */
export const fetchParentBio = async (
  deviceId: string | null | undefined,
): Promise<ParentBio | null> => {
  if (!deviceId) return null;
  try {
    const { data, error } = await supabase
      .from('child_devices')
      .select('parent_name, parent_phone')
      .eq('parent_device_id', deviceId)
      .maybeSingle();

    if (error || !data?.parent_name?.trim()) return null;
    return {
      name: data.parent_name.trim(),
      phone: data.parent_phone?.trim() ?? '',
    };
  } catch {
    return null;
  }
};

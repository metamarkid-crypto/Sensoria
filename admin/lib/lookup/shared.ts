import { createServiceClient } from "@/lib/supabase/server";
import type { DeviceRole } from "@/lib/types";

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Privacy contract: NEVER select `latitude` or `longitude` outside
 * `lib/lookup/emergency.ts`.
 */
export const DEVICE_SAFE_COLUMNS =
  "id, role, pairing_code, max_parent_slots, last_address, last_seen, created_at";

export interface SafeDeviceRow {
  id: string;
  role: DeviceRole;
  pairing_code: string | null;
  max_parent_slots: number;
  last_address: string | null;
  last_seen: string | null;
  created_at: string;
}

export interface ContactRow {
  parent_device_id: string;
  parent_name: string | null;
  parent_phone: string | null;
  updated_at?: string | null;
}

export const formatDateTime = (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat("id-ID", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Jakarta",
      }).format(new Date(iso))
    : "—";

/** Tolerant contact fetch — empty map when child_devices is not migrated yet. */
export async function fetchContacts(
  db: ReturnType<typeof createServiceClient>,
  parentIds: string[],
): Promise<Map<string, ContactRow>> {
  const map = new Map<string, ContactRow>();
  if (parentIds.length === 0) return map;
  const { data, error } = await db
    .from("child_devices")
    .select("parent_device_id, parent_name, parent_phone, updated_at")
    .in("parent_device_id", parentIds);
  if (error) return map;
  for (const c of (data ?? []) as ContactRow[]) {
    map.set(c.parent_device_id, c);
  }
  return map;
}

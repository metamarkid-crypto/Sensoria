import { createServiceClient } from "@/lib/supabase/server";
import { sanitizePostgrestSearch } from "@/lib/postgrest";
import type { LookupResultItem } from "./types";
import {
  DEVICE_SAFE_COLUMNS,
  fetchContacts,
  type ContactRow,
  type SafeDeviceRow,
} from "./shared";

function toLookupResult(
  d: SafeDeviceRow,
  profile: { nickname: string | null; full_name: string | null } | null,
  matchOn: LookupResultItem["matchOn"],
): LookupResultItem {
  return {
    deviceId: d.id,
    role: d.role,
    nickname: profile?.nickname ?? null,
    fullName: profile?.full_name ?? null,
    pairingCode: d.pairing_code,
    lastSeen: d.last_seen,
    lastAddress: d.last_address,
    matchOn,
    parentCount: null,
    linkedChildCount: null,
    contact: null,
  };
}

/**
 * Multi-key search: pairing code, device id (uuid prefix), child nickname,
 * child full name, parent contact name, parent contact phone.
 * Deduped, newest devices first, capped at 10.
 */
export async function searchDevices(query: string): Promise<LookupResultItem[]> {
  const q = sanitizePostgrestSearch(query);
  if (!q) return [];

  const db = createServiceClient();
  const like = `%${q}%`;

  const [byPairing, byProfile, byContact] = await Promise.all([
    db
      .from("devices")
      .select(DEVICE_SAFE_COLUMNS)
      .or(`pairing_code.ilike.${like},id.ilike.${like}`)
      .order("created_at", { ascending: false })
      .limit(10),
    db
      .from("child_profiles")
      .select("device_id, nickname, full_name")
      .or(`nickname.ilike.${like},full_name.ilike.${like}`)
      .limit(10),
    db
      .from("child_devices")
      .select("parent_device_id, parent_name, parent_phone")
      .or(`parent_phone.ilike.${like},parent_name.ilike.${like}`)
      .limit(10),
  ]);

  const profileDeviceIds = [...new Set((byProfile.data ?? []).map((p) => p.device_id))];
  const profileByDevice = new Map((byProfile.data ?? []).map((p) => [p.device_id, p]));
  let profileDevices: SafeDeviceRow[] = [];
  if (profileDeviceIds.length > 0) {
    const { data } = await db
      .from("devices")
      .select(DEVICE_SAFE_COLUMNS)
      .in("id", profileDeviceIds)
      .order("created_at", { ascending: false });
    profileDevices = (data ?? []) as SafeDeviceRow[];
  }

  const contactRows = (byContact.error ? [] : (byContact.data ?? [])) as ContactRow[];
  const contactMatchIds = [...new Set(contactRows.map((c) => c.parent_device_id))];
  let contactDevices: SafeDeviceRow[] = [];
  if (contactMatchIds.length > 0) {
    const { data } = await db
      .from("devices")
      .select(DEVICE_SAFE_COLUMNS)
      .in("id", contactMatchIds)
      .order("created_at", { ascending: false });
    contactDevices = (data ?? []) as SafeDeviceRow[];
  }

  const matchedContactByChild = new Map<string, ContactRow>();
  if (contactMatchIds.length > 0) {
    const { data: contactLinks } = await db
      .from("family_links")
      .select("parent_device_id, child_device_id")
      .in("parent_device_id", contactMatchIds);
    for (const l of (contactLinks ?? []) as Array<{
      parent_device_id: string;
      child_device_id: string;
    }>) {
      if (!matchedContactByChild.has(l.child_device_id)) {
        const row = contactRows.find((c) => c.parent_device_id === l.parent_device_id);
        if (row) matchedContactByChild.set(l.child_device_id, row);
      }
    }
  }

  let contactChildDevices: SafeDeviceRow[] = [];
  let contactChildProfiles = new Map<
    string,
    { nickname: string | null; full_name: string | null }
  >();
  if (matchedContactByChild.size > 0) {
    const childIds = [...matchedContactByChild.keys()];
    const [devRes, profRes] = await Promise.all([
      db.from("devices").select(DEVICE_SAFE_COLUMNS).in("id", childIds),
      db
        .from("child_profiles")
        .select("device_id, nickname, full_name")
        .in("device_id", childIds),
    ]);
    contactChildDevices = (devRes.data ?? []) as SafeDeviceRow[];
    contactChildProfiles = new Map(
      ((profRes.data ?? []) as Array<{
        device_id: string;
        nickname: string | null;
        full_name: string | null;
      }>).map((p) => [p.device_id, p]),
    );
  }

  const results = new Map<string, LookupResultItem>();
  const qLower = q.toLowerCase();
  for (const d of (byPairing.data ?? []) as SafeDeviceRow[]) {
    const matchOn: LookupResultItem["matchOn"] =
      d.pairing_code && d.pairing_code.toLowerCase().includes(qLower)
        ? "pairing_code"
        : "device_id";
    results.set(d.id, toLookupResult(d, profileByDevice.get(d.id) ?? null, matchOn));
  }
  for (const d of contactChildDevices) {
    if (results.has(d.id)) continue;
    const row = matchedContactByChild.get(d.id) ?? null;
    const matchOn: LookupResultItem["matchOn"] =
      row?.parent_phone && row.parent_phone.toLowerCase().includes(qLower)
        ? "parent_phone"
        : "parent_name";
    results.set(
      d.id,
      toLookupResult(d, profileByDevice.get(d.id) ?? contactChildProfiles.get(d.id) ?? null, matchOn),
    );
  }
  for (const d of profileDevices) {
    if (results.has(d.id)) continue;
    const p = profileByDevice.get(d.id) ?? null;
    const matchOn: LookupResultItem["matchOn"] =
      p?.nickname && p.nickname.toLowerCase().includes(qLower)
        ? "nickname"
        : "full_name";
    results.set(d.id, toLookupResult(d, p, matchOn));
  }
  for (const d of contactDevices) {
    if (results.has(d.id)) continue;
    const row = contactRows.find((c) => c.parent_device_id === d.id);
    const matchOn: LookupResultItem["matchOn"] =
      row?.parent_phone && row.parent_phone.toLowerCase().includes(qLower)
        ? "parent_phone"
        : "parent_name";
    results.set(d.id, toLookupResult(d, null, matchOn));
  }

  const allIds = [...results.keys()];
  if (allIds.length > 0) {
    const idList = allIds.join(",");
    const [linksRes, contactMap] = await Promise.all([
      db
        .from("family_links")
        .select("parent_device_id, child_device_id")
        .or(`child_device_id.in.(${idList}),parent_device_id.in.(${idList})`),
      fetchContacts(db, allIds),
    ]);

    const parentCountById = new Map<string, number>();
    const childCountById = new Map<string, number>();
    for (const l of (linksRes.data ?? []) as Array<{
      parent_device_id: string;
      child_device_id: string;
    }>) {
      parentCountById.set(
        l.child_device_id,
        (parentCountById.get(l.child_device_id) ?? 0) + 1,
      );
      childCountById.set(
        l.parent_device_id,
        (childCountById.get(l.parent_device_id) ?? 0) + 1,
      );
    }

    for (const id of allIds) {
      const item = results.get(id)!;
      const contact = contactMap.get(id);
      item.parentCount = parentCountById.get(id) ?? 0;
      item.linkedChildCount = childCountById.get(id) ?? 0;
      item.contact = contact
        ? { name: contact.parent_name, phone: contact.parent_phone }
        : null;
    }
  }

  return [...results.values()];
}

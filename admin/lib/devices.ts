import { rangePage } from "@/lib/paging";
import { sanitizePostgrestSearch } from "@/lib/postgrest";
import { DEVICE_SAFE_COLUMNS, type SafeDeviceRow } from "@/lib/lookup/shared";
import { createServiceClient } from "@/lib/supabase/server";
import type {
  ChildProfileRow,
  FamilyLinkRow,
  SubscriptionRow,
  SubscriptionStatus,
} from "@/lib/types";

/** For a PARENT row: one linked child's minimal story. */
export interface DeviceChildSummary {
  deviceId: string;
  nickname: string | null;
  fullName: string | null;
  subscriptionStatus: SubscriptionStatus | null;
}

export interface DeviceListItem {
  device: SafeDeviceRow;
  profile: ChildProfileRow | null;
  parentLabels: string[];
  /** Slot capacity per the Combo rule (devices.max_parent_slots). */
  slotsUsed: number;
  maxParentSlots: number;
  /** First linked parent's contact row (child_devices) — one number per family. */
  parentContact: { name: string | null; phone: string | null } | null;
  /** PARENT rows only: the children this device monitors. */
  children: DeviceChildSummary[];
  subscription: {
    status: SubscriptionStatus;
    planId: string | null;
    trialEndsAt: string | null;
    expiresAt: string | null;
  } | null;
  customWordCount: number;
}

export interface FleetStats {
  totalDevices: number;
  children: number;
  parents: number;
  online24h: number;
}

/** Rows per page for the fleet table. */
export const DEVICE_PAGE_SIZE = 10;

export interface FleetQuery {
  page?: number;
  pageSize?: number;
  /** Child | Parent — anything else means "all". */
  role?: string;
  /** Device UUID (exact), child name/nickname, parent name/phone, parent label. */
  q?: string;
}

export interface FleetPage {
  items: DeviceListItem[];
  stats: FleetStats;
  total: number;
  page: number;
  pageSize: number;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ServiceClient = ReturnType<typeof createServiceClient>;

/** Fleet-wide counters, computed by Postgres (head requests, no rows). */
async function getFleetStats(db: ServiceClient): Promise<FleetStats> {
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const [total, children, parents, online] = await Promise.all([
    db.from("devices").select("id", { count: "exact", head: true }),
    db.from("devices").select("id", { count: "exact", head: true }).eq("role", "Child"),
    db.from("devices").select("id", { count: "exact", head: true }).eq("role", "Parent"),
    db
      .from("devices")
      .select("id", { count: "exact", head: true })
      .gte("last_seen", since24h),
  ]);
  if (total.error) throw total.error; // a broken count must not render fake zeros
  return {
    totalDevices: total.count ?? 0,
    children: children.count ?? 0,
    parents: parents.count ?? 0,
    online24h: online.count ?? 0,
  };
}

/**
 * Resolve the free-text search to device ids BEFORE paginating.
 *
 * PostgREST cannot join in a filter, so the text lives in three places:
 * child_profiles (child name/nickname), child_devices (parent contact) and
 * family_links (parent label). Each lookup returns the devices that own the
 * match; the union becomes an `id IN (…)` filter on the paginated devices
 * query. Bounded per lookup — the search box is not an export tool.
 */
async function resolveDeviceIds(db: ServiceClient, q: string): Promise<string[]> {
  const ids = new Set<string>();
  if (UUID_RE.test(q)) ids.add(q);

  const [profiles, contacts, links] = await Promise.all([
    db
      .from("child_profiles")
      .select("device_id")
      .or(`nickname.ilike.%${q}%,full_name.ilike.%${q}%`)
      .limit(500),
    db
      .from("child_devices")
      .select("parent_device_id, parent_name, parent_phone")
      .or(`parent_name.ilike.%${q}%,parent_phone.ilike.%${q}%`)
      .limit(500),
    db
      .from("family_links")
      .select("child_device_id, parent_device_id")
      .ilike("parent_label", `%${q}%`)
      .limit(500),
  ]);

  for (const p of (profiles.data ?? []) as Array<{ device_id: string }>) {
    ids.add(p.device_id);
  }
  const matchedParents = new Set<string>();
  for (const c of (contacts.data ?? []) as Array<{ parent_device_id: string }>) {
    ids.add(c.parent_device_id);
    matchedParents.add(c.parent_device_id);
  }
  for (const l of (links.data ?? []) as Array<{
    child_device_id: string;
    parent_device_id: string;
  }>) {
    ids.add(l.child_device_id);
    ids.add(l.parent_device_id);
    matchedParents.add(l.parent_device_id);
  }

  // A matched parent also surfaces the children it monitors.
  if (matchedParents.size > 0) {
    const parentIds = Array.from(matchedParents);
    const { data } = await db
      .from("family_links")
      .select("child_device_id")
      .in("parent_device_id", parentIds);
    for (const l of (data ?? []) as Array<{ child_device_id: string }>) {
      ids.add(l.child_device_id);
    }
  }

  return Array.from(ids);
}

/**
 * Join profile / links / subscription / words / contact rows for one page of
 * devices (6 small queries total, never N+1).
 */
async function hydrateDevices(
  db: ServiceClient,
  devices: SafeDeviceRow[],
): Promise<DeviceListItem[]> {
  if (devices.length === 0) return [];
  const deviceIds = devices.map((d) => d.id);

  const [childLinks, parentLinks, profiles, subs, words] = await Promise.all([
    db.from("family_links").select("*").in("child_device_id", deviceIds),
    db.from("family_links").select("*").in("parent_device_id", deviceIds),
    db.from("child_profiles").select("*").in("device_id", deviceIds),
    db
      .from("subscriptions")
      .select("*")
      .in("child_device_id", deviceIds)
      .order("created_at", { ascending: false }),
    db.from("custom_words").select("id, child_device_id").in("child_device_id", deviceIds),
  ]);
  for (const res of [childLinks, parentLinks, profiles, subs, words]) {
    if (res.error) throw res.error;
  }

  // Merge both link directions into one per-child map.
  const linksByChild = new Map<string, FamilyLinkRow[]>();
  for (const l of [
    ...((childLinks.data ?? []) as FamilyLinkRow[]),
    ...((parentLinks.data ?? []) as FamilyLinkRow[]),
  ]) {
    if (!deviceIds.includes(l.child_device_id)) continue; // parent-side extras
    const list = linksByChild.get(l.child_device_id) ?? [];
    if (!list.some((x) => x.parent_device_id === l.parent_device_id)) list.push(l);
    linksByChild.set(l.child_device_id, list);
  }

  const profileByDevice = new Map(
    ((profiles.data ?? []) as ChildProfileRow[]).map((p) => [p.device_id, p]),
  );
  const subByChild = new Map<string, SubscriptionRow>();
  for (const s of (subs.data ?? []) as SubscriptionRow[]) {
    // newest-first — the first hit per child is the newest row
    if (!subByChild.has(s.child_device_id)) subByChild.set(s.child_device_id, s);
  }
  const wordCount = new Map<string, number>();
  for (const w of (words.data ?? []) as Array<{ child_device_id: string }>) {
    wordCount.set(w.child_device_id, (wordCount.get(w.child_device_id) ?? 0) + 1);
  }

  // Distinct linked children per parent device.
  const childIdsByParent = new Map<string, string[]>();
  const extraLinkedChildIds = new Set<string>();
  for (const l of [
    ...((parentLinks.data ?? []) as FamilyLinkRow[]),
    ...((childLinks.data ?? []) as FamilyLinkRow[]),
  ]) {
    if (!deviceIds.includes(l.parent_device_id)) continue;
    const list = childIdsByParent.get(l.parent_device_id) ?? [];
    if (!list.includes(l.child_device_id)) list.push(l.child_device_id);
    childIdsByParent.set(l.parent_device_id, list);
    if (!deviceIds.includes(l.child_device_id)) {
      extraLinkedChildIds.add(l.child_device_id);
    }
  }

  if (extraLinkedChildIds.size > 0) {
    const linkedIds = Array.from(extraLinkedChildIds);
    const [extraProfiles, extraSubs] = await Promise.all([
      db.from("child_profiles").select("*").in("device_id", linkedIds),
      db
        .from("subscriptions")
        .select("*")
        .in("child_device_id", linkedIds)
        .order("created_at", { ascending: false }),
    ]);
    for (const p of (extraProfiles.data ?? []) as ChildProfileRow[]) {
      profileByDevice.set(p.device_id, p);
    }
    for (const s of (extraSubs.data ?? []) as SubscriptionRow[]) {
      if (!subByChild.has(s.child_device_id)) subByChild.set(s.child_device_id, s);
    }
  }

  // Contact registry (20260913_parent_contacts.sql) — a pending migration just
  // leaves contacts empty instead of failing the page.
  const parentIds = Array.from(
    new Set([
      ...devices.filter((d) => d.role === "Parent").map((d) => d.id),
      ...Array.from(linksByChild.values())
        .flat()
        .map((l) => l.parent_device_id),
    ]),
  );
  const contactByParent = new Map<string, { name: string | null; phone: string | null }>();
  if (parentIds.length > 0) {
    const contacts = await db
      .from("child_devices")
      .select("parent_device_id, parent_name, parent_phone")
      .in("parent_device_id", parentIds);
    if (!contacts.error) {
      for (const c of (contacts.data ?? []) as Array<{
        parent_device_id: string;
        parent_name: string | null;
        parent_phone: string | null;
      }>) {
        contactByParent.set(c.parent_device_id, {
          name: c.parent_name,
          phone: c.parent_phone,
        });
      }
    }
  }

  // Parents not on this page still need a label ("Ayah", "Ibu", …).
  const extraParentIds = parentIds.filter((id) => !deviceIds.includes(id));
  const extraNames = new Map<string, string>();
  if (extraParentIds.length > 0) {
    const { data } = await db
      .from("child_profiles")
      .select("device_id, nickname, full_name")
      .in("device_id", extraParentIds);
    for (const p of (data ?? []) as Array<{
      device_id: string;
      nickname: string | null;
      full_name: string | null;
    }>) {
      if (p.nickname || p.full_name) {
        extraNames.set(p.device_id, p.nickname || p.full_name || p.device_id);
      }
    }
  }

  return devices.map((device) => {
    const sub = subByChild.get(device.id);
    const myLinks = linksByChild.get(device.id) ?? [];
    const childIds = childIdsByParent.get(device.id) ?? [];
    // For Parent devices, read their own child_devices contact; for Child devices,
    // pick the first linked parent with a contact row.
    const contact =
      device.role === "Parent"
        ? contactByParent.get(device.id) ?? null
        : myLinks
            .map((l) => contactByParent.get(l.parent_device_id))
            .find((c) => c && (c.phone || c.name)) ?? null;
    return {
      device,
      profile: profileByDevice.get(device.id) ?? null,
      parentLabels: myLinks.map(
        (l) => l.parent_label || extraNames.get(l.parent_device_id) || "Parent",
      ),
      slotsUsed: myLinks.length,
      maxParentSlots: device.max_parent_slots,
      parentContact: contact,
      children:
        device.role === "Parent"
          ? childIds.map((id) => {
              const p = profileByDevice.get(id) ?? null;
              const cs = subByChild.get(id) ?? null;
              return {
                deviceId: id,
                nickname: p?.nickname ?? null,
                fullName: p?.full_name ?? null,
                subscriptionStatus: cs?.status ?? null,
              };
            })
          : [],
      subscription: sub
        ? {
            status: sub.status,
            planId: sub.plan_id,
            trialEndsAt: sub.trial_ends_at,
            expiresAt: sub.expires_at,
          }
        : null,
      customWordCount: wordCount.get(device.id) ?? 0,
    };
  });
}

/**
 * ONE page of the fleet (10 rows by default), filtered and sliced in Postgres.
 *
 * Replaces the old getFleet(), which read every device + every profile + every
 * family link on each render and then filtered in the browser.
 */
export async function getFleetPage(opts: FleetQuery = {}): Promise<FleetPage> {
  const db = createServiceClient();
  const pageSize = Math.min(Math.max(opts.pageSize ?? DEVICE_PAGE_SIZE, 1), 100);
  const page = Math.max(1, Math.floor(opts.page ?? 1));
  const role =
    opts.role === "Child" || opts.role === "Parent" ? opts.role : undefined;
  const q = sanitizePostgrestSearch(opts.q ?? "");

  let ids: string[] | null = null;
  if (q) {
    ids = await resolveDeviceIds(db, q);
    if (ids.length === 0) {
      return {
        items: [],
        stats: await getFleetStats(db),
        total: 0,
        page,
        pageSize,
      };
    }
  }

  const baseDevicesQuery = () => {
    let query = db.from("devices").select(DEVICE_SAFE_COLUMNS, { count: "exact" });
    if (role) query = query.eq("role", role);
    if (ids) query = query.in("id", ids);
    return query;
  };

  // rangePage() serves the last real page when ?page= overshoots instead of
  // letting PostgREST's 416 (PGRST103) take the page down.
  const result = await rangePage<SafeDeviceRow>({
    page,
    pageSize,
    fetchRange: (lo, hi) =>
      baseDevicesQuery()
        .order("created_at", { ascending: false })
        .range(lo, hi),
    countRows: async () => {
      let q = db.from("devices").select("id", { count: "exact", head: true });
      if (role) q = q.eq("role", role);
      if (ids) q = q.in("id", ids);
      const { count } = await q;
      return count ?? 0;
    },
  });

  const [items, stats] = await Promise.all([
    hydrateDevices(db, result.rows),
    getFleetStats(db),
  ]);

  return {
    items,
    stats,
    total: result.total,
    page: result.page,
    pageSize,
  };
}

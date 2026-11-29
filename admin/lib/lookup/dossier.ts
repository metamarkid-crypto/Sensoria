import { createServiceClient } from "@/lib/supabase/server";
import type {
  SubscriptionRow,
  SubscriptionStatus,
  TransactionStatus,
} from "@/lib/types";
import type {
  DeviceDossier,
  DossierSubscription,
  DossierTransaction,
  LinkedChildSummary,
  LinkedParentDetail,
  TimelineItem,
  TimelineTone,
} from "./types";
import {
  DEVICE_SAFE_COLUMNS,
  UUID_RE,
  fetchContacts,
  formatDateTime,
  type SafeDeviceRow,
} from "./shared";

const SUB_TONE: Record<SubscriptionStatus, TimelineTone> = {
  trial: "teal",
  active: "good",
  expired: "neutral",
  cancelled: "bad",
};

const TX_TITLE: Record<TransactionStatus, string> = {
  paid: "Payment received",
  pending: "Payment pending",
  failed: "Payment failed",
  refunded: "Payment refunded",
};

const TX_TONE: Record<TransactionStatus, TimelineTone> = {
  paid: "good",
  pending: "warn",
  failed: "bad",
  refunded: "violet",
};

function buildTransactionTimelineItem(t: DossierTransaction): TimelineItem {
  const isSlotPurchase = t.planKind === "slots";
  const title = isSlotPurchase ? "Parent slot purchased" : TX_TITLE[t.status];
  const tone: TimelineTone =
    isSlotPurchase && t.status === "paid" ? "teal" : TX_TONE[t.status];
  const refundNote =
    t.refundedTotal > 0 ? ` · refunded ${t.refundedTotal.toLocaleString("id-ID")}` : "";
  return {
    kind: "transaction",
    at: t.paidAt ?? t.createdAt,
    title,
    detail: `${t.planName ?? "—"} · ${t.currency} ${t.amount.toLocaleString("id-ID")}${refundNote}`,
    tone,
  };
}

/**
 * Full dossier for one device — Child OR Parent. Degrades gracefully:
 * missing locations/child_devices tables yield empty sections with the
 * corresponding *Available flags false instead of a crashed page.
 */
export async function getDeviceDossier(
  deviceId: string,
): Promise<DeviceDossier | null> {
  if (!UUID_RE.test(deviceId)) return null;

  const db = createServiceClient();

  const [deviceRes, profileRes] = await Promise.all([
    db.from("devices").select(DEVICE_SAFE_COLUMNS).eq("id", deviceId).maybeSingle(),
    db.from("child_profiles").select("nickname, full_name").eq("device_id", deviceId).maybeSingle(),
  ]);
  const device = deviceRes.data as SafeDeviceRow | null;
  if (!device) return null;

  const profile =
    (profileRes.data as {
      nickname: string | null;
      full_name: string | null;
    } | null) ?? null;

  const isChild = device.role === "Child";

  const linksRes = await db
    .from("family_links")
    .select("id, parent_device_id, child_device_id, parent_label, created_at")
    .eq(isChild ? "child_device_id" : "parent_device_id", deviceId)
    .order("created_at", { ascending: false });
  const links = (linksRes.data ?? []) as Array<{
    id: string;
    parent_device_id: string;
    child_device_id: string;
    parent_label: string | null;
    created_at: string;
  }>;

  const parentIds = isChild ? [...new Set(links.map((l) => l.parent_device_id))] : [];
  let parentDevicesById = new Map<string, SafeDeviceRow>();
  if (parentIds.length > 0) {
    const { data } = await db
      .from("devices")
      .select(DEVICE_SAFE_COLUMNS)
      .in("id", parentIds);
    parentDevicesById = new Map(
      ((data ?? []) as SafeDeviceRow[]).map((d) => [d.id, d]),
    );
  }
  const contactMap = await fetchContacts(db, parentIds);
  let contactsAvailable = true;
  if (parentIds.length > 0) {
    const probe = await db.from("child_devices").select("parent_device_id").limit(1);
    contactsAvailable = !probe.error;
  }

  const parentDetails: LinkedParentDetail[] = isChild
    ? links.map((l) => {
        const pd = parentDevicesById.get(l.parent_device_id);
        const contact = contactMap.get(l.parent_device_id);
        return {
          linkId: l.id,
          parentDeviceId: l.parent_device_id,
          label: l.parent_label,
          linkedAt: l.created_at,
          parentLastSeen: pd?.last_seen ?? null,
          parentPairingCode: pd?.pairing_code ?? null,
          contactName: contact?.parent_name ?? null,
          contactPhone: contact?.parent_phone ?? null,
          contactUpdatedAt: contact?.updated_at ?? null,
        };
      })
    : [];

  const childIds = isChild ? [] : [...new Set(links.map((l) => l.child_device_id))];
  let childDevicesById = new Map<string, SafeDeviceRow>();
  let childProfilesById = new Map<string, { nickname: string | null; full_name: string | null }>();
  let newestSubByChild = new Map<string, SubscriptionRow>();
  if (childIds.length > 0) {
    const [devRes, profRes, subRes] = await Promise.all([
      db.from("devices").select(DEVICE_SAFE_COLUMNS).in("id", childIds),
      db
        .from("child_profiles")
        .select("device_id, nickname, full_name")
        .in("device_id", childIds),
      db
        .from("subscriptions")
        .select("*")
        .in("child_device_id", childIds)
        .order("created_at", { ascending: false }),
    ]);
    childDevicesById = new Map(((devRes.data ?? []) as SafeDeviceRow[]).map((d) => [d.id, d]));
    childProfilesById = new Map(
      ((profRes.data ?? []) as Array<{
        device_id: string;
        nickname: string | null;
        full_name: string | null;
      }>).map((p) => [p.device_id, p]),
    );
    for (const s of (subRes.data ?? []) as SubscriptionRow[]) {
      if (!newestSubByChild.has(s.child_device_id)) newestSubByChild.set(s.child_device_id, s);
    }
  }

  let ownContact: DeviceDossier["ownContact"] = null;
  if (!isChild) {
    const own = await fetchContacts(db, [deviceId]);
    const row = own.get(deviceId);
    if (row) {
      ownContact = {
        name: row.parent_name,
        phone: row.parent_phone,
        updatedAt: row.updated_at ?? null,
      };
    }
  }

  const [subsRes, txRes, locationsRes] = await Promise.all([
    isChild
      ? db
          .from("subscriptions")
          .select("*")
          .eq("child_device_id", deviceId)
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    db
      .from("transactions")
      .select(
        "transaction_ref, amount, currency, status, payment_gateway, created_at, paid_at, plans(id, name)",
      )
      .eq("child_device_id", deviceId)
      .order("created_at", { ascending: false })
      .limit(50),
    isChild
      ? db
          .from("locations")
          .select("address, recorded_at")
          .eq("child_device_id", deviceId)
          .order("recorded_at", { ascending: false })
          .limit(20)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const txRaw = (txRes.data ?? []) as Array<Record<string, unknown>>;
  const refs = txRaw.map((t) => t.transaction_ref as string);
  const refundedByRef = new Map<string, number>();
  if (refs.length > 0) {
    const { data: refundRows } = await db
      .from("refunds")
      .select("transaction_ref, amount")
      .in("transaction_ref", refs);
    for (const r of (refundRows ?? []) as Array<{
      transaction_ref: string;
      amount: number;
    }>) {
      refundedByRef.set(
        r.transaction_ref,
        (refundedByRef.get(r.transaction_ref) ?? 0) + Number(r.amount),
      );
    }
  }

  const planNames = new Map<string, string>();
  const planKind = new Map<string, "combo" | "slots">();
  const planSlots = new Map<string, number>();
  {
    const planRows = await db.from("plans").select("id, name, kind, slot_count");
    if (planRows.error) {
      const { data: basic } = await db.from("plans").select("id, name");
      for (const p of (basic ?? []) as Array<{ id: string; name: string }>) {
        planNames.set(p.id, p.name);
      }
    } else {
      for (const p of (planRows.data ?? []) as Array<{
        id: string;
        name: string;
        kind: "combo" | "slots";
        slot_count: number | null;
      }>) {
        planNames.set(p.id, p.name);
        planKind.set(p.id, p.kind);
        if (p.slot_count != null) planSlots.set(p.id, p.slot_count);
      }
    }
  }

  const subRows = (subsRes.data ?? []) as SubscriptionRow[];
  const subscriptionHistory: DossierSubscription[] = subRows.map((s) => ({
    id: s.id,
    status: s.status,
    planName: s.plan_id ? (planNames.get(s.plan_id) ?? null) : null,
    startsAt: s.starts_at,
    endsAt: s.status === "trial" ? s.trial_ends_at : s.expires_at,
    createdAt: s.created_at,
  }));

  const linkedChildren: LinkedChildSummary[] = childIds
    .map((id) => {
      const d = childDevicesById.get(id);
      if (!d) return null;
      const p = childProfilesById.get(id) ?? null;
      const sub = newestSubByChild.get(id) ?? null;
      return {
        deviceId: id,
        nickname: p?.nickname ?? null,
        fullName: p?.full_name ?? null,
        pairingCode: d.pairing_code,
        lastSeen: d.last_seen,
        subscriptionStatus: sub?.status ?? null,
        planName: sub?.plan_id ? (planNames.get(sub.plan_id) ?? null) : null,
        endsAt: sub ? (sub.status === "trial" ? sub.trial_ends_at : sub.expires_at) : null,
      } satisfies LinkedChildSummary;
    })
    .filter((c): c is LinkedChildSummary => c !== null);

  const transactions: DossierTransaction[] = txRaw.map((t) => {
    const planId = (t.plans as { id?: string } | null)?.id ?? null;
    const planMeta = (t.plans as { name?: string } | null) ?? null;
    return {
      ref: t.transaction_ref as string,
      planName: planMeta?.name ?? null,
      planKind: planId ? (planKind.get(planId) ?? null) : null,
      slotCount: planId ? (planSlots.get(planId) ?? null) : null,
      amount: Number(t.amount),
      currency: t.currency as string,
      status: t.status as TransactionStatus,
      gateway: t.payment_gateway as string,
      createdAt: t.created_at as string,
      paidAt: (t.paid_at as string | null) ?? null,
      refundedTotal: refundedByRef.get(t.transaction_ref as string) ?? 0,
    };
  });

  const locationsAvailable = !locationsRes.error;
  const recentAddresses = (
    (locationsRes.error ? [] : (locationsRes.data ?? [])) as Array<{
      address: string | null;
      recorded_at: string;
    }>
  ).map((l) => ({ address: l.address, recordedAt: l.recorded_at }));

  const timeline: TimelineItem[] = [];
  for (const s of subscriptionHistory) {
    timeline.push({
      kind: "subscription",
      at: s.createdAt,
      title: `Subscription ${s.status}`,
      detail: s.planName
        ? `${s.planName} — ends ${formatDateTime(s.endsAt)}`
        : `Ends ${formatDateTime(s.endsAt)}`,
      tone: SUB_TONE[s.status],
    });
  }
  for (const t of transactions) {
    timeline.push(buildTransactionTimelineItem(t));
  }
  for (const l of recentAddresses) {
    timeline.push({
      kind: "location",
      at: l.recordedAt,
      title: "Location ping",
      detail: l.address ?? "(no address resolved)",
      tone: "neutral",
    });
  }
  for (const p of parentDetails) {
    timeline.push({
      kind: "family",
      at: p.linkedAt,
      title: `Parent linked${p.label ? ` — ${p.label}` : ""}`,
      detail:
        [
          p.contactName ? `name ${p.contactName}` : null,
          p.contactPhone ? `☎ ${p.contactPhone}` : null,
          p.parentPairingCode ? `parent device ${p.parentPairingCode}` : null,
        ]
          .filter(Boolean)
          .join(" · ") || null,
      tone: "teal",
    });
  }
  timeline.sort((a, b) => b.at.localeCompare(a.at));

  return {
    device: {
      id: device.id,
      role: device.role,
      pairingCode: device.pairing_code,
      lastSeen: device.last_seen,
      lastAddress: device.last_address,
      maxParentSlots: device.max_parent_slots,
      createdAt: device.created_at,
    },
    profile: profile ? { nickname: profile.nickname, fullName: profile.full_name } : null,
    parents: parentDetails.map((p) => p.label ?? "Parent"),
    parentDetails,
    linkedChildren,
    ownContact,
    contactsAvailable,
    currentSubscription: subscriptionHistory[0] ?? null,
    subscriptionHistory,
    transactions,
    recentAddresses,
    locationsAvailable,
    timeline: timeline.slice(0, 60),
  };
}

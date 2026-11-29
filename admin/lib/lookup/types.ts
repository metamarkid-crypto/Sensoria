import type {
  DeviceRole,
  SubscriptionStatus,
  TransactionStatus,
} from "@/lib/types";

export interface LookupResultItem {
  deviceId: string;
  role: DeviceRole;
  nickname: string | null;
  fullName: string | null;
  pairingCode: string | null;
  lastSeen: string | null;
  lastAddress: string | null;
  matchOn:
    | "pairing_code"
    | "device_id"
    | "nickname"
    | "full_name"
    | "parent_phone"
    | "parent_name";
  /** For Child results: how many parent devices are linked. */
  parentCount: number | null;
  /** For Parent results: how many children they monitor. */
  linkedChildCount: number | null;
  /** Parent contact registry row (child_devices), when present. */
  contact: { name: string | null; phone: string | null } | null;
}

export interface DossierTransaction {
  ref: string;
  planName: string | null;
  /** "slots" purchases are permanent add-ons, not subscription time. */
  planKind: "combo" | "slots" | null;
  slotCount: number | null;
  amount: number;
  currency: string;
  status: TransactionStatus;
  gateway: string;
  createdAt: string;
  paidAt: string | null;
  refundedTotal: number;
}

export interface DossierSubscription {
  id: string;
  status: SubscriptionStatus;
  planName: string | null;
  startsAt: string;
  endsAt: string | null;
  createdAt: string;
}

export type TimelineTone = "good" | "warn" | "bad" | "neutral" | "teal" | "violet";

/**
 * EMERGENCY TRACKING payload. The ONLY shape in this codebase that carries
 * raw coordinates to the dashboard — produced exclusively by
 * getEmergencyLocation(), never by getDeviceDossier()/searchDevices().
 */
export interface EmergencyLocation {
  lat: number;
  lng: number;
  accuracy: number | null;
  address: string | null;
  recordedAt: string | null;
  /** "live" = devices presence columns, "history" = newest locations row. */
  source: "live" | "history";
}

export interface TimelineItem {
  kind: "subscription" | "transaction" | "location" | "family";
  at: string;
  title: string;
  detail: string | null;
  tone: TimelineTone;
}

/** One family_links row enriched with the parent device + contact info. */
export interface LinkedParentDetail {
  linkId: string;
  parentDeviceId: string;
  label: string | null;
  linkedAt: string;
  parentLastSeen: string | null;
  parentPairingCode: string | null;
  contactName: string | null;
  contactPhone: string | null;
  contactUpdatedAt: string | null;
}

/** For a PARENT dossier: the children this device monitors. */
export interface LinkedChildSummary {
  deviceId: string;
  nickname: string | null;
  fullName: string | null;
  pairingCode: string | null;
  lastSeen: string | null;
  subscriptionStatus: SubscriptionStatus | null;
  planName: string | null;
  endsAt: string | null;
}

export interface DeviceDossier {
  device: {
    id: string;
    role: DeviceRole;
    pairingCode: string | null;
    lastSeen: string | null;
    lastAddress: string | null; // reverse-geocoded text, never coordinates
    maxParentSlots: number;
    createdAt: string;
  };
  profile: { nickname: string | null; fullName: string | null } | null;
  parents: string[];
  parentDetails: LinkedParentDetail[];
  linkedChildren: LinkedChildSummary[];
  ownContact: {
    name: string | null;
    phone: string | null;
    updatedAt: string | null;
  } | null;
  contactsAvailable: boolean;
  currentSubscription: DossierSubscription | null;
  subscriptionHistory: DossierSubscription[];
  transactions: DossierTransaction[];
  recentAddresses: Array<{ address: string | null; recordedAt: string }>;
  locationsAvailable: boolean;
  timeline: TimelineItem[];
}

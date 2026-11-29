export type SubscriptionStatus = "trial" | "active" | "expired" | "cancelled";
export type TransactionStatus = "pending" | "paid" | "failed" | "refunded";
export type DeviceRole = "Child" | "Parent";

export interface DeviceRow {
  id: string;
  role: DeviceRole;
  pairing_code: string | null;
  latitude: number | null;
  longitude: number | null;
  last_address: string | null;
  last_seen: string | null;
  max_parent_slots: number;
  created_at: string;
}

export interface ChildProfileRow {
  id: string;
  device_id: string;
  full_name: string | null;
  nickname: string;
  settings: Record<string, unknown> | null;
  created_at: string;
}

export interface FamilyLinkRow {
  id: string;
  parent_device_id: string;
  child_device_id: string;
  parent_label: string | null;
  created_at: string;
}

export type SupportedCurrency = "IDR" | "MYR" | "SGD" | "BND" | "USD";

export interface PlanRow {
  id: string;
  name: string;
  description: string | null;
  /** "combo" = subscription time · "slots" = one-time parent-slot pack. */
  kind: "combo" | "slots";
  /** For kind="slots": how many EXTRA parent slots the pack grants. */
  slot_count: number | null;
  duration_months: number;
  price: number;
  price_myr?: number | null;
  price_sgd?: number | null;
  price_bnd?: number | null;
  price_usd?: number | null;
  currency: string;
  is_active: boolean;
  created_at: string;
}

export interface CurrencyConfigRow {
  currency: SupportedCurrency;
  label: string;
  symbol: string;
  qris_rate_to_idr: number;
  is_default_fallback: boolean;
  updated_at: string;
}

export interface SubscriptionRow {
  id: string;
  child_device_id: string;
  plan_id: string | null;
  status: SubscriptionStatus;
  starts_at: string;
  trial_ends_at: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TransactionRow {
  id: string;
  transaction_ref: string;
  child_device_id: string;
  plan_id: string | null;
  amount: number;
  currency: string;
  status: TransactionStatus;
  payment_gateway: string;
  raw_payload: Record<string, unknown> | null;
  paid_at: string | null;
  refunded_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface AppSettingsRow {
  id: boolean;
  web_payment_active: boolean;
  trial_duration_days: number;
  child_grace_period_days: number;
  announcement_text: string | null;
  announcement_active: boolean;
  maintenance_mode: boolean;
  updated_at: string;
}

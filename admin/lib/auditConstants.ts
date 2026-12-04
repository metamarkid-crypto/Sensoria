/**
 * Client-safe audit vocabulary.
 *
 * Kept out of lib/audit.ts because that module talks to Postgres through the
 * service-role Supabase client (and next/headers via lib/auth) — importing it
 * from a "use client" component would pull the server-only stack into the
 * browser bundle and break the build. Constants and types only, no imports.
 */

export const AUDIT_ACTIONS = [
  "login_succeeded",
  "login_failed",
  "login_rate_limited",
  "logout",
  "password_changed",
  "password_set",
  "settings_update",
  "plan_upsert",
  "plan_toggle",
  "royalty_mark_paid",
  "transaction_override",
  "transaction_settlement_retry",
  "transaction_refund",
  "subscription_extend",
  "subscription_revoke",
  "team_invite",
  "team_role_change",
  "team_remove",
  "role_upsert",
  "role_delete",
  "support_lookup",
  "parent_contact_update",
  "parent_slot_grant",
  "family_unlink",
  "privacy_purge_locations",
  "emergency_locate",
  "qris_merchant_link",
  "qris_static_qr_set",
  "qris_token_refresh",
  "qris_worker_run",
  "app_update_publish",
  "about_content_update",
  "agency_create",
  "agency_update",
  "agency_status",
  "agency_application_approve",
  "agency_application_reject",
  "agency_member_add",
  "agency_member_remove",
  "agency_device_block",
  "agency_device_unblock",
  "agency_commission_release",
  "agency_commission_approve",
  "agency_commission_void",
  "agency_payout_paid",
  "transaction_export",
  "discount_code_upsert",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditEntry {
  id: number;
  created_at: string;
  actor_email: string;
  action: string;
  scope: string;
  description: string;
  metadata: Record<string, unknown>;
  ip_address: string | null;
  user_agent: string | null;
}

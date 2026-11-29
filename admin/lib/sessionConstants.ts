/**
 * Session cookie names + lifetimes — safe to import from anywhere, including
 * `middleware.ts` (Edge runtime) and client components.
 *
 * The server-only half (DB reads, cookie writes) lives in ./session.ts; this
 * file deliberately has no imports so the middleware bundle never pulls the
 * service-role client or next/headers into the Edge runtime.
 */

export const SESSION_COOKIES = {
  admin: "sensoria_admin_session",
  partner: "sensoria_partner_session",
} as const;

export type SessionKind = keyof typeof SESSION_COOKIES;

/** Admin: 24 h. Partner: 7 days (agencies check in weekly, not hourly). */
export const SESSION_TTL_SECONDS: Record<SessionKind, number> = {
  admin: 24 * 60 * 60,
  partner: 7 * 24 * 60 * 60,
};

/** Front door for each panel. */
export const LOGIN_PATH: Record<SessionKind, string> = {
  admin: "/admin/login",
  partner: "/partner/login",
};

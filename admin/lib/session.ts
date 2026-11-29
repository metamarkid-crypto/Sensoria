import { cache } from "react";
import { cookies } from "next/headers";
import { createHash, randomBytes } from "node:crypto";
import { createServiceClient } from "@/lib/supabase/server";
import {
  SESSION_COOKIES,
  SESSION_TTL_SECONDS,
  type SessionKind,
} from "./sessionConstants";

/**
 * Database-backed dashboard sessions (supabase/migrations/20261101_dashboard_password_auth.sql).
 *
 * Design:
 *  • The cookie holds a 32-byte random token. The database stores only its
 *    SHA-256 — a Supabase dump or a support screenshot never yields a usable
 *    cookie.
 *  • The session row is the source of truth: deleting/revoking it kills the
 *    browser session immediately, on the next request, without waiting for a
 *    JWT to expire.
 *  • Sessions are per panel (`kind`), so a partner cookie can never satisfy an
 *    admin gate — the lookup is always (kind, token_hash).
 *
 * Server-only: never import this from a "use client" component.
 */

export interface DashboardSession {
  email: string;
  expiresAt: string;
}

/** SHA-256 of the cookie token — the only form that ever touches the database. */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Issue a session and set its cookie. Only callable from a server action or a
 * route handler (Next.js refuses `cookies().set()` in a Server Component).
 */
export async function createSession(
  kind: SessionKind,
  email: string,
  meta: { ip?: string | null; userAgent?: string | null } = {},
): Promise<void> {
  const token = newToken();
  const ttl = SESSION_TTL_SECONDS[kind];
  const expiresAt = new Date(Date.now() + ttl * 1000);
  const normalizedEmail = email.trim().toLowerCase();

  const db = createServiceClient();
  const { error } = await db.from("dashboard_sessions").insert({
    kind,
    email: normalizedEmail,
    token_hash: hashSessionToken(token),
    expires_at: expiresAt.toISOString(),
    ip_address: meta.ip ?? null,
    user_agent: meta.userAgent ?? null,
  });

  if (error) {
    // Never fall back to a cookie without a row: the gate reads the row, so a
    // "logged in but unverifiable" state would just bounce the user in a loop.
    throw new Error(`session: could not create a ${kind} session — ${error.message}`);
  }

  const store = await cookies();
  store.set(SESSION_COOKIES[kind], token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ttl,
  });
}

/**
 * Current session for a panel, or null. Memoized per request (both the layout
 * gate and the page read it, and a request must see one consistent answer).
 */
export const getSession = cache(
  async (kind: SessionKind): Promise<DashboardSession | null> => {
    let token: string | undefined;
    try {
      const store = await cookies();
      token = store.get(SESSION_COOKIES[kind])?.value;
    } catch {
      return null; // outside a request scope (build-time evaluation)
    }

    if (!token || token.length < 20 || token.length > 200) return null;

    const db = createServiceClient();
    const { data, error } = await db
      .from("dashboard_sessions")
      .select("email, expires_at, revoked_at")
      .eq("kind", kind)
      .eq("token_hash", hashSessionToken(token))
      .maybeSingle();

    // A missing table (migration not applied yet) or a transient error must
    // read as "signed out" — never as "signed in".
    if (error || !data) return null;
    if (data.revoked_at) return null;
    if (new Date(String(data.expires_at)).getTime() <= Date.now()) return null;

    return { email: String(data.email), expiresAt: String(data.expires_at) };
  },
);

/** Revoke the caller's session and clear the cookie (sign-out). */
export async function destroySession(kind: SessionKind): Promise<void> {
  let token: string | undefined;
  const store = await cookies();
  token = store.get(SESSION_COOKIES[kind])?.value;

  if (token) {
    const db = createServiceClient();
    await db
      .from("dashboard_sessions")
      .update({ revoked_at: new Date().toISOString() })
      .eq("kind", kind)
      .eq("token_hash", hashSessionToken(token))
      .is("revoked_at", null)
      .then(
        () => undefined,
        () => undefined,
      );
  }

  try {
    store.delete(SESSION_COOKIES[kind]);
  } catch {
    // Server Components cannot mutate cookies; the middleware/login actions can.
  }
}

/**
 * Revoke every live session of one email on a panel — used when a member is
 * removed, a password is reset, or the member changes their own password.
 * `keepToken` (the caller's own cookie) survives a self-service change.
 */
export async function revokeSessions(
  kind: SessionKind,
  email: string,
  keepToken?: string,
): Promise<void> {
  const db = createServiceClient();
  let query = db
    .from("dashboard_sessions")
    .update({ revoked_at: new Date().toISOString() })
    .eq("kind", kind)
    .eq("email", email.trim().toLowerCase())
    .is("revoked_at", null);

  if (keepToken) query = query.neq("token_hash", hashSessionToken(keepToken));

  await query.then(
    () => undefined,
    (err: unknown) => console.error("[session] revoke failed:", err),
  );
}

/** Read the caller's raw token (used to keep the current session alive). */
export async function currentSessionToken(kind: SessionKind): Promise<string | undefined> {
  try {
    const store = await cookies();
    return store.get(SESSION_COOKIES[kind])?.value;
  } catch {
    return undefined;
  }
}

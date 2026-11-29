/**
 * Fixed-window in-memory rate limiter for the admin and partner login actions
 * (plus the self-service password change).
 *
 * Scope and limits (deliberate):
 *  • Single-process memory only — fine for the single pm2 instance this
 *    dashboard runs as (README → Deployment). A restart clears the counters,
 *    which merely re-opens the window briefly; acceptable for a control plane.
 *  • If the dashboard is ever scaled horizontally, swap `hit()` for Redis
 *    (e.g. upstash/ratelimit) — the call sites only depend on this interface.
 *
 * Two windows:
 *  • PER-IDENTIFIER (email or IP): 5 attempts / 10 min, then a 15 min lockout.
 *  • GLOBAL: 30 failed attempts / 10 min — defends the allowlist against
 *    enumeration even when every guess uses a fresh IP.
 */

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds until the oldest failed attempt slides out of the window. */
  retryAfterSeconds: number;
  /** Failed attempts counted inside the current window. */
  failedAttempts: number;
}

const PER_IDENTIFIER_LIMIT = 5;
const GLOBAL_LIMIT = 30;
const WINDOW_MS = 10 * 60_000; // 10 minutes
const LOCKOUT_MS = 15 * 60_000; // 15 minutes

interface Bucket {
  stamps: number[];
  lockedUntil: number;
}

const buckets = new Map<string, Bucket>();
let lastSweep = 0;

function sweep(now: number) {
  if (now - lastSweep < 60_000) return; // at most once a minute
  lastSweep = now;
  for (const [key, b] of buckets) {
    const alive = b.stamps.filter((t) => now - t < WINDOW_MS);
    if (alive.length === 0 && b.lockedUntil <= now) {
      buckets.delete(key);
    } else {
      b.stamps = alive;
    }
  }
}

function attempt(key: string, isFailure: boolean): RateLimitResult {
  const now = Date.now();
  sweep(now);

  const existing = buckets.get(key) ?? { stamps: [], lockedUntil: 0 };
  const stamps = existing.stamps.filter((t) => now - t < WINDOW_MS);

  if (existing.lockedUntil > now) {
    if (isFailure) {
      existing.stamps = stamps;
      buckets.set(key, existing);
    }
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil((existing.lockedUntil - now) / 1000),
      failedAttempts: stamps.length,
    };
  }

  if (isFailure) stamps.push(now);

  const limit = key.startsWith("global:") ? GLOBAL_LIMIT : PER_IDENTIFIER_LIMIT;
  const overLimit = stamps.length >= limit;
  const lockedUntil = overLimit && isFailure ? now + LOCKOUT_MS : 0;

  if (stamps.length === 0 && lockedUntil <= now) {
    buckets.delete(key);
  } else {
    buckets.set(key, { stamps, lockedUntil });
  }

  const oldest = stamps[0];
  const retryMs = lockedUntil > now ? lockedUntil - now : oldest ? WINDOW_MS - (now - oldest) : 0;
  return {
    allowed: !overLimit,
    retryAfterSeconds: retryMs > 0 ? Math.ceil(retryMs / 1000) : 0,
    failedAttempts: stamps.length,
  };
}

/** Record a failure and report whether further attempts are allowed. */
export function recordFailure(kind: "identifier" | "global", id: string): RateLimitResult {
  return attempt(kind === "global" ? "global:login" : `id:${id.toLowerCase()}`, true);
}

/** Read-only check before burning a scrypt + Postgres round-trip. */
export function checkAllowed(kind: "identifier" | "global", id: string): RateLimitResult {
  return attempt(kind === "global" ? "global:login" : `id:${id.toLowerCase()}`, false);
}

export function resetFailures(id: string) {
  buckets.delete(`id:${id.toLowerCase()}`);
}

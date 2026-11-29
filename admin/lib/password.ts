import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";

/**
 * Password hashing for both dashboards (admin + partner).
 *
 * WHY scrypt and not bcrypt/argon2: it ships with Node itself, so the
 * dashboard needs no extra dependency and no native build on the VPS (a
 * failing native addon is exactly what breaks a pm2 deploy on a small box).
 * Node's `crypto.scrypt` is the RFC 7914 KDF — memory-hard and salted.
 *
 * Stored format (single text column, self-describing so the cost can be raised
 * later without a schema change):
 *
 *   scrypt$16384$8$1$<salt base64url>$<key base64url>
 *
 * `admin/scripts/set-password.mjs` writes the SAME format from the command
 * line — keep the two in sync if the parameters ever change.
 *
 * Server-only: never import this from a "use client" component.
 */

/** Cost parameters. N=16384 (2^14), r=8, p=1 → ~16 MB and ~50-100 ms. */
const N = 16384;
const R = 8;
const P = 1;
const KEY_LEN = 64;
const SALT_BYTES = 16;
/** scrypt needs 128*N*r bytes; give it headroom so the default 32 MB cap never trips. */
const MAX_MEM = 64 * 1024 * 1024;

/** Policy mirror of `PASSWORD_POLICY_HINT` — enforced server-side on every set. */
export const PASSWORD_MIN_LENGTH = 12;
/** Upper bound: scrypt cost scales with input; a 1 MB "password" is a DoS. */
export const PASSWORD_MAX_LENGTH = 200;

export const PASSWORD_POLICY_HINT =
  "Minimal 12 karakter, dan harus memakai huruf besar, huruf kecil, angka, serta simbol.";

export type PasswordProblem =
  | "too_short"
  | "too_long"
  | "classes"
  | "mismatch"
  | "unchanged";

function derive(password: string, salt: Buffer, keylen = KEY_LEN): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // NFKC so a password typed on Android and on the web hashes identically.
    scryptCallback(
      password.normalize("NFKC"),
      salt,
      keylen,
      { N, r: R, p: P, maxmem: MAX_MEM },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

/** Hash a plaintext password for storage in `*.password_hash`. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

/**
 * Verify a plaintext password against a stored hash.
 *
 * Returns false (never throws) for a missing or malformed hash, so a row
 * created before this migration simply cannot sign in instead of crashing the
 * login action. Comparison is timing-safe.
 */
export async function verifyPassword(
  password: string,
  stored: string | null | undefined,
): Promise<boolean> {
  if (!stored || typeof stored !== "string") return false;
  if (password.length === 0 || password.length > PASSWORD_MAX_LENGTH) return false;

  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;

  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  if (n < 1024 || n > 1 << 20 || r < 1 || r > 32 || p < 1 || p > 16) return false;

  let salt: Buffer;
  let expected: Buffer;
  try {
    salt = Buffer.from(parts[4], "base64url");
    expected = Buffer.from(parts[5], "base64url");
  } catch {
    return false;
  }
  if (salt.length === 0 || expected.length < 16 || expected.length > 128) return false;

  let actual: Buffer;
  try {
    actual = await new Promise<Buffer>((resolve, reject) => {
      scryptCallback(
        password.normalize("NFKC"),
        salt,
        expected.length,
        { N: n, r, p, maxmem: MAX_MEM },
        (err, key) => (err ? reject(err) : resolve(key)),
      );
    });
  } catch {
    return false;
  }

  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Password policy check — returns the first problem, or null when acceptable.
 *
 * `leaked` (HaveIBeenPwned style) checking is NOT possible online from this
 * box without shipping the hash; the policy therefore relies on length +
 * classes and on the Owner-generated temporary passwords.
 */
export function passwordProblem(password: string): PasswordProblem | null {
  if (password.length < PASSWORD_MIN_LENGTH) return "too_short";
  if (password.length > PASSWORD_MAX_LENGTH) return "too_long";

  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /[0-9]/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);
  if (!hasLower || !hasUpper || !hasDigit || !hasSymbol) return "classes";

  return null;
}

/** Human message for a policy problem (Indonesian — the dashboards are ID). */
export function passwordProblemMessage(problem: PasswordProblem | null): string {
  switch (problem) {
    case "too_short":
      return `Password terlalu pendek — minimal ${PASSWORD_MIN_LENGTH} karakter.`;
    case "too_long":
      return `Password terlalu panjang — maksimal ${PASSWORD_MAX_LENGTH} karakter.`;
    case "classes":
      return PASSWORD_POLICY_HINT;
    case "mismatch":
      return "Konfirmasi password tidak sama.";
    case "unchanged":
      return "Password baru harus berbeda dari password lama.";
    default:
      return "";
  }
}

/**
 * Temporary password for a new member (Owner generates it, the member is
 * forced to change it on first sign-in). 20 chars from an unambiguous
 * alphabet — no 0/O/1/l/I — with at least one character from each class by
 * construction, so it always satisfies `passwordProblem()`.
 */
export function generatePassword(length = 20): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%^&*?-_";
  const all = upper + lower + digits + symbols;

  const pick = (alphabet: string) => {
    // Rejection sampling keeps the distribution uniform.
    const limit = 256 - (256 % alphabet.length);
    for (;;) {
      const byte = randomBytes(1)[0];
      if (byte < limit) return alphabet[byte % alphabet.length];
    }
  };

  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < Math.max(length, PASSWORD_MIN_LENGTH)) chars.push(pick(all));

  // Fisher-Yates with crypto randomness so the guaranteed classes are not
  // always the first four characters.
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomBytes(1)[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

/**
 * Spend the same CPU as a real verification when the email is unknown, so a
 * failed sign-in does not reveal whether the address is allowlisted through
 * response timing. The allowlist pre-check still reveals nothing else.
 */
let dummyHash: Promise<string> | null = null;
export async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= hashPassword("sensoria-timing-equalizer");
  await verifyPassword(password, await dummyHash);
}

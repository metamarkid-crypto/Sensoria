#!/usr/bin/env node
/**
 * set-password.mjs — set an admin or partner dashboard password from the shell.
 *
 * The dashboards verify sign-in against OUR database (scrypt hashes in
 * admin_users / agency_users), so there is no invite email and no reset link to
 * fall back on. This CLI is the break-glass path:
 *
 *   • first Owner on a fresh deployment,
 *   • a locked-out Admin nobody else can reset,
 *   • a partner login whose password was lost.
 *
 * Usage (run from the `admin/` directory so the env file is found):
 *
 *   node scripts/set-password.mjs admin owner@aacsensoria.id 'Str0ng!Passphrase'
 *   node scripts/set-password.mjs admin support@aacsensoria.id 'Str0ng!Passphrase' --role support
 *   node scripts/set-password.mjs partner sekolah@slb1.sch.id 'Str0ng!Passphrase' --agency <uuid>
 *   ... add --temp to force a change at first sign-in
 *
 * Credentials are read from the environment, else from .env.local /
 * .env.production / .env in the admin/ directory:
 *   NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 *
 * The password is never echoed and never written to disk. The hash format
 * (`scrypt$N$r$p$salt$hash`, N=16384, r=8, p=1) matches admin/lib/password.ts —
 * keep the two in sync if the cost parameters ever change.
 *
 * NOTE: writing these rows with the SERVICE ROLE is deliberate; the anon and
 * authenticated roles are revoked on both tables.
 */

import { randomBytes, scrypt as scryptCb } from "node:crypto";

import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, saltBytes: 16, maxmem: 64 * 1024 * 1024 };
const MIN_LENGTH = 12;
const MAX_LENGTH = 200;

const here = dirname(fileURLToPath(import.meta.url));

/* ── args ────────────────────────────────────────────────────────────────── */

const argv = process.argv.slice(2);
const positional = [];
const flags = new Map();

for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (arg.startsWith("--")) {
    const [key, inline] = arg.slice(2).split("=");
    if (inline !== undefined) flags.set(key, inline);
    else if (["role", "agency"].includes(key)) flags.set(key, argv[++i]);
    else flags.set(key, true);
  } else {
    positional.push(arg);
  }
}

const [kind, email, password] = positional;

function usage(message) {
  if (message) console.error(`\n  ✖ ${message}\n`);
  console.error(
    [
      "Usage:",
      "  node scripts/set-password.mjs admin   <email> <password> [--role owner|support] [--temp]",
      "  node scripts/set-password.mjs partner <email> <password> [--agency <uuid>] [--role owner|staff] [--temp]",
      "",
      "Password policy: >= " + MIN_LENGTH + " chars with upper, lower, digit and symbol.",
    ].join("\n"),
  );
  process.exit(1);
}

if (!kind || !email || !password) usage("missing arguments");
if (!["admin", "partner"].includes(kind)) usage(`unknown kind "${kind}" (use admin or partner)`);

/* ── env ─────────────────────────────────────────────────────────────────── */

function loadEnv() {
  for (const file of [".env.local", ".env.production", ".env"]) {
    const path = join(here, "..", file);
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      const [, key, raw] = match;
      if (process.env[key]) continue;
      process.env[key] = raw.replace(/^["']|["']$/g, "");
    }
  }
}
loadEnv();

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !serviceKey) {
  usage("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set (checked env + .env.local)");
}

/* ── policy + hashing (mirror of lib/password.ts) ────────────────────────── */

function passwordProblem(value) {
  if (value.length < MIN_LENGTH) return `too short (min ${MIN_LENGTH} chars)`;
  if (value.length > MAX_LENGTH) return `too long (max ${MAX_LENGTH} chars)`;
  if (!/[a-z]/.test(value)) return "needs a lower-case letter";
  if (!/[A-Z]/.test(value)) return "needs an upper-case letter";
  if (!/[0-9]/.test(value)) return "needs a digit";
  if (!/[^A-Za-z0-9]/.test(value)) return "needs a symbol";
  return null;
}

function hashPassword(value) {
  const salt = randomBytes(SCRYPT.saltBytes);
  return new Promise((resolve, reject) => {
    scryptCb(
      value.normalize("NFKC"),
      salt,
      SCRYPT.keylen,
      { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem },
      (err, key) => {
        if (err) return reject(err);
        resolve(
          `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64url")}$${key.toString("base64url")}`,
        );
      },
    );
  });
}

/* ── REST helpers ────────────────────────────────────────────────────────── */

const TABLE = kind === "admin" ? "admin_users" : "agency_users";
const normalizedEmail = email.trim().toLowerCase();

async function rest(path, init = {}) {
  const res = await fetch(`${url.replace(/\/$/, "")}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${init.method ?? "GET"} ${path} → ${res.status} ${text.slice(0, 400)}`);
  }
  return text ? JSON.parse(text) : null;
}

/* ── main ────────────────────────────────────────────────────────────────── */

const issue = passwordProblem(password);
if (issue) usage(`password rejected: ${issue}`);

const mustChange = flags.has("temp");
const role = flags.get("role");
const agency = flags.get("agency");

const existing = await rest(
  `${TABLE}?email=eq.${encodeURIComponent(normalizedEmail)}&select=${kind === "admin" ? "email,role" : "email,agency_id,role"}`,
);

const hash = await hashPassword(password);
const now = new Date().toISOString();

const patch = {
  password_hash: hash,
  password_updated_at: now,
  must_change_password: mustChange,
};

if (kind === "admin") {
  const validRole = ["owner", "support"].includes(role) ? role : null;
  if (role && !validRole) usage(`--role must be owner or support (got "${role}")`);
  patch.updated_at = now;
  if (validRole) patch.role = validRole;
} else {
  const validRole = ["owner", "staff"].includes(role) ? role : null;
  if (role && !validRole) usage(`--role must be owner or staff (got "${role}")`);
  patch.updated_at = now;
  if (validRole) patch.role = validRole;
}

if (existing && existing.length > 0) {
  await rest(`${TABLE}?email=eq.${encodeURIComponent(normalizedEmail)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
    headers: { Prefer: "return=minimal" },
  });
  // A password reset must also kick out live sessions for that login.
  await rest(
    `dashboard_sessions?kind=eq.${kind}&email=eq.${encodeURIComponent(normalizedEmail)}&revoked_at=is.null`,
    {
      method: "PATCH",
      body: JSON.stringify({ revoked_at: now }),
      headers: { Prefer: "return=minimal" },
    },
  );
  console.log(`✔ ${kind} password updated for ${normalizedEmail}`);
  if (existing[0].role) console.log(`  role: ${existing[0].role}`);
} else {
  if (kind === "partner") {
    if (!agency) {
      usage(
        `${normalizedEmail} has no partner row — pass --agency <uuid> to create the login for that agency`,
      );
    }
    Object.assign(patch, {
      email: normalizedEmail,
      agency_id: agency,
      role: ["owner", "staff"].includes(role) ? role : "staff",
    });
  } else {
    Object.assign(patch, {
      email: normalizedEmail,
      role: ["owner", "support"].includes(role) ? role : "support",
    });
  }

  await rest(TABLE, {
    method: "POST",
    body: JSON.stringify(patch),
    headers: { Prefer: "return=minimal" },
  });
  console.log(`✔ ${kind} login created: ${normalizedEmail} (${patch.role})`);
}

console.log(
  mustChange
    ? "  they must change it at first sign-in (must_change_password = true)"
    : "  usable immediately; ask them to rotate it via /account",
);
console.log(
  `  session cookie: ${kind === "admin" ? "sensoria_admin_session" : "sensoria_partner_session"}`,
);

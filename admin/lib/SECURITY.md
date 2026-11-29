# Admin & Partner Dashboard — Security Guide

Operator runbook for the Sensoria control plane (`/admin`) and the partner
panel (`/partner`). Covers how sign-in works now, how to set/reset a password,
and the limits that live outside the code.

---

## 1. How sign-in works (database passwords + DB sessions)

Neither panel uses Supabase Auth any more. A sign-in is entirely ours:

| Piece | Where |
|---|---|
| Credential | `admin_users.password_hash` (Owner/Support) · `agency_users.password_hash` (partner) |
| Hash | scrypt (`N=16384, r=8, p=1`), salt 16 B, key 64 B — `admin/lib/password.ts` |
| Stored format | `scrypt$16384$8$1$<salt b64url>$<key b64url>` |
| Session | a row in `dashboard_sessions` + an httpOnly cookie |
| Cookie | `sensoria_admin_session` (24 h) · `sensoria_partner_session` (7 d) |

Schema: `supabase/migrations/20261101_dashboard_password_auth.sql`.

**The cookie carries a 32-byte random token; the database stores only its
SHA-256.** A dump of `dashboard_sessions` therefore yields no usable cookie,
and revoking a row logs that browser out on its very next request (no JWT to
wait out).

Two separate front doors stay intact: `/admin` only accepts an admin cookie
whose email is in `admin_users`; `/partner` only accepts a partner cookie whose
email is in `agency_users`. A partner can never reach the admin gate, even if
they somehow learn the URL.

**Temporary passwords.** A password set by someone else (an Owner creating an
admin or an agency login) sets `must_change_password = true`. That member is
redirected to `/admin/account` or `/partner/account` — and nowhere else — until
they pick their own. Requirement: the server refuses to render any other page
of the panel while the flag is set.

**MFA is gone.** TOTP was a Supabase Auth feature; with database passwords there
is no second factor unless we build TOTP ourselves (RFC 6238, needs a QR
enrollment UI and a `totp_secret` column). Compensations already in place:
24-hour admin sessions, per-email/IP rate limiting, scrypt work factor, an
audit row for every outcome, and the `must_change_password` forcing function.
If you need MFA back, treat it as a feature to build — do not point this
dashboard at Supabase Auth again without moving the credentials back.

---

## 2. Password policy, hashing, and resets

Policy (`admin/lib/password.ts` → `passwordProblem()`), enforced server-side on
every set — first password, reset, and self-service change:

| Rule | Value |
|---|---|
| Minimum length | 12 |
| Maximum length | 200 (scrypt cost scales with input) |
| Character classes | lower **and** upper **and** digit **and** symbol |
| Reuse | the new password must differ from the current one |
| Leaked-password check | **not** implemented (needs a network call to a Pwned Passwords style API) |

### Where a password is set

| Who | Path |
|---|---|
| Owner → admin / Support | `/admin/team` → “Add an admin or reset a password” (submitting an existing email resets it) |
| Owner → agency login | `/admin/agencies/<id>` → “Partner logins” (submitting an existing email resets it) |
| Admin or partner themselves | `/admin/account` · `/partner/account` (asks for the current password) |
| Break-glass / first Owner / lockout | `node scripts/set-password.mjs admin <email> '<password>' [--role owner\|support] [--temp]` |

Every reset revokes all live sessions of that email. A self-service change keeps
the browser that performed it signed in and drops the rest.

`scripts/set-password.mjs` writes the exact same hash format as the app; use it
when nobody can get into the dashboard. It reads `NEXT_PUBLIC_SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` from the environment or `admin/.env.local`.

---

## 3. Login rate limiting (shipped in code)

`admin/app/admin/login/actions.ts` and `admin/app/partner/login/actions.ts`
rate limit **before** any hash comparison (`admin/lib/rate-limit.ts`):

- **Per email**: 5 failed attempts / 10 min → temporarily locked out.
- **Per IP**: same window — defeats one attacker spraying many addresses.
- **Global**: 30 failures / 10 min — defeats distributed guesses against the
  small allowlist.
- Allowlist pre-check: an email that is not in `admin_users` / `agency_users`
  never gets a hash comparison, and still burns one scrypt run
  (`burnPasswordCheck`) so response time does not reveal whether the account
  exists.
- Every blocked, failed, and successful attempt lands in `admin_audit_log`
  (`login_rate_limited`, `login_failed`, `login_succeeded`).

The limiter is in-memory (single pm2 process; restart clears counters). If you
ever scale the dashboard to multiple instances, swap `recordFailure` /
`checkAllowed` for a Redis-backed limiter — the interface stays the same. For
defense in depth you can additionally set a per-IP limit on the aaPanel reverse
proxy / fail2ban in front of port 3100.

---

## 4. Audit log (shipped in code)

- Table: `public.admin_audit_log` — created by
  `supabase/migrations/20260913_admin_audit_log.sql`. Append-only: no
  UPDATE/DELETE policies exist, so application code cannot rewrite history.
  INSERTs go through the service role from server actions.
- Helper: `writeAudit()` in `admin/lib/audit.ts` — fire-and-forget; an audit
  failure never breaks the user-facing action (logged to pm2 stderr instead).
  Values are never logged, and keys matching /password|secret|token|key|nonce/i
  are stripped from metadata.
- Reviewed at **`/admin/audit`** — filter by action or actor, click a row for
  the full metadata drawer.
- Retention: 365 days, pruned nightly by `pg_cron` job `trim-admin-audit-log`
  (verify: `SELECT * FROM cron.job WHERE jobname = 'trim-admin-audit-log';`).

**Auth actions covered:** `login_succeeded`, `login_failed`,
`login_rate_limited`, `logout`, `password_changed`, `password_set` (Owner sets
or resets someone else's), plus every team change (add, role change, removal).

---

## 5. First-run checklist (new deployment)

```text
[ ] Run supabase/migrations/20261101_dashboard_password_auth.sql  ← passwords + sessions
[ ] Run supabase/migrations/20260913_admin_audit_log.sql
[ ] Run supabase/migrations/20260913_admin_roles.sql (creates the role column + single-Owner trigger)
[ ] node scripts/set-password.mjs admin <owner email> '<password>' --role owner
[ ] cp .env.example .env.local and fill NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
[ ] npm run build && pm2 restart sensoria-admin
[ ] Sign in at /admin/login, confirm you are forced to /admin/account (temp password path works end to end)
[ ] Add the Support admin(s) from /admin/team with a temporary password
[ ] Create agency logins from /admin/agencies/<id> (the contact email becomes the partner login)
[ ] Confirm /partner/login works for one agency and cannot open /admin
[ ] Do one failing login + one successful login; verify both rows in /admin/audit
[ ] Confirm cron jobs exist: prune-dashboard-sessions, trim-admin-audit-log,
    expire-stale-subscriptions, prune-old-locations,
    alert-stale-pending-transactions, weekly-digest
```

### Verifying the rollout locally before deploy

```bash
cd admin
npm run typecheck && npm run build
```

The dashboard refuses to sign anyone in until the migration exists — the login
action answers `?error=server` and pm2 logs
`admin_users has no password_hash — run supabase/migrations/20261101_...`.
That is deliberate: a half-migrated rollout must fail closed.

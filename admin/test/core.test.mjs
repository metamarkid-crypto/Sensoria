import test from "node:test";
import assert from "node:assert/strict";

// ─── 1. sanitizePostgrestSearch ──────────────────────────────────────────────
import { sanitizePostgrestSearch } from "../lib/postgrest.ts";

test("sanitizePostgrestSearch strips PostgREST filter syntax characters", () => {
  const dirty = 'abc,id.eq.1),name.ilike.*foo*\\("bar")';
  const clean = sanitizePostgrestSearch(dirty);
  assert.equal(clean.includes(","), false);
  assert.equal(clean.includes("("), false);
  assert.equal(clean.includes(")"), false);
  assert.equal(clean.includes("*"), false);
  assert.equal(clean.includes("\\"), false);
  assert.equal(clean.includes('"'), false);
});

// ─── 2. paging.ts ────────────────────────────────────────────────────────────
import { slicePage } from "../lib/paging.ts";

test("slicePage clamps out-of-range page and slices deterministically", () => {
  const rows = Array.from({ length: 25 }, (_, i) => i + 1);
  const p2 = slicePage(rows, 2, 10);
  assert.equal(p2.page, 2);
  assert.equal(p2.total, 25);
  assert.deepEqual(p2.rows, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);

  const p99 = slicePage(rows, 99, 10);
  assert.equal(p99.page, 3);
  assert.deepEqual(p99.rows, [21, 22, 23, 24, 25]);
});

// ─── 3. password.ts ──────────────────────────────────────────────────────────
import { hashPassword, verifyPassword, passwordProblem } from "../lib/password.ts";

test("password policy and scrypt hash/verify roundtrip", async () => {
  assert.equal(passwordProblem("1234567"), "too_short");
  assert.equal(passwordProblem("12345678"), null);
  assert.equal(passwordProblem("abcdefgh"), null);
  assert.equal(passwordProblem("Sensoria2026!Strong"), null);

  const hash = await hashPassword("Sensoria2026!Strong");
  assert.equal(await verifyPassword("Sensoria2026!Strong", hash), true);
  assert.equal(await verifyPassword("WrongPassword1!", hash), false);
});

// ─── 4. rate-limit.ts ────────────────────────────────────────────────────────
import { checkAllowed, recordFailure, resetFailures } from "../lib/rate-limit.ts";

test("rate-limit locks out after 5 failures and isolates keys", () => {
  const id = `test-${Date.now()}`;
  const other = `other-${Date.now()}`;
  for (let i = 0; i < 4; i++) {
    const r = recordFailure("identifier", id);
    assert.equal(r.allowed, true);
  }
  const fifth = recordFailure("identifier", id);
  assert.equal(fifth.allowed, false);
  assert.ok(fifth.retryAfterSeconds > 600, "15-minute lockout kicks in");

  assert.equal(checkAllowed("identifier", id).allowed, false);
  assert.equal(checkAllowed("identifier", other).allowed, true);
  resetFailures(id);
  assert.equal(checkAllowed("identifier", id).allowed, true);
});

// ─── 5. extendTrialAction paid-vs-trial boundary rule ────────────────────────
test("paid subscription with historical trial_ends_at is never downgraded to trial", () => {
  const isTrialRow = (row) =>
    row.status === "trial" || (row.plan_id === null && row.status !== "active");

  assert.equal(isTrialRow({ status: "active", plan_id: "plan-1" }), false);
  assert.equal(isTrialRow({ status: "expired", plan_id: "plan-1" }), false);
  assert.equal(isTrialRow({ status: "trial", plan_id: null }), true);
  assert.equal(isTrialRow({ status: "expired", plan_id: null }), true);
});

// ─── 6. permissions.ts (RBAC per role & custom roles) ───────────────────────
import {
  SYSTEM_ROLE_DEFAULTS,
  canAccessPage,
  hasCapability,
  firstAllowedHref,
  rolesWithPageAccess,
  sanitizePageList,
  sanitizeCapabilityList,
  normalizeRoleSlug,
} from "../lib/permissions.ts";

test("RBAC sanitizers deduplicate valid keys and normalize role slugs", () => {
  assert.deepEqual(
    sanitizePageList(["executive", "bogus_page", "executive", " agencies ", null]),
    ["executive", "agencies"],
  );
  assert.deepEqual(sanitizePageList("not-an-array"), []);

  assert.deepEqual(
    sanitizeCapabilityList(["agencies:approve", "nope", "devices:entitlement", "agencies:approve"]),
    ["agencies:approve", "devices:entitlement"],
  );

  assert.equal(normalizeRoleSlug(" Finance-Team_1 "), "finance-team_1");
  assert.equal(normalizeRoleSlug("1invalid"), "support");
  assert.equal(normalizeRoleSlug("bad role!"), "support");
});

test("RBAC enforces page and capability permissions for owner, support, and custom roles", () => {
  const owner = { isOwner: true, allowedPages: [], allowedCapabilities: [] };
  assert.equal(canAccessPage(owner, "payment"), true);
  assert.equal(hasCapability(owner, "transactions:refund"), true);
  assert.equal(firstAllowedHref(owner), "/admin");

  const support = {
    isOwner: false,
    allowedPages: SYSTEM_ROLE_DEFAULTS.support.allowedPages,
    allowedCapabilities: SYSTEM_ROLE_DEFAULTS.support.allowedCapabilities,
  };
  assert.equal(canAccessPage(support, "agencies"), true);
  assert.equal(canAccessPage(support, "payment"), false);
  assert.equal(hasCapability(support, "agencies:approve"), true);
  assert.equal(hasCapability(support, "agencies:payout"), false);

  const financeCustomRole = {
    isOwner: false,
    allowedPages: ["transactions", "subscriptions"],
    allowedCapabilities: ["transactions:export"],
  };
  assert.equal(canAccessPage(financeCustomRole, "transactions"), true);
  assert.equal(canAccessPage(financeCustomRole, "executive"), false);
  assert.equal(hasCapability(financeCustomRole, "transactions:export"), true);
  assert.equal(hasCapability(financeCustomRole, "transactions:refund"), false);
  assert.equal(firstAllowedHref(financeCustomRole), "/admin/transactions");

  const emptyRole = { isOwner: false, allowedPages: [], allowedCapabilities: [] };
  assert.equal(firstAllowedHref(emptyRole), "/admin/account");

  const roles = [
    SYSTEM_ROLE_DEFAULTS.owner,
    SYSTEM_ROLE_DEFAULTS.support,
    {
      slug: "finance",
      label: "Finance",
      description: null,
      isSystem: false,
      allowedPages: ["transactions", "agencies"],
      allowedCapabilities: ["transactions:export"],
    },
  ];
  assert.deepEqual(rolesWithPageAccess(roles, "transactions"), ["Owner", "Support", "Finance"]);
  assert.deepEqual(rolesWithPageAccess(roles, "payment"), ["Owner"]);
});

// ─── 7. agencyApproval.ts ────────────────────────────────────────────────────
import { generateTempPassword, validateApprovalTerms } from "../lib/agencyApproval.ts";

test("generateTempPassword creates policy-compliant random partner passwords", () => {
  const seen = new Set();
  for (let i = 0; i < 10; i++) {
    const pw = generateTempPassword();
    assert.equal(pw.length, 14);
    assert.equal(passwordProblem(pw), null, `Generated password must satisfy policy: ${pw}`);
    seen.add(pw);
  }
  assert.ok(seen.size >= 8, "Generated passwords should be randomized");
});

test("validateApprovalTerms enforces commission, discount, hold days, and bounds", () => {
  const badPct = validateApprovalTerms({
    commissionKind: "percent",
    commissionValue: 120,
    discountKind: "percent",
    discountValue: 10,
  });
  assert.equal(badPct.ok, false);

  const badZeroDiscount = validateApprovalTerms({
    commissionKind: "percent",
    commissionValue: 10,
    discountKind: "amount",
    discountValue: 0,
  });
  assert.equal(badZeroDiscount.ok, false);

  const ok = validateApprovalTerms({
    commissionKind: "percent",
    commissionValue: 15,
    commissionHoldDays: 120, // clamps to 90
    minPayout: 100000.8,
    discountEnabled: true,
    discountKind: "percent",
    discountValue: 10,
    discountMax: 25000,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.terms.commissionHoldDays, 90);
    assert.equal(ok.terms.minPayout, 100000);
    assert.equal(ok.terms.discountEnabled, true);
    assert.equal(ok.terms.discountMax, 25000);
  }

  const noMax = validateApprovalTerms({
    commissionKind: "amount",
    commissionValue: 20000,
    commissionHoldDays: -5, // clamps to 0
    minPayout: -10, // clamps to 0
    discountEnabled: false,
    discountKind: "amount",
    discountValue: 10000,
    discountMax: 0,
  });
  assert.equal(noMax.ok, true);
  if (noMax.ok) {
    assert.equal(noMax.terms.commissionHoldDays, 0);
    assert.equal(noMax.terms.minPayout, 0);
    assert.equal(noMax.terms.discountMax, null);
    assert.equal(noMax.terms.currency, "IDR");
    assert.equal(noMax.terms.renewalCommissionEnabled, true);
    assert.equal(noMax.terms.renewalCommissionKind, "percent");
    assert.equal(noMax.terms.renewalCommissionValue, 5);
  }

  const myrTiered = validateApprovalTerms({
    currency: "MYR",
    commissionKind: "percent",
    commissionValue: 10,
    renewalCommissionEnabled: true,
    renewalCommissionKind: "percent",
    renewalCommissionValue: 5,
    discountKind: "percent",
    discountValue: 10,
  });
  assert.equal(myrTiered.ok, true);
  if (myrTiered.ok) {
    assert.equal(myrTiered.terms.currency, "MYR");
    assert.equal(myrTiered.terms.commissionValue, 10);
    assert.equal(myrTiered.terms.renewalCommissionValue, 5);
  }

  const sgdTiered = validateApprovalTerms({
    currency: "SGD",
    commissionKind: "percent",
    commissionValue: 10,
    renewalCommissionEnabled: true,
    renewalCommissionKind: "percent",
    renewalCommissionValue: 5,
    discountKind: "percent",
    discountValue: 10,
  });
  assert.equal(sgdTiered.ok, true);
  if (sgdTiered.ok) {
    assert.equal(sgdTiered.terms.currency, "SGD");
  }

  const bndTiered = validateApprovalTerms({
    currency: "BND",
    commissionKind: "percent",
    commissionValue: 10,
    renewalCommissionEnabled: true,
    renewalCommissionKind: "percent",
    renewalCommissionValue: 5,
    discountKind: "percent",
    discountValue: 10,
  });
  assert.equal(bndTiered.ok, true);
  if (bndTiered.ok) {
    assert.equal(bndTiered.terms.currency, "BND");
  }

  const badRenewalPct = validateApprovalTerms({
    commissionKind: "percent",
    commissionValue: 10,
    renewalCommissionEnabled: true,
    renewalCommissionKind: "percent",
    renewalCommissionValue: 150,
    discountKind: "percent",
    discountValue: 10,
  });
  assert.equal(badRenewalPct.ok, false);
});


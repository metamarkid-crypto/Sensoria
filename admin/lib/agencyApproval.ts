import { randomBytes } from "node:crypto";

const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const LOWER = "abcdefghijkmnopqrstuvwxyz";
const DIGITS = "23456789";
const SYMBOLS = "@#$%&*!";
const ALL = UPPER + LOWER + DIGITS + SYMBOLS;

function pickChar(alphabet: string): string {
  const b = randomBytes(1)[0];
  return alphabet[b % alphabet.length];
}

function meetsPolicy(candidate: string): boolean {
  return (
    candidate.length >= 12 &&
    /[A-Z]/.test(candidate) &&
    /[a-z]/.test(candidate) &&
    /[0-9]/.test(candidate) &&
    /[^A-Za-z0-9]/.test(candidate)
  );
}

/**
 * Generates a policy-compliant 14-character temporary partner password
 * (upper, lower, digit, symbol — verified against PASSWORD_MIN_LENGTH=12).
 */
export function generateTempPassword(): string {
  const chars = [
    pickChar(UPPER),
    pickChar(UPPER),
    pickChar(LOWER),
    pickChar(LOWER),
    pickChar(DIGITS),
    pickChar(DIGITS),
    pickChar(SYMBOLS),
  ];
  while (chars.length < 14) {
    chars.push(pickChar(ALL));
  }
  // Fisher-Yates shuffle using crypto randomBytes
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomBytes(1)[0] % (i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  const candidate = chars.join("");
  return meetsPolicy(candidate) ? candidate : "Sensoria#2026!";
}

export interface ApprovalCommercialInput {
  currency?: "IDR" | "MYR" | "SGD" | "BND" | "USD";
  commissionKind: "percent" | "amount";
  commissionValue: number;
  renewalCommissionEnabled?: boolean;
  renewalCommissionKind?: "percent" | "amount";
  renewalCommissionValue?: number;
  commissionHoldDays: number;
  minPayout: number;
  discountEnabled: boolean;
  discountKind: "percent" | "amount";
  discountValue: number;
  discountMax: number | null;
}

export function validateApprovalTerms(raw: Partial<ApprovalCommercialInput>): {
  ok: true;
  terms: Required<ApprovalCommercialInput>;
} | {
  ok: false;
  message: string;
} {
  const currency =
    raw.currency === "MYR" || raw.currency === "SGD" || raw.currency === "BND" || raw.currency === "USD"
      ? raw.currency
      : "IDR";
  const commissionKind = raw.commissionKind === "amount" ? "amount" : "percent";
  const commissionValue = Number(raw.commissionValue ?? 10);
  if (
    !Number.isFinite(commissionValue) ||
    commissionValue <= 0 ||
    (commissionKind === "percent" && commissionValue > 100)
  ) {
    return { ok: false, message: "Nilai komisi tidak valid." };
  }

  const renewalCommissionEnabled =
    raw.renewalCommissionEnabled === undefined ? true : Boolean(raw.renewalCommissionEnabled);
  const renewalCommissionKind =
    raw.renewalCommissionKind === "amount" ? "amount" : "percent";
  const renewalCommissionValue = Number(raw.renewalCommissionValue ?? 5);
  if (
    renewalCommissionEnabled &&
    (!Number.isFinite(renewalCommissionValue) ||
      renewalCommissionValue < 0 ||
      (renewalCommissionKind === "percent" && renewalCommissionValue > 100))
  ) {
    return { ok: false, message: "Nilai komisi perpanjangan tidak valid." };
  }

  const discountKind = raw.discountKind === "amount" ? "amount" : "percent";
  const discountValue = Number(raw.discountValue ?? 10);
  if (
    !Number.isFinite(discountValue) ||
    discountValue <= 0 ||
    (discountKind === "percent" && discountValue > 100)
  ) {
    return { ok: false, message: "Nilai diskon tidak valid." };
  }

  const commissionHoldDays = Math.min(90, Math.max(0, Math.floor(Number(raw.commissionHoldDays ?? 7))));
  const minPayout = Math.max(0, Math.floor(Number(raw.minPayout ?? 0)));
  const discountMax =
    raw.discountMax != null && Number.isFinite(Number(raw.discountMax)) && Number(raw.discountMax) > 0
      ? Math.floor(Number(raw.discountMax))
      : null;

  return {
    ok: true,
    terms: {
      currency,
      commissionKind,
      commissionValue,
      renewalCommissionEnabled,
      renewalCommissionKind,
      renewalCommissionValue: Math.max(0, renewalCommissionValue),
      commissionHoldDays,
      minPayout,
      discountEnabled: Boolean(raw.discountEnabled),
      discountKind,
      discountValue,
      discountMax,
    },
  };
}


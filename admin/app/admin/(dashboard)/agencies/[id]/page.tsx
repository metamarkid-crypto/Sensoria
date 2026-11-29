import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ArrowLeft,
  Ban,
  Building2,
  CreditCard,
  ShieldAlert,
  ShieldCheck,
  Users,
  Wallet,
} from "lucide-react";
import { gateAdminPage } from "@/lib/auth";
import { hasCapability } from "@/lib/permissions";
import { listAdminRoles } from "@/lib/roles";
import ForbiddenView from "@/components/ForbiddenView";
import { Card, EmptyState, StatCard, fmtDate, fmtIDR } from "@/components/ui";
import { Pagination, parsePage, type QueryParams } from "@/components/TableNav";
import {
  getAgency,
  getAgencyBlocks,
  getAgencyCommissions,
  getAgencyRateOverrides,
  getAgencyReferrals,
  getEligibleCommissions,
  num,
  type CommissionStatus,
} from "@/lib/agencies";
import {
  approveReviewCommissionAction,
  createPayoutAction,
  deleteAgencyRateOverrideAction,
  releaseCommissionsAction,
  removeMemberAction,
  setStatusAction,
  toggleDiscountAction,
  unblockDeviceAction,
  updateAgencyAction,
  voidReviewCommissionAction,
} from "../actions";
import {
  AddMemberModalButton,
  AddRateOverrideModalButton,
  BlockDeviceModalButton,
} from "./AgencyDetailModals";

export const metadata = { title: "Agency — Sensoria Admin" };
export const dynamic = "force-dynamic";

const COMMISSION_PAGE_SIZE = 10;

const NOTICE: Record<string, { ok: boolean; text: string }> = {
  created: { ok: true, text: "Agency created — code issued automatically." },
  updated: { ok: true, text: "Commercial terms saved. They apply to future sales only." },
  discount_on: { ok: true, text: "Discount enabled for new checkouts." },
  discount_off: { ok: true, text: "Discount disabled — the code still records referrals at full price." },
  status_active: { ok: true, text: "Agency resumed — new referrals are accepted again." },
  status_paused: { ok: true, text: "Agency paused — new referrals are refused; the ledger is intact." },
  status_terminated: { ok: true, text: "Agency terminated. History and unpaid commissions are kept." },
  member_added: {
    ok: true,
    text: "Partner login saved — they must change it at first sign-in.",
  },
  member_removed: { ok: true, text: "Partner login removed — dashboard access revoked." },
  blocked: { ok: true, text: "Device blocked for this agency." },
  unblocked: { ok: true, text: "Device unblocked." },
  released: { ok: true, text: "Commissions updated." },
  payout: { ok: true, text: "Payout recorded — eligible commissions marked paid." },
  owner: { ok: false, text: "Role akun Anda belum memiliki izin untuk aksi tersebut." },
  value: { ok: false, text: "Commission / discount value is out of range." },
  update: { ok: false, text: "Update failed — check the server logs." },
  status: { ok: false, text: "Unknown status." },
  email: { ok: false, text: "That doesn’t look like a valid email address." },
  member: { ok: false, text: "Could not link that login." },
  invite: { ok: false, text: "Could not link that login — check the email is not used by another agency." },
  password: {
    ok: false,
    text: "Password too weak — minimum 12 characters with upper case, lower case, a digit and a symbol.",
  },
  device: { ok: false, text: "That is not a valid device id." },
  block: { ok: false, text: "Could not change the blocklist." },
  release: { ok: false, text: "Could not release commissions." },
  review: { ok: false, text: "Could not update review commission." },
  nothing: { ok: false, text: "Nothing to pay out — no eligible commission yet." },
  min_payout: { ok: false, text: "Eligible balance has not reached this agency's minimum payout." },
  payout_failed: { ok: false, text: "Payout failed and was rolled back — commissions stay eligible." },
  missing: { ok: false, text: "That agency no longer exists." },
};

const ERROR_NOTICE: Record<string, { ok: false; text: string }> = {
  payout: { ok: false, text: "Payout failed and was rolled back — commissions stay eligible." },
};

const STATUS_STYLE: Record<string, string> = {
  active: "border-[var(--green-line)] bg-[var(--green-050)] text-[var(--green-strong)]",
  paused: "border-[var(--amber-line)] bg-[var(--amber-tint)] text-[var(--amber-strong)]",
  terminated: "border-[var(--red-line)] bg-[var(--red-tint)] text-[var(--red-strong)]",
};

const COMMISSION_STYLE: Record<CommissionStatus, string> = {
  pending: "border-[var(--amber-line)] bg-[var(--amber-tint)] text-[var(--amber-strong)]",
  eligible: "border-[var(--blue-line)] bg-[var(--blue-tint)] text-[var(--blue-strong)]",
  paid: "border-[var(--green-line)] bg-[var(--green-050)] text-[var(--green-strong)]",
  review: "border-[var(--primary-line)] bg-[var(--primary-050)] text-[var(--primary-strong)]",
  void: "border-[var(--line-on-cream)] bg-[var(--chip)] text-ink-2",
};

export default async function AgencyDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<QueryParams>;
}) {
  const [gate, rolesRes] = await Promise.all([gateAdminPage("agencies"), listAdminRoles()]);
  if (!gate.allowed) {
    return <ForbiddenView admin={gate.admin} pageKey="agencies" roles={rolesRes.roles} />;
  }
  const admin = gate.admin;
  const canManagePayout = hasCapability(admin, "agencies:payout");
  const canApprove = hasCapability(admin, "agencies:approve");

  const { id } = await params;
  const sp = await searchParams;

  const { agency, code, members, summary, payouts } = await getAgency(id);
  if (!agency) notFound();

  const page = parsePage(sp.page);
  const refPage = parsePage(sp.refPage);
  const statusFilter = typeof sp.status === "string" ? sp.status : "";
  const [commissions, referrals, blocks, eligible, rateOverrides] = await Promise.all([
    getAgencyCommissions(id, { page, pageSize: COMMISSION_PAGE_SIZE, status: statusFilter }),
    getAgencyReferrals(id, { page: refPage, pageSize: 10 }),
    getAgencyBlocks(id),
    getEligibleCommissions(id),
    getAgencyRateOverrides(id),
  ]);

  const eligibleTotal = eligible.reduce((sum, c) => sum + num(c.commission_amount), 0);
  const errKey = typeof sp.err === "string" ? sp.err : "";
  const okKey = typeof sp.ok === "string" ? sp.ok : "";
  const notice = errKey
    ? ERROR_NOTICE[errKey] ?? (NOTICE[errKey] ? { ok: false, text: NOTICE[errKey].text } : { ok: false, text: "Action failed." })
    : okKey
      ? NOTICE[okKey]
      : undefined;

  return (
    <div className="w-full space-y-6">
      <header className="space-y-3">
        <Link
          href="/admin/agencies"
          className="inline-flex items-center gap-1.5 text-xs font-bold text-ink-2 hover:text-primary-deep"
        >
          <ArrowLeft size={13} /> Semua agencies
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 font-display text-2xl font-bold text-ink">
              <Building2 size={24} className="text-primary" />
              {agency.name}
            </h1>
            <p className="mt-1 text-sm text-ink-2">
              {agency.kind} · {agency.contact_email}
              {agency.city ? ` · ${agency.city}` : ""}
              {agency.currency ? ` · Default ${agency.currency}` : ""}
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <span
              className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-bold uppercase tracking-wide ${STATUS_STYLE[agency.status]}`}
            >
              {agency.status}
            </span>
            <div className="rounded-[16px] border border-[var(--primary-line)] bg-[var(--primary-050)] px-3.5 py-2 text-right">
              <p className="text-[10px] font-bold uppercase tracking-wider text-ink-2">Referral code</p>
              <p className="font-mono text-base font-bold text-[var(--primary-strong)]">
                {code?.code ?? "—"}
              </p>
            </div>
          </div>
        </div>
      </header>

      {notice ? (
        <div
          className={
            notice.ok
              ? "rounded-[16px] border border-[var(--green-line)] bg-[var(--green-050)] px-4 py-3 text-sm font-semibold text-[var(--green-strong)]"
              : "rounded-[16px] border border-[var(--amber-line)] bg-[var(--amber-tint)] px-4 py-3 text-sm font-semibold text-[var(--amber-strong)]"
          }
          role="status"
        >
          {notice.text}
        </div>
      ) : null}

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Settled referrals"
          value={num(summary?.settled_referrals).toLocaleString("id-ID")}
        />
        <StatCard label="Gross paid" value={fmtIDR(num(summary?.gross_paid))} />
        <StatCard
          accent
          label="Held commission"
          value={fmtIDR(
            num(summary?.commission_pending) +
              num(summary?.commission_eligible) +
              num(summary?.commission_review),
          )}
        />
        <StatCard label="Paid commission" value={fmtIDR(num(summary?.commission_paid))} />
      </section>

      {canManagePayout ? (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card
            title={
              <h2 className="flex items-center gap-2 font-display text-[17px] font-bold text-ink">
                <CreditCard size={17} className="text-primary" /> Commercial terms &amp; Tiered Fee
              </h2>
            }
            action={<AddRateOverrideModalButton agencyId={agency.id} />}
          >
            <form action={updateAgencyAction} className="space-y-3">
              <input type="hidden" name="agency_id" value={agency.id} />
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="sm:col-span-2">
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Mata Uang Default Mitra
                  </span>
                  <select
                    name="currency"
                    defaultValue={agency.currency ?? "IDR"}
                    className="glass-input"
                  >
                    <option value="IDR">IDR — Indonesia (Rupiah)</option>
                    <option value="MYR">MYR — Malaysia (Ringgit)</option>
                    <option value="SGD">SGD — Singapura (Singapore Dollar)</option>
                    <option value="BND">BND — Brunei (Brunei Dollar)</option>
                    <option value="USD">USD — Internasional (US Dollar)</option>
                  </select>
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Fee Pembelian Pertama
                  </span>
                  <select name="commission_kind" defaultValue={agency.commission_kind} className="glass-input">
                    <option value="percent">Percent (%)</option>
                    <option value="amount">Fixed (Nominal)</option>
                  </select>
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Nilai Fee Pertama
                  </span>
                  <input
                    name="commission_value"
                    type="number"
                    step="0.01"
                    min="0.01"
                    defaultValue={Number(agency.commission_value)}
                    className="glass-input"
                  />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Fee Perpanjangan (1, 6, &amp; 12 bln)
                  </span>
                  <select
                    name="renewal_commission_kind"
                    defaultValue={agency.renewal_commission_kind ?? "percent"}
                    className="glass-input"
                  >
                    <option value="percent">Percent (%)</option>
                    <option value="amount">Fixed (Nominal)</option>
                  </select>
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Nilai Fee Perpanjangan
                  </span>
                  <input
                    name="renewal_commission_value"
                    type="number"
                    step="0.01"
                    min="0"
                    defaultValue={Number(agency.renewal_commission_value ?? 5)}
                    className="glass-input"
                  />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Hold before eligible (days)
                  </span>
                  <input
                    name="commission_hold_days"
                    type="number"
                    min="0"
                    max="90"
                    defaultValue={agency.commission_hold_days}
                    className="glass-input"
                  />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Max referrals (blank = ∞)
                  </span>
                  <input
                    name="max_referrals"
                    type="number"
                    min="1"
                    defaultValue={agency.max_referrals ?? ""}
                    className="glass-input"
                  />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Discount type
                  </span>
                  <select name="discount_kind" defaultValue={agency.discount_kind} className="glass-input">
                    <option value="percent">Percent (%)</option>
                    <option value="amount">Fixed (IDR)</option>
                  </select>
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Discount value
                  </span>
                  <input
                    name="discount_value"
                    type="number"
                    step="0.01"
                    min="0.01"
                    defaultValue={Number(agency.discount_value)}
                    className="glass-input"
                  />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Max discount (IDR)
                  </span>
                  <input
                    name="discount_max"
                    type="number"
                    min="1"
                    defaultValue={agency.discount_max != null ? Number(agency.discount_max) : ""}
                    className="glass-input"
                  />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Min device age (hours)
                  </span>
                  <input
                    name="min_device_age_hours"
                    type="number"
                    min="0"
                    max="720"
                    defaultValue={agency.min_device_age_hours}
                    className="glass-input"
                  />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Review after N/day
                  </span>
                  <input
                    name="daily_review_threshold"
                    type="number"
                    min="1"
                    max="1000"
                    defaultValue={agency.daily_review_threshold}
                    className="glass-input"
                  />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Min payout (IDR)
                  </span>
                  <input
                    name="min_payout"
                    type="number"
                    min="0"
                    defaultValue={Number(agency.min_payout)}
                    className="glass-input"
                  />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">City</span>
                  <input name="city" defaultValue={agency.city ?? ""} className="glass-input" />
                </label>
                <label>
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">PIC / phone</span>
                  <input
                    name="contact_phone"
                    defaultValue={agency.contact_phone ?? ""}
                    className="glass-input"
                    placeholder="0812…"
                  />
                </label>
              </div>
              <label className="flex items-center gap-2 text-sm font-medium text-ink">
                <input
                  type="checkbox"
                  name="renewal_commission_enabled"
                  defaultChecked={agency.renewal_commission_enabled ?? true}
                  className="h-4 w-4 accent-[#7C5AE8]"
                />
                Aktifkan fee perpanjangan otomatis pada paket 1, 6, dan 12 bulan berikutnya
              </label>
              <label className="flex items-center gap-2 text-sm font-medium text-ink">
                <input
                  type="checkbox"
                  name="discount_enabled"
                  defaultChecked={agency.discount_enabled}
                  className="h-4 w-4 accent-[#7C5AE8]"
                />
                Discount active (off = code still records referrals at full price)
              </label>
              <label className="flex items-center gap-2 text-sm font-medium text-ink">
                <input
                  type="checkbox"
                  name="commission_slots_packs"
                  defaultChecked={agency.commission_slots_packs}
                  className="h-4 w-4 accent-[#7C5AE8]"
                />
                Pay commission on parent-slot packs too
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-ink-soft">Internal note</span>
                <input name="note" defaultValue={agency.note ?? ""} className="glass-input" />
              </label>
              <button type="submit" className="btn-primary">
                Save terms
              </button>
            </form>

            {rateOverrides.length > 0 ? (
              <div className="mt-4 border-t border-[var(--line-on-white)] pt-4">
                <p className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-2">
                  Tarif Khusus per Negara &amp; Durasi ({rateOverrides.length})
                </p>
                <ul className="space-y-2 text-xs">
                  {rateOverrides.map((ov) => (
                    <li
                      key={ov.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[var(--line-on-white)] bg-surface-2 px-3 py-2"
                    >
                      <div>
                        <span className="font-bold text-ink">{ov.currency}</span>
                        <span className="mx-1.5 text-ink-3">·</span>
                        <span className="font-semibold text-ink-2">
                          {ov.duration_months ? `Paket ${ov.duration_months} Bulan` : "Semua Durasi"}
                        </span>
                        <p className="mt-0.5 text-[11px] text-ink-3">
                          Pertama:{" "}
                          <strong>
                            {ov.first_kind === "percent"
                              ? `${num(ov.first_value)}%`
                              : `${ov.currency} ${num(ov.first_value).toLocaleString("id-ID")}`}
                          </strong>{" "}
                          · Perpanjangan:{" "}
                          <strong>
                            {ov.renewal_kind === "percent"
                              ? `${num(ov.renewal_value)}%`
                              : `${ov.currency} ${num(ov.renewal_value).toLocaleString("id-ID")}`}
                          </strong>
                        </p>
                      </div>
                      <form action={deleteAgencyRateOverrideAction}>
                        <input type="hidden" name="agency_id" value={agency.id} />
                        <input type="hidden" name="override_id" value={ov.id} />
                        <button type="submit" className="btn-ghost text-[11px]">
                          Hapus
                        </button>
                      </form>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </Card>

          <div className="space-y-5">
            <Card
              title={
                <h2 className="flex items-center gap-2 font-display text-[17px] font-bold text-ink">
                  <ShieldCheck size={17} className="text-primary" /> Switches
                </h2>
              }
            >
              <div className="space-y-4">
                <form action={toggleDiscountAction} className="flex items-center justify-between gap-3">
                  <input type="hidden" name="agency_id" value={agency.id} />
                  <input type="hidden" name="enabled" value={agency.discount_enabled ? "false" : "true"} />
                  <div>
                    <p className="text-sm font-bold text-ink">Discount</p>
                    <p className="text-xs text-ink-2">
                      {agency.discount_enabled
                        ? `Currently ${agency.discount_kind === "percent" ? `${Number(agency.discount_value)}%` : fmtIDR(Number(agency.discount_value))} off.`
                        : "Off — the code still records the referral at full price."}
                    </p>
                  </div>
                  <button type="submit" className="btn-ghost shrink-0">
                    {agency.discount_enabled ? "Disable discount" : "Enable discount"}
                  </button>
                </form>

                <div className="border-t border-[var(--line-on-white)] pt-3.5">
                  <p className="mb-2 text-sm font-bold text-ink">Agency status</p>
                  <div className="flex flex-wrap gap-2">
                    {(["active", "paused", "terminated"] as const).map((status) => (
                      <form key={status} action={setStatusAction}>
                        <input type="hidden" name="agency_id" value={agency.id} />
                        <input type="hidden" name="status" value={status} />
                        <button
                          type="submit"
                          disabled={agency.status === status}
                          className="btn-ghost"
                        >
                          {status === "active" ? "Resume" : status === "paused" ? "Pause" : "Terminate"}
                        </button>
                      </form>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-ink-3">
                    Pausing blocks NEW claims immediately; settled history and unpaid commissions are kept.
                  </p>
                </div>

                <div className="border-t border-[var(--line-on-white)] pt-3.5">
                  <p className="text-sm font-bold text-ink">Referral code</p>
                  <p className="mt-1 font-mono text-sm font-bold text-primary-deep">
                    {code?.code ?? "—"}
                  </p>
                  <p className="mt-1 text-xs text-ink-3">
                    Generated by the database and permanent — it can be paused but never edited or deleted.
                  </p>
                </div>
              </div>
            </Card>

            <Card
              title={
                <h2 className="flex items-center gap-2 font-display text-[17px] font-bold text-ink">
                  <Wallet size={17} className="text-primary" /> Payout
                </h2>
              }
            >
              <div
                className={
                  agency.payout_bank_name && agency.payout_account_number
                    ? "mb-3 rounded-[14px] border border-[var(--green-line)] bg-[var(--green-050)] px-3.5 py-2.5 text-xs"
                    : "mb-3 rounded-[14px] border border-[var(--amber-line)] bg-[var(--amber-tint)] px-3.5 py-2.5 text-xs"
                }
              >
                {agency.payout_bank_name && agency.payout_account_number ? (
                  <>
                    <p className="font-bold text-[var(--green-strong)]">
                      Rekening Penerima ({agency.payout_method ?? "bank_transfer"}):{" "}
                      {agency.payout_bank_name} ·{" "}
                      <span className="font-mono">{agency.payout_account_number}</span>
                    </p>
                    <p className="mt-0.5 text-ink-2">
                      a.n. <strong>{agency.payout_account_holder ?? "—"}</strong>
                      {agency.payout_swift_code ? ` · SWIFT ${agency.payout_swift_code}` : ""}
                    </p>
                  </>
                ) : (
                  <p className="font-semibold text-[var(--amber-strong)]">
                    Mitra belum mendaftarkan rekening pencairan di Portal Partner (/partner/account).
                  </p>
                )}
              </div>

              <p className="text-sm text-ink-soft">
                Eligible:{" "}
                <strong className="text-[var(--green-strong)]">{fmtIDR(eligibleTotal)}</strong>
                <span className="text-ink-3"> · {eligible.length} row(s)</span>
              </p>
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <form action={releaseCommissionsAction}>
                  <input type="hidden" name="agency_id" value={agency.id} />
                  <button type="submit" className="btn-ghost">
                    Release due commissions
                  </button>
                </form>
                <form action={createPayoutAction} className="flex flex-wrap items-end gap-2">
                  <input type="hidden" name="agency_id" value={agency.id} />
                  {agency.payout_bank_name && agency.payout_account_number ? (
                    <input
                      type="hidden"
                      name="method"
                      value={`${agency.payout_bank_name} · ${agency.payout_account_number} a.n. ${agency.payout_account_holder ?? ""}`}
                    />
                  ) : null}
                  <label>
                    <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-ink-3">
                      Reference
                    </span>
                    <input name="reference" className="glass-input h-9 py-1 text-xs" placeholder="TRF-…" />
                  </label>
                  <button type="submit" disabled={eligible.length === 0} className="btn-primary text-xs">
                    Pay {fmtIDR(eligibleTotal)}
                  </button>
                </form>
              </div>
              <p className="mt-2.5 text-xs text-ink-3">
                Only <code className="rounded bg-[var(--chip)] px-1">eligible</code> rows are paid.
                Pending, review and void rows are never touched.
              </p>

              {payouts.length > 0 ? (
                <ul className="mt-3 space-y-1.5 border-t border-[var(--line-on-white)] pt-3 text-xs">
                  {payouts.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-2 text-ink-2">
                      <span>
                        {fmtDate(p.created_at)} · {p.status}
                      </span>
                      <span className="font-bold text-ink">{fmtIDR(num(p.amount))}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </Card>
          </div>
        </div>
      ) : (
        <p className="text-xs font-medium text-ink-2">
          Anda dapat meninjau data agensi; perubahan kontrak &amp; payout memerlukan izin{" "}
          <code className="font-mono">agencies:payout</code>.
        </p>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Card
          title={
            <h2 className="flex items-center gap-2 font-display text-[17px] font-bold text-ink">
              <Users size={17} className="text-primary" /> Partner logins ({members.length})
            </h2>
          }
          action={canManagePayout ? <AddMemberModalButton agencyId={agency.id} /> : null}
        >
          {members.length === 0 ? (
            <EmptyState>No login linked yet.</EmptyState>
          ) : (
            <ul className="space-y-2.5">
              {members.map((m) => (
                <li key={m.email} className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-medium text-ink">
                    {m.email}{" "}
                    <span className="text-xs font-bold uppercase text-ink-3">{m.role}</span>
                    {!m.password_hash ? (
                      <span className="ml-2 rounded-full border border-[var(--amber-line)] bg-[var(--amber-tint)] px-2 py-0.5 text-[10px] font-bold uppercase text-[var(--amber-strong)]">
                        no password
                      </span>
                    ) : m.must_change_password ? (
                      <span className="ml-2 rounded-full border border-[var(--blue-line)] bg-[var(--blue-tint)] px-2 py-0.5 text-[10px] font-bold uppercase text-[var(--blue-strong)]">
                        temp password
                      </span>
                    ) : null}
                  </span>
                  {canManagePayout ? (
                    <form action={removeMemberAction}>
                      <input type="hidden" name="agency_id" value={agency.id} />
                      <input type="hidden" name="email" value={m.email} />
                      <button
                        type="submit"
                        className="rounded-full bg-[var(--red-tint)] px-2.5 py-1 text-xs font-bold text-[var(--red-strong)]"
                      >
                        Revoke
                      </button>
                    </form>
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          <p className="mt-3 text-xs text-ink-3">
            Passwords are hashed (scrypt) in our database — adding an existing email resets that
            login’s password and revokes its sessions.
          </p>
        </Card>

        <Card
          title={
            <h2 className="flex items-center gap-2 font-display text-[17px] font-bold text-ink">
              <Ban size={17} className="text-[var(--red-strong)]" /> Blocklist ({blocks.length})
            </h2>
          }
          action={canManagePayout ? <BlockDeviceModalButton agencyId={agency.id} /> : null}
        >
          <p className="mb-3 flex items-start gap-2 text-xs text-ink-2">
            <ShieldAlert size={14} className="mt-0.5 shrink-0 text-[var(--amber-strong)]" />
            Blocked devices can never be claimed by this agency. Use it for the agency’s own devices
            and confirmed fraud.
          </p>

          {blocks.length === 0 ? (
            <EmptyState>No blocked devices.</EmptyState>
          ) : (
            <ul className="space-y-1.5 text-xs">
              {blocks.map((b) => (
                <li key={b.child_device_id} className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-semibold text-ink-soft">
                    {b.child_device_id}
                  </span>
                  <span className="text-ink-3">{b.reason}</span>
                  {canManagePayout ? (
                    <form action={unblockDeviceAction}>
                      <input type="hidden" name="agency_id" value={agency.id} />
                      <input type="hidden" name="child_device_id" value={b.child_device_id} />
                      <button type="submit" className="text-xs font-bold text-primary-deep hover:underline">
                        Unblock
                      </button>
                    </form>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card
        title={`Commission ledger (${commissions.total})`}
        action={
          <nav className="flex flex-wrap items-center gap-1 text-xs">
            {[
              { key: "", label: "All" },
              { key: "pending", label: "Pending" },
              { key: "eligible", label: "Eligible" },
              { key: "review", label: "Review" },
              { key: "paid", label: "Paid" },
              { key: "void", label: "Void" },
            ].map(({ key, label }) => (
              <Link
                key={label}
                href={`/admin/agencies/${agency.id}?${new URLSearchParams(
                  key ? { status: key } : {},
                ).toString()}`}
                className={
                  statusFilter === key
                    ? "rounded-full bg-[var(--primary-050)] px-3 py-1 font-bold text-[var(--primary-strong)]"
                    : "rounded-full px-3 py-1 font-semibold text-ink-2 hover:bg-[var(--chip)]"
                }
              >
                {label}
              </Link>
            ))}
          </nav>
        }
      >
        {commissions.rows.length === 0 ? (
          <EmptyState>No commissions yet.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left">
                  <th className="table-head">Date</th>
                  <th className="table-head">Order</th>
                  <th className="table-head">Tier</th>
                  <th className="table-head hidden md:table-cell">Paid</th>
                  <th className="table-head">Commission</th>
                  <th className="table-head">Status</th>
                  <th className="table-head hidden lg:table-cell">Hold until</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line-on-white)]">
                {commissions.rows.map((c) => (
                  <tr key={c.id} className="hover:bg-[var(--row-hover)]">
                    <td className="table-cell text-ink-2">{fmtDate(c.created_at)}</td>
                    <td className="table-cell font-mono text-xs text-ink-soft">{c.transaction_ref}</td>
                    <td className="table-cell">
                      <span
                        className={
                          c.commission_tier === "renewal"
                            ? "inline-flex items-center rounded-full border border-[var(--blue-line)] bg-[var(--blue-tint)] px-2.5 py-0.5 text-[10.5px] font-bold text-[var(--blue-strong)]"
                            : "inline-flex items-center rounded-full border border-[var(--primary-line)] bg-[var(--primary-050)] px-2.5 py-0.5 text-[10.5px] font-bold text-[var(--primary-strong)]"
                        }
                      >
                        {c.commission_tier === "renewal" ? "Perpanjangan" : "Pembelian Pertama"}
                      </span>
                    </td>
                    <td className="table-cell hidden text-ink-soft md:table-cell tabular-nums">
                      {fmtIDR(num(c.paid_amount))}
                      {c.display_currency && c.display_currency !== "IDR" && c.display_paid_amount != null ? (
                        <span className="ml-1 text-xs text-ink-3">
                          ({c.display_currency} {num(c.display_paid_amount).toLocaleString("id-ID")})
                        </span>
                      ) : null}
                      {num(c.discount_amount) > 0 ? (
                        <span className="ml-1 text-xs text-ink-3">
                          (−{fmtIDR(num(c.discount_amount))})
                        </span>
                      ) : null}
                    </td>
                    <td className="table-cell font-bold text-ink tabular-nums">
                      {fmtIDR(num(c.commission_amount))}
                    </td>
                    <td className="table-cell">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold uppercase ${COMMISSION_STYLE[c.status]}`}
                        >
                          {c.status}
                        </span>
                        {canApprove && c.status === "review" ? (
                          <>
                            <form action={approveReviewCommissionAction}>
                              <input type="hidden" name="agency_id" value={agency.id} />
                              <input type="hidden" name="commission_id" value={c.id} />
                              <button
                                type="submit"
                                className="rounded-full border border-[var(--green-line)] bg-[var(--green-050)] px-2 py-0.5 text-[10.5px] font-bold text-[var(--green-strong)]"
                              >
                                Approve
                              </button>
                            </form>
                            <form action={voidReviewCommissionAction}>
                              <input type="hidden" name="agency_id" value={agency.id} />
                              <input type="hidden" name="commission_id" value={c.id} />
                              <button
                                type="submit"
                                className="rounded-full border border-[var(--red-line)] bg-[var(--red-tint)] px-2 py-0.5 text-[10.5px] font-bold text-[var(--red-strong)]"
                              >
                                Void
                              </button>
                            </form>
                          </>
                        ) : null}
                      </div>
                      {(c.risk_flags ?? []).length > 0 ? (
                        <span className="ml-1 text-[10px] font-semibold text-[var(--primary-strong)]">
                          {(c.risk_flags ?? []).join(", ")}
                        </span>
                      ) : null}
                      {c.void_reason ? (
                        <span className="ml-1 text-[10px] text-ink-3">{c.void_reason}</span>
                      ) : null}
                    </td>
                    <td className="table-cell hidden text-xs text-ink-3 lg:table-cell">
                      {fmtDate(c.hold_until)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination
          basePath={`/admin/agencies/${agency.id}`}
          params={sp}
          page={commissions.page}
          pageSize={COMMISSION_PAGE_SIZE}
          total={commissions.total}
          label="commissions"
        />
      </Card>

      <Card title={`Referrals (${referrals.total})`}>
        {referrals.rows.length === 0 ? (
          <EmptyState>No referrals yet.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left">
                  <th className="table-head">Date</th>
                  <th className="table-head">Order</th>
                  <th className="table-head hidden md:table-cell">Price</th>
                  <th className="table-head">Paid</th>
                  <th className="table-head">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line-on-white)]">
                {referrals.rows.map((r) => (
                  <tr key={r.id} className="hover:bg-[var(--row-hover)]">
                    <td className="table-cell text-ink-2">{fmtDate(r.created_at)}</td>
                    <td className="table-cell font-mono text-xs text-ink-soft">{r.transaction_ref}</td>
                    <td className="table-cell hidden text-ink-3 md:table-cell tabular-nums">
                      {fmtIDR(num(r.original_amount))}
                    </td>
                    <td className="table-cell font-semibold text-ink tabular-nums">
                      {fmtIDR(num(r.final_amount))}
                    </td>
                    <td className="table-cell">
                      <span className="text-xs font-bold uppercase text-ink-2">{r.status}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination
          basePath={`/admin/agencies/${agency.id}`}
          params={sp}
          page={referrals.page}
          pageSize={10}
          total={referrals.total}
          label="referrals"
          pageParam="refPage"
        />
      </Card>
    </div>
  );
}

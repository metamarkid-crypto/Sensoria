import Link from "next/link";
import { Building2, ArrowRight } from "lucide-react";
import { gateAdminPage } from "@/lib/auth";
import { hasCapability } from "@/lib/permissions";
import { listAdminRoles } from "@/lib/roles";
import ForbiddenView from "@/components/ForbiddenView";
import { Card, EmptyState, StatCard, fmtIDR } from "@/components/ui";
import { Pagination, hrefWith, parsePage, type QueryParams } from "@/components/TableNav";
import {
  listAgencies,
  listAgencyApplications,
  num,
  type AgencyStatus,
} from "@/lib/agencies";
import ApplicationsPanel from "./ApplicationsPanel";
import CreateAgencyModal from "./CreateAgencyModal";

export const metadata = { title: "Agencies — Sensoria Admin" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 10;

const NOTICE: Record<string, { ok: boolean; text: string }> = {
  created: { ok: true, text: "Agency created — code issued and partner login linked." },
  name: { ok: false, text: "Agency name is too short." },
  email: { ok: false, text: "That doesn’t look like a valid email address." },
  duplicate: { ok: false, text: "That contact email is already used by another agency." },
  insert: { ok: false, text: "Could not create the agency — check the server logs." },
  owner: { ok: false, text: "Role akun Anda belum memiliki izin mengubah kontrak / payout agency." },
  password: {
    ok: false,
    text: "Password too weak — minimum 12 characters with upper case, lower case, a digit and a symbol.",
  },
  id: { ok: false, text: "Unknown agency." },
  missing: { ok: false, text: "That agency no longer exists." },
};

const STATUS_STYLE: Record<AgencyStatus, string> = {
  active: "border-[var(--green-line)] bg-[var(--green-050)] text-[var(--green-strong)]",
  paused: "border-[var(--amber-line)] bg-[var(--amber-tint)] text-[var(--amber-strong)]",
  terminated: "border-[var(--red-line)] bg-[var(--red-tint)] text-[var(--red-strong)]",
};

export default async function AgenciesPage({
  searchParams,
}: {
  searchParams: Promise<QueryParams>;
}) {
  const [gate, rolesRes] = await Promise.all([gateAdminPage("agencies"), listAdminRoles()]);
  if (!gate.allowed) {
    return <ForbiddenView admin={gate.admin} pageKey="agencies" roles={rolesRes.roles} />;
  }
  const admin = gate.admin;
  const canApprove = hasCapability(admin, "agencies:approve");
  const canManagePayout = hasCapability(admin, "agencies:payout");

  const params = await searchParams;
  const page = parsePage(params.page);
  const q = typeof params.q === "string" ? params.q : "";
  const statusFilter = typeof params.status === "string" ? params.status : "";
  const appStatus = typeof params.appStatus === "string" ? params.appStatus : "pending";

  const [result, appsResult] = await Promise.all([
    listAgencies({ page, pageSize: PAGE_SIZE, q, status: statusFilter }),
    listAgencyApplications({ status: appStatus === "all" ? "" : appStatus, page: 1, pageSize: 20 }),
  ]);

  const errKey = typeof params.err === "string" ? params.err : "";
  const okKey = typeof params.ok === "string" ? params.ok : "";
  const notice = errKey
    ? NOTICE[errKey]
      ? { ok: false, text: NOTICE[errKey].text }
      : { ok: false, text: "Action failed." }
    : okKey
      ? NOTICE[okKey]
      : undefined;

  const totals = Object.values(result.summaries).reduce(
    (acc, s) => {
      acc.referrals += num(s.settled_referrals) + num(s.pending_referrals);
      acc.pending += num(s.commission_pending) + num(s.commission_review);
      acc.eligible += num(s.commission_eligible);
      acc.paid += num(s.commission_paid);
      return acc;
    },
    { referrals: 0, pending: 0, eligible: 0, paid: 0 },
  );

  return (
    <div className="w-full space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 font-display text-2xl font-bold text-ink">
            <Building2 size={24} className="text-primary" />
            Agencies
          </h1>
          <p className="mt-1 text-sm text-ink-2">
            Tinjau pendaftaran mitra publik dari <span className="font-mono text-xs">/become-agency/</span>{" "}
            dan kelola kode referal sekolah / terapis aktif.
          </p>
        </div>
        {canManagePayout ? <CreateAgencyModal /> : null}
      </header>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard label="Total Referrals" value={totals.referrals.toLocaleString("id-ID")} />
        <StatCard accent label="Held & Eligible" value={fmtIDR(totals.pending + totals.eligible)} />
        <StatCard label="Commission Paid Out" value={fmtIDR(totals.paid)} />
      </section>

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

      {/* Antrean pengajuan Become Agency publik */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {[
            { key: "pending", label: `Menunggu (${appsResult.pendingCount})` },
            { key: "approved", label: "Disetujui" },
            { key: "rejected", label: "Ditolak" },
            { key: "all", label: "Semua Pengajuan" },
          ].map(({ key, label }) => {
            const active = appStatus === key;
            return (
              <Link
                key={key}
                href={hrefWith("/admin/agencies", params as Record<string, string | undefined>, {
                  appStatus: key,
                })}
                className={
                  active
                    ? "inline-flex h-[34px] items-center rounded-full px-4 font-bold text-white shadow-nav"
                    : "inline-flex h-[34px] items-center rounded-full border border-ink-line bg-surface px-4 font-semibold text-ink-soft hover:bg-[var(--hover-soft)]"
                }
                style={active ? { background: "var(--grad-accent)" } : undefined}
              >
                {label}
              </Link>
            );
          })}
        </div>

        <ApplicationsPanel
          applications={appsResult.applications}
          pendingCount={appsResult.pendingCount}
          migrated={appsResult.migrated}
          canApprove={canApprove}
        />
      </div>

      {/* Daftar agency aktif / terdaftar */}
      <Card
        title={`Appointed agencies (${result.total})`}
        action={
          <nav className="flex flex-wrap items-center gap-1.5 text-xs">
            {[
              { key: "", label: "All" },
              { key: "active", label: "Active" },
              { key: "paused", label: "Paused" },
              { key: "terminated", label: "Terminated" },
            ].map(({ key, label }) => {
              const active = statusFilter === key;
              return (
                <Link
                  key={label}
                  href={hrefWith("/admin/agencies", params as Record<string, string | undefined>, {
                    status: key || undefined,
                    page: undefined,
                  })}
                  className={
                    active
                      ? "rounded-full bg-[var(--primary-050)] px-3 py-1 font-bold text-[var(--primary-strong)]"
                      : "rounded-full px-3 py-1 font-semibold text-ink-2 hover:bg-[var(--chip)]"
                  }
                >
                  {label}
                </Link>
              );
            })}
          </nav>
        }
      >
        <form
          method="get"
          className="mb-4 flex flex-wrap items-end gap-2 rounded-[16px] border border-[var(--line-on-white)] bg-surface-2 p-3"
        >
          <label className="flex-1">
            <span className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-ink-3">
              Search name
            </span>
            <input
              name="q"
              defaultValue={q}
              placeholder="SLB Negeri…"
              className="glass-input"
            />
          </label>
          {statusFilter ? <input type="hidden" name="status" value={statusFilter} /> : null}
          {appStatus ? <input type="hidden" name="appStatus" value={appStatus} /> : null}
          <button type="submit" className="btn-ghost h-[42px]">
            Filter
          </button>
        </form>

        {result.agencies.length === 0 ? (
          <EmptyState>Belum ada agency aktif — setujui pengajuan di atas atau buat manual di bawah.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left">
                  <th className="table-head">Agency</th>
                  <th className="table-head">Code</th>
                  <th className="table-head">Status</th>
                  <th className="table-head hidden md:table-cell">Referrals</th>
                  <th className="table-head hidden md:table-cell">Held</th>
                  <th className="table-head hidden lg:table-cell">Paid</th>
                  <th className="table-head text-right">Open</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line-on-white)]">
                {result.agencies.map((a) => {
                  const summary = result.summaries[a.id];
                  const code = result.codes[a.id];
                  const held =
                    num(summary?.commission_pending) +
                    num(summary?.commission_eligible) +
                    num(summary?.commission_review);
                  return (
                    <tr key={a.id} className="hover:bg-[var(--row-hover)]">
                      <td className="table-cell">
                        <p className="font-semibold text-ink">{a.name}</p>
                        <p className="text-xs text-ink-2">
                          {a.kind} · {a.contact_email}
                        </p>
                      </td>
                      <td className="table-cell font-mono text-xs font-bold text-primary-deep">
                        {code?.code ?? "—"}
                      </td>
                      <td className="table-cell">
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide ${STATUS_STYLE[a.status]}`}
                        >
                          {a.status}
                        </span>
                        {!a.discount_enabled ? (
                          <span className="ml-1.5 text-[10px] font-semibold uppercase tracking-wide text-ink-3">
                            no discount
                          </span>
                        ) : null}
                      </td>
                      <td className="table-cell hidden text-ink-soft md:table-cell">
                        {num(summary?.settled_referrals).toLocaleString("id-ID")}
                        {num(summary?.pending_referrals) > 0 ? (
                          <span className="ml-1 text-xs font-semibold text-[var(--amber-strong)]">
                            +{num(summary?.pending_referrals)} pending
                          </span>
                        ) : null}
                      </td>
                      <td className="table-cell hidden text-ink-soft md:table-cell tabular-nums">
                        {fmtIDR(held)}
                      </td>
                      <td className="table-cell hidden font-semibold text-[var(--green-strong)] lg:table-cell tabular-nums">
                        {fmtIDR(num(summary?.commission_paid))}
                      </td>
                      <td className="table-cell text-right">
                        <Link
                          href={`/admin/agencies/${a.id}`}
                          className="inline-flex items-center gap-1 rounded-full bg-[var(--primary-050)] px-3 py-1 text-xs font-bold text-[var(--primary-strong)] transition hover:opacity-85"
                        >
                          Detail <ArrowRight size={13} />
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <Pagination
          basePath="/admin/agencies"
          params={params}
          page={result.page}
          pageSize={PAGE_SIZE}
          total={result.total}
          label="agencies"
        />
      </Card>
    </div>
  );
}

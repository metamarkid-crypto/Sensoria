import Link from "next/link";
import { Landmark } from "lucide-react";
import { requirePartner } from "@/lib/agencyAuth";
import { createServiceClient } from "@/lib/supabase/server";
import { Card, EmptyState, fmtDate, fmtIDR } from "@/components/ui";
import { Pagination, parsePage, type QueryParams } from "@/components/TableNav";
import { getAgencyCommissions, getPartnerPayouts, num, type AgencyRow } from "@/lib/agencies";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 10;

const LABEL: Record<string, string> = {
  pending: "menunggu",
  eligible: "siap cair",
  paid: "dibayar",
  review: "ditinjau",
  void: "dibatalkan",
};

const STYLE: Record<string, string> = {
  pending: "bg-[var(--amber-tint)] text-[var(--amber-strong)] border-[var(--amber-line)]",
  eligible: "bg-[var(--blue-tint)] text-[var(--blue-strong)] border-[var(--blue-line)]",
  paid: "bg-[var(--green-050)] text-[var(--green-strong)] border-[var(--green-line)]",
  review: "bg-[var(--primary-050)] text-[var(--primary-strong)] border-[var(--primary-line)]",
  void: "bg-[var(--chip)] text-ink-2 border-[var(--line-on-cream)]",
};

export default async function PartnerCommissionsPage({
  searchParams,
}: {
  searchParams: Promise<QueryParams>;
}) {
  const partner = await requirePartner();
  const params = await searchParams;
  const page = parsePage(params.page);
  const status = typeof params.status === "string" ? params.status : "";

  const db = createServiceClient();
  const [commissions, payouts, agencyRes] = await Promise.all([
    getAgencyCommissions(partner.agencyId, { page, pageSize: PAGE_SIZE, status }),
    getPartnerPayouts(partner.agencyId),
    db.from("agencies").select("*").eq("id", partner.agencyId).maybeSingle(),
  ]);
  const agency = agencyRes.data as AgencyRow | null;
  const hasPayoutAccount = Boolean(
    agency?.payout_bank_name && agency?.payout_account_number && agency?.payout_account_holder,
  );

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink">Komisi</h1>
        <p className="mt-1 text-sm text-ink-2">
          Dihitung otomatis untuk <strong>Pembelian Pertama</strong> maupun <strong>Perpanjangan Berikutnya</strong> (paket 1, 6, dan 12 bulan) dari perangkat yang menggunakan kode referal Anda.
        </p>
      </header>

      <div
        className={
          hasPayoutAccount
            ? "flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-[var(--green-line)] bg-[var(--green-050)] px-5 py-4"
            : "flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-[var(--amber-line)] bg-[var(--amber-tint)] px-5 py-4"
        }
      >
        <div className="flex items-start gap-3">
          <Landmark
            size={18}
            className={
              hasPayoutAccount
                ? "mt-0.5 shrink-0 text-[var(--green-strong)]"
                : "mt-0.5 shrink-0 text-[var(--amber-strong)]"
            }
          />
          <div>
            {hasPayoutAccount ? (
              <>
                <p className="text-sm font-bold text-[var(--green-strong)]">
                  Rekening Pencairan Terdaftar: {agency?.payout_bank_name} ·{" "}
                  <span className="font-mono">{agency?.payout_account_number}</span>
                </p>
                <p className="mt-0.5 text-xs text-ink-2">
                  a.n. <strong>{agency?.payout_account_holder}</strong>
                  {agency?.payout_swift_code ? ` · SWIFT ${agency.payout_swift_code}` : ""}
                </p>
              </>
            ) : (
              <>
                <p className="text-sm font-bold text-[var(--amber-strong)]">
                  Rekening penerima pencairan komisi belum didaftarkan
                </p>
                <p className="mt-0.5 text-xs text-ink-2">
                  Daftarkan rekening bank, e-wallet, DuitNow, atau PayNow Anda agar tim Sensoria
                  dapat mencairkan komisi Anda.
                </p>
              </>
            )}
          </div>
        </div>
        <Link
          href="/partner/account#payout-account"
          className={hasPayoutAccount ? "btn-ghost text-xs" : "btn-primary text-xs"}
        >
          {hasPayoutAccount ? "Ubah Rekening" : "Daftarkan Rekening"}
        </Link>
      </div>

      <div className="flex flex-wrap gap-1.5 text-xs">
        {[
          { key: "", label: "Semua" },
          { key: "pending", label: "Menunggu" },
          { key: "eligible", label: "Siap cair" },
          { key: "paid", label: "Dibayar" },
          { key: "review", label: "Ditinjau" },
          { key: "void", label: "Dibatalkan" },
        ].map(({ key, label }) => {
          const active = status === key;
          return (
            <Link
              key={label}
              href={key ? `/partner/commissions?status=${key}` : "/partner/commissions"}
              className={
                active
                  ? "inline-flex h-[34px] items-center rounded-full px-4 font-bold text-white shadow-nav"
                  : "inline-flex h-[34px] items-center rounded-full bg-surface px-4 font-semibold text-ink-soft border border-ink-line hover:bg-[var(--hover-soft)]"
              }
              style={active ? { background: "var(--grad-accent)" } : undefined}
            >
              {label}
            </Link>
          );
        })}
      </div>

      <Card title={`Riwayat komisi (${commissions.total})`}>
        {commissions.rows.length === 0 ? (
          <EmptyState>Belum ada komisi pada filter ini.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left">
                  <th className="table-head">Tanggal</th>
                  <th className="table-head">Referensi</th>
                  <th className="table-head">Tipe</th>
                  <th className="table-head hidden md:table-cell">Dibayar</th>
                  <th className="table-head">Komisi</th>
                  <th className="table-head">Status</th>
                  <th className="table-head hidden lg:table-cell">Cair mulai</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line-on-white)]">
                {commissions.rows.map((c) => (
                  <tr key={c.id} className="hover:bg-[var(--row-hover)]">
                    <td className="table-cell text-ink-2">{fmtDate(c.created_at)}</td>
                    <td className="table-cell font-mono text-xs text-ink-soft">
                      {c.transaction_ref}
                    </td>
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
                    </td>
                    <td className="table-cell font-bold text-ink tabular-nums">
                      {fmtIDR(num(c.commission_amount))}
                    </td>
                    <td className="table-cell">
                      <span
                        className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase ${
                          STYLE[c.status] ?? "bg-[var(--chip)] text-ink-2 border-ink-line"
                        }`}
                      >
                        {LABEL[c.status] ?? c.status}
                      </span>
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
          basePath="/partner/commissions"
          params={params}
          page={commissions.page}
          pageSize={PAGE_SIZE}
          total={commissions.total}
          label="komisi"
        />
      </Card>

      <Card title={`Pencairan (${payouts.length})`}>
        {payouts.length === 0 ? (
          <EmptyState>Belum ada pencairan.</EmptyState>
        ) : (
          <ul className="divide-y divide-[var(--line-on-white)] text-sm">
            {payouts.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <p className="font-semibold text-ink">
                    {p.period_start} → {p.period_end}
                  </p>
                  <p className="text-xs text-ink-3">
                    {p.status === "paid" ? `dibayar ${fmtDate(p.paid_at)}` : p.status}
                    {p.reference ? ` · ${p.reference}` : ""}
                  </p>
                </div>
                <p className="font-bold text-[var(--green-strong)] tabular-nums">
                  {fmtIDR(num(p.amount))}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <p className="text-xs text-ink-2">
        Komisi berstatus <strong>menunggu</strong> akan menjadi <strong>siap cair</strong> setelah masa
        tahan berakhir (menutup kemungkinan refund). Pencairan dilakukan oleh tim Sensoria sesuai
        kesepakatan kerja sama.
      </p>
    </div>
  );
}

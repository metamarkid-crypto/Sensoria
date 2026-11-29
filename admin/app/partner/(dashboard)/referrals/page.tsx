import { requirePartner } from "@/lib/agencyAuth";
import { Card, EmptyState, fmtDate, fmtIDR } from "@/components/ui";
import { Pagination, parsePage, type QueryParams } from "@/components/TableNav";
import { getAgencyReferrals, num } from "@/lib/agencies";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 10;

export default async function PartnerReferralsPage({
  searchParams,
}: {
  searchParams: Promise<QueryParams>;
}) {
  const partner = await requirePartner();
  const params = await searchParams;
  const page = parsePage(params.page);
  const result = await getAgencyReferrals(partner.agencyId, { page, pageSize: PAGE_SIZE });

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink">Pendaftar</h1>
        <p className="mt-1 text-sm text-ink-2">
          Setiap baris adalah satu pembayaran yang memakai kode{" "}
          <span className="font-mono font-bold text-primary-deep">{partner.code ?? "—"}</span>.
        </p>
      </header>

      <Card title={`Total ${result.total.toLocaleString("id-ID")} pendaftar`}>
        {result.rows.length === 0 ? (
          <EmptyState>Belum ada pendaftar yang memakai kode Anda.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left">
                  <th className="table-head">Tanggal</th>
                  <th className="table-head">Referensi</th>
                  <th className="table-head hidden md:table-cell">Harga normal</th>
                  <th className="table-head">Dibayar</th>
                  <th className="table-head">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line-on-white)]">
                {result.rows.map((r) => (
                  <tr key={r.id} className="hover:bg-[var(--row-hover)]">
                    <td className="table-cell text-ink-2">{fmtDate(r.created_at)}</td>
                    <td className="table-cell font-mono text-xs text-ink-soft">
                      {r.transaction_ref}
                    </td>
                    <td className="table-cell hidden text-ink-3 md:table-cell tabular-nums">
                      {fmtIDR(num(r.original_amount))}
                    </td>
                    <td className="table-cell font-bold text-ink tabular-nums">
                      {fmtIDR(num(r.final_amount))}
                    </td>
                    <td className="table-cell">
                      <span
                        className={
                          r.status === "settled"
                            ? "inline-flex rounded-full bg-[var(--green-050)] px-2.5 py-0.5 text-[11px] font-bold uppercase text-[var(--green-strong)]"
                            : r.status === "reserved"
                              ? "inline-flex rounded-full bg-[var(--amber-tint)] px-2.5 py-0.5 text-[11px] font-bold uppercase text-[var(--amber-strong)]"
                              : "inline-flex rounded-full bg-[var(--chip)] px-2.5 py-0.5 text-[11px] font-bold uppercase text-ink-2"
                        }
                      >
                        {r.status === "settled"
                          ? "terbayar"
                          : r.status === "reserved"
                            ? "menunggu bayar"
                            : r.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination
          basePath="/partner/referrals"
          params={params}
          page={result.page}
          pageSize={PAGE_SIZE}
          total={result.total}
          label="pendaftar"
        />
      </Card>

      <p className="text-xs text-ink-2">
        Kolom referensi adalah nomor order Sensoria — berguna saat menghubungi tim kami tentang satu
        pendaftar tertentu.
      </p>
    </div>
  );
}

import { redirect } from "next/navigation";
import { TrendingUp, Users, CreditCard, ReceiptText } from "lucide-react";
import { gateAdminPage } from "@/lib/auth";
import { listAdminRoles } from "@/lib/roles";
import ForbiddenView from "@/components/ForbiddenView";
import { getExecutiveData } from "@/lib/analytics";
import { slicePage } from "@/lib/paging";
import { Card, StatCard, EmptyState, fmtIDR } from "@/components/ui";
import { ActiveDevicesChart, RevenueChart } from "@/components/ExecutiveCharts";
import {
  PAGE_SIZE,
  Pagination,
  PagerBar,
  parsePage,
  hrefWith,
  type QueryParams,
} from "@/components/TableNav";

export const dynamic = "force-dynamic";

export default async function ExecutivePage({
  searchParams,
}: {
  searchParams: Promise<QueryParams>;
}) {
  const [gate, rolesRes] = await Promise.all([gateAdminPage("executive"), listAdminRoles()]);
  if (!gate.allowed) {
    return <ForbiddenView admin={gate.admin} pageKey="executive" roles={rolesRes.roles} />;
  }

  const params = await searchParams;
  const page = parsePage(params.page);

  const { kpis, revenueSeries, activeDevices, royaltyHistory } =
    await getExecutiveData();

  const currentMonthKey = new Date().toISOString().slice(0, 7);
  const currentRoyalty =
    royaltyHistory.find((r) => r.monthKey === currentMonthKey) ?? null;

  const ledger = slicePage([...royaltyHistory].reverse(), page, PAGE_SIZE);
  if (ledger.page !== page) {
    redirect(
      hrefWith("/admin", params as Record<string, string | undefined>, {
        page: String(ledger.page),
      }),
    );
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink">Executive Analytics</h1>
        <p className="mt-1 text-sm text-ink-2">
          Ringkasan pendapatan, kesehatan perangkat aktif, dan royalti bulanan pengembang.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          accent
          label="MRR (bulan ini)"
          value={fmtIDR(kpis.mrrThisMonth)}
          sub={`ARR run rate ≈ ${fmtIDR(kpis.arrRunRate)}`}
        />
        <StatCard
          label="Langganan berbayar aktif"
          value={kpis.activePaid}
          sub={`${kpis.activeTrials} perangkat sedang trial`}
        />
        <StatCard
          label="Transaksi pending"
          value={kpis.pendingTx}
          sub={`${kpis.settledTx} lunas sepanjang waktu`}
        />
        <StatCard
          label={`Royalty ${currentMonthKey}`}
          value={fmtIDR(currentRoyalty?.royalty ?? 0)}
          sub="10% dari net revenue bulanan"
        />
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card title="Pertumbuhan revenue bulanan" action={<TrendingUp size={18} className="text-primary" />}>
          {revenueSeries.length > 0 ? (
            <RevenueChart data={revenueSeries} />
          ) : (
            <EmptyState>Belum ada transaksi lunas — grafik muncul setelah pembayaran QRIS pertama masuk.</EmptyState>
          )}
        </Card>
        <Card title="Perangkat aktif harian (30 hari)" action={<Users size={18} className="text-primary" />}>
          <ActiveDevicesChart data={activeDevices} />
        </Card>
      </div>

      <Card title="Riwayat royalti pengembang (10% net revenue)" action={<ReceiptText size={18} className="text-primary" />}>
        {royaltyHistory.length === 0 ? (
          <EmptyState>Belum ada pendapatan tercatat.</EmptyState>
        ) : (
          <>
            <PagerBar
              basePath="/admin"
              params={params}
              page={ledger.page}
              total={ledger.total}
              pageSize={ledger.pageSize}
              label="months"
            />
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-[var(--line-on-white)]">
                <thead>
                  <tr>
                    <th className="table-head">Bulan</th>
                    <th className="table-head">Net revenue</th>
                    <th className="table-head">Royalty (10%)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--line-on-white)]">
                  {ledger.rows.map((r) => (
                    <tr key={r.monthKey} className="hover:bg-[var(--row-hover)]">
                      <td className="table-cell font-semibold text-ink">{r.monthKey}</td>
                      <td className="table-cell text-ink-soft tabular-nums">{fmtIDR(r.net)}</td>
                      <td className="table-cell font-bold text-primary-deep tabular-nums">{fmtIDR(r.royalty)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              basePath="/admin"
              params={params}
              page={ledger.page}
              total={ledger.total}
              pageSize={ledger.pageSize}
              label="months"
            />
          </>
        )}
      </Card>

      <p className="flex items-center gap-2 text-xs text-ink-2">
        <CreditCard size={14} className="text-ink-3" />
        Royalti hanya menghitung transaksi berstatus <strong>paid</strong> — transaksi pending atau gagal
        tidak dihitung.
      </p>
    </div>
  );
}

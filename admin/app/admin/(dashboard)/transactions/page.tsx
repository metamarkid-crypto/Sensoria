import { redirect } from "next/navigation";
import { gateAdminPage } from "@/lib/auth";
import { hasCapability } from "@/lib/permissions";
import { listAdminRoles } from "@/lib/roles";
import ForbiddenView from "@/components/ForbiddenView";
import { getTransactionsPage, TX_PAGE_SIZE } from "@/lib/transactions";
import { parsePage, hrefWith, type QueryParams } from "@/components/TableNav";
import AdminTransactionsTable from "./AdminTransactionsTable";

export const dynamic = "force-dynamic";

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<QueryParams>;
}) {
  const [gate, rolesRes] = await Promise.all([gateAdminPage("transactions"), listAdminRoles()]);
  if (!gate.allowed) {
    return <ForbiddenView admin={gate.admin} pageKey="transactions" roles={rolesRes.roles} />;
  }
  const admin = gate.admin;

  const params = await searchParams;
  const page = parsePage(params.page);
  const status = typeof params.status === "string" ? params.status : undefined;
  const q = typeof params.q === "string" ? params.q : undefined;
  const from = typeof params.from === "string" ? params.from : undefined;

  const ledger = await getTransactionsPage({
    page,
    status,
    q,
    from,
    pageSize: TX_PAGE_SIZE,
  });

  if (ledger.page !== page) {
    redirect(
      hrefWith("/admin/transactions", params as Record<string, string | undefined>, {
        page: String(ledger.page),
      }),
    );
  }

  if (ledger.rows.length === 0 && page > 1 && ledger.total > 0) {
    const lastPage = Math.max(1, Math.ceil(ledger.total / ledger.pageSize));
    redirect(
      hrefWith("/admin/transactions", params as Record<string, string | undefined>, {
        page: String(Math.min(page, lastPage)),
      }),
    );
  }

  const canRefund = !ledger.refundsColumnMissing;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink">Transactions</h1>
        <p className="mt-1 text-sm text-ink-2">
          Buku besar QRIS — setiap verifikasi/settlement memakai RPC atomik yang sama dengan worker
          sehingga durasi langganan anak selalu tersinkron.
        </p>
      </header>
      <AdminTransactionsTable
        rows={ledger.rows}
        stats={ledger.stats}
        dashboardOwner={hasCapability(admin, "transactions:refund")}
        canExport={hasCapability(admin, "transactions:export")}
        canRefund={canRefund}
        total={ledger.total}
        page={ledger.page}
        pageSize={ledger.pageSize}
        params={params}
      />
    </div>
  );
}

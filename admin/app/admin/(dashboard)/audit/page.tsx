import { redirect } from "next/navigation";
import { gateAdminPage } from "@/lib/auth";
import { listAdminRoles } from "@/lib/roles";
import ForbiddenView from "@/components/ForbiddenView";
import { getAuditLog, AUDIT_PAGE_SIZE } from "@/lib/audit";
import { parsePage, hrefWith, type QueryParams } from "@/components/TableNav";
import AdminAuditTable from "./AdminAuditTable";

export const dynamic = "force-dynamic";

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<QueryParams>;
}) {
  const [gate, rolesRes] = await Promise.all([gateAdminPage("audit"), listAdminRoles()]);
  if (!gate.allowed) {
    return <ForbiddenView admin={gate.admin} pageKey="audit" roles={rolesRes.roles} />;
  }

  const params = await searchParams;
  const page = parsePage(params.page);
  const action = typeof params.action === "string" ? params.action : undefined;
  const actor = typeof params.actor === "string" ? params.actor : undefined;

  const log = await getAuditLog({
    action,
    actor,
    page,
    pageSize: AUDIT_PAGE_SIZE,
  });

  if (log.page !== page) {
    redirect(
      hrefWith("/admin/audit", params as Record<string, string | undefined>, {
        page: String(log.page),
      }),
    );
  }

  if (log.entries.length === 0 && page > 1 && log.total > 0) {
    const lastPage = Math.max(1, Math.ceil(log.total / log.pageSize));
    redirect(
      hrefWith("/admin/audit", params as Record<string, string | undefined>, {
        page: String(Math.min(page, lastPage)),
      }),
    );
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink">Audit Log</h1>
        <p className="mt-1 text-sm text-ink-2">
          Catatan kronologis aksi sensitif — override, refund, perpanjangan, perubahan paket/RBAC,
          persetujuan mitra, dan percobaan login.
        </p>
      </header>
      <AdminAuditTable
        entries={log.entries}
        total={log.total}
        page={log.page}
        pageSize={log.pageSize}
        params={params}
      />
    </div>
  );
}

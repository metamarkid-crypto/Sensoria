import { redirect } from "next/navigation";
import { getFleetPage, DEVICE_PAGE_SIZE } from "@/lib/devices";
import { gateAdminPage } from "@/lib/auth";
import { hasCapability } from "@/lib/permissions";
import { listAdminRoles } from "@/lib/roles";
import ForbiddenView from "@/components/ForbiddenView";
import { parsePage, hrefWith, type QueryParams } from "@/components/TableNav";
import AdminDevicesTable from "./AdminDevicesTable";

export const dynamic = "force-dynamic";

export default async function DevicesPage({
  searchParams,
}: {
  searchParams: Promise<QueryParams>;
}) {
  const [gate, rolesRes] = await Promise.all([gateAdminPage("devices"), listAdminRoles()]);
  if (!gate.allowed) {
    return <ForbiddenView admin={gate.admin} pageKey="devices" roles={rolesRes.roles} />;
  }
  const admin = gate.admin;

  const params = await searchParams;
  const page = parsePage(params.page);
  const role = typeof params.role === "string" ? params.role : undefined;
  const q = typeof params.q === "string" ? params.q : undefined;

  const fleet = await getFleetPage({ page, role, q, pageSize: DEVICE_PAGE_SIZE });

  if (fleet.page !== page) {
    redirect(
      hrefWith("/admin/devices", params as Record<string, string | undefined>, {
        page: String(fleet.page),
      }),
    );
  }

  if (fleet.items.length === 0 && page > 1 && fleet.total > 0) {
    const lastPage = Math.max(1, Math.ceil(fleet.total / fleet.pageSize));
    redirect(
      hrefWith("/admin/devices", params as Record<string, string | undefined>, {
        page: String(Math.min(page, lastPage)),
      }),
    );
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink">Devices &amp; Profiles</h1>
        <p className="mt-1 text-sm text-ink-2">
          Daftar seluruh perangkat, profil anak, orang tua tertaut, serta status langganan.
          Halaman {fleet.page} dari {Math.max(1, Math.ceil(fleet.total / fleet.pageSize))}.
        </p>
      </header>
      <AdminDevicesTable
        items={fleet.items}
        stats={fleet.stats}
        dossiers={[]}
        dashboardOwner={admin.isOwner}
        canEditEntitlement={hasCapability(admin, "devices:entitlement")}
        total={fleet.total}
        page={fleet.page}
        pageSize={fleet.pageSize}
        params={params}
      />
    </div>
  );
}

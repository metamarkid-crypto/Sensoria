import { redirect } from "next/navigation";
import TeamPanel from "./TeamPanel";
import { getTeam } from "./actions";
import { gateAdminPage } from "@/lib/auth";
import { listAdminRoles } from "@/lib/roles";
import ForbiddenView from "@/components/ForbiddenView";
import { Pagination, hrefWith, parsePage, type QueryParams } from "@/components/TableNav";

export const metadata = {
  title: "Admin Team & RBAC — Sensoria Admin",
};

export const dynamic = "force-dynamic";

const TEAM_PAGE_SIZE = 10;

export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<QueryParams>;
}) {
  const [gate, rolesRes] = await Promise.all([gateAdminPage("team"), listAdminRoles()]);
  if (!gate.allowed) {
    return <ForbiddenView admin={gate.admin} pageKey="team" roles={rolesRes.roles} />;
  }
  const admin = gate.admin;

  const params = await searchParams;
  const page = parsePage(params.page);
  const roster = await getTeam({ page, pageSize: TEAM_PAGE_SIZE });
  const { members, total, error } = roster;

  if (roster.page !== page) {
    redirect(
      hrefWith("/admin/team", params as Record<string, string | undefined>, {
        page: String(roster.page),
      }),
    );
  }

  if (members.length === 0 && page > 1 && total > 0) {
    const lastPage = Math.max(1, Math.ceil(total / TEAM_PAGE_SIZE));
    redirect(
      hrefWith("/admin/team", params as Record<string, string | undefined>, {
        page: String(Math.min(page, lastPage)),
      }),
    );
  }

  return (
    <div className="w-full space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink">Admin Team &amp; RBAC</h1>
        <p className="mt-1 text-sm text-ink-2">
          Kelola anggota tim admin, buat role kustom, dan atur izin halaman &amp; kapabilitas per role.
        </p>
      </header>
      <TeamPanel
        initialMembers={members}
        initialRoles={rolesRes.roles}
        rolesMigrated={rolesRes.migrated}
        total={total}
        page={roster.page}
        pageSize={TEAM_PAGE_SIZE}
        params={params}
        loadError={error ?? null}
        dashboardOwner={admin.isOwner}
      />
      <Pagination
        basePath="/admin/team"
        params={params}
        page={roster.page}
        pageSize={TEAM_PAGE_SIZE}
        total={total}
        label="admins"
      />
    </div>
  );
}

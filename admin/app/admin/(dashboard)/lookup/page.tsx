import { gateAdminPage } from "@/lib/auth";
import { hasCapability } from "@/lib/permissions";
import { listAdminRoles } from "@/lib/roles";
import ForbiddenView from "@/components/ForbiddenView";
import LookupClient from "./LookupClient";

export const metadata = {
  title: "Support Lookup — Sensoria Admin",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function LookupPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; q?: string }>;
}) {
  const [gate, rolesRes, sp] = await Promise.all([
    gateAdminPage("lookup"),
    listAdminRoles(),
    searchParams,
  ]);
  if (!gate.allowed) {
    return <ForbiddenView admin={gate.admin} pageKey="lookup" roles={rolesRes.roles} />;
  }
  const admin = gate.admin;
  const initialQuery = typeof sp.q === "string" ? sp.q.slice(0, 80) : "";
  const initialDeviceId =
    typeof sp.id === "string" && UUID_RE.test(sp.id) ? sp.id : null;

  return (
    <div className="w-full space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink">Support Lookup</h1>
        <p className="mt-1 text-sm text-ink-2">
          Cari satu perangkat dari kotak pencarian kanan atas atau di bawah ini untuk melihat profil
          lengkap — riwayat langganan, pembayaran, dan lokasi terakhir.
        </p>
      </header>
      <LookupClient
        dashboardOwner={admin.isOwner}
        canEditEntitlement={hasCapability(admin, "devices:entitlement")}
        initialQuery={initialQuery}
        initialDeviceId={initialDeviceId}
      />
    </div>
  );
}

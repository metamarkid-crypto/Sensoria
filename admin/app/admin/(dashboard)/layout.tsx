import type { Metadata } from "next";
import Sidebar from "@/components/Sidebar";
import Topbar from "@/components/Topbar";
import { requireAdmin } from "@/lib/auth";
import { canAccessPage } from "@/lib/permissions";
import { createServiceClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Sensoria Admin",
};

async function getPendingAgencyApplicationsCount(): Promise<number> {
  try {
    const db = createServiceClient();
    const { count, error } = await db
      .from("agency_applications")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending");
    if (error) return 0;
    return count ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Fullwidth responsive Admin shell — Admin Template light layout:
 *  • Warm cream canvas edge-to-edge (`w-full`, no arbitrary container cap)
 *  • Floating sticky sidebar on tablet/desktop + fixed bottom nav on mobile
 *  • Topbar right: instant Lookup search bar, notifications bell & profile avatar
 */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const admin = await requireAdmin();
  const canLookup = canAccessPage(admin, "lookup");
  const canManageAgencies = canAccessPage(admin, "agencies");
  const pendingApplicationsCount = canManageAgencies
    ? await getPendingAgencyApplicationsCount()
    : 0;

  return (
    <div className="min-h-screen bg-cream p-3 sm:p-5 lg:p-6">
      <div className="flex w-full flex-col gap-5 md:flex-row md:items-start lg:gap-6">
        <Sidebar
          roleLabel={admin.roleLabel}
          isOwner={admin.isOwner}
          allowedPages={admin.allowedPages}
        />
        <div className="min-w-0 flex-1 pb-24 md:pb-8">
          <Topbar
            email={admin.email}
            roleLabel={admin.roleLabel}
            isOwner={admin.isOwner}
            canLookup={canLookup}
            canManageAgencies={canManageAgencies}
            pendingApplicationsCount={pendingApplicationsCount}
          />
          <main className="w-full">{children}</main>
        </div>
      </div>
    </div>
  );
}

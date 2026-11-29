import { createServiceClient } from "@/lib/supabase/server";
import { gateAdminPage } from "@/lib/auth";
import { hasCapability } from "@/lib/permissions";
import { listAdminRoles } from "@/lib/roles";
import ForbiddenView from "@/components/ForbiddenView";
import type { AppSettingsRow } from "@/lib/types";
import AdminSettingsPanel from "./AdminSettingsPanel";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const [gate, rolesRes] = await Promise.all([gateAdminPage("settings"), listAdminRoles()]);
  if (!gate.allowed) {
    return <ForbiddenView admin={gate.admin} pageKey="settings" roles={rolesRes.roles} />;
  }
  const admin = gate.admin;

  const db = createServiceClient();
  const { data, error } = await db
    .from("app_settings")
    .select("*")
    .eq("id", true)
    .maybeSingle();

  if (error) throw error;
  if (!data) {
    return (
      <div className="glass-card border-[var(--red-line)] bg-[var(--red-tint)] p-6 text-sm font-semibold text-[var(--red-strong)]">
        Baris app_settings tidak ditemukan — jalankan migrasi langganan dasar terlebih dahulu.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink">App Configuration</h1>
        <p className="mt-1 text-sm text-ink-2">
          Saklar langsung untuk seluruh aplikasi terpasang — perubahan berlaku saat refresh berikutnya.
        </p>
      </header>
      <AdminSettingsPanel
        settings={data as AppSettingsRow}
        isOwner={hasCapability(admin, "settings:edit")}
      />
    </div>
  );
}

import AboutPanel from "./AboutPanel";
import { gateAdminPage } from "@/lib/auth";
import { listAdminRoles } from "@/lib/roles";
import ForbiddenView from "@/components/ForbiddenView";
import { getAboutContentAction } from "./actions";

export const metadata = {
  title: "Tentang Sensoria — Sensoria Admin",
};

export default async function AboutPage() {
  const [gate, rolesRes] = await Promise.all([gateAdminPage("about"), listAdminRoles()]);
  if (!gate.allowed) {
    return <ForbiddenView admin={gate.admin} pageKey="about" roles={rolesRes.roles} />;
  }
  const admin = gate.admin;

  const loaded = await getAboutContentAction();
  const initial = loaded.data ?? null;
  const loadError = loaded.ok ? null : loaded.message;

  return (
    <div className="w-full space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink">Tentang Sensoria</h1>
        <p className="mt-1 text-sm text-ink-2">
          Konten halaman “Tentang” di aplikasi: deskripsi, misi, fitur unggulan,
          poster, dan kontak. Operator: {admin.email}
          {initial && (
            <span className="ml-2 text-ink-3">
              · {initial.version ? `(${initial.version})` : ""}
            </span>
          )}
        </p>
      </header>

      <AboutPanel initial={initial} loadError={loadError} />
    </div>
  );
}

import PaymentGatewayPanel from "./PaymentGatewayPanel";
import { gateAdminPage } from "@/lib/auth";
import { listAdminRoles } from "@/lib/roles";
import ForbiddenView from "@/components/ForbiddenView";
import { getMerchantStatus } from "@/lib/qrisApi";
import type { MerchantView } from "@/lib/qrisApi";

export const metadata = {
  title: "Payment Gateway — Sensoria Admin",
};

export default async function PaymentPage() {
  const [gate, rolesRes] = await Promise.all([gateAdminPage("payment"), listAdminRoles()]);
  if (!gate.allowed) {
    return <ForbiddenView admin={gate.admin} pageKey="payment" roles={rolesRes.roles} />;
  }
  const admin = gate.admin;

  let merchants: MerchantView[] = [];
  let loadError: string | null = null;
  try {
    const status = await getMerchantStatus();
    merchants = status.merchants;
  } catch (err) {
    loadError =
      err instanceof Error
        ? `Tidak dapat memuat status merchant: ${err.message}`
        : "Tidak dapat memuat status merchant.";
  }

  return (
    <div className="w-full space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink">Payment Gateway</h1>
        <p className="mt-1 text-sm text-ink-2">
          Tautkan akun GoBiz, pasang QRIS statis, dan pantau kesehatan sesi —
          jalur QRIS yang dipakai aplikasi. Semua aksi tercatat di Audit Log.
        </p>
        <p className="mt-1 text-xs font-medium text-ink-3">Operator: {admin.email}</p>
      </header>

      <PaymentGatewayPanel initialMerchants={merchants} loadError={loadError} />
    </div>
  );
}

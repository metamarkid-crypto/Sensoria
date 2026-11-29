import type { Metadata } from "next";
import { requirePartner } from "@/lib/agencyAuth";
import PartnerNav from "@/components/PartnerNav";

export const metadata: Metadata = {
  title: "Sensoria Partner",
};

export default async function PartnerLayout({ children }: { children: React.ReactNode }) {
  const partner = await requirePartner();

  return (
    <div className="min-h-screen bg-cream p-3 sm:p-5 lg:p-6">
      <div className="w-full pb-24 md:pb-8">
        <PartnerNav
          agencyName={partner.agencyName}
          code={partner.code}
          email={partner.email}
        />

        {partner.agencyStatus !== "active" ? (
          <div className="mt-4 w-full">
            <div className="rounded-[18px] border border-[var(--amber-line)] bg-[var(--amber-tint)] px-4 py-3 text-sm font-medium text-[var(--amber-strong)]">
              Akun mitra ini sedang berstatus <strong>{partner.agencyStatus}</strong>. Kode referal
              tidak dapat dipakai untuk pembelian baru; riwayat dan komisi yang sudah tercatat tetap
              aman tersimpan.
            </div>
          </div>
        ) : null}

        <main className="mt-6 w-full">{children}</main>
      </div>
    </div>
  );
}

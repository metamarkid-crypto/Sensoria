import { redirect } from "next/navigation";
import { gateAdminPage } from "@/lib/auth";
import { hasCapability } from "@/lib/permissions";
import { listAdminRoles } from "@/lib/roles";
import ForbiddenView from "@/components/ForbiddenView";
import { getSubscriptionsOverview, listCurrencyConfigs, SUB_PAGE_SIZE } from "@/lib/subscriptions";
import { getRoyaltyLedger } from "@/lib/royalty";
import { slicePage } from "@/lib/paging";
import {
  PAGE_SIZE,
  parsePage,
  hrefWith,
  type QueryParams,
} from "@/components/TableNav";
import { createServiceClient } from "@/lib/supabase/server";
import AdminPlansPanel from "./AdminPlansPanel";
import PromoCodesPanel from "./PromoCodesPanel";
import type { PromoCodeRow } from "./actions";

export const dynamic = "force-dynamic";

export default async function SubscriptionsPage({
  searchParams,
}: {
  searchParams: Promise<QueryParams>;
}) {
  const [gate, rolesRes] = await Promise.all([gateAdminPage("subscriptions"), listAdminRoles()]);
  if (!gate.allowed) {
    return <ForbiddenView admin={gate.admin} pageKey="subscriptions" roles={rolesRes.roles} />;
  }
  const admin = gate.admin;
  const canManagePricing = hasCapability(admin, "subscriptions:pricing");

  const params = await searchParams;
  const page = parsePage(params.page);
  const royaltyPage = parsePage(params.rpage);
  const status = typeof params.status === "string" ? params.status : undefined;
  const q = typeof params.q === "string" ? params.q : undefined;

  const [overview, royalty, currencyConfigs] = await Promise.all([
    getSubscriptionsOverview({ page, status, q, pageSize: SUB_PAGE_SIZE }),
    getRoyaltyLedger(),
    listCurrencyConfigs(),
  ]);

  if (overview.page !== page) {
    redirect(
      hrefWith("/admin/subscriptions", params as Record<string, string | undefined>, {
        page: String(overview.page),
      }),
    );
  }

  if (overview.items.length === 0 && page > 1 && overview.total > 0) {
    const lastPage = Math.max(1, Math.ceil(overview.total / overview.pageSize));
    redirect(
      hrefWith("/admin/subscriptions", params as Record<string, string | undefined>, {
        page: String(Math.min(page, lastPage)),
      }),
    );
  }

  const royaltyLedger = slicePage(
    [...royalty.records].reverse(),
    royaltyPage,
    PAGE_SIZE,
  );
  if (royaltyLedger.page !== royaltyPage) {
    redirect(
      hrefWith("/admin/subscriptions", params as Record<string, string | undefined>, {
        rpage: String(royaltyLedger.page),
      }),
    );
  }

  const db = createServiceClient();
  const { data: promoData } = await db
    .from("discount_codes")
    .select(
      "id, code, kind, value, min_amount, max_discount, max_redemptions, per_device_limit, redemption_count, ends_at, is_active, note, created_at",
    )
    .is("agency_id", null)
    .order("created_at", { ascending: false })
    .limit(50);
  const promoCodes = (promoData ?? []) as PromoCodeRow[];

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink">Subscriptions &amp; Plans</h1>
        <p className="mt-1 text-sm text-ink-2">
          Kontrol paket harga multi-negara (IDR, MYR, USD), daftar pelanggan, kode promo umum, serta catatan royalti bulanan.
        </p>
      </header>
      <AdminPlansPanel
        plans={overview.plans}
        currencyConfigs={currencyConfigs}
        items={overview.items}
        royaltyHistory={royaltyLedger.rows}
        royaltyTotal={royaltyLedger.total}
        royaltyPage={royaltyLedger.page}
        royaltyPageSize={royaltyLedger.pageSize}
        dashboardOwner={canManagePricing}
        subTotal={overview.total}
        subPage={overview.page}
        subPageSize={overview.pageSize}
        params={params}
      />
      <PromoCodesPanel codes={promoCodes} dashboardOwner={canManagePricing} />
    </div>
  );
}

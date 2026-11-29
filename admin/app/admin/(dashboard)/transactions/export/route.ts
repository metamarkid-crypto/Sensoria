import { NextRequest, NextResponse } from "next/server";
import { getAdminOrNull } from "@/lib/auth";
import { canAccessPage, hasCapability } from "@/lib/permissions";
import { writeAudit } from "@/lib/audit";
import { exportTransactionsCsv } from "@/lib/transactions";

/**
 * GET /admin/transactions/export — CSV of every row matching the CURRENT
 * table filters (?status=&q=&from=), not just the visible page.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const secFetchSite = req.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite === "cross-site") {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const admin = await getAdminOrNull();
  if (!admin) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!canAccessPage(admin, "transactions") || !hasCapability(admin, "transactions:export")) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const sp = req.nextUrl.searchParams;
  const status = sp.get("status") ?? undefined;
  const q = sp.get("q") ?? undefined;
  const from = sp.get("from") ?? undefined;
  try {
    const { csv, rows, truncated } = await exportTransactionsCsv({ status, q, from });

    await writeAudit({
      action: "transaction_export",
      scope: "transactions",
      description: `Exported ${rows} transaction row(s) to CSV`,
      actorEmail: admin.email,
      metadata: { rows, truncated, status: status ?? null, from: from ?? null },
    });

    const today = new Date().toISOString().slice(0, 10);
    return new NextResponse(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="sensoria-transactions-${today}.csv"`,
        "x-export-rows": String(rows),
        "x-export-truncated": truncated ? "1" : "0",
        "cache-control": "private, no-store",
      },
    });
  } catch (err) {
    console.error("[transactions/export] failed:", err);
    return NextResponse.json({ error: "export_failed" }, { status: 500 });
  }
}

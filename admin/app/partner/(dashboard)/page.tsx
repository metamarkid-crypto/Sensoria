import Link from "next/link";
import { BadgeCheck, HandCoins, Users } from "lucide-react";
import { requirePartner } from "@/lib/agencyAuth";
import { Card, EmptyState, StatCard, fmtDate, fmtIDR } from "@/components/ui";
import { getPartnerOverview, num } from "@/lib/agencies";

export const dynamic = "force-dynamic";

export default async function PartnerOverviewPage() {
  const partner = await requirePartner();
  const { agency, code, summary, recentCommissions, recentReferrals } = await getPartnerOverview(
    partner.agencyId,
  );

  const pending = num(summary?.commission_pending);
  const eligible = num(summary?.commission_eligible);
  const review = num(summary?.commission_review);
  const paid = num(summary?.commission_paid);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-ink">Ringkasan mitra</h1>
        <p className="mt-1 text-sm text-ink-2">
          Pantau pendaftar yang memakai kode referal Anda serta perkembangan komisi secara transparan.
        </p>
      </header>

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Pendaftar terbayar"
          value={num(summary?.settled_referrals).toLocaleString("id-ID")}
          sub="Keluarga aktif pertama kali"
        />
        <StatCard
          label="Menunggu konfirmasi"
          value={fmtIDR(pending)}
          sub="Dalam masa tahan"
        />
        <StatCard
          accent
          label="Siap dicairkan"
          value={fmtIDR(eligible)}
          sub="Memenuhi syarat payout"
        />
        <StatCard
          label="Sudah dicairkan"
          value={fmtIDR(paid)}
          sub="Total pencairan diterima"
        />
      </section>

      {review > 0 ? (
        <div className="rounded-[16px] border border-[var(--primary-line)] bg-[var(--primary-050)] px-4 py-3 text-sm font-medium text-[var(--primary-strong)]">
          Sebesar <strong>{fmtIDR(review)}</strong> komisi sedang ditinjau tim Sensoria sebelum masuk antrean siap cair.
        </div>
      ) : null}

      <Card
        title={
          <h2 className="flex items-center gap-2 font-display text-[17px] font-bold text-ink">
            <BadgeCheck size={18} className="text-primary" /> Kode referal Anda
          </h2>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="rounded-[16px] border border-[var(--primary-line)] bg-[var(--primary-050)] px-5 py-3 font-mono text-2xl font-bold tracking-wider text-[var(--primary-strong)]">
            {code?.code ?? "—"}
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-ink-2">
            Bagikan kode ini kepada orang tua atau sekolah yang ingin berlangganan. Kode hanya berlaku
            untuk <strong className="text-ink">pembelian pertama</strong> setiap perangkat dan tidak dapat dipakai untuk
            perangkat milik mitra sendiri.
          </p>
        </div>
        <p className="mt-3 text-xs font-medium text-ink-2">
          {agency?.discount_enabled
            ? `Pembeli mendapat potongan ${agency?.discount_kind === "percent" ? `${Number(agency?.discount_value)}%` : fmtIDR(Number(agency?.discount_value))}${agency?.discount_max ? ` (maks ${fmtIDR(Number(agency.discount_max))})` : ""}.`
            : "Saat ini kode berlaku tanpa potongan harga — pendaftar tetap tercatat untuk Anda."}
        </p>
        {code?.code ? (
          <div className="mt-3 rounded-[14px] border border-[var(--line)] bg-[var(--surface-soft)] px-4 py-2.5 text-xs">
            <span className="font-semibold text-ink-2">Link Affiliate Play Store: </span>
            <span className="select-all font-mono font-bold text-primary-deep">
              {`https://aacsensoria.id/affiliate/?ref=${encodeURIComponent(code.code)}`}
            </span>
          </div>
        ) : null}
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card
          title={
            <h2 className="flex items-center gap-2 font-display text-[17px] font-bold text-ink">
              <Users size={18} className="text-primary" /> Pendaftar terbaru
            </h2>
          }
          action={
            <Link href="/partner/referrals" className="btn-ghost text-xs">
              Lihat Semua
            </Link>
          }
        >
          {recentReferrals.length === 0 ? (
            <EmptyState>Belum ada pendaftar.</EmptyState>
          ) : (
            <ul className="divide-y divide-[var(--line-on-white)] text-sm">
              {recentReferrals.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 py-3">
                  <div>
                    <p className="font-medium text-ink">{fmtDate(r.created_at)}</p>
                    <p className="font-mono text-[11px] text-ink-3">{r.transaction_ref}</p>
                  </div>
                  <div className="text-right">
                    <p className="font-bold text-ink tabular-nums">{fmtIDR(num(r.final_amount))}</p>
                    <p className="text-[11px] font-semibold uppercase text-ink-3">{r.status}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card
          title={
            <h2 className="flex items-center gap-2 font-display text-[17px] font-bold text-ink">
              <HandCoins size={18} className="text-primary" /> Komisi terbaru
            </h2>
          }
          action={
            <Link href="/partner/commissions" className="btn-ghost text-xs">
              Lihat Semua
            </Link>
          }
        >
          {recentCommissions.length === 0 ? (
            <EmptyState>Belum ada komisi.</EmptyState>
          ) : (
            <ul className="divide-y divide-[var(--line-on-white)] text-sm">
              {recentCommissions.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 py-3">
                  <div>
                    <p className="font-medium text-ink">{fmtDate(c.created_at)}</p>
                    <p className="text-[11px] font-semibold uppercase text-ink-3">
                      {c.status}
                      {c.status === "pending" ? ` · cair ${fmtDate(c.hold_until)}` : ""}
                    </p>
                  </div>
                  <p className="font-bold text-[var(--green-strong)] tabular-nums">
                    +{fmtIDR(num(c.commission_amount))}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <p className="text-xs text-ink-2">
        Komisi dihitung dari nilai pembayaran yang benar-benar diterima (setelah potongan), hanya untuk
        pembelian pertama per perangkat. Refund membatalkan komisi terkait sebelum dicairkan.
      </p>
    </div>
  );
}

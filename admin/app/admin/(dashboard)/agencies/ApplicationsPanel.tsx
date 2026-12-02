"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  XCircle,
  ClipboardCopy,
  Check,
  Inbox,
  ExternalLink,
  Loader2,
  MessageCircle,
} from "lucide-react";
import clsx from "clsx";
import { Card, fmtDate } from "@/components/ui";
import type { AgencyApplicationRow } from "@/lib/agencies";
import { approveApplicationAction, rejectApplicationAction } from "./actions";

const STATUS_STYLE: Record<string, string> = {
  pending: "bg-[var(--amber-tint)] text-[var(--amber-strong)] border-[var(--amber-line)]",
  approved: "bg-[var(--green-050)] text-[var(--green-strong)] border-[var(--green-line)]",
  rejected: "bg-[var(--red-tint)] text-[var(--red-strong)] border-[var(--red-line)]",
};

const KIND_LABEL: Record<string, string> = {
  school: "Sekolah / SLB",
  therapist: "Terapis",
  clinic: "Klinik",
  other: "Lainnya",
};

function toWhatsAppUrl(phone: string | null | undefined, message: string): string {
  const digits = String(phone ?? "").replace(/\D+/g, "");
  let normalized = digits;
  if (normalized.startsWith("0")) normalized = "62" + normalized.slice(1);
  const encoded = encodeURIComponent(message);
  return normalized ? `https://wa.me/${normalized}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

export default function ApplicationsPanel({
  applications,
  pendingCount,
  migrated,
  canApprove,
}: {
  applications: AgencyApplicationRow[];
  pendingCount: number;
  migrated: boolean;
  canApprove: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [issuedCredentials, setIssuedCredentials] = useState<{
    agencyId: string;
    agencyName: string;
    contactName?: string | null;
    contactPhone?: string | null;
    email: string;
    referralCode: string;
    tempPassword: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  // Approve modal state
  const [approveTarget, setApproveTarget] = useState<AgencyApplicationRow | null>(null);
  const [commissionKind, setCommissionKind] = useState<"percent" | "amount">("percent");
  const [commissionValue, setCommissionValue] = useState("10");
  const [holdDays, setHoldDays] = useState("7");
  const [minPayout, setMinPayout] = useState("50000");
  const [discountEnabled, setDiscountEnabled] = useState(true);
  const [discountKind, setDiscountKind] = useState<"percent" | "amount">("percent");
  const [discountValue, setDiscountValue] = useState("10");
  const [discountMax, setDiscountMax] = useState("");
  const [customPassword, setCustomPassword] = useState("");

  // Reject modal state
  const [rejectTarget, setRejectTarget] = useState<AgencyApplicationRow | null>(null);
  const [rejectReason, setRejectReason] = useState("");

  if (!migrated) {
    return (
      <Card
        title="Pengajuan Mitra Publik (Become Agency)"
        action={
          <span className="rounded-full border border-[var(--amber-line)] bg-[var(--amber-tint)] px-3 py-0.5 text-xs font-bold text-[var(--amber-strong)]">
            Migrasi SQL tertunda
          </span>
        }
      >
        <p className="text-sm text-ink-2">
          Tabel <code className="rounded bg-[var(--chip)] px-1.5 py-0.5 font-mono text-xs">agency_applications</code> belum dibuat di Supabase.
          Jalankan migrasi <code className="rounded bg-[var(--chip)] px-1.5 py-0.5 font-mono text-xs">20261128_rbac_roles_and_agency_applications.sql</code> untuk menerima pendaftaran publik dari{" "}
          <strong>aacsensoria.id/become-agency/</strong>.
        </p>
      </Card>
    );
  }

  function submitApprove(e: React.FormEvent) {
    e.preventDefault();
    if (!approveTarget) return;
    const appId = approveTarget.id;
    setFeedback(null);
    startTransition(async () => {
      const res = await approveApplicationAction({
        applicationId: appId,
        commissionKind,
        commissionValue: Number(commissionValue || 10),
        commissionHoldDays: Number(holdDays || 7),
        minPayout: Number(minPayout || 0),
        discountEnabled,
        discountKind,
        discountValue: Number(discountValue || 10),
        discountMax: discountMax.trim() ? Number(discountMax) : null,
        password: customPassword,
      });
      setFeedback({ ok: res.ok, text: res.message });
      if (res.ok && res.agencyId && res.email && res.referralCode && res.tempPassword) {
        setIssuedCredentials({
          agencyId: res.agencyId,
          agencyName: res.agencyName ?? approveTarget.name,
          contactName: res.contactName ?? approveTarget.contact_name,
          contactPhone: res.contactPhone ?? approveTarget.contact_phone,
          email: res.email,
          referralCode: res.referralCode,
          tempPassword: res.tempPassword,
        });
        setCopied(false);
        setApproveTarget(null);
        setCustomPassword("");
        router.refresh();
      }
    });
  }

  function submitReject(e: React.FormEvent) {
    e.preventDefault();
    if (!rejectTarget) return;
    const appId = rejectTarget.id;
    setFeedback(null);
    startTransition(async () => {
      const res = await rejectApplicationAction({
        applicationId: appId,
        reason: rejectReason,
      });
      setFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        setRejectTarget(null);
        setRejectReason("");
        router.refresh();
      }
    });
  }

  function buildInviteMessage(creds: NonNullable<typeof issuedCredentials>): string {
    const greeting = creds.contactName ? `Halo ${creds.contactName},` : "Halo Mitra Sensoria,";
    const affiliateUrl = `https://aacsensoria.id/affiliate/?ref=${encodeURIComponent(creds.referralCode)}`;
    return [
      greeting,
      `Selamat bergabung di Program Kemitraan Resmi *Sensoria AAC* (${creds.agencyName})!`,
      ``,
      `Berikut kredensial & tautan resmi Anda:`,
      `• *Kode Referal:* ${creds.referralCode}`,
      `• *Link Affiliate Play Store:* ${affiliateUrl}`,
      `• *Portal Partner:* https://admin.aacsensoria.id/partner/login`,
      `• *Email Login:* ${creds.email}`,
      `• *Sandi Sementara:* ${creds.tempPassword}`,
      ``,
      `Harap segera ganti sandi saat pertama kali masuk. Terima kasih telah mendampingi anak-anak Indonesia berkomunikasi!`,
    ].join("\n");
  }

  function copyCredentials() {
    if (!issuedCredentials) return;
    navigator.clipboard.writeText(buildInviteMessage(issuedCredentials)).then(() => setCopied(true));
  }

  return (
    <div className="space-y-4">
      {feedback ? (
        <div
          className={clsx(
            "rounded-[16px] border px-4 py-3 text-sm font-semibold",
            feedback.ok
              ? "border-[var(--green-line)] bg-[var(--green-050)] text-[var(--green-strong)]"
              : "border-[var(--red-line)] bg-[var(--red-tint)] text-[var(--red-strong)]",
          )}
          role="status"
        >
          {feedback.text}
        </div>
      ) : null}

      {issuedCredentials ? (
        <div className="rounded-[20px] border border-[var(--primary-line)] bg-[var(--primary-050)] p-5 shadow-glass">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-display text-base font-bold text-[var(--primary-strong)]">
                Kredensial Partner Baru Siap Dikirim
              </p>
              <p className="mt-0.5 text-xs text-ink-soft">
                Simpan &amp; kirim sekarang via WhatsApp — sandi sementara tidak disimpan ulang dalam bentuk teks biasa.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={toWhatsAppUrl(
                  issuedCredentials.contactPhone,
                  buildInviteMessage(issuedCredentials),
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full bg-[#16A34A] px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-[#15803D]"
              >
                <MessageCircle size={14} />
                Kirim via WhatsApp
              </a>
              <button type="button" onClick={copyCredentials} className="btn-primary text-xs">
                {copied ? <Check size={14} /> : <ClipboardCopy size={14} />}
                {copied ? "Tersalin!" : "Salin Undangan Mitra"}
              </button>
              <button
                type="button"
                onClick={() => setIssuedCredentials(null)}
                className="btn-ghost"
              >
                Tutup
              </button>
            </div>
          </div>

          <div className="mt-4 grid gap-3 rounded-[16px] border border-[var(--line-on-white)] bg-surface p-4 text-xs sm:grid-cols-3">
            <div>
              <p className="font-semibold text-ink-3">Kode Referal</p>
              <p className="mt-1 font-mono text-sm font-bold text-primary-deep">
                {issuedCredentials.referralCode}
              </p>
            </div>
            <div>
              <p className="font-semibold text-ink-3">Email Partner</p>
              <p className="mt-1 font-mono font-semibold text-ink">{issuedCredentials.email}</p>
            </div>
            <div>
              <p className="font-semibold text-ink-3">Sandi Sementara</p>
              <p className="mt-1 font-mono font-bold text-[var(--red-strong)]">
                {issuedCredentials.tempPassword}
              </p>
            </div>
          </div>

          <div className="mt-3 text-right">
            <Link
              href={`/admin/agencies/${issuedCredentials.agencyId}`}
              className="inline-flex items-center gap-1 text-xs font-bold text-primary-deep hover:underline"
            >
              Buka halaman detail agency <ExternalLink size={12} />
            </Link>
          </div>
        </div>
      ) : null}

      <Card
        title={
          <div className="flex items-center gap-2">
            <Inbox size={18} className="text-primary" />
            <span className="font-display text-[17px] font-bold text-ink">
              Pengajuan Become Agency
            </span>
            {pendingCount > 0 ? (
              <span className="rounded-full bg-[var(--amber-tint)] px-2.5 py-0.5 text-xs font-bold text-[var(--amber-strong)] border border-[var(--amber-line)]">
                {pendingCount} menunggu
              </span>
            ) : null}
          </div>
        }
      >
        {applications.length === 0 ? (
          <p className="rounded-[14px] bg-surface-2 px-4 py-6 text-center text-sm font-medium text-ink-2">
            Belum ada pendaftar baru dari halaman publik{" "}
            <span className="font-mono text-xs text-primary-deep">/become-agency/</span>.
          </p>
        ) : (
          <div className="divide-y divide-[var(--line-on-white)]">
            {applications.map((app) => (
              <div
                key={app.id}
                className="flex flex-col gap-3 py-4 first:pt-1 last:pb-1 lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-display text-[15px] font-bold text-ink">{app.name}</p>
                    <span className="rounded-full bg-[var(--chip)] px-2.5 py-0.5 text-[11px] font-bold text-ink-soft">
                      {KIND_LABEL[app.kind] ?? app.kind}
                    </span>
                    <span
                      className={clsx(
                        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase",
                        STATUS_STYLE[app.status] ?? "bg-[var(--chip)] text-ink-2 border-ink-line",
                      )}
                    >
                      {app.status}
                    </span>
                  </div>
                  <p className="text-xs font-medium text-ink-2">
                    PIC: <strong className="text-ink">{app.contact_name}</strong> · {app.city} ·{" "}
                    <span className="font-mono">{app.contact_email}</span> · {app.contact_phone}
                  </p>
                  {app.estimated_reach || app.website_or_social || app.notes ? (
                    <p className="text-xs text-ink-3">
                      {[app.estimated_reach ? `Jangkauan: ${app.estimated_reach}` : "", app.website_or_social ?? "", app.notes ?? ""]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  ) : null}
                  <p className="text-[11px] text-ink-3">
                    Dikirim: {fmtDate(app.created_at)}
                    {app.reviewed_by_email ? ` · Ditinjau oleh ${app.reviewed_by_email}` : ""}
                    {app.rejection_reason ? ` · Alasan: ${app.rejection_reason}` : ""}
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {app.status === "pending" && canApprove ? (
                    <>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => setApproveTarget(app)}
                        className="btn-primary text-xs"
                      >
                        <CheckCircle2 size={14} /> Setujui &amp; Buat Akun
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => {
                          setRejectTarget(app);
                          setRejectReason("");
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--red-line)] bg-[var(--red-tint)] px-3.5 py-2 text-xs font-bold text-[var(--red-strong)] transition hover:opacity-85"
                      >
                        <XCircle size={14} /> Tolak
                      </button>
                    </>
                  ) : app.status === "approved" && app.approved_agency_id ? (
                    <Link
                      href={`/admin/agencies/${app.approved_agency_id}`}
                      className="btn-ghost"
                    >
                      Lihat Agency →
                    </Link>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Modal Approve Application */}
      {approveTarget ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1E2230]/40 p-4 backdrop-blur-[2px]"
          onClick={() => (pending ? undefined : setApproveTarget(null))}
        >
          <div
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-[24px] border border-[var(--card-border)] bg-surface p-6 shadow-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-display text-lg font-bold text-ink">
              Setujui Mitra: {approveTarget.name}
            </h3>
            <p className="mt-1 text-xs text-ink-2">
              {approveTarget.contact_name} ({approveTarget.contact_email}) · {approveTarget.city}
            </p>

            <form onSubmit={submitApprove} className="mt-5 space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Tipe Komisi
                  </span>
                  <select
                    value={commissionKind}
                    onChange={(e) =>
                      setCommissionKind(e.target.value === "amount" ? "amount" : "percent")
                    }
                    className="glass-input"
                  >
                    <option value="percent">Persentase (%)</option>
                    <option value="amount">Nominal Tetap (IDR)</option>
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Nilai Komisi
                  </span>
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    required
                    value={commissionValue}
                    onChange={(e) => setCommissionValue(e.target.value)}
                    className="glass-input"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Masa Tahan Komisi (hari)
                  </span>
                  <input
                    type="number"
                    min="0"
                    max="90"
                    required
                    value={holdDays}
                    onChange={(e) => setHoldDays(e.target.value)}
                    className="glass-input"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-ink-soft">
                    Minimum Payout (IDR)
                  </span>
                  <input
                    type="number"
                    min="0"
                    required
                    value={minPayout}
                    onChange={(e) => setMinPayout(e.target.value)}
                    className="glass-input"
                  />
                </label>
              </div>

              <div className="rounded-[16px] border border-[var(--line-on-cream)] bg-surface-2 p-4 space-y-3">
                <label className="flex items-center gap-2 text-xs font-bold text-ink">
                  <input
                    type="checkbox"
                    checked={discountEnabled}
                    onChange={(e) => setDiscountEnabled(e.target.checked)}
                    className="h-4 w-4 accent-[#7C5AE8]"
                  />
                  Aktifkan diskon pembeli saat memakai kode referal
                </label>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-semibold text-ink-2">
                      Tipe Diskon
                    </span>
                    <select
                      value={discountKind}
                      onChange={(e) =>
                        setDiscountKind(e.target.value === "amount" ? "amount" : "percent")
                      }
                      className="glass-input"
                    >
                      <option value="percent">Persen (%)</option>
                      <option value="amount">Nominal (IDR)</option>
                    </select>
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-semibold text-ink-2">
                      Nilai Diskon
                    </span>
                    <input
                      type="number"
                      min="0.01"
                      step="any"
                      required
                      value={discountValue}
                      onChange={(e) => setDiscountValue(e.target.value)}
                      className="glass-input"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-semibold text-ink-2">
                      Maks Potongan (opsional)
                    </span>
                    <input
                      type="number"
                      min="1"
                      placeholder="Tak terbatas"
                      value={discountMax}
                      onChange={(e) => setDiscountMax(e.target.value)}
                      className="glass-input"
                    />
                  </label>
                </div>
              </div>

              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-ink-soft">
                  Sandi Sementara Partner (opsional — kosongkan untuk auto-generate aman)
                </span>
                <input
                  type="text"
                  value={customPassword}
                  onChange={(e) => setCustomPassword(e.target.value)}
                  placeholder="Biarkan kosong agar sistem membuat sandi acak 14 karakter"
                  className="glass-input font-mono"
                />
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setApproveTarget(null)}
                  className="btn-ghost"
                >
                  Batal
                </button>
                <button type="submit" disabled={pending} className="btn-primary">
                  {pending ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                  Setujui &amp; Terbitkan Kode
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Modal Reject Application */}
      {rejectTarget ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1E2230]/40 p-4 backdrop-blur-[2px]"
          onClick={() => (pending ? undefined : setRejectTarget(null))}
        >
          <div
            className="w-full max-w-md rounded-[24px] border border-[var(--card-border)] bg-surface p-6 shadow-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-display text-lg font-bold text-ink">
              Tolak Pengajuan: {rejectTarget.name}
            </h3>
            <p className="mt-1 text-xs text-ink-2">
              {rejectTarget.contact_email} · {rejectTarget.city}
            </p>
            <form onSubmit={submitReject} className="mt-4 space-y-4">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-ink-soft">
                  Alasan penolakan (internal / catatan audit)
                </span>
                <textarea
                  required
                  minLength={3}
                  rows={3}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="mis. Data kontak tidak dapat dihubungi atau belum memenuhi kriteria kemitraan"
                  className="glass-input"
                />
              </label>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setRejectTarget(null)}
                  className="btn-ghost"
                >
                  Batal
                </button>
                <button type="submit" disabled={pending} className="btn-danger">
                  {pending ? <Loader2 size={14} className="animate-spin" /> : null}
                  Konfirmasi Tolak
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}

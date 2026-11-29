"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Link2,
  QrCode,
  RefreshCw,
  PlayCircle,
  ShieldAlert,
  ShieldCheck,
  Clock,
  Loader2,
  CheckCircle2,
  XCircle,
  Copy,
  Upload,
  Paperclip,
  Plus,
} from "lucide-react";
import clsx from "clsx";
import { Card } from "@/components/ui";
import Modal from "@/components/Modal";
import {
  startLinkAction,
  verifyLinkAction,
  setQrisPayloadAction,
  uploadQrisImageAction,
  refreshMerchantAction,
  runWorkerAction,
} from "./actions";
import type { MerchantView } from "@/lib/qrisApi";

type LinkStep = "phone" | "otp";

const STATUS_STYLES: Record<MerchantView["status"], { badge: string; label: string }> = {
  active: {
    badge: "bg-[var(--green-050)] text-[var(--green-strong)] border-[var(--green-line)]",
    label: "Aktif",
  },
  token_expired: {
    badge: "bg-[var(--amber-tint)] text-[var(--amber-strong)] border-[var(--amber-line)]",
    label: "Token Kedaluwarsa",
  },
  disabled: {
    badge: "bg-surface-2 text-ink-3 border-ink-line",
    label: "Nonaktif",
  },
};

export default function PaymentGatewayPanel({
  initialMerchants,
  loadError,
}: {
  initialMerchants: MerchantView[];
  loadError: string | null;
}) {
  const router = useRouter();
  const [merchants, setMerchants] = useState(initialMerchants);
  useEffect(() => {
    setMerchants(initialMerchants);
  }, [initialMerchants]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
    loadError ? { ok: false, text: loadError } : null,
  );
  const [pending, startTransition] = useTransition();

  // ── Link flow state (inside Modal) ──
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [linkStep, setLinkStep] = useState<LinkStep>("phone");
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [otpToken, setOtpToken] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);

  // ── QRIS paste / image state ──
  const [qrMerchantId, setQrMerchantId] = useState<string | null>(null);
  const [qrPayload, setQrPayload] = useState("");
  const [qrFile, setQrFile] = useState<File | null>(null);
  const [uploading, startUploading] = useTransition();

  function run(
    fn: () => Promise<{ ok: boolean; message: string; data?: unknown }>,
    after?: () => void,
  ) {
    setMessage(null);
    startTransition(async () => {
      const res = await fn();
      setMessage({ ok: res.ok, text: res.message });
      if (res.ok) {
        after?.();
        router.refresh();
      }
    });
  }

  const uploadQris = (merchantId: string) => {
    if (!qrFile) return;
    setMessage(null);
    startUploading(async () => {
      const res = await uploadQrisImageAction(merchantId, qrFile);
      setMessage({ ok: res.ok, text: res.message });
      if (res.ok) {
        setQrFile(null);
        setQrMerchantId(null);
        router.refresh();
      }
    });
  };

  const startOtp = () => {
    setLinkError(null);
    startTransition(async () => {
      const res = await startLinkAction(phone);
      if (res.ok && res.data) {
        setOtpToken(res.data.otp_token);
        setDeviceId(res.data.device_id);
        setLinkStep("otp");
      } else {
        setLinkError(res.message);
      }
    });
  };

  const verifyOtp = () => {
    setLinkError(null);
    startTransition(async () => {
      const res = await verifyLinkAction({ phone, otp, otpToken, deviceId });
      if (res.ok) {
        setLinkStep("phone");
        setPhone("");
        setOtp("");
        setOtpToken("");
        setDeviceId("");
        setLinkModalOpen(false);
        setMessage({ ok: true, text: res.message });
        router.refresh();
      } else {
        setLinkError(res.message);
      }
    });
  };

  const pasteQris = (merchantId: string) =>
    run(async () => {
      const res = await setQrisPayloadAction(merchantId, qrPayload);
      if (res.ok) {
        setQrPayload("");
        setQrMerchantId(null);
      }
      return { ok: res.ok, message: res.message };
    });

  const summary = {
    total: merchants.length,
    ready: merchants.filter((m) => m.ready).length,
    tokenExpired: merchants.filter((m) => m.status === "token_expired").length,
  };

  return (
    <div className="space-y-6">
      {message ? (
        <div
          className={clsx(
            "flex items-center gap-2 rounded-2xl border px-4 py-3 text-sm font-medium",
            message.ok
              ? "border-[var(--green-line)] bg-[var(--green-050)] text-[var(--green-strong)]"
              : "border-[var(--red-line)] bg-[var(--red-tint)] text-[var(--red-strong)]",
          )}
        >
          {message.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
          {message.text}
        </div>
      ) : null}

      {/* Summary strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card>
          <p className="text-xs font-bold uppercase tracking-wider text-ink-2">
            Merchant
          </p>
          <p className="mt-1 font-display text-2xl font-bold text-ink tabular-nums">
            {summary.total}
          </p>
        </Card>
        <Card>
          <p className="text-xs font-bold uppercase tracking-wider text-ink-2">
            Siap menerima
          </p>
          <p className="mt-1 font-display text-2xl font-bold text-[var(--green-strong)] tabular-nums">
            {summary.ready}
          </p>
        </Card>
        <Card>
          <p className="text-xs font-bold uppercase tracking-wider text-ink-2">
            Perlu link ulang
          </p>
          <p
            className={clsx(
              "mt-1 font-display text-2xl font-bold tabular-nums",
              summary.tokenExpired > 0 ? "text-[var(--amber-strong)]" : "text-ink",
            )}
          >
            {summary.tokenExpired}
          </p>
        </Card>
      </div>

      {/* Merchant list */}
      <Card
        title="Akun Merchant GoBiz"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => run(() => runWorkerAction())}
              disabled={pending}
              className="btn-ghost border-primary-line bg-primary-soft/65 text-primary-deep hover:bg-primary-soft"
            >
              {pending ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <PlayCircle size={13} />
              )}
              Jalankan Sweep
            </button>
            <button
              type="button"
              onClick={() => {
                setLinkError(null);
                setLinkModalOpen(true);
              }}
              className="btn-primary text-xs"
            >
              <Plus size={14} /> Tautkan GoBiz
            </button>
          </div>
        }
      >
        {merchants.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-ink-line bg-surface-2 px-6 py-8 text-center text-sm font-medium text-ink-2">
            Belum ada merchant tertaut. Klik &ldquo;Tautkan GoBiz&rdquo; di kanan atas.
          </p>
        ) : (
          <div className="space-y-3">
            {merchants.map((m) => {
              const st = STATUS_STYLES[m.status];
              return (
                <div
                  key={m.merchant_id}
                  className="rounded-2xl border border-ink-line bg-surface-2 p-4"
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <span
                      className={clsx(
                        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-bold",
                        st.badge,
                      )}
                    >
                      {st.label}
                    </span>
                    <span className="font-display font-bold text-ink">
                      {m.merchant_name}
                    </span>
                    <span className="font-mono text-xs text-ink-3">{m.merchant_id}</span>
                    {m.phone ? <span className="text-xs text-ink-2">· {m.phone}</span> : null}
                    <span className="ml-auto flex items-center gap-2 text-xs font-semibold">
                      {m.ready ? (
                        <span className="inline-flex items-center gap-1 text-[var(--green-strong)]">
                          <ShieldCheck size={13} /> Siap
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[var(--amber-strong)]">
                          <ShieldAlert size={13} /> Belum siap
                        </span>
                      )}
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-xs text-ink-2">
                    <span className="inline-flex items-center gap-1">
                      <Clock size={12} className="text-ink-3" />
                      Token:{" "}
                      {m.token_age_hours === null ? "—" : `${m.token_age_hours} jam lalu`}
                    </span>
                    <span>
                      QRIS:{" "}
                      {m.has_static_qris
                        ? `ada (${m.static_qris_source === "image" ? "gambar" : "tempel"})`
                        : "belum ada"}
                    </span>
                    <span>
                      Last sync:{" "}
                      {m.last_sync
                        ? new Date(m.last_sync).toLocaleString("id-ID", {
                            timeZone: "Asia/Jakarta",
                          })
                        : "—"}
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => run(() => refreshMerchantAction(m.merchant_id))}
                      disabled={pending}
                      className="btn-ghost"
                    >
                      <RefreshCw size={12} /> Refresh token
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQrMerchantId(
                          qrMerchantId === m.merchant_id ? null : m.merchant_id,
                        );
                        setQrPayload("");
                        setQrFile(null);
                      }}
                      disabled={pending || uploading}
                      className="btn-ghost"
                    >
                      <QrCode size={12} /> {m.has_static_qris ? "Ganti QRIS" : "Set QRIS"}
                    </button>
                  </div>

                  {qrMerchantId === m.merchant_id ? (
                    <div className="mt-3 space-y-2.5 rounded-2xl border border-ink-line bg-surface p-3.5">
                      <textarea
                        value={qrPayload}
                        onChange={(e) => setQrPayload(e.target.value)}
                        rows={3}
                        placeholder="Tempel payload QRIS STATIS di sini (string EMV yang diawali 0002…). Atau unggah gambar QRIS resmi di bawah."
                        className="glass-input font-mono text-xs"
                      />
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => pasteQris(m.merchant_id)}
                          disabled={pending || uploading || !qrPayload.trim()}
                          className="btn-primary px-4 py-2 text-xs"
                        >
                          <Copy size={12} /> Simpan payload
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setQrMerchantId(null);
                            setQrPayload("");
                            setQrFile(null);
                          }}
                          className="btn-ghost"
                        >
                          Batal
                        </button>
                      </div>

                      <div className="border-t border-dashed border-ink-line pt-3">
                        <p className="text-[11px] text-ink-3">
                          atau unggah gambar QRIS resmi (PNG/JPEG, maks 5 MB) — payload
                          dibaca server dari gambar:
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <label
                            className={clsx(
                              "btn-ghost cursor-pointer",
                              (pending || uploading) && "pointer-events-none opacity-50",
                            )}
                          >
                            <Paperclip size={12} />
                            {qrFile ? "Ganti berkas" : "Pilih berkas"}
                            <input
                              type="file"
                              accept="image/png,image/jpeg"
                              className="hidden"
                              onChange={(e) => {
                                setQrFile(e.target.files?.[0] ?? null);
                                e.target.value = "";
                              }}
                            />
                          </label>
                          {qrFile ? (
                            <span className="inline-flex max-w-full items-center gap-1 truncate rounded-full border border-ink-line bg-surface-2 px-3 py-1 text-[11px] font-medium text-ink-2">
                              <Paperclip size={11} /> {qrFile.name} ·{" "}
                              {Math.ceil(qrFile.size / 1024)} KB
                            </span>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => uploadQris(m.merchant_id)}
                            disabled={pending || uploading || !qrFile}
                            className="btn-primary px-4 py-2 text-xs"
                          >
                            {uploading ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              <Upload size={12} />
                            )}
                            {uploading ? "Mengunggah…" : "Unggah gambar"}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Taut Akun GoBiz (OTP) Modal */}
      <Modal
        open={linkModalOpen}
        onClose={() => setLinkModalOpen(false)}
        busy={pending}
        size="md"
        title={
          <span className="flex items-center gap-2">
            <Link2 size={18} className="text-primary" /> Taut Akun GoBiz (OTP)
          </span>
        }
        subtitle="Hubungkan akun GoBiz via SMS OTP untuk menerima mutasi dan refresh token otomatis."
      >
        <div className="space-y-4">
          {linkError ? (
            <p className="rounded-[14px] border border-[var(--red-line)] bg-[var(--red-tint)] px-3.5 py-2.5 text-xs font-semibold text-[var(--red-strong)]">
              {linkError}
            </p>
          ) : null}

          {linkStep === "phone" ? (
            <div className="space-y-3">
              <p className="text-sm text-ink-2">
                Masukkan nomor HP terdaftar Gojek/GoBiz (format 08… / +62…). Device sesi dibuat
                otomatis dan dipakai permanen untuk refresh token.
              </p>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="0812 3456 7890"
                inputMode="tel"
                className="glass-input"
                autoFocus
              />
              <div className="flex justify-end gap-2 border-t border-[var(--line-on-white)] pt-4">
                <button
                  type="button"
                  onClick={() => setLinkModalOpen(false)}
                  disabled={pending}
                  className="btn-ghost"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={startOtp}
                  disabled={pending || !phone.trim()}
                  className="btn-primary"
                >
                  {pending ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Link2 size={14} />
                  )}
                  Kirim OTP
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-ink-2">
                OTP dikirim ke <span className="font-semibold text-ink">{phone}</span>. Jangan tutup
                dialog ini sebelum verifikasi selesai.
              </p>
              <input
                value={otp}
                onChange={(e) => setOtp(e.target.value)}
                placeholder="Kode OTP (6 digit)"
                inputMode="numeric"
                maxLength={8}
                className="glass-input font-mono tracking-widest"
                autoFocus
              />
              <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--line-on-white)] pt-4">
                <button
                  type="button"
                  onClick={() => {
                    setLinkStep("phone");
                    setOtp("");
                    setLinkError(null);
                  }}
                  disabled={pending}
                  className="btn-ghost"
                >
                  Ubah Nomor
                </button>
                <button
                  type="button"
                  onClick={verifyOtp}
                  disabled={pending || !otp.trim()}
                  className="btn-primary"
                >
                  {pending ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <ShieldCheck size={14} />
                  )}
                  Verifikasi OTP
                </button>
              </div>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}

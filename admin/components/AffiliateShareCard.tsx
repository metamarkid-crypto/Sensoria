"use client";

import { useState } from "react";
import { Check, ClipboardCopy, Share2, MessageCircle, Mail } from "lucide-react";

export default function AffiliateShareCard({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const affiliateUrl = `https://aacsensoria.id/affiliate/?ref=${encodeURIComponent(code)}`;
  const shareText = `Yuk bantu anak berkomunikasi lebih mandiri dengan Sensoria AAC! Download lewat tautan resmi ini (kode rujukan: ${code}):`;
  const encodedUrl = encodeURIComponent(affiliateUrl);
  const encodedText = encodeURIComponent(shareText);
  const encodedFull = encodeURIComponent(`${shareText}\n${affiliateUrl}`);

  function handleCopy() {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(affiliateUrl).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      });
    }
  }

  async function handleNativeShare() {
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: "Sensoria AAC — Aplikasi Komunikasi Anak",
          text: shareText,
          url: affiliateUrl,
        });
        return;
      } catch {
        /* user cancelled or unsupported */
      }
    }
    handleCopy();
  }

  const socials = [
    {
      name: "WhatsApp",
      href: `https://wa.me/?text=${encodedFull}`,
      cls: "border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D] hover:bg-[#DCFCE7]",
    },
    {
      name: "Facebook",
      href: `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}&quote=${encodedText}`,
      cls: "border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8] hover:bg-[#DBEAFE]",
    },
    {
      name: "X / Twitter",
      href: `https://twitter.com/intent/tweet?text=${encodedText}&url=${encodedUrl}`,
      cls: "border-[#CBD5E1] bg-[#F8FAFC] text-[#0F172A] hover:bg-[#E2E8F0]",
    },
    {
      name: "Telegram",
      href: `https://t.me/share/url?url=${encodedUrl}&text=${encodedText}`,
      cls: "border-[#BAE6FD] bg-[#F0F9FF] text-[#0369A1] hover:bg-[#E0F2FE]",
    },
    {
      name: "LinkedIn",
      href: `https://www.linkedin.com/sharing/share-offsite/?url=${encodedUrl}`,
      cls: "border-[#C7D2FE] bg-[#EEF2FF] text-[#3730A3] hover:bg-[#E0E7FF]",
    },
    {
      name: "Email",
      href: `mailto:?subject=${encodeURIComponent("Rekomendasi Aplikasi Sensoria AAC")}&body=${encodedFull}`,
      cls: "border-ink-line bg-surface text-ink-soft hover:bg-[var(--hover-soft)]",
    },
  ];

  return (
    <div className="mt-4 rounded-[16px] border border-[var(--line)] bg-[var(--surface-soft)] p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-bold uppercase tracking-wider text-ink-3">
            Link Affiliate Play Store Anda
          </p>
          <p className="mt-1 select-all break-all font-mono text-xs font-bold text-primary-deep sm:text-[13px]">
            {affiliateUrl}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button type="button" onClick={handleCopy} className="btn-primary text-xs">
            {copied ? <Check size={14} /> : <ClipboardCopy size={14} />}
            {copied ? "Tersalin!" : "Salin Link"}
          </button>
          <button type="button" onClick={handleNativeShare} className="btn-ghost text-xs">
            <Share2 size={14} />
            Bagikan
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--line)] pt-3">
        <span className="mr-1 text-[11px] font-semibold text-ink-3">Bagikan ke:</span>
        {socials.map((s) => (
          <a
            key={s.name}
            href={s.href}
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[11.5px] font-bold transition ${s.cls}`}
          >
            {s.name === "WhatsApp" ? <MessageCircle size={12} /> : null}
            {s.name === "Email" ? <Mail size={12} /> : null}
            {s.name}
          </a>
        ))}
      </div>
    </div>
  );
}

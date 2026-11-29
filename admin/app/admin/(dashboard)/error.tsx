"use client";

import Link from "next/link";
import { AlertTriangle, RotateCcw } from "lucide-react";

export default function AdminDashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const isAuthDenied =
    error.name === "OwnerRequiredError" ||
    error.name === "PermissionDeniedError" ||
    /owner role required|akses ditolak/i.test(error.message ?? "");

  return (
    <div className="mx-auto max-w-lg py-12">
      <div className="glass-card space-y-4 p-6">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[14px] bg-[var(--amber-tint)] text-[var(--amber-strong)]">
            <AlertTriangle size={18} />
          </div>
          <div>
            <h2 className="font-display text-lg font-bold text-ink">
              {isAuthDenied ? "Akses Dibatasi" : "Terjadi kesalahan"}
            </h2>
            <p className="mt-1 text-sm text-ink-2">
              {isAuthDenied
                ? error.message || "Halaman atau aksi ini dibatasi oleh aturan RBAC."
                : error.message || "Gagal memuat halaman. Silakan coba lagi."}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={reset} className="btn-primary">
            <RotateCcw size={14} /> Coba lagi
          </button>
          <Link href="/admin" className="btn-ghost">
            Kembali ke Executive
          </Link>
        </div>
      </div>
    </div>
  );
}

import clsx from "clsx";
import type { ReactNode } from "react";
import type { TransactionStatus, SubscriptionStatus } from "@/lib/types";

export function Card({
  title,
  action,
  children,
  className,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={clsx("glass-card p-5", className)}>
      {(title || action) && (
        <header className="mb-4 flex items-center justify-between gap-3">
          {typeof title === "string" ? (
            <h2 className="font-display text-[17px] font-bold tracking-tight text-ink">
              {title}
            </h2>
          ) : (
            title
          )}
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function StatCard({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  accent?: boolean;
}) {
  return (
    <div
      className={clsx(
        "glass-card relative overflow-hidden p-5 transition hover:-translate-y-0.5 hover:shadow-panel",
        accent && "border-primary-line bg-primary-soft/65",
      )}
    >
      <p className="text-[13px] font-medium text-ink-2">{label}</p>
      <p className="mt-2.5 font-display text-[26px] font-bold leading-tight tracking-tight text-ink tabular-nums">
        {value}
      </p>
      {sub ? <p className="mt-1.5 text-xs font-medium text-ink-3">{sub}</p> : null}
    </div>
  );
}

const TX_STYLES: Record<TransactionStatus, string> = {
  pending: "bg-[var(--amber-tint)] text-[var(--amber-strong)] border-[var(--amber-line)]",
  paid: "bg-[var(--green-050)] text-[var(--green-strong)] border-[var(--green-line)]",
  failed: "bg-[var(--red-tint)] text-[var(--red-strong)] border-[var(--red-line)]",
  refunded: "bg-[var(--primary-050)] text-[var(--primary-strong)] border-[var(--primary-line)]",
};

export function TransactionBadge({ status }: { status: TransactionStatus }) {
  return (
    <span
      className={clsx(
        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11.5px] font-bold capitalize",
        TX_STYLES[status],
      )}
    >
      {status}
    </span>
  );
}

const SUB_STYLES: Record<SubscriptionStatus, string> = {
  trial: "bg-[var(--blue-tint)] text-[var(--blue-strong)] border-[var(--blue-line)]",
  active: "bg-[var(--green-050)] text-[var(--green-strong)] border-[var(--green-line)]",
  expired: "bg-[var(--chip)] text-[var(--ink-2)] border-[var(--line-on-cream)]",
  cancelled: "bg-[var(--red-tint)] text-[var(--red-strong)] border-[var(--red-line)]",
};

export function SubscriptionBadge({ status }: { status: SubscriptionStatus }) {
  return (
    <span
      className={clsx(
        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11.5px] font-bold capitalize",
        SUB_STYLES[status],
      )}
    >
      {status}
    </span>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-ink-line bg-surface-2 px-6 py-10 text-center text-sm font-medium text-ink-2">
      {children}
    </div>
  );
}

export const fmtIDR = (n: number) =>
  new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(n);

export const fmtDate = (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat("id-ID", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Jakarta",
      }).format(new Date(iso))
    : "—";

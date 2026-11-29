import Link from "next/link";
import clsx from "clsx";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";

export const PAGE_SIZE = 10;

export type QueryParams = Record<string, string | string[] | undefined>;

export function hrefWith(
  basePath: string,
  params: QueryParams,
  overrides: Record<string, string | undefined> = {},
): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value == null || value === "") continue;
    if (Array.isArray(value)) value.forEach((v) => sp.append(key, v));
    else sp.set(key, value);
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value == null || value === "") sp.delete(key);
    else sp.set(key, value);
  }
  const qs = sp.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

export function parsePage(raw: string | string[] | undefined): number {
  const n = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}

function pageWindow(current: number, pages: number): Array<number | "gap"> {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const out: Array<number | "gap"> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(pages - 1, current + 1);
  if (start > 2) out.push("gap");
  for (let n = start; n <= end; n++) out.push(n);
  if (end < pages - 1) out.push("gap");
  out.push(pages);
  return out;
}

export function Pagination({
  basePath,
  params = {},
  page,
  total,
  pageSize = PAGE_SIZE,
  label = "rows",
  pageParam = "page",
}: {
  basePath: string;
  params?: QueryParams;
  page: number;
  total: number;
  pageSize?: number;
  label?: string;
  pageParam?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pages);
  const from = total === 0 ? 0 : (current - 1) * pageSize + 1;
  const to = Math.min(current * pageSize, total);

  const navBtn =
    "inline-flex h-9 min-w-9 items-center justify-center rounded-full border border-[var(--line-on-cream)] bg-surface px-2.5 text-xs font-semibold text-ink-soft transition hover:border-primary-line hover:bg-[var(--hover-soft)] hover:text-primary-deep";

  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[16px] border border-[var(--line-on-white)] bg-surface-2 px-3.5 py-2.5">
      <div className="text-xs text-ink-2">
        <p>
          Baris{" "}
          <span className="font-bold text-ink">
            {from.toLocaleString("id-ID")}–{to.toLocaleString("id-ID")}
          </span>{" "}
          dari {total.toLocaleString("id-ID")} {label} · {pageSize} / halaman
        </p>
        <p className="mt-0.5 font-bold text-primary-deep">
          Halaman {current} dari {pages}
        </p>
      </div>

      <nav className="flex max-w-full items-center gap-1 overflow-x-auto" aria-label="Pagination">
        <Link
          href={hrefWith(basePath, params, { [pageParam]: "1" })}
          aria-label="First page"
          aria-disabled={current === 1}
          className={clsx(
            navBtn,
            (current === 1 || pages === 1) && "pointer-events-none opacity-40",
          )}
        >
          <ChevronsLeft size={14} />
        </Link>
        <Link
          href={hrefWith(basePath, params, { [pageParam]: String(current - 1) })}
          aria-label="Previous page"
          aria-disabled={current === 1}
          className={clsx(
            navBtn,
            "gap-1 pl-2 pr-3",
            (current === 1 || pages === 1) && "pointer-events-none opacity-40",
          )}
        >
          <ChevronLeft size={15} /> Prev
        </Link>

        {pageWindow(current, pages).map((n, i) =>
          n === "gap" ? (
            <span key={`gap-${i}`} className="px-1 text-xs text-ink-3">
              …
            </span>
          ) : (
            <Link
              key={n}
              href={hrefWith(basePath, params, { [pageParam]: String(n) })}
              aria-current={n === current ? "page" : undefined}
              className={clsx(
                navBtn,
                n === current &&
                  "!border-primary-line !bg-primary-soft !text-primary-deep !font-bold",
              )}
            >
              {n}
            </Link>
          ),
        )}

        <Link
          href={hrefWith(basePath, params, { [pageParam]: String(current + 1) })}
          aria-label="Next page"
          aria-disabled={current === pages}
          className={clsx(
            navBtn,
            "gap-1 pl-3 pr-2",
            (current === pages || pages === 1) && "pointer-events-none opacity-40",
          )}
        >
          Next <ChevronRight size={15} />
        </Link>
        <Link
          href={hrefWith(basePath, params, { [pageParam]: String(pages) })}
          aria-label="Last page"
          aria-disabled={current === pages}
          className={clsx(
            navBtn,
            (current === pages || pages === 1) && "pointer-events-none opacity-40",
          )}
        >
          <ChevronsRight size={14} />
        </Link>
      </nav>
    </div>
  );
}

export function PagerBar({
  basePath,
  params = {},
  page,
  total,
  pageSize = PAGE_SIZE,
  label = "rows",
  pageParam = "page",
}: {
  basePath: string;
  params?: QueryParams;
  page: number;
  total: number;
  pageSize?: number;
  label?: string;
  pageParam?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pages);
  const from = total === 0 ? 0 : (current - 1) * pageSize + 1;
  const to = Math.min(current * pageSize, total);

  const btn =
    "inline-flex h-8 items-center gap-1 rounded-full border border-[var(--line-on-cream)] bg-surface px-3 text-xs font-semibold text-ink-soft transition hover:border-primary-line hover:bg-[var(--hover-soft)] hover:text-primary-deep";

  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[var(--line-on-white)] bg-surface-2 px-3 py-2">
      <span className="text-xs text-ink-2">
        Menampilkan{" "}
        <span className="font-bold text-ink">
          {from.toLocaleString("id-ID")}–{to.toLocaleString("id-ID")}
        </span>{" "}
        dari {total.toLocaleString("id-ID")} {label}
      </span>
      <div className="flex items-center gap-1.5">
        <Link
          href={hrefWith(basePath, params, { [pageParam]: String(current - 1) })}
          aria-label="Previous page"
          aria-disabled={current === 1}
          className={clsx(
            btn,
            (current === 1 || pages === 1) && "pointer-events-none opacity-40",
          )}
        >
          <ChevronLeft size={14} /> Prev
        </Link>
        <span className="px-1.5 text-xs font-bold text-primary-deep">
          {current} / {pages}
        </span>
        <Link
          href={hrefWith(basePath, params, { [pageParam]: String(current + 1) })}
          aria-label="Next page"
          aria-disabled={current === pages}
          className={clsx(
            btn,
            (current === pages || pages === 1) && "pointer-events-none opacity-40",
          )}
        >
          Next <ChevronRight size={14} />
        </Link>
      </div>
    </div>
  );
}

export function FilterTabs({
  basePath,
  params = {},
  paramKey,
  options,
  allLabel = "all",
}: {
  basePath: string;
  params?: QueryParams;
  paramKey: string;
  options: Array<{ value: string; label: string }>;
  allLabel?: string;
}) {
  const active = Array.isArray(params[paramKey])
    ? params[paramKey]?.[0]
    : params[paramKey];
  const items = [{ value: "", label: allLabel }, ...options];

  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((o) => {
        const on = (active ?? "") === o.value;
        return (
          <Link
            key={o.value || "all"}
            href={hrefWith(basePath, params, { [paramKey]: o.value, page: undefined })}
            className={clsx(
              "inline-flex h-[34px] items-center rounded-full px-3.5 text-xs font-semibold transition",
              on
                ? "text-white shadow-nav"
                : "bg-[var(--chip)] text-ink-soft hover:bg-[var(--chip-hover)]",
            )}
            style={on ? { background: "var(--grad-accent)" } : undefined}
          >
            {o.label}
          </Link>
        );
      })}
    </div>
  );
}

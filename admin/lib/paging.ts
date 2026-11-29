/**
 * Server-side pagination guard for the admin tables.
 *
 * Every admin table reads `?page=` straight from the URL and slices it with
 * PostgREST `.range(from, to)`. When that offset lands past the last row,
 * PostgREST answers 416 / `PGRST103` ("Requested range not satisfiable")
 * instead of an empty array — the lib threw, and the whole page 500'd. A
 * filter change, a deleted row, or a hand-typed `?page=99` was enough.
 *
 * `rangePage()` keeps the fast path (one query, `count: "exact"`) and only pays
 * for a count when the offset overshoots: it then serves the real last page.
 */

/** PostgREST code for "offset past the last row". */
export const RANGE_PAST_END = "PGRST103";

interface PgErrorish {
  code?: string;
  message: string;
}

interface RangeResult<T> {
  data: T[] | null;
  count?: number | null;
  error: PgErrorish | null;
}

/** True when the offset was past the end, not a real query failure. */
export function isRangePastEnd(
  error: { code?: string } | null | undefined,
): boolean {
  return error?.code === RANGE_PAST_END;
}

/** Last page number for `total` rows — always at least 1 (empty table). */
export function lastPage(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
}

/**
 * In-memory sibling of `rangePage()` for tables that are DERIVED in JS instead
 * of queried from PostgREST — the monthly royalty ledger is aggregated from the
 * transactions + refunds ledger, so there is no `.range()` to apply. Same
 * contract: `page` is clamped to the last page so a hand-typed `?page=99` shows
 * real rows instead of an empty table.
 */
export function slicePage<T>(
  rows: T[],
  page: number,
  pageSize = 10,
): { rows: T[]; total: number; page: number; pageSize: number } {
  const size = Math.max(1, Math.floor(pageSize));
  const total = rows.length;
  const clamped = Math.min(Math.max(1, Math.floor(page)), lastPage(total, size));
  const start = (clamped - 1) * size;
  return {
    rows: rows.slice(start, start + size),
    total,
    page: clamped,
    pageSize: size,
  };
}

/**
 * Runs page `page` of an already filtered/ordered query.
 *
 * `fetchRange` must apply `.range(from, to)` to a fresh builder (builders are
 * single-use), `countRows` must count with the SAME filters.
 */
export async function rangePage<T>(opts: {
  page: number;
  pageSize: number;
  fetchRange: (from: number, to: number) => PromiseLike<RangeResult<T>>;
  countRows: () => PromiseLike<number>;
}): Promise<{ rows: T[]; total: number; page: number }> {
  const pageSize = Math.max(1, opts.pageSize);
  const requested = Math.max(1, Math.floor(opts.page));

  const from = (requested - 1) * pageSize;
  let res = await opts.fetchRange(from, from + pageSize - 1);

  if (!isRangePastEnd(res.error)) {
    if (res.error) throw res.error;
    const rows = res.data ?? [];
    return {
      rows,
      total: res.count ?? rows.length,
      page: requested,
    };
  }

  // Past the end (?page=99, or rows disappeared under us): count, then clamp.
  const total = await opts.countRows();
  const clamped = lastPage(total, pageSize);
  const offset = (clamped - 1) * pageSize;
  res = await opts.fetchRange(offset, offset + pageSize - 1);
  if (res.error) throw res.error;

  return { rows: res.data ?? [], total, page: clamped };
}

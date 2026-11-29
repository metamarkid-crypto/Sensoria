'use strict';

/**
 * helpers/fakeDb.js — shared in-memory PostgREST-ish Supabase fake for tests.
 *
 * Implements exactly the query-builder surface the store/routes/worker use:
 *   select/insert/update, eq/neq/gt/gte/lte/in/is/not, order/limit,
 *   single/maybeSingle, head+count, awaited builders (list queries),
 *   and the RPCs create_qris_order + settle_transaction (kind-aware flip).
 *
 * Money-critical semantics mirrored from real PostgREST/Postgres:
 *   • guarded UPDATE + .single() → PGRST116 when 0 rows matched
 *   • .maybeSingle() → one object or null, never an exception
 *   • bare awaited builder → LIST query (data is an array)
 *   • UNIQUE(transaction_ref) on transactions and UNIQUE(matched_journal_id)
 *     on qris_orders → 23505 on duplicates (the journal-claim hard lock)
 */

const crypto = require('node:crypto');

/** Minimal deep clone so updates never alias test fixtures. */
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function makeFakeDb(seed = {}) {
  const state = {
    devices: [],
    family_links: [],
    plans: [],
    qris_merchants: [],
    qris_orders: [],
    transactions: [],
    discount_codes: [],
    discount_redemptions: [],
    agencies: [],
    agency_users: [],
    agency_applications: [],
    agency_referrals: [],
    agency_commissions: [],
    agency_device_blocks: [],
    agency_rate_overrides: [],
    currency_configs: [],
    ...(seed || {}),
  };

  /** Build one isolated chained query against one table (Promise.all safe). */
  function query(table) {
    const q = {
      _filters: [],
      _select: '*',
      _single: false,
      _maybe: false,
      _count: null,
      _head: false,
      _payload: null,
      _order: null,
      _limit: null,
      _mode: 'select',

      select(cols, opts = {}) {
        q._select = cols;
        if (opts && opts.count) q._count = opts.count;
        if (opts && opts.head) q._head = true;
        return q;
      },
      insert(payload) {
        q._mode = 'insert';
        q._payload = payload;
        return q;
      },
      update(payload) {
        q._mode = 'update';
        q._payload = payload;
        return q;
      },
      delete() {
        q._mode = 'delete';
        return q;
      },
      eq(col, val) { q._filters.push(['eq', col, val]); return q; },
      neq(col, val) { q._filters.push(['neq', col, val]); return q; },
      gt(col, val) { q._filters.push(['gt', col, val]); return q; },
      gte(col, val) { q._filters.push(['gte', col, val]); return q; },
      lte(col, val) { q._filters.push(['lte', col, val]); return q; },
      in(col, vals) { q._filters.push(['in', col, vals]); return q; },
      is(col, val) { q._filters.push(['is', col, val]); return q; },
      not(col, _op, val) { q._filters.push(['not', col, val]); return q; },
      order(col, opts = {}) {
        q._order = { col, ascending: opts.ascending !== false };
        return q;
      },
      limit(n) { q._limit = n; return q; },
      range() { return q; },
      single() { q._single = true; return q; },
      maybeSingle() { q._maybe = true; return q; },
      count(fn) { q._countFn = fn; return q; },

      async then(resolve, reject) {
        try {
          resolve(run(table, q));
        } catch (e) {
          reject(e);
        }
      },
    };
    return q;
  }

  /** Apply the built query against the in-memory state (synchronous core). */
  function run(table, q) {
    const rows = state[table] ?? [];
    const f = q._filters;

    const matches = (row) =>
      f.every(([op, col, val, val2]) => {
        const rv = row[col];
        switch (op) {
          case 'eq':
            if (val === null) return rv === null || rv === undefined;
            return String(rv) === String(val);
          case 'neq':
            return String(rv) !== String(val);
          case 'gt':
            return rv != null && rv > val;
          case 'gte':
            return rv != null && rv >= val;
          case 'lte':
            return rv != null && rv <= val;
          case 'in':
            return val.map(String).includes(String(rv));
          case 'is':
            return val === null ? rv === null || rv === undefined : rv === val;
          case 'not':
            // .not('col', 'is', null) → col IS NOT NULL is the only store use.
            return !(rv === null || rv === undefined);
          default:
            throw new Error(`fake: unsupported op ${op}`);
        }
      });

    if (q._mode === 'update') {
      // Guard semantics matter: only rows matching ALL filters get the patch,
      // and .single() reports PGRST116 when the guarded UPDATE hit 0 rows —
      // exactly the PostgREST behaviour claim/expire/settle rely on.
      const targets = rows.filter(matches);
      let patched = 0;
      for (const row of targets) {
        // UNIQUE(matched_journal_id) emulation: claiming a journal another
        // order already holds is a 23505, never a success.
        if (
          table === 'qris_orders' &&
          q._payload.matched_journal_id != null &&
          rows.some((o) => o.matched_journal_id === q._payload.matched_journal_id && o.id !== row.id)
        ) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "qris_orders_matched_journal_id_key"' } };
        }
        Object.assign(row, clone(q._payload));
        patched++;
      }
      const resultRows = clone(targets);
      if (q._single && patched === 0) {
        return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: null } };
      }
      // PostgREST .maybeSingle(): one object or null — never an array/exception.
      if (q._maybe) return { data: resultRows[0] ?? null, error: null, count: patched };
      return { data: q._single ? resultRows[0] : resultRows, error: null, count: patched };
    }

    if (q._mode === 'insert') {
      const incoming = Array.isArray(q._payload) ? q._payload : [q._payload];
      // UNIQUE simulation: transaction_ref on transactions/qris_orders (the
      // collision-retry path in createOrderWithLedger).
      for (const inc of incoming) {
        if (
          (table === 'transactions' || table === 'qris_orders') &&
          state[table].some((r) => r.transaction_ref === inc.transaction_ref)
        ) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        }
      }
      const created = incoming.map((p) => ({
        id: p.id ?? `uuid-${Math.random().toString(16).slice(2, 10)}`,
        created_at: p.created_at ?? new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...clone(p),
      }));
      state[table].push(...created);
      return { data: q._single ? clone(created[0]) : clone(created), error: null };
    }

    // SELECT
    let out = rows.filter(matches);
    if (q._order) {
      out = [...out].sort(
        (a, b) => (a[q._order.col] > b[q._order.col] ? 1 : a[q._order.col] < b[q._order.col] ? -1 : 0) * (q._order.ascending ? 1 : -1),
      );
    }
    if (q._limit != null) out = out.slice(0, q._limit);
    const mapped = out.map((r) => {
      if (q._select === '*' || !q._select) return clone(r);
      const cols = String(q._select).split(',').map((s) => s.trim());
      const picked = {};
      for (const c of cols) picked[c] = r[c];
      return picked;
    });
    if (q._head) return { data: null, error: null, count: mapped.length };
    if (q._single) return { data: mapped[0] ?? null, error: mapped.length ? null : { code: 'PGRST116', message: 'no rows' } };
    if (q._maybe) return { data: mapped[0] ?? null, error: null };
    return { data: clone(mapped), error: null, count: mapped.length };
  }

  const api = {
    from(t) {
      return query(t);
    },
    async rpc(fn, params) {
      state.rpcLog = state.rpcLog || [];
      state.rpcLog.push({ fn, params });

      if (fn === 'create_qris_order') {
        // Mirror the real RPC: one ledger row + one order row, all-or-nothing.
        const p = params;
        if (state.transactions.some((r) => r.transaction_ref === p.p_transaction_ref)) {
          return { data: null, error: { code: '23505', message: 'duplicate transaction_ref' } };
        }
        state.transactions.push({
          transaction_ref: p.p_transaction_ref,
          child_device_id: p.p_child_device_id,
          plan_id: p.p_plan_id,
          amount: p.p_amount,
          currency: 'IDR',
          status: 'pending',
          payment_gateway: 'qris',
        });
        const order = {
          id: crypto.randomUUID(), // real format — routes validate UUID shape
          transaction_ref: p.p_transaction_ref,
          child_device_id: p.p_child_device_id,
          plan_id: p.p_plan_id,
          plan_kind: p.p_plan_kind,
          amount: p.p_amount,
          currency: 'IDR',
          merchant_db_id: p.p_merchant_db_id,
          qr_string: null,
          status: 'pending',
          matched_journal_id: null,
          raw_journal: null,
          expires_at: p.p_expires_at,
          paid_at: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        state.qris_orders.push(order);
        return { data: clone(order), error: null };
      }

      if (fn === 'discount_evaluate') {
        if (state.discountInstalled === false) {
          return { data: null, error: { code: '42883', message: 'function discount_evaluate does not exist' } };
        }
        return { data: evaluateDiscount(state, params), error: null };
      }

      if (fn === 'reserve_discount_code') {
        const verdict = evaluateDiscount(state, {
          p_code: params.p_code,
          p_plan_id: params.p_plan_id,
          p_device_id: params.p_device_id,
        });
        if (!verdict.ok) return { data: verdict, error: null };
        if (state.discount_redemptions.some((r) => r.transaction_ref === params.p_transaction_ref)) {
          return { data: null, error: { code: '23505', message: 'duplicate transaction_ref' } };
        }
        state.discount_redemptions.push({
          code_id: verdict.code_id,
          transaction_ref: params.p_transaction_ref,
          child_device_id: params.p_device_id,
          plan_id: params.p_plan_id,
          original_amount: verdict.original_amount,
          discount_amount: verdict.discount_amount,
          final_amount: verdict.final_amount,
          status: 'reserved',
        });
        const code = state.discount_codes.find((c) => c.id === verdict.code_id);
        code.redemption_count = (code.redemption_count || 0) + 1;
        return { data: verdict, error: null };
      }

      if (fn === 'release_discount_code' || fn === 'settle_discount_code') {
        const row = state.discount_redemptions.find(
          (r) => r.transaction_ref === params.p_transaction_ref && r.status === 'reserved',
        );
        if (!row) return { data: false, error: null };
        row.status = fn === 'release_discount_code' ? 'released' : 'settled';
        if (fn === 'release_discount_code') {
          const code = state.discount_codes.find((c) => c.id === row.code_id);
          code.redemption_count = Math.max(0, (code.redemption_count || 0) - 1);
        }
        return { data: true, error: null };
      }

      if (fn === 'agency_evaluate') {
        if (state.agencyInstalled === false) {
          return { data: null, error: { code: '42883', message: 'function agency_evaluate does not exist' } };
        }
        return { data: evaluateAgency(state, params), error: null };
      }

      if (fn === 'agency_reserve_referral') {
        const verdict = evaluateAgency(state, {
          p_code: params.p_code,
          p_plan_id: params.p_plan_id,
          p_device_id: params.p_device_id,
        });
        if (!verdict.ok) return { data: verdict, error: null };
        if (state.agency_referrals.some((r) => r.transaction_ref === params.p_transaction_ref)) {
          return { data: null, error: { code: '23505', message: 'duplicate referral ref' } };
        }
        state.agency_referrals.push({
          agency_id: verdict.agency_id,
          code_id: verdict.code_id,
          transaction_ref: params.p_transaction_ref,
          child_device_id: params.p_device_id,
          plan_id: params.p_plan_id,
          original_amount: verdict.original_amount,
          discount_amount: verdict.discount_amount,
          final_amount: verdict.final_amount,
          status: 'reserved',
        });
        return { data: verdict, error: null };
      }

      if (fn === 'agency_release_referral' || fn === 'agency_settle_referral') {
        const row = state.agency_referrals.find(
          (r) => r.transaction_ref === params.p_transaction_ref && r.status === 'reserved',
        );
        if (!row) return { data: false, error: null };
        row.status = fn === 'agency_release_referral' ? 'released' : 'settled';
        return { data: true, error: null };
      }

      if (fn === 'settle_transaction') {
        const row = state.transactions.find((r) => r.transaction_ref === params.p_transaction_ref);
        if (!row) return { data: null, error: { message: `settle_transaction: transaction ${params.p_transaction_ref} not found` } };
        if (row.status !== 'pending') return { data: false, error: null };
        row.status = 'paid';
        row.paid_at = new Date().toISOString();
        if (params.p_raw_payload) row.raw_payload = params.p_raw_payload;
        settleAgencyOnPaidTransaction(state, row);
        return { data: true, error: null };
      }

      return { data: null, error: { code: '42883', message: `function ${fn} does not exist` } };
    },
  };

  api._state = state;
  return api;
}

/**
 * In-memory twin of public.agency_on_transaction (migration 20261129):
 * books 'first' commission on initial referred purchase and 'renewal'
 * commission on subsequent renewals for that child device.
 */
function settleAgencyOnPaidTransaction(state, tx) {
  if (state.agency_commissions.some((c) => c.transaction_ref === tx.transaction_ref)) {
    return;
  }

  let ref = state.agency_referrals.find((r) => r.transaction_ref === tx.transaction_ref);
  if (ref) {
    if (ref.status === 'reserved') {
      ref.status = 'settled';
      ref.paid_amount = tx.amount;
      ref.settled_at = new Date().toISOString();
    }
  } else if (tx.child_device_id) {
    ref = state.agency_referrals.find(
      (r) => r.child_device_id === tx.child_device_id && r.status === 'settled',
    );
  }
  if (!ref || ref.status !== 'settled') return;

  const agency = state.agencies.find((a) => a.id === ref.agency_id);
  if (!agency) return;

  const hasPriorCommission = Boolean(
    tx.child_device_id
    && state.agency_commissions.some(
      (c) => c.child_device_id === tx.child_device_id
        && c.status !== 'void'
        && c.transaction_ref !== tx.transaction_ref,
    ),
  );
  const tier = hasPriorCommission ? 'renewal' : 'first';
  if (tier === 'renewal' && agency.renewal_commission_enabled === false) return;

  const plan = tx.plan_id ? state.plans.find((p) => p.id === tx.plan_id) : null;
  const dispCurrency = tx.display_currency || 'IDR';
  const dispAmount = tx.display_amount ?? tx.amount;

  let override = null;
  if (plan && plan.duration_months != null) {
    override = (state.agency_rate_overrides || []).find(
      (o) => o.agency_id === agency.id
        && o.currency === dispCurrency
        && o.duration_months === plan.duration_months,
    );
  }
  if (!override) {
    override = (state.agency_rate_overrides || []).find(
      (o) => o.agency_id === agency.id
        && o.currency === dispCurrency
        && (o.duration_months === null || o.duration_months === undefined),
    );
  }

  let kind;
  let val;
  let fx = 1;
  if (override) {
    kind = tier === 'renewal' ? override.renewal_kind : override.first_kind;
    val = Number(tier === 'renewal' ? override.renewal_value : override.first_value);
    fx = Number(tx.fx_rate_to_idr) > 0 ? Number(tx.fx_rate_to_idr) : 1;
  } else {
    kind = tier === 'renewal'
      ? (agency.renewal_commission_kind || 'percent')
      : (agency.commission_kind || 'percent');
    val = Number(
      tier === 'renewal'
        ? (agency.renewal_commission_value ?? 5)
        : (agency.commission_value ?? 10),
    );
    const agencyCurrency = agency.currency || 'IDR';
    if (agencyCurrency === 'IDR') {
      fx = 1;
    } else if (agencyCurrency === dispCurrency && Number(tx.fx_rate_to_idr) > 0) {
      fx = Number(tx.fx_rate_to_idr);
    } else {
      const cfg = (state.currency_configs || []).find((c) => c.currency === agencyCurrency);
      fx = cfg && Number(cfg.qris_rate_to_idr) > 0 ? Number(cfg.qris_rate_to_idr) : 1;
    }
  }

  if (!Number.isFinite(val) || val <= 0) return;

  const base = kind === 'percent'
    ? Math.round(Number(tx.amount) * val) / 100
    : Math.min(Math.round(val * fx * 100) / 100, Number(tx.amount));
  if (base <= 0) return;

  state.agency_commissions.push({
    id: crypto.randomUUID(),
    agency_id: agency.id,
    referral_id: ref.id || null,
    discount_code_id: ref.code_id || ref.discount_code_id || null,
    transaction_ref: tx.transaction_ref,
    child_device_id: tx.child_device_id,
    plan_id: tx.plan_id,
    gross_amount: ref.original_amount ?? tx.amount,
    discount_amount: ref.transaction_ref === tx.transaction_ref ? (ref.discount_amount ?? 0) : 0,
    paid_amount: tx.amount,
    commission_kind: kind,
    commission_rate: val,
    commission_amount: base,
    commission_tier: tier,
    display_currency: dispCurrency,
    display_paid_amount: dispAmount,
    status: (agency.hold_days ?? 0) === 0 ? 'eligible' : 'pending',
    created_at: new Date().toISOString(),
  });
}

/**
 * In-memory twin of public.discount_evaluate (migration 20261028). Mirrors the
 * reason codes the checkout page localizes, including the money floor of 1.
 */
function evaluateDiscount(state, { p_code, p_plan_id, p_device_id }) {
  const norm = String(p_code || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,32}$/.test(norm)) return { ok: false, reason: 'INVALID' };
  const plan = (state.plans || []).find((p) => p.id === p_plan_id && p.is_active);
  if (!plan) return { ok: false, reason: 'PLAN_NOT_FOUND' };
  const code = (state.discount_codes || []).find((c) => c.code === norm);
  if (!code) return { ok: false, reason: 'INVALID' };
  const now = Date.now();
  if (!code.is_active) return { ok: false, reason: 'INACTIVE' };
  if (code.starts_at && Date.parse(code.starts_at) > now) return { ok: false, reason: 'NOT_STARTED' };
  if (code.ends_at && Date.parse(code.ends_at) <= now) return { ok: false, reason: 'EXPIRED' };
  const currency = plan.currency || 'IDR';
  if ((code.currency || 'IDR') !== currency) return { ok: false, reason: 'CURRENCY' };
  if (Number(plan.price) < Number(code.min_amount || 0)) return { ok: false, reason: 'MIN_AMOUNT' };
  if (code.max_redemptions != null && (code.redemption_count || 0) >= code.max_redemptions) {
    return { ok: false, reason: 'EXHAUSTED' };
  }
  if (p_device_id) {
    const used = (state.discount_redemptions || []).filter(
      (r) => r.code_id === code.id && r.child_device_id === p_device_id && r.status !== 'released',
    ).length;
    if (used >= (code.per_device_limit ?? 1)) return { ok: false, reason: 'DEVICE_LIMIT' };
  }
  let disc = code.kind === 'percent' ? Math.round(Number(plan.price) * code.value) / 100 : Number(code.value);
  if (code.max_discount != null) disc = Math.min(disc, Number(code.max_discount));
  disc = Math.min(disc, Number(plan.price));
  let finalAmount = Number(plan.price) - disc;
  if (finalAmount < 1) {
    finalAmount = 1;
    disc = Math.max(Number(plan.price) - 1, 0);
  }
  return {
    ok: true,
    reason: null,
    code_id: code.id,
    code: code.code,
    kind: code.kind,
    value: code.value,
    currency,
    original_amount: Number(plan.price),
    discount_amount: disc,
    final_amount: finalAmount,
  };
}

/**
 * In-memory twin of public.agency_evaluate (migration 20261029). Mirrors the
 * eligibility gates in the same order as the SQL so tests exercise the real
 * reason codes: agency status → plan → blocklist → first purchase → live claim
 * → quota → discount toggle → money floor of 1.
 */
function evaluateAgency(state, { p_code, p_plan_id, p_device_id }) {
  const norm = String(p_code || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,32}$/.test(norm)) return { ok: false, reason: 'INVALID' };
  const code = (state.discount_codes || []).find((c) => c.code === norm);
  if (!code || !code.agency_id) return { ok: false, reason: 'INVALID' };
  const agency = (state.agencies || []).find((a) => a.id === code.agency_id);
  if (!agency) return { ok: false, reason: 'INVALID' };
  if (agency.status !== 'active') return { ok: false, reason: 'AGENCY_INACTIVE' };
  const now = Date.now();
  if (agency.started_at && Date.parse(agency.started_at) > now) return { ok: false, reason: 'NOT_STARTED' };
  if (agency.ends_at && Date.parse(agency.ends_at) <= now) return { ok: false, reason: 'EXPIRED' };
  const plan = (state.plans || []).find((p) => p.id === p_plan_id && p.is_active);
  if (!plan) return { ok: false, reason: 'PLAN' };
  if ((code.currency || 'IDR') !== (plan.currency || 'IDR')) return { ok: false, reason: 'CURRENCY' };
  if (p_device_id) {
    const blocked = (state.agency_device_blocks || []).some(
      (b) => b.agency_id === agency.id && b.child_device_id === p_device_id,
    );
    if (blocked) return { ok: false, reason: 'SELF_REFERRAL' };
    const paid = (state.transactions || []).some(
      (t) => t.child_device_id === p_device_id && t.status === 'paid',
    );
    if (paid) return { ok: false, reason: 'NOT_FIRST_PURCHASE' };
    const live = (state.agency_referrals || []).some(
      (r) => r.child_device_id === p_device_id && ['reserved', 'settled'].includes(r.status),
    );
    if (live) return { ok: false, reason: 'DEVICE_LIMIT' };
  }
  if (agency.max_referrals != null) {
    const used = (state.agency_referrals || []).filter(
      (r) => r.agency_id === agency.id && ['reserved', 'settled'].includes(r.status),
    ).length;
    if (used >= agency.max_referrals) return { ok: false, reason: 'EXHAUSTED' };
  }
  let disc = 0;
  if (agency.discount_enabled) {
    disc = agency.discount_kind === 'percent'
      ? Math.round(Number(plan.price) * Number(agency.discount_value)) / 100
      : Number(agency.discount_value);
    if (agency.discount_max != null) disc = Math.min(disc, Number(agency.discount_max));
    disc = Math.min(disc, Number(plan.price));
  }
  let finalAmount = Number(plan.price) - disc;
  if (finalAmount < 1) {
    finalAmount = 1;
    disc = Math.max(Number(plan.price) - 1, 0);
  }
  return {
    ok: true,
    reason: null,
    agency_id: agency.id,
    agency_name: agency.name,
    code_id: code.id,
    code: code.code,
    original_amount: Number(plan.price),
    discount_amount: disc,
    final_amount: finalAmount,
    discount_enabled: Boolean(agency.discount_enabled),
  };
}

module.exports = { makeFakeDb, clone };

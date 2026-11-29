-- ============================================================================
-- Sensoria AAC — Executive dashboard aggregates (KPIs, revenue, active devices)
--
-- MASALAH YANG DIPERBAIKI
--   admin/lib/analytics.ts dulu mengambil SELURUH tabel transactions
--   (`select status, amount, currency, created_at, paid_at` tanpa filter /
--   limit) lalu menghitung MRR, ARR, jumlah settled/pending, dan deret
--   pendapatan bulanan di JavaScript. Biayanya tumbuh linear terhadap ledger:
--   satu row per transaksi dikirim lewat jaringan setiap kali halaman
--   Executive dibuka. Saat ribuan transaksi, ini melambat dan boros memori.
--
-- SOLUSI
--   Satu fungsi agregasi: public.admin_executive_snapshot(p_months, p_days).
--   Semua SUM/COUNT/GROUP BY dikerjakan Postgres; dashboard hanya menerima
--   satu objek JSON kecil (6 angka KPI + <=12 titik pendapatan + <=30 titik
--   device harian). Halaman Executive jadi O(1) baris yang diangkut, bukan
--   O(ledger).
--
-- SEMANTIK YANG DIPERTAHANKAN (sama persis dengan implementasi JS lama)
--   • mrrThisMonth  = SUM(amount) transaksi status 'paid'/'refunded' yang
--                     paid_at-nya >= awal bulan berjalan (UTC). Transaksi
--                     paid tanpa paid_at TIDAK dihitung (dulu: perbandingan
--                     (paid_at ?? "") >= awal bulan).
--   • settledTx     = COUNT status 'paid'/'refunded' (all-time).
--   • pendingTx     = COUNT status 'pending' (all-time).
--   • activePaid / activeTrials = COUNT subscriptions per status.
--   • refundedThisMonth = SUM(refunds.amount) dengan created_at bulan ini.
--   • revenueSeries = pendapatan per bulan UTC dari coalesce(paid_at,
--                     created_at) transaksi paid/refunded, plus refund bulan
--                     yang sama; hanya bulan yang PUNYA pendapatan yang
--                     dikembalikan (bulan yang isinya refund saja tidak
--                     pernah muncul — sama seperti perilaku lama).
--   • activeDevices = COUNT devices role 'Child' per hari UTC berdasarkan
--                     last_seen, p_days hari terakhir. Hari tanpa device tetap
--                     dikirim sebagai 0 oleh pemanggil (JS mengisi grid 30
--                     hari), di sini cukup titik yang ada isinya.
--
-- BATASAN PERFORMA (disengaja, didokumentasikan)
--   Tahap pertama, GROUP BY pendapatan dibatasi jendela
--   [awal bulan - p_months bulan, sekarang] supaya tidak memindai seluruh
--   riwayat ledger setiap kali halaman dibuka (dan supaya index parsial di
--   atas bisa dipakai). Kalau jendela itu ternyata berisi KURANG dari
--   p_months bulan berpendapatan — ledger masih muda / pendapatan jarang —
--   fungsi mengulang agregasi TANPA batas jendela supaya bulan-bulan tua tetap
--   muncul, persis seperti perilaku lama (12 bulan berpendapatan terakhir).
--   Jadi hasilnya tidak pernah kehilangan bulan; pemindaian penuh hanya
--   terjadi pada ledger yang memang belum punya 12 bulan pendapatan.
--   COUNT all-time tetap memakai index (status, created_at) yang sudah ada.
--
-- KEAMANAN
--   Fungsi ini mengagregasi UANG semua pengguna, jadi hanya service_role
--   (admin dashboard) yang boleh mengeksekusinya. SECURITY INVOKER (bukan
--   DEFINER) — tidak menambah permukaan hak istimewa baru; service_role
--   memang menembus RLS. Supabase memberi EXECUTE ke anon/authenticated lewat
--   default privileges, jadi eksplisit di-REVOKE di bawah
--   (pola yang sama dengan 20260916_harden_rpc_grants.sql).
--
-- Idempoten: aman dijalankan berulang. Jalankan di Supabase SQL Editor.
-- ============================================================================

BEGIN;

-- ── 1) Index pendukung ──────────────────────────────────────────────────────
-- Index ekspresi parsial: satu kali baca index untuk GROUP BY bulan tanpa
-- menyentuh heap transaksi yang tidak pernah lunas.
CREATE INDEX IF NOT EXISTS idx_transactions_realized_at
  ON public.transactions ((coalesce(paid_at, created_at)))
  WHERE status IN ('paid', 'refunded');

-- Index parsial paid_at: MRR bulan berjalan adalah RANGE SCAN tipis, berapa
-- pun besar ledger-nya (tidak pernah menyentuh transaksi pending/gagal).
CREATE INDEX IF NOT EXISTS idx_transactions_paid_at
  ON public.transactions (paid_at)
  WHERE status IN ('paid', 'refunded');

-- Daily active devices: heartbeats anak 30 hari terakhir.
CREATE INDEX IF NOT EXISTS idx_devices_child_last_seen
  ON public.devices (last_seen)
  WHERE role = 'Child';

-- ── 2) Fungsi agregasi ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_executive_snapshot(
  p_months integer DEFAULT 12,
  p_days integer DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_months integer := greatest(coalesce(p_months, 12), 1);
  v_days integer := greatest(coalesce(p_days, 30), 1);
  -- Awal bulan berjalan (UTC) dan awal jendela deret pendapatan.
  v_month_start timestamptz :=
    date_trunc('month', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc';
  v_window_start timestamptz :=
    (date_trunc('month', now() AT TIME ZONE 'utc')
      - make_interval(months => greatest(coalesce(p_months, 12), 1)))
    AT TIME ZONE 'utc';
  v_mrr numeric := 0;
  v_refunded_month numeric := 0;
  v_pending bigint := 0;
  v_settled bigint := 0;
  v_active_paid bigint := 0;
  v_active_trials bigint := 0;
  v_series jsonb := '[]'::jsonb;
  v_daily jsonb := '[]'::jsonb;
BEGIN
  -- MRR: hanya baris lunas bulan ini (range scan index parsial paid_at).
  SELECT coalesce(sum(t.amount), 0)
    INTO v_mrr
    FROM public.transactions t
   WHERE t.status IN ('paid', 'refunded')
     AND t.paid_at >= v_month_start;

  -- Volume: index-only scan atas (status, created_at) — tidak menyentuh heap.
  SELECT
    count(*) FILTER (WHERE t.status = 'pending'),
    count(*) FILTER (WHERE t.status IN ('paid', 'refunded'))
  INTO v_pending, v_settled
  FROM public.transactions t;

  SELECT
    count(*) FILTER (WHERE s.status = 'active'),
    count(*) FILTER (WHERE s.status = 'trial')
  INTO v_active_paid, v_active_trials
  FROM public.subscriptions s;

  -- refunds hanya ada setelah 20260913_manual_refunds.sql. Sebelum itu:
  -- refund dianggap nol, bukan error (halaman Executive harus tetap jalan).
  IF to_regclass('public.refunds') IS NOT NULL THEN
    EXECUTE $q$
      SELECT coalesce(sum(r.amount), 0)
        FROM public.refunds r
       WHERE r.created_at >= $1
    $q$ INTO v_refunded_month USING v_month_start;

    -- Pendapatan per bulan + refund bulan yang sama, dalam satu query.
    EXECUTE $q$
      SELECT coalesce(
               jsonb_agg(
                 jsonb_build_object(
                   'monthKey', s.month_key,
                   'revenue',  s.revenue,
                   'refunded', coalesce(s.refunded, 0)
                 )
                 ORDER BY s.month_key
               ), '[]'::jsonb)
        FROM (
          SELECT rv.month_key, rv.revenue, rf.refunded
            FROM (
              SELECT to_char(
                       coalesce(t.paid_at, t.created_at) AT TIME ZONE 'utc',
                       'YYYY-MM'
                     ) AS month_key,
                     sum(t.amount) AS revenue
                FROM public.transactions t
               WHERE t.status IN ('paid', 'refunded')
                 AND coalesce(t.paid_at, t.created_at) >= $1
               GROUP BY 1
               ORDER BY 1 DESC
               LIMIT $2
            ) rv
            LEFT JOIN (
              SELECT to_char(r.created_at AT TIME ZONE 'utc', 'YYYY-MM') AS month_key,
                     sum(r.amount) AS refunded
                FROM public.refunds r
               WHERE r.created_at >= $1
               GROUP BY 1
            ) rf USING (month_key)
        ) s
    $q$ INTO v_series USING v_window_start, v_months;

    -- Ledger muda/berpendapatan jarang: lengkapi dari riwayat lebih tua supaya
    -- tidak ada bulan yang hilang dibanding perhitungan lama.
    IF jsonb_array_length(v_series) < v_months THEN
      EXECUTE $q$
        SELECT coalesce(
                 jsonb_agg(
                   jsonb_build_object(
                     'monthKey', s.month_key,
                     'revenue',  s.revenue,
                     'refunded', coalesce(s.refunded, 0)
                   )
                   ORDER BY s.month_key
                 ), '[]'::jsonb)
          FROM (
            SELECT rv.month_key, rv.revenue, rf.refunded
              FROM (
                SELECT to_char(
                         coalesce(t.paid_at, t.created_at) AT TIME ZONE 'utc',
                         'YYYY-MM'
                       ) AS month_key,
                       sum(t.amount) AS revenue
                  FROM public.transactions t
                 WHERE t.status IN ('paid', 'refunded')
                 GROUP BY 1
                 ORDER BY 1 DESC
                 LIMIT $1
              ) rv
              LEFT JOIN (
                SELECT to_char(r.created_at AT TIME ZONE 'utc', 'YYYY-MM') AS month_key,
                       sum(r.amount) AS refunded
                  FROM public.refunds r
                 GROUP BY 1
              ) rf USING (month_key)
          ) s
      $q$ INTO v_series USING v_months;
    END IF;
  ELSE
    EXECUTE $q$
      SELECT coalesce(
               jsonb_agg(
                 jsonb_build_object(
                   'monthKey', s.month_key,
                   'revenue',  s.revenue,
                   'refunded', 0
                 )
                 ORDER BY s.month_key
               ), '[]'::jsonb)
        FROM (
          SELECT to_char(
                   coalesce(t.paid_at, t.created_at) AT TIME ZONE 'utc',
                   'YYYY-MM'
                 ) AS month_key,
                 sum(t.amount) AS revenue
            FROM public.transactions t
           WHERE t.status IN ('paid', 'refunded')
             AND coalesce(t.paid_at, t.created_at) >= $1
           GROUP BY 1
           ORDER BY 1 DESC
           LIMIT $2
        ) s
    $q$ INTO v_series USING v_window_start, v_months;

    -- Sama seperti cabang refunds: lengkapi riwayat kalau jendela masih tipis.
    IF jsonb_array_length(v_series) < v_months THEN
      EXECUTE $q$
        SELECT coalesce(
                 jsonb_agg(
                   jsonb_build_object(
                     'monthKey', s.month_key,
                     'revenue',  s.revenue,
                     'refunded', 0
                   )
                   ORDER BY s.month_key
                 ), '[]'::jsonb)
          FROM (
            SELECT to_char(
                     coalesce(t.paid_at, t.created_at) AT TIME ZONE 'utc',
                     'YYYY-MM'
                   ) AS month_key,
                   sum(t.amount) AS revenue
              FROM public.transactions t
             WHERE t.status IN ('paid', 'refunded')
             GROUP BY 1
             ORDER BY 1 DESC
             LIMIT $1
          ) s
      $q$ INTO v_series USING v_months;
    END IF;
  END IF;

  -- Daily active devices: bucket harian (UTC) dari heartbeat.
  SELECT coalesce(
           jsonb_agg(
             jsonb_build_object('date', d.day, 'devices', d.devices)
             ORDER BY d.day
           ), '[]'::jsonb)
  INTO v_daily
  FROM (
    SELECT to_char(dev.last_seen AT TIME ZONE 'utc', 'YYYY-MM-DD') AS day,
           count(*) AS devices
      FROM public.devices dev
     WHERE dev.role = 'Child'
       AND dev.last_seen >= now() - make_interval(days => v_days)
     GROUP BY 1
  ) d;

  RETURN jsonb_build_object(
    'kpis', jsonb_build_object(
      'mrrThisMonth', v_mrr,
      'refundedThisMonth', v_refunded_month,
      'activePaid', v_active_paid,
      'activeTrials', v_active_trials,
      'pendingTx', v_pending,
      'settledTx', v_settled
    ),
    'revenueSeries', v_series,
    'activeDevices', v_daily
  );
END;
$$;

-- ── 3) Grant: service_role saja (dashboard), bukan anon/authenticated ───────
REVOKE ALL ON FUNCTION public.admin_executive_snapshot(integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_executive_snapshot(integer, integer)
  TO service_role;

COMMIT;

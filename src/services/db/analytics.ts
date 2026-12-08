/**
 * analytics.ts — Pure activity calculation engine for ParentHomeScreen.
 *
 * Extracted from ParentHomeScreen to keep the UI screen thin and allow
 * direct unit testing in plain Node without Metro/React Native.
 *
 * Correctness guarantees:
 *  • timestamps normalized via toTimestampMs (PostgREST bigint strings supported)
 *  • unique words preserve CJK characters for quad-lingual vocabulary counting
 *  • messages = child requests + parent responses
 */
import { toTimestampMs } from '../../utils/format';

export type ActivityRange = 'today' | '7d' | '30d';

export interface ActivityStats {
  messages: number;
  requests: number;
  responses: number;
  uniqueWords: number;
  activeDays: number;
  chart: number[];
  chartLabels: string[];
}

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Inclusive lower bound (epoch ms) for a range, ending at `nowMs`. */
export function rangeStartMs(range: ActivityRange, nowMs: number): number {
  if (range === 'today') {
    const d = new Date(nowMs);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  const days = range === '7d' ? 7 : 30;
  return nowMs - (days - 1) * DAY_MS;
}

export function dayStartMs(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function computeActivity(
  rows: Array<{ sender_role?: string; text_content?: string | null; timestamp?: unknown }>,
  range: ActivityRange,
  nowMs: number,
): ActivityStats {
  const child = rows.filter((r) => r.sender_role === 'Child');
  const parent = rows.filter((r) => r.sender_role === 'Parent');

  const words = new Set<string>();
  const activeDays = new Set<string>();

  let chart: number[];
  let chartLabels: string[];

  if (range === 'today') {
    chart = new Array(24).fill(0);
    chartLabels = ['00', '04', '08', '12', '16', '20', '24'];
  } else if (range === '7d') {
    chart = new Array(7).fill(0);
    chartLabels = new Array(7).fill(0).map((_, i) =>
      String(new Date(nowMs - (6 - i) * DAY_MS).getDate()),
    );
  } else {
    chart = new Array(30).fill(0);
    chartLabels = [];
    for (let i = 0; i < 30; i += 5) {
      chartLabels.push(String(new Date(nowMs - (29 - i) * DAY_MS).getDate()));
    }
  }

  for (const m of child) {
    const ms = toTimestampMs(m.timestamp);
    if (Number.isNaN(ms)) continue;

    if (m.text_content) {
      String(m.text_content)
        .toLowerCase()
        .split(/\s+/)
        .forEach((w: string) => {
          const clean = w.replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
          if (clean) words.add(clean);
        });
    }

    const d = new Date(ms);
    activeDays.add(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`);

    if (range === 'today') {
      chart[d.getHours()]++;
    } else {
      const days = range === '7d' ? 7 : 30;
      const daysAgo = Math.round((dayStartMs(nowMs) - dayStartMs(ms)) / DAY_MS);
      const idx = days - 1 - daysAgo;
      if (idx >= 0 && idx < days) chart[idx]++;
    }
  }

  return {
    messages: child.length + parent.length,
    requests: child.length,
    responses: parent.length,
    uniqueWords: words.size,
    activeDays: activeDays.size,
    chart,
    chartLabels,
  };
}

export const EMPTY_ACTIVITY: ActivityStats = {
  messages: 0,
  requests: 0,
  responses: 0,
  uniqueWords: 0,
  activeDays: 0,
  chart: new Array(24).fill(0),
  chartLabels: ['00', '04', '08', '12', '16', '20', '24'],
};

export interface CategoryDistributionItem {
  categoryId: string;
  count: number;
  pct: number;
}

export interface RoutineSummaryItem {
  routineTitle: string;
  count: number;
}

export interface PeriodTrend {
  messagesDeltaPct: number | null;
  childMessagesDeltaPct: number | null;
  uniqueWordsDeltaPct: number | null;
  mluDelta: number | null;
}

export interface TherapyReport {
  totalMessages: number;
  childMessages: number;
  parentResponses: number;
  uniqueWords: number;
  activeDays: number;
  /** Mean Length of Utterance — average words per child message. */
  mlu: number;
  /** Most active 2-hour window (e.g. "08:00–10:00"), or null if no data. */
  peakWindow: string | null;
  topWords: Array<{ word: string; count: number }>;
  categoryDistribution: CategoryDistributionItem[];
  routinesCompleted: number;
  routineBreakdown: RoutineSummaryItem[];
  trend: PeriodTrend | null;
}

export interface ComputeTherapyReportOptions {
  previousRows?: Array<{ sender_role?: string; text_content?: string | null; timestamp?: unknown }>;
  wordCategoryMap?: Record<string, string>;
  routineHistory?: Array<{ routineTitle: string; completedAt: number }>;
  rangeStart?: number;
}

/**
 * Returns the inclusive lower bound for the immediately preceding comparison window
 * of equal length (e.g. yesterday for 'today', prior 7d for '7d', prior 30d for '30d').
 */
export function previousRangeStartMs(range: ActivityRange, nowMs: number): number {
  const currStart = rangeStartMs(range, nowMs);
  if (range === 'today') return currStart - DAY_MS;
  const days = range === '7d' ? 7 : 30;
  return currStart - days * DAY_MS;
}

/**
 * Build a lowercase token -> categoryId lookup map from dictionary words across all 4 languages.
 */
export function buildWordCategoryMap(
  words: Array<{
    word_id?: string;
    word_en?: string;
    word_ms?: string;
    word_zh?: string;
    categoryId?: string;
  }>,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const w of words) {
    if (!w.categoryId) continue;
    for (const field of [w.word_id, w.word_en, w.word_ms, w.word_zh]) {
      if (!field) continue;
      const clean = String(field)
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9\u4e00-\u9fff-\s]/g, '');
      if (!clean) continue;
      if (!map[clean]) map[clean] = w.categoryId;
      // Also index single-token words for multi-word utterance matching
      const first = clean.split(/\s+/)[0];
      if (first && !map[first]) map[first] = w.categoryId;
    }
  }
  return map;
}

function pctDelta(current: number, previous: number): number | null {
  if (previous <= 0) return current > 0 ? 100 : null;
  return Math.round(((current - previous) / previous) * 100);
}

export function computeTherapyReport(
  rows: Array<{ sender_role?: string; text_content?: string | null; timestamp?: unknown }>,
  options?: ComputeTherapyReportOptions,
): TherapyReport {
  const child = rows.filter((r) => r.sender_role === 'Child');
  const parent = rows.filter((r) => r.sender_role === 'Parent');

  const wordCounts = new Map<string, number>();
  const categoryCounts = new Map<string, number>();
  const activeDaysSet = new Set<string>();
  const hourBuckets = new Array<number>(12).fill(0); // 12 x 2-hour blocks
  let totalTokens = 0;
  let categorizedTotal = 0;
  const wordCatMap = options?.wordCategoryMap;

  for (const m of child) {
    const ms = toTimestampMs(m.timestamp);
    if (!Number.isNaN(ms)) {
      const d = new Date(ms);
      hourBuckets[Math.floor(d.getHours() / 2)] += 1;
      activeDaysSet.add(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`);
    }
    if (m.text_content) {
      const tokens = String(m.text_content)
        .toLowerCase()
        .split(/\s+/)
        .map((w) => w.replace(/[^a-z0-9\u4e00-\u9fff-]/g, ''))
        .filter(Boolean);
      totalTokens += tokens.length;
      for (const tok of tokens) {
        wordCounts.set(tok, (wordCounts.get(tok) ?? 0) + 1);
        if (wordCatMap && wordCatMap[tok]) {
          const cat = wordCatMap[tok];
          categoryCounts.set(cat, (categoryCounts.get(cat) ?? 0) + 1);
          categorizedTotal += 1;
        }
      }
    }
  }

  let peakWindow: string | null = null;
  let maxBucket = 0;
  for (let i = 0; i < hourBuckets.length; i++) {
    if (hourBuckets[i] > maxBucket) {
      maxBucket = hourBuckets[i];
      const startH = String(i * 2).padStart(2, '0');
      const endH = String(i * 2 + 2).padStart(2, '0');
      peakWindow = `${startH}:00–${endH}:00`;
    }
  }

  const topWords = Array.from(wordCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([word, count]) => ({ word, count }));

  const categoryDistribution: CategoryDistributionItem[] =
    categorizedTotal > 0
      ? Array.from(categoryCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([categoryId, count]) => ({
            categoryId,
            count,
            pct: Math.round((count / categorizedTotal) * 100),
          }))
      : [];

  // Routine completions within range
  const minMs = options?.rangeStart ?? 0;
  const routineCounts = new Map<string, number>();
  let routinesCompleted = 0;
  if (options?.routineHistory) {
    for (const rec of options.routineHistory) {
      if (rec.completedAt >= minMs) {
        routinesCompleted += 1;
        routineCounts.set(
          rec.routineTitle,
          (routineCounts.get(rec.routineTitle) ?? 0) + 1,
        );
      }
    }
  }
  const routineBreakdown: RoutineSummaryItem[] = Array.from(routineCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([routineTitle, count]) => ({ routineTitle, count }));

  const mlu = child.length > 0 ? Math.round((totalTokens / child.length) * 10) / 10 : 0;

  let trend: PeriodTrend | null = null;
  if (options?.previousRows) {
    const prev = computeTherapyReport(options.previousRows);
    if (prev.totalMessages > 0 || child.length + parent.length > 0) {
      trend = {
        messagesDeltaPct: pctDelta(child.length + parent.length, prev.totalMessages),
        childMessagesDeltaPct: pctDelta(child.length, prev.childMessages),
        uniqueWordsDeltaPct: pctDelta(wordCounts.size, prev.uniqueWords),
        mluDelta:
          prev.mlu > 0 || mlu > 0
            ? Math.round((mlu - prev.mlu) * 10) / 10
            : null,
      };
    }
  }

  return {
    totalMessages: child.length + parent.length,
    childMessages: child.length,
    parentResponses: parent.length,
    uniqueWords: wordCounts.size,
    activeDays: activeDaysSet.size,
    mlu,
    peakWindow,
    topWords,
    categoryDistribution,
    routinesCompleted,
    routineBreakdown,
    trend,
  };
}

export function formatTherapyReportText(params: {
  childName: string;
  ageDisplay?: string | null;
  therapistOrSchool?: string | null;
  rangeLabel: string;
  generatedDate: string;
  report: TherapyReport;
}): string {
  const { childName, ageDisplay, therapistOrSchool, rangeLabel, generatedDate, report } = params;
  const lines = [
    `📊 LAPORAN PERKEMBANGAN KOMUNIKASI AAC — SENSORIA`,
    `Anak: ${childName}${ageDisplay ? ` (${ageDisplay})` : ''}`,
    ...(therapistOrSchool ? [`Terapis / Sekolah: ${therapistOrSchool}`] : []),
    `Periode: ${rangeLabel}`,
    `Tanggal Ekspor: ${generatedDate}`,
    ``,
    `Ringkasan Aktivitas:`,
    `• Total Interaksi: ${report.totalMessages} pesan`,
    `• Komunikasi Anak: ${report.childMessages} kalimat`,
    `• Balasan Orang Tua: ${report.parentResponses} pesan`,
    `• Kosakata Unik Dipakai: ${report.uniqueWords} kata`,
    `• Rata-rata Panjang Kalimat (MLU): ${report.mlu} kata/kalimat`,
    `• Jam Paling Aktif: ${report.peakWindow || '-'}`,
    ...(report.routinesCompleted > 0
      ? [`• Rutinitas Diselesaikan: ${report.routinesCompleted} sesi`]
      : []),
  ];

  if (report.topWords.length > 0) {
    lines.push('', 'Top 10 Kata Paling Sering Dipakai:');
    report.topWords.forEach((item, idx) => {
      lines.push(`${idx + 1}. ${item.word} (${item.count}×)`);
    });
  } else {
    lines.push('', 'Belum ada kata yang tercatat pada periode ini.');
  }

  lines.push('', '— Dibuat otomatis dari Aplikasi Sensoria AAC (aacsensoria.id)');
  return lines.join('\n');
}

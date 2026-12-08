import type { AppLanguage } from '../store/useAACStore';

export interface RoutineStep {
  id: string;
  label_id: string;
  label_en?: string;
  label_ms?: string;
  label_zh?: string;
  /** FontAwesome5 icon name fallback when no wordId image is attached */
  icon: string;
  color: string;
  /** Optional built-in arasaac.json word id for 3D Sensoria illustration */
  wordId?: string;
}

export interface Routine {
  id: string;
  title_id: string;
  title_en?: string;
  title_ms?: string;
  title_zh?: string;
  icon: string;
  color: string;
  isFavorite: boolean;
  isCustom?: boolean;
  steps: RoutineStep[];
}

export interface ActiveRoutineSession {
  routineId: string;
  completedStepIds: string[];
  startedAt: number;
}

export interface RoutineCompletionRecord {
  id: string;
  routineId: string;
  routineTitle: string;
  completedAt: number;
  totalSteps: number;
}

export function resolveRoutineTitle(routine: Routine, lang: AppLanguage): string {
  if (lang === 'en') return routine.title_en || routine.title_id;
  if (lang === 'ms') return routine.title_ms || routine.title_id;
  if (lang === 'zh') return routine.title_zh || routine.title_id;
  return routine.title_id;
}

export function resolveStepLabel(step: RoutineStep, lang: AppLanguage): string {
  if (lang === 'en') return step.label_en || step.label_id;
  if (lang === 'ms') return step.label_ms || step.label_id;
  if (lang === 'zh') return step.label_zh || step.label_id;
  return step.label_id;
}

export const ROUTINE_ICON_OPTIONS = [
  { icon: 'sun', color: '#F59E0B' },
  { icon: 'school', color: '#10B981' },
  { icon: 'utensils', color: '#64748B' },
  { icon: 'puzzle-piece', color: '#0EA5E9' },
  { icon: 'moon', color: '#8B5CF6' },
  { icon: 'gamepad', color: '#EC4899' },
  { icon: 'bath', color: '#06B6D4' },
  { icon: 'heart', color: '#EF4444' },
] as const;

export const QUICK_STEP_TEMPLATES: readonly Omit<RoutineStep, 'id'>[] = [
  { label_id: 'Bangun', label_en: 'Wake Up', label_ms: 'Bangun', label_zh: '起床', icon: 'sun', color: '#F59E0B' },
  { label_id: 'Mandi', label_en: 'Bath', label_ms: 'Mandi', label_zh: '洗澡', icon: 'bath', color: '#06B6D4', wordId: '41' },
  { label_id: 'Gosok Gigi', label_en: 'Brush Teeth', label_ms: 'Gosok Gigi', label_zh: '刷牙', icon: 'tooth', color: '#38BDF8' },
  { label_id: 'Berpakaian', label_en: 'Get Dressed', label_ms: 'Pakai Baju', label_zh: '穿衣服', icon: 'tshirt', color: '#14B8A6' },
  { label_id: 'Sarapan', label_en: 'Breakfast', label_ms: 'Sarapan', label_zh: '吃早餐', icon: 'utensils', color: '#F97316', wordId: '5' },
  { label_id: 'Sekolah', label_en: 'School', label_ms: 'Sekolah', label_zh: '上学', icon: 'school', color: '#3B82F6', wordId: '27' },
  { label_id: 'Cuci Tangan', label_en: 'Wash Hands', label_ms: 'Basuh Tangan', label_zh: '洗手', icon: 'hands-wash', color: '#0EA5E9' },
  { label_id: 'Makan', label_en: 'Eat', label_ms: 'Makan', label_zh: '吃饭', icon: 'utensils', color: '#F97316', wordId: '5' },
  { label_id: 'Minum', label_en: 'Drink', label_ms: 'Minum', label_zh: '喝水', icon: 'glass-whiskey', color: '#0284C7', wordId: '6' },
  { label_id: 'Main', label_en: 'Play', label_ms: 'Main', label_zh: '玩耍', icon: 'gamepad', color: '#EC4899', wordId: '15' },
  { label_id: 'Bereskan', label_en: 'Tidy Up', label_ms: 'Kemas', label_zh: '收拾', icon: 'box-open', color: '#8B5CF6' },
  { label_id: 'Tidur', label_en: 'Sleep', label_ms: 'Tidur', label_zh: '睡觉', icon: 'moon', color: '#6366F1', wordId: '16' },
];

export const DEFAULT_ROUTINES: Routine[] = [
  {
    id: 'routine_morning',
    title_id: 'Rutinitas Pagi',
    title_en: 'Morning Routine',
    title_ms: 'Rutin Pagi',
    title_zh: '早晨日常',
    icon: 'sun',
    color: '#F59E0B',
    isFavorite: true,
    steps: [
      { id: 'm1', label_id: 'Bangun', label_en: 'Wake Up', label_ms: 'Bangun', label_zh: '起床', icon: 'sun', color: '#F59E0B' },
      { id: 'm2', label_id: 'Mandi', label_en: 'Take a Bath', label_ms: 'Mandi', label_zh: '洗澡', icon: 'bath', color: '#06B6D4', wordId: '41' },
      { id: 'm3', label_id: 'Gosok Gigi', label_en: 'Brush Teeth', label_ms: 'Gosok Gigi', label_zh: '刷牙', icon: 'tooth', color: '#38BDF8' },
      { id: 'm4', label_id: 'Berpakaian', label_en: 'Get Dressed', label_ms: 'Pakai Baju', label_zh: '穿衣服', icon: 'tshirt', color: '#14B8A6' },
      { id: 'm5', label_id: 'Sarapan', label_en: 'Breakfast', label_ms: 'Sarapan', label_zh: '吃早餐', icon: 'utensils', color: '#F97316', wordId: '5' },
      { id: 'm6', label_id: 'Sekolah', label_en: 'School', label_ms: 'Sekolah', label_zh: '上学', icon: 'school', color: '#3B82F6', wordId: '27' },
    ],
  },
  {
    id: 'routine_school',
    title_id: 'Berangkat Sekolah',
    title_en: 'Going to School',
    title_ms: 'Pergi ke Sekolah',
    title_zh: '去上学',
    icon: 'school',
    color: '#10B981',
    isFavorite: true,
    steps: [
      { id: 's1', label_id: 'Pakai Seragam', label_en: 'Wear Uniform', label_ms: 'Pakai Seragam', label_zh: '穿校服', icon: 'tshirt', color: '#14B8A6' },
      { id: 's2', label_id: 'Siapkan Tas', label_en: 'Pack Bag', label_ms: 'Sediakan Beg', label_zh: '准备书包', icon: 'shopping-bag', color: '#10B981' },
      { id: 's3', label_id: 'Pakai Sepatu', label_en: 'Wear Shoes', label_ms: 'Pakai Kasut', label_zh: '穿鞋', icon: 'shoe-prints', color: '#F59E0B' },
      { id: 's4', label_id: 'Pamit', label_en: 'Say Goodbye', label_ms: 'Salam & Pamit', label_zh: '道别', icon: 'hand-paper', color: '#EC4899', wordId: '55' },
      { id: 's5', label_id: 'Berangkat', label_en: 'Go to School', label_ms: 'Bertolak', label_zh: '出发', icon: 'bus', color: '#3B82F6', wordId: '34' },
    ],
  },
  {
    id: 'routine_meal',
    title_id: 'Waktu Makan',
    title_en: 'Mealtime',
    title_ms: 'Waktu Makan',
    title_zh: '吃饭时间',
    icon: 'utensils',
    color: '#64748B',
    isFavorite: false,
    steps: [
      { id: 'e1', label_id: 'Cuci Tangan', label_en: 'Wash Hands', label_ms: 'Basuh Tangan', label_zh: '洗手', icon: 'hands-wash', color: '#0EA5E9' },
      { id: 'e2', label_id: 'Duduk Rapi', label_en: 'Sit Nicely', label_ms: 'Duduk Kemas', label_zh: '坐好', icon: 'chair', color: '#64748B', wordId: '205' },
      { id: 'e3', label_id: 'Makan', label_en: 'Eat', label_ms: 'Makan', label_zh: '吃饭', icon: 'utensils', color: '#F97316', wordId: '5' },
      { id: 'e4', label_id: 'Minum', label_en: 'Drink', label_ms: 'Minum', label_zh: '喝水', icon: 'glass-whiskey', color: '#0284C7', wordId: '6' },
    ],
  },
  {
    id: 'routine_therapy',
    title_id: 'Terapi',
    title_en: 'Therapy Session',
    title_ms: 'Sesi Terapi',
    title_zh: '康复训练',
    icon: 'puzzle-piece',
    color: '#0EA5E9',
    isFavorite: false,
    steps: [
      { id: 't1', label_id: 'Duduk Tenang', label_en: 'Sit Calmly', label_ms: 'Duduk Tenang', label_zh: '安静坐好', icon: 'chair', color: '#0EA5E9', wordId: '205' },
      { id: 't2', label_id: 'Dengar', label_en: 'Listen', label_ms: 'Dengar', label_zh: '倾听', icon: 'assistive-listening-systems', color: '#8B5CF6', wordId: '36' },
      { id: 't3', label_id: 'Latihan', label_en: 'Practice', label_ms: 'Latihan', label_zh: '练习', icon: 'puzzle-piece', color: '#10B981' },
      { id: 't4', label_id: 'Istirahat', label_en: 'Short Break', label_ms: 'Rehat', label_zh: '休息', icon: 'heart', color: '#F59E0B' },
      { id: 't5', label_id: 'Selesai', label_en: 'All Done', label_ms: 'Selesai', label_zh: '完成', icon: 'check-circle', color: '#16A34A', wordId: '10' },
    ],
  },
  {
    id: 'routine_night',
    title_id: 'Rutinitas Malam',
    title_en: 'Bedtime Routine',
    title_ms: 'Rutin Malam',
    title_zh: '睡前日常',
    icon: 'moon',
    color: '#8B5CF6',
    isFavorite: false,
    steps: [
      { id: 'n1', label_id: 'Makan Malam', label_en: 'Dinner', label_ms: 'Makan Malam', label_zh: '吃晚饭', icon: 'utensils', color: '#F97316', wordId: '5' },
      { id: 'n2', label_id: 'Mandi', label_en: 'Wash Up', label_ms: 'Mandi', label_zh: '洗澡', icon: 'bath', color: '#06B6D4', wordId: '41' },
      { id: 'n3', label_id: 'Ganti Baju Tidur', label_en: 'Put on Pajamas', label_ms: 'Pakai Baju Tidur', label_zh: '换睡衣', icon: 'tshirt', color: '#14B8A6' },
      { id: 'n4', label_id: 'Gosok Gigi', label_en: 'Brush Teeth', label_ms: 'Gosok Gigi', label_zh: '刷牙', icon: 'tooth', color: '#38BDF8' },
      { id: 'n5', label_id: 'Tenang & Cerita', label_en: 'Calm & Story', label_ms: 'Tenang & Cerita', label_zh: '放松听故事', icon: 'book-open', color: '#8B5CF6' },
      { id: 'n6', label_id: 'Tidur', label_en: 'Sleep', label_ms: 'Tidur', label_zh: '睡觉', icon: 'moon', color: '#6366F1', wordId: '16' },
    ],
  },
  {
    id: 'routine_play',
    title_id: 'Waktu Bermain',
    title_en: 'Playtime',
    title_ms: 'Waktu Bermain',
    title_zh: '游戏时间',
    icon: 'gamepad',
    color: '#D97706',
    isFavorite: false,
    steps: [
      { id: 'p1', label_id: 'Pilih Mainan', label_en: 'Pick a Toy', label_ms: 'Pilih Mainan', label_zh: '选玩具', icon: 'shapes', color: '#F59E0B' },
      { id: 'p2', label_id: 'Bermain', label_en: 'Play', label_ms: 'Bermain', label_zh: '玩耍', icon: 'gamepad', color: '#EC4899', wordId: '15' },
      { id: 'p3', label_id: 'Bereskan Mainan', label_en: 'Tidy Up Toys', label_ms: 'Kemas Mainan', label_zh: '收拾玩具', icon: 'box-open', color: '#8B5CF6' },
      { id: 'p4', label_id: 'Cuci Tangan', label_en: 'Wash Hands', label_ms: 'Basuh Tangan', label_zh: '洗手', icon: 'hands-wash', color: '#0EA5E9' },
    ],
  },
];

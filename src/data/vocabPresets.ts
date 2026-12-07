/**
 * Curated AAC Vocabulary Presets applied strictly to the Child's Favorites tab
 * (never mutating or removing cards from main category tabs, preserving spatial
 * motor planning / LAMP consistency).
 *
 * Notice that `MODERATE_FAVORITE_IDS` keeps all 16 `BASIC_FAVORITE_IDS` at the
 * exact same leading positions so a child progressing from Pemula -> Menengah
 * retains their learned motor positions.
 */

export type VocabLevel = 'basic' | 'moderate' | 'custom' | 'all';

/** 16 essential core survival & feeling words (Pemula / Dasar). */
export const BASIC_FAVORITE_IDS: readonly string[] = [
  '1',  // Saya
  '3',  // Mau
  '12', // Ya
  '13', // Tidak
  '5',  // Makan
  '6',  // Minum
  '14', // Toilet
  '7',  // Tolong
  '16', // Tidur
  '15', // Main
  '23', // Ibu
  '24', // Ayah
  '17', // Sakit
  '43', // Senang
  '44', // Sedih
  '9',  // Berhenti
];

/** 36 words (16 Pemula + 20 expanding daily/social/emotion words). */
export const MODERATE_FAVORITE_IDS: readonly string[] = [
  ...BASIC_FAVORITE_IDS,
  '2',  // Kamu
  '4',  // Suka
  '10', // Selesai
  '11', // Lagi
  '25', // Keluarga
  '26', // Rumah
  '27', // Sekolah
  '29', // Air
  '30', // Makanan
  '34', // Pergi
  '39', // Buka
  '40', // Tutup
  '41', // Mandi
  '45', // Marah
  '50', // Lapar
  '51', // Haus
  '52', // Capek
  '53', // Terima Kasih
  '54', // Maaf
  '55', // Halo
];

export function getPresetFavoriteIds(level: VocabLevel): string[] {
  if (level === 'basic') return [...BASIC_FAVORITE_IDS];
  if (level === 'moderate') return [...MODERATE_FAVORITE_IDS];
  if (level === 'all') return [];
  return [];
}

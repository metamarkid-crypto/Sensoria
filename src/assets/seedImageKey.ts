import type { AACWord } from '../store/useAACStore';
import { getLocalImage } from './imageMap';

const seedWords: Array<{ id: string; word_id: string }> = require('../../assets/data/arasaac.json');

const SEED_FILENAME_BY_ID: Record<string, string> = {};
for (const w of seedWords) {
  if (w.id && w.word_id) {
    SEED_FILENAME_BY_ID[w.id] = `${w.word_id.toLowerCase().replace(/\s+/g, '_')}.png`;
  }
}

const LOCAL_USER_URI_RE = /^(file|content|ph|assets-library|data):/i;

/**
 * Resolve the immutable seed PNG filename for a built-in dictionary card ID.
 * Using `id` instead of mutable `word_id` guarantees that renaming a built-in
 * card (e.g. "Ibu" -> "Bunda") keeps its Sensoria character illustration and
 * NEVER falls back to the ARASAAC community image URL.
 */
export const getSeedImageFilename = (id: string): string | undefined => SEED_FILENAME_BY_ID[id];

export const resolveCardImageSource = (
  item: Pick<AACWord, 'id' | 'word_id' | 'imageUrl' | 'isCustom'>,
  gender: 'boy' | 'girl' | null | undefined,
): any => {
  // 1. User-created custom card OR user-picked photo ("Ganti Gambar") on any card
  if (item.isCustom || (item.imageUrl && LOCAL_USER_URI_RE.test(item.imageUrl))) {
    return item.imageUrl ? { uri: item.imageUrl } : null;
  }

  // 2. Built-in card: resolve by immutable seed ID first so renaming never breaks the image
  const seedFilename =
    SEED_FILENAME_BY_ID[item.id] ??
    `${item.word_id.toLowerCase().replace(/\s+/g, '_')}.png`;
  const localImg = getLocalImage(seedFilename, gender ?? null);
  if (localImg) return localImg;

  return item.imageUrl ? { uri: item.imageUrl } : null;
};

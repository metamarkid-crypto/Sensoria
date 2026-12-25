#!/usr/bin/env node
/**
 * generate-cards-pdf.mjs — Generates print-ready A4 PDFs of all 312 Sensoria AAC cards
 * in a 3-column × 4-row grid (12 cards per A4 sheet = 26 exact pages) with warm
 * category-colored backgrounds matching the Sensoria app and Indonesian labels below.
 *
 * Outputs:
 *   docs/Kartu-AAC-Sensoria-A4-3Kolom-Laki.pdf
 *   docs/Kartu-AAC-Sensoria-A4-3Kolom-Perempuan.pdf
 *
 * Usage: node scripts/generate-cards-pdf.mjs
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORDS = JSON.parse(readFileSync(join(ROOT, 'assets', 'data', 'arasaac.json'), 'utf8'));

const CATEGORY_ORDER = [
  'pronoun',
  'verb',
  'noun',
  'question',
  'grammar',
  'emotion',
  'social',
  'body',
  'number',
  'people',
  'food',
  'place',
  'time',
  'animal',
  'clothing',
  'color',
];

const CATEGORY_META = {
  pronoun:  { label: 'Kata Ganti',  bg: '#FFE8F0', border: '#F48FB1', pillBg: '#FBCFE8', pillText: '#9D174D' },
  verb:     { label: 'Kata Kerja',  bg: '#E6F9EE', border: '#6EE7B7', pillBg: '#BBF7D0', pillText: '#166534' },
  noun:     { label: 'Benda',       bg: '#E6F2FF', border: '#93C5FD', pillBg: '#BFDBFE', pillText: '#1E40AF' },
  question: { label: 'Kata Tanya',  bg: '#FFF0E0', border: '#FDBA74', pillBg: '#FED7AA', pillText: '#9A3412' },
  grammar:  { label: 'Tata Bahasa', bg: '#E2FAF5', border: '#5EEAD4', pillBg: '#99F6E4', pillText: '#115E59' },
  emotion:  { label: 'Perasaan',    bg: '#FEF5D4', border: '#FCD34D', pillBg: '#FDE68A', pillText: '#92400E' },
  social:   { label: 'Sosial',      bg: '#EFEAFE', border: '#C4B5FD', pillBg: '#DDD6FE', pillText: '#5B21B6' },
  body:     { label: 'Tubuh',       bg: '#FFE7EA', border: '#FDA4AF', pillBg: '#FECDD3', pillText: '#9F1239' },
  number:   { label: 'Angka',       bg: '#DCF8FC', border: '#67E8F9', pillBg: '#A5F3FC', pillText: '#155E75' },
  people:   { label: 'Orang',       bg: '#E6EBFF', border: '#A5B4FC', pillBg: '#C7D2FE', pillText: '#3730A3' },
  food:     { label: 'Makanan',     bg: '#FFEDE0', border: '#FDBA74', pillBg: '#FED7AA', pillText: '#9A3412' },
  place:    { label: 'Tempat',      bg: '#E2F3FE', border: '#7DD3FC', pillBg: '#BAE6FD', pillText: '#075985' },
  time:     { label: 'Waktu',       bg: '#E0FAF5', border: '#5EEAD4', pillBg: '#99F6E4', pillText: '#115E59' },
  animal:   { label: 'Hewan',       bg: '#EFFCD4', border: '#BEF264', pillBg: '#D9F99D', pillText: '#3F6212' },
  clothing: { label: 'Pakaian',     bg: '#FAE8FF', border: '#F0ABFC', pillBg: '#F5D0FE', pillText: '#86198F' },
  color:    { label: 'Warna',       bg: '#F3E8FF', border: '#D8B4FE', pillBg: '#E9D5FF', pillText: '#6B21A8' },
};

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveImagePath(wordId, genderFolder) {
  const filename = `${wordId.toLowerCase().replace(/\s+/g, '_')}.png`;
  const gendered = join(ROOT, 'assets', 'kamus', genderFolder, filename);
  if (existsSync(gendered)) return gendered;
  const umum = join(ROOT, 'assets', 'kamus', 'umum', filename);
  if (existsSync(umum)) return umum;
  return null;
}

function findBrowser() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error('Chrome/Edge executable not found for PDF rendering.');
}

function buildHtml(genderFolder) {
  const sorted = [...WORDS].sort((a, b) => {
    const ai = CATEGORY_ORDER.indexOf(a.categoryId);
    const bi = CATEGORY_ORDER.indexOf(b.categoryId);
    if (ai !== bi) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
    return Number(a.id) - Number(b.id);
  });

  const CARDS_PER_PAGE = 12; // 3 columns x 4 rows
  const pages = [];
  let missing = 0;

  for (let i = 0; i < sorted.length; i += CARDS_PER_PAGE) {
    const slice = sorted.slice(i, i + CARDS_PER_PAGE);
    const cardsHtml = slice
      .map((w) => {
        const meta = CATEGORY_META[w.categoryId] || {
          label: w.categoryId,
          bg: '#FFF8F0',
          border: '#E2E8F0',
          pillBg: '#F1F5F9',
          pillText: '#334155',
        };
        const imgPath = resolveImagePath(w.word_id, genderFolder);
        if (!imgPath) missing += 1;
        const imgUrl = imgPath ? pathToFileURL(imgPath).href : '';
        const wordLen = String(w.word_id).length;
        const fontSize = wordLen > 14 ? '12.5pt' : wordLen > 10 ? '14pt' : '15.5pt';

        return `
          <div class="card" style="background:${meta.bg}; border-color:${meta.border};">
            <div class="cat-pill" style="background:${meta.pillBg}; color:${meta.pillText};">${esc(meta.label)}</div>
            <div class="img-box">
              ${imgUrl ? `<img src="${imgUrl}" alt="${esc(w.word_id)}" />` : ''}
            </div>
            <div class="word" style="font-size:${fontSize};">${esc(w.word_id)}</div>
          </div>
        `;
      })
      .join('');

    pages.push(`<section class="page"><div class="grid">${cardsHtml}</div></section>`);
  }

  if (missing > 0) {
    throw new Error(`Missing ${missing} card image(s) for ${genderFolder}`);
  }

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>Kartu AAC Sensoria A4 (${genderFolder})</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 0;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    html, body {
      background: #FFFFFF;
      font-family: "Segoe UI", "Nunito", -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
    }
    .page {
      width: 210mm;
      height: 297mm;
      padding: 10mm;
      page-break-after: always;
      break-after: page;
      background: #FFFFFF;
    }
    .page:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      grid-template-rows: repeat(4, 1fr);
      gap: 6mm;
      width: 100%;
      height: 100%;
    }
    .card {
      border-width: 2.5px;
      border-style: solid;
      border-radius: 14px;
      padding: 3.2mm 3.2mm 3.5mm 3.2mm;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      position: relative;
      overflow: hidden;
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.55);
    }
    .cat-pill {
      align-self: flex-end;
      font-size: 7pt;
      font-weight: 800;
      letter-spacing: 0.25px;
      padding: 1.5px 7px;
      border-radius: 999px;
      line-height: 1.3;
    }
    .img-box {
      flex: 1;
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(255, 255, 255, 0.72);
      border-radius: 10px;
      margin: 2mm 0 2.4mm 0;
      padding: 2mm;
      overflow: hidden;
    }
    .img-box img {
      max-width: 100%;
      max-height: 39mm;
      width: auto;
      height: auto;
      object-fit: contain;
    }
    .word {
      width: 100%;
      text-align: center;
      font-weight: 800;
      color: #0B2545;
      line-height: 1.15;
      letter-spacing: 0.1px;
    }
  </style>
</head>
<body>
  ${pages.join('\n')}
</body>
</html>`;
}

const browser = findBrowser();
const outDir = join(ROOT, 'docs');
mkdirSync(outDir, { recursive: true });

for (const variant of [
  { folder: 'pria', filename: 'Kartu-AAC-Sensoria-A4-3Kolom-Laki.pdf' },
  { folder: 'wanita', filename: 'Kartu-AAC-Sensoria-A4-3Kolom-Perempuan.pdf' },
]) {
  const htmlPath = join(outDir, `_tmp_cards_${variant.folder}.html`);
  const pdfPath = join(outDir, variant.filename);
  const html = buildHtml(variant.folder);
  writeFileSync(htmlPath, html, 'utf8');

  execFileSync(
    browser,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--allow-file-access-from-files',
      '--no-pdf-header-footer',
      `--print-to-pdf=${pdfPath}`,
      pathToFileURL(htmlPath).href,
    ],
    { stdio: 'pipe', timeout: 120_000 },
  );

  unlinkSync(htmlPath);
  const sizeMb = (statSync(pdfPath).size / (1024 * 1024)).toFixed(2);
  console.log(`✅ Generated ${variant.filename} (${WORDS.length} cards, 26 A4 pages, ${sizeMb} MB)`);
}

// Title normalisation and matching helpers shared by all sources.

const APOS = /[’'`ʼ"«»„“”]/g;

export function norm(s = '') {
  return String(s)
    .toLowerCase()
    .replace(APOS, '')
    .replace(/ё/g, 'е')
    .replace(/&amp;/g, '&')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    // "Hunter x Hunter" / "Hunter × Hunter" / "Мисливець х Мисливець" compare equal
    .replace(/(^| )[xх](?= |$)/g, ' ')
    .replace(/ +/g, ' ')
    .trim();
}

// Strips decoration like "(2021)", "/ Dune", "сезон 2" so titles can be compared.
export function cleanTitle(s = '') {
  return String(s)
    .replace(/\(\d{4}\)/g, '')
    .replace(/\b(19|20)\d{2}\b/g, '')
    .replace(/\s*\d+\s*(сезон|season).*$/i, '')
    .replace(/(сезон|season)\s*\d+.*$/i, '')
    .trim();
}

export function decodeEntities(s = '') {
  return String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&laquo;/g, '«')
    .replace(/&raquo;/g, '»')
    .replace(/&nbsp;/g, ' ')
    .replace(/&bull;/g, '•')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function stripTags(s = '') {
  return decodeEntities(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

// Search queries for a title: local title, original title, then up to `alts` Latin alternative
// titles from TMDB (e.g. the English name of an anime whose original title is Japanese).
// Sources try them in order and stop at the first exact match, so extras cost only on misses.
export function searchQueries(meta, alts = 2) {
  const out = [];
  const seen = new Set();
  const add = (q) => {
    const k = norm(q || '');
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push(q);
    }
  };
  add(meta.title);
  add(meta.original_title);
  let n = 0;
  for (const a of meta.alt_titles || []) {
    if (n >= alts) break;
    if (!/[a-z]/i.test(a) || /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/.test(a)) continue;
    const before = out.length;
    add(a.replace(/\s*\(\d{4}\)\s*$/, ''));
    if (out.length > before) n++;
  }
  return out;
}

// Score how well a candidate title matches the requested meta. 0..1.
export function titleScore(candidate, meta) {
  const c = norm(cleanTitle(candidate));
  if (!c) return 0;
  const wants = [meta.title, meta.original_title, ...(meta.alt_titles || [])]
    .filter(Boolean)
    .map((t) => norm(cleanTitle(t)));
  let best = 0;
  for (const w of wants) {
    if (!w) continue;
    if (c === w) return 1;
    // candidate often looks like "Дюна / Dune" -> check every part
    for (const part of String(candidate).split(/\s*[\/|]\s*/)) {
      if (norm(cleanTitle(part)) === w) return 1;
    }
    if (c.startsWith(w + ' ') || c.includes(' ' + w + ' ') || c.endsWith(' ' + w)) best = Math.max(best, 0.8);
    else if (c.includes(w) || w.includes(c)) best = Math.max(best, 0.6);
  }
  return best;
}

export function yearOk(candidateYear, metaYear, slack = 1) {
  if (!candidateYear || !metaYear) return true;
  return Math.abs(+candidateYear - +metaYear) <= slack;
}

// Picks best candidate from [{title, year, url, type?}].
export function pickBest(cands, meta, { minScore = 0.8 } = {}) {
  let best = null;
  for (const c of cands) {
    let s = titleScore(c.title, meta);
    if (c.original_title) s = Math.max(s, titleScore(c.original_title, meta));
    if (!yearOk(c.year, meta.year)) s -= 0.5;
    else if (c.year && meta.year && +c.year === +meta.year) s += 0.1;
    if (c.type && meta.type && c.type !== meta.type) s -= 0.3;
    if (!best || s > best.score) best = { ...c, score: s };
  }
  return best && best.score >= minScore ? best : null;
}

// Heuristic: is this voice/translation label Ukrainian?
const UA_HINTS = [
  'укр', 'ukr', 'ua', 'дубляж', 'багатоголос', 'двоголос', 'одноголос', 'озвуч',
  'так треба', 'цікава ідея', 'струґачка', 'стругачка', 'eneida', 'енеїда', 'hdrezka studio ua',
  'qtv', 'новий канал', 'стб', '1+1', 'ictv', 'ненька', 'le doyen', 'ukrdub', 'amanogawa',
  'unimay', 'fanvoxua', 'inari', 'gwean', 'shadowsdub', 'bambooua', 'mvo', 'dvo',
];
export function isUkrainianVoice(label = '') {
  const l = label.toLowerCase();
  if (/\b(рус|rus|ru)\b|русск|російськ/.test(l)) return false;
  return UA_HINTS.some((h) => l.includes(h));
}

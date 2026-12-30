// Title normalisation and matching helpers shared by all sources.

const APOS = /[’'`ʼ"«»„“”]/g;

// Latin letters typed in place of their Cyrillic look-alikes («Зорянi вiйни» with a Latin i)
const TWINS = { a: 'а', c: 'с', e: 'е', i: 'і', o: 'о', p: 'р', x: 'х', y: 'у' };
// Roman numerals of sequels and episodes, also typed with Cyrillic І / Х. Not I, V and X:
// they are words too («і», "V for Vendetta", "Hunter x Hunter").
const ROMAN = new Map(Object.entries({ ii: '2', iii: '3', iv: '4', vi: '6', vii: '7', viii: '8', ix: '9' }));

function word(w) {
  const roman = ROMAN.get(w.replace(/і/g, 'i').replace(/х/g, 'x'));
  if (roman) return roman;
  return /[а-яіїєґ]/.test(w) ? w.replace(/[aceiopxy]/g, (ch) => TWINS[ch]) : w;
}

export function norm(s = '') {
  return String(s)
    .toLowerCase()
    .replace(APOS, '')
    .replace(/ё/g, 'е')
    .replace(/&amp;/g, '&')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    // «Епізод IV» / «Епізод 4», «Зорянi» / «Зоряні» compare equal
    .replace(/[^ ]+/g, word)
    // "Hunter x Hunter" / "Hunter × Hunter" / "Мисливець х Мисливець" compare equal
    .replace(/(^| )[xх](?= |$)/g, ' ')
    .replace(/ +/g, ' ')
    .trim();
}

// Strips decoration like "(2021)", "[1-4 сезон]", "(Фінал)", "сезон 2" so titles can be compared.
// A note in brackets at the end is the site's own, not a part of the title.
const NOTE = /(\s*[\[(][^\[\]()]*[\])])+\s*$/;
export function cleanTitle(s = '') {
  let t = String(s)
    .replace(/\(\d{4}\)/g, '')
    .replace(/\b(19|20)\d{2}\b/g, '');
  const bare = t.replace(NOTE, '');
  if (bare.trim()) t = bare; // «[REC]» stays as it is
  return t
    .replace(/\s*\d+(\s*[-–,]\s*\d+)*\s*(сезон|season).*$/i, '')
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

// Does a candidate title name the requested one? 1 when the whole title (or one part of
// "Дюна / Dune") equals the local, original or an alternative title, otherwise 0.
// A wanted name that is only a word or a prefix of the candidate does not count: «The Frozen
// Ground» is not «Frozen», «Зоотрополіс 2» is not «Зоотрополіс». With the same year such a
// partial match opens another film, a thriller under a children's card.
export function titleScore(candidate, meta) {
  const c = norm(cleanTitle(candidate));
  if (!c) return 0;
  // candidate often looks like "Дюна / Dune" -> check every part
  const parts = String(candidate).split(/\s*[\/|]\s*/).map((p) => norm(cleanTitle(p)));
  for (const t of [meta.title, meta.original_title, ...(meta.alt_titles || [])]) {
    const w = t ? norm(cleanTitle(t)) : '';
    if (w && (c === w || parts.includes(w))) return 1;
  }
  return 0;
}

// A weaker likeness: the candidate is a wanted name with a subtitle after it («Death Note: Desu
// nôto» for «Death Note»). It is not a match — «Frozen: …» could be anything — only a second
// opinion where the title and the year have matched already. A name inside a longer one does not
// count: «Guillermo del Toro's Pinocchio» is not Disney's «Pinocchio» of the same year.
export function titleLike(candidate, meta) {
  const head = String(candidate).split(/\s*:\s+|\s+[-–—]\s+/)[0];
  return titleScore(head, meta) >= 1;
}

export function yearOk(candidateYear, metaYear, slack = 1) {
  if (!candidateYear || !metaYear) return true;
  return Math.abs(+candidateYear - +metaYear) <= slack;
}

// Picks best candidate from [{title, original_title?, year?, url, type?}].
// The title must match as a whole (titleScore) and the year must be within a year of the card's.
// A film candidate with no year is refused when the card has one: namesakes and remakes
// («Frozen» 2010 / 2013, «The Lion King» 1994 / 2019) differ only by the year. Sources that read
// the year later, on the title's own page, pass meta without a year for the first pass.
// Series: sites often show the year of the latest season, so a missing year is accepted.
export function pickBest(cands, meta, { minScore = 0.8 } = {}) {
  let best = null;
  for (const c of cands) {
    let s = titleScore(c.title, meta);
    if (c.original_title) s = Math.max(s, titleScore(c.original_title, meta));
    if (!yearOk(c.year, meta.year)) s -= 0.5;
    else if (c.year && meta.year && +c.year === +meta.year) s += 0.1;
    else if (!c.year && meta.year && meta.type === 'movie') s -= 0.5;
    if (c.type && meta.type && c.type !== meta.type) s -= 0.3;
    if (!best || s > best.score) best = { ...c, score: s };
  }
  return best && best.score >= minScore ? best : null;
}

// Release years written in a video file's own name. ashdi, hdvbua and zetvideo keep a film in a
// folder named "<title>_<year>_<rip>_<quality>_…_<id>" (zootopia_2016_bdremux_1080p_ukreng_utopia_230270,
// the.lion.king.1994.bdremux.1080p.ukr.eng_17256). Every year-like word after the first one is
// returned: a title may hold one too (blade_runner_2049_2017_bdrip_1080p_…), so a file fits when
// any of them does.
export function fileYears(url) {
  const out = [];
  try {
    for (const seg of decodeURIComponent(new URL(url).pathname).split('/')) {
      // a release name says its rip or quality; upload dates and plain folders (/2025/, video_2020_05_12) do not
      if (!/rip|remux|web-?dl|hdtv|\d{3,4}p/i.test(seg)) continue;
      for (const m of seg.matchAll(/[._](19\d\d|20\d\d)(?=[._]|$)/g)) out.push(+m[1]);
    }
  } catch {}
  return out;
}

// false when the file's name states a year that is not the card's: the page was the right one
// but the site put a namesake's player on it (the 2010 «Frozen» under «Крижане серце», 2013).
export function fileYearOk(url, metaYear, slack = 1) {
  if (!metaYear) return true;
  const years = fileYears(url);
  return !years.length || years.some((y) => Math.abs(y - +metaYear) <= slack);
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

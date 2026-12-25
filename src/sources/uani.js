// UAni (uani.fun) — Ukrainian anime catalogue (Next.js). Uses the site's own public JSON API:
//   GET /api/v1/anime?q=<query>&per_page=N        -> search (matches uk / en / romaji / synonyms)
//   GET /api/v1/anime/<slug>                     -> details: titleOriginal, synonyms, voices[{key,name,sub,eps}]
//   GET /api/v1/anime/<slug>/episodes?ep=N       -> variants per voice, each with iframe sources
// Each season is a separate page on the site; for TV we gather "<title> - N сезон" siblings.
// Only ashdi.vip iframes are used (PlayerJS, CORS *). moonanime answers 400/500 to non-browser
// requests and fenixplay needs signed media tokens, so those variants are skipped.
// Series episodes are resolved lazily via resolve(link) to keep find() at a few requests.
import { pickBest, norm, titleScore } from '../core/match.js';
import { extractPlayer } from '../players/playerjs.js';

const SITE = 'https://uani.fun';
const API = SITE + '/api/v1';
const MAX_SEASONS = 8;

const kind = (t) => (t === 'tv' || t === 'ona' ? 'tv' : t === 'movie' ? 'movie' : t || undefined);

async function search(ctx, q) {
  const j = await ctx.json(`${API}/anime?per_page=20&q=${encodeURIComponent(q)}`, { referer: SITE + '/anime' });
  return (j.items || []).map((i) => ({
    slug: i.slug,
    title: i.title,
    original_title: i.titleEn,
    year: i.year,
    type: kind(i.type),
    rawType: i.type,
  }));
}

const detail = (ctx, slug) => ctx.json(`${API}/anime/${encodeURIComponent(slug)}`, { referer: SITE + '/anime/' + slug });
const episode = (ctx, slug, ep) =>
  ctx.json(`${API}/anime/${encodeURIComponent(slug)}/episodes?ep=${ep}`, { referer: SITE + '/anime/' + slug });

function voiceLabel(v) {
  return v.sub ? `${v.name} (субтитри)` : v.name;
}

function epList(v) {
  const out = [];
  for (const [a, b] of v.eps || []) for (let e = a; e <= b && out.length < 2000; e++) out.push(e);
  return out;
}

const ashdiSources = (variant) =>
  (variant?.sources || []).filter((s) => s.provider === 'ashdi' && !s.dead && /^https:\/\/ashdi\.vip\//.test(s.url));

async function resolveVariant(ctx, variant, voice) {
  for (const s of ashdiSources(variant)) {
    try {
      const streams = (await extractPlayer(ctx, s.url, { referer: SITE + '/', voice })).filter((x) => x.file);
      if (streams.length) return streams;
    } catch (e) {
      ctx.log('uani ashdi failed: ' + e.message);
    }
  }
  return [];
}

// Season number of a sibling page relative to the base title, or null if it is not a plain season.
function seasonOf(cand, baseTitle, baseEn) {
  if (/частина|фільм/i.test(cand.title)) return null;
  const b = norm(baseTitle);
  const t = norm(cand.title);
  if (t === b) return 1;
  if (!t.startsWith(b + ' ')) {
    const en = norm(cand.original_title || '');
    if (/part\s*\d|movie|film/i.test(en)) return null;
    const m = baseEn && en.startsWith(norm(baseEn) + ' ') && en.match(/season (\d+)$/);
    return m ? +m[1] : null;
  }
  const rest = t.slice(b.length).trim();
  let m = rest.match(/^(\d+)(?: сезон)?$/) || rest.match(/^сезон (\d+)$/);
  if (m) return +m[1];
  if (/^фінальний сезон$/.test(rest)) return 'final';
  return null;
}

function seasonsFor(best, cands) {
  const base = best.title.replace(/\s*[-–:]?\s*(\d+\s*сезон|сезон\s*\d+)\s*$/i, '').trim();
  const baseEn = (best.original_title || '').replace(/\s*season\s*\d+\s*$/i, '').trim();
  const map = new Map();
  for (const c of cands) {
    if (c.type !== 'tv') continue;
    const s = seasonOf(c, base, baseEn);
    if (s != null && !map.has(s)) map.set(s, c);
  }
  if (map.has('final')) {
    const nums = [...map.keys()].filter((k) => typeof k === 'number');
    const n = (nums.length ? Math.max(...nums) : 0) + 1;
    if (!map.has(n)) map.set(n, map.get('final'));
    map.delete('final');
  }
  if (!map.size) return [[1, best]];
  // the matched page must be present
  if (![...map.values()].some((c) => c.slug === best.slug)) map.set(seasonOf(best, base, baseEn) || 1, best);
  return [...map.entries()].sort((a, b) => a[0] - b[0]).slice(0, MAX_SEASONS);
}

async function seasonStreams(ctx, slug, season) {
  const d = await detail(ctx, slug);
  const voices = (d.voices || []).filter((v) => v.n > 0);
  if (!voices.length) return [];
  const first = Math.min(...voices.map((v) => v.first || 1));
  const probe = await episode(ctx, slug, first).catch(() => null);
  const usable = new Set();
  const known = new Set();
  for (const v of probe?.variants || []) {
    known.add(v.voice);
    if (ashdiSources(v).length) usable.add(v.voice);
  }
  const out = [];
  for (const v of voices) {
    if (known.has(v.key) && !usable.has(v.key)) continue; // only moonanime / fenix for this voice
    if (!known.has(v.key) && probe) {
      // voice starts later than the probed episode; keep it, resolve() will tell
    }
    for (const ep of epList(v)) {
      if (ep < 1) continue; // ep 0 = trailers / PV
      out.push({
        voice: voiceLabel(v),
        season,
        episode: ep,
        title: `Серія ${ep}`,
        link: `${API}/anime/${encodeURIComponent(slug)}/episodes?ep=${ep}#${encodeURIComponent(v.key)}`,
        sub: !!v.sub,
      });
    }
  }
  return out;
}

async function matchCandidate(ctx, meta) {
  let cands = [];
  const seen = new Set();
  const add = (list) => {
    for (const c of list) if (!seen.has(c.slug)) seen.add(c.slug), cands.push(c);
  };
  let best = null;
  for (const q of [meta.title, meta.original_title].filter(Boolean)) {
    add(await search(ctx, q));
    best = pickBest(cands, meta, { minScore: 0.8 });
    if (best && best.score >= 1) break;
  }
  if (best) return { best, cands };
  // romaji original titles are not in the search listing: check details of the top hits
  const top = cands.filter((c) => !meta.year || !c.year || Math.abs(c.year - meta.year) <= 1).slice(0, 3);
  for (const c of top) {
    const d = await detail(ctx, c.slug).catch(() => null);
    const a = d?.anime;
    if (!a) continue;
    const names = [a.titleOriginal, a.titleEn, ...(a.synonyms || [])].filter(Boolean);
    if (names.some((n) => titleScore(n, meta) >= 1) && pickBest([{ ...c, title: names[0] }], meta, { minScore: 0.8 })) {
      return { best: c, cands };
    }
  }
  return null;
}

export default {
  id: 'uani',
  name: 'UAni',
  site: SITE,
  hosts: ["uani.fun", "ashdi.vip"],
  types: ['movie', 'tv'],
  animeOnly: true,

  async find(meta, ctx) {
    const m = await matchCandidate(ctx, meta);
    if (!m) return null;
    const { best, cands } = m;
    const url = `${SITE}/anime/${best.slug}`;

    if (meta.type === 'tv' && best.type === 'tv') {
      // sibling seasons are usually in the search results for the site's own title
      let pool = cands;
      if (norm(best.title) !== norm(meta.title || '')) pool = cands.concat(await search(ctx, best.title).catch(() => []));
      const seasons = seasonsFor(best, pool);
      const lists = await Promise.all(seasons.map(([n, c]) => seasonStreams(ctx, c.slug, n).catch(() => [])));
      const streams = lists
        .flat()
        .sort((a, b) => a.sub - b.sub || a.season - b.season || a.episode - b.episode)
        .map(({ sub, ...s }) => s);
      return streams.length ? { title: best.title, url, streams } : null;
    }

    // movie (or single-episode entry): resolve all voices eagerly
    const d = await detail(ctx, best.slug);
    const voices = new Map((d.voices || []).map((v) => [v.key, v]));
    const first = Math.min(...[...voices.values()].map((v) => v.first || 1), 1);
    const ep = await episode(ctx, best.slug, first);
    const variants = (ep.variants || []).filter((v) => ashdiSources(v).length);
    variants.sort((a, b) => !!voices.get(a.voice)?.sub - !!voices.get(b.voice)?.sub);
    const lists = await Promise.all(
      variants.map((v) => {
        const vv = voices.get(v.voice);
        return resolveVariant(ctx, v, vv ? voiceLabel(vv) : v.voice.split(':')[0]).catch(() => []);
      }),
    );
    const streams = lists.flat().map(({ season, episode, ...s }) => s);
    return streams.length ? { title: best.title, url, streams } : null;
  },

  async resolve(link, ctx) {
    if (!link.startsWith(API + '/anime/')) throw new Error('bad link');
    const [u, key] = link.split('#');
    const voiceKey = decodeURIComponent(key || '');
    const j = await ctx.json(u, { referer: SITE + '/' });
    const variants = (j.variants || []).filter((v) => !voiceKey || v.voice === voiceKey);
    for (const v of variants) {
      const streams = await resolveVariant(ctx, v, voiceKey.split(':')[0] || 'UAni');
      if (streams.length) return streams.map(({ season, episode, ...s }) => s);
    }
    return [];
  },
};

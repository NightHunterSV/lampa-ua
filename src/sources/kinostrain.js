// KinoStrain (kinostrain.com) — big Ukrainian catalogue (films, series, cartoons, anime).
//   GET https://api.kinostrain.com/api/search?q=<q>&limit=10 -> {data:[{name, originalName, slug, format, yearStart}]}
//   films:  https://kinostrain.com/movie-<slug>
//   series: https://kinostrain.com/<slug>/season-N   (one page per season)
// Page data sits in the Nuxt payload (script#__NUXT_DATA__): seasons[].playerData is
//   films:  {ashdi:[{name: voice, link}], tortuga:[...], vidsrc:[...]}
//   series: {"<episode>": {ashdi:[{name, link}], ...}}
// Only ashdi links are used (PlayerJS, plain HLS). Series episodes resolve lazily.
import { pickBest } from '../core/match.js';
import { extractPlayer } from '../players/playerjs.js';

const SITE = 'https://kinostrain.com';
const API = 'https://api.kinostrain.com/api';
const MAX_SEASONS = 12;

// Nuxt payload (devalue): a flat array where objects/arrays hold indices into it
export function nuxtData(html) {
  const m = html.match(/<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  let d;
  try {
    d = JSON.parse(m[1]);
  } catch (e) {
    return null;
  }
  const memo = new Map();
  const WRAP = ['Reactive', 'ShallowReactive', 'Ref', 'ShallowRef', 'EmptyRef', 'Set', 'Map', 'Date'];
  function h(i, depth) {
    if (typeof i !== 'number' || depth > 80) return undefined;
    if (memo.has(i)) return memo.get(i);
    const v = d[i];
    let out;
    if (Array.isArray(v)) {
      if (v.length === 2 && typeof v[0] === 'string' && WRAP.includes(v[0])) out = h(v[1], depth + 1);
      else {
        out = [];
        memo.set(i, out);
        for (const x of v) out.push(typeof x === 'number' ? h(x, depth + 1) : x);
      }
    } else if (v && typeof v === 'object') {
      out = {};
      memo.set(i, out);
      for (const k of Object.keys(v)) out[k] = typeof v[k] === 'number' ? h(v[k], depth + 1) : v[k];
    } else out = v;
    memo.set(i, out);
    return out;
  }
  return h(0, 0);
}

function content(html) {
  const root = nuxtData(html);
  const data = root && root.data;
  if (!data) return null;
  for (const k of Object.keys(data)) if (/^content-/.test(k) && data[k] && data[k].data) return data[k].data;
  return null;
}

const ashdi = (list) => (list || []).filter((x) => x && /^https:\/\/ashdi\.vip\/(vod|serial)\//.test(x.link || ''));

async function search(ctx, q) {
  const j = await ctx.json(`${API}/search?q=${encodeURIComponent(q)}&limit=10`, { referer: SITE + '/' });
  return (j.data || []).map((x) => ({
    slug: x.slug,
    title: x.name,
    original_title: x.originalName,
    year: x.yearStart,
    type: x.format === 'film' ? 'movie' : 'tv',
  }));
}

export default {
  id: 'kinostrain',
  name: 'KinoStrain',
  site: SITE,
  hosts: ['kinostrain.com', 'ashdi.vip'],
  types: ['movie', 'tv'],

  async find(meta, ctx) {
    let cands = [];
    for (const q of [meta.title, meta.original_title].filter(Boolean)) {
      cands = cands.concat((await search(ctx, q)).filter((c) => c.type === meta.type));
      if (pickBest(cands, meta, { minScore: 1 })) break;
    }
    const best = pickBest(cands, meta, { minScore: 0.8 });
    if (!best) return null;

    if (meta.type === 'movie') {
      const url = `${SITE}/movie-${best.slug}`;
      const c = content(await ctx.get(url, { referer: SITE + '/' }));
      const pd = c && c.seasons && c.seasons[0] && c.seasons[0].playerData;
      const streams = [];
      for (const v of ashdi(pd && pd.ashdi).slice(0, 6)) {
        try {
          const got = await extractPlayer(ctx, v.link, { referer: SITE + '/', voice: v.name });
          streams.push(...got.filter((s) => s.file));
        } catch (e) {
          if (e && e.code === 'NEED_FETCH') throw e;
        }
      }
      return streams.length ? { title: best.title, url, streams } : null;
    }

    // series: season-1 page lists every season; fetch the others' pages for their players
    const first = await ctx.get(`${SITE}/${best.slug}/season-1`, { referer: SITE + '/' });
    const c1 = content(first);
    if (!c1) return null;
    const numbers = (c1.seasons || []).map((s) => s.number).filter((n) => n > 0).slice(0, MAX_SEASONS);
    const pages = await Promise.all(
      numbers.map((n) =>
        n === 1
          ? c1
          : ctx
              .get(`${SITE}/${best.slug}/season-${n}`, { referer: SITE + '/' })
              .then(content)
              .catch(() => null),
      ),
    );
    const streams = [];
    pages.forEach((c, i) => {
      const n = numbers[i];
      const season = c && (c.seasons || []).find((s) => s.number === n && s.playerData);
      const pd = season && season.playerData;
      if (!pd || typeof pd !== 'object') return;
      const names = {};
      for (const e of season.episodes || []) names[e.number] = e.name;
      for (const ep of Object.keys(pd)) {
        for (const v of ashdi(pd[ep] && pd[ep].ashdi)) {
          streams.push({ voice: v.name, season: n, episode: +ep, title: names[ep] || undefined, link: v.link + '#' + encodeURIComponent(v.name) });
        }
      }
    });
    return streams.length ? { title: best.title, url: `${SITE}/${best.slug}/season-1`, streams } : null;
  },

  async resolve(link, ctx) {
    const m = link.match(/^(https:\/\/ashdi\.vip\/(?:vod|serial)\/\d+)#(.*)$/);
    if (!m) return [];
    const voice = decodeURIComponent(m[2]);
    return (await extractPlayer(ctx, m[1], { referer: SITE + '/', voice })).filter((s) => s.file);
  },
};

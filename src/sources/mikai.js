// Mikai (mikai.me) — Ukrainian anime catalogue with a free public API (docs: https://api.mikai.me/public/docs):
//   GET /public/v1/anime?search=<q>&limit=10 -> result [{ids:{mikai,slug}, titles:{ua,english,original}, format, year}]
//   GET /public/v1/anime/<id>/player        -> {licensed, releases:[{kind:'voice'|'sub', teams:[{name}],
//                                               episodes:[{number, sources:[{provider, embedUrl}]}]}]}
// No key is needed; their terms ask every request to name the client in User-Agent, so we send
// our own (CLIENT_UA) and nothing else. Team names stay in the voice label (their attribution rule).
// Titles under a Ukrainian licence come without sources (licensed: true) and are skipped.
// Only ashdi sources are used: moonanime.art answers 400 to plain requests.
// Episodes are resolved lazily via resolve(link), so find() is 1–3 searches + 1 player request.
import { pickBest, searchQueries } from '../core/match.js';
import { extractPlayer } from '../players/playerjs.js';
import { CLIENT_UA } from '../core/client.js';

const SITE = 'https://mikai.me';
const API = 'https://api.mikai.me/public/v1';
const HEADERS = { 'User-Agent': CLIENT_UA, Accept: 'application/json' };
const VOD = /^https:\/\/ashdi\.vip\/vod\/\d+$/;
const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/;

async function api(ctx, path) {
  const j = await ctx.json(API + path, { headers: HEADERS });
  if (!j || j.ok === false) throw new Error('mikai: ' + ((j && j.code) || 'bad answer'));
  return j.result;
}

async function search(ctx, q) {
  const list = await api(ctx, `/anime?search=${encodeURIComponent(q)}&limit=10`);
  return (list || []).map((a) => ({
    id: a.ids && a.ids.mikai,
    slug: a.ids && a.ids.slug,
    title: a.titles && a.titles.ua,
    original_title: a.titles && (a.titles.english || a.titles.original),
    alt: a.titles && a.titles.original,
    year: a.year || undefined,
    type: a.format === 'movie' ? 'movie' : a.format ? 'tv' : undefined,
  }));
}

export function voiceOf(release) {
  const names = (release.teams || []).map((t) => t && t.name).filter(Boolean).join(' & ') || 'Mikai';
  return release.kind === 'sub' && !/субтит/i.test(names) ? names + ' (субтитри)' : names;
}

// {voice, episode, url}[]: one ashdi /vod/<id> per release and whole episode (1.5 halves are skipped)
export function playerItems(result) {
  const out = [];
  for (const r of (result && result.releases) || []) {
    const voice = voiceOf(r);
    const seen = new Set();
    for (const e of r.episodes || []) {
      if (!Number.isInteger(e.number) || seen.has(e.number)) continue;
      const src = (e.sources || []).find((s) => s.provider === 'ashdi' && VOD.test(String(s.embedUrl || '').replace(/[?#].*$/, '')));
      if (!src) continue;
      seen.add(e.number);
      out.push({ voice, episode: e.number, url: src.embedUrl.replace(/[?#].*$/, '') });
    }
  }
  return out;
}

async function vodStreams(ctx, url, voice) {
  return (await extractPlayer(ctx, url, { voice })).filter((s) => s.file);
}

export default {
  id: 'mikai',
  name: 'Mikai',
  site: SITE,
  hosts: ['api.mikai.me', 'ashdi.vip'],
  types: ['movie', 'tv'],
  animeOnly: true,

  async find(meta, ctx) {
    let cands = [];
    let byOriginal = null;
    for (const q of searchQueries(meta)) {
      const found = await search(ctx, q);
      if (q === meta.original_title && JAPANESE.test(q)) byOriginal = found;
      cands = cands.concat(found);
      if (pickBest(cands, meta, { minScore: 1 })) break;
    }
    // match the romaji/original title too
    let best = pickBest(
      cands.filter((c) => c.id).flatMap((c) => [c, c.alt ? { ...c, original_title: c.alt } : null].filter(Boolean)),
      meta,
      { minScore: 0.8 },
    );
    // Mikai keeps romaji, TMDB the Japanese script («ワンピース» vs «ONE PIECE»), and TMDB's Ukrainian
    // name may differ («ВАН ПІС (ЄДИНИЙ СКАРБ)» vs «Ван Піс»). Their search does match the Japanese
    // title, so trust its first hit for that query when the year and the kind agree.
    if (!best && byOriginal && meta.year) {
      best = byOriginal.find((c, i) => i === 0 && c.id && +c.year === +meta.year && c.type === meta.type) || null;
      if (best) ctx.log(`mikai: matched by original title «${meta.original_title}» → ${best.title}`);
    }
    if (!best) return null;
    const player = await api(ctx, `/anime/${best.id}/player`);
    if (player && player.licensed) {
      ctx.log('mikai: licensed in Ukraine, no sources');
      return null;
    }
    const items = playerItems(player);
    let streams = [];
    if (meta.type === 'movie') {
      // a film is one episode per release; several episodes mean a series
      if (new Set(items.map((x) => x.episode)).size > 1) return null;
      const got = await Promise.all(
        items.slice(0, 6).map((x) =>
          vodStreams(ctx, x.url, x.voice).catch((e) => {
            if (e && e.code === 'NEED_FETCH') throw e;
            return [];
          }),
        ),
      );
      streams = got.flat();
    } else {
      streams = items.map((x) => ({ voice: x.voice, season: 1, episode: x.episode, link: x.url + '#' + encodeURIComponent(x.voice) }));
    }
    if (!streams.length) return null;
    return { title: best.title, url: `${SITE}/anime/${best.id}-${best.slug || ''}`.replace(/-$/, ''), streams };
  },

  async resolve(link, ctx) {
    const [url, voice = ''] = link.split('#');
    return VOD.test(url) ? vodStreams(ctx, url, decodeURIComponent(voice) || 'Mikai') : [];
  },
};

// AnimeON (animeon.club) — Ukrainian anime catalogue with a public JSON API:
//   GET /api/anime?search=<q>                         -> results [{id, titleUa, titleEn, titleOriginal, slug}]
//   GET /api/anime/<slug>                             -> details (releaseDate, type, season)
//   GET /api/player/<animeId>/translations            -> [{translation:{id,name,isSub}, player:[{name,id}]}]
//   GET /api/player/<animeId>/episodes?take=1000&playerId=&translationId=  -> episodes [{id, episode}]
//   GET /api/player/<episodeId>/episode               -> {videoUrl} (ashdi /vod/<id> or moonanime iframe)
// Only Ashdi players are used (PlayerJS); Moon iframes need a browser session.
// Episodes are resolved lazily via resolve(link) so find() stays at a few requests.
import { pickBest, searchQueries } from '../core/match.js';
import { extractPlayer } from '../players/playerjs.js';

const SITE = 'https://animeon.club';
const API = SITE + '/api';
const kind = (t) => (t === 'movie' ? 'movie' : t ? 'tv' : undefined);

async function search(ctx, q) {
  const j = await ctx.json(`${API}/anime?search=${encodeURIComponent(q)}`, { referer: SITE + '/' });
  return (j.results || []).map((r) => ({
    id: r.id,
    slug: r.slug,
    title: r.titleUa,
    original_title: r.titleEn || r.titleOriginal,
    alt: r.titleOriginal,
    // Hikka slug carries the romaji/English name: "jujutsu-kaisen-3c90f8" -> "jujutsu kaisen"
    hikka: r.hikkaSlug ? String(r.hikkaSlug).replace(/-[0-9a-f]{6}$/, '').replace(/-/g, ' ') : undefined,
    year: r.releaseDate ? +String(r.releaseDate).slice(0, 4) : undefined,
    type: kind(r.type),
  }));
}

function voiceName(t) {
  const n = (t.translation && t.translation.name) || 'AnimeON';
  return t.translation && t.translation.isSub && !/субтит/i.test(n) ? n + ' (субтитри)' : n;
}

async function episodeStreams(ctx, epId, voice) {
  const j = await ctx.json(`${API}/player/${epId}/episode`, { referer: SITE + '/' });
  const url = j && j.videoUrl;
  if (!url || !/^https:\/\/ashdi\.vip\//.test(url)) return [];
  return (await extractPlayer(ctx, url.replace(/\?.*$/, ''), { referer: SITE + '/', voice })).filter((s) => s.file);
}

export default {
  id: 'animeon',
  name: 'AnimeON',
  site: SITE,
  hosts: ['animeon.club', 'ashdi.vip'],
  types: ['movie', 'tv'],
  animeOnly: true,

  async find(meta, ctx) {
    let cands = [];
    for (const q of searchQueries(meta)) {
      cands = cands.concat(await search(ctx, q));
      if (pickBest(cands, meta, { minScore: 1 })) break;
    }
    // match against the original (Japanese) title too
    const best = pickBest(
      cands.flatMap((c) =>
        [c, c.alt ? { ...c, original_title: c.alt } : null, c.hikka ? { ...c, original_title: c.hikka } : null].filter(Boolean),
      ),
      meta,
      { minScore: 0.8 },
    );
    if (!best) return null;
    const tr = await ctx.json(`${API}/player/${best.id}/translations`, { referer: SITE + '/' });
    const streams = [];
    for (const t of tr.translations || []) {
      const voice = voiceName(t);
      for (const p of t.player || []) {
        if (!/ashdi/i.test(p.name)) continue;
        const ep = await ctx.json(
          `${API}/player/${best.id}/episodes?take=1000&playerId=${p.id}&translationId=${t.translation.id}`,
          { referer: SITE + '/' },
        );
        const eps = ep.episodes || [];
        if (meta.type === 'movie' || eps.length === 1) {
          if (eps[0]) streams.push(...(await episodeStreams(ctx, eps[0].id, voice).catch(() => [])));
        } else {
          for (const e of eps) {
            streams.push({ voice, season: 1, episode: e.episode, link: `${API}/player/${e.id}/episode#${encodeURIComponent(voice)}` });
          }
        }
      }
    }
    if (!streams.length) return null;
    return { title: best.title, url: `${SITE}/anime/${best.slug}`, streams };
  },

  async resolve(link, ctx) {
    const m = link.match(/^https:\/\/animeon\.club\/api\/player\/(\d+)\/episode#(.*)$/);
    if (!m) return [];
    return episodeStreams(ctx, m[1], decodeURIComponent(m[2]));
  },
};

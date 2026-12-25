// UASerials (uaserials.my) — DLE site, Ukrainian series and films.
// The .my mirror embeds a plain hdvbua.pro PlayerJS iframe (one JSON playlist with
// seasons → voices → episodes). The uaserials.com mirror instead hides the player list in an
// AES-encrypted <player-control data-tag1> attribute, so we use the .my mirror.
// Older shows have one page per season ("Гра Престолів (Сезон 2)"); those usually share
// a single full-series embed, but when several distinct embeds exist we merge them.
import { pickBest, stripTags, norm } from '../core/match.js';
import { extractPlayer } from '../players/playerjs.js';

const SITE = 'https://uaserials.my';
const IFRAME_RE = /<iframe[^>]+data-src="(https:\/\/hdvbua\.pro\/embed\/[^"]+)"/g;

async function search(ctx, q) {
  const html = await ctx.get(`${SITE}/index.php?do=search&subaction=search&story=${encodeURIComponent(q)}`);
  const out = [];
  const re =
    /<a class="short-img[^"]*" href="([^"]+\.html)"[\s\S]*?class="th-title[^"]*"[^>]*>([\s\S]*?)<\/div>\s*(?:<div class="th-title-oname[^"]*"[^>]*>([\s\S]*?)<\/div>)?/g;
  let m;
  while ((m = re.exec(html))) {
    if (!m[1].startsWith(SITE + '/')) continue;
    out.push({ url: m[1], title: stripTags(m[2]), original_title: m[3] ? stripTags(m[3]) : undefined });
  }
  return out;
}

function pageInfo(html) {
  const y = html.match(/Рік:<\/span>\s*<a[^>]*>(\d{4})/);
  const t = (html.match(/<title>([^<]*)<\/title>/) || [])[1] || '';
  const embeds = [...new Set([...html.matchAll(IFRAME_RE)].map((m) => m[1]))];
  return {
    year: y ? +y[1] : undefined,
    type: /^\s*(Серіал|Мультсеріал|Аніме-серіал|Аніме серіал)/i.test(t) || /\d+\s*сезон/i.test(t) ? 'tv' : 'movie',
    embeds,
  };
}

const playlist = (ctx, url) =>
  extractPlayer(ctx, url, { referer: SITE + '/', voice: 'UASerials' })
    .then((s) => s.filter((x) => x.file))
    .catch(() => []);

export default {
  id: 'uaserials',
  name: 'UASerials',
  site: SITE,
  types: ['movie', 'tv'],

  async find(meta, ctx) {
    const noYear = { ...meta, year: undefined };
    let cands = [];
    for (const q of [meta.title, meta.original_title].filter(Boolean)) {
      const found = await search(ctx, q);
      for (const c of found) if (!cands.some((x) => x.url === c.url)) cands.push(c);
      if (pickBest(cands, noYear, { minScore: 1 })) break;
    }
    // year/type are only on the page: check the best-titled candidates there
    const ranked = cands
      .map((c) => ({ ...c, s: pickBest([c], noYear, { minScore: 0.8 }) }))
      .filter((c) => c.s)
      .sort((a, b) => b.s.score - a.s.score)
      .slice(0, 6);
    if (!ranked.length) return null;
    const pages = await Promise.all(
      ranked.map((c) =>
        ctx
          .get(c.url)
          .then((html) => ({ ...c, ...pageInfo(html) }))
          .catch(() => null),
      ),
    );
    const ok = pages.filter(Boolean);
    const best = pickBest(ok, meta, { minScore: 0.8 });
    if (!best || !best.embeds.length) return null;

    if (meta.type !== 'tv') {
      const streams = await playlist(ctx, best.embeds[0]);
      return streams.length ? { title: best.title, url: best.url, streams } : null;
    }

    // series: merge every embed of pages that are the same show (same original title, season pages)
    const key = norm(best.original_title || best.title);
    const embeds = new Set(best.embeds);
    for (const p of ok) {
      if (p === best || p.type !== 'tv' || !p.year || (meta.year && p.year < meta.year - 1)) continue;
      if (norm(p.original_title || p.title) === key) p.embeds.forEach((e) => embeds.add(e));
    }
    const lists = await Promise.all([...embeds].map((e) => playlist(ctx, e)));
    const seen = new Set();
    const streams = [];
    for (const s of lists.flat()) {
      const k = `${s.voice}|${s.season}|${s.episode}`;
      if (seen.has(k)) continue;
      seen.add(k);
      streams.push(s);
    }
    streams.sort((a, b) => (a.season || 0) - (b.season || 0) || (a.episode || 0) - (b.episode || 0));
    return streams.length ? { title: best.title.replace(/\s*\(Сезон \d+\)/i, ''), url: best.url, streams } : null;
  },
};

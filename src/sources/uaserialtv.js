// UASerial (uaserial.tv) — custom site, Ukrainian series and films.
// Search: /search?query=… → cards with title, year and type (selection/serial|movie/year-YYYY).
// Pages: films are /movie-<slug>, series are /<slug>/season-N[-xx]; every page embeds a
// hdvbua.pro PlayerJS iframe (JSON playlist: seasons → voices → episodes). Season pages usually
// share one embed; when they don't, the distinct embeds are merged.
import { pickBest, stripTags } from '../core/match.js';
import { extractPlayer } from '../players/playerjs.js';

const SITE = 'https://uaserial.tv';
const IFRAME_RE = /<iframe[^>]+src="(https:\/\/hdvbua\.pro\/embed\/[^"]+)"/g;

async function search(ctx, q) {
  const html = await ctx.get(`${SITE}/search?query=${encodeURIComponent(q)}`);
  const out = [];
  for (const block of html.split('<div class="item">').slice(1)) {
    const m = block.match(/^\s*<a href="(\/[^"]+)" title="([^"]*)"/);
    if (!m) continue;
    const path = m[1];
    const y = block.match(/\/year-(\d{4})"/);
    out.push({
      url: SITE + path,
      title: stripTags(m[2]),
      year: y ? +y[1] : undefined,
      type: path.startsWith('/movie-') ? 'movie' : /\/season-/.test(path) ? 'tv' : undefined,
    });
  }
  return out;
}

const embedsOf = (html) => [...new Set([...html.matchAll(IFRAME_RE)].map((m) => m[1]))];

const playlist = (ctx, url) =>
  extractPlayer(ctx, url, { referer: SITE + '/', voice: 'UASerial' })
    .then((s) => s.filter((x) => x.file))
    .catch(() => []);

export default {
  id: 'uaserialtv',
  name: 'UASerial',
  site: SITE,
  types: ['movie', 'tv'],

  async find(meta, ctx) {
    let cands = [];
    let best = null;
    for (const q of [meta.title, meta.original_title].filter(Boolean)) {
      const found = await search(ctx, q);
      for (const c of found) if (!cands.some((x) => x.url === c.url)) cands.push(c);
      best = pickBest(cands, meta, { minScore: 0.8 });
      if (best && best.score >= 1) break;
    }
    if (!best) return null;
    const html = await ctx.get(best.url);
    const orig = (html.match(/<div class="original">([^<]*)<\/div>/) || [])[1];
    // the card has no original title: if both sides have one and they differ, reject
    if (orig && meta.original_title && best.score < 1 && pickBest([{ title: stripTags(orig) }], { ...meta, year: undefined }) == null)
      return null;
    let embeds = embedsOf(html);

    if (meta.type === 'tv') {
      const slug = new URL(best.url).pathname.split('/')[1];
      const seasonRe = new RegExp(`href="(/${slug}/season-[^"#]+)`, 'g');
      const links = [...new Set([...html.matchAll(seasonRe)].map((m) => SITE + m[1]))].filter((u) => u !== best.url);
      const more = await Promise.all(links.slice(0, 20).map((u) => ctx.get(u).catch(() => '')));
      embeds = [...new Set([...embeds, ...more.flatMap(embedsOf)])];
    }
    if (!embeds.length) return null;

    const lists = await Promise.all(embeds.map((e) => playlist(ctx, e)));
    const seen = new Set();
    const streams = [];
    for (const s of lists.flat()) {
      const k = `${s.voice}|${s.season}|${s.episode}`;
      if (seen.has(k)) continue;
      seen.add(k);
      streams.push(s);
    }
    streams.sort((a, b) => (a.season || 0) - (b.season || 0) || (a.episode || 0) - (b.episode || 0));
    return streams.length ? { title: best.title, url: best.url, streams } : null;
  },
};

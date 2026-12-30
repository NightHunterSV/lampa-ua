// UASerial (uaserial.tv) — custom site, Ukrainian series and films.
// Search: /search?query=… → cards with title, year and type (selection/serial|movie/year-YYYY).
// Pages: films are /movie-<slug>, series are /<slug>/season-N[-xx]; every page embeds a
// hdvbua.pro PlayerJS iframe (JSON playlist: seasons → voices → episodes). Season pages usually
// share one embed; when they don't, the distinct embeds are merged.
import { pickBest, titleScore, titleLike, stripTags, yearOk, searchQueries } from '../core/match.js';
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

async function load(best, meta, ctx) {
  const html = await ctx.get(best.url);
  const orig = (html.match(/<div class="original">([^<]*)<\/div>/) || [])[1];
  // cards have no original title: verify it on the page. A card whose own title and year matched
  // may have the original title with a subtitle («Death Note: Desu nôto» for «Death Note»). When
  // the year could not be checked (series card) or the card was taken on trust (viaOrig), the
  // whole original title must match.
  if (orig && meta.original_title) {
    const o = stripTags(orig);
    const checked = best.year && !best.viaOrig;
    if (!(titleScore(o, meta) >= 1 || (checked && titleLike(o, meta)))) return null;
  } else if (best.viaOrig) return null;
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
}

export default {
  id: 'uaserialtv',
  name: 'UASerial',
  site: SITE,
  types: ['movie', 'tv'],

  async find(meta, ctx) {
    let cands = [];
    const byOrig = [];
    for (const q of searchQueries(meta)) {
      const found = await search(ctx, q);
      if (q === meta.original_title && q !== meta.title) byOrig.push(...found.slice(0, 3));
      for (const c of found) {
        if (cands.some((x) => x.url === c.url)) continue;
        // series cards show the year of the linked (often latest) season, not the premiere year
        if (c.type === 'tv' && c.year && meta.year && c.year > meta.year) c.year = undefined;
        cands.push(c);
      }
      const best = pickBest(cands, meta, { minScore: 0.8 });
      if (best && best.score >= 1) break;
    }
    const ranked = cands
      .map((c) => pickBest([c], meta, { minScore: 0.8 }))
      .filter(Boolean)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
    // a series card may carry the number of its latest season («Магічна битва 3»): take it without
    // the number, on trust, and let the original title on its page decide
    for (const c of cands) {
      if (meta.type !== 'tv' || c.type !== 'tv' || ranked.some((r) => r.url === c.url)) continue;
      const bare = c.title.replace(/\s+\d{1,2}$/, '');
      const b = bare !== c.title && pickBest([{ ...c, title: bare }], meta, { minScore: 0.8 });
      if (b) ranked.push({ ...b, title: c.title, viaOrig: true });
    }
    // the site's Ukrainian title may differ from TMDB's ("Розрив" vs "Відділ"): try the top hits of
    // the original-title search, verified by the original title on their page
    for (const c of byOrig) {
      if (ranked.some((r) => r.url === c.url) || (c.type && c.type !== meta.type)) continue;
      const year = c.type === 'tv' && c.year > meta.year ? undefined : c.year;
      // a film found only by its original title needs its year: namesakes differ by nothing else
      if (meta.type === 'movie' && meta.year && !year) continue;
      if (yearOk(year, meta.year)) ranked.push({ ...c, year, viaOrig: true });
    }
    for (const c of ranked) {
      const r = await load(c, meta, ctx);
      if (r) return r;
    }
    return null;
  },
};

// Eneyida (eneyida.tv) — DLE site. Search results carry title, year and original
// title. Each page embeds a hdvbua.pro PlayerJS iframe: /vid/<id> for films
// (single m3u8) and /embed/<id> for series (JSON playlist: season > voice > episode).
import { pickBest, stripTags } from '../core/match.js';
import { extractPlayer } from '../players/playerjs.js';

const SITE = 'https://eneyida.tv';

async function search(ctx, q) {
  const html = await ctx.get(`${SITE}/index.php?do=search&subaction=search&story=${encodeURIComponent(q)}`);
  const out = [];
  const re =
    /<a class="short_title"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<div class="short_subtitle">([\s\S]*?)<\/div>/g;
  let m;
  while ((m = re.exec(html))) {
    const sub = stripTags(m[3]);
    const ym = sub.match(/\b(19|20)\d{2}\b/);
    const orig = sub.split(/\s*(?:•|&bull;)\s*/).slice(1).join(' ').trim();
    out.push({
      url: m[1],
      title: stripTags(m[2]),
      original_title: orig || undefined,
      year: ym ? +ym[0] : undefined,
    });
  }
  return out;
}

function players(html) {
  // first iframe in the player box; the second one is the trailer (?tr=1)
  const list = [];
  for (const m of html.matchAll(/<iframe[^>]+src=["']((?:https?:)?\/\/[^"']+)["']/gi)) {
    if (/[?&]tr=1/.test(m[1]) || /youtube/.test(m[1])) continue;
    // /embd/<id> is a dead player (404); "fixing" it to /embed/<id> opens an unrelated title
    if (/\/embd\//.test(m[1])) continue;
    if (!list.includes(m[1])) list.push(m[1]);
  }
  return list;
}

export default {
  id: 'eneyida',
  name: 'Eneyida',
  site: SITE,
  hosts: ["eneyida.tv", "hdvbua.pro"],
  types: ['movie', 'tv'],

  async find(meta, ctx) {
    let cands = [];
    for (const q of [meta.title, meta.original_title].filter(Boolean)) {
      cands = cands.concat(await search(ctx, q));
      if (pickBest(cands, meta, { minScore: 1 })) break;
    }
    const seen = new Set();
    const ranked = cands
      .filter((c) => !seen.has(c.url) && seen.add(c.url))
      .map((c) => ({ c, b: pickBest([c], meta, { minScore: 0.8 }) }))
      .filter((x) => x.b)
      .sort((a, b) => b.b.score - a.b.score)
      .slice(0, 3);
    for (const { c } of ranked) {
      const html = await ctx.get(c.url);
      const ifr = players(html);
      if (!ifr.length) continue;
      const streams = (await extractPlayer(ctx, ifr[0], { referer: SITE + '/', voice: 'Eneyida' })).filter(
        (s) => s.file,
      );
      // a series playlist has seasons/episodes; a film is a single file (or voices)
      const series = streams.some((s) => s.season || s.episode);
      if (meta.type === 'tv' ? !series : series) continue;
      if (streams.length) return { title: c.title, url: c.url, streams };
    }
    return null;
  },
};

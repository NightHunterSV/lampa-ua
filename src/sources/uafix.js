// UAFlix (uafix.net) — DLE site, films have a zetvideo/ashdi iframe on the page,
// series have one page per episode (resolved lazily via resolve()).
import { pickBest, stripTags, searchQueries } from '../core/match.js';
import { extractPlayer } from '../players/playerjs.js';

const SITE = 'https://uafix.net';
const PLAYER_RE = /<iframe[^>]+src=["']((?:https?:)?\/\/(?!www\.youtube)[^"']+)["']/gi;

async function search(ctx, q) {
  const html = await ctx.get(`${SITE}/index.php?do=search&subaction=search&story=${encodeURIComponent(q)}`);
  const out = [];
  const re = /<a class="sres-wrap[^"]*" href="([^"]+)">[\s\S]*?<h2>([\s\S]*?)<\/h2>/g;
  let m;
  while ((m = re.exec(html))) {
    const url = m[1];
    out.push({ url, title: stripTags(m[2]), type: url.includes('/serials/') || url.includes('/cartoons-series/') ? 'tv' : 'movie' });
  }
  return out;
}

function pageYear(html) {
  const m = html.match(/class="year">\s*(\d{4})/);
  return m ? +m[1] : undefined;
}

function players(html) {
  const list = [];
  let m;
  PLAYER_RE.lastIndex = 0;
  while ((m = PLAYER_RE.exec(html))) if (!list.includes(m[1])) list.push(m[1]);
  return list;
}

async function episodes(ctx, pageUrl, html) {
  const seasonLinks = [...new Set([...html.matchAll(/href="([^"]*\/sezon-(\d+)\/)"/g)].map((m) => m[1]))];
  const pages = [html];
  if (seasonLinks.length > 1) {
    const extra = await Promise.all(
      seasonLinks.map((l) => ctx.get(l.startsWith('http') ? l : SITE + l).catch(() => '')),
    );
    pages.push(...extra);
  }
  const seen = new Map();
  for (const p of pages) {
    for (const m of p.matchAll(/href="((?:https:\/\/uafix\.net)?\/[^"]+\/season-(\d+)-episode-(\d+)\/)"/g)) {
      const link = m[1].startsWith('http') ? m[1] : SITE + m[1];
      const key = `${+m[2]}x${+m[3]}`;
      if (!seen.has(key)) seen.set(key, { voice: 'UAFlix', season: +m[2], episode: +m[3], title: `Серія ${+m[3]}`, link });
    }
  }
  return [...seen.values()].sort((a, b) => a.season - b.season || a.episode - b.episode);
}

export default {
  id: 'uafix',
  name: 'UAFlix',
  site: SITE,
  hosts: ["uafix.net", "zetvideo.net"],
  types: ['movie', 'tv'],

  async find(meta, ctx) {
    let cands = [];
    for (const q of searchQueries(meta)) {
      cands = cands.concat(await search(ctx, q));
      if (pickBest(cands, { ...meta, year: undefined }, { minScore: 1 })) break;
    }
    // year is not in search results: verify top candidates on their pages
    const ranked = cands
      .map((c) => ({ ...c, s: pickBest([c], { ...meta, year: undefined }, { minScore: 0.8 }) }))
      .filter((c) => c.s)
      .sort((a, b) => b.s.score - a.s.score)
      .slice(0, 3);
    for (const c of ranked) {
      let html;
      try {
        html = await ctx.get(c.url);
      } catch (e) {
        // some pages are for registered users only (HTTP 403 "Гості не мають доступу"; the viewer
        // can sign in from the plugin settings) or failed to load on the device: skip them
        if ((e.code === 'BLOCKED' && !e.challenge) || /device could not load/.test(e.message)) continue;
        throw e;
      }
      const year = pageYear(html);
      const best = pickBest([{ ...c, year }], meta, { minScore: 0.8 });
      if (!best) continue;
      if (meta.type === 'tv') {
        let streams = await episodes(ctx, c.url, html);
        if (!streams.length) {
          // older series: one zetvideo "serial" iframe with a full season/voice playlist
          const ifr = players(html);
          if (ifr.length) {
            streams = (await extractPlayer(ctx, ifr[0], { referer: SITE + '/', voice: 'UAFlix' })).filter(
              (s) => s.file && s.season,
            );
          }
        }
        if (streams.length) return { title: c.title, url: c.url, streams };
        continue;
      }
      const ifr = players(html);
      if (!ifr.length) continue;
      const streams = (await extractPlayer(ctx, ifr[0], { referer: SITE + '/', voice: 'UAFlix' })).filter((s) => s.file);
      if (streams.length) return { title: c.title, url: c.url, streams };
    }
    return null;
  },

  async resolve(link, ctx) {
    if (!link.startsWith(SITE)) throw new Error('bad link');
    const html = await ctx.get(link);
    const ifr = players(html);
    if (!ifr.length) return [];
    return (await extractPlayer(ctx, ifr[0], { referer: SITE + '/', voice: 'UAFlix' })).filter((s) => s.file);
  },
};

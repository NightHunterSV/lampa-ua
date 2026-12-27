// Generic DataLife Engine (DLE) site source. Many Ukrainian sites run DLE with the same
// search (do=search) and pages that embed a PlayerJS iframe (ashdi / hdvbua / zetvideo).
// Templates differ, so we read search results loosely (links to /<id>-slug.html) and
// verify each candidate on its own page: title, original title, year, player iframe.
import { pickBest, stripTags, decodeEntities, searchQueries } from '../core/match.js';
import { extractPlayer, flattenPlaylist } from '../players/playerjs.js';

function abs(site, u) {
  if (!u) return u;
  if (u.startsWith('//')) return 'https:' + u;
  if (u.startsWith('/')) return site + u;
  return u;
}

// links to item pages in the search results area
export function searchLinks(site, html, max) {
  const host = site.replace(/^https?:\/\//, '').replace(/^www\./, '');
  // results come after the search form; nav menus / "random" links come before it
  let start = Math.max(html.indexOf('berrors'), html.indexOf('dofullsearch'), html.indexOf('search-page'));
  if (start < 0) start = 0;
  const part = html.slice(start);
  const re = new RegExp(`href=["']((?:https?://(?:www\\.)?${host.replace(/\./g, '\\.')})?/(?:[a-z0-9_-]+/)*\\d+-[^"'#?]+\\.html)["']`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(part)) && out.length < max) {
    const u = abs(site, m[1]);
    if (!out.includes(u)) out.push(u);
  }
  return out;
}

export function pageInfo(html) {
  const h1Raw = (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1];
  const h1Text = h1Raw ? stripTags(h1Raw) : '';
  let title = h1Text.replace(/\s*(дивитись|дивитися|онлайн|смотреть)[\s\S]*$/i, '').trim();
  title = title.replace(/\s*\((?:19|20)\d\d\)\s*$/, '');
  const og = (html.match(/<meta property="og:title" content="([^"]+)"/i) || [])[1];
  if (!title && og) title = decodeEntities(og).split(/\s*[|»(]/)[0].trim();
  let orig =
    (html.match(/class="[^"]*(?:foriginal|original[-_]?title|orig[-_]?title|original[-_]?name|infocontent|original)[^"]*"[^>]*>([\s\S]*?)<\//i) ||
      [])[1] || '';
  orig = stripTags(orig).replace(/^(оригінальна назва|original)\s*:?\s*/i, '');
  // prefer the title's own year over nav/menu links (e.g. /year/2026/, /films-2027/)
  const h1Year = (h1Text.match(/\((19\d\d|20\d\d)\)\s*$/) || [])[1];
  const ym =
    (h1Year && [null, h1Year]) ||
    html.match(/(?:Рік|Год|Year)\s*:[^<]{0,20}<\/?[^>]*>\s*(?:<[^>]+>\s*)*(19\d\d|20\d\d)/i) ||
    html.match(/(?:Рік|Год|Year)\s*:[^0-9]{0,40}(19\d\d|20\d\d)/i);
  let year = ym ? +ym[1] : undefined;
  // JSON-LD (some templates): name / alternateName / dateCreated
  const ld = (html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/i) || [])[1];
  if (ld) {
    const n = (ld.match(/"(?:Movie|TVSeries)"[\s\S]{0,400}?"name":"([^"]+)"/) || [])[1];
    const alt = (ld.match(/"(?:alternateName|alternativeHeadline)":"([^"]+)"/) || [])[1];
    const dc = (ld.match(/"(?:copyrightYear|dateCreated|datePublished)":"?(\d{4})/) || [])[1];
    if (!title && n) title = decodeEntities(n);
    if (!orig && alt) orig = decodeEntities(alt);
    if (!year && dc) year = +dc;
  }
  if (!year) {
    const loose =
      html.match(/(?:Рік|Год)[^<]{0,20}<\/?[^>]*>\s*(?:<[^>]+>\s*)*(19\d\d|20\d\d)/i) ||
      html.match(/(?:Рік|Год)[^0-9]{0,40}(19\d\d|20\d\d)/i);
    if (loose) year = +loose[1];
  }
  if (!year) {
    const b = html.match(/badge-danger[^>]*>\s*(19\d\d|20\d\d)\s*</);
    if (b) year = +b[1];
  }
  if (!year) {
    const u = html.match(/\/(?:year|xfsearch\/year|films-|serials-)\/?(19\d\d|20\d\d)\b/);
    if (u) year = +u[1];
  }
  return { title, original_title: orig || undefined, year };
}

const PLAYER_HOSTS = /ashdi\.vip|hdvbua\.pro|zetvideo\.net/;

export function playerIframes(html) {
  const list = [];
  // <iframe src>, or a custom player block with data-player-url / data-player-backup-url
  const re = /(?:<iframe[^>]+?(?:data-src|src)|data-player-(?:backup-)?url)=["']((?:https?:)?\/\/[^"']+)["']/gi;
  for (const m of html.matchAll(re)) {
    const u = m[1].startsWith('//') ? 'https:' + m[1] : m[1];
    if (!PLAYER_HOSTS.test(u) || /[?&]tr=1/.test(u) || /\/embd\//.test(u)) continue;
    if (!list.includes(u)) list.push(u);
  }
  return list;
}

// cfg: { id, name, site, hosts, types, animeOnly, searchPost, searchPath, voice, noReferer }
export function dleSource(cfg) {
  const site = cfg.site;
  async function search(ctx, q) {
    const html = cfg.searchPost
      ? await ctx.post(`${site}${cfg.searchPath || '/index.php?do=search'}`, { do: 'search', subaction: 'search', story: q })
      : await ctx.get(`${site}/index.php?do=search&subaction=search&story=${encodeURIComponent(q)}`);
    return searchLinks(site, html, 8);
  }

  return {
    id: cfg.id,
    name: cfg.name,
    site,
    hosts: cfg.hosts,
    types: cfg.types || ['movie', 'tv'],
    animeOnly: !!cfg.animeOnly,

    async find(meta, ctx) {
      const tried = new Set();
      const queries = searchQueries(meta, 1);
      for (const q of queries) {
        const links = (await search(ctx, q)).filter((u) => !tried.has(u)).slice(0, 4);
        const pages = [];
        for (const u of links) {
          tried.add(u);
          const html = await ctx.get(u);
          const info = pageInfo(html);
          pages.push({ ...info, url: u, html });
        }
        const ranked = pages
          // series pages often show the year of the latest season
          .map((p) => ({ p, b: pickBest([meta.type === 'tv' && p.year > meta.year ? { ...p, year: undefined } : p], meta, { minScore: 0.8 }) }))
          .filter((x) => x.b)
          .sort((a, b) => b.b.score - a.b.score);
        for (const { p } of ranked) {
          const ifr = playerIframes(p.html);
          // several players on a page are usually different voices (dub / subtitles)
          let streams = [];
          for (const u of ifr.slice(0, 4)) {
            const label = decodeURIComponent((u.match(/[?&]transl=([^&]+)/) || [])[1] || '').replace(/\+/g, ' ').trim();
            const got = await extractPlayer(ctx, u, { referer: cfg.noReferer ? undefined : site + '/', voice: label || cfg.voice || cfg.name }).catch((e) => {
              if (e && e.code === 'NEED_FETCH') throw e;
              return [];
            });
            streams = streams.concat(got.filter((s) => s.file));
          }
          // inline PlayerJS playlist on the page itself: const playlist = [{title: voice, folder: [...]}]
          if (!streams.length) {
            const pl = p.html.match(/(?:const|var|let)\s+playlist\s*=\s*(\[[\s\S]*?\]);/);
            if (pl) {
              try {
                streams = flattenPlaylist(JSON.parse(pl[1]), cfg.voice || cfg.name).filter((x) => x.file && !/sponsor/i.test(x.file));
              } catch (e) {}
            }
          }
          if (meta.type === 'tv') for (const x of streams) if (x.episode && !x.season) x.season = 1;
          const series = streams.some((s) => s.season || s.episode);
          if (!streams.length || (meta.type === 'tv' ? !series : series)) continue;
          return { title: p.title, url: p.url, streams };
        }
      }
      return null;
    },
  };
}

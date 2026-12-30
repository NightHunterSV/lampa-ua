// AniTube (anitube.in.ua) — DLE anime site. Search and item pages load normally,
// but the episode list is an ajax call the site only answers from its own page:
//   GET /engine/ajax/playlists.php?news_id=<id>&xfield=playlist&user_hash=<hash>
// answers 403 without the page's Referer and X-Requested-With: XMLHttpRequest
// (see RESEARCH.md §1). So the playlists request is made with the item page as
// Referer and that header — on the server directly, and via the device relay
// (relayHeaders below: Referer only where a device can set it: Android native or a
// TV with the LAN proxy; X-Requested-With also via XHR on TVs).
// The answer is {"success":true,"response":"<html>"}: a tree of labels
// (<li data-id="0_0_1">) and players (<li data-file="https://ashdi.vip/vod/1"
// data-id="0_0_1_0">3 серія</li>). Only ashdi players are used; episodes are
// resolved lazily via resolve(link), so find() stays at a few requests.
import { pickBest, searchQueries, decodeEntities, stripTags } from '../core/match.js';
import { pageInfo, searchLinks, playerIframes } from './dle.js';
import { extractPlayer, flattenPlaylist, parsePlayerHtml } from '../players/playerjs.js';

const SITE = 'https://anitube.in.ua';
const XHR = { 'X-Requested-With': 'XMLHttpRequest' };

function newsIdOf(html, url) {
  const fromUrl = (url.match(/\/(\d+)-[^/]+\.html/) || [])[1];
  const fromAjax = (html.match(/playlists\.php\?[^"'\s]*[?&]news_id=(\d+)/) || [])[1];
  const fromField = (html.match(/(?:name|id)=["'](?:news_id|newsid)["'][^>]*value=["'](\d+)["']/i) || [])[1];
  return fromAjax || fromField || fromUrl;
}

export function userHashOf(html) {
  return (
    // DLE stores the ajax token as dle_login_hash (the guest hash for anonymous
    // visitors); playlists.php wants it as user_hash. This is the reliable source.
    (html.match(/dle_login_hash\s*=\s*['"]([a-f0-9]{16,})['"]/i) || [])[1] ||
    (html.match(/user_hash["']?\s*[:=]\s*["']([A-Za-z0-9_-]+)["']/) || [])[1] ||
    (html.match(/name=["']user_hash["'][^>]*value=["']([^"']+)["']/i) || [])[1] ||
    (html.match(/[?&]user_hash=([A-Za-z0-9_-]+)/) || [])[1] ||
    ''
  );
}

function playlistsUrl(html, url) {
  const id = newsIdOf(html, url);
  if (!id) return null;
  const hash = userHashOf(html);
  return `${SITE}/engine/ajax/playlists.php?news_id=${id}&xfield=playlist${hash ? '&user_hash=' + encodeURIComponent(hash) : ''}`;
}

// DLE answers do=search with the results page only when the pager params are present; with
// just story= it returns the empty search shell (no results). Keep them, or search breaks.
export function searchUrl(q) {
  return `${SITE}/index.php?do=search&subaction=search&search_start=0&full_search=0&result_from=1&story=${encodeURIComponent(q)}`;
}

const VOD = /^https:\/\/ashdi\.vip\/vod\/\d+$/;

// {voice, episode, url}[] from the playlists tree; one ashdi player per voice and episode.
export function playlistItems(html) {
  const labels = {};
  for (const m of html.matchAll(/<li\s+data-id="([\d_]+)"[^>]*>([\s\S]*?)<\/li>/g)) labels[m[1]] = stripTags(m[2]);
  const out = [];
  const seen = new Set();
  for (const m of html.matchAll(/<li\s+data-file="([^"]+)"\s+data-id="([\d_]+)"[^>]*>([\s\S]*?)<\/li>/g)) {
    const url = decodeEntities(m[1]).replace(/^\/\//, 'https://').replace(/[?#].*$/, '');
    if (!VOD.test(url)) continue;
    // labels on the way to the player: «ОЗВУЧЕННЯ» > «НЛО» > «ПЛЕЄР ASHDI»
    const ids = m[2].split('_');
    const path = ids.map((_, i) => labels[ids.slice(0, i + 1).join('_')]).filter(Boolean);
    const isSub = path.some((l) => /субтит/i.test(l));
    const names = path.filter((l) => !/^(плеєр|озвучення|озвучка|субтитри)/i.test(l));
    const voice = (names.join(' · ') || 'AniTube') + (isSub ? ' (субтитри)' : '');
    const label = stripTags(m[3]);
    const ep = (label.match(/(\d+)\s*(?:-?[аa]\s*)?сері/i) || label.match(/сері[яїю]\s*(\d+)/i) || label.match(/^(\d+)$/) || [])[1];
    const key = voice + '|' + (ep || label);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ voice, episode: ep ? +ep : undefined, url });
  }
  return out;
}

async function vodStreams(ctx, url, voice) {
  return (await extractPlayer(ctx, url, { referer: SITE + '/', voice })).filter((s) => s.file);
}

async function streamsFromTree(ctx, html, type) {
  const items = playlistItems(html);
  if (type === 'tv') {
    return items.filter((x) => x.episode).map((x) => ({ voice: x.voice, episode: x.episode, link: x.url + '#' + encodeURIComponent(x.voice) }));
  }
  // several episodes: a series, not this film
  if (new Set(items.map((x) => x.episode || 1)).size > 1) return [];
  const got = await Promise.all(
    items.slice(0, 6).map((x) =>
      vodStreams(ctx, x.url, x.voice).catch((e) => {
        if (e && e.code === 'NEED_FETCH') throw e;
        return [];
      }),
    ),
  );
  return got.flat();
}

// Other shapes, kept as a fallback: the playlists answer is not one fixed shape: JSON playlist, HTML with player
// iframes, inline PlayerJS playlist, or plain stream URLs. Handle each, in order.
export async function streamsFromPlaylists(ctx, text, pageUrl, type = 'movie') {
  const trimmed = String(text || '').trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const j = JSON.parse(trimmed);
      const list = Array.isArray(j) ? j : j.playlist || j.data || j.result || j.items;
      if (Array.isArray(list)) {
        if (list.length && typeof list[0] === 'string') return list.filter((u) => /\.m3u8(\?|$)/.test(u)).map((file) => ({ voice: 'AniTube', file }));
        const flat = flattenPlaylist(list, 'AniTube').filter((s) => s.file);
        if (flat.length) return flat;
      }
      const html = j && [j.response, j.html].find((x) => typeof x === 'string');
      if (html && /<li\s+data-file=/.test(html)) return await streamsFromTree(ctx, html, type);
      if (html) return await streamsFromPlaylists(ctx, html, pageUrl, type);
    } catch (e) {
      if (e && e.code === 'NEED_FETCH') throw e;
    }
  }
  const iframes = playerIframes(trimmed);
  if (iframes.length) {
    const out = [];
    for (const u of iframes.slice(0, 4)) {
      const label = decodeURIComponent((u.match(/[?&]transl=([^&]+)/) || [])[1] || '').replace(/\+/g, ' ').trim();
      const got = await extractPlayer(ctx, u, { referer: SITE + '/', voice: label || 'AniTube' }).catch((e) => {
        if (e && e.code === 'NEED_FETCH') throw e;
        return [];
      });
      out.push(...got.filter((s) => s.file));
    }
    if (out.length) return out;
  }
  const pl = trimmed.match(/(?:const|var|let)\s+playlist\s*=\s*(\[[\s\S]*?\]);/);
  if (pl) {
    try {
      const flat = flattenPlaylist(JSON.parse(pl[1]), 'AniTube').filter((s) => s.file && !/sponsor/i.test(s.file));
      if (flat.length) return flat;
    } catch {}
  }
  const direct = [...trimmed.matchAll(/https?:\/\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?/g)].map((m) => m[0]);
  if (direct.length) return [...new Set(direct)].map((file) => ({ voice: 'AniTube', file }));
  // a PlayerJS page returned whole (file: "..." inside)
  return parsePlayerHtml(trimmed, { voice: 'AniTube' }).filter((s) => s.file);
}

export default {
  id: 'anitube',
  name: 'AniTube',
  site: SITE,
  hosts: ['anitube.in.ua', 'ashdi.vip'],
  types: ['movie', 'tv'],
  animeOnly: true,
  // device relay may send these two headers for this host only (see http.js)
  relayHeaders: ['Referer', 'X-Requested-With'],

  async find(meta, ctx) {
    const tried = new Set();
    for (const q of searchQueries(meta, 1)) {
      const html = await ctx.get(searchUrl(q));
      const links = searchLinks(SITE, html, 8).filter((u) => !tried.has(u)).slice(0, 4);
      const ranked = [];
      for (const u of links) {
        tried.add(u);
        const html = await ctx.get(u);
        const p = { ...pageInfo(html), url: u, html };
        // series pages often show the year of the latest season
        const b = pickBest([meta.type === 'tv' && p.year > meta.year ? { ...p, year: undefined } : p], meta, { minScore: 0.8 });
        if (b) ranked.push({ p, b });
        // exact title: spare the site (and the device relay) the other pages
        if (b && b.score >= 1) break;
      }
      ranked.sort((a, b) => b.b.score - a.b.score);
      for (const { p } of ranked) {
        const url = playlistsUrl(p.html, p.url);
        if (!url) continue;
        let streams;
        try {
          // the one request that must look like it came from the item page
          const text = await ctx.get(url, { referer: p.url, headers: XHR });
          streams = await streamsFromPlaylists(ctx, text, p.url, meta.type);
        } catch (e) {
          if (e && e.code === 'NEED_FETCH') throw e;
          ctx.log('anitube playlists failed: ' + e.message);
          continue;
        }
        // each season has its own page: «Назва 2 сезон»
        const sn = p.title.match(/(\d+)\s*сезон|сезон\s*(\d+)/i);
        if (meta.type === 'tv') for (const x of streams) if (x.episode && !x.season) x.season = sn ? +(sn[1] || sn[2]) : 1;
        const series = streams.some((s) => s.season || s.episode);
        if (!streams.length || (meta.type === 'tv' ? !series : series)) continue;
        return { title: p.title, url: p.url, streams };
      }
    }
    return null;
  },

  async resolve(link, ctx) {
    const [url, voice = ''] = link.split('#');
    return VOD.test(url) ? vodStreams(ctx, url, decodeURIComponent(voice) || 'AniTube') : [];
  },
};

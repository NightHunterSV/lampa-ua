// YouTube — only the official channels of Ukrainian studios and TV channels, and only as the
// last resort: `fallback: true` makes the plugin ask it when no other source found anything.
// Search goes through the public results page (no API key), with our own User-Agent; only
// videos and playlists from the channels below count, never re-uploads by others.
// Lampa's player plays youtube.com/watch links itself (its built-in YouTube player).
import { norm, cleanTitle } from '../core/match.js';
import { CLIENT_UA } from '../core/client.js';

const SITE = 'https://www.youtube.com';
// Google answers a burst of searches from one IP with its «unusual traffic» check: a redirect to
// google.com/sorry, reported as BLOCKED (never solved). So few requests per title: a movie is one
// search, a series a playlist search (+ one more search when the playlists gave too little).
const OPTS = { headers: { 'User-Agent': CLIENT_UA, 'Accept-Language': 'uk' }, redirect: 'manual' };
// search filters (YouTube's `sp` values): playlists only
const PLAYLISTS = 'EgIQAw%3D%3D';

// channel id -> name shown in Lampa. Rights holders only: studios, TV channels, licensed catalogues.
export const CHANNELS = {
  UCxh_TkSralaVxmsLNYCXeoQ: 'Одеська кіностудія',
  'UCp4Rh_-n3NN-hrAMbNU8Cwg': 'Film-OK (Одеська кіностудія)',
  UCEnrVkHgwvoVlkcQmBKR2_Q: 'Довженко-Центр',
  UCxkn4UQoPLgzcpDsJhUdXAg: 'УкрАніма',
  'UCkuTggETs84-JTFuTTZe-Zw': 'Ukrainian animation',
  UCrb7XNZEwPheovXjgbkH5vg: 'СТБ',
  UCN1tlELysIAlqHKV8k8QX9g: 'СТБ. Серіал',
  UCWSOthYP21QwEW0fI7vnzeA: 'Українське кіно',
  'UCAptZHV2-xkB4GJGgSKRsHQ': 'Новий канал',
  UCa85JIfBxZgcrsd8Ar7Z9nw: 'ICTV',
  UCIvK29pbSwtcyTzutaxu6IA: 'Серіали ICTV',
  'UCVEaAWKfv7fE1c-ZuBs7TKQ': '1+1',
  UCfjRIKGwl6x6rTJq1M5imbw: 'Серіали 1+1',
  UCzBdhZzaL63vQ6FdGFRvtcA: 'ТЕТ',
  'UCg6Lri9Yvul9sTEis7GwL-g': 'ПЛЮСПЛЮС',
  UCUJSQbdfrYae6DpP7l4HVwA: 'Малятко ТВ',
  'UCbNaKxi1j-Q5jWZDpJZp56g': 'Ukraїner',
};

// not the film itself
const NOT_FILM = /трейлер|trailer|тизер|teaser|огляд|review|реакці|making|за лаштунками|інтерв|розбір|кінофакт|фрагмент|уривок|сцена|прем.?єр[аи] на|анонс|промо/i;
// Russian titles (older uploads with Russian audio)
const RUSSIAN = /[ыэъё]/i;
const RANGE = /\d+\s*[–—-]\s*\d+\s*сері|сері[їя]\s*\d+\s*[–—-]\s*\d+|(всі|усі)\s+серії|серії\s+підряд/i;

function text(t) {
  if (!t) return '';
  if (typeof t === 'string') return t;
  if (t.simpleText) return t.simpleText;
  if (t.content) return t.content;
  if (t.runs) return t.runs.map((r) => r.text || '').join('');
  return '';
}

function seconds(s) {
  const p = String(s || '').split(':').map(Number);
  if (!p.length || p.some((n) => !Number.isFinite(n))) return 0;
  return p.reduce((a, n) => a * 60 + n, 0);
}

// the page's ytInitialData: a JSON literal (desktop page) or a JS string of it with \xHH escapes
// (m.youtube.com, as Android devices get it)
export function initialData(html) {
  const at = html.indexOf('var ytInitialData = ');
  if (at < 0) return null;
  const from = at + 'var ytInitialData = '.length;
  try {
    if (html[from] === "'") {
      const end = html.indexOf("';", from + 1);
      if (end < 0) return null;
      // the JS string literal as a JSON one (\xHH -> \u00HH, \' -> '), read twice
      const literal = html.slice(from + 1, end).replace(/\\x([0-9a-fA-F]{2})/g, '\\u00$1').replace(/\\'/g, "'");
      return JSON.parse(JSON.parse('"' + literal + '"'));
    }
    const end = html.indexOf(';</script>', from);
    return end < 0 ? null : JSON.parse(html.slice(from, end));
  } catch (e) {
    return null;
  }
}

function walk(o, fn) {
  if (!o || typeof o !== 'object') return;
  if (Array.isArray(o)) {
    for (const x of o) walk(x, fn);
    return;
  }
  if (fn(o) === false) return;
  for (const k in o) walk(o[k], fn);
}

function browseId(runs) {
  for (const r of runs || []) {
    const id = r.navigationEndpoint?.browseEndpoint?.browseId || r.onTap?.innertubeCommand?.browseEndpoint?.browseId;
    if (id) return id;
  }
  return '';
}

// search results: videos {id, title, channel, length} and playlists {id, title, channel, count}
export function parseSearch(data) {
  const videos = [];
  const playlists = [];
  walk(data, (o) => {
    if (o.videoRenderer) {
      const v = o.videoRenderer;
      videos.push({ id: v.videoId, title: text(v.title), channel: browseId(v.ownerText?.runs), length: seconds(text(v.lengthText)) });
      return false;
    }
    if (o.lockupViewModel) {
      const l = o.lockupViewModel;
      const md = l.metadata?.lockupMetadataViewModel;
      const part = md?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0];
      const channel = part?.text?.commandRuns?.[0]?.onTap?.innertubeCommand?.browseEndpoint?.browseId || '';
      if (l.contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST') {
        const badge = JSON.stringify(l.contentImage || {}).match(/"text":"(\d+)\s/);
        // its first video: the playlist is read from that video's watch page
        const first = JSON.stringify(l).match(/"watchEndpoint":\{"videoId":"([\w-]{11})"/);
        playlists.push({ id: l.contentId, title: text(md?.title), channel, count: badge ? +badge[1] : 0, first: first ? first[1] : '' });
      }
      return false;
    }
  });
  return { videos, playlists };
}

// a watch page opened with &list=: the playlist panel {id, title, length}. (The playlist page
// itself sends visitors from EU addresses, Cloudflare's included, to the cookie consent page;
// the watch page does not.)
export function parsePanel(data) {
  const out = [];
  const seen = new Set();
  walk(data, (o) => {
    const v = o.playlistPanelVideoRenderer;
    if (!v) return;
    if (v.videoId && !seen.has(v.videoId)) {
      seen.add(v.videoId);
      out.push({ id: v.videoId, title: text(v.title), length: seconds(text(v.lengthText)) });
    }
    return false;
  });
  return out;
}

const words = (s) => ' ' + norm(cleanTitle(s)) + ' ';

// the video/playlist title names this title as a whole phrase (and, if it has a year, a close one)
export function namesTitle(title, meta) {
  const t = words(title);
  const wants = [meta.title, meta.original_title].filter(Boolean).map((w) => norm(cleanTitle(w))).filter(Boolean);
  if (!wants.some((w) => t.includes(' ' + w + ' '))) return false;
  const years = String(title).match(/(?:^|\D)(19\d\d|20\d\d)(?!\d)/g);
  if (years && meta.year) {
    // a series runs for years and its uploads name later ones («КРАЩІ СЕРІАЛИ 2022»)
    const near = (y) => (meta.type === 'tv' ? y >= +meta.year - 1 : Math.abs(y - +meta.year) <= 1);
    if (!years.some((y) => near(+y.replace(/\D/g, '')))) return false;
  }
  return true;
}

// «Спіймати Кайдаша 3 серія», «Лис Микита | 3 серія | Півень», «Сезон 2. Серія 5»
export function episodeOf(title) {
  const s = String(title);
  if (RANGE.test(s)) return null;
  const m = s.match(/(\d{1,3})\s*(?:-?\s*а\s*)?серія/i) || s.match(/серія\s*№?\s*(\d{1,3})(?!\s*[–—-]\s*\d)/i);
  if (!m) return null;
  const sm = s.match(/(\d{1,2})\s*сезон/i) || s.match(/сезон\s*(\d{1,2})/i);
  return { season: sm ? +sm[1] : 1, episode: +m[1] };
}

const watch = (id) => `${SITE}/watch?v=${id}`;

// parsed searches for a few minutes: a relayed lookup runs the source again for each round
const memo = new Map();

async function search(ctx, q, sp) {
  const url = `${SITE}/results?search_query=${encodeURIComponent(q)}${sp ? '&sp=' + sp : ''}`;
  const hit = memo.get(url);
  if (hit && Date.now() - hit.t < 10 * 60 * 1000) return hit.r;
  const data = initialData(await ctx.get(url, OPTS));
  if (!data) throw new Error('youtube: no results data');
  const r = parseSearch(data);
  memo.set(url, { t: Date.now(), r });
  if (memo.size > 200) memo.delete(memo.keys().next().value);
  return r;
}

async function findMovie(meta, ctx) {
  // one-word titles («Земля») match too much: the video title must carry the year as well
  const short = norm(cleanTitle(meta.title)).split(' ').length < 2;
  for (const q of [meta.year ? `${meta.title} ${meta.year}` : meta.title]) {
    const { videos } = await search(ctx, q);
    const seen = new Set();
    const hits = videos.filter((v) => {
      if (!CHANNELS[v.channel] || seen.has(v.id)) return false;
      if (v.length < 30 * 60 || NOT_FILM.test(v.title) || RUSSIAN.test(v.title) || episodeOf(v.title)) return false;
      if (short && !/(19|20)\d\d/.test(v.title)) return false;
      if (!namesTitle(v.title, meta)) return false;
      seen.add(v.id);
      return true;
    });
    if (hits.length) {
      ctx.log(`youtube: ${hits.map((h) => CHANNELS[h.channel] + ' ' + h.id).join(', ')}`);
      return {
        title: meta.title,
        url: watch(hits[0].id),
        streams: hits.slice(0, 4).map((h) => ({ voice: CHANNELS[h.channel], file: watch(h.id), title: h.title })),
      };
    }
  }
  return null;
}

// episodes {voice, season, episode, file, title} among videos, one per channel and episode
function episodes(videos, meta, voiceOf, seen) {
  const out = [];
  for (const v of videos) {
    // short ones are teasers («…серия. Смотри онлайн на …», 3 min)
    if (RUSSIAN.test(v.title) || (v.length && v.length < 4 * 60) || !namesTitle(v.title, meta)) continue;
    const ep = episodeOf(v.title);
    const voice = voiceOf(v);
    const key = voice + ':' + (ep && ep.season + ':' + ep.episode);
    if (!voice || !ep || seen.has(key)) continue;
    seen.add(key);
    out.push({ voice, season: ep.season, episode: ep.episode, file: watch(v.id), title: v.title });
  }
  return out;
}

// Whole playlists of the official channels, read from a watch page opened with &list=. Google
// answers watch pages from Cloudflare addresses with its bot check, so they are asked from
// m.youtube.com, a host in RELAY_HOSTS: TVs and Android load them from the home address (it
// redirects desktop browsers to www). Without a device the Worker's own try is just a redirect,
// and the series gets what the search found.
const PANEL = 'https://m.youtube.com/watch';

async function fromPlaylists(meta, ctx, seen) {
  const out = [];
  const { playlists } = await search(ctx, meta.title, PLAYLISTS);
  const picked = playlists.filter((p) => CHANNELS[p.channel] && p.first && p.count > 1 && namesTitle(p.title, meta)).slice(0, 2);
  // both at once, so a relayed lookup asks the device for both pages in one round
  const pages = await Promise.allSettled(picked.map((p) => ctx.get(`${PANEL}?v=${p.first}&list=${encodeURIComponent(p.id)}`, OPTS)));
  const need = pages.find((x) => x.status === 'rejected' && x.reason && x.reason.code === 'NEED_FETCH');
  if (need) throw need.reason;
  pages.forEach((x, i) => {
    if (x.status === 'rejected') return ctx.log(`youtube: playlist ${picked[i].id}: ${x.reason && x.reason.message}`);
    const data = initialData(x.value);
    if (data) out.push(...episodes(parsePanel(data), meta, () => CHANNELS[picked[i].channel], seen));
  });
  return out;
}

async function findSeries(meta, ctx) {
  const seen = new Set();
  let streams = [];
  try {
    streams = await fromPlaylists(meta, ctx, seen);
  } catch (e) {
    if (e.code === 'NEED_FETCH') throw e;
    ctx.log('youtube: playlists: ' + e.message);
  }
  if (streams.length < 3) {
    // single episode uploads: «Серіал Спіймати Кайдаша 3 серія», «Лис Микита | 3 серія | Півень»
    const { videos } = await search(ctx, `${meta.title} серія`);
    streams.push(...episodes(videos, meta, (v) => CHANNELS[v.channel], seen));
  }
  if (!streams.length) return null;
  streams.sort((a, b) => a.season - b.season || a.episode - b.episode);
  ctx.log(`youtube: ${streams.length} episodes, ${[...new Set(streams.map((s) => s.voice))].join(', ')}`);
  return { title: meta.title, url: streams[0].file, streams };
}

export default {
  id: 'youtube',
  name: 'YouTube (офіційні канали)',
  site: SITE,
  hosts: ['www.youtube.com'],
  types: ['movie', 'tv'],
  // asked only when no other source found the title
  fallback: true,
  async find(meta, ctx) {
    if (!meta.title) return null;
    return meta.type === 'tv' ? findSeries(meta, ctx) : findMovie(meta, ctx);
  },
};

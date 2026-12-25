// Collaps (api.datavex.ws embed) — a big video CDN used by many sites (e.g. KinoStrain).
// The embed page is looked up by IMDb id and carries plain HLS masters with several audio
// tracks (each tagged LANGUAGE="uk"/"ru"/"en") plus VTT subtitles. We only offer titles that
// have a Ukrainian track; the plugin switches the player to the Ukrainian track on start.
// Both the embed page and the CDN refuse Cloudflare IPs, and the CDN binds links to the
// User-Agent/IP that opened the embed, so the page is fetched by the device (relay; the
// embed answers CORS for any origin, so this works in a plain browser too).
import { decodeEntities } from '../core/match.js';

const EMBED = 'https://api.datavex.ws/embed';
const UA_TRACK = /укр|ukr|\bua\b/i;

// value of `key: <json>` in the page script, by bracket matching
function jsonAfter(src, key, from = 0) {
  const i = src.indexOf(key, from);
  if (i < 0) return null;
  let j = i + key.length;
  while (src[j] === ' ' || src[j] === ':' || src[j] === '\t') j++;
  const open = src[j];
  const close = open === '[' ? ']' : open === '{' ? '}' : null;
  if (!close) return null;
  let depth = 0;
  let inStr = false;
  for (let k = j; k < src.length; k++) {
    const c = src[k];
    if (inStr) {
      if (c === '\\') k++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) {
      try {
        return JSON.parse(src.slice(j, k + 1));
      } catch (e) {
        return null;
      }
    }
  }
  return null;
}

function uaVoices(audio) {
  const names = (audio && audio.names) || [];
  return names.filter((n) => UA_TRACK.test(n));
}

function subs(cc) {
  const list = (cc || []).filter((c) => !/рус|rus/i.test(c.name)).map((c) => ({ label: c.name, url: c.url, language: UA_TRACK.test(c.name) ? 'uk' : /eng/i.test(c.name) ? 'en' : undefined }));
  // Ukrainian first
  return list.sort((a, b) => (UA_TRACK.test(b.label) ? 1 : 0) - (UA_TRACK.test(a.label) ? 1 : 0));
}

function stream(src, extra) {
  const voices = uaVoices(src.audio);
  if (!voices.length || !src.hls) return null;
  // audio: names of the master's audio renditions by index (NAME="rus0", "ukr4", ...)
  const s = { voice: voices.join(' / '), file: src.hls, audio: src.audio.names, ...extra };
  const st = subs(src.cc);
  if (st.length) s.subtitles = st;
  return s;
}

export default {
  id: 'collaps',
  name: 'Collaps',
  site: 'https://api.datavex.ws',
  hosts: ['api.datavex.ws'],
  // relay host readable by any browser (CORS): no TV/Android app needed
  cors: true,
  types: ['movie', 'tv'],
  // the CDN binds playlist/segment links to the User-Agent that opened the embed page,
  // so the page is requested with the User-Agent of the device that will play the video
  perClient: true,

  async find(meta, ctx) {
    if (!/^tt\d+$/.test(meta.imdb_id || '')) return null;
    let html;
    try {
      html = await ctx.get(`${EMBED}/imdb/${meta.imdb_id}`, ctx.clientUA ? { headers: { 'User-Agent': ctx.clientUA } } : {});
    } catch (e) {
      if (/HTTP 404/.test(e.message)) return null;
      throw e;
    }
    const title = decodeEntities((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '').replace(/\s*\(\d+ сезон\).*$/, '');
    const seasons = jsonAfter(html, 'seasons:');
    const streams = [];
    if (seasons) {
      if (meta.type !== 'tv') return null;
      for (const se of seasons) {
        if (se.blocked) continue;
        for (const e of se.episodes || []) {
          const s = stream(e, { season: +se.season, episode: +e.episode, title: e.title });
          if (s) streams.push(s);
        }
      }
    } else {
      if (meta.type !== 'movie') return null;
      const at = html.indexOf('source:');
      const src = {
        hls: (html.slice(at).match(/hls:\s*"([^"]+)"/) || [])[1],
        audio: jsonAfter(html, 'audio:', at),
        cc: jsonAfter(html, 'cc:', at),
      };
      const s = stream(src, {});
      if (s) streams.push(s);
    }
    if (!streams.length) return null;
    return { title: meta.title || title, url: `${EMBED}/imdb/${meta.imdb_id}`, streams };
  },
};

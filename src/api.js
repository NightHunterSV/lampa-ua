// HTTP API shared by the Cloudflare Worker and the local dev server.
//   GET /api/sources                      -> list of sources
//   GET /api/find?source=<id>&title=..&original_title=..&year=..&type=movie|tv&is_anime=0|1
//   GET /api/find?title=...               -> all sources at once

import { createContext } from './core/http.js';
import { sources as allSources } from './sources/index.js';
import { filmixLink, filmixCheck } from './sources/filmix.js';
import { fileYearOk } from './core/match.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': '*',
};

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, ...extra },
  });
}

// placeholders some TMDB proxies return instead of a title
const JUNK_TITLE = /^(фильм не найден|фільм не знайдено|film not found|movie not found|not found)$/i;

// "HUNTER×HUNTER" -> "HUNTER × HUNTER": sites' search treats the glued form as one word
function tidyTitle(t) {
  t = String(t || '').trim();
  if (JUNK_TITLE.test(t)) return '';
  return t.replace(/\s*[×✕]\s*/g, ' × ');
}

export function metaFromParams(p) {
  const alt = p.get('alt_titles');
  const original = tidyTitle(p.get('original_title'));
  return {
    title: tidyTitle(p.get('title')) || original,
    original_title: original,
    year: p.get('year') ? +p.get('year') : undefined,
    type: p.get('type') === 'tv' ? 'tv' : 'movie',
    tmdb_id: p.get('tmdb_id') || undefined,
    imdb_id: p.get('imdb_id') || undefined,
    is_anime: p.get('is_anime') === '1' || p.get('is_anime') === 'true',
    alt_titles: alt ? alt.split('|').map(tidyTitle).filter(Boolean) : [],
  };
}

export function applicable(src, meta) {
  if (src.animeOnly && !meta.is_anime) return false;
  return !src.types || src.types.includes(meta.type);
}

// A movie must not come back as a series: some sites keep a film as "season 1, episode 1"
// (shown as one «Серія 1» tile) — flatten that; several episodes mean the site matched a
// series instead of the film, so drop the result.
// Nor as another film: a page with the right title and year may still embed a namesake's player
// (UAFilm's «Крижане серце», 2013, played the 2010 horror «Frozen»). Where the file's own name
// states its year, it must be the card's.
export function shapeFor(meta, content, log) {
  if (!content || meta.type !== 'movie' || !Array.isArray(content.streams)) return content || null;
  const own = content.streams.filter((x) => !x.file || fileYearOk(x.file, meta.year));
  if (own.length < content.streams.length) {
    if (log) log(`file of another year dropped (${content.streams.length - own.length}): ${content.url || ''}`);
    if (!own.length) return null;
    content = { ...content, streams: own };
  }
  const eps = new Set(content.streams.filter((x) => x.season).map((x) => x.season + ':' + (x.episode || 1)));
  if (!eps.size) return content;
  if (eps.size > 1) {
    if (log) log(`movie matched a series (${eps.size} episodes): dropped`);
    return null;
  }
  const streams = content.streams.map(({ season, episode, title, ...rest }) => rest);
  return { ...content, streams };
}

export async function runSource(src, meta, { timeout = 12000, log, relay = null, clientUA = '', auth = null } = {}) {
  const ctx = createContext({ timeout: Math.min(timeout, 10000), log, relay, clientUA, auth });
  const started = Date.now();
  let timer;
  try {
    const content = await Promise.race([
      src.find(meta, ctx),
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error('source timeout')), timeout);
      }),
    ]);
    clearTimeout(timer);
    // a module may swallow a missing-page error: any recorded need means the answer is incomplete
    if (relay && relay.need.length) return { source: src.id, name: src.name, ms: Date.now() - started, need: relay.need };
    return { source: src.id, name: src.name, ms: Date.now() - started, content: shapeFor(meta, content, log) };
  } catch (e) {
    clearTimeout(timer);
    if (relay && relay.need.length) {
      // parallel requests may all have been recorded before the first one failed: ask for all
      return { source: src.id, name: src.name, ms: Date.now() - started, need: relay.need };
    }
    return { source: src.id, name: src.name, ms: Date.now() - started, error: String(e.message || e), code: e.code };
  }
}

// RELAY_HOSTS="uafix.net,ashdi.vip": hosts that block this server; pages come from the device.
function relayHosts(env) {
  return String(env.RELAY_HOSTS || '').split(',').map((x) => x.trim()).filter(Boolean);
}

// POST body (JSON) from the plugin: {pages:{url:html | {status,text}}, auth:{filmix:{token,dev}}}.
async function readBody(request) {
  if (request.method !== 'POST') return {};
  try {
    const body = JSON.parse(await request.text());
    return body && typeof body === 'object' ? body : {};
  } catch {
    return {};
  }
}

// Device relay state; null when relay is off.
function relayFrom(body, hosts, deviceOk, allowHeaders = false, headerAllow = null) {
  if (!hosts.length || !deviceOk) return null;
  const pages = body.pages && typeof body.pages === 'object' ? body.pages : {};
  return { hosts, pages, need: [], allowHeaders: !!allowHeaders, headerAllow: headerAllow || {} };
}

// Sources that declare relayHeaders get their hosts relayed when the device can
// set headers (device_headers=1: Android native, or a TV with a LAN proxy). relayHeaders may be `true`
// (filmix: only our own User-Agent/Accept) or a list of header names the
// source needs (AniTube: Referer + X-Requested-With for its ajax endpoint).
function headerRelayHosts(list) {
  return list.filter((s) => s.relayHeaders).flatMap((s) => s.hosts || []);
}

function headerAllowMap(list) {
  const map = {};
  for (const s of list) {
    if (!s.relayHeaders) continue;
    const names = (Array.isArray(s.relayHeaders) ? s.relayHeaders : ['User-Agent', 'Accept']).map((n) => String(n).toLowerCase());
    for (const h of s.hosts || []) map[h] = [...new Set([...(map[h] || []), ...names])];
  }
  return map;
}

function authFrom(body) {
  const a = body.auth && typeof body.auth === 'object' ? body.auth : {};
  const f = a.filmix;
  return {
    filmix: f && typeof f.token === 'string' && typeof f.dev === 'string' ? { token: f.token.slice(0, 100), dev: f.dev.slice(0, 64) } : null,
  };
}

// HLS pass-through for video hosts whose segments only allow their own origin in CORS
// (ashdi.vip segments answer `Access-Control-Allow-Origin: https://ashdi.vip`), which breaks
// hls.js in browsers. Only whitelisted hosts, so this is not an open proxy.
const HLS_HOSTS = [/(^|\.)ashdi\.vip$/];

function hlsAllowed(u) {
  try {
    const h = new URL(u);
    return h.protocol === 'https:' && HLS_HOSTS.some((re) => re.test(h.hostname));
  } catch {
    return false;
  }
}

async function proxyHls(request, url) {
  const target = url.searchParams.get('u');
  if (!target || !hlsAllowed(target)) return json({ error: 'host not allowed' }, 403);
  const headers = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://ashdi.vip/' };
  const range = request.headers.get('range');
  if (range) headers.Range = range;
  const res = await fetch(target, { headers });
  const type = res.headers.get('content-type') || '';
  const isPlaylist = /mpegurl/i.test(type) || /\.m3u8(\?|$)/.test(target);
  if (isPlaylist) {
    const text = await res.text();
    const self = `${url.origin}/api/hls?u=`;
    const rewrite = (ref) => {
      const abs = new URL(ref, target).toString();
      return hlsAllowed(abs) ? self + encodeURIComponent(abs) : abs;
    };
    const out = text
      .split('\n')
      .map((line) => {
        const l = line.trim();
        if (!l) return line;
        if (l.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_, u) => `URI="${rewrite(u)}"`);
        return rewrite(l);
      })
      .join('\n');
    return new Response(out, {
      status: res.status,
      headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'public, max-age=60', ...CORS },
    });
  }
  const h = new Headers(CORS);
  for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control']) {
    const v = res.headers.get(k);
    if (v) h.set(k, v);
  }
  h.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range');
  return new Response(res.body, { status: res.status, headers: h });
}

const cache = new Map(); // per-isolate memory cache
const TTL = 30 * 60 * 1000;

export async function handleApi(request, env = {}) {
  // DISABLED_SOURCES="uafix,uani": sources that can't work from this host (e.g. Cloudflare IPs blocked)
  const off = String(env.DISABLED_SOURCES || '').split(',').map((x) => x.trim()).filter(Boolean);
  const sources = allSources.filter((s) => !off.includes(s.id));
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

  if (url.pathname === '/api/sources') {
    const rh = relayHosts(env);
    return json(
      sources.map(({ id, name, site, types, animeOnly, auth, fallback, hosts = [] }) => ({
        id, name, site, types, animeOnly,
        // set: ask this source only when every other one found nothing (YouTube)
        fallback: fallback || undefined,
        // set: the source needs the viewer's account (plugin settings)
        auth: auth || undefined,
        // true: works only when the device can fetch pages itself (TV / Android apps)
        device: hosts.some((h) => rh.includes(h)),
      })),
    );
  }

  if (url.pathname === '/api/find') {
    const meta = metaFromParams(url.searchParams);
    if (!meta.title && !meta.original_title) return json({ error: 'title required' }, 400);
    const only = url.searchParams.get('source');
    const list = sources.filter((s) => (only ? s.id === only : applicable(s, meta)));
    if (only && !list.length) return json({ error: 'unknown source' }, 404);
    const body = await readBody(request);
    const deviceOk = url.searchParams.get('device') === '1';
    const allowHeaders = deviceOk && url.searchParams.get('device_headers') === '1';
    const rh = allowHeaders ? [...new Set([...relayHosts(env), ...headerRelayHosts(sources)])] : relayHosts(env);
    const relay = relayFrom(body, rh, deviceOk, allowHeaders, headerAllowMap(sources));
    const auth = authFrom(body);
    const personal = list.some((s) => s.auth && auth[s.auth]);
    const clientUA = (request.headers.get('user-agent') || '').slice(0, 400);
    // Collaps links are bound to the player's User-Agent
    const key = url.search + (list.some((s) => s.perClient) ? '|' + clientUA : '');
    const hit = !relay && !personal && cache.get(key);
    if (hit && Date.now() - hit.t < TTL) return json(hit.data, 200, { 'X-Cache': 'HIT' });
    // debug=1: request log for each source, with tokens and ids hidden (for diagnostics)
    const debug = url.searchParams.get('debug') === '1';
    const run = (group) =>
      Promise.all(
        group.map((s) => {
          const lines = [];
          const log = debug ? (m) => lines.push(String(m).replace(/(user_dev_(token|id)=)[^&\s]+/g, '$1…').slice(0, 300)) : undefined;
          return runSource(s, meta, { relay: relay && { ...relay, need: [] }, clientUA, auth, log }).then((r) => (debug ? { ...r, log: lines } : r));
        }),
      );
    // all sources at once: fallback sources (YouTube) only when the others found nothing
    let results = await run(only ? list : list.filter((s) => !s.fallback));
    if (!only && !results.some((r) => r.content)) results = results.concat(await run(list.filter((s) => s.fallback)));
    const data = { meta, results };
    // results built from device-fetched pages may carry links bound to that device's IP, and
    // account-based results belong to one viewer: no shared cache
    if (relay || personal) return json(data, 200, { 'Cache-Control': 'no-store' });
    if (results.some((r) => r.content)) cache.set(key, { t: Date.now(), data });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return json(data, 200, { 'Cache-Control': 'public, max-age=900' });
  }

  if (url.pathname === '/api/resolve') {
    const src = sources.find((s) => s.id === url.searchParams.get('source'));
    const link = url.searchParams.get('link');
    if (!src || !src.resolve || !link) return json({ error: 'bad request' }, 400);
    const body = await readBody(request);
    const deviceOk = url.searchParams.get('device') === '1';
    const allowHeaders = deviceOk && url.searchParams.get('device_headers') === '1';
    const rh = allowHeaders ? [...new Set([...relayHosts(env), ...headerRelayHosts(sources)])] : relayHosts(env);
    const relay = relayFrom(body, rh, deviceOk, allowHeaders, headerAllowMap(sources));
    try {
      const streams = await src.resolve(link, createContext({ timeout: 10000, relay, auth: authFrom(body) }));
      if (relay && relay.need.length) return json({ need: relay.need }, 200, { 'Cache-Control': 'no-store' });
      return json({ streams }, 200, { 'Cache-Control': relay ? 'no-store' : 'public, max-age=1800' });
    } catch (e) {
      if (relay && relay.need.length) return json({ need: relay.need }, 200, { 'Cache-Control': 'no-store' });
      return json({ error: String(e.message || e), code: e.code }, 502);
    }
  }

  // Filmix device linking, called from the plugin settings (the API is http-only, so a page on
  // https can't call it directly). Nothing is stored here.
  if (url.pathname === '/api/filmix/link' || url.pathname === '/api/filmix/check') {
    const body = await readBody(request);
    const deviceOk = url.searchParams.get('device') === '1';
    const allowHeaders = deviceOk && url.searchParams.get('device_headers') === '1';
    const filmixSrc = sources.find((s) => s.id === 'filmix');
    const relay = allowHeaders && filmixSrc ? relayFrom(body, filmixSrc.hosts || [], true, true, headerAllowMap([filmixSrc])) : null;
    const ctx = createContext({ timeout: 10000, relay });
    try {
      if (url.pathname === '/api/filmix/link') {
        const dev = typeof body.dev === 'string' && /^[a-z0-9]{8,32}$/i.test(body.dev) ? body.dev : null;
        if (!dev) return json({ error: 'dev required' }, 400);
        return json(await filmixLink(ctx, dev), 200, { 'Cache-Control': 'no-store' });
      }
      const auth = authFrom(body).filmix;
      if (!auth || !auth.token) return json({ error: 'token required' }, 400);
      return json(await filmixCheck(ctx, auth), 200, { 'Cache-Control': 'no-store' });
    } catch (e) {
      if (relay && relay.need.length) return json({ need: relay.need }, 200, { 'Cache-Control': 'no-store' });
      return json({ error: String(e.message || e) }, 502);
    }
  }

  // Diagnostics: POST stores a report (sanitized by the plugin) and returns a short code;
  // reading needs the DIAG_READ_KEY secret.
  if (url.pathname === '/api/diag' && request.method === 'POST') {
    if (!env.DIAG) return json({ error: 'diagnostics are off' }, 501);
    const text = await request.text();
    if (text.length > 200000) return json({ error: 'too large' }, 413);
    try {
      JSON.parse(text);
    } catch {
      return json({ error: 'bad json' }, 400);
    }
    const ABC = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    const id = [...bytes].map((b) => ABC[b % ABC.length]).join('');
    await env.DIAG.put(id, text, { expirationTtl: 7 * 24 * 3600 });
    return json({ id }, 200, { 'Cache-Control': 'no-store' });
  }
  if (url.pathname.startsWith('/api/diag/') && request.method === 'GET') {
    if (!env.DIAG || !env.DIAG_READ_KEY || request.headers.get('x-diag-key') !== env.DIAG_READ_KEY) return json({ error: 'forbidden' }, 403);
    const text = await env.DIAG.get(url.pathname.slice(10).toUpperCase());
    if (!text) return json({ error: 'not found' }, 404);
    return new Response(text, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  }

  if (url.pathname === '/api/hls') return proxyHls(request, url);
  // Collaps on Tizen: AVPlay plays only the DEFAULT audio rendition and cannot switch, so the device
  // reads the master itself and asks for a two-line master with the Ukrainian track as DEFAULT.
  // Nothing is fetched here: the playlists and segments still come straight from the CDN to the TV.
  if (url.pathname === '/api/m3u8') {
    const ok = (u) => /^https:\/\/[a-z0-9.-]+\.interkh\.com\//i.test(u || '');
    const v = url.searchParams.get('v');
    const a = url.searchParams.get('a');
    if (!ok(v) || !ok(a)) return new Response('bad url', { status: 400 });
    const clean = (x, re, d) => (re.test(x || '') ? x : d);
    const name = clean(url.searchParams.get('n'), /^[\w\s.()А-Яа-яІіЇїЄєҐґ'-]{1,40}$/, 'ukr');
    const lang = clean(url.searchParams.get('l'), /^[a-z]{2,3}$/, 'uk');
    const bw = clean(url.searchParams.get('bw'), /^\d{1,9}$/, '1000000');
    const res = clean(url.searchParams.get('res'), /^\d{2,5}x\d{2,5}$/, '');
    const codecs = clean(url.searchParams.get('c'), /^[\w.,]{1,60}$/, 'avc1.64001f,mp4a.40.2');
    const body = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="${name}",LANGUAGE="${lang}",DEFAULT=YES,AUTOSELECT=YES,URI="${a}"`,
      `#EXT-X-STREAM-INF:BANDWIDTH=${bw},CODECS="${codecs}"${res ? ',RESOLUTION=' + res : ''},AUDIO="a"`,
      v,
      '',
    ].join('\n');
    return new Response(body, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } });
  }

  if (url.pathname === '/api/health') return json({ ok: true, sources: sources.length });
  return null;
}

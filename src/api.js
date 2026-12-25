// HTTP API shared by the Cloudflare Worker and the local dev server.
//   GET /api/sources                      -> list of sources
//   GET /api/find?source=<id>&title=..&original_title=..&year=..&type=movie|tv&is_anime=0|1
//   GET /api/find?title=...               -> all sources at once

import { createContext } from './core/http.js';
import { sources as allSources } from './sources/index.js';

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

export function metaFromParams(p) {
  const alt = p.get('alt_titles');
  return {
    title: p.get('title') || '',
    original_title: p.get('original_title') || '',
    year: p.get('year') ? +p.get('year') : undefined,
    type: p.get('type') === 'tv' ? 'tv' : 'movie',
    tmdb_id: p.get('tmdb_id') || undefined,
    imdb_id: p.get('imdb_id') || undefined,
    is_anime: p.get('is_anime') === '1' || p.get('is_anime') === 'true',
    alt_titles: alt ? alt.split('|').filter(Boolean) : [],
  };
}

export function applicable(src, meta) {
  if (src.animeOnly && !meta.is_anime) return false;
  return !src.types || src.types.includes(meta.type);
}

export async function runSource(src, meta, { timeout = 12000, log, relay = null, clientUA = '' } = {}) {
  const ctx = createContext({ timeout: Math.min(timeout, 10000), log, relay, clientUA });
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
    return { source: src.id, name: src.name, ms: Date.now() - started, content: content || null };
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

// Reads {pages:{url:html}} the device sent (POST body, JSON). Returns null when relay is off.
async function readRelay(request, hosts, deviceOk) {
  if (!hosts.length || !deviceOk) return null;
  let pages = {};
  if (request.method === 'POST') {
    try {
      const body = JSON.parse(await request.text());
      if (body && body.pages && typeof body.pages === 'object') pages = body.pages;
    } catch {}
  }
  return { hosts, pages, need: [] };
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
      sources.map(({ id, name, site, types, animeOnly, hosts = [], cors }) => ({
        id, name, site, types, animeOnly,
        // true: works only when the device can fetch pages itself (TV / Android apps)
        device: !cors && hosts.some((h) => rh.includes(h)),
        // relay hosts that any browser can read (CORS): the plugin always relays them
        cors: !!cors,
      })),
    );
  }

  if (url.pathname === '/api/find') {
    const meta = metaFromParams(url.searchParams);
    if (!meta.title && !meta.original_title) return json({ error: 'title required' }, 400);
    const only = url.searchParams.get('source');
    const list = sources.filter((s) => (only ? s.id === only : applicable(s, meta)));
    if (only && !list.length) return json({ error: 'unknown source' }, 404);
    const relay = await readRelay(request, relayHosts(env), url.searchParams.get('device') === '1');
    const clientUA = (request.headers.get('user-agent') || '').slice(0, 400);
    // Collaps links are bound to the player's User-Agent
    const key = url.search + (list.some((s) => s.perClient) ? '|' + clientUA : '');
    const hit = !relay && cache.get(key);
    if (hit && Date.now() - hit.t < TTL) return json(hit.data, 200, { 'X-Cache': 'HIT' });
    const results = await Promise.all(
      list.map((s) => runSource(s, meta, { relay: relay && { ...relay, need: [] }, clientUA })),
    );
    const data = { meta, results };
    // results built from device-fetched pages may carry links bound to that device's IP: no shared cache
    if (relay) return json(data, 200, { 'Cache-Control': 'no-store' });
    if (results.some((r) => r.content)) cache.set(key, { t: Date.now(), data });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return json(data, 200, { 'Cache-Control': 'public, max-age=900' });
  }

  if (url.pathname === '/api/resolve') {
    const src = sources.find((s) => s.id === url.searchParams.get('source'));
    const link = url.searchParams.get('link');
    if (!src || !src.resolve || !link) return json({ error: 'bad request' }, 400);
    const relay = await readRelay(request, relayHosts(env), url.searchParams.get('device') === '1');
    try {
      const streams = await src.resolve(link, createContext({ timeout: 10000, relay }));
      if (relay && relay.need.length) return json({ need: relay.need }, 200, { 'Cache-Control': 'no-store' });
      return json({ streams }, 200, { 'Cache-Control': relay ? 'no-store' : 'public, max-age=1800' });
    } catch (e) {
      if (relay && relay.need.length) return json({ need: relay.need }, 200, { 'Cache-Control': 'no-store' });
      return json({ error: String(e.message || e), code: e.code }, 502);
    }
  }

  if (url.pathname === '/api/hls') return proxyHls(request, url);

  if (url.pathname === '/api/health') return json({ ok: true, sources: sources.length });
  return null;
}

// HTTP API shared by the Cloudflare Worker and the local dev server.
//   GET /api/sources                      -> list of sources
//   GET /api/find?source=<id>&title=..&original_title=..&year=..&type=movie|tv&is_anime=0|1
//   GET /api/find?title=...               -> all sources at once

import { createContext } from './core/http.js';
import { sources } from './sources/index.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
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

export async function runSource(src, meta, { timeout = 12000, log } = {}) {
  const ctx = createContext({ timeout: Math.min(timeout, 10000), log });
  const started = Date.now();
  try {
    const content = await Promise.race([
      src.find(meta, ctx),
      new Promise((_, rej) => setTimeout(() => rej(new Error('source timeout')), timeout)),
    ]);
    return { source: src.id, name: src.name, ms: Date.now() - started, content: content || null };
  } catch (e) {
    return { source: src.id, name: src.name, ms: Date.now() - started, error: String(e.message || e), code: e.code };
  }
}

const cache = new Map(); // per-isolate memory cache
const TTL = 30 * 60 * 1000;

export async function handleApi(request) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

  if (url.pathname === '/api/sources') {
    return json(sources.map(({ id, name, site, types, animeOnly }) => ({ id, name, site, types, animeOnly })));
  }

  if (url.pathname === '/api/find') {
    const meta = metaFromParams(url.searchParams);
    if (!meta.title && !meta.original_title) return json({ error: 'title required' }, 400);
    const only = url.searchParams.get('source');
    const list = sources.filter((s) => (only ? s.id === only : applicable(s, meta)));
    if (only && !list.length) return json({ error: 'unknown source' }, 404);
    const key = url.search;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.t < TTL) return json(hit.data, 200, { 'X-Cache': 'HIT' });
    const results = await Promise.all(list.map((s) => runSource(s, meta)));
    const data = { meta, results };
    if (results.some((r) => r.content)) cache.set(key, { t: Date.now(), data });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return json(data, 200, { 'Cache-Control': 'public, max-age=900' });
  }

  if (url.pathname === '/api/resolve') {
    const src = sources.find((s) => s.id === url.searchParams.get('source'));
    const link = url.searchParams.get('link');
    if (!src || !src.resolve || !link) return json({ error: 'bad request' }, 400);
    try {
      const streams = await src.resolve(link, createContext({ timeout: 10000 }));
      return json({ streams }, 200, { 'Cache-Control': 'public, max-age=1800' });
    } catch (e) {
      return json({ error: String(e.message || e), code: e.code }, 502);
    }
  }

  if (url.pathname === '/api/health') return json({ ok: true, sources: sources.length });
  return null;
}

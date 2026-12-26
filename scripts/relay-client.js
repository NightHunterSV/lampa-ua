// Simulates a TV running the plugin against the API with the device relay on.
// Usage: node scripts/relay-client.js <source> "<title>" "<original>" <year> movie|tv [anime] [--api URL]
import { handleApi } from '../src/api.js';
import { UA } from '../src/core/http.js';

const args = process.argv.slice(2);
const apiIdx = args.indexOf('--api');
const API = apiIdx >= 0 ? args.splice(apiIdx, 2)[1] : null;
const [source, title, original_title, year, type = 'movie', anime] = args;
const env = { RELAY_HOSTS: process.env.RELAY_HOSTS || 'uafix.net,ashdi.vip,api.datavex.ws' };

async function call(path, params, pages) {
  const qs = new URLSearchParams({ ...params, device: '1' }).toString();
  const init = { method: 'POST', body: JSON.stringify({ pages }), headers: { 'Content-Type': 'text/plain' } };
  if (API) return (await fetch(`${API}${path}?${qs}`, init)).json();
  const r = await handleApi(new Request(`http://local${path}?${qs}`, init), env);
  return r.json();
}

async function deviceGet(url) {
  // like the plugin: errors go back as {status, text} so the server can skip that page
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA } });
    const text = await r.text();
    return r.ok ? text : { status: r.status, text };
  } catch {
    return { status: 0, text: '' };
  }
}

async function relayLoop(path, params) {
  const pages = {};
  for (let round = 1; round <= 8; round++) {
    const t = Date.now();
    const data = await call(path, params, pages);
    const res = data.results ? data.results[0] : data;
    if (!res.need) {
      console.error(`  round ${round}: done (${Date.now() - t}ms)`);
      return res;
    }
    console.error(`  round ${round}: device fetches ${res.need.map((n) => n.url).join(', ')}`);
    await Promise.all(res.need.map(async (n) => (pages[n.url] = await deviceGet(n.url))));
  }
  throw new Error('too many rounds');
}

const params = { source, title, original_title, year, type, is_anime: anime === 'anime' ? '1' : '0' };
const found = await relayLoop('/api/find', params);
if (!found.content) {
  console.log('not found', found.error || '');
  process.exit(0);
}
const st = found.content.streams;
console.log(`found: ${found.content.title} — ${st.length} streams, voices: ${[...new Set(st.map((s) => s.voice))].join(' | ')}`);
let s = st[0];
if (!s.file && s.link) {
  const r = await relayLoop('/api/resolve', { source, link: s.link });
  s = (r.streams || [])[0] || {};
}
console.log('file:', s.file);
if (s.file) {
  const r = await fetch(s.file, { headers: { 'User-Agent': UA } });
  const body = await r.text();
  console.log('device plays m3u8:', r.status, body.startsWith('#EXTM3U') ? '#EXTM3U ✓' : body.slice(0, 80));
}

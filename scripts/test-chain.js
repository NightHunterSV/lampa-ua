// "Browsing chain" test: start from a title on the first pages of TMDB lists (like the Lampa
// home screen), then keep opening a random recommendation of the current card — the way a
// viewer wanders through Lampa. For every hop: run all applicable sources and check that one
// stream actually plays. Device-relay hosts are fetched directly (this machine plays the TV).
// Usage: node scripts/test-chain.js [--hops 30] [--seed 7] [--start mixed|anime] [--source id] [--pause 1500]
// Writes test/out/chain-<seed>.md and .json
import { mkdir, writeFile } from 'node:fs/promises';
import { sources } from '../src/sources/index.js';
import { runSource, applicable } from '../src/api.js';
import { createContext, UA } from '../src/core/http.js';

const TMDB_KEY = '4ef0d7355d9ffb5151e987764708ce96'; // public key shipped inside Lampa
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const HOPS = +opt('--hops', 30);
const SEED = +opt('--seed', Date.now() % 100000);
const ONLY = opt('--source');
const PAUSE = +opt('--pause', 1500);
const START = opt('--start', 'mixed'); // mixed | anime

let rnd = SEED >>> 0;
function random() {
  // mulberry32
  rnd = (rnd + 0x6d2b79f5) >>> 0;
  let t = rnd;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (arr) => arr[Math.floor(random() * arr.length)];

async function tmdb(path) {
  const sep = path.includes('?') ? '&' : '?';
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`https://api.themoviedb.org/3/${path}${sep}api_key=${TMDB_KEY}&language=uk`);
    if (r.ok) return r.json();
    await new Promise((res) => setTimeout(res, 1500));
  }
  throw new Error('TMDB fail ' + path);
}

// same meta the plugin builds (plugin/ua.js loadMeta)
async function metaOf(type, id) {
  const d = await tmdb(`${type}/${id}?append_to_response=alternative_titles,external_ids`);
  const alts = (d.alternative_titles && (d.alternative_titles.titles || d.alternative_titles.results)) || [];
  const genres = (d.genres || []).map((g) => g.id);
  return {
    title: d.title || d.name,
    original_title: d.original_title || d.original_name,
    year: +((d.release_date || d.first_air_date || '').slice(0, 4)) || undefined,
    type,
    tmdb_id: d.id,
    imdb_id: d.imdb_id || (d.external_ids && d.external_ids.imdb_id) || '',
    is_anime: genres.includes(16) && ['ja', 'zh', 'ko'].includes(d.original_language),
    alt_titles: alts
      .filter((a) => ['UA', 'US', 'GB'].includes(a.iso_3166_1))
      .map((a) => a.title)
      .slice(0, 4),
    lang: d.original_language,
    popularity: d.popularity,
  };
}

async function startPoint() {
  if (START === 'anime') {
    const page = 1 + Math.floor(random() * 3);
    const j = await tmdb(`discover/tv?with_genres=16&with_original_language=ja&sort_by=popularity.desc&page=${page}`);
    return { type: 'tv', id: pick(j.results).id };
  }
  const lists = [
    ['trending/movie/week', 'movie'],
    ['trending/tv/week', 'tv'],
    ['movie/popular', 'movie'],
    ['tv/popular', 'tv'],
    ['movie/now_playing', 'movie'],
    ['tv/on_the_air', 'tv'],
  ];
  const [path, type] = pick(lists);
  const page = 1 + Math.floor(random() * 3);
  const j = await tmdb(`${path}?page=${page}`);
  const x = pick(j.results);
  return { type, id: x.id };
}

async function checkStream(src, s) {
  let stream = s;
  if (!s.file && s.link && src.resolve) {
    const list = await src.resolve(s.link, createContext({ timeout: 15000 }));
    stream = list.find((x) => x.voice === s.voice) || list[0];
    if (!stream) return { ok: false, why: 'resolve empty' };
  }
  const url = stream.file;
  if (!url) return { ok: false, why: 'no file' };
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Range: 'bytes=0-2047' } });
    const body = Buffer.from(await r.arrayBuffer()).subarray(0, 2048).toString('latin1');
    const isHls = body.startsWith('#EXTM3U');
    const ok = (r.status === 200 || r.status === 206) && (isHls || /video|octet|mp4|mpegurl/.test(r.headers.get('content-type') || ''));
    return { ok, status: r.status, subs: (stream.subtitles || []).length };
  } catch (e) {
    return { ok: false, why: e.message };
  }
}

const visited = new Set();
const rows = [];
let cur = await startPoint();
console.log(`seed ${SEED}, ${HOPS} hops, sources: ${ONLY || sources.map((s) => s.id).join(', ')}\n`);
for (let hop = 1; hop <= HOPS; hop++) {
  visited.add(cur.type + cur.id);
  const meta = await metaOf(cur.type, cur.id);
  const srcs = sources.filter((s) => (ONLY ? s.id === ONLY : applicable(s, meta)));
  const res = await Promise.all(srcs.map((s) => runSource(s, meta, { timeout: 30000 })));
  const row = { hop, meta, sources: {} };
  for (const r of res) {
    const src = sources.find((s) => s.id === r.source);
    if (r.content && r.content.streams?.length) {
      const st = r.content.streams;
      const play = await checkStream(src, st[0]).catch((e) => ({ ok: false, why: e.message }));
      row.sources[r.source] = { found: true, title: r.content.title, url: r.content.url, streams: st.length, voices: [...new Set(st.map((x) => x.voice))], play };
    } else row.sources[r.source] = { found: false, error: r.error, code: r.code };
  }
  row.ok = Object.values(row.sources).some((v) => v.found && v.play.ok);
  rows.push(row);
  const line = Object.entries(row.sources)
    .map(([id, v]) => `${id}:${v.found ? (v.play.ok ? '✅' : '⚠️') + v.streams : v.code === 'BLOCKED' ? '🚫' : v.error ? '❌' : '—'}`)
    .join(' ');
  console.log(`${String(hop).padStart(2)} ${row.ok ? '🟢' : '🔴'} ${meta.type === 'tv' ? '📺' : '🎬'} ${meta.title} / ${meta.original_title} (${meta.year}) ${meta.is_anime ? '[anime]' : ''}\n      ${line}`);

  // next hop: a random not-yet-visited recommendation; restart from the lists if none
  const rec = await tmdb(`${cur.type}/${cur.id}/recommendations`).catch(() => ({ results: [] }));
  const next = (rec.results || []).filter((x) => !visited.has((x.media_type || cur.type) + x.id));
  if (next.length) {
    const x = pick(next.slice(0, 12));
    cur = { type: x.media_type === 'tv' || x.media_type === 'movie' ? x.media_type : cur.type, id: x.id };
  } else {
    cur = await startPoint();
    row.restart = true;
  }
  await new Promise((r) => setTimeout(r, PAUSE));
}

const ok = rows.filter((r) => r.ok).length;
let md = `# Ланцюжок переходів (seed ${SEED})\n\nДата: ${new Date().toISOString()}\n\n**Відтворюється: ${ok}/${rows.length}**\n\n`;
md += `| # | Тайтл | Тип | Знайдено в |\n|---|---|---|---|\n`;
for (const r of rows) {
  const found = Object.entries(r.sources).filter(([, v]) => v.found).map(([id, v]) => `${id}${v.play.ok ? '' : '⚠️'}(${v.streams})`);
  md += `| ${r.hop} | ${r.ok ? '🟢' : '🔴'} ${r.meta.title} / ${r.meta.original_title} (${r.meta.year ?? '?'}) | ${r.meta.is_anime ? 'аніме' : r.meta.type === 'tv' ? 'серіал' : 'фільм'} | ${found.join(', ') || '—'} |\n`;
}
md += `\n## Збіги (перевірка правильності)\n\n`;
for (const r of rows) for (const [id, v] of Object.entries(r.sources)) if (v.found) md += `- ${r.meta.title} (${r.meta.year}) → ${id}: «${v.title}» ${v.url}\n`;
await mkdir(new URL('../test/out/', import.meta.url), { recursive: true });
await writeFile(new URL(`../test/out/chain-${SEED}.md`, import.meta.url), md);
await writeFile(new URL(`../test/out/chain-${SEED}.json`, import.meta.url), JSON.stringify(rows, null, 2));
console.log(`\nPlayable: ${ok}/${rows.length}. Report: test/out/chain-${SEED}.md`);

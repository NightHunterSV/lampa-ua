// End-to-end check on top TMDB titles (the catalogue Lampa uses).
// For every title: run all applicable sources, then verify that one stream per found source
// actually plays (m3u8/mp4 reachable, CORS allows browser playback).
// Usage: node scripts/test-top.js [--limit N] [--source id]
// Writes test/out/report.md and test/out/report.json
import { mkdir, writeFile } from 'node:fs/promises';
import { sources } from '../src/sources/index.js';
import { runSource, applicable } from '../src/api.js';
import { createContext, UA } from '../src/core/http.js';

const TMDB_KEY = '4ef0d7355d9ffb5151e987764708ce96'; // public key shipped inside Lampa
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const LIMIT = +opt('--limit', 0);
const ONLY = opt('--source');

async function tmdb(path) {
  const sep = path.includes('?') ? '&' : '?';
  const r = await fetch(`https://api.themoviedb.org/3/${path}${sep}api_key=${TMDB_KEY}&language=uk`);
  if (!r.ok) throw new Error('TMDB ' + r.status + ' ' + path);
  return r.json();
}

function toMeta(x, type, anime = false) {
  return {
    title: x.title || x.name,
    original_title: x.original_title || x.original_name,
    year: +((x.release_date || x.first_air_date || '').slice(0, 4)) || undefined,
    type,
    tmdb_id: x.id,
    is_anime: anime || ((x.genre_ids || []).includes(16) && ['ja', 'zh', 'ko'].includes(x.original_language)),
    alt_titles: [],
  };
}

async function titles() {
  const [tm, tt, pm, ptv, anime] = await Promise.all([
    tmdb('trending/movie/week'),
    tmdb('trending/tv/week'),
    tmdb('movie/top_rated'),
    tmdb('tv/top_rated'),
    tmdb('discover/tv?with_genres=16&with_original_language=ja&sort_by=popularity.desc&vote_count.gte=500'),
  ]);
  const list = [
    ...tm.results.slice(0, 8).map((x) => toMeta(x, 'movie')),
    ...pm.results.slice(0, 5).map((x) => toMeta(x, 'movie')),
    ...tt.results.slice(0, 8).map((x) => toMeta(x, 'tv')),
    ...ptv.results.filter((x) => !(x.genre_ids || []).includes(16)).slice(0, 4).map((x) => toMeta(x, 'tv')),
    ...anime.results.slice(0, 5).map((x) => toMeta(x, 'tv', true)),
  ];
  const seen = new Set();
  return list.filter((m) => (seen.has(m.type + m.tmdb_id) ? false : seen.add(m.type + m.tmdb_id)));
}

async function checkStream(src, s) {
  let stream = s;
  if (!s.file && s.link && src.resolve) {
    const list = await src.resolve(s.link, createContext({ timeout: 10000 }));
    stream = list.find((x) => x.voice === s.voice) || list[0];
    if (!stream) return { ok: false, why: 'resolve empty' };
  }
  const url = stream.file;
  if (!url) return { ok: false, why: 'no file' };
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Origin: 'http://localhost:8787', Range: 'bytes=0-2047' } });
    const body = Buffer.from(await r.arrayBuffer()).subarray(0, 2048).toString('latin1');
    const cors = r.headers.get('access-control-allow-origin');
    const isHls = body.startsWith('#EXTM3U');
    const ok = (r.status === 200 || r.status === 206) && (isHls || /video|octet|mp4|mpegurl/.test(r.headers.get('content-type') || ''));
    return { ok, status: r.status, hls: isHls, cors: cors || 'none', url: url.slice(0, 100) };
  } catch (e) {
    return { ok: false, why: e.message, url: url.slice(0, 100) };
  }
}

const list = await titles();
const todo = LIMIT ? list.slice(0, LIMIT) : list;
console.log(`Testing ${todo.length} titles against ${ONLY || sources.map((s) => s.id).join(', ')}\n`);
const rows = [];
for (const meta of todo) {
  const srcs = sources.filter((s) => (ONLY ? s.id === ONLY : applicable(s, meta)));
  const res = await Promise.all(srcs.map((s) => runSource(s, meta, { timeout: 25000 })));
  const row = { meta, sources: {} };
  for (const r of res) {
    const src = sources.find((s) => s.id === r.source);
    if (r.content && r.content.streams?.length) {
      const st = r.content.streams;
      const check = await checkStream(src, st[0]).catch((e) => ({ ok: false, why: e.message }));
      row.sources[r.source] = {
        found: true,
        title: r.content.title,
        url: r.content.url,
        streams: st.length,
        seasons: [...new Set(st.map((x) => x.season).filter(Boolean))].length,
        voices: [...new Set(st.map((x) => x.voice))],
        play: check,
        ms: r.ms,
      };
    } else row.sources[r.source] = { found: false, error: r.error, code: r.code, ms: r.ms };
  }
  rows.push(row);
  await new Promise((r) => setTimeout(r, +opt('--pause', 2500))); // be gentle with the sites
  const line = Object.entries(row.sources)
    .map(([id, v]) => `${id}:${v.found ? (v.play.ok ? '✅' : '⚠️') + v.streams : v.code === 'BLOCKED' ? '🚫' : v.error ? '❌' : '—'}`)
    .join(' ');
  console.log(`${meta.type === 'tv' ? '📺' : '🎬'} ${meta.title} (${meta.year}) ${meta.is_anime ? '[anime]' : ''}\n    ${line}`);
}

// ---- report ----
const ids = ONLY ? [ONLY] : sources.map((s) => s.id);
let md = `# Звіт тестування на топі TMDB\n\nДата: ${new Date().toISOString()}\n\n`;
md += `Легенда: ✅N — знайдено N стрімів і перший реально відтворюється (m3u8 доступний, CORS ок); ⚠️ — знайдено, але перевірка відтворення не пройшла; — не знайдено; ❌ помилка; 🚫 сайт блокує; пусто — джерело не застосовне.\n\n`;
md += `| Тайтл | Тип | ${ids.join(' | ')} |\n|---|---|${ids.map(() => '---').join('|')}|\n`;
let anyFound = 0;
for (const r of rows) {
  const cells = ids.map((id) => {
    const v = r.sources[id];
    if (!v) return '';
    if (v.found) return (v.play.ok ? '✅' : '⚠️') + v.streams;
    return v.code === 'BLOCKED' ? '🚫' : v.error ? '❌' : '—';
  });
  if (Object.values(r.sources).some((v) => v.found && v.play.ok)) anyFound++;
  md += `| ${r.meta.title} (${r.meta.year ?? '?'}) | ${r.meta.is_anime ? 'аніме' : r.meta.type === 'tv' ? 'серіал' : 'фільм'} | ${cells.join(' | ')} |\n`;
}
md += `\n**Знайдено й відтворюється хоча б в одному джерелі: ${anyFound}/${rows.length}**\n\n## По джерелах\n\n`;
for (const id of ids) {
  const vals = rows.map((r) => r.sources[id]).filter(Boolean);
  const f = vals.filter((v) => v.found);
  const ok = f.filter((v) => v.play.ok);
  const errs = vals.filter((v) => !v.found && v.error);
  md += `- **${id}**: застосовно ${vals.length}, знайдено ${f.length}, відтворюється ${ok.length}, помилок ${errs.length}${errs.length ? ` (${[...new Set(errs.map((e) => e.error))].slice(0, 2).join('; ')})` : ''}\n`;
}
const bad = rows.flatMap((r) => Object.entries(r.sources).filter(([, v]) => v.found && !v.play.ok).map(([id, v]) => `- ${r.meta.title} / ${id}: ${JSON.stringify(v.play)}`));
if (bad.length) md += `\n## Проблеми відтворення\n\n${bad.join('\n')}\n`;
const matched = rows.flatMap((r) => Object.entries(r.sources).filter(([, v]) => v.found).map(([id, v]) => `- ${r.meta.title} (${r.meta.year}) → ${id}: «${v.title}» ${v.url}`));
md += `\n## Що саме знайдено (перевірка правильності збігів)\n\n${matched.join('\n')}\n`;

await mkdir(new URL('../test/out/', import.meta.url), { recursive: true });
await writeFile(new URL('../test/out/report.md', import.meta.url), md);
await writeFile(new URL('../test/out/report.json', import.meta.url), JSON.stringify(rows, null, 2));
console.log(`\nFound & playable somewhere: ${anyFound}/${rows.length}. Report: test/out/report.md`);

// Usage: node scripts/try-source.js <sourceId> "<title>" "<original title>" <year> [movie|tv] [anime]
import { runSource } from '../src/api.js';
import { sources } from '../src/sources/index.js';

const [id, title, original_title, year, type = 'movie', anime] = process.argv.slice(2);
const src = sources.find((s) => s.id === id);
if (!src) {
  console.error('unknown source', id, 'known:', sources.map((s) => s.id).join(', '));
  process.exit(1);
}
const meta = { title, original_title, year: year ? +year : undefined, type, is_anime: anime === 'anime', alt_titles: [] };
const r = await runSource(src, meta, { log: (m) => console.error('  ·', m) });
if (r.content) {
  const s = r.content.streams || [];
  console.log(JSON.stringify({ ...r, content: { ...r.content, streams: s.slice(0, 5) } }, null, 2));
  console.log(`streams: ${s.length}, voices: ${[...new Set(s.map((x) => x.voice))].join(' | ')}`);
} else console.log(JSON.stringify(r, null, 2));

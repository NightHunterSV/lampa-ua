// Usage: node scripts/try-source.js <sourceId> "<title>" "<original title>" <year> [movie|tv] [anime]
import { runSource, metaFromParams } from '../src/api.js';
import { sources } from '../src/sources/index.js';

const [id, title, original_title, year, type = 'movie', anime] = process.argv.slice(2);
const src = sources.find((s) => s.id === id);
if (!src) {
  console.error('unknown source', id, 'known:', sources.map((s) => s.id).join(', '));
  process.exit(1);
}
// same parsing as the API (title clean-up included)
const meta = metaFromParams(new URLSearchParams({ title: title || '', original_title: original_title || '', year: year || '', type, is_anime: anime === 'anime' ? '1' : '' }));
// FX_TOKEN / FX_DEV: a linked Filmix device, for the filmix source
const auth = process.env.FX_DEV ? { filmix: { token: process.env.FX_TOKEN || '', dev: process.env.FX_DEV } } : null;
const r = await runSource(src, meta, { log: (m) => console.error('  ·', m), auth });
if (r.content) {
  const s = r.content.streams || [];
  console.log(JSON.stringify({ ...r, content: { ...r.content, streams: s.slice(0, 5) } }, null, 2));
  console.log(`streams: ${s.length}, voices: ${[...new Set(s.map((x) => x.voice))].join(' | ')}`);
} else console.log(JSON.stringify(r, null, 2));

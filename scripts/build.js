// Copies the plugin into build/ for the Worker (text import) and docs/ for GitHub Pages.
// Usage: node scripts/build.js [https://worker-url]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
const api = process.argv[2] || process.env.UA_API || '';
const src = await readFile(new URL('../plugin/ua.js', import.meta.url), 'utf8');
// Old TVs (Tizen, webOS, Android 4 WebView) only run ES5: refuse to build anything newer.
const { parse } = await import('acorn');
try {
  parse(src, { ecmaVersion: 5 });
} catch (e) {
  console.error(`plugin/ua.js is not ES5 (line ${e.loc?.line}): ${e.message}`);
  process.exit(1);
}
await mkdir(new URL('../build/', import.meta.url), { recursive: true });
await writeFile(new URL('../build/plugin.txt', import.meta.url), src);
if (api) {
  await mkdir(new URL('../docs/', import.meta.url), { recursive: true });
  await writeFile(new URL('../docs/ua.js', import.meta.url), src.replace("'__UA_API__'", JSON.stringify(api.replace(/\/+$/, ''))));
  console.log('docs/ua.js built with API', api);
}
console.log('build/plugin.txt updated');

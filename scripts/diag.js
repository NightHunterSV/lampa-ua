// Reads a diagnostics report sent from the plugin settings.
// Usage: node scripts/diag.js <CODE> [--api URL]   (key: .diag-key, or "local" for the dev server)
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const i = args.indexOf('--api');
const API = i >= 0 ? args.splice(i, 2)[1] : 'https://lampa-ua.lampa-ua.workers.dev';
const key = API.includes('localhost') ? 'local' : readFileSync(new URL('../.diag-key', import.meta.url), 'utf8').trim();
const res = await fetch(`${API}/api/diag/${encodeURIComponent(args[0] || '')}`, { headers: { 'x-diag-key': key } });
const text = await res.text();
try {
  console.log(JSON.stringify(JSON.parse(text), null, 2));
} catch {
  console.log(res.status, text);
}

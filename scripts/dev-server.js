// Local dev server:
//   http://localhost:8787/          -> Lampa web app (vendor/lampa) with the plugin auto-injected
//   http://localhost:8787/ua.js     -> the plugin (API = this server)
//   http://localhost:8787/api/...   -> source parsing API (same code as the Worker)
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApi } from '../src/api.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAMPA = path.join(ROOT, 'vendor', 'lampa');
const PORT = +process.env.PORT || 8787;
// in-memory stand-in for the Workers KV of diagnostics reports (read key: "local")
const kv = new Map();
const memoryKV = { put: async (k, v) => kv.set(k, v), get: async (k) => kv.get(k) || null };

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.mp3': 'audio/mpeg',
  '.webmanifest': 'application/manifest+json',
};

async function serveFile(res, file, transform) {
  try {
    const s = await stat(file);
    if (s.isDirectory()) file = path.join(file, 'index.html');
    let body = await readFile(file);
    if (transform) body = transform(body.toString());
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const t = Date.now();
    try {
      if (url.pathname.startsWith('/api/')) {
        const headers = {};
        if (req.headers.range) headers.range = req.headers.range;
        if (req.headers['user-agent']) headers['user-agent'] = req.headers['user-agent'];
        if (req.headers['x-diag-key']) headers['x-diag-key'] = req.headers['x-diag-key'];
        // read POST body (device relay pages)
        let body;
        if (req.method === 'POST') {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          body = Buffer.concat(chunks).toString();
        }
        const r = await handleApi(new Request(url, { method: req.method, headers, body }), {
          RELAY_HOSTS: process.env.RELAY_HOSTS || '',
          DISABLED_SOURCES: process.env.DISABLED_SOURCES || '',
          DIAG: memoryKV,
          DIAG_READ_KEY: 'local',
        });
        if (r) {
          res.writeHead(r.status, Object.fromEntries(r.headers));
          res.end(Buffer.from(await r.arrayBuffer()));
          if (url.pathname !== "/api/hls") console.log(`${req.method} ${url.pathname}${url.search.slice(0, 90)} ${r.status} ${Date.now() - t}ms`);
          return;
        }
      }
      // TEST ONLY: lets a desktop browser imitate a TV app that may fetch any site (see README)
      if (url.pathname === '/__devfetch' && process.env.RELAY_HOSTS) {
        const u = url.searchParams.get('u') || '';
        const ok = process.env.RELAY_HOSTS.split(',').some((h) => new URL(u).hostname.endsWith(h));
        if (!ok) { res.writeHead(403); return res.end(); }
        const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0)' } });
        res.writeHead(r.status, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(await r.text());
      }
      if (url.pathname === '/ua.js') return serveFile(res, path.join(ROOT, 'plugin', 'ua.js'));
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
      const file = path.join(LAMPA, path.normalize(rel));
      if (!file.startsWith(LAMPA)) {
        res.writeHead(403);
        return res.end();
      }
      if (rel === 'index.html') {
        return serveFile(res, file, (s) => s.replace('</body>', '<script src="/ua.js"></script>\n</body>'));
      }
      return serveFile(res, file);
    } catch (e) {
      console.error(e);
      res.writeHead(500);
      res.end(String(e));
    }
  })
  .listen(PORT, () => console.log(`Lampa + UA plugin: http://localhost:${PORT}/`));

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
        const r = await handleApi(new Request(url, { method: req.method, headers }));
        if (r) {
          res.writeHead(r.status, Object.fromEntries(r.headers));
          res.end(Buffer.from(await r.arrayBuffer()));
          if (url.pathname !== "/api/hls") console.log(`${req.method} ${url.pathname}${url.search.slice(0, 90)} ${r.status} ${Date.now() - t}ms`);
          return;
        }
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

// Cloudflare Worker entry: API + serves the plugin at /ua.js.
import { handleApi } from './api.js';
import plugin from '../build/plugin.txt';

const LANDING = (origin) => `<!doctype html><meta charset="utf-8"><title>UA Онлайн для Lampa</title>
<style>body{font:16px/1.5 system-ui;max-width:640px;margin:3em auto;padding:0 1em;color:#222}code{background:#eee;padding:.15em .4em;border-radius:4px}</style>
<h1>UA Онлайн — плагін для Lampa</h1>
<p>Фільми, серіали та аніме українською.</p>
<p>Lampa → Налаштування → Розширення → Додати плагін → вставте адресу:</p>
<p><code>${origin}/ua.js</code></p>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      const r = await handleApi(request, env);
      if (r) return r;
    }
    if (url.pathname === '/ua.js') {
      return new Response(plugin.replace("'__UA_API__'", JSON.stringify(url.origin)), {
        headers: {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'public, max-age=300',
        },
      });
    }
    if (url.pathname === '/') return new Response(LANDING(url.origin), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    return new Response('not found', { status: 404 });
  },
};

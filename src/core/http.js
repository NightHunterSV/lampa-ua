// Shared HTTP context for source parsers. Works in Node 18+ and Cloudflare Workers.
// One fixed browser-like User-Agent for every site. Sites that answer with a
// bot-check page are reported as blocked; we never try to get around such checks.

export const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export class BlockedError extends Error {
  constructor(url, challenge = false) {
    super('blocked by anti-bot protection: ' + new URL(url).host);
    this.code = 'BLOCKED';
    this.challenge = challenge;
  }
}

const BOT_MARKERS = [
  '<title>Just a moment...',
  'Проверяем, что вы не бот',
  '/cdn-cgi/challenge-platform/',
  'cf-chl-',
  // Google / YouTube «unusual traffic» page (www.google.com/sorry/...)
  'google.com/sorry/',
];

function looksBlocked(status, text) {
  if (status === 403 || status === 503 || status === 429) {
    return BOT_MARKERS.some((m) => text.includes(m)) || status === 403;
  }
  return text.length < 20000 && BOT_MARKERS.slice(0, 2).some((m) => text.includes(m));
}

// Device relay: pages of hosts that block our server (e.g. Cloudflare IPs) are fetched by the
// viewer's device (Lampa on a TV / Android) and handed back. A missing page is recorded in
// relay.need and the request fails with NeedFetchError; the client fetches and calls again.
export class NeedFetchError extends Error {
  constructor(url) {
    super('device fetch needed: ' + url);
    this.code = 'NEED_FETCH';
  }
}

export function hostMatches(url, hosts) {
  try {
    const h = new URL(url).hostname;
    return hosts.some((x) => h === x || h.endsWith('.' + x));
  } catch {
    return false;
  }
}

// Header names a device may be asked to send for a relayed URL, lowercased.
// relay.headerAllow maps host -> names declared by the source (e.g. AniTube:
// ['referer', 'x-requested-with']); relay.allowHeaders (Android native, or a
// TV with a LAN proxy) additionally permits User-Agent/Accept. Referer is dropped
// unless allowHeaders, because XMLHttpRequest (TV/webOS) cannot set it.
export function relayAllowedHeaders(relay, url) {
  const names = new Set();
  if (relay.allowHeaders) {
    names.add('user-agent');
    names.add('accept');
  }
  try {
    const host = new URL(url).hostname;
    for (const n of relay.headerAllow?.[host] || []) {
      if (n !== 'referer' || relay.allowHeaders) names.add(String(n).toLowerCase());
    }
  } catch {}
  return names;
}

export function createContext({ timeout = 10000, log = () => {}, relay = null, clientUA = '', auth = null } = {}) {
  // Respect rate limits: on HTTP 429 wait (Retry-After or 3s/6s) and retry, max 2 times.
  async function request(url, opts = {}) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await requestOnce(url, opts);
      } catch (e) {
        if (e.status !== 429 || attempt >= 2) throw e;
        const wait = Math.min((e.retryAfter || 3 * (attempt + 1)) * 1000, 8000);
        log(`429 from ${new URL(url).host}, waiting ${wait}ms`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }

  async function requestOnce(url, { method = 'GET', headers = {}, body, referer, raw = false, redirect = 'follow' } = {}) {
    if (relay && method === 'GET' && !raw && hostMatches(url, relay.hosts)) {
      const key = url.split('#')[0];
      // a page is the text, or {status, text} when the device got an HTTP error (e.g. 403 for guests)
      const page = relay.pages[key];
      const text = typeof page === 'string' ? page : page && typeof page.text === 'string' ? page.text : null;
      if (text !== null) {
        const status = (typeof page === 'object' && +page.status) || 200;
        log(`RELAY ${url} ${status} ${text.length}b`);
        if (!status) throw new Error('device could not load ' + url);
        if (looksBlocked(status, text)) throw new BlockedError(url, BOT_MARKERS.some((m) => text.includes(m)));
        if (status >= 400 && status !== 404) throw new Error(`HTTP ${status} for ${url}`);
        return { status, url, text };
      }
      if (!relay.need.some((n) => n.url === key)) {
        const need = { url: key };
        if (referer) need.referer = referer;
        // Relayed headers are allowlisted per host (relay.headerAllow, from sources that
        // declare relayHeaders). UA/Accept (filmix: our own User-Agent) need a device that
        // can set headers (Android native, LAN proxy); Referer likewise — XHR cannot set it, so it is
        // only forwarded when relay.allowHeaders is set. X-Requested-With can be set by
        // XHR too, so AniTube's ajax endpoint gets it on TVs as well. Never Origin/Cookie.
        const allowed = relayAllowedHeaders(relay, key);
        if (allowed && allowed.size) {
          const safe = {};
          for (const [k, v] of Object.entries(headers || {})) {
            if (typeof v === 'string' && v.length <= 512 && allowed.has(k.toLowerCase())) safe[k] = v;
          }
          // the page's own URL as Referer: only for a same-host page (AniTube playlists.php)
          if (referer && allowed.has('referer')) {
            try {
              if (new URL(referer).hostname === new URL(key).hostname) safe.Referer = referer;
            } catch {}
          }
          if (Object.keys(safe).length) need.headers = safe;
        }
        relay.need.push(need);
      }
      throw new NeedFetchError(key);
    }
    const h = {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      'Accept-Language': 'uk-UA,uk;q=0.9,en;q=0.8',
      ...headers,
    };
    if (referer) h.Referer = referer;
    if (body && typeof body === 'object' && !(body instanceof URLSearchParams) && typeof body !== 'string') {
      body = new URLSearchParams(body);
    }
    if (body instanceof URLSearchParams) {
      h['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      body = body.toString();
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    const started = Date.now();
    try {
      const res = await fetch(url, { method, headers: h, body, redirect, signal: ctrl.signal });
      if (raw) return res;
      // redirect: 'manual' — a bot check is a redirect to it (Google's «sorry» page loops otherwise)
      if (res.status >= 300 && res.status < 400) {
        const to = res.headers.get('location') || '';
        log(`${method} ${url} -> ${res.status} ${to.slice(0, 120)}`);
        if (/^https?:\/\/(www\.)?google\.[a-z.]+\/sorry\//.test(to)) throw new BlockedError(url, true);
        throw new Error(`HTTP ${res.status} redirect for ${url}`);
      }
      const text = await res.text();
      log(`${method} ${url} -> ${res.status} ${text.length}b ${Date.now() - started}ms`);
      if (res.status === 429 && !BOT_MARKERS.some((m) => text.includes(m))) {
        const err = new Error(`HTTP 429 for ${url}`);
        err.status = 429;
        err.retryAfter = +res.headers.get('retry-after') || 0;
        throw err;
      }
      if (looksBlocked(res.status, text)) throw new BlockedError(url, BOT_MARKERS.some((m) => text.includes(m)));
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status} for ${url}`);
      return { status: res.status, url: res.url || url, text };
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('timeout: ' + url);
      throw e;
    } finally {
      clearTimeout(t);
    }
  }

  return {
    request,
    // User-Agent of the device that will play the stream (for CDNs that bind links to it)
    clientUA,
    // the viewer's own credentials for sources that need an account ({filmix: {token, dev}})
    auth,
    async get(url, opts) {
      return (await request(url, opts)).text;
    },
    async post(url, body, opts = {}) {
      return (await request(url, { ...opts, method: 'POST', body })).text;
    },
    async json(url, opts) {
      const text = await this.get(url, opts);
      return JSON.parse(text);
    },
    log,
  };
}

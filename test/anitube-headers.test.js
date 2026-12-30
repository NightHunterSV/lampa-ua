// AniTube custom headers: Referer + X-Requested-With, direct fetch and device relay.
// Run: node --test test/anitube-headers.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, NeedFetchError } from '../src/core/http.js';
import { handleApi } from '../src/api.js';
import anitube, { playlistItems, streamsFromPlaylists, searchUrl, userHashOf } from '../src/sources/anitube.js';

const PAGE = 'https://anitube.in.ua/123-test.html';
const HASH = '0123456789abcdef0123456789abcdef01234567';
const PLAYLISTS = 'https://anitube.in.ua/engine/ajax/playlists.php?news_id=123&xfield=playlist&user_hash=' + HASH;
const XHR = { 'X-Requested-With': 'XMLHttpRequest' };

function fakeFetch(capture) {
  return async (url, init) => {
    capture.push({ url, headers: init.headers });
    return { ok: true, status: 200, url, headers: new Headers(), text: async () => 'ok' };
  };
}

test('direct fetch sends Referer and X-Requested-With', async () => {
  const seen = [];
  globalThis.fetch = fakeFetch(seen);
  const ctx = createContext();
  await ctx.get(PLAYLISTS, { referer: PAGE, headers: XHR });
  assert.equal(seen[0].headers.Referer, PAGE);
  assert.equal(seen[0].headers['X-Requested-With'], 'XMLHttpRequest');
});

const relay = (allowHeaders) => ({
  hosts: ['anitube.in.ua', 'uafix.net', 'filmixapp.cyou'],
  pages: {},
  need: [],
  allowHeaders,
  headerAllow: {
    'anitube.in.ua': ['referer', 'x-requested-with'],
    'filmixapp.cyou': ['user-agent', 'accept'],
  },
});

test('relay on Android (allowHeaders) forwards Referer + X-Requested-With only for AniTube', async () => {
  const r = relay(true);
  const ctx = createContext({ relay: r });
  await assert.rejects(() => ctx.get(PLAYLISTS, { referer: PAGE, headers: { ...XHR, Cookie: 'x=1', Origin: 'https://evil' } }), NeedFetchError);
  assert.equal(r.need[0].headers.Referer, PAGE);
  assert.equal(r.need[0].headers['X-Requested-With'], 'XMLHttpRequest');
  assert.ok(!('Cookie' in r.need[0].headers) && !('Origin' in r.need[0].headers));
  // other hosts get no custom headers
  await assert.rejects(() => ctx.get('https://uafix.net/', { referer: 'https://uafix.net/', headers: XHR }), NeedFetchError);
  assert.ok(!r.need[1].headers);
});

test('relay on TV (XHR) forwards X-Requested-With but not Referer', async () => {
  const r = relay(false);
  const ctx = createContext({ relay: r });
  await assert.rejects(() => ctx.get(PLAYLISTS, { referer: PAGE, headers: XHR }), NeedFetchError);
  assert.equal(r.need[0].headers['X-Requested-With'], 'XMLHttpRequest');
  assert.ok(!('Referer' in r.need[0].headers));
});

test('relay for filmix-like hosts still only forwards User-Agent/Accept', async () => {
  const r = relay(true);
  const ctx = createContext({ relay: r });
  await assert.rejects(
    () => ctx.get('http://filmixapp.cyou/api/v2/search', { headers: { 'User-Agent': 'UA-Online-Lampa/0.6.15', Accept: 'application/json', ...XHR, Referer: 'http://filmixapp.cyou/' } }),
    NeedFetchError,
  );
  assert.deepEqual(Object.keys(r.need[0].headers).sort(), ['Accept', 'User-Agent']);
});

test('streamsFromPlaylists parses JSON playlist and direct m3u8', async () => {
  const ctx = { get: async () => { throw new Error('no fetch expected'); } };
  const json = JSON.stringify([{ title: 'Озвучка', folder: [{ title: 'Серія 1', file: 'https://cdn.example/1.m3u8' }] }]);
  const [s] = await streamsFromPlaylists(ctx, json, PAGE);
  assert.equal(s.file, 'https://cdn.example/1.m3u8');
  assert.equal(s.episode, 1);
  const [d] = await streamsFromPlaylists(ctx, 'see https://cdn.example/2.m3u8?x=1', PAGE);
  assert.equal(d.file, 'https://cdn.example/2.m3u8?x=1');
});

test('streamsFromPlaylists resolves ashdi iframes with the site Referer', async () => {
  const calls = [];
  const ctx = {
    get: async (url, opts) => {
      calls.push({ url, opts });
      return 'new Playerjs({file:"https://cdn.example/3.m3u8",})';
    },
  };
  const html = '<iframe data-src="https://ashdi.vip/vod/9?transl=UkrDub"></iframe>';
  const [s] = await streamsFromPlaylists(ctx, html, PAGE);
  assert.equal(s.file, 'https://cdn.example/3.m3u8');
  assert.equal(s.voice, 'UkrDub');
  assert.equal(calls[0].opts.referer, 'https://anitube.in.ua/');
});

const FIXTURES = {
  'https://anitube.in.ua/index.php?do=search&subaction=search&search_start=0&full_search=0&result_from=1&story=%D0%A2%D0%B5%D1%81%D1%82':
    '<div class="berrors"></div><a href="https://anitube.in.ua/123-test.html">Тест</a>',
  [PAGE]: "<h1>Тест (2020)</h1><script>var dle_login_hash = '" + HASH + "';$.get(dle_root+'engine/ajax/playlists.php?news_id=123&xfield=playlist&user_hash='+dle_login_hash)</script>",
  [PLAYLISTS]: '<iframe data-src="https://ashdi.vip/vod/9"></iframe>',
  'https://ashdi.vip/vod/9': 'new Playerjs({file:"https://cdn.example/final.m3u8",})',
};

async function relayLoop(deviceHeaders) {
  const env = { RELAY_HOSTS: 'uafix.net,ashdi.vip,api.datavex.ws,anitube.in.ua', DISABLED_SOURCES: '' };
  const q = new URLSearchParams({ source: 'anitube', title: 'Тест', year: '2020', type: 'movie', is_anime: '1', device: '1' });
  if (deviceHeaders) q.set('device_headers', '1');
  const pages = {};
  let playlistsNeed = null;
  for (let round = 0; round < 8; round++) {
    const r = await handleApi(new Request(`http://local/api/find?${q}`, { method: 'POST', body: JSON.stringify({ pages }) }), env);
    const data = await r.json();
    const res = data.results[0];
    if (!res.need) return { res, playlistsNeed };
    for (const n of res.need) {
      if (n.url === PLAYLISTS) playlistsNeed = n;
      pages[n.url] = FIXTURES[n.url] || '';
    }
  }
  throw new Error('relay did not finish');
}

test('find via API relay: playlists need carries headers (Android)', async () => {
  const { res, playlistsNeed } = await relayLoop(true);
  assert.equal(playlistsNeed.headers.Referer, PAGE);
  assert.equal(playlistsNeed.headers['X-Requested-With'], 'XMLHttpRequest');
  assert.equal(res.content.streams[0].file, 'https://cdn.example/final.m3u8');
});

test('find via API relay: playlists need carries only X-Requested-With (TV)', async () => {
  const { res, playlistsNeed } = await relayLoop(false);
  assert.equal(playlistsNeed.headers['X-Requested-With'], 'XMLHttpRequest');
  assert.ok(!('Referer' in playlistsNeed.headers));
  assert.equal(res.content.streams[0].file, 'https://cdn.example/final.m3u8');
});

test('source declares relayHeaders for AniTube only', () => {
  assert.deepEqual(anitube.relayHeaders, ['Referer', 'X-Requested-With']);
  assert.deepEqual(anitube.hosts, ['anitube.in.ua', 'ashdi.vip']);
});

// the real shape of the answer (shortened): voices > studios > players
const tree = (items) =>
  JSON.stringify({
    success: true,
    response:
      '<div><ul><li data-id="0_0">ОЗВУЧЕННЯ</li><li data-id="0_1">СУБТИТРИ</li></ul><ul><li data-id="0_0_0">НЛО</li><li data-id="0_1_0">Студія</li></ul>' +
      '<ul><li data-id="0_0_0_0">ПЛЕЄР ASHDI</li><li data-id="0_0_0_1">ПЛЕЄР MOON</li><li data-id="0_1_0_0">ПЛЕЄР ASHDI</li></ul></div><ul>' +
      items.map(([u, id, label]) => `<li data-file="${u}" data-id="${id}">${label}</li>`).join('') +
      '</ul>',
  });

test('playlists tree: voices from labels, ashdi players only', () => {
  const html = JSON.parse(tree([
    ['https://ashdi.vip/vod/1', '0_0_0_0', '1 серія'],
    ['https://ashdi.vip/vod/2', '0_0_0_0', '2 серія'],
    ['https://moonanime.net/iframe/x', '0_0_0_1', '1 серія'],
    ['https://ashdi.vip/vod/3', '0_1_0_0', '1 серія'],
    ['https://ashdi.vip.example.com/vod/4', '0_0_0_0', '3 серія'],
  ])).response;
  assert.deepEqual(playlistItems(html), [
    { voice: 'НЛО', episode: 1, url: 'https://ashdi.vip/vod/1' },
    { voice: 'НЛО', episode: 2, url: 'https://ashdi.vip/vod/2' },
    { voice: 'Студія (субтитри)', episode: 1, url: 'https://ashdi.vip/vod/3' },
  ]);
});

test('playlists tree: series are lazy, films are resolved, a series is not a film', async () => {
  const none = { get: async () => { throw new Error('no fetch expected'); } };
  const two = tree([['https://ashdi.vip/vod/1', '0_0_0_0', '1 серія'], ['https://ashdi.vip/vod/2', '0_0_0_0', '2 серія']]);
  const eps = await streamsFromPlaylists(none, two, PAGE, 'tv');
  assert.equal(eps.length, 2);
  assert.ok(!eps[0].file && eps[0].link.startsWith('https://ashdi.vip/vod/1#'));
  assert.deepEqual(await streamsFromPlaylists(none, two, PAGE, 'movie'), []);
  const ctx = { get: async () => 'new Playerjs({file:"https://cdn.example/f.m3u8",})' };
  const [film] = await streamsFromPlaylists(ctx, tree([['https://ashdi.vip/vod/9', '0_0_0_0', 'ФІЛЬМ']]), PAGE, 'movie');
  assert.deepEqual([film.voice, film.file], ['НЛО', 'https://cdn.example/f.m3u8']);
  const [ep] = await anitube.resolve(eps[0].link, ctx);
  assert.deepEqual([ep.voice, ep.file], ['НЛО', 'https://cdn.example/f.m3u8']);
  assert.deepEqual(await anitube.resolve('http://192.168.0.1/#x', none), []);
});

test('a missing player page is reported to the relay, not swallowed', async () => {
  const ctx = { get: async (u) => { throw new NeedFetchError(u); } };
  await assert.rejects(() => streamsFromPlaylists(ctx, tree([['https://ashdi.vip/vod/9', '0_0_0_0', 'ФІЛЬМ']]), PAGE), NeedFetchError);
});

// DLE's do=search needs the pager params, or it returns the empty search shell — no results.
test('search URL carries the DLE pager params and the encoded query', () => {
  const u = searchUrl('Монолог травниці');
  assert.match(u, /[?&]do=search\b/);
  assert.match(u, /[?&]subaction=search\b/);
  assert.match(u, /[?&]search_start=0\b/);
  assert.match(u, /[?&]full_search=0\b/);
  assert.match(u, /[?&]result_from=1\b/);
  assert.ok(u.includes('story=' + encodeURIComponent('Монолог травниці')));
});

// playlists.php wants the token as user_hash, but DLE emits it as dle_login_hash for guests.
test('user hash comes from dle_login_hash first, else other token forms, else empty', () => {
  assert.equal(userHashOf("var dle_login_hash = '" + HASH + "';"), HASH);
  // dle_login_hash wins even when a user_hash field is also on the page
  assert.equal(userHashOf('<input name="user_hash" value="deadbeef"><script>var dle_login_hash="' + HASH + '"</script>'), HASH);
  assert.equal(userHashOf('user_hash: "abc123_X-"'), 'abc123_X-');
  assert.equal(userHashOf('<input name="user_hash" value="field0ne">'), 'field0ne');
  assert.equal(userHashOf('<p>no hash anywhere on this page</p>'), '');
});

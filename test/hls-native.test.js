// plugin/ua.js: items for Lampa's player. Direct ashdi HLS links get hls_type 'native' in the
// Android app only: ashdi segments allow just their own origin in CORS, hls.js cannot load them,
// and Lampa takes hls.js on Chrome > 120 unless the item asks for the WebView's own HLS.
// The plugin is one browser script, so the functions under test are cut out of it by name.
// Run: node --test test/hls-native.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { parse } from 'acorn';

const src = await readFile(new URL('../plugin/ua.js', import.meta.url), 'utf8');

// source text of the named top-level declarations of the plugin, wherever they are nested
function cut(names) {
  const found = {};
  (function walk(node) {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'FunctionDeclaration' && names.includes(node.id.name)) found[node.id.name] = src.slice(node.start, node.end);
    if (node.type === 'VariableDeclaration' && node.declarations.some((d) => names.includes(d.id.name))) {
      for (const d of node.declarations) if (names.includes(d.id.name)) found[d.id.name] = 'var ' + src.slice(d.start, d.end) + ';';
    }
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') walk(v);
    }
  })(parse(src, { ecmaVersion: 5 }));
  for (const n of names) assert.ok(found[n], `plugin/ua.js has no ${n}`);
  return names.map((n) => found[n]).join('\n');
}

// the plugin's own code for a player item, run against a stub of Lampa
function plugin({ android, proxy = 'auto', device = null }) {
  const sandbox = {
    Lampa: {
      Platform: { is: (name) => name === 'android' && android },
      Storage: { get: (key, def) => (key === 'ua_online_proxy' ? proxy : def) },
    },
    deviceState: device,
    api: () => 'https://worker.example',
  };
  vm.runInNewContext(cut(['PROXY_HOSTS', 'isAndroid', 'needProxy', 'videoUrl', 'nativeHls', 'fillItem']), sandbox);
  return (s) => {
    const data = {};
    sandbox.fillItem(data, s);
    return data;
  };
}

const ASHDI = 'https://ashdi.vip/video30/2/new/zootopia_2016_bdremux_1080p_ukreng_utopia_230270/hls/DKuXi3CHjuRfkhH+BoU=/index.m3u8';
const HDVB = 'https://s30.hdvbua.pro/media2/hls/films/zootopia_2016_bdrip_1080p_40001/hls/index.m3u8';
const COLLAPS = 'https://abc.interkh.com/x/y/master.m3u8';

test('Android app: a direct ashdi HLS link asks for the native player', () => {
  const item = plugin({ android: true, device: true })({ file: ASHDI, quality: { '1080p': ASHDI }, subtitles: [{ label: 'Українські', url: 'https://ashdi.vip/s.vtt' }] });
  assert.equal(item.url, ASHDI);
  assert.equal(item.hls_type, 'native');
  // quality and subtitles go on as before
  assert.equal(item.quality['1080p'], ASHDI);
  assert.equal(item.subtitles.length, 1);
  // also before the device probe has answered, and on a node of ashdi
  assert.equal(plugin({ android: true })({ file: ASHDI }).hls_type, 'native');
  assert.equal(plugin({ android: true })({ file: 'https://jk29ocmjeoyql3tj.ashdi.vip/content/stream/new/x_2016/hls/1080/index.m3u8' }).hls_type, 'native');
});

test('Android app: other hosts and non-HLS files keep hls.js (audio tracks, adaptive quality)', () => {
  const item = plugin({ android: true, device: true });
  assert.equal(item({ file: HDVB }).hls_type, undefined);
  assert.equal(item({ file: COLLAPS, audio: ['Укр'] }).hls_type, undefined);
  assert.equal(item({ file: 'https://ashdi.vip/video/film.mp4' }).hls_type, undefined);
  // a ready-made master for Tizen is not an ashdi link
  assert.equal(item({ file: COLLAPS, _m3u8: 'https://worker.example/api/m3u8?v=1' }).hls_type, undefined);
});

test('Android app with the proxy forced on: the link goes through the server, hls.js can load it', () => {
  const item = plugin({ android: true, device: true, proxy: 'on' })({ file: ASHDI });
  assert.equal(item.url, 'https://worker.example/api/hls?u=' + encodeURIComponent(ASHDI));
  assert.equal(item.hls_type, undefined);
});

test('TVs (Tizen, webOS) and browsers are left as they were', () => {
  // TV: the device fetches pages itself, direct link, Lampa picks the player
  const tv = plugin({ android: false, device: true })({ file: ASHDI });
  assert.equal(tv.url, ASHDI);
  assert.equal(tv.hls_type, undefined);
  // desktop browser: through the server
  const web = plugin({ android: false, device: false })({ file: ASHDI });
  assert.equal(web.url, 'https://worker.example/api/hls?u=' + encodeURIComponent(ASHDI));
  assert.equal(web.hls_type, undefined);
});

// plugin/ua.js: items for Lampa's player. Direct ashdi HLS links get hls_type 'native' in the
// Android app only: ashdi segments allow just their own origin in CORS, hls.js cannot load them,
// and Lampa takes hls.js on Chrome > 120 unless the item asks for the WebView's own HLS.
// For such an item Lampa's <video> also loses its crossorigin attribute and never seeks while
// paused (plainVideo): without the first the WebView's HLS fails, without the second every seek
// takes minutes.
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

const CODE = cut(['PROXY_HOSTS', 'isAndroid', 'needProxy', 'videoUrl', 'nativeHls', 'plainVideo', 'patchNativeVideo', 'fillItem']);

// the plugin's own code, run against a stub of Lampa
function sandboxOf({ android, proxy = 'auto', device = null, normalization = false }) {
  const follow = (list) => ({ follow: (name, fn) => list.push([name, fn]) });
  const playerEvents = [];
  const panelEvents = [];
  const sandbox = {
    playerEvents,
    panelEvents,
    Lampa: {
      Platform: { is: (name) => name === 'android' && android },
      Storage: { get: (key, def) => (key === 'ua_online_proxy' ? proxy : def), field: (key) => key === 'player_normalization' && normalization },
      Player: { playdata: () => sandbox.playing, listener: follow(playerEvents) },
      PlayerVideo: { video: () => sandbox.video },
      PlayerPanel: { listener: follow(panelEvents) },
    },
    // the browser's own currentTime of a media element
    HTMLMediaElement: function () {},
    deviceState: device,
    api: () => 'https://worker.example',
  };
  Object.defineProperty(sandbox.HTMLMediaElement.prototype, 'currentTime', {
    configurable: true,
    get() {
      return this.time;
    },
    set(t) {
      this.calls.push('seek ' + t);
      this.time = t;
    },
  });
  vm.runInNewContext(CODE, sandbox);
  return sandbox;
}

// a player item as the plugin fills it
function plugin(opts) {
  const sandbox = sandboxOf(opts);
  return (s) => {
    const data = {};
    sandbox.fillItem(data, s);
    return data;
  };
}

// Lampa's <video>, as much of it as the plugin touches
function videoOf(sandbox, { paused = true } = {}) {
  const v = Object.create(sandbox.HTMLMediaElement.prototype);
  Object.assign(v, {
    attrs: { crossorigin: 'anonymous' },
    calls: [],
    time: 0,
    paused,
    removeAttribute(name) {
      delete this.attrs[name];
    },
    play() {
      this.calls.push('play');
      this.paused = false;
    },
  });
  return v;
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

test('Android app, Lampa sound normalization on: no native player, it would be silent', () => {
  const item = plugin({ android: true, device: true, normalization: true })({ file: ASHDI });
  assert.equal(item.url, ASHDI);
  assert.equal(item.hls_type, undefined);
});

test('Android app: the <video> of an ashdi item loses crossorigin and seeks only while playing', () => {
  const sandbox = sandboxOf({ android: true, device: true });
  sandbox.playing = {};
  sandbox.fillItem(sandbox.playing, { file: ASHDI });
  const v = (sandbox.video = videoOf(sandbox));
  sandbox.plainVideo();
  assert.equal('crossorigin' in v.attrs, false);
  // Lampa: pause(), currentTime = …, play() — the seek must not find the video paused
  v.currentTime = 989;
  assert.deepEqual(v.calls, ['play', 'seek 989']);
  assert.equal(v.currentTime, 989);
  // already playing: just the seek
  v.currentTime = 1200;
  assert.deepEqual(v.calls, ['play', 'seek 989', 'seek 1200']);
  // the same <video> is not wrapped twice
  sandbox.plainVideo();
  v.paused = true;
  v.currentTime = 30;
  assert.deepEqual(v.calls.slice(3), ['play', 'seek 30']);
  // after a quality switch the item's link is a quality playlist of ashdi: the next <video> too
  sandbox.playing.url = 'https://ashdi.vip/video30/2/new/zootopia_2016_bdremux_1080p_ukreng_utopia_230270/hls/720/DKuXi3CHjuRfkhH+BoU=/index.m3u8';
  const next = (sandbox.video = videoOf(sandbox));
  sandbox.plainVideo();
  assert.equal('crossorigin' in next.attrs, false);
});

test('Android app: the <video> of other items is left alone', () => {
  const sandbox = sandboxOf({ android: true, device: true });
  const untouched = (playing) => {
    sandbox.playing = playing;
    const v = (sandbox.video = videoOf(sandbox));
    sandbox.plainVideo();
    v.currentTime = 60;
    assert.equal(v.attrs.crossorigin, 'anonymous');
    assert.deepEqual(v.calls, ['seek 60']);
  };
  // another host of ours, with hls.js
  const hdvb = {};
  sandbox.fillItem(hdvb, { file: HDVB });
  untouched(hdvb);
  // somebody else's item: an ashdi link without our mark, a marked link of another host
  untouched({ url: ASHDI });
  untouched({ url: COLLAPS, hls_type: 'native' });
  // nothing is playing, no <video> yet
  sandbox.playing = null;
  sandbox.video = null;
  sandbox.plainVideo();
});

test('the player is watched in the Android app only', () => {
  const android = sandboxOf({ android: true, device: true });
  android.patchNativeVideo();
  assert.deepEqual(android.playerEvents.map((e) => e[0]), ['ready']);
  assert.deepEqual(android.panelEvents.map((e) => e[0]), ['quality']);
  assert.equal(android.playerEvents[0][1], android.plainVideo);
  for (const opts of [{ android: false, device: true }, { android: false, device: false }]) {
    const other = sandboxOf(opts);
    other.patchNativeVideo();
    assert.equal(other.playerEvents.length + other.panelEvents.length, 0);
  }
});

/*!
 * UA Онлайн — плагін для Lampa: фільми, серіали й аніме українською.
 * Джерела парсяться сервером (Cloudflare Worker / локальний dev-сервер), відео грає напряму.
 */
(function () {
  'use strict';

  if (window.ua_online_plugin) return;
  window.ua_online_plugin = true;

  var VERSION = '0.6.21';
  var API = "https://lampa-ua.lampa-ua.workers.dev";
  if (API.indexOf('__') === 0) {
    try {
      var cs = document.currentScript && document.currentScript.src;
      API = cs ? cs.split('/').slice(0, 3).join('/') : '';
    } catch (e) {
      API = '';
    }
  }
  var STORAGE_API = 'ua_online_api';
  function api() {
    var custom = String(Lampa.Storage.get(STORAGE_API, '') || '').replace(/\/+$/, '');
    if (!/^https?:\/\//.test(custom)) custom = '';
    return custom || API;
  }

  var ICON =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M2 5.5A2.5 2.5 0 0 1 4.5 3h15A2.5 2.5 0 0 1 22 5.5v6.5H2z" fill="#0057B7"/><path d="M2 12h20v6.5a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 18.5z" fill="#FFD700"/><path d="M10 8.5v7l5.5-3.5z" fill="#fff"/></svg>';

  // ---------- helpers ----------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function qs(obj) {
    var out = [];
    for (var k in obj) {
      if (obj[k] === undefined || obj[k] === null || obj[k] === '') continue;
      out.push(encodeURIComponent(k) + '=' + encodeURIComponent(obj[k]));
    }
    return out.join('&');
  }
  function uniq(arr) {
    var seen = {};
    return arr.filter(function (x) {
      if (seen[x]) return false;
      seen[x] = 1;
      return true;
    });
  }
  function isUa(voice) {
    var l = String(voice || '').toLowerCase();
    if (/(^|[^a-zа-яі])(рус|rus|ru)([^a-zа-яі]|$)|русск|російськ/.test(l)) return false;
    return true;
  }
  // 'ua' | 'ru' | 'orig' for a voice label
  function audioKind(voice) {
    var l = String(voice || '').toLowerCase();
    if (!isUa(voice)) return 'ru';
    if (/оригінал|оригинал|original|субтитр|subtitles?\b|(^|[^a-z])subs?([^a-z]|$)/.test(l)) return 'orig';
    return 'ua';
  }

  function subLangs(list) {
    var out = [];
    (list || []).forEach(function (t) {
      var l = String((t && (t.language || t.label)) || '').toLowerCase();
      var name = /^uk|укр|ukr|ua\b/.test(l) ? 'укр' : /^en|англ|eng/.test(l) ? 'англ' : /^ru|рус|rus/.test(l) ? 'рос' : '';
      if (name && out.indexOf(name) < 0) out.push(name);
    });
    return out.join(', ');
  }

  function isAnime(movie) {
    var genres = (movie.genres || []).map(function (g) {
      return g.id;
    });
    if (movie.genre_ids) genres = genres.concat(movie.genre_ids);
    var animation = genres.indexOf(16) >= 0;
    var asian = ['ja', 'zh', 'ko'].indexOf(movie.original_language) >= 0;
    return animation && asian;
  }
  // Some video hosts (ashdi.vip) restrict CORS on segments to their own origin. hls.js in the
  // browser / TV web apps then can't load them, so those go through the plugin server.
  // The Android app gets direct links: its external players have no CORS, and for the built-in
  // one the item is marked for the WebView's own HLS (nativeHls below).
  var PROXY_HOSTS = /^https:\/\/([a-z0-9-]+\.)*ashdi\.vip\//i;
  function needProxy() {
    var mode = Lampa.Storage.get('ua_online_proxy', 'auto');
    if (mode === 'on') return true;
    if (mode === 'off') return false;
    // TV apps and Android load video cross-origin without CORS checks; only desktop browsers need it
    if (deviceState === true) return false;
    return !isAndroid();
  }
  // Collaps CDN on Samsung Tizen (AVPlay): links are bound to the User-Agent that opened the embed
  // page (the TV's own browser), while AVPlay sends its own; and AVPlay plays only the DEFAULT audio
  // rendition of an HLS master, switching gives silence.
  var COLLAPS_CDN = /^https:\/\/[a-z0-9.-]+\.interkh\.com\//i;
  function hasAvplay() {
    try {
      return typeof webapis !== 'undefined' && !!webapis.avplay;
    } catch (e) {
      return false;
    }
  }
  var avplayPatched = false;
  function patchAvplay() {
    if (avplayPatched || !hasAvplay()) return;
    avplayPatched = true;
    try {
      var av = webapis.avplay;
      var open = av.open;
      av.open = function (u) {
        var r = open.apply(av, arguments);
        // the TV's own browser User-Agent, the one the embed page was opened with
        if (COLLAPS_CDN.test(u || '') || String(u || '').indexOf('/api/m3u8?') > 0) {
          try {
            av.setStreamingProperty('USER_AGENT', navigator.userAgent);
          } catch (e) {}
        }
        return r;
      };
    } catch (e) {}
  }
  function needsMaster(s) {
    return hasAvplay() && s && s.audio && COLLAPS_CDN.test(s.file || '');
  }
  // reads the master on the TV and asks the API for a short one with the Ukrainian track as DEFAULT;
  // the playlists and segments still come straight from the CDN
  function buildMaster(s, cb) {
    if (s._m3u8) return cb();
    var x = new XMLHttpRequest();
    var done = false;
    function fin() {
      if (done) return;
      done = true;
      cb();
    }
    try {
      x.open('GET', s.file, true);
      x.timeout = 12000;
      x.onload = function () {
        try {
          var lines = String(x.responseText || '').split(/\r?\n/);
          var want = -1;
          for (var n = 0; n < (s.audio || []).length; n++) {
            if (/укр|ukr|\bua\b/i.test(s.audio[n])) {
              want = n;
              break;
            }
          }
          var inf = null;
          var video = null;
          var bw = -1;
          for (var i = 0; i < lines.length; i++) {
            if (/^#EXT-X-STREAM-INF/.test(lines[i])) {
              var b = +((lines[i].match(/BANDWIDTH=(\d+)/) || [])[1] || 0);
              if (b > bw && /AUDIO="/.test(lines[i]) && lines[i + 1] && !/^#/.test(lines[i + 1])) {
                bw = b;
                inf = lines[i];
                video = lines[i + 1].trim();
              }
            }
          }
          if (!inf) return fin();
          var group = (inf.match(/AUDIO="([^"]+)"/) || [])[1];
          var audio = null;
          var first = null;
          for (var j = 0; j < lines.length; j++) {
            var l = lines[j];
            if (!/^#EXT-X-MEDIA:/.test(l) || !/TYPE=AUDIO/.test(l) || l.indexOf('GROUP-ID="' + group + '"') < 0) continue;
            var name = (l.match(/NAME="([^"]+)"/) || [])[1] || '';
            var m = name.match(/(\d+)$/);
            if (want >= 0 && m && +m[1] === want) audio = l;
            if (!first && /LANGUAGE="uk"/.test(l)) first = l;
          }
          audio = audio || first;
          if (!audio) return fin();
          var au = (audio.match(/URI="([^"]+)"/) || [])[1];
          if (!au || !COLLAPS_CDN.test(video) || !COLLAPS_CDN.test(au)) return fin();
          var res = (inf.match(/RESOLUTION=(\d+x\d+)/) || [])[1];
          var codecs = (inf.match(/CODECS="([^"]+)"/) || [])[1];
          s._m3u8 =
            api() + '/api/m3u8?v=' + encodeURIComponent(video) + '&a=' + encodeURIComponent(au) + '&n=ukr&bw=' + bw + (res ? '&res=' + res : '') + (codecs ? '&c=' + encodeURIComponent(codecs) : '');
        } catch (e) {}
        fin();
      };
      x.onerror = fin;
      x.ontimeout = fin;
      x.send();
    } catch (e) {
      fin();
    }
  }

  function videoUrl(u) {
    if (u && PROXY_HOSTS.test(u) && needProxy()) return api() + '/api/hls?u=' + encodeURIComponent(u);
    return u;
  }
  // Lampa's built-in player takes hls.js whenever Chrome is newer than 120, also in the Android
  // app's WebView, and hls.js cannot load ashdi segments there (CORS, see PROXY_HOSTS): the video
  // hangs at 0:00 with no error. An item marked hls_type 'native' is played by the WebView itself
  // when it can play HLS. Only the Android app and only direct ashdi links: on other hosts hls.js
  // works and is what switches audio tracks (Collaps: the Ukrainian one) and adapts the quality;
  // Tizen, webOS and browsers keep Lampa's own choice.
  // Not with Lampa's sound normalization on: it routes the sound through Web Audio, which gives
  // silence for a video loaded without CORS (see plainVideo).
  function nativeHls(u) {
    return typeof u === 'string' && /\.m3u8/i.test(u) && PROXY_HOSTS.test(u) && isAndroid() && !Lampa.Storage.field('player_normalization');
  }
  // The mark alone is not enough: the WebView's own HLS needs two more things from Lampa's <video>
  // (measured on WebView 138).
  // 1. No crossorigin attribute. Lampa sets "anonymous", the WebView then asks for the segments
  //    with CORS as well and gives up with MEDIA_ERR_SRC_NOT_SUPPORTED.
  // 2. No seeking while paused. Such a seek reads through every segment on the way to the new
  //    position (a minute for the 16th minute of a film, two for the 50th), and Lampa pauses
  //    before every seek: resuming, rewinding, switching the quality. Started first, the same
  //    seek takes a second or two; Lampa calls play() after each of its seeks anyway.
  // Lampa makes a new <video> for every item and for every quality switch.
  function plainVideo() {
    try {
      var d = Lampa.Player.playdata();
      var v = Lampa.PlayerVideo.video();
      if (!d || d.hls_type !== 'native' || !nativeHls(d.url) || !v || !v.removeAttribute || v.ua_plain) return;
      v.ua_plain = true;
      v.removeAttribute('crossorigin');
      var time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
      if (!time || !time.set) return;
      Object.defineProperty(v, 'currentTime', {
        configurable: true,
        get: function () {
          return time.get.call(v);
        },
        set: function (t) {
          if (v.paused) {
            try {
              var p = v.play();
              if (p && p['catch']) p['catch'](function () {});
            } catch (e) {}
          }
          time.set.call(v, t);
        }
      });
    } catch (e) {}
  }
  // 'ready' comes when the <video> of a new item exists and its link is not loaded yet; 'quality'
  // after Lampa's own handler has made the next <video>, still before the WebView starts loading.
  function patchNativeVideo() {
    if (!isAndroid() || !Lampa.Player.listener || !Lampa.PlayerPanel || !Lampa.PlayerPanel.listener) return;
    Lampa.Player.listener.follow('ready', plainVideo);
    Lampa.PlayerPanel.listener.follow('quality', plainVideo);
  }

  function yearOf(movie) {
    return ((movie.release_date || movie.first_air_date || '') + '').slice(0, 4);
  }

  // Lampa's Explorer fills the fields a card lacks with placeholders («Фильм не найден»,
  // «Комедия/Боевик/Драма», a stub overview) and writes them into the card object itself, so
  // TV-show cards (name, no title) from the history got them. Drop such placeholders.
  var STUB_TITLE = 'Фильм не найден';
  function repairCard(c) {
    if (!c || typeof c !== 'object') return c;
    if (c.title === STUB_TITLE) delete c.title;
    if (c.original_title === '' && c.original_name) delete c.original_title;
    if (/^Этот фильм мог бы быть интересным/.test(c.overview || '')) delete c.overview;
    var g = c.genres;
    if (g && g.length === 3 && g[0].name === 'Комедия' && g[1].name === 'Боевик' && g[2].name === 'Драма' && !g[0].id) delete c.genres;
    if (c.img === './img/img_broken.svg') delete c.img;
    return c;
  }

  function repairFavorites() {
    try {
      ['history', 'book', 'like', 'wath', 'look', 'viewed', 'scheduled', 'continued', 'thrown'].forEach(function (t) {
        (Lampa.Favorite.get({ type: t }) || []).forEach(repairCard);
      });
    } catch (e) {}
  }

  // Ukrainian title from TMDB regardless of interface language.
  function loadMeta(movie, done) {
    var type = movie.name || movie.first_air_date ? 'tv' : 'movie';
    var own = movie.title || movie.name;
    var meta = {
      title: own && !/не найден|не знайдено|not found/i.test(own) ? own : movie.original_title || movie.original_name,
      original_title: movie.original_title || movie.original_name,
      year: yearOf(movie),
      type: type,
      tmdb_id: movie.id,
      imdb_id: movie.imdb_id || '',
      is_anime: isAnime(movie) ? 1 : 0,
    };
    if (!movie.id || (movie.source && movie.source !== 'tmdb' && movie.source !== 'cub')) return done(meta);
    var net = new Lampa.Reguest();
    net.timeout(7000);
    var url = Lampa.TMDB.api(
      type + '/' + movie.id + '?api_key=' + Lampa.TMDB.key() + '&language=uk&append_to_response=alternative_titles,external_ids,translations'
    );
    net.silent(
      url,
      function (j) {
        if (j) {
          meta.ui = {
            title: j.title || j.name || '',
            genres: (j.genres || []).map(function (g) {
              return g.name;
            }),
            overview: j.overview || '',
          };
          var t = j.title || j.name;
          // some TMDB proxies answer «Фильм не найден» for titles they don't have yet
          if (t && !/не найден|не знайдено|not found/i.test(t)) meta.title = t;
          meta.original_title = j.original_title || j.original_name || meta.original_title;
          // the card's date can be a local re-release (Hocus Pocus 2: 2024 instead of 2022)
          var y = ((j.release_date || j.first_air_date || '') + '').slice(0, 4);
          if (/^\d{4}$/.test(y)) meta.year = y;
          if (j.imdb_id) meta.imdb_id = j.imdb_id;
          else if (j.external_ids && j.external_ids.imdb_id) meta.imdb_id = j.external_ids.imdb_id;
          var alts = (j.alternative_titles && (j.alternative_titles.titles || j.alternative_titles.results)) || [];
          var names = alts
            .filter(function (a) {
              return ['UA', 'US', 'GB'].indexOf(a.iso_3166_1) >= 0;
            })
            .map(function (a) {
              return a.title;
            });
          // the English title first: anime sites name things differently in Ukrainian
          // («отоме гейм» / «отоме-грі»), but search by English titles too
          var tr = (j.translations && j.translations.translations) || [];
          for (var ti = 0; ti < tr.length; ti++) {
            var d = tr[ti].data || {};
            var en = tr[ti].iso_639_1 === 'en' && (d.title || d.name);
            if (en && names.indexOf(en) < 0) {
              names.unshift(en);
              break;
            }
          }
          meta.alt_titles = names.slice(0, 4).join('|');
          if (!meta.is_anime && j.genres) meta.is_anime = isAnime({ genres: j.genres, original_language: j.original_language }) ? 1 : 0;
        }
        done(meta);
      },
      function () {
        done(meta);
      }
    );
  }


  // ---------- device relay ----------
  // Some sites (uafix.net, ashdi.vip) block the plugin server's datacenter IPs. Lampa apps on
  // TVs (Tizen/webOS) and Android can fetch any site themselves, from the viewer's home IP,
  // so the server asks the device for those pages and parses them. Desktop browsers can't
  // (CORS), so such sources are hidden there.
  var deviceState = null; // null = unknown, true/false after the probe
  var deviceWaiters = [];

  function isAndroid() {
    try {
      return Lampa.Platform.is('android');
    } catch (e) {
      return false;
    }
  }

  function xhrGet(url, ok, fail, timeout) {
    try {
      var x = new XMLHttpRequest();
      x.open('GET', url, true);
      x.timeout = timeout || 15000;
      x.onload = function () {
        if (x.status >= 200 && x.status < 400 && x.responseText) ok(x.responseText);
        else fail(x.status || 'error');
      };
      x.onerror = function () {
        fail('network');
      };
      x.ontimeout = function () {
        fail('timeout');
      };
      x.send();
    } catch (e) {
      fail(String(e));
    }
  }

  // LAN proxy (tools/lan-proxy, address in the settings): XHR on TVs cannot set Referer or
  // User-Agent, so the few requests that need them go through a small server in the home
  // network. It only knows these hosts; everything else is still loaded directly.
  var LAN_KEY = 'ua_online_lan_proxy';
  var LAN_HOSTS = /^(https:\/\/anitube\.in\.ua|http:\/\/filmixapp\.(cyou|vip))\//i;
  var lanState = { url: '', ok: false, t: 0 };

  function lanProxy() {
    var u = String(Lampa.Storage.get(LAN_KEY, '') || '').replace(/\s+/g, '').replace(/\/+$/, '');
    if (!u) return '';
    return /^https?:\/\//i.test(u) ? u : 'http://' + u;
  }

  // cb(true) when the proxy is set and answers; remembered for 5 minutes (a failure: 30 seconds)
  function lanReady(cb, fresh) {
    var u = lanProxy();
    if (!u || isAndroid()) return cb(false);
    var age = Date.now() - lanState.t;
    if (!fresh && lanState.url === u && age < (lanState.ok ? 300000 : 30000)) return cb(lanState.ok);
    function done(v) {
      lanState = { url: u, ok: v, t: Date.now() };
      cb(v);
    }
    xhrGet(
      u + '/health',
      function (text) {
        done(/"ua-lan-proxy"/.test(text));
      },
      function () {
        done(false);
      },
      3000
    );
  }

  // Proxy address for a request whose headers XHR cannot set; '' = load it directly.
  function lanUrl(url, headers) {
    var u = lanProxy();
    if (!u || !lanState.ok || lanState.url !== u || !LAN_HOSTS.test(url) || !headers) return '';
    var h = {};
    for (var k in headers) if (Object.prototype.hasOwnProperty.call(headers, k)) h[k.toLowerCase()] = headers[k];
    if (!h.referer && !h['user-agent']) return '';
    var q = { url: url, ua: h['user-agent'] || 'UA-Online-Lampa/' + VERSION };
    if (h.referer) q.referer = h.referer;
    if (h.accept) q.accept = h.accept;
    if (h['x-requested-with']) q.xrw = 1;
    return u + '/fetch?' + qs(q);
  }

  // Loads a page on the device. cb(status, text); status 0 = network error.
  // Cookies go along (withCredentials), so a UAFlix login made in the settings applies.
  function deviceRequest(url, post, cb, headers) {
    if (isAndroid()) {
      var net = new Lampa.Reguest();
      net.timeout(15000);
      var reqParams = { dataType: 'text' };
      // Only allowlisted headers from the server: our own User-Agent/Accept, plus
      // AniTube's ajax endpoint (anitube.in.ua only), which answers 403 without the
      // page's Referer and X-Requested-With. Never Origin or Cookie.
      var host = (String(url).match(/^https?:\/\/([^\/]+)/) || [])[1] || '';
      var pageHeaders = host === 'anitube.in.ua' || host === 'www.anitube.in.ua';
      if (headers) {
        var safe = {};
        var any = false;
        for (var hk in headers) {
          if (!Object.prototype.hasOwnProperty.call(headers, hk) || typeof headers[hk] !== 'string') continue;
          if (/^(user-agent|accept)$/i.test(hk) || (pageHeaders && /^(referer|x-requested-with)$/i.test(hk))) {
            safe[hk] = headers[hk];
            any = true;
          }
        }
        if (any) reqParams.headers = safe;
      }
      net['native'](
        url,
        function (str) {
          cb(200, typeof str === 'string' ? str : JSON.stringify(str));
        },
        function (a) {
          var code = (a && a.status) || 0;
          cb(code, (a && a.responseText) || '');
        },
        post || false,
        reqParams
      );
      return;
    }
    try {
      var x = new XMLHttpRequest();
      var viaLan = post ? '' : lanUrl(url, headers);
      x.open(post ? 'POST' : 'GET', viaLan || url, true);
      x.timeout = 15000;
      // the proxy gets no cookies
      x.withCredentials = !viaLan;
      if (post) x.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
      // XHR cannot set Referer (forbidden header; the browser sends the app's
      // origin), but AniTube's ajax endpoint accepts X-Requested-With from XHR.
      if (!viaLan && headers && typeof headers['X-Requested-With'] === 'string') {
        try {
          x.setRequestHeader('X-Requested-With', headers['X-Requested-With']);
        } catch (e) {}
      }
      x.onload = function () {
        cb(x.status || 0, x.responseText || '');
      };
      x.onerror = function () {
        // check the proxy again before the next search
        if (viaLan) lanState.t = 0;
        cb(0, '');
      };
      x.ontimeout = function () {
        cb(0, '');
      };
      x.send(post || null);
    } catch (e) {
      cb(0, '');
    }
  }

  function detectDevice(cb) {
    var mode = Lampa.Storage.get('ua_online_device', 'auto');
    if (mode === 'on') return cb(true);
    if (mode === 'off') return cb(false);
    if (deviceState !== null) return cb(deviceState);
    if (isAndroid()) {
      deviceState = true;
      return cb(true);
    }
    deviceWaiters.push(cb);
    if (deviceWaiters.length > 1) return;
    // a site without CORS headers: readable only if the app is allowed cross-origin requests
    xhrGet(
      'https://uafix.net/robots.txt',
      function () {
        finish(true);
      },
      function () {
        finish(false);
      },
      6000
    );
    function finish(v) {
      deviceState = v;
      var w = deviceWaiters;
      deviceWaiters = [];
      for (var i = 0; i < w.length; i++) w[i](v);
    }
  }

  function apiPost(path, params, body, ok, fail) {
    try {
      var x = new XMLHttpRequest();
      x.open('POST', api() + path + '?' + qs(params), true);
      x.timeout = 40000;
      x.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
      x.onload = function () {
        var j;
        try {
          j = JSON.parse(x.responseText);
        } catch (e) {
          return fail('bad json');
        }
        // outside the try: an error while drawing must not be reported as a second answer
        ok(j);
      };
      x.onerror = function () {
        fail('network');
      };
      x.ontimeout = function () {
        fail('timeout');
      };
      x.send(JSON.stringify(body || {}));
    } catch (e) {
      fail(String(e));
    }
  }

  // ---------- accounts ----------
  // Filmix: a device linked on filmix.my/consoles; {token, dev, login, pro} stays on this device
  // and goes to the plugin server with each search (POST body), never in the URL.
  var FX_KEY = 'ua_online_filmix';
  var UAFIX_KEY = 'ua_online_uafix_user';

  function fxAuth() {
    var a = Lampa.Storage.get(FX_KEY, '');
    if (typeof a === 'string') {
      try {
        a = a ? JSON.parse(a) : null;
      } catch (e) {
        a = null;
      }
    }
    return a && a.token && a.dev ? a : null;
  }

  function authBody() {
    var b = {};
    var f = fxAuth();
    if (f) b.filmix = { token: f.token, dev: f.dev };
    return b;
  }

  function hasAuth(kind) {
    return kind === 'filmix' ? !!fxAuth() : true;
  }

  function fxDev() {
    var d = Lampa.Storage.get('ua_online_filmix_dev', '');
    if (!d) {
      d = '';
      for (var i = 0; i < 16; i++) d += '0123456789abcdef'.charAt(Math.floor(Math.random() * 16));
      Lampa.Storage.set('ua_online_filmix_dev', d);
    }
    return d;
  }

  function fxStatus() {
    var f = fxAuth();
    if (!f) return 'Не прив\'язано. Потрібен акаунт filmix.my (HD — з PRO)';
    return 'Прив\'язано' + (f.login ? ': ' + f.login : '') + (f.pro ? ' · PRO' : ' · до 720p');
  }

  function fxLink(onChange) {
    var dev = fxDev();
    relayCall('/api/filmix/link', {}, function (j) { return j; }, function (j) {
      if (!j || !j.code || !j.token) return Lampa.Noty.show('Filmix: ' + ((j && j.error) || 'не вдалося отримати код'));
      var closed = false;
      var timer;
      var body = $(
        '<div class="ua-fx-link">' +
          '<div>1. На телефоні чи комп\'ютері увійдіть на <b>filmix.my</b> і відкрийте <b>filmix.my/consoles</b></div>' +
          '<div>2. Введіть код:</div>' +
          '<div class="ua-fx-link__code">' + j.code + '</div>' +
          '<div class="ua-fx-link__status">Чекаю на підтвердження…</div>' +
        '</div>'
      );
      function close() {
        closed = true;
        clearTimeout(timer);
        Lampa.Modal.close();
        Lampa.Controller.toggle('settings_component');
      }
      Lampa.Modal.open({ title: 'Прив\'язка Filmix', html: body, size: 'small', onBack: close });
      var started = Date.now();
      (function poll() {
        if (closed) return;
        relayCall('/api/filmix/check', {}, function (r) { return r; }, function (r) {
          if (closed) return;
          if (r && r.linked) {
            Lampa.Storage.set(FX_KEY, { token: j.token, dev: dev, login: r.login || '', pro: !!r.pro });
            close();
            Lampa.Noty.show('Filmix прив\'язано' + (r.login ? ': ' + r.login : ''));
            if (onChange) onChange();
            return;
          }
          if (Date.now() - started > 10 * 60 * 1000) {
            body.find('.ua-fx-link__status').text('Час вийшов, спробуйте ще раз');
            return;
          }
          timer = setTimeout(poll, 5000);
        }, function () {
          timer = setTimeout(poll, 8000);
        }, { auth: { filmix: { token: j.token, dev: dev } } });
      })();
    }, function () {
      Lampa.Noty.show('Filmix: сервер плагіна недоступний');
    }, { dev: dev });
  }

  // UAFlix: some pages are for registered users. The device signs in itself (the site blocks
  // the plugin server); the site's cookies stay in the app, the password is not stored.
  function uafixLoggedIn(text) {
    return !!text && text.indexOf('js-login') < 0 && /logout/.test(text);
  }

  function uafixLogin(onChange) {
    detectDevice(function (device) {
      if (!device) return Lampa.Noty.show('Вхід у UAFlix працює лише в застосунку Lampa на ТВ чи Android');
      Lampa.Input.edit({ title: 'UAFlix: логін (не пошта)', value: '', free: true, nosave: true }, function (login) {
        if (!login) return Lampa.Controller.toggle('settings_component');
        Lampa.Input.edit({ title: 'UAFlix: пароль', value: '', free: true, nosave: true, password: true }, function (pass) {
          Lampa.Controller.toggle('settings_component');
          if (!pass) return;
          Lampa.Noty.show('UAFlix: входжу…');
          var form = 'login_name=' + encodeURIComponent(login) + '&login_password=' + encodeURIComponent(pass) + '&login=submit';
          deviceRequest('https://uafix.net/', form, function (st, text) {
            if (uafixLoggedIn(text)) return ok();
            // the answer to the form may be a redirect page: look at the home page once more
            deviceRequest('https://uafix.net/', null, function (st2, text2) {
              if (uafixLoggedIn(text2)) return ok();
              Lampa.Noty.show(st2 ? 'UAFlix: не вдалося увійти — перевірте логін і пароль' : 'UAFlix: сайт недоступний');
            });
          });
          function ok() {
            Lampa.Storage.set(UAFIX_KEY, login);
            Lampa.Noty.show('UAFlix: вхід виконано');
            if (onChange) onChange();
          }
        });
      });
    });
  }

  function uafixLogout(onChange) {
    deviceRequest('https://uafix.net/index.php?action=logout', null, function () {
      Lampa.Storage.set(UAFIX_KEY, '');
      Lampa.Noty.show('UAFlix: ви вийшли');
      if (onChange) onChange();
    });
  }

  function uniqVoices(list) {
    var seen = {};
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var v = list[i].voice || '?';
      if (!seen[v]) {
        seen[v] = 1;
        out.push(v);
      }
    }
    return out.slice(0, 6).join(' | ') + (out.length > 6 ? ' …+' + (out.length - 6) : '');
  }

  // ---------- diagnostics ----------
  // Settings → «Надіслати діагностику»: a report without tokens, passwords or e-mails goes to
  // the plugin server, the TV shows a short code to pass on. Kept there for 7 days.
  var diagBuf = [];
  function diagLog(msg) {
    try {
      diagBuf.push(new Date().toISOString().slice(11, 19) + ' ' + String(msg).slice(0, 300));
      if (diagBuf.length > 60) diagBuf.shift();
    } catch (e) {}
  }
  try {
    window.addEventListener('error', function (e) {
      diagLog('window error: ' + (e && e.message) + ' @ ' + String((e && e.filename) || '').split('?')[0] + ':' + (e && e.lineno));
    });
  } catch (e) {}

  // removes anything that may be a secret: query strings, long tokens, e-mails, key=value secrets
  function redact(v) {
    return String(v === undefined ? '' : v)
      .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>')
      .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, '<ip>')
      .replace(/\b([0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, '<ip>')
      .replace(/(token|key|pass(word)?|secret|uid|auth|account|email|login|code|hash|sign)(["']?\s*[:=]\s*["']?)[^&"'\s,}]+/gi, '$1$2<hidden>')
      .replace(/\?[^\s"']*/g, '?…')
      .replace(/[A-Za-z0-9_\-]{24,}/g, '<long>')
      .slice(0, 400);
  }

  var DIAG_KEYS = [
    'player', 'player_torrent', 'player_iptv', 'player_launch_trailers', 'video_quality_default', 'player_hls_method',
    'language', 'tmdb_lang', 'source', 'interface_size', 'light_version', 'card_interfice_type', 'card_interfice_poster',
    'interface_type', 'glass_style', 'animation', 'background', 'subtitles_start', 'subtitles_lang', 'subtitles_size',
    'subtitles_stroke', 'subtitles_backdrop', 'audio_lang', 'player_normalization', 'player_timecode', 'account_use',
    'protocol', 'proxy_tmdb', 'proxy_other', 'parser_use', 'torrserver_use', 'start_page',
    'ua_online_api', 'ua_online_proxy', 'ua_online_device',
  ];

  function diagCollect(cb) {
    // anonymous random id: tells several TVs of one viewer apart, says nothing about the owner
    var did = Lampa.Storage.get('ua_online_diag_id', '');
    if (!did) {
      did = Math.random().toString(36).slice(2, 8);
      Lampa.Storage.set('ua_online_diag_id', did);
    }
    var r = { plugin: VERSION, device: did, at: new Date().toISOString(), checks: {} };
    try {
      r.lampa = (Lampa.Manifest && Lampa.Manifest.app_version) || '';
      r.platform = (Lampa.Platform && Lampa.Platform.get && Lampa.Platform.get()) || '';
      r.ua = navigator.userAgent;
      r.screen = window.innerWidth + 'x' + window.innerHeight;
      r.origin = location.protocol + '//' + location.host;
    } catch (e) {}
    r.settings = {};
    // straight from localStorage: Lampa.Storage.get(key, default) remembers the default as the value
    DIAG_KEYS.forEach(function (k) {
      try {
        var v = window.localStorage.getItem(k);
        if (v !== null) r.settings[k] = redact(v);
      } catch (e) {}
    });
    try {
      var pl = JSON.parse(window.localStorage.getItem('plugins') || '[]');
      r.plugins = (pl || []).map(function (p) {
        return { url: redact(p.url), status: p.status, name: redact(p.name || '') };
      });
    } catch (e) {
      r.plugins = 'error: ' + e.message;
    }
    var f = fxAuth();
    r.accounts = { filmix: f ? (f.pro ? 'linked, PRO' : 'linked') : 'no', uafix: Lampa.Storage.get(UAFIX_KEY, '') ? 'yes' : 'no' };
    r.log = diagBuf.slice();
    try {
      var c = Lampa.Console && Lampa.Console['export'] && Lampa.Console['export']();
      if (c) {
        r.console = {};
        Object.keys(c).forEach(function (name) {
          if (!/error|warn|ua|онлайн|player|plugin|network|request/i.test(name) || /socket|account|sync/i.test(name)) return;
          r.console[name] = (c[name] || []).slice(0, 25).map(function (x) {
            return new Date(x.time).toISOString().slice(11, 19) + ' ' + redact(typeof x.message === 'string' ? x.message : JSON.stringify(x.message));
          });
        });
      }
    } catch (e) {}
    var left = 4;
    function step() {
      if (--left === 0) cb(r);
    }
    // the state only, not the address
    lanReady(function (ok) {
      r.checks.lan_proxy = lanProxy() ? (ok ? 'ok' : 'no answer') : 'not set';
      step();
    });
    detectDevice(function (d) {
      r.checks.device_requests = d;
      if (!d) {
        r.checks.uafix = 'skipped (no device requests)';
        return step();
      }
      deviceRequest('https://uafix.net/', null, function (st, text) {
        r.checks.uafix = 'HTTP ' + st + (st ? (uafixLoggedIn(text) ? ', logged in' : ', guest') : '');
        step();
      });
    });
    if (f) {
      relayCall('/api/filmix/check', {}, function (j) { return j; }, function (j) {
        r.checks.filmix = j && j.linked ? 'linked' + (j.pro ? ', PRO' : '') : 'not linked: ' + redact(JSON.stringify(j));
        step();
      }, function (e) {
        r.checks.filmix = 'error ' + e;
        step();
      }, { auth: { filmix: { token: f.token, dev: f.dev } } });
    } else step();
    var t0 = Date.now();
    var x = new XMLHttpRequest();
    try {
      x.open('GET', api() + '/api/health', true);
      x.timeout = 10000;
      x.onload = function () {
        r.checks.api = 'HTTP ' + x.status + ' ' + (Date.now() - t0) + 'ms';
        step();
      };
      x.onerror = x.ontimeout = function () {
        r.checks.api = 'failed';
        step();
      };
      x.send();
    } catch (e) {
      r.checks.api = 'error ' + e.message;
      step();
    }
  }

  function diagSend() {
    Lampa.Noty.show('Збираю діагностику…');
    diagCollect(function (report) {
      apiPost('/api/diag', {}, report, function (j) {
        if (!j || !j.id) return Lampa.Noty.show('Не вдалося надіслати: ' + ((j && j.error) || 'помилка сервера'));
        var body = $(
          '<div class="ua-fx-link">' +
            '<div>Діагностику надіслано. Передайте цей код автору плагіна:</div>' +
            '<div class="ua-fx-link__code">' + j.id + '</div>' +
            '<div class="ua-fx-link__status">Без токенів, паролів і пошти. Зберігається 7 днів.</div>' +
          '</div>'
        );
        Lampa.Modal.open({
          title: 'Діагностика',
          html: body,
          size: 'small',
          onBack: function () {
            Lampa.Modal.close();
            Lampa.Controller.toggle('settings_component');
          },
        });
      }, function () {
        Lampa.Noty.show('Сервер плагіна недоступний');
      });
    });
  }

  // Calls the API; while it answers {need:[{url}]}, fetch those pages on the device and retry.
  // pick(json) returns the object that may carry `need` (find: results[0], resolve: json).
  function relayCall(path, params, pick, ok, fail, extraBody) {
    var pages = {};
    var round = 0;
    detectDevice(function (device) {
      if (device) params.device = 1;
      // Android native requests can pass custom headers (e.g. honest User-Agent for Filmix)
      if (device && isAndroid()) params.device_headers = 1;
      if (!device || isAndroid()) return step();
      // on TVs the LAN proxy sets them
      lanReady(function (ok) {
        if (ok) params.device_headers = 1;
        step();
      });
    });
    function step() {
      round++;
      var body = { pages: pages, auth: authBody() };
      if (extraBody) {
        for (var k in extraBody) if (Object.prototype.hasOwnProperty.call(extraBody, k)) body[k] = extraBody[k];
      }
      apiPost(
        path,
        params,
        body,
        function (json) {
          var r = pick(json) || {};
          if (!r.need || !r.need.length) return ok(json);
          if (round >= 12 || !params.device) {
            diagLog('relay stopped: ' + path + ' ' + params.source + ' round ' + round + ' device ' + !!params.device);
            return fail('relay');
          }
          var left = r.need.length;
          r.need.forEach(function (n) {
            var hdrs = n.headers || {};
            // server already allowlists this, but keep Referer with its headers
            // (deviceRequest re-checks the host before sending it)
            if (n.referer && !hdrs.Referer) {
              hdrs = {};
              for (var hk in n.headers) if (Object.prototype.hasOwnProperty.call(n.headers, hk)) hdrs[hk] = n.headers[hk];
              hdrs.Referer = n.referer;
            }
            deviceRequest(n.url, null, function (status, text) {
              // errors go to the server too: it skips that page instead of failing the source
              pages[n.url] = status >= 200 && status < 400 && text ? text : { status: status, text: text || '' };
              if (--left === 0) step();
            }, hdrs);
          });
        },
        fail
      );
    }
  }

  // ---------- component ----------
  // Layout: Lampa.Explorer (card info on the left, files on the right) when available,
  // native-looking filter buttons on top, episodes as a 4-column grid of cards with
  // TMDB stills. Falls back to a single column on old Lampa builds without Explorer.
  var CHOICE_KEY = 'ua_online_choice';

  function loadChoice(id) {
    var all = Lampa.Storage.get(CHOICE_KEY, '{}') || {};
    if (typeof all === 'string') {
      try {
        all = JSON.parse(all);
      } catch (e) {
        all = {};
      }
    }
    return all[id] || {};
  }

  function saveChoice(id, choice) {
    if (!id) return;
    var all = Lampa.Storage.get(CHOICE_KEY, '{}') || {};
    if (typeof all === 'string') {
      try {
        all = JSON.parse(all);
      } catch (e) {
        all = {};
      }
    }
    all[id] = choice;
    // keep the map small
    var keys = Object.keys(all);
    if (keys.length > 300) delete all[keys[0]];
    Lampa.Storage.set(CHOICE_KEY, all);
  }

  function tmdbImg(path, size) {
    if (!path) return '';
    var p = 't/p/' + (size || 'w300') + path;
    try {
      return Lampa.TMDB.image(p);
    } catch (e) {
      return 'https://image.tmdb.org/' + p;
    }
  }

  function fmtMinutes(min) {
    if (!min) return '';
    var h = Math.floor(min / 60);
    var m = min % 60;
    return h ? h + ' год ' + (m ? m + ' хв' : '') : m + ' хв';
  }

  function Component(object) {
    var self = this;
    var network = new Lampa.Reguest();
    var scroll = new Lampa.Scroll({ mask: true, over: true });
    var movie = repairCard(object.movie || {});
    var explorer = null;
    var html;
    var head = $('<div class="ua-online__head"></div>');
    var grid = $('<div class="ua-online__grid"></div>');
    var meta = null;
    var sourcesList = [];
    var fallbackList = []; // asked only when every other source found nothing (YouTube)
    var fallbackOn = false;
    var results = {}; // id -> result
    var pending = 0;
    var saved = loadChoice(movie.id);
    var state = { source: null, season: null, voice: null };
    var touched = false; // the viewer picked something by hand: don't switch under them
    var episodesInfo = {}; // season -> {episode: tmdb episode}
    var cards = []; // rendered episode cards, for lazy images
    var last = null;
    var lastHead = null; // filter button to return to from the list
    var lastHeadLabel = '';
    var lastCard = null; // card to return to from the filters
    var lastPlayed = null;
    var playList = null; // the list the player's playlist was built from // the item playing / played last (also when switched inside the player)
    var destroyed = false;
    // state of the open screen for diagnostics / remote debugging (no tokens)
    window.ua_online_state = function () {
      var out = { title: meta && meta.title, type: meta && meta.type, pending: pending, source: state.source, sources: {} };
      sourcesList.forEach(function (s) {
        var r = results[s.id];
        out.sources[s.id] = !r ? 'pending' : r.content && r.content.streams ? r.content.streams.length + ' · ' + uniqVoices(r.content.streams) : r.error ? 'error: ' + String(r.error).slice(0, 120) : 'none';
      });
      return out;
    };

    if (Lampa.Explorer) {
      // a copy with the fields Explorer would otherwise fill with Russian placeholders
      var leftCard = $.extend({}, movie);
      if (!leftCard.title) leftCard.title = leftCard.name || leftCard.original_title || leftCard.original_name || '';
      if (!leftCard.genres) leftCard.genres = [];
      if (!leftCard.overview) leftCard.overview = '';
      explorer = new Lampa.Explorer($.extend({}, object, { movie: leftCard }));
      explorer.appendHead(head);
      explorer.appendFiles(scroll.render());
      html = explorer.render();
      html.addClass('ua-online ua-online--explorer');
      scroll.minus(html.find('.explorer__files-head'));
    } else {
      html = $('<div class="ua-online ua-online--plain"></div>');
      html.append(head).append(scroll.render());
      scroll.minus(head);
    }
    scroll.body().addClass('ua-online__scroll');
    scroll.append(grid);

    // Lampa also fires 'destroy' when it switches episodes (next / playlist): it destroys the
    // player and plays the next item right away. Redraw only once the player is really closed,
    // otherwise the list takes the controller and the player is gone.
    function onPlayerDestroy() {
      setTimeout(function () {
        try {
          if (Lampa.Player.opened()) return;
        } catch (e) {}
        try {
          Lampa.PlayerVideo.listener.remove('tracks', onTracks);
        } catch (e) {}
        if (!destroyed && current()) draw();
      }, 0);
    }
    try {
      Lampa.Player.listener.follow('destroy', onPlayerDestroy);
    } catch (e) {}

    this.create = function () {
      this.activity.loader(true);
      loadMeta(movie, function (m) {
        meta = m;
        if (explorer && m.ui) {
          try {
            // a break opportunity after «×» (МИСЛИВЕЦЬ×МИСЛИВЕЦЬ), long words wrap via CSS
            if (m.ui.title) html.find('.explorer-card__title').text(m.ui.title.replace(/×/g, '×\u200b')).toggleClass('small', m.ui.title.length > 50);
            if (m.ui.genres.length) html.find('.explorer-card__genres').text(m.ui.genres.slice(0, 3).join(', '));
            if (m.ui.overview) html.find('.explorer-card__descr').text(m.ui.overview);
          } catch (e) {}
        }
        fetchSources();
      });
      return this.render();
    };

    function fetchSources() {
      network.timeout(15000);
      network.silent(
        api() + '/api/sources',
        function (list) {
          detectDevice(function (device) {
            var usable = (list || []).filter(function (s) {
              if (s.animeOnly && !meta.is_anime) return false;
              if (s.device && !device) return false;
              if (s.auth && !hasAuth(s.auth)) return false;
              return !s.types || s.types.indexOf(meta.type) >= 0;
            });
            sourcesList = usable.filter(function (s) {
              return !s.fallback;
            });
            fallbackList = usable.filter(function (s) {
              return s.fallback;
            });
            if (!usable.length) return empty('Немає джерел для цього типу контенту');
            if (!sourcesList.length) startFallback();
            else {
              pending = sourcesList.length;
              sourcesList.forEach(querySource);
            }
            draw();
          });
        },
        function () {
          empty('Сервер плагіна недоступний: ' + api());
        }
      );
    }

    function querySource(src) {
      var p = {
        source: src.id,
        title: meta.title,
        original_title: meta.original_title,
        year: meta.year,
        type: meta.type,
        tmdb_id: meta.tmdb_id,
        imdb_id: meta.imdb_id,
        is_anime: meta.is_anime,
        alt_titles: meta.alt_titles,
      };
      relayCall(
        '/api/find',
        p,
        function (j) {
          return j && j.results && j.results[0];
        },
        function (j) {
          var r = j && j.results && j.results[0];
          done(src, r || { error: 'empty' });
        },
        function (err) {
          done(src, { error: String(err) });
        }
      );
    }

    // nothing anywhere: now the fallback sources (they join the list only from here on)
    function startFallback() {
      var list = fallbackList;
      fallbackList = [];
      fallbackOn = true;
      pending += list.length;
      list.forEach(function (s) {
        sourcesList.push(s);
      });
      diagLog('nothing found (' + (meta && meta.title) + '), asking ' + list.map(function (s) {
        return s.id;
      }).join(', '));
      list.forEach(querySource);
    }

    function anyContent() {
      for (var i = 0; i < sourcesList.length; i++) if (hasContent(sourcesList[i].id)) return true;
      return false;
    }

    function hasContent(id) {
      var r = results[id];
      return !!(r && r.content && r.content.streams && r.content.streams.length);
    }

    function srcName(id) {
      for (var i = 0; i < sourcesList.length; i++) if (sourcesList[i].id === id) return sourcesList[i].name;
      return (results[id] && results[id].name) || id;
    }

    function srcIndex(id) {
      for (var i = 0; i < sourcesList.length; i++) if (sourcesList[i].id === id) return i;
      return 999;
    }

    // which source to open first: one with Ukrainian voice-over before one with subtitles only, then list order
    function srcRank(id) {
      var r = results[id];
      var dub = r && r.content && (r.content.streams || []).some(function (x) {
        return audioKind(x.voice) === 'ua';
      });
      return srcIndex(id) + (dub ? 0 : 1000);
    }

    function savedSourcePending() {
      if (!saved.source) return false;
      for (var i = 0; i < sourcesList.length; i++) if (sourcesList[i].id === saved.source) return !results[saved.source];
      return false;
    }

    function done(src, r) {
      // relay retries can report twice (an answer, then a late error): the first one counts
      if (destroyed || results[src.id]) return;
      pending--;
      results[src.id] = r;
      if (r && r.content && r.content.streams) {
        r.content.streams.forEach(function (x) {
          x._src = src.id;
        });
      }
      var fell = !pending && fallbackList.length && !anyContent();
      if (fell) startFallback();
      // movies: one list of every variant from every source, no source to pick
      if (allMode()) {
        if (r && r.error) diagLog('source ' + src.id + ' (' + (meta && meta.title) + '): ' + r.error);
        if (hasContent(src.id) || !pending || fell) return draw(true);
        return drawHead();
      }
      if (r && r.error) diagLog('source ' + src.id + ' (' + (meta && meta.title) + '): ' + r.error);
      if (fell) return draw();
      if (
        !state.source ||
        (!touched && src.id === saved.source && state.source !== src.id && hasContent(src.id)) ||
        // a source higher in the list answered later: prefer it until the viewer touches anything
        (!touched && !hasContent(saved.source) && hasContent(src.id) && srcRank(src.id) < srcRank(state.source))
      ) {
        // wait a little for the source the viewer used last time
        if (savedSourcePending()) return drawHead();
        var pick = hasContent(saved.source) ? saved.source : null;
        if (!pick) {
          for (var i = 0; i < sourcesList.length; i++) {
            var id = sourcesList[i].id;
            if (hasContent(id) && (!pick || srcRank(id) < srcRank(pick))) pick = id;
          }
        }
        if (pick && pick !== state.source) {
          state.source = pick;
          resetFilters(true);
          return draw();
        }
        if (!state.source) return draw();
      }
      // list is already shown: don't steal focus, only refresh the header
      drawHead();
    }

    function allMode() {
      return !!meta && meta.type === 'movie';
    }

    function current() {
      if (allMode()) {
        var all = [];
        var seenFile = {};
        var perLabel = {};
        sourcesList.forEach(function (src) {
          if (!hasContent(src.id)) return;
          streamsOf(results[src.id].content).forEach(function (x) {
            // the same video from several sources (KinoUkr, KinoTron, Klon UA share ashdi files): one row,
            // under the source higher in the list
            var f = fileKey(x);
            if (f) {
              if (seenFile[f]) return;
              seenFile[f] = 1;
            }
            // two rows of one source with the same voice: «Klon UA», «Klon UA · 2»
            var lk = src.id + '|' + voiceOf(x);
            perLabel[lk] = (perLabel[lk] || 0) + 1;
            x._n = perLabel[lk] > 1 ? perLabel[lk] : 0;
            all.push(x);
          });
        });
        if (!all.length) return null;
        // Ukrainian first, otherwise in source order
        var ua = all.filter(function (x) {
          return audioKind(x.voice) === 'ua';
        });
        return {
          streams: ua.concat(
            all.filter(function (x) {
              return audioKind(x.voice) !== 'ua';
            })
          ),
          sorted: true,
        };
      }
      var r = state.source && results[state.source];
      return r && r.content ? r.content : null;
    }

    // what identifies a movie row between visits: source + voice
    function rowKey(s) {
      return (s._src || '') + '|' + voiceOf(s) + (s._n ? '|' + s._n : '');
    }

    function fileKey(s) {
      var f = String(s.file || s.link || '').replace(/^https?:/, '');
      // YouTube: the video is in the query (watch?v=…)
      return /^\/\/(www\.|m\.)?youtube\.com\/watch\?/.test(f) ? f : f.split('?')[0];
    }

    function voiceOf(s) {
      return s.voice || 'Українська';
    }

    function streamsOf(content) {
      var list = (content && content.streams) || [];
      if (content && content.sorted) return list;
      // Ukrainian first, then others (keep source order otherwise)
      var ua = list.filter(function (s) {
        return isUa(s.voice);
      });
      var other = list.filter(function (s) {
        return !isUa(s.voice);
      });
      return ua.concat(other);
    }

    function seasonsOf(content) {
      return uniq(
        streamsOf(content)
          .filter(function (s) {
            return s.season;
          })
          .map(function (s) {
            return s.season;
          })
      ).sort(function (a, b) {
        return a - b;
      });
    }

    function voicesOf(content, season) {
      return uniq(
        streamsOf(content)
          .filter(function (s) {
            return !season || s.season === season;
          })
          .map(voiceOf)
      );
    }

    function resetFilters(useSaved) {
      var c = current();
      var seasons = seasonsOf(c);
      var sameSource = useSaved && saved.source === state.source;
      state.season = seasons.length ? seasons[0] : null;
      if (sameSource && seasons.indexOf(saved.season) >= 0) state.season = saved.season;
      var voices = voicesOf(c, state.season);
      // a voice-over first, subtitles-only tracks after it
      var dubbed = voices.filter(function (v) {
        return audioKind(v) === 'ua';
      });
      state.voice = dubbed.length ? dubbed[0] : voices.length ? voices[0] : null;
      if (useSaved && saved.voice && voices.indexOf(saved.voice) >= 0) state.voice = saved.voice;
    }

    function remember() {
      saved = { source: state.source, season: state.season, voice: state.voice };
      saveChoice(movie.id, saved);
    }

    function visible() {
      var c = current();
      return streamsOf(c).filter(function (s) {
        if (state.season && s.season !== state.season) return false;
        if (state.season && state.voice && voiceOf(s) !== state.voice) return false;
        return true;
      });
    }

    // TMDB episode names / stills / runtime for the season (Ukrainian where available)
    function loadSeasonInfo(season, cb) {
      if (!season || meta.type !== 'tv' || !movie.id || episodesInfo[season]) return cb();
      if (movie.source && movie.source !== 'tmdb' && movie.source !== 'cub') {
        episodesInfo[season] = {};
        return cb();
      }
      var net = new Lampa.Reguest();
      net.timeout(7000);
      net.silent(
        Lampa.TMDB.api('tv/' + movie.id + '/season/' + season + '?api_key=' + Lampa.TMDB.key() + '&language=uk'),
        function (j) {
          var map = {};
          ((j && j.episodes) || []).forEach(function (e) {
            map[e.episode_number] = e;
          });
          episodesInfo[season] = map;
          cb();
        },
        function () {
          episodesInfo[season] = {};
          cb();
        }
      );
    }

    // ----- rendering -----
    function button(label, value, onEnter) {
      var b = $(
        '<div class="simple-button simple-button--filter selector ua-online__btn"><span>' +
          esc(label) +
          '</span><div>' +
          esc(value) +
          '</div></div>'
      );
      b.on('hover:enter', onEnter);
      b.on('hover:focus', function () {
        last = b[0];
        lastHead = b[0];
        lastHeadLabel = label;
      });
      return b;
    }

    function focusArea() {
      return explorer ? html.find('.explorer__files') : html;
    }

    function drawHead() {
      if (destroyed) return;
      var focusedIdx = head.children().index(head.find('.focus'));
      head.empty();
      var c = current();
      var found = sourcesList.filter(function (s) {
        return hasContent(s.id);
      }).length;
      var srcLabel;
      if (allMode()) {
        var n = c ? c.streams.length : 0;
        srcLabel = found ? found + ' ' + plural(found, 'джерело', 'джерела', 'джерел') + ' · ' + n + ' ' + plural(n, 'варіант', 'варіанти', 'варіантів') : pending ? 'Пошук…' : '—';
        if (pending) srcLabel += ' · шукаємо…';
        head.append(button('Джерела', srcLabel, chooseSource));
      } else {
        srcLabel = state.source ? srcName(state.source) : pending ? 'Пошук…' : '—';
        // "UAFlix · ще 4": how many other sources have this title too
        if (pending) srcLabel += ' · шукаємо…';
        else if (found > 1 && state.source) srcLabel += ' · ще ' + (found - 1);
        head.append(button('Джерело', srcLabel, chooseSource));
      }
      var seasons = seasonsOf(c);
      if (seasons.length) head.append(button('Сезон', state.season, chooseSeason));
      var voices = voicesOf(c, state.season);
      // movies list every voice as its own row, so the voice filter is only for series
      if (seasons.length && voices.length) head.append(button('Озвучка', state.voice, chooseVoice));
      var active = Lampa.Activity.active();
      if (active && active.activity === self.activity && Lampa.Controller.enabled().name === 'content') {
        if (focusedIdx >= 0) last = head.children().eq(focusedIdx)[0];
        else if (last && !document.body.contains(last)) last = null;
        Lampa.Controller.collectionSet(focusArea());
        Lampa.Controller.collectionFocus(last || false, focusArea());
      }
    }

    function message(text) {
      grid.append($('<div class="ua-online__empty">' + esc(text) + '</div>'));
    }

    function draw(keepFocus) {
      if (destroyed) return;
      var focused = null;
      if (keepFocus) {
        for (var f = 0; f < cards.length; f++) if (cards[f].el.hasClass('focus')) focused = cards[f].s;
        // a side panel or menu has the focus: keep the card the viewer left
        if (!focused) for (var g = 0; g < cards.length; g++) if (cards[g].el[0] === lastCard) focused = cards[g].s;
      }
      var c = current();
      if (c && state.season && !episodesInfo[state.season] && meta.type === 'tv') {
        self.activity.loader(true);
        return loadSeasonInfo(state.season, draw);
      }
      self.activity.loader(false);
      last = null;
      lastCard = null;
      cards = [];
      grid.empty();
      scroll.reset();
      drawHead();

      if (!c) {
        var found = sourcesList.filter(function (s) {
          return hasContent(s.id);
        }).length;
        message(
          pending && fallbackOn
            ? 'Ніде не знайдено. Шукаємо на офіційних каналах YouTube…'
            : pending
            ? 'Шукаємо в ' + pending + ' ' + plural(pending, 'джерелі', 'джерелах', 'джерелах') + '…'
            : found
              ? 'Оберіть джерело'
              : 'Нічого не знайдено українською. Перевірте джерела нижче.'
        );
        if (!pending) appendStatus();
      } else {
        var items = visible();
        items.forEach(function (x) {
          x._view = null; // the player writes progress to storage, not to our cached object
        });
        var resume = resumeIndex(items);
        if (!state.season && saved.voice) {
          // movies: the row watched last time (source + voice; older saves: the voice only)
          for (var v = 0; v < items.length; v++) if (rowKey(items[v]) === saved.voice || (voiceOf(items[v]) === saved.voice && saved.source === items[v]._src)) resume = v;
        }
        // back from the player: the item played last (next one if it was finished)
        var lp = lastPlayed ? items.indexOf(lastPlayed) : -1;
        if (lp >= 0) resume = viewOf(items[lp]).percent >= 90 && lp + 1 < items.length && items[lp].season ? lp + 1 : lp;
        if (focused) for (var k = 0; k < items.length; k++) if (items[k] === focused) resume = k;
        grid.toggleClass('ua-online__grid--rows', !state.season);
        items.forEach(function (s, i) {
          var el = card(s, i, items);
          cards.push({ el: el, s: s, loaded: false });
          if (i === resume) last = lastCard = el[0];
          grid.append(el);
        });
        if (!items.length) message('Порожньо');
        loadImagesAround(resume < 0 ? 0 : resume);
        if (allMode()) probeRows(items);
        // a movie already playing: sources that answered later join its playlist
        try {
          if (allMode() && Lampa.Player.opened() && lastPlayed && items.indexOf(lastPlayed) >= 0) Lampa.Player.playlist(items.map(toPlayer));
        } catch (e) {}
      }
      // a source that answered late must not close an open select (filters, sources) under the viewer:
      // the list takes the controller back when the select closes (it toggles «content»)
      var ctrl = '';
      try {
        ctrl = Lampa.Controller.enabled().name;
      } catch (e) {}
      if (Lampa.Activity.active() && Lampa.Activity.active().activity === self.activity && ctrl !== 'select' && ctrl !== 'modal') self.start();
      if (last) scroll.update($(last), true);
    }

    function appendStatus() {
      sourcesList.forEach(function (s) {
        var r = results[s.id] || {};
        var st = r.content ? 'знайдено' : r.code === 'BLOCKED' ? 'сайт блокує сервер' : r.error ? 'помилка' : 'не знайдено';
        grid.append($('<div class="ua-online__status">' + esc(s.name) + ': ' + esc(st) + '</div>'));
      });
    }

    function hashFor(s) {
      var orig = meta.original_title || meta.title;
      return Lampa.Utils.hash(s.season ? [s.season, s.season > 10 ? ':' : '', s.episode, orig].join('') : orig);
    }

    function viewOf(s) {
      if (!s._view) {
        try {
          s._view = Lampa.Timeline.view(hashFor(s));
        } catch (e) {
          s._view = { percent: 0, time: 0, duration: 0 };
        }
      }
      return s._view;
    }

    // focus the episode to continue: the last one started, or the next after it if finished
    function resumeIndex(items) {
      var lastStarted = -1;
      for (var i = 0; i < items.length; i++) if (viewOf(items[i]).percent > 0) lastStarted = i;
      if (lastStarted < 0) return 0;
      if (viewOf(items[lastStarted]).percent >= 90 && lastStarted + 1 < items.length) return lastStarted + 1;
      return lastStarted;
    }

    var GENERIC_TITLE = /^(серія\s*\d+|\d+\s*серія|епізод\s*\d+|episode\s*\d+|\d+)$/i;

    // ----- stream probe: the HLS master lists resolution, audio tracks and subtitles -----
    var probes = {}; // fileKey -> {h, audio:[{lang,name}], subs:[lang]} | false (nothing to learn)
    var probeWait = {};

    function parseMaster(text) {
      var r = { h: 0, audio: [], subs: [] };
      if (!/#EXTM3U/.test(text || '')) return null;
      var attr = function (line, k) {
        var m = line.match(new RegExp('(?:^|[,:])' + k + '=(?:"([^"]*)"|([^,]*))'));
        return m ? m[1] || m[2] || '' : '';
      };
      var lines = text.split(/\r?\n/);
      for (var i = 0; i < lines.length; i++) {
        var l = lines[i];
        if (/^#EXT-X-STREAM-INF/.test(l)) {
          var res = attr(l, 'RESOLUTION').split('x');
          var h = +res[1] || 0;
          // no RESOLUTION: the quality is often in the variant's path (…/1080/index.m3u8)
          if (!h) {
            var m = String(lines[i + 1] || '').match(/(^|[^0-9])(2160|1440|1080|720|480|360)(p|[^0-9]|$)/);
            if (m) h = +m[2];
          }
          if (h > r.h) r.h = h;
        } else if (/^#EXT-X-MEDIA/.test(l)) {
          var type = attr(l, 'TYPE');
          var lang = attr(l, 'LANGUAGE');
          var name = attr(l, 'NAME');
          if (type === 'AUDIO') r.audio.push({ lang: lang, name: name });
          else if (type === 'SUBTITLES') r.subs.push(lang || name);
        }
      }
      return r;
    }

    function probe(s, cb) {
      var f = s.file;
      if (!f || !/\.m3u8|\/hls\//i.test(f)) return cb(false);
      var k = fileKey(s);
      if (probes[k] !== undefined) return cb(probes[k]);
      if (probeWait[k]) return probeWait[k].push(cb);
      probeWait[k] = [cb];
      var done = function (r) {
        probes[k] = r || false;
        var w = probeWait[k];
        delete probeWait[k];
        w.forEach(function (c) {
          c(probes[k]);
        });
      };
      try {
        var x = new XMLHttpRequest();
        x.open('GET', videoUrl(f), true);
        x.timeout = 12000;
        x.onloadend = function () {
          done(x.status >= 200 && x.status < 400 ? parseMaster(x.responseText) : null);
        };
        x.send();
      } catch (e) {
        done(null);
      }
    }

    // movie rows: few of them, probe all (lazy links are resolved first, as the background resolve does)
    function probeRows(items) {
      items.forEach(function (s) {
        var go = function () {
          probe(s, function (r) {
            if (!r || destroyed) return;
            for (var i = 0; i < cards.length; i++) if (cards[i].s === s) applyProbe(cards[i].el, s, r);
          });
        };
        if (s.file) go();
        else if (s.link)
          resolve(s, function (ok) {
            if (ok) go();
          });
      });
    }

    function langCode(v) {
      var l = String(v || '').toLowerCase();
      if (/^(uk|ukr|ua)\b|укр|україн|украин/.test(l)) return 'UA';
      if (/^(ru|rus)\b|рус|рос/.test(l)) return 'RU';
      if (/^(en|eng)\b|англ|english/.test(l)) return 'EN';
      if (/оригінал|оригинал|original/.test(l)) return 'ORIG';
      var m = l.match(/^[a-z]{2,3}/);
      return m ? m[0].slice(0, 2).toUpperCase() : '';
    }

    function badgesHtml(s, pr) {
      var b = [];
      var h = pr && pr.h;
      if (!h && s.quality) {
        Object.keys(s.quality).forEach(function (q) {
          var n = parseInt(q, 10) || (/4k|uhd/i.test(q) ? 2160 : 0);
          if (n > h) h = n;
        });
      }
      if (h) b.push(['hd', h >= 2000 ? '4K' : h >= 1400 ? '1440p' : h >= 1000 ? '1080p' : h >= 700 ? '720p' : h + 'p']);
      // audio languages: from the stream, else the source's own list (Collaps), else the voice name
      var langs = [];
      var add = function (c) {
        if (c && langs.indexOf(c) < 0) langs.push(c);
      };
      if (pr && pr.audio && pr.audio.length)
        pr.audio.forEach(function (a) {
          add(langCode(a.lang) || langCode(a.name));
        });
      else if (s.audio && s.audio.length)
        s.audio.forEach(function (a) {
          add(langCode(a));
        });
      langs.sort(function (a, b) {
        return (a === 'UA' ? 0 : 1) - (b === 'UA' ? 0 : 1);
      });
      // a lone UA only when the stream itself says so (on a Ukrainian site it is the default otherwise)
      if (langs.length > 1 || (langs.length === 1 && (langs[0] !== 'UA' || (pr && pr.audio && pr.audio.length)))) {
        langs.forEach(function (c) {
          b.push([c === 'UA' ? 'ua' : c === 'RU' ? 'ru' : 'lang', c]);
        });
      } else if (!langs.length) {
        var kind = audioKind(s.voice);
        if (kind === 'ru') b.push(['ru', 'RU']);
        else if (kind === 'orig') b.push(['lang', 'ORIG']);
      }
      var subs = (s.subtitles && s.subtitles.length && s.subtitles) || (pr && pr.subs && pr.subs.length && pr.subs) || null;
      if (subs) {
        var sl = subLangs(s.subtitles && s.subtitles.length ? s.subtitles : subs.map(function (x) {
          return { language: x };
        }));
        b.push(['sub', 'СУБ' + (sl ? ' ' + sl : '')]);
      }
      return b
        .map(function (x) {
          return '<span class="ua-badge ua-badge--' + x[0] + '">' + esc(x[1]) + '</span>';
        })
        .join('');
    }

    function applyProbe(el, s, pr) {
      el.find('.ua-ep__badges').html(badgesHtml(s, pr));
      // a site that names no voice: say what the stream really has when it isn't Ukrainian
      if (s._guess && pr.audio && pr.audio.length) {
        var codes = pr.audio.map(function (a) {
          return langCode(a.lang) || langCode(a.name);
        });
        if (codes.indexOf('UA') < 0 && codes.some(Boolean)) {
          var t = codes[0] === 'RU' ? 'Російська' : codes[0] === 'EN' ? 'Англійська' : 'Оригінал';
          el.find('.ua-ep__title').text(t + (s._n ? ' · ' + s._n : ''));
        }
      }
    }

    function card(s, index, list) {
      var ep = s.season && episodesInfo[s.season] ? episodesInfo[s.season][s.episode] : null;
      var num = s.season ? s.episode || index + 1 : '';
      var name;
      if (s.season) {
        if (ep && ep.name && !/^(епізод|episode|серія)\s*\d+$/i.test(ep.name)) name = ep.name;
        else if (s.title && !GENERIC_TITLE.test(s.title.trim())) name = s.title;
        else name = 'Серія ' + num;
      } else name = voiceOf(s);
      var info = [];
      if (!s.season && s._src && allMode()) {
        var sn = srcName(s._src);
        // always the same layout: the voice large, the source small under it. A source that names no
        // voice (or only itself, "UAFlix" on UAFlix) gets the generic «Українська»
        if (name.toLowerCase() === sn.toLowerCase() || name === 'Українська') {
          name = 'Українська';
          s._guess = true; // the site names no voice: the stream probe may correct it
        }
        // «Укр. Дубльований» → «Дубльований» (the list is Ukrainian anyway), «a | b» → «a · b»
        name = name.replace(/\s*\|\s*/g, ' · ').replace(/^(укр\.?|українськ(ий|а|е))\s+(?=\S)/i, '');
        name = name.charAt(0).toUpperCase() + name.slice(1);
        info.push(sn);
        if (s._n) name += ' · ' + s._n;
      }
      if (s.season) {
        if (ep && ep.runtime) info.push(fmtMinutes(ep.runtime));
        else if (ep && ep.air_date) info.push(ep.air_date.split('-').reverse().join('.'));
      } else if (movie.runtime) info.push(fmtMinutes(movie.runtime));
      // quality, audio languages and subtitles go to the badges (filled in more once the stream is probed)
      var audio = audioKind(s.voice);
      if (audio === 'orig' && /^(субтитри|subtitles?|subs?)$/i.test(name)) name = 'Оригінал';
      var view = viewOf(s);
      var percent = Math.max(0, Math.min(100, Math.round(view.percent || 0)));
      var watched = percent >= 90;
      // finished: a check badge; otherwise a progress bar on every card (empty if not started)
      if (!watched && percent > 0 && view.duration) {
        var left = Math.round((view.duration - view.time) / 60);
        if (left > 0 && left < Math.round(view.duration / 60)) info.unshift('ще ' + fmtMinutes(left));
      }
      var el = $(
        '<div class="ua-ep selector">' +
          '<div class="ua-ep__img">' +
          '<img alt="">' +
          (num ? '<div class="ua-ep__num">' + esc(num) + '</div>' : '') +
          (watched
            ? '<div class="ua-ep__viewed"><svg viewBox="0 0 24 24"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z" fill="currentColor"/></svg></div>'
            : '<div class="ua-ep__progress"><div style="width:' + percent + '%"></div></div>') +
          '</div>' +
          '<div class="ua-ep__body">' +
          '<div class="ua-ep__title">' +
          esc((num ? num + '. ' : '') + name) +
          '</div>' +
          '<div class="ua-ep__info">' +
          esc(info.join(' · ')) +
          '</div>' +
          '<div class="ua-ep__badges">' +
          badgesHtml(s, probes[fileKey(s)]) +
          '</div>' +
          (!s.season && percent > 0 && !watched ? '<div class="ua-ep__bar"><div style="width:' + percent + '%"></div></div>' : '') +
          '</div>' +
          '</div>'
      );
      if (watched) el.addClass('ua-ep--watched');
      if (!s.season) el.addClass('ua-ep--row');
      if (probes[fileKey(s)]) applyProbe(el, s, probes[fileKey(s)]);
      el.on('hover:focus', function () {
        last = el[0];
        lastCard = el[0];
        scroll.update(el, true);
        loadImagesAround(index);
      });
      el.on('hover:enter', function () {
        play(s, list);
      });
      return el;
    }

    function imageFor(s) {
      var ep = s.season && episodesInfo[s.season] ? episodesInfo[s.season][s.episode] : null;
      if (ep && ep.still_path) return tmdbImg(ep.still_path, 'w300');
      if (movie.backdrop_path) return tmdbImg(movie.backdrop_path, 'w300');
      return '';
    }

    // load stills only near the focused card: a season can have hundreds of episodes
    function loadImagesAround(index) {
      var from = Math.max(0, index - 8);
      var to = Math.min(cards.length, index + 16);
      for (var i = from; i < to; i++) {
        var c = cards[i];
        if (c.loaded) continue;
        c.loaded = true;
        var src = imageFor(c.s);
        if (!src) continue;
        (function (wrap) {
          var img = wrap.find('img')[0];
          img.onload = function () {
            wrap.find('.ua-ep__img').addClass('ua-ep__img--loaded');
          };
          img.onerror = function () {};
          img.src = src;
        })(c.el);
      }
    }

    // Why a resolve came back empty, for the message shown to the viewer. 'empty' is the common
    // one: the source lists an episode but has no stream we can play for it yet — e.g. the newest
    // episode uploaded only to players the plugin skips (moonanime, fenix), ashdi not yet. 'error'
    // is a failed request (network, relay, the site down).
    function resolveFailMsg(reason) {
      return reason === 'empty'
        ? 'Цю серію ще не додано в сумісному плеєрі — спробуйте інше джерело'
        : 'Не вдалося отримати посилання на відео';
    }

    function resolve(s, cb) {
      if (s.file) return cb(true);
      if (!s.link) return cb(false, 'empty');
      relayCall(
        '/api/resolve',
        { source: s._src || state.source, link: s.link },
        function (j) {
          return j;
        },
        function (j) {
          var list = (j && j.streams) || [];
          // a page may hold several voices; keep the one matching, else first
          var pick =
            list.filter(function (x) {
              return x.voice === s.voice;
            })[0] || list[0];
          if (pick && pick.file) {
            s.file = pick.file;
            if (pick.quality) s.quality = pick.quality;
            if (pick.subtitles) s.subtitles = pick.subtitles;
            cb(true);
          } else cb(false, 'empty');
        },
        function () {
          cb(false, 'error');
        }
      );
    }

    // the player shows the card's own title at the top: the Ukrainian one, not the card's Russian
    function playerCard() {
      var t = (meta.ui && meta.ui.title) || meta.title;
      var c = $.extend({}, movie);
      if (t) {
        if (c.name || meta.type === 'tv') c.name = t;
        else c.title = t;
      }
      return c;
    }

    // a movie row as one line, the same words as its card: «KinoStrain · Оригінал · субтитри: укр»
    function rowLabel(s) {
      var sn = srcName(s._src);
      var name = voiceOf(s);
      var audio = audioKind(s.voice);
      if (audio === 'orig' && /^(субтитри|subtitles?|subs?)$/i.test(name)) name = 'Оригінал';
      var parts = [sn];
      if (name.toLowerCase() !== sn.toLowerCase() && name !== 'Українська') parts.push(name);
      if (s._n) parts.push(String(s._n));
      if (audio !== 'ua') {
        if (!/рос\.|оригінал/i.test(name)) parts.push(audio === 'ru' ? 'рос. озвучка' : 'оригінал');
        var langs = subLangs(s.subtitles);
        if (s.subtitles && s.subtitles.length) parts.push(langs ? 'субтитри: ' + langs : 'субтитри');
      }
      return parts.join(' · ');
    }

    function itemTitle(s) {
      if (s.season) return meta.title + ' / S' + s.season + 'E' + s.episode + (s.voice ? ' · ' + s.voice : '');
      // movies in the all-sources list: the playlist shows each row as «source · voice»
      if (allMode() && s._src) return rowLabel(s);
      return meta.title + (s.voice ? ' · ' + s.voice : '');
    }

    function fillItem(data, s) {
      data.url = s._m3u8 || videoUrl(s.file);
      if (nativeHls(data.url)) data.hls_type = 'native';
      if (s.quality) {
        data.quality = {};
        for (var q in s.quality) data.quality[q] = videoUrl(s.quality[q]);
      }
      if (s.subtitles) data.subtitles = s.subtitles;
    }

    function toPlayer(s) {
      var data = { title: itemTitle(s), timeline: viewOf(s), card: playerCard() };
      if (s.file && needsMaster(s) && !s._m3u8) {
        data.url = function (call) {
          buildMaster(s, function () {
            fillItem(data, s);
            call();
          });
        };
      } else if (s.file) fillItem(data, s);
      else {
        // not resolved yet: Lampa calls url(call) when this item is picked in the player
        data.url = function (call) {
          resolve(s, function (ok, reason) {
            if (!ok) {
              diagLog('resolve failed (playlist): ' + (reason || '') + ' ' + (s._src || state.source) + ' ' + (s.voice || '') + (s.season ? ' S' + s.season + 'E' + s.episode : ''));
              Lampa.Noty.show(resolveFailMsg(reason));
              lastPlayed = s; // back in the list: on the item that failed
              // Lampa stays in «loading» and ignores other lazy items until the player is closed:
              // close it, the list shows where we were
              try {
                Lampa.Player.close();
              } catch (e) {}
              return;
            }
            buildMaster(needsMaster(s) ? s : { _m3u8: 1 }, function () {
              fillItem(data, s);
              call();
            });
          });
        };
      }
      // after the player switches to this item: remember it like a pick in the list
      data.callback = function () {
        touched = true;
        lastPlayed = s;
        // switched inside the player: get the next episodes ready too
        if (s.season && playList) {
          var at = playList.indexOf(s);
          if (at >= 0) backgroundResolve(playList.slice(at + 1, at + 4));
        }
        if (!s.season) {
          state.voice = allMode() ? rowKey(s) : voiceOf(s);
          if (allMode() && s._src) state.source = s._src;
        }
        audioNames = s.audio || null;
        preferUkAudio();
        remember();
        markHistory(); // keep the card fronted as the player moves to the next episode
      };
      return data;
    }

    // Lampa's own online does this when a title is played: move the card to the front of the
    // 'history' favourite (adding it if missing, trimming to 100). The main-screen «Продовжити»
    // row is that history list in order, capped at 19 and filtered by kind — so a title watched
    // through the plugin, if the plugin never fronts it, keeps its old spot and slides down the
    // row or off it, even though its per-episode progress (Timeline, the same hash Lampa uses) is
    // right. Reference plugins (UAFresh, UAKino) front the card for exactly this reason.
    function markHistory() {
      try {
        if (movie && movie.id && Lampa.Favorite && Lampa.Favorite.add) Lampa.Favorite.add('history', movie, 100);
      } catch (e) {}
    }

    function play(s, list) {
      touched = true;
      lastPlayed = s;
      if (!s.season) {
        state.voice = allMode() ? rowKey(s) : voiceOf(s);
        if (allMode() && s._src) state.source = s._src;
      }
      remember();
      markHistory();
      Lampa.Loading.start(function () {
        Lampa.Loading.stop();
      });
      resolve(s, function (ok, reason) {
        if (ok && needsMaster(s) && !s._m3u8) return buildMaster(s, function () {
          started(ok);
        });
        started(ok, reason);
      });
      function started(ok, reason) {
        Lampa.Loading.stop();
        if (!ok) {
          diagLog('resolve failed: ' + (reason || '') + ' ' + (s._src || state.source) + ' ' + (s.voice || '') + (s.season ? ' S' + s.season + 'E' + s.episode : ''));
          return Lampa.Noty.show(resolveFailMsg(reason));
        }
        var data = toPlayer(s);
        diagLog('play: ' + (s._src || state.source) + ' · ' + (s.voice || '') + (s.season ? ' S' + s.season + 'E' + s.episode : '') + ' · ' + String(data.url).split('?')[0].slice(0, 120));
        // the whole season (or, for a movie, every source and voice): unresolved items resolve when picked
        var playlist = [data];
        playList = list || null;
        if (s.season || allMode()) {
          playlist = (list || []).map(function (e) {
            return e === s ? data : toPlayer(e);
          });
          if (playlist.indexOf(data) < 0) playlist = [data];
        }
        audioNames = s.audio || null;
        preferUkAudio();
        Lampa.Player.play(data);
        Lampa.Player.playlist(playlist);
        Lampa.Timeline.update(viewOf(s));
        // resolve the next episodes in the background so next/prev start without a wait
        if (s.season) backgroundResolve(list.slice(list.indexOf(s) + 1, list.indexOf(s) + 4));
      }
    }

    // Multi-audio streams (e.g. Collaps) often default to a non-Ukrainian track: switch the
    // player to the first Ukrainian one whenever it reports its tracks (each new episode too).
    function isUkTrack(t) {
      var l = String((t && (t.language || t.lang)) || '') + ' ' + String((t && (t.label || t.name)) || '');
      return /(^|[^a-z])(uk|ukr|ua)([^a-z]|$)|укр/i.test(l);
    }

    var audioNames = null;

    function onTracks(e) {
      var t = (e && e.tracks) || [];
      // studio names instead of "ukr4" (index into the source's audio list)
      if (audioNames) {
        for (var n = 0; n < t.length; n++) {
          var m = String(t[n].name || t[n].label || '').match(/^[a-z]{2,4}(\d+)$/i);
          if (m && audioNames[+m[1]]) {
            try {
              if (t[n].name) t[n].name = audioNames[+m[1]];
              else t[n].label = audioNames[+m[1]];
            } catch (err) {}
          }
        }
      }
      if (t.length < 2) return;
      var uk = -1;
      var cur = -1;
      for (var i = 0; i < t.length; i++) {
        if (uk < 0 && isUkTrack(t[i])) uk = i;
        if (t[i].selected || t[i].enabled) cur = i;
      }
      if (uk < 0 || (cur >= 0 && isUkTrack(t[cur]))) return;
      try {
        for (var j = 0; j < t.length; j++) {
          if (j !== uk) {
            t[j].selected = false;
            t[j].enabled = false;
          }
        }
        t[uk].enabled = true;
        t[uk].selected = true;
      } catch (err) {}
    }

    var ukPoll = null;
    function preferUkAudio() {
      if (!Lampa.PlayerVideo || !Lampa.PlayerVideo.listener) return;
      Lampa.PlayerVideo.listener.remove('tracks', onTracks);
      Lampa.PlayerVideo.listener.follow('tracks', onTracks);
      // webOS (native HLS in <video>): Lampa does not report these tracks, so switch them directly
      // once the stream has loaded them
      clearInterval(ukPoll);
      var tries = 0;
      ukPoll = setInterval(function () {
        if (++tries > 20) return clearInterval(ukPoll);
        var v;
        try {
          v = Lampa.PlayerVideo.video();
        } catch (e) {}
        var a = v && v.audioTracks;
        if (!a || typeof a.length !== 'number' || a.length < 2) return;
        var uk = -1;
        var cur = -1;
        for (var i = 0; i < a.length; i++) {
          if (uk < 0 && isUkTrack(a[i])) uk = i;
          if (a[i].enabled) cur = i;
        }
        clearInterval(ukPoll);
        if (uk < 0 || (cur >= 0 && isUkTrack(a[cur]))) return;
        try {
          for (var j = 0; j < a.length; j++) a[j].enabled = j === uk;
        } catch (e) {}
      }, 1000);
    }

    function backgroundResolve(list) {
      list
        .filter(function (e) {
          return !e.file && e.link;
        })
        .forEach(function (e) {
          if (!destroyed) resolve(e, function () {});
        });
    }

    // ----- selectors -----
    function select(title, items, onSelect) {
      Lampa.Select.show({
        title: title,
        items: items,
        onSelect: function (a) {
          onSelect(a);
          Lampa.Controller.toggle('content');
        },
        onBack: function () {
          Lampa.Controller.toggle('content');
        },
      });
    }

    function plural(n, one, few, many) {
      var a = n % 10;
      var b = n % 100;
      if (a === 1 && b !== 11) return one;
      if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return few;
      return many;
    }

    function chooseSource() {
      select('Джерело', sourceItems(), function (a) {
        pickSource(a.id);
      });
    }

    function sourceItems() {
      var items = sourcesList.map(function (s) {
        var r = results[s.id];
        var n = r && r.content && r.content.streams ? r.content.streams.length : 0;
        var sub = !r ? 'шукаємо…' : r.content ? n + ' ' + (meta.type === 'tv' ? plural(n, 'епізод', 'епізоди', 'епізодів') : plural(n, 'варіант', 'варіанти', 'варіантів')) : r.code === 'BLOCKED' ? 'сайт блокує сервер' : r.error ? 'помилка' : 'не знайдено';
        return { title: s.name, subtitle: sub, selected: !allMode() && state.source === s.id, id: s.id, ghost: !hasContent(s.id), n: n, rank: r ? (r.content ? 0 : 2) : 1, order: srcIndex(s.id), noUa: srcRank(s.id) >= 1000 ? 1 : 0 };
      });
      // found (with a Ukrainian voice first, then most episodes / variants), then still searching,
      // then nothing found
      items.sort(function (a, b) {
        return a.rank - b.rank || a.noUa - b.noUa || b.n - a.n || a.order - b.order;
      });
      return items;
    }

    function pickSource(id) {
      if (allMode()) {
        for (var i = 0; i < cards.length; i++) {
          if (cards[i].s._src === id) {
            last = lastCard = cards[i].el[0];
            Lampa.Controller.collectionFocus(last, focusArea());
            scroll.update(cards[i].el, true);
            break;
          }
        }
        return;
      }
      if (!hasContent(id) || id === state.source) return;
      touched = true;
      state.source = id;
      resetFilters(true);
      remember();
      draw();
    }

    function pickSeason(n) {
      touched = true;
      state.season = n;
      var voices = voicesOf(current(), state.season);
      if (voices.indexOf(state.voice) < 0) state.voice = voices[0];
      remember();
      draw();
    }

    function pickVoice(v) {
      touched = true;
      state.voice = v;
      remember();
      draw();
    }

    // every filter in one side panel: voice and season first (changed most often), source last
    function openDrawer() {
      var c = current();
      var items = [];
      var seasons = seasonsOf(c);
      if (seasons.length) {
        var voices = voicesOf(c, state.season);
        if (voices.length > 1) {
          items.push({ title: 'Озвучка', separator: true });
          voices.forEach(function (v) {
            items.push({ title: v, selected: v === state.voice, kind: 'voice', v: v });
          });
        }
        if (seasons.length > 1) {
          items.push({ title: 'Сезон', separator: true });
          seasons.forEach(function (n) {
            items.push({ title: 'Сезон ' + n, selected: n === state.season, kind: 'season', n: n });
          });
        }
      }
      items.push({ title: 'Джерело', separator: true });
      sourceItems().forEach(function (it) {
        it.kind = 'source';
        items.push(it);
      });
      select('Фільтри', items, function (a) {
        if (a.kind === 'voice') pickVoice(a.v);
        else if (a.kind === 'season') pickSeason(a.n);
        else if (a.kind === 'source') pickSource(a.id);
      });
    }

    function chooseSeason() {
      select(
        'Сезон',
        seasonsOf(current()).map(function (n) {
          return { title: 'Сезон ' + n, selected: n === state.season, n: n };
        }),
        function (a) {
          pickSeason(a.n);
        }
      );
    }

    function chooseVoice() {
      select(
        'Озвучка',
        voicesOf(current(), state.season).map(function (v) {
          return { title: v, selected: v === state.voice, v: v };
        }),
        function (a) {
          pickVoice(a.v);
        }
      );
    }

    function empty(msg) {
      self.activity.loader(false);
      grid.empty();
      message(msg);
      self.start();
    }

    function focusedEl() {
      return html.find('.selector.focus')[0] || null;
    }

    function isCard(el) {
      return grid[0].contains(el) && $(el).hasClass('ua-ep');
    }

    function inFirstRow(el) {
      var first = cards.length ? cards[0].el[0] : null;
      return !first || Math.abs(el.offsetTop - first.offsetTop) < 4;
    }

    function headTarget() {
      if (lastHead && head[0].contains(lastHead)) return lastHead;
      // the head was redrawn (a filter was changed): the button with the same label
      if (lastHeadLabel) {
        var same = head.children().filter(function () {
          return $(this).children('span').first().text() === lastHeadLabel;
        })[0];
        if (same) return (lastHead = same);
      }
      return head.children()[0] || null;
    }

    function cardTarget() {
      if (lastCard && grid[0].contains(lastCard)) return lastCard;
      var sel = grid.find('.selector')[0];
      return sel || null;
    }

    // ----- lifecycle -----
    this.start = function () {
      if (Lampa.Activity.active() && Lampa.Activity.active().activity !== this.activity) return;
      // a late source redraws the list while a movie already plays: never take the controller from the player
      try {
        if (Lampa.Player.opened()) return;
      } catch (e) {}
      Lampa.Background.immediately(Lampa.Utils.cardImgBackground(movie));
      Lampa.Controller.add('content', {
        toggle: function () {
          Lampa.Controller.collectionSet(focusArea());
          Lampa.Controller.collectionFocus(last || false, focusArea());
        },
        // Navigator only moves to an element straight above/below, so from most cards
        // "up" never reached the filters (and "down" from most filters never reached the
        // cards): jump between the two areas from anywhere in the edge row
        up: function () {
          if (cards.length) touched = true; // the viewer is browsing: a late source must not switch the list
          var f = focusedEl();
          if (f && isCard(f) && inFirstRow(f)) {
            var h = headTarget();
            if (h) return Lampa.Controller.collectionFocus(h, focusArea());
          }
          if (Navigator.canmove('up')) Navigator.move('up');
          else Lampa.Controller.toggle('head');
        },
        down: function () {
          if (cards.length) touched = true; // the viewer is browsing: a late source must not switch the list
          var f = focusedEl();
          if (f && head[0].contains(f)) {
            var c = cardTarget();
            if (c) return Lampa.Controller.collectionFocus(c, focusArea());
          }
          if (Navigator.canmove('down')) return Navigator.move('down');
          // the last row is shorter: nothing straight below, so go to its last card
          if (f && isCard(f)) {
            for (var i = cards.length - 1; i >= 0; i--) {
              var el = cards[i].el[0];
              if (el.offsetTop > f.offsetTop + 4) {
                last = lastCard = el;
                Lampa.Controller.collectionFocus(el, focusArea());
                scroll.update(cards[i].el, true);
                return;
              }
            }
          }
        },
        left: function () {
          if (cards.length) touched = true; // the viewer is browsing: a late source must not switch the list
          if (Navigator.canmove('left')) Navigator.move('left');
          else if (explorer) explorer.toggle();
          else Lampa.Controller.toggle('menu');
        },
        right: function () {
          if (cards.length) touched = true; // the viewer is browsing: a late source must not switch the list
          if (Navigator.canmove('right')) Navigator.move('right');
          // past the last card of a row (or a movie row): all filters in a side panel
          else if (current()) openDrawer();
        },
        back: this.back,
      });
      Lampa.Controller.toggle('content');
    };
    this.render = function () {
      return html;
    };
    this.back = function () {
      Lampa.Activity.backward();
    };
    this.pause = function () {};
    this.stop = function () {};
    this.destroy = function () {
      destroyed = true;
      try {
        Lampa.Player.listener.remove('destroy', onPlayerDestroy);
      } catch (e) {}
      network.clear();
      scroll.destroy();
      if (explorer) explorer.destroy();
      html.remove();
    };
  }

  // ---------- integration ----------
  function openOnline(movie) {
    Lampa.Activity.push({
      url: '',
      title: 'UA Онлайн',
      component: 'ua_online',
      movie: movie,
      page: 1,
    });
  }

  function addButton(e) {
    var render = e.object.activity.render();
    if (render.find('.ua-online--button').length) return;
    var btn = $(
      '<div class="full-start__button selector ua-online--button">' + ICON + '<span>UA Онлайн</span></div>'
    );
    btn.on('hover:enter', function () {
      openOnline(e.data.movie);
    });
    var torrent = render.find('.view--torrent');
    if (torrent.length) torrent.after(btn);
    var visibleRow = render.find('.full-start-new__buttons');
    if (visibleRow.length) {
      var clone = btn.clone(true);
      // first in the row, before «Дивитись», and focused when the page opens
      visibleRow.prepend(clone);
      focusButton(clone);
    } else if (!torrent.length) render.find('.full-start__buttons').append(btn);
  }

  // The page focuses its first button only when nothing was focused before; our button comes
  // in after that, so move the focus to it while the viewer hasn't moved yet.
  function focusButton(el) {
    var tries = 0;
    (function check() {
      try {
        var ctrl = Lampa.Controller.enabled();
        if (ctrl && ctrl.name === 'full_start' && document.body.contains(el[0])) {
          var cur = $('.full-start-new__buttons .focus');
          if (!cur.length || cur.hasClass('button--play')) {
            Lampa.Controller.collectionFocus(el[0], el.closest('.activity__body').length ? el.closest('.activity__body') : el.parent());
          }
          return;
        }
      } catch (e) {}
      if (++tries < 20) setTimeout(check, 100);
    })();
  }

  function addSettings() {
    if (!Lampa.SettingsApi) return;
    Lampa.SettingsApi.addComponent({ component: 'ua_online', name: 'UA Онлайн', icon: ICON });
    Lampa.SettingsApi.addParam({
      component: 'ua_online',
      param: { name: STORAGE_API, type: 'input', values: '', default: '', placeholder: 'Типова' },
      field: { name: 'Адреса сервера', description: 'Порожньо = ' + (API || 'не задано') },
      onChange: function () {},
    });
    Lampa.SettingsApi.addParam({
      component: 'ua_online',
      param: {
        name: 'ua_online_proxy',
        type: 'select',
        values: { auto: 'Авто (крім Android)', on: 'Завжди', off: 'Ніколи' },
        default: 'auto',
      },
      field: { name: 'Проксі для відео ashdi', description: 'Потрібен лише у браузері на комп\'ютері' },
    });
    Lampa.SettingsApi.addParam({
      component: 'ua_online',
      param: {
        name: 'ua_online_device',
        type: 'select',
        values: { auto: 'Авто', on: 'Так', off: 'Ні' },
        default: 'auto',
      },
      field: {
        name: 'Запити з пристрою',
        description: 'UAFlix і UAni блокують сервер, тому їхні сторінки завантажує сам ТВ або Android',
      },
    });
    Lampa.SettingsApi.addParam({
      component: 'ua_online',
      param: { name: LAN_KEY, type: 'input', values: '', default: '', placeholder: 'http://<адреса>:8091' },
      field: {
        name: 'LAN-проксі',
        description: 'Для ТВ: адреса проксі у домашній мережі (tools/lan-proxy). Потрібен для AniTube і Filmix. Порожньо = не використовувати',
      },
      onChange: function () {
        if (!lanProxy()) return;
        lanReady(function (ok) {
          Lampa.Noty.show(ok ? 'LAN-проксі працює' : 'LAN-проксі не відповідає');
        }, true);
      },
    });
    // accounts: buttons whose description shows the current state
    function stateItem(name, title, state, action) {
      var el = null;
      function refresh() {
        if (el) el.find('.settings-param__descr').text(state());
      }
      Lampa.SettingsApi.addParam({
        component: 'ua_online',
        param: { name: name, type: 'button' },
        field: { name: title, description: state() },
        onRender: function (item) {
          el = item;
        },
        onChange: function () {
          action(refresh);
        },
      });
    }
    stateItem(
      'ua_online_filmix_btn',
      'Filmix',
      function () {
        return fxStatus() + (fxAuth() ? '. Натисніть, щоб відв\'язати' : '. Натисніть, щоб прив\'язати пристрій');
      },
      function (refresh) {
        if (!fxAuth()) return fxLink(refresh);
        Lampa.Storage.set(FX_KEY, '');
        Lampa.Noty.show('Filmix відв\'язано');
        refresh();
      }
    );
    stateItem(
      'ua_online_uafix_btn',
      'UAFlix: акаунт',
      function () {
        var u = Lampa.Storage.get(UAFIX_KEY, '');
        return u
          ? 'Вхід виконано: ' + u + '. Натисніть, щоб вийти'
          : 'Частина сторінок uafix.net лише для зареєстрованих. Натисніть, щоб увійти (ТВ / Android)';
      },
      function (refresh) {
        if (Lampa.Storage.get(UAFIX_KEY, '')) uafixLogout(refresh);
        else uafixLogin(refresh);
      }
    );
    // Lampa builds for LG / Samsung stores ship with torrents switched off (store moderation): no TorrServer
    // and parser settings, no torrent button. The viewer's own TorrServer needs them back.
    if (torrentsOff) {
      Lampa.SettingsApi.addParam({
        component: 'ua_online',
        param: { name: 'ua_online_torrents', type: 'select', values: { off: 'Ні (як у збірці)', on: 'Так' }, default: 'off' },
        field: {
          name: 'Торренти в Lampa',
          description: 'Ця збірка Lampa ховає торренти. «Так» повертає налаштування TorrServer і парсера та кнопку «Торренти» (для свого TorrServer). Після зміни перезапустіть Lampa',
        },
        onChange: applyTorrents,
      });
    }
    Lampa.SettingsApi.addParam({
      component: 'ua_online',
      param: { name: 'ua_online_diag', type: 'button' },
      field: { name: 'Надіслати діагностику', description: 'Налаштування, плагіни й помилки — без токенів і паролів. Покаже код для розробника' },
      onChange: diagSend,
    });
    Lampa.SettingsApi.addParam({
      component: 'ua_online',
      param: { name: 'ua_online_about', type: 'static' },
      field: { name: 'Версія ' + VERSION, description: 'UAFlix, Eneyida, UASerials, KinoStrain, UAFilm, KinoUkr, Filmix, UAni та інші' },
    });
  }

  function addStyles() {
    var css =
      '.ua-online--plain{padding:1.5em 1.5em 0}' +
      '.ua-online__head{display:flex;flex-wrap:wrap}' +
      '.ua-online--plain .ua-online__head{margin-bottom:1em}' +
      '.ua-online__btn{margin-right:.6em;margin-bottom:.4em}' +
      '.ua-online__btn>div{max-width:16em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      // padding keeps the focus outline of edge cards inside the scroll's clip area
      '.ua-online__grid{display:flex;flex-wrap:wrap;padding:.6em .6em 2em .4em}' +
      '.ua-online--explorer .ua-online__grid{padding-right:1.6em}' +
      '.ua-online--explorer .explorer-card__title{white-space:normal;word-wrap:break-word;overflow-wrap:break-word;word-break:break-word;overflow:visible;text-overflow:clip}' +
      '.ua-ep{width:25%;padding:.5em;box-sizing:border-box;margin-bottom:.6em}' +
      '.ua-ep__img{position:relative;padding-bottom:56.25%;border-radius:.6em;overflow:hidden;background:rgba(255,255,255,.08)}' +
      '.ua-ep__img>img{position:absolute;left:0;top:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .3s}' +
      '.ua-ep__img--loaded>img{opacity:1}' +
      '.ua-ep__num{position:absolute;left:.4em;top:.15em;font-size:1.8em;font-weight:700;text-shadow:0 1px 6px rgba(0,0,0,.9)}' +
      '.ua-ep__img--loaded .ua-ep__num{font-size:1.3em}' +
      '.ua-ep__viewed{position:absolute;right:.45em;top:.45em;width:2em;height:2em;border-radius:50%;background:#ffd700;color:#000;box-shadow:0 1px 6px rgba(0,0,0,.6)}' +
      '.ua-ep__viewed svg{display:block;width:1.4em;height:1.4em;margin:.3em}' +
      '.ua-ep--watched .ua-ep__img>img{filter:brightness(.6)}' +
      // dark track + bright fill: readable on light and dark stills
      '.ua-ep__progress{position:absolute;left:0;right:0;bottom:0;height:.5em;background:rgba(0,0,0,.7);box-shadow:0 -1px 0 rgba(255,255,255,.25)}' +
      '.ua-ep__progress>div{height:100%;background:#ffd700;box-shadow:0 0 .4em rgba(255,215,0,.9)}' +
      // movies: full-width rows (thumbnail, voice, info, progress)
      '.ua-ep--row{width:100%;display:flex;align-items:center;margin-bottom:.2em;padding:.4em .5em}' +
      '.ua-ep--row .ua-ep__img{width:11em;flex-shrink:0;padding-bottom:6.2em}' +
      '.ua-ep--row .ua-ep__body{flex-grow:1;min-width:0;padding-left:1.2em}' +
      '.ua-ep--row .ua-ep__title{margin-top:0;font-size:1.4em}' +
      '.ua-ep--row .ua-ep__info{font-size:1.05em;margin-top:.3em}' +
      '.ua-ep__badges{margin-top:.15em;line-height:1}' +
      '.ua-ep__badges:empty{display:none}' +
      '.ua-badge{display:inline-block;margin:.3em .35em 0 0;padding:.2em .45em;border-radius:.3em;background:rgba(255,255,255,.16);font-size:.8em;font-weight:600;letter-spacing:.02em}' +
      '.ua-badge--hd{background:rgba(255,255,255,.3)}' +
      '.ua-badge--ua{background:rgba(40,110,220,.6)}' +
      '.ua-badge--ru{background:rgba(200,55,55,.65)}' +
      '.ua-ep.focus .ua-badge{background:rgba(0,0,0,.25)}' +
      '.ua-ep.focus .ua-badge--hd{background:rgba(0,0,0,.4)}' +
      '.ua-ep.focus .ua-badge--ua{background:rgba(40,110,220,.85);color:#fff}' +
      '.ua-ep.focus .ua-badge--ru{background:rgba(200,55,55,.9);color:#fff}' +
      '.ua-ep--row .ua-ep__progress{display:none}' +
      '.ua-ep__bar{margin-top:.6em;height:.35em;border-radius:.2em;background:rgba(255,255,255,.2);max-width:24em}' +
      '.ua-ep__bar>div{height:100%;border-radius:.2em;background:#ffd700}' +
      '.ua-ep--row.focus{background:rgba(255,255,255,.1);border-radius:.8em}' +
      '.ua-ep__title{margin-top:.5em;font-size:1.1em;font-weight:600;line-height:1.25;max-height:2.5em;overflow:hidden}' +
      '.ua-ep__info{opacity:.6;font-size:.9em;margin-top:.2em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.ua-ep.focus .ua-ep__img{box-shadow:0 0 0 .22em #fff}' +
      '.ua-ep.focus .ua-ep__title{color:#fff}' +
      '.ua-online__empty{width:100%;padding:2em .5em;opacity:.7;font-size:1.2em}' +
      '.ua-online__status{width:100%;opacity:.5;padding:.2em .5em}' +
      '.ua-online--button svg{width:1.6em;height:1.6em}' +
      '.ua-fx-link>div{margin-bottom:.8em;line-height:1.4}' +
      '.ua-fx-link__code{font-size:3em;font-weight:700;letter-spacing:.2em;text-align:center;color:#ffd700}' +
      '.ua-fx-link__status{opacity:.6;text-align:center}' +
      // Likhtar's hero banner: its focus `outline` stays square around the rounded card on old WebKit
      // (Tizen 3); a box-shadow ring follows the corners
      '.hero-banner.focus{outline:none !important;box-shadow:0 0 0 .25em #fff,0 10px 30px rgba(0,0,0,.8) !important}';
    $('<style id="ua-online-style">' + css + '</style>').appendTo('head');
  }

  var torrentsOff = false;
  function applyTorrents() {
    try {
      var v = window.localStorage.getItem('ua_online_torrents');
      if (v !== 'on' && v !== '"on"') return;
      window.lampa_settings.torrents_use = true;
      // the main settings screen was built before the plugin loaded, without these folders: put the
      // built-in TorrServer and parser sections back (their own templates, only the folder entry is ours)
      var reg = Lampa.SettingsApi && Lampa.SettingsApi.allComponents && Lampa.SettingsApi.allComponents();
      if (!reg) return;
      var tr = function (k, d) {
        try {
          var t = Lampa.Lang.translate(k);
          return t && t !== k ? t : d;
        } catch (e) {
          return d;
        }
      };
      if (!reg.parser) reg.parser = { component: 'parser', name: tr('settings_main_parser', 'Парсер'), icon: '<img src="./img/icons/settings/parser.svg" />', after: 'player' };
      if (!reg.server) reg.server = { component: 'server', name: tr('settings_main_torrserver', 'TorrServer'), icon: '<img src="./img/icons/settings/server.svg" />', after: 'parser' };
    } catch (e) {}
  }

  function start() {
    try {
      torrentsOff = !!window.lampa_settings && !window.lampa_settings.torrents_use;
    } catch (e) {}
    applyTorrents();
    Lampa.Component.add('ua_online', Component);
    patchAvplay();
    patchNativeVideo();
    addStyles();
    addSettings();
    repairFavorites();
    Lampa.Listener.follow('full', function (e) {
      if (e.type === 'complite') {
        try {
          addButton(e);
        } catch (err) {
          console.error('ua_online', err);
        }
      }
    });
    // card may already be open when plugin loads
    try {
      var a = Lampa.Activity.active();
      if (a && a.component === 'full' && a.activity) {
        addButton({ object: a, data: { movie: a.card || a.movie } });
      }
    } catch (e) {}
    if (Lampa.Manifest) {
      Lampa.Manifest.plugins = Lampa.Manifest.plugins || [];
    }
    console.log('UA Онлайн', VERSION, 'API:', api());
  }

  var started = false;
  function boot() {
    if (started) return;
    started = true;
    start();
  }
  if (window.appready) boot();
  else {
    try {
      Lampa.Listener.follow('app', function (e) {
        if (e.type === 'ready') boot();
      });
    } catch (e) {}
    var timer = setInterval(function () {
      if (window.appready && window.Lampa && Lampa.Component) {
        clearInterval(timer);
        boot();
      }
    }, 300);
  }
})();

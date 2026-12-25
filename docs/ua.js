/*!
 * UA Онлайн — плагін для Lampa: фільми, серіали й аніме українською.
 * Джерела парсяться сервером (Cloudflare Worker / локальний dev-сервер), відео грає напряму.
 */
(function () {
  'use strict';

  if (window.ua_online_plugin) return;
  window.ua_online_plugin = true;

  var VERSION = '0.1.0';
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
    var custom = (Lampa.Storage.get(STORAGE_API, '') || '').replace(/\/+$/, '');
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
  // The Android app plays via a native player without CORS, so it gets direct links.
  var PROXY_HOSTS = /^https:\/\/([a-z0-9-]+\.)*ashdi\.vip\//i;
  function needProxy() {
    var mode = Lampa.Storage.get('ua_online_proxy', 'auto');
    if (mode === 'on') return true;
    if (mode === 'off') return false;
    // TV apps and Android load video cross-origin without CORS checks; only desktop browsers need it
    if (deviceState === true) return false;
    return !isAndroid();
  }
  function videoUrl(u) {
    if (u && PROXY_HOSTS.test(u) && needProxy()) return api() + '/api/hls?u=' + encodeURIComponent(u);
    return u;
  }

  function yearOf(movie) {
    return ((movie.release_date || movie.first_air_date || '') + '').slice(0, 4);
  }

  // Ukrainian title from TMDB regardless of interface language.
  function loadMeta(movie, done) {
    var type = movie.name || movie.first_air_date ? 'tv' : 'movie';
    var meta = {
      title: movie.title || movie.name,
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
      type + '/' + movie.id + '?api_key=' + Lampa.TMDB.key() + '&language=uk&append_to_response=alternative_titles'
    );
    net.silent(
      url,
      function (j) {
        if (j) {
          meta.title = j.title || j.name || meta.title;
          meta.original_title = j.original_title || j.original_name || meta.original_title;
          if (j.imdb_id) meta.imdb_id = j.imdb_id;
          var alts = (j.alternative_titles && (j.alternative_titles.titles || j.alternative_titles.results)) || [];
          meta.alt_titles = alts
            .filter(function (a) {
              return ['UA', 'US', 'GB'].indexOf(a.iso_3166_1) >= 0;
            })
            .map(function (a) {
              return a.title;
            })
            .slice(0, 4)
            .join('|');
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

  function deviceGet(url, ok, fail) {
    if (isAndroid()) {
      var net = new Lampa.Reguest();
      net.timeout(15000);
      net['native'](
        url,
        function (str) {
          ok(typeof str === 'string' ? str : JSON.stringify(str));
        },
        function () {
          fail('native');
        },
        false,
        { dataType: 'text' }
      );
    } else xhrGet(url, ok, fail);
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
        try {
          ok(JSON.parse(x.responseText));
        } catch (e) {
          fail('bad json');
        }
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

  // Calls the API; while it answers {need:[{url}]}, fetch those pages on the device and retry.
  // pick(json) returns the object that may carry `need` (find: results[0], resolve: json).
  function relayCall(path, params, pick, ok, fail) {
    var pages = {};
    var round = 0;
    detectDevice(function (device) {
      if (device) params.device = 1;
      step();
    });
    function step() {
      round++;
      apiPost(
        path,
        params,
        { pages: pages },
        function (json) {
          var r = pick(json) || {};
          if (!r.need || !r.need.length) return ok(json);
          if (round >= 8 || !params.device) return fail('relay');
          var left = r.need.length;
          var failed = false;
          r.need.forEach(function (n) {
            deviceGet(
              n.url,
              function (text) {
                pages[n.url] = text;
                if (--left === 0) step();
              },
              function () {
                if (!failed) {
                  failed = true;
                  fail('device fetch failed: ' + n.url);
                }
              }
            );
          });
        },
        fail
      );
    }
  }

  // ---------- component ----------
  function Component(object) {
    var self = this;
    var network = new Lampa.Reguest();
    var scroll = new Lampa.Scroll({ mask: true, over: true });
    var html = $('<div class="ua-online"><div class="ua-online__head"></div><div class="ua-online__body"></div></div>');
    var head = html.find('.ua-online__head');
    var movie = object.movie || {};
    var meta = null;
    var sourcesList = [];
    var results = {}; // id -> result
    var pending = 0;
    var state = { source: null, season: null, voice: null };
    var last = null;
    var destroyed = false;

    html.find('.ua-online__body').append(scroll.render());

    this.create = function () {
      this.activity.loader(true);
      loadMeta(movie, function (m) {
        meta = m;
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
            sourcesList = (list || []).filter(function (s) {
              if (s.animeOnly && !meta.is_anime) return false;
              if (s.device && !device) return false;
              return !s.types || s.types.indexOf(meta.type) >= 0;
            });
            if (!sourcesList.length) return empty('Немає джерел для цього типу контенту');
            pending = sourcesList.length;
            sourcesList.forEach(querySource);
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

    function done(src, r) {
      if (destroyed) return;
      pending--;
      results[src.id] = r;
      if (state.source) {
        // list is already shown: don't steal focus, only refresh the header
        drawHead();
        return;
      }
      if (r.content && r.content.streams && r.content.streams.length) {
        state.source = src.id;
        resetFilters();
      }
      draw();
    }

    function current() {
      var r = state.source && results[state.source];
      return r && r.content ? r.content : null;
    }

    function streamsOf(content) {
      var list = (content && content.streams) || [];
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
          .map(function (s) {
            return s.voice || 'Українська';
          })
      );
    }

    function resetFilters() {
      var c = current();
      var seasons = seasonsOf(c);
      state.season = seasons.length ? seasons[0] : null;
      var voices = voicesOf(c, state.season);
      state.voice = voices.length ? voices[0] : null;
    }

    function visible() {
      var c = current();
      return streamsOf(c).filter(function (s) {
        if (state.season && s.season !== state.season) return false;
        if (state.voice && (s.voice || 'Українська') !== state.voice) return false;
        return true;
      });
    }

    // ----- rendering -----
    function button(label, value, onEnter) {
      var b = $(
        '<div class="ua-online__btn selector"><span class="ua-online__btn-label">' +
          esc(label) +
          '</span><span class="ua-online__btn-value">' +
          esc(value) +
          '</span></div>'
      );
      b.on('hover:enter', onEnter);
      b.on('hover:focus', function () {
        last = b[0];
      });
      return b;
    }

    function drawHead() {
      if (destroyed) return;
      var focusedIdx = head.children().index(head.find('.focus'));
      head.empty();
      var c = current();
      var found = sourcesList.filter(function (s) {
        return results[s.id] && results[s.id].content;
      }).length;
      var srcLabel = state.source ? results[state.source].name : pending ? 'Пошук…' : '—';
      if (found > 1 || pending) srcLabel += ' (' + found + (pending ? '+…' : '') + ')';
      head.append(button('Джерело', srcLabel, chooseSource));
      var seasons = seasonsOf(c);
      if (seasons.length) head.append(button('Сезон', state.season, chooseSeason));
      var voices = voicesOf(c, state.season);
      if (voices.length > 1 || (voices.length === 1 && seasons.length)) head.append(button('Озвучка', state.voice, chooseVoice));
      var active = Lampa.Activity.active();
      if (active && active.activity === self.activity && Lampa.Controller.enabled().name === 'content') {
        if (focusedIdx >= 0) last = head.children().eq(focusedIdx)[0];
        else if (last && !document.body.contains(last)) last = null;
        Lampa.Controller.collectionSet(html);
        Lampa.Controller.collectionFocus(last || false, html);
      }
    }

    function draw() {
      if (destroyed) return;
      self.activity.loader(false);
      last = null;
      scroll.clear();
      drawHead();
      var c = current();

      if (!c) {
        var found = sourcesList.filter(function (s) {
          return results[s.id] && results[s.id].content;
        }).length;
        var msg = pending
          ? 'Шукаємо в ' + pending + ' джерелах…'
          : found
            ? 'Оберіть джерело'
            : 'Нічого не знайдено українською. Перевірте джерела нижче.';
        scroll.append($('<div class="ua-online__empty">' + esc(msg) + '</div>'));
        if (!pending) appendStatus();
      } else {
        var items = visible();
        items.forEach(function (s, i) {
          var el = item(s, i, items);
          if (i === 0) last = el[0];
          scroll.append(el);
        });
        if (!items.length) scroll.append($('<div class="ua-online__empty">Порожньо</div>'));
      }
      if (Lampa.Activity.active() && Lampa.Activity.active().activity === self.activity) self.start();
    }

    function appendStatus() {
      sourcesList.forEach(function (s) {
        var r = results[s.id] || {};
        var st = r.content ? 'знайдено' : r.code === 'BLOCKED' ? 'сайт блокує сервер' : r.error ? 'помилка' : 'не знайдено';
        scroll.append($('<div class="ua-online__status">' + esc(s.name) + ': ' + esc(st) + '</div>'));
      });
    }

    function hashFor(s) {
      var orig = meta.original_title || meta.title;
      return Lampa.Utils.hash(s.season ? [s.season, s.season > 10 ? ':' : '', s.episode, orig].join('') : orig);
    }

    function item(s, index, list) {
      var title = s.season ? (s.episode ? s.episode + '. ' : '') + (s.title && !/^(серія\s*\d+|\d+\s*серія|епізод\s*\d+|episode\s*\d+|\d+)$/i.test(s.title.trim()) ? s.title : 'Серія ' + (s.episode || index + 1)) : meta.title;
      var info = [];
      info.push(s.voice || 'Українська');
      if (s.quality) info.push(Object.keys(s.quality).join(' / '));
      if (s.subtitles && s.subtitles.length) info.push('субтитри');
      var el = $(
        '<div class="ua-online__item selector">' +
          '<div class="ua-online__item-title">' +
          esc(title) +
          '</div>' +
          '<div class="ua-online__item-info">' +
          esc(info.join(' · ')) +
          '</div>' +
          '<div class="ua-online__item-timeline"></div>' +
          '</div>'
      );
      var view = null;
      try {
        view = Lampa.Timeline.view(hashFor(s));
        el.find('.ua-online__item-timeline').append(Lampa.Timeline.render(view));
      } catch (e) {}
      s._view = view;
      el.on('hover:focus', function () {
        last = el[0];
        scroll.update(el, true);
      });
      el.on('hover:enter', function () {
        play(s, list);
      });
      return el;
    }

    function resolve(s, cb) {
      if (s.file) return cb(true);
      if (!s.link) return cb(false);
      relayCall(
        '/api/resolve',
        { source: state.source, link: s.link },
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
          } else cb(false);
        },
        function () {
          cb(false);
        }
      );
    }

    function toPlayer(s) {
      var title = meta.title + (s.season ? ' / S' + s.season + 'E' + s.episode : '') + (s.voice ? ' · ' + s.voice : '');
      var data = { title: title, url: videoUrl(s.file), timeline: s._view || undefined, card: movie };
      if (s.quality) {
        data.quality = {};
        for (var q in s.quality) data.quality[q] = videoUrl(s.quality[q]);
      }
      if (s.subtitles) data.subtitles = s.subtitles;
      return data;
    }

    function play(s, list) {
      Lampa.Loading.start(function () {
        Lampa.Loading.stop();
      });
      resolve(s, function (ok) {
        Lampa.Loading.stop();
        if (!ok) return Lampa.Noty.show('Не вдалося отримати посилання на відео');
        var data = toPlayer(s);
        var playlist = [];
        if (s.season) {
          list.forEach(function (e) {
            if (e.file) playlist.push(toPlayer(e));
          });
        }
        Lampa.Player.play(data);
        if (playlist.length > 1) Lampa.Player.playlist(playlist);
        else Lampa.Player.playlist([data]);
        if (s._view) Lampa.Timeline.update(s._view);
        // resolve the remaining episodes of the season in the background for next/prev
        if (s.season) backgroundResolve(list);
      });
    }

    function backgroundResolve(list) {
      var todo = list.filter(function (e) {
        return !e.file && e.link;
      });
      if (!todo.length) return;
      var i = 0;
      var active = 0;
      function next() {
        if (destroyed) return;
        while (active < 3 && i < todo.length) {
          active++;
          resolve(todo[i++], function () {
            active--;
            if (i >= todo.length && active === 0) {
              var pl = list
                .filter(function (e) {
                  return e.file;
                })
                .map(toPlayer);
              try {
                Lampa.Player.playlist(pl);
              } catch (e) {}
            } else next();
          });
        }
      }
      next();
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

    function chooseSource() {
      var items = sourcesList.map(function (s) {
        var r = results[s.id];
        var n = r && r.content && r.content.streams ? r.content.streams.length : 0;
        var sub = !r ? 'шукаємо…' : r.content ? (meta.type === 'tv' ? n + ' епізодів' : n + ' варіантів') : r.code === 'BLOCKED' ? 'сайт блокує сервер' : r.error ? 'помилка' : 'не знайдено';
        return { title: s.name, subtitle: sub, selected: state.source === s.id, id: s.id, ghost: !(r && r.content) };
      });
      select('Джерело', items, function (a) {
        if (!(results[a.id] && results[a.id].content)) return;
        state.source = a.id;
        resetFilters();
        draw();
      });
    }

    function chooseSeason() {
      select(
        'Сезон',
        seasonsOf(current()).map(function (n) {
          return { title: 'Сезон ' + n, selected: n === state.season, n: n };
        }),
        function (a) {
          state.season = a.n;
          var voices = voicesOf(current(), state.season);
          if (voices.indexOf(state.voice) < 0) state.voice = voices[0];
          draw();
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
          state.voice = a.v;
          draw();
        }
      );
    }

    function empty(msg) {
      self.activity.loader(false);
      scroll.clear();
      scroll.append($('<div class="ua-online__empty">' + esc(msg) + '</div>'));
      self.start();
    }

    // ----- lifecycle -----
    this.start = function () {
      if (Lampa.Activity.active() && Lampa.Activity.active().activity !== this.activity) return;
      Lampa.Background.immediately(Lampa.Utils.cardImgBackground(movie));
      Lampa.Controller.add('content', {
        toggle: function () {
          Lampa.Controller.collectionSet(html);
          Lampa.Controller.collectionFocus(last || false, html);
        },
        up: function () {
          if (Navigator.canmove('up')) Navigator.move('up');
          else Lampa.Controller.toggle('head');
        },
        down: function () {
          Navigator.move('down');
        },
        left: function () {
          if (Navigator.canmove('left')) Navigator.move('left');
          else Lampa.Controller.toggle('menu');
        },
        right: function () {
          Navigator.move('right');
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
      network.clear();
      scroll.destroy();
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
      var play = visibleRow.find('.button--play');
      if (play.length) play.after(clone);
      else visibleRow.prepend(clone);
    } else if (!torrent.length) render.find('.full-start__buttons').append(btn);
  }

  function addSettings() {
    if (!Lampa.SettingsApi) return;
    Lampa.SettingsApi.addComponent({ component: 'ua_online', name: 'UA Онлайн', icon: ICON });
    Lampa.SettingsApi.addParam({
      component: 'ua_online',
      param: { name: STORAGE_API, type: 'input', values: '', default: '' },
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
      param: { name: 'ua_online_about', type: 'static' },
      field: { name: 'Версія ' + VERSION, description: 'UAFlix, Eneyida, UASerials, UAni, AniHub та інші' },
    });
  }

  function addStyles() {
    var css =
      '.ua-online{padding:1.5em 1.5em 0}' +
      '.ua-online__head{display:flex;flex-wrap:wrap;gap:.6em;margin-bottom:1em}' +
      '.ua-online__btn{background:rgba(255,255,255,.08);border-radius:.4em;padding:.55em .9em;font-size:1.1em}' +
      '.ua-online__btn.focus{background:#fff;color:#000}' +
      '.ua-online__btn-label{opacity:.6;margin-right:.5em}' +
      '.ua-online__item{background:rgba(255,255,255,.06);border-radius:.5em;padding:.9em 1.1em;margin-bottom:.6em}' +
      '.ua-online__item.focus{background:#fff;color:#000}' +
      '.ua-online__item-title{font-size:1.3em;font-weight:600}' +
      '.ua-online__item-info{opacity:.65;margin-top:.25em}' +
      '.ua-online__item-timeline{margin-top:.4em}' +
      '.ua-online__empty{padding:2em 0;opacity:.7;font-size:1.2em}' +
      '.ua-online__status{opacity:.5;padding:.2em 0}' +
      '.ua-online--button svg{width:1.6em;height:1.6em}';
    $('<style id="ua-online-style">' + css + '</style>').appendTo('head');
  }

  function start() {
    Lampa.Component.add('ua_online', Component);
    addStyles();
    addSettings();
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

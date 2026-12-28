// YouTube fallback source: title/episode matching, page parsing, whitelist, Google's bot check,
// and the API asking it only when every other source came back empty.
// Run: node --test test/youtube.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/core/http.js';
import { CLIENT_UA } from '../src/core/client.js';
import youtube, { namesTitle, episodeOf, initialData, parseSearch, parsePanel } from '../src/sources/youtube.js';

const STB = 'UCrb7XNZEwPheovXjgbkH5vg';
const ODESA = 'UCxh_TkSralaVxmsLNYCXeoQ';
const OTHER = 'UCq44KlXoCkZKcIfMCgk5_yQ';

const video = (id, title, channel, length) => ({
  videoRenderer: { videoId: id, title: { runs: [{ text: title }] }, ownerText: { runs: [{ text: 'x', navigationEndpoint: { browseEndpoint: { browseId: channel } } }] }, lengthText: { simpleText: length } },
});
const playlist = (id, title, channel, count, first) => ({
  lockupViewModel: {
    contentId: id,
    contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST',
    contentImage: { badge: { text: `${count} відео` } },
    rendererContext: { commandContext: { onTap: { innertubeCommand: { watchEndpoint: { videoId: first, playlistId: id } } } } },
    metadata: {
      lockupMetadataViewModel: {
        title: { content: title },
        metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'СТБ', commandRuns: [{ onTap: { innertubeCommand: { browseEndpoint: { browseId: channel } } } }] } }] }] } },
      },
    },
  },
});
const page = (data) => `<html><script>var ytInitialData = ${JSON.stringify(data)};</script></html>`;
const panel = (items) => ({ contents: { twoColumnWatchNextResults: { playlist: { playlist: { contents: items.map(([id, title, len]) => ({ playlistPanelVideoRenderer: { videoId: id, title: { simpleText: title }, lengthText: { simpleText: len } } })) } } } } });

test('title match: whole phrase, a close year for films, later years for series', () => {
  const film = { title: 'Захар Беркут', year: 1972, type: 'movie' };
  assert.ok(namesTitle('Захар Беркут (1971) історична драма', film));
  assert.ok(!namesTitle('Захар Беркут (2019)', film));
  assert.ok(!namesTitle('Захар Беркутенко', film));
  const series = { title: 'Спіймати Кайдаша', year: 2020, type: 'tv' };
  assert.ok(namesTitle('Серіал Спіймати Кайдаша 2 серія | КРАЩІ СЕРІАЛИ 2022', series));
  assert.ok(!namesTitle('Спіймати Кайдаша 1998', series));
});

test('episode numbers; ranges and compilations are skipped', () => {
  assert.deepEqual(episodeOf('Серіал Спіймати Кайдаша 3 серія | ДИВИТИСЯ ОНЛАЙН'), { season: 1, episode: 3 });
  assert.deepEqual(episodeOf('Лис Микита | 12 серія | Півень'), { season: 1, episode: 12 });
  assert.deepEqual(episodeOf('Кайдаші. Сезон 2. Серія 5'), { season: 2, episode: 5 });
  assert.equal(episodeOf('Спіймати Кайдаша 1–4 серії'), null);
  assert.equal(episodeOf('Сезон 1. Серія 9–10'), null);
  assert.equal(episodeOf('Перші ластівки: всі серії підряд'), null);
  assert.equal(episodeOf('Первые ласточки. 1 серия'), null);
});

test('ytInitialData from a desktop page and from an m.youtube.com page (escaped string)', () => {
  const data = panel([['aaaaaaaaaaa', 'Лис Микита | 1 серія', '12:08']]);
  assert.deepEqual(parsePanel(initialData(page(data))), [{ id: 'aaaaaaaaaaa', title: 'Лис Микита | 1 серія', length: 728 }]);
  const escaped = JSON.stringify(data).replace(/[{}"':\\]/g, (c) => '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0'));
  const mobile = `<script>var ytInitialData = '${escaped}';</script>`;
  assert.deepEqual(parsePanel(initialData(mobile)), parsePanel(data));
});

test('search results: videos and playlists with their first video', () => {
  const r = parseSearch({ x: [video('C3Pz_uVChec', 'Захар Беркут (1971)', ODESA, '1:32:48'), playlist('PLx', 'Спіймати Кайдаша', STB, 12, 'Nnf9Ab8g_lQ')] });
  assert.deepEqual(r.videos, [{ id: 'C3Pz_uVChec', title: 'Захар Беркут (1971)', channel: ODESA, length: 5568 }]);
  assert.deepEqual(r.playlists, [{ id: 'PLx', title: 'Спіймати Кайдаша', channel: STB, count: 12, first: 'Nnf9Ab8g_lQ' }]);
});

function fakeYouTube(seen, routes) {
  return async (url, init) => {
    seen.push({ url, headers: init.headers, redirect: init.redirect });
    for (const [re, answer] of routes) {
      if (re.test(url)) {
        if (answer.location) return { ok: false, status: 302, url, headers: new Headers({ location: answer.location }), text: async () => '' };
        return { ok: true, status: 200, url, headers: new Headers(), text: async () => answer };
      }
    }
    return { ok: false, status: 404, url, headers: new Headers(), text: async () => '' };
  };
}

test('film: only the official channels, the full film, not trailers; our client name', async () => {
  const seen = [];
  globalThis.fetch = fakeYouTube(seen, [
    [/results\?/, page({ r: [
      video('reupload000', 'ЗАХАР БЕРКУТ (1971) драма 4K', OTHER, '1:32:48'),
      video('trailer0000', 'Захар Беркут - Офіційний трейлер', ODESA, '2:34'),
      video('C3Pz_uVChec', 'Захар Беркут (1971) історична драма', ODESA, '1:32:48'),
    ] })],
  ]);
  const c = await youtube.find({ title: 'Захар Беркут', original_title: 'Захар Беркут', year: 1972, type: 'movie' }, createContext());
  assert.deepEqual(c.streams.map((s) => [s.voice, s.file]), [['Одеська кіностудія', 'https://www.youtube.com/watch?v=C3Pz_uVChec']]);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].headers['User-Agent'], CLIENT_UA);
  assert.equal(seen[0].redirect, 'manual');
});

test('series: the playlist panel gives the episodes, Russian-titled teasers are dropped', async () => {
  const seen = [];
  globalThis.fetch = fakeYouTube(seen, [
    [/results\?.*sp=/, page({ r: [playlist('PLstb', 'Сериал Спіймати Кайдаша (2022)', STB, 3, 'Nnf9Ab8g_lQ')] })],
    [/m\.youtube\.com\/watch\?v=Nnf9Ab8g_lQ&list=PLstb/, page(panel([
      ['Nnf9Ab8g_lQ', 'Серіал Спіймати Кайдаша 1 серія | КРАЩІ СЕРІАЛИ 2022', '52:28'],
      ['J8TRovG033Y', 'Серіал Спіймати Кайдаша 2 серія', '48:44'],
      ['RRbeBa58JL8', 'Серіал Спіймати Кайдаша 3 серія', '49:14'],
      ['teaser00000', 'Спіймати Кайдаша (расширенная версия) – 4 серия', '3:16'],
    ]))],
  ]);
  const c = await youtube.find({ title: 'Спіймати Кайдаша', original_title: 'Спіймати Кайдаша', year: 2020, type: 'tv' }, createContext());
  assert.deepEqual(c.streams.map((s) => [s.voice, s.season, s.episode]), [['СТБ', 1, 1], ['СТБ', 1, 2], ['СТБ', 1, 3]]);
  assert.equal(seen.length, 2);
});

test("Google's «unusual traffic» redirect is reported as BLOCKED, not followed", async () => {
  globalThis.fetch = fakeYouTube([], [[/results\?/, { location: 'https://www.google.com/sorry/index?continue=x' }]]);
  await assert.rejects(youtube.find({ title: 'Камінний хрест', year: 1968, type: 'movie' }, createContext()), (e) => e.code === 'BLOCKED');
});

test('the API asks fallback sources only when every other source found nothing', async () => {
  const { handleApi } = await import('../src/api.js');
  const asked = [];
  const { sources } = await import('../src/sources/index.js');
  const saved = sources.map((s) => s.find);
  try {
    for (const s of sources) {
      s.find = async () => {
        asked.push(s.id);
        return s.id === 'uafix' && found ? { title: 't', url: 'u', streams: [{ voice: 'Дубляж', file: 'https://x/1.m3u8' }] } : null;
      };
    }
    let found = true;
    await handleApi(new Request('http://x/api/find?title=Test1&year=2001&type=movie'), {});
    assert.ok(asked.includes('uafix') && !asked.includes('youtube'));
    asked.length = 0;
    found = false;
    await handleApi(new Request('http://x/api/find?title=Test2&year=2001&type=movie'), {});
    assert.ok(asked.includes('youtube'));
  } finally {
    sources.forEach((s, i) => (s.find = saved[i]));
  }
});

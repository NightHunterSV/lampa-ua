// Mikai: player answer parsing, our client name in User-Agent, licensed titles, lazy episodes.
// Run: node --test test/mikai.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/core/http.js';
import { CLIENT_UA } from '../src/core/client.js';
import mikai, { playerItems, voiceOf } from '../src/sources/mikai.js';

const PLAYER = {
  licensed: false,
  releases: [
    {
      kind: 'voice',
      teams: [{ name: 'Glass Moon' }],
      episodes: [
        { number: 1, sources: [{ provider: 'ashdi', embedUrl: 'https://ashdi.vip/vod/104136' }, { provider: 'moon', embedUrl: 'https://moonanime.art/iframe/x/' }] },
        { number: 1.5, sources: [{ provider: 'ashdi', embedUrl: 'https://ashdi.vip/vod/104999' }] },
        { number: 2, sources: [{ provider: 'ashdi', embedUrl: 'https://ashdi.vip/vod/104137?autoplay=1' }] },
        { number: 3, sources: [{ provider: 'moon', embedUrl: 'https://moonanime.art/iframe/y/' }] },
      ],
    },
    { kind: 'sub', teams: [{ name: 'Netflix' }], episodes: [{ number: 1, sources: [{ provider: 'ashdi', embedUrl: 'https://ashdi.vip/vod/305400' }] }] },
    { kind: 'voice', teams: [{ name: 'Lil_Che' }], episodes: [{ number: 1, sources: [{ provider: 'moon', embedUrl: 'https://moonanime.art/iframe/z/' }] }] },
  ],
};

test('voice labels keep team names and mark subtitles', () => {
  assert.equal(voiceOf({ kind: 'voice', teams: [{ name: 'QTV' }, { name: 'Клан Кайзоку' }] }), 'QTV & Клан Кайзоку');
  assert.equal(voiceOf({ kind: 'sub', teams: [{ name: 'Netflix' }] }), 'Netflix (субтитри)');
});

test('only whole episodes with an ashdi /vod/ source are kept', () => {
  assert.deepEqual(playerItems(PLAYER), [
    { voice: 'Glass Moon', episode: 1, url: 'https://ashdi.vip/vod/104136' },
    { voice: 'Glass Moon', episode: 2, url: 'https://ashdi.vip/vod/104137' },
    { voice: 'Netflix (субтитри)', episode: 1, url: 'https://ashdi.vip/vod/305400' },
  ]);
});

function fakeApi(seen, player) {
  return async (url, init) => {
    seen.push({ url, headers: init.headers });
    const body = url.includes('/player')
      ? { ok: true, result: player }
      : { ok: true, result: [{ ids: { mikai: 2612, slug: 'tovarystvo-sirokrylykh' }, titles: { ua: 'Товариство Сірокрилих', english: 'Haibane Renmei', original: 'Haibane Renmei' }, format: 'tv', year: 2002 }] };
    return { ok: true, status: 200, url, headers: new Headers(), text: async () => JSON.stringify(body) };
  };
}

const META = { title: 'Товариство сірокрилих', original_title: '灰羽連盟', year: 2002, type: 'tv', is_anime: true, alt_titles: [] };

test('series: episodes come back as lazy links; every request names our client', async () => {
  const seen = [];
  globalThis.fetch = fakeApi(seen, PLAYER);
  const content = await mikai.find(META, createContext());
  assert.equal(content.url, 'https://mikai.me/anime/2612-tovarystvo-sirokrylykh');
  assert.deepEqual(
    content.streams.map((s) => [s.voice, s.episode, s.link]),
    [
      ['Glass Moon', 1, 'https://ashdi.vip/vod/104136#Glass%20Moon'],
      ['Glass Moon', 2, 'https://ashdi.vip/vod/104137#Glass%20Moon'],
      ['Netflix (субтитри)', 1, 'https://ashdi.vip/vod/305400#Netflix%20(%D1%81%D1%83%D0%B1%D1%82%D0%B8%D1%82%D1%80%D0%B8)'],
    ],
  );
  assert.ok(seen.length >= 2);
  for (const r of seen) assert.equal(r.headers['User-Agent'], CLIENT_UA);
});

test('a title under a Ukrainian licence gives nothing', async () => {
  globalThis.fetch = fakeApi([], { licensed: true, releases: [] });
  assert.equal(await mikai.find(META, createContext()), null);
});

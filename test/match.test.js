// Title matching: a whole title only, the year must fit, a file named for another year is refused.
// Both wrong matches were seen under the card «Крижане серце» (Frozen, 2013, TMDB 109445):
// UASerials opened «Мерзла земля» (The Frozen Ground, 2013), UAFilm the 2010 horror «Frozen».
// Run: node --test test/match.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { norm, titleScore, titleLike, pickBest, fileYears, fileYearOk } from '../src/core/match.js';
import { runSource, shapeFor } from '../src/api.js';
import uaserials from '../src/sources/uaserials.js';
import uafilm from '../src/sources/uafilm.js';
import uaserialtv from '../src/sources/uaserialtv.js';

const FROZEN = { title: 'Крижане серце', original_title: 'Frozen', year: 2013, type: 'movie', alt_titles: ['Frozen', 'Холодне серце'] };
const ZOOTOPIA = { title: 'Зоотрополіс', original_title: 'Zootopia', year: 2016, type: 'movie', alt_titles: ['Zootropolis'] };

test('a title that only contains the wanted one is not a match', () => {
  assert.equal(titleScore('The Frozen Ground', FROZEN), 0);
  assert.equal(titleScore('Frozen Fever', FROZEN), 0);
  assert.equal(titleScore('Крижане серце: Різдво з Олафом', FROZEN), 0);
  assert.equal(titleScore('Зоотрополіс 2', ZOOTOPIA), 0);
  assert.equal(titleScore('Zoo', ZOOTOPIA), 0);
});

test('the whole title matches: local, original, alternative, one part of "a / b", season pages', () => {
  assert.equal(titleScore('Крижане серце', FROZEN), 1);
  assert.equal(titleScore('FROZEN (2013)', FROZEN), 1);
  assert.equal(titleScore('Холодне серце', FROZEN), 1);
  assert.equal(titleScore('Zootropolis', ZOOTOPIA), 1);
  assert.equal(titleScore('Дюна / Dune', { title: 'Дюна', original_title: 'Dune' }), 1);
  assert.equal(titleScore('Гра Престолів (Сезон 2)', { title: 'Гра престолів', original_title: 'Game of Thrones' }), 1);
  assert.equal(titleScore('Гра престолів 3 сезон', { title: 'Гра престолів', original_title: 'Game of Thrones' }), 1);
  // the site's own notes after the title: seasons on the page, «final season»
  const titans = { title: 'Атака титанів', original_title: '進撃の巨人', alt_titles: ['Attack on Titan'] };
  assert.equal(titleScore('Атака титанів [1-4 сезон]', titans), 1);
  assert.equal(titleScore('Атака Титанів (Фінал)', titans), 1);
  assert.equal(titleScore('Атака титанів 1-4 сезон', titans), 1);
  assert.equal(titleScore('Атака титанів: Втрачені дівчата', titans), 0);
  // a title that is all brackets is not a note
  assert.equal(titleScore('[REC]', { title: '[REC]', original_title: '[REC]' }), 1);
});

test('the same title written differently: Roman numerals, Latin look-alikes of Cyrillic letters', () => {
  // TMDB: «Зоряні війни: Епізод 4 — Нова надія» / Star Wars (1977); the sites, as they spell it
  const wars = { title: 'Зоряні війни: Епізод 4 — Нова надія', original_title: 'Star Wars', year: 1977, type: 'movie', alt_titles: ['Star Wars: A New Hope'] };
  assert.equal(titleScore('Зоряні війни: Епізод IV – Нова надія', wars), 1);
  assert.equal(titleScore('Зорянi вiйни: Епiзод 4 - Нова надiя', wars), 1); // Latin i
  assert.equal(titleScore('Зоряні війни: Епізод ІV - Нова надія', wars), 1); // Cyrillic І in the numeral
  assert.equal(titleScore('Зоряні війни: Епізод 5 - Імперія завдає удару у відповідь', wars), 0);
  assert.equal(norm('Frozen II'), norm('Frozen 2'));
  assert.equal(titleScore('Frozen II', FROZEN), 0);
  // I, V and X stay words; "x" between words is still a separator
  assert.equal(norm('V for Vendetta'), 'v for vendetta');
  assert.equal(norm('Я і ти'), 'я і ти');
  assert.equal(norm('Hunter x Hunter'), norm('Hunter × Hunter'));
  assert.equal(norm('Мисливець х Мисливець'), 'мисливець мисливець');
  // Latin words are left alone
  assert.equal(norm('Pixar: Coco'), 'pixar coco');
  assert.equal(norm('The Constructor'), 'the constructor');
});

test('titleLike: a wanted name followed by a subtitle, not a name inside a longer one', () => {
  const note = { title: 'Зошит смерті', original_title: 'DEATH NOTE', alt_titles: ['Death Note'] };
  assert.equal(titleLike('Death Note: Desu nôto', note), true);
  assert.equal(titleLike('Death Note - Desu nôto', note), true);
  assert.equal(titleScore('Death Note: Desu nôto', note), 0);
  assert.equal(titleLike('Deathnote', note), false);
  assert.equal(titleLike('The Frozen Ground', FROZEN), false);
  assert.equal(titleLike("Guillermo del Toro's Pinocchio", { title: 'Піноккіо', original_title: 'Pinocchio', alt_titles: ["Disney's Pinocchio"] }), false);
  // which is why it never decides alone
  assert.equal(titleLike('Frozen: The Ground', FROZEN), true);
});

test('pickBest: «The Frozen Ground» of the same year is refused, and so is «Frozen» of 2010', () => {
  const ground = { title: 'Мерзла земля', original_title: 'The Frozen Ground', year: 2013, url: 'a' };
  const horror = { title: 'Замерзлі', original_title: 'Frozen', year: 2010, url: 'b' };
  const olaf = { title: 'Крижане серце: Різдво з Олафом', original_title: "Olaf's Frozen Adventure", year: 2017, url: 'c' };
  assert.equal(pickBest([ground, horror, olaf], FROZEN), null);
  const right = { title: 'Крижане серце', original_title: 'Frozen', year: 2013, url: 'd' };
  assert.equal(pickBest([ground, horror, olaf, right], FROZEN).url, 'd');
});

test('pickBest: the year may differ by one; a film with no year at all is refused', () => {
  const c = { title: 'Зоотрополіс', original_title: 'Zootopia', url: 'z' };
  assert.equal(pickBest([{ ...c, year: 2016 }], ZOOTOPIA).url, 'z');
  assert.equal(pickBest([{ ...c, year: 2017 }], ZOOTOPIA).url, 'z');
  assert.equal(pickBest([{ ...c, year: 2018 }], ZOOTOPIA), null);
  assert.equal(pickBest([c], ZOOTOPIA), null);
  // first pass of sources that read the year on the title's page: meta without a year
  assert.equal(pickBest([c], { ...ZOOTOPIA, year: undefined }).url, 'z');
  // series: sites show the year of the latest season, callers drop it
  assert.equal(pickBest([{ title: 'Блуі', original_title: 'Bluey', url: 's' }], { title: 'Блуі', original_title: 'Bluey', year: 2018, type: 'tv' }).url, 's');
});

test('years in a file name', () => {
  const zoo = 'https://ashdi.vip/video30/2/new/zootopia_2016_bdremux_1080p_ukreng_utopia_230270/hls/DKuXi3CHjuRfkhH+BoU=/index.m3u8';
  assert.deepEqual(fileYears(zoo), [2016]);
  assert.deepEqual(fileYears('https://s30.hdvbua.pro/media1/hls/films/frozen_2010_bdrip_1080p_82875/hls/index.m3u8'), [2010]);
  // a year inside the title: every candidate is kept, any of them may fit
  assert.deepEqual(fileYears('https://s1.hdvbua.pro/media/hls/films/blade_runner_2049_2017_bdrip_1080p_1234/hls/index.m3u8'), [2049, 2017]);
  assert.deepEqual(fileYears('https://zetvideo.net/vid/1/films/the.lion.king.1994.bdremux.1080p.ukr.eng_17256/hls/index.m3u8'), [1994]);
  // not release names: plain folders, an upload date, a frame size, a transliterated title with an id
  assert.deepEqual(fileYears('https://s11.hdvbua.pro/media/content/stream/2025/1011174/11107913/index.m3u8'), []);
  assert.deepEqual(fileYears('https://cdn.example/uploads/video_2020_05_12/index.m3u8'), []);
  assert.deepEqual(fileYears('https://cdn.example/films/movie_1920x1080_h264/index.m3u8'), []);
  assert.deepEqual(fileYears('https://ashdi.vip/video30/2/films/xolodne_sercze_467/hls/abc=/index.m3u8'), []);
  assert.deepEqual(fileYears('not a url'), []);
  assert.deepEqual(fileYears('https://cdn.example/films/bad%zz_2016_bdrip/index.m3u8'), []);

  assert.equal(fileYearOk(zoo, 2016), true);
  assert.equal(fileYearOk(zoo, 2017), true);
  assert.equal(fileYearOk('https://s30.hdvbua.pro/media1/hls/films/frozen_2010_bdrip_1080p_82875/hls/index.m3u8', 2013), false);
  assert.equal(fileYearOk('https://s1.hdvbua.pro/media/hls/films/blade_runner_2049_2017_bdrip_1080p_1234/hls/index.m3u8', 2017), true);
  assert.equal(fileYearOk('https://cdn.example/a/b/index.m3u8', 2013), true);
  assert.equal(fileYearOk(zoo, undefined), true);
});

test('shapeFor: a film keeps only files of its own year; series are left alone', () => {
  const good = { voice: 'A', file: 'https://s30.hdvbua.pro/media1/hls/films/frozen_2013_bdrip_1080p_11111/hls/index.m3u8' };
  const bad = { voice: 'B', file: 'https://s30.hdvbua.pro/media1/hls/films/frozen_2010_bdrip_1080p_82875/hls/index.m3u8' };
  const lazy = { voice: 'C', link: 'https://ashdi.vip/vod/1' };
  assert.equal(shapeFor(FROZEN, { title: 't', url: 'u', streams: [bad] }), null);
  assert.deepEqual(shapeFor(FROZEN, { title: 't', url: 'u', streams: [bad, good, lazy] }).streams, [good, lazy]);
  const tv = { ...FROZEN, type: 'tv' };
  assert.deepEqual(shapeFor(tv, { title: 't', url: 'u', streams: [bad] }).streams, [bad]);
});

// ---- the sites, as they answered on 2026-12-30 (markup cut down to what the parsers read) ----

function site(pages, seen = []) {
  return async (url) => {
    seen.push(url);
    const key = Object.keys(pages).find((k) => url === k || (k.endsWith('*') && url.startsWith(k.slice(0, -1))));
    if (!key) return { ok: false, status: 404, url, headers: new Headers(), text: async () => 'not found' };
    return { ok: true, status: 200, url, headers: new Headers(), text: async () => pages[key] };
  };
}

const uasCard = (id, slug, title, orig) => `<div class="short-item width-16"><div class="short-cols fx-row">
  <a class="short-img img-fit" href="https://uaserials.my/${id}-${slug}.html"><img alt="${title}"></a>
  <div class="th-title truncate" align="center">${title}</div>
  <div class="th-title-oname truncate" align="center">${orig}</div></div></div>`;
const uasPage = (title, year, embed) => `<html><head><title>Фільм «${title}» ${year} українською онлайн</title></head><body>
  <li><span>Рік:</span> <a href="https://uaserials.my/year/${year}/">${year}</a></li>
  <iframe class="lazyload" title="Плеєр" data-src="https://hdvbua.pro/embed/${embed}" allowfullscreen></iframe></body></html>`;
const player = (file) => `<script>var player = new Playerjs({id:"player", file: "${file}", poster: ""});</script>`;

const UASERIALS = {
  // search by «Крижане серце»: only the short film; search by «Frozen»: everything with the word
  'https://uaserials.my/index.php?do=search&subaction=search&story=%D0%9A*':
    uasCard(5647, 'kryzhane-serce-rizdvo-z-olafom-2017', 'Крижане серце: Різдво з Олафом', "Olaf's Frozen Adventure"),
  'https://uaserials.my/index.php?do=search&subaction=search&story=Frozen':
    uasCard(4322, 'merzla-zemlya', 'Мерзла земля', 'The Frozen Ground') +
    uasCard(5660, 'kryzhana-lyhomanka', 'Крижана лихоманка', 'Frozen Fever') +
    uasCard(6737, 'zamerzla-planeta', 'Замерзла планета', 'Frozen Planet') +
    uasCard(6786, 'zamerzli', 'Замерзлі', 'Frozen') +
    uasCard(5647, 'kryzhane-serce-rizdvo-z-olafom-2017', 'Крижане серце: Різдво з Олафом', "Olaf's Frozen Adventure"),
  'https://uaserials.my/index.php?do=search&subaction=search&story=*': '',
  'https://uaserials.my/4322-merzla-zemlya.html': uasPage('Мерзла земля', 2013, '4322/b0c42c552'),
  'https://uaserials.my/5660-kryzhana-lyhomanka.html': uasPage('Крижана лихоманка', 2015, '5660/aaa'),
  'https://uaserials.my/6737-zamerzla-planeta.html': uasPage('Замерзла планета', 2011, '6737/bbb'),
  'https://uaserials.my/6786-zamerzli.html': uasPage('Замерзлі', 2010, '6786/DhaL7GPk2'),
  'https://uaserials.my/5647-kryzhane-serce-rizdvo-z-olafom-2017.html': uasPage('Крижане серце: Різдво з Олафом', 2017, '5647/ccc'),
  'https://hdvbua.pro/embed/4322/b0c42c552': player('https://s30.hdvbua.pro/media2/hls/films/the_frozen_ground_2013_bdrip_1080p_35657/hls/index.m3u8'),
  'https://hdvbua.pro/embed/6786/DhaL7GPk2': player('https://s30.hdvbua.pro/media1/hls/films/frozen_2010_bdrip_1080p_82875/hls/index.m3u8'),
};

test('UASerials: «Крижане серце» (2013) is not on the site, so nothing comes back', async () => {
  const seen = [];
  globalThis.fetch = site(UASERIALS, seen);
  const r = await runSource(uaserials, FROZEN);
  assert.equal(r.error, undefined);
  assert.equal(r.content, null);
  // «Мерзла земля» is not even opened; no player is asked for
  assert.ok(!seen.includes('https://uaserials.my/4322-merzla-zemlya.html'));
  assert.ok(!seen.some((u) => u.startsWith('https://hdvbua.pro/')));
});

test('UASerials: the horror «Frozen» (2010) still opens under its own card', async () => {
  globalThis.fetch = site(UASERIALS);
  const r = await runSource(uaserials, { title: 'Замерзлі', original_title: 'Frozen', year: 2010, type: 'movie', alt_titles: [] });
  assert.equal(r.content.url, 'https://uaserials.my/6786-zamerzli.html');
  assert.match(r.content.streams[0].file, /frozen_2010_bdrip/);
});

test('UASerials: a right match is kept («Зоотрополіс», 2016)', async () => {
  globalThis.fetch = site({
    'https://uaserials.my/index.php?do=search&subaction=search&story=*':
      uasCard(1200, 'zootropolis', 'Зоотрополіс', 'Zootopia') + uasCard(9100, 'zootropolis-2', 'Зоотрополіс 2', 'Zootopia 2'),
    'https://uaserials.my/1200-zootropolis.html': uasPage('Зоотрополіс', 2016, '1200/zzz'),
    'https://uaserials.my/9100-zootropolis-2.html': uasPage('Зоотрополіс 2', 2025, '9100/yyy'),
    'https://hdvbua.pro/embed/1200/zzz': player('https://s30.hdvbua.pro/media2/hls/films/zootopia_2016_bdrip_1080p_40001/hls/index.m3u8'),
  });
  const r = await runSource(uaserials, ZOOTOPIA);
  assert.equal(r.content.url, 'https://uaserials.my/1200-zootropolis.html');
  assert.equal(r.content.streams.length, 1);
  assert.match(r.content.streams[0].file, /zootopia_2016_bdrip/);
});

// UAFilm: the page is the right one (title, original title, year), the player on it is not
const uafilmPage = (embed) => `<html><head><title>Мультфільм Крижане серце (2013) — дивитись онлайн українською</title></head><body>
  <h1 class="info-title__title-h1 title-project seo-h1__position">Крижане серце (2013)</h1>
  <div class="info-title__original-name">Frozen</div>
  <div class="film-player kino-player" id="watch-player" data-type='movie' data-player-url="https://franko.uacdn.online/show/20066"
    data-player-backup-url="https://hdvbua.pro/embed/${embed}" aria-label="Перегляд"></div></body></html>`;
const UAFILM_SEARCH = '<a href="https://uafilm.me/18655-frozen.html">Крижане серце</a><a href="https://uafilm.me/10627-olafs-frozen-adventure.html">Крижане серце: Різдво з Олафом</a>';
const OLAF = `<html><body><h1 class="info-title__title-h1">Крижане серце: Різдво з Олафом (2017)</h1><div class="info-title__original-name">Olaf's Frozen Adventure</div>
  <div class="film-player" data-player-backup-url="https://hdvbua.pro/embed/5647/ccc"></div></body></html>`;

test('UAFilm: the page of «Крижане серце» (2013) with the player of «Frozen» (2010) gives nothing', async () => {
  globalThis.fetch = site({
    'https://uafilm.me/index.php?do=search*': UAFILM_SEARCH,
    'https://uafilm.me/18655-frozen.html': uafilmPage('6786/DhaL7GPk2'),
    'https://uafilm.me/10627-olafs-frozen-adventure.html': OLAF,
    'https://hdvbua.pro/embed/6786/DhaL7GPk2': player('https://s30.hdvbua.pro/media1/hls/films/frozen_2010_bdrip_1080p_82875/hls/index.m3u8'),
  });
  const lines = [];
  const r = await runSource(uafilm, FROZEN, { log: (m) => lines.push(m) });
  assert.equal(r.error, undefined);
  assert.equal(r.content, null);
  assert.ok(lines.some((l) => /file of another year dropped/.test(l)));
});

test('UAFilm: the same page with the film of its own year is returned', async () => {
  globalThis.fetch = site({
    'https://uafilm.me/index.php?do=search*': UAFILM_SEARCH,
    'https://uafilm.me/18655-frozen.html': uafilmPage('7001/ok'),
    'https://uafilm.me/10627-olafs-frozen-adventure.html': OLAF,
    'https://hdvbua.pro/embed/7001/ok': player('https://s30.hdvbua.pro/media1/hls/films/frozen_2013_bdrip_1080p_70011/hls/index.m3u8'),
  });
  const r = await runSource(uafilm, FROZEN);
  assert.equal(r.content.url, 'https://uafilm.me/18655-frozen.html');
  assert.match(r.content.streams[0].file, /frozen_2013_bdrip/);
});

// UASerial (uaserial.tv): cards carry a title and a year, the original title is on the page
const ustCard = (path, title, year) => `<div class="item"> <a href="${path}" title="${title}"><img alt=""></a>
  <div class="info"><a href="/year-${year}">${year}</a></div></div>`;
const ustPage = (orig, embed) => `<html><body><h1>x</h1><div class="original">${orig}</div>
  <iframe src="https://hdvbua.pro/embed/${embed}" allowfullscreen></iframe></body></html>`;
const series = (name) => `<script>var player = new Playerjs({id:"player", file:'[{"title":"Сезон 1","folder":[{"title":"Серія 1","file":"https://s30.hdvbua.pro/media3/hls/serials/${name}.s01e01/hls/index.m3u8"},{"title":"Серія 2","file":"https://s30.hdvbua.pro/media3/hls/serials/${name}.s01e02/hls/index.m3u8"}]}]'});</script>`;

test('UASerial: a matched card needs only an agreeing original title («Death Note: Desu nôto»)', async () => {
  globalThis.fetch = site({
    'https://uaserial.tv/search?query=*': ustCard('/movie-death-note', 'Зошит смерті', 2017) + ustCard('/death-note-desu-noto/season-1', 'Зошит смерті', 2006),
    'https://uaserial.tv/death-note-desu-noto/season-1': ustPage('Death Note: Desu nôto', '786'),
    'https://hdvbua.pro/embed/786': series('death.note'),
  });
  const r = await runSource(uaserialtv, { title: 'Зошит смерті', original_title: 'DEATH NOTE', year: 2006, type: 'tv', alt_titles: ['Death Note'] });
  assert.equal(r.content.url, 'https://uaserial.tv/death-note-desu-noto/season-1');
  assert.equal(r.content.streams.length, 2);
});

test('UASerial: a series card with a season number («Магічна битва 3») is decided by its original title', async () => {
  const jjk = { title: 'Магічна битва', original_title: '呪術廻戦', year: 2020, type: 'tv', alt_titles: ['Jujutsu Kaisen'] };
  const search = ustCard('/jujutsu-kaisen/season-2-ac', 'Магічна битва 3', 2026) + ustCard('/movie-jujutsu-kaisen-0/aa', 'Магічна Битва: 0', 2021);
  globalThis.fetch = site({
    'https://uaserial.tv/search?query=*': search,
    'https://uaserial.tv/jujutsu-kaisen/season-2-ac': ustPage('Jujutsu Kaisen', '11833'),
    'https://hdvbua.pro/embed/11833': series('jujutsu.kaisen'),
  });
  const r = await runSource(uaserialtv, jjk);
  assert.equal(r.content.url, 'https://uaserial.tv/jujutsu-kaisen/season-2-ac');
  // the same card over another show's page: nothing
  globalThis.fetch = site({
    'https://uaserial.tv/search?query=*': search,
    'https://uaserial.tv/jujutsu-kaisen/season-2-ac': ustPage('Jujutsu Kaisen: Another Story', '11833'),
    'https://hdvbua.pro/embed/11833': series('another'),
  });
  assert.equal((await runSource(uaserialtv, jjk)).content, null);
});

test('UASerial: a film found by the original-title search must carry that whole title', async () => {
  globalThis.fetch = site({
    'https://uaserial.tv/search?query=Frozen': ustCard('/movie-the-frozen-ground', 'Мерзла земля', 2013) + ustCard('/movie-frozen-fever', 'Крижана лихоманка', 2015),
    'https://uaserial.tv/search?query=*': '',
    'https://uaserial.tv/movie-the-frozen-ground': ustPage('The Frozen Ground', '4322'),
    'https://hdvbua.pro/embed/4322': player('https://s30.hdvbua.pro/media2/hls/films/the_frozen_ground_2013_bdrip_1080p_35657/hls/index.m3u8'),
  });
  const r = await runSource(uaserialtv, FROZEN);
  assert.equal(r.error, undefined);
  assert.equal(r.content, null);
});

test('UASerial: two films of one title and year are told apart by the original title', async () => {
  // «Піноккіо» (2022): Disney's film is asked for, the site has Guillermo del Toro's
  globalThis.fetch = site({
    'https://uaserial.tv/search?query=*': ustCard('/movie-guillermo-del-toros-pinocchio', 'Піноккіо', 2022),
    'https://uaserial.tv/movie-guillermo-del-toros-pinocchio': ustPage("Guillermo del Toro's Pinocchio", '6952'),
    'https://hdvbua.pro/embed/6952': player('https://s30.hdvbua.pro/media2/hls/films/guillermo_del_toros_pinocchio_2022_webrip_1080p_84315/hls/index.m3u8'),
  });
  const disney = { title: 'Піноккіо', original_title: 'Pinocchio', year: 2022, type: 'movie', alt_titles: ["Disney's Pinocchio"] };
  assert.equal((await runSource(uaserialtv, disney)).content, null);
  const toro = { title: 'Піноккіо', original_title: "Guillermo del Toro's Pinocchio", year: 2022, type: 'movie', alt_titles: [] };
  assert.match((await runSource(uaserialtv, toro)).content.streams[0].file, /guillermo_del_toros_pinocchio_2022/);
});

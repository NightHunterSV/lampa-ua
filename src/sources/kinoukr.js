// KinoUkr catalogue without touching kinoukr.com (its search sits behind an anti-bot
// check): the open Lampac project publishes the site's index as JSON — Ukrainian and
// English title, year and the ashdi player id of every film / series (~7.5k titles).
// We match against that list and open the ashdi player as usual.
import { pickBest } from '../core/match.js';
import { extractPlayer } from '../players/playerjs.js';

const DB_URL = 'https://raw.githubusercontent.com/immisterio/Lampac/main/Core/data/kinoukr.json';
const TTL = 6 * 3600 * 1000;

let db = null;
let dbAt = 0;

async function loadDb(ctx) {
  if (db && Date.now() - dbAt < TTL) return db;
  const raw = await ctx.json(DB_URL);
  db = Object.keys(raw)
    .map((k) => raw[k])
    .filter((x) => x && x.ashdi)
    .map((x) => ({
      title: x.name,
      original_title: x.eng_name || undefined,
      year: +x.year || undefined,
      ashdi: x.ashdi,
      serial: /^serial\//.test(x.ashdi),
    }));
  dbAt = Date.now();
  return db;
}

export default {
  id: 'kinoukr',
  name: 'KinoUkr',
  site: 'https://kinoukr.com',
  hosts: ['raw.githubusercontent.com', 'ashdi.vip'],
  types: ['movie', 'tv'],

  async find(meta, ctx) {
    const list = await loadDb(ctx);
    const wantSerial = meta.type === 'tv';
    // cheap prefilter: same kind, close year (series: any year up to the first one + 1)
    const cands = list.filter((x) => {
      if (x.serial !== wantSerial) return false;
      if (!meta.year || !x.year) return true;
      return wantSerial ? x.year >= meta.year - 1 : Math.abs(x.year - meta.year) <= 1;
    });
    const scored = cands
      .map((c) => {
        const cc = wantSerial && c.year > meta.year ? { ...c, year: undefined } : c;
        return { c, b: pickBest([cc], meta, { minScore: 0.8 }) };
      })
      .filter((x) => x.b)
      .sort((a, b) => b.b.score - a.b.score)
      .slice(0, 2);
    for (const { c } of scored) {
      const url = 'https://ashdi.vip/' + c.ashdi;
      const streams = (await extractPlayer(ctx, url, { referer: 'https://kinoukr.com/', voice: 'KinoUkr' })).filter((s) => s.file);
      const series = streams.some((s) => s.season || s.episode);
      if (!streams.length || series !== wantSerial) continue;
      return { title: c.title, url, streams };
    }
    return null;
  },
};

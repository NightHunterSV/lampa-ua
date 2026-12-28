// Registry of enabled sources. Order = display order in Lampa.
import uafix from './uafix.js';
import eneyida from './eneyida.js';
import uaserials from './uaserials.js';
import uaserialtv from './uaserialtv.js';
import uani from './uani.js';
import kinotron from './kinotron.js';
import animeua from './animeua.js';
import animeon from './animeon.js';
import bambooua from './bambooua.js';
import collaps from './collaps.js';
import kinostrain from './kinostrain.js';
import uafilm from './uafilm.js';
import klonua from './klonua.js';
import kinoukr from './kinoukr.js';
import filmix from './filmix.js';
import anitube from './anitube.js';
import mikai from './mikai.js';
import youtube from './youtube.js';

export const sources = [uafix, eneyida, uaserials, uaserialtv, kinostrain, uafilm, klonua, kinoukr, filmix, kinotron, uani, animeon, mikai, animeua, bambooua, anitube, collaps, youtube];
// youtube: `fallback` — the plugin asks it only when every other source came back empty
// collaps: 422 from Cloudflare IPs; works from home IPs via device relay (checked 2026-12-27)
export const disabled = [];

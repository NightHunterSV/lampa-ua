// Filmix through the API of its Android app, with the viewer's own account: the plugin links
// the device on filmix.my/consoles (the same flow the official app uses) and sends the token
// with each request. Without a linked device the source stays silent.
// Quality follows the account: PRO / PRO+ get everything, other accounts up to 720p.
import { pickBest, searchQueries } from '../core/match.js';
import { CLIENT_UA } from '../core/client.js';

const HOSTS = ['http://filmixapp.cyou', 'http://filmixapp.vip'];

const UA_RE = /ukr|укр|україн|украин|так\s?треба|dniprofilm|струґачка|стругачка|цікава ідея|postmodern|le doyen|1\+1|новий канал|ictv|стб|qtv|megogo|sweet\.?tv|fanvoxua|amanogawa|unimay|inari/i;
const QUALITY_TAG = /^(\d{3,4}p?\+?|4k|uhd|sdr|hdr10\+?|hdr|hevc|ac3|dolby.*|\+ua|ukr|rus|eng)$/i;

// the API leaves the links out for browser User-Agents; we name ourselves honestly
const HEADERS = { 'User-Agent': CLIENT_UA, Accept: 'application/json' };

const profiles = new Map(); // token -> {pro, t}

function args(auth) {
  return (
    'app_lang=uk_UA&user_dev_apk=2.2.13&user_dev_id=' + encodeURIComponent(auth.dev) +
    '&user_dev_name=Xiaomi&user_dev_os=12&user_dev_token=' + encodeURIComponent(auth.token) + '&user_dev_vendor=Xiaomi'
  );
}

async function api(ctx, auth, path) {
  // the API now and then answers 404 for a valid request: try the other domain, then once more
  let err;
  for (const h of [...HOSTS, HOSTS[0]]) {
    try {
      const r = await ctx.request(`${h}/api/v2/${path}${path.includes('?') ? '&' : '?'}${args(auth)}`, { headers: HEADERS });
      if (r.status === 404) throw new Error('filmix 404: ' + path.split('?')[0]);
      return JSON.parse(r.text);
    } catch (e) {
      if (e && e.code === 'NEED_FETCH') throw e;
      err = e;
    }
  }
  throw err;
}

// Device linking (plugin settings): ask for a code the viewer enters on filmix.my/consoles.
export async function filmixLink(ctx, dev) {
  const j = await api(ctx, { dev, token: '' }, 'token_request');
  if (!j || !j.code || !j.user_code) throw new Error((j && j.message) || 'no code');
  return { token: j.code, code: j.user_code, expire: j.expire };
}

// Is the device linked yet? {linked, login, pro}
export async function filmixCheck(ctx, auth) {
  const p = await api(ctx, auth, 'user_profile');
  const u = (p && (p.user_data || p)) || {};
  const linked = !!(u && (u.login || u.user_id || u.id || u.is_pro !== undefined));
  if (linked) profiles.set(auth.token, { pro: !!(u.is_pro || u.is_pro_plus), t: Date.now() });
  return { linked, login: u.login || '', pro: !!(u.is_pro || u.is_pro_plus) };
}

async function isPro(ctx, auth) {
  const hit = profiles.get(auth.token);
  if (hit && Date.now() - hit.t < 3600e3) return hit.pro;
  let pro = false;
  try {
    const p = await api(ctx, auth, 'user_profile');
    const u = (p && (p.user_data || p)) || {};
    pro = !!(u.is_pro || u.is_pro_plus);
  } catch (e) {
    if (e && e.code === 'NEED_FETCH') return false;
  }
  profiles.set(auth.token, { pro, t: Date.now() });
  if (profiles.size > 200) profiles.delete(profiles.keys().next().value);
  return pro;
}

// "Дубляж [1080+, Ukr, ТакТребаПродакшн]" -> "ТакТребаПродакшн · дубляж"; non-Ukrainian voices get "· рос."
// so the plugin lists them after the Ukrainian ones.
function voiceName(raw, link = '') {
  const m = String(raw).match(/^([^\[]*)\[([^\]]*)\]/);
  const base = (m ? m[1] : String(raw)).trim();
  const tags = m ? m[2].split(',').map((x) => x.trim()).filter((x) => x && !QUALITY_TAG.test(x)) : [];
  // «HEVC 4К AC3» says nothing, but the file name does: ...DUB.rus.ukr_[2160].mp4
  const ua = UA_RE.test(raw) || /[._]ukr[._\[]/i.test(String(link).split('/').pop());
  let name = tags.length ? tags.join(', ') + (base ? ' · ' + base.toLowerCase() : '') : base || 'Filmix';
  if (/оригинал|original/i.test(name)) return 'Оригінал';
  if (!ua) name += ' · рос.';
  else if (!tags.length) name += ' · укр.';
  return name;
}

function qualityMap(link, list, maxQ) {
  const out = {};
  const qs = list.map(Number).filter((q) => q && q <= maxQ).sort((a, b) => b - a);
  for (const q of qs) out[q + 'p'] = link.replace('%s', q);
  return qs.length ? out : null;
}

function movieStreams(movies, maxQ) {
  const out = [];
  for (const v of movies || []) {
    if (/^заблокировано/i.test(v.translation || '')) continue;
    const m = String(v.link || '').match(/_\[([\d,]+)\]\.mp4/);
    if (!m) continue;
    const link = v.link.replace(m[0], '_%s.mp4');
    const quality = qualityMap(link, m[1].split(','), maxQ);
    if (!quality) continue;
    out.push({ voice: voiceName(v.translation, v.link), file: quality[Object.keys(quality)[0]], quality });
  }
  return out;
}

function serialStreams(playlist, maxQ) {
  const out = [];
  for (const season of Object.keys(playlist || {})) {
    const voices = playlist[season] || {};
    for (const tr of Object.keys(voices)) {
      const eps = voices[tr] || {};
      for (const ep of Object.keys(eps)) {
        const e = eps[ep];
        if (!e || !e.link) continue;
        const quality = qualityMap(e.link, e.qualities || [480, 720], maxQ);
        if (!quality) continue;
        out.push({
          voice: voiceName(tr),
          season: +season,
          episode: +ep,
          title: `Серія ${+ep}`,
          file: quality[Object.keys(quality)[0]],
          quality,
        });
      }
    }
  }
  return out.sort((a, b) => a.season - b.season || a.episode - b.episode);
}

export default {
  id: 'filmix',
  name: 'Filmix',
  site: 'https://filmix.my',
  hosts: ['filmixapp.cyou', 'filmixapp.vip'],
  types: ['movie', 'tv'],
  auth: 'filmix',
  relayHeaders: true,

  async find(meta, ctx) {
    const auth = ctx.auth && ctx.auth.filmix;
    if (!auth || !auth.token || !auth.dev) return null;
    const wantSerial = meta.type === 'tv';
    let best = null;
    for (const q of searchQueries(meta)) {
      const list = await api(ctx, auth, 'search?story=' + encodeURIComponent(q));
      const cands = (Array.isArray(list) ? list : []).map((x) => ({
        id: x.id,
        title: x.title,
        original_title: x.original_title,
        year: x.year,
        type: x.section === 7 || x.section === 93 ? 'tv' : 'movie',
      }));
      best = pickBest(cands, meta, { minScore: 0.9 });
      if (best) break;
    }
    if (!best) return null;
    const [post, pro] = await Promise.all([api(ctx, auth, 'post/' + best.id), isPro(ctx, auth)]);
    const pl = (post && post.player_links) || {};
    if (pl.movie && pl.movie.length === 1 && /^заблокировано/i.test(pl.movie[0].translation || '')) ctx.log('filmix: blocked for the server region');
    const maxQ = pro ? 4320 : 720;
    const streams = wantSerial && pl.playlist && !Array.isArray(pl.playlist)
      ? serialStreams(pl.playlist, maxQ)
      : movieStreams(pl.movie, maxQ);
    if (!streams.length) return null;
    return { title: best.title, url: post.post_url || this.site, streams };
  },
};

// Extractor for PlayerJS-based iframe players used by Ukrainian sites
// (ashdi.vip, zetvideo.net, tortuga.wtf, moonanime and similar).
// The iframe page contains `new Playerjs({... file: "<m3u8>" | '<json playlist>' ...})`.

import { decodeEntities } from '../core/match.js';

function extractFileValue(html) {
  // file:"...", file:'...', "file":"..."
  const re = /["']?file["']?\s*:\s*(["'])([\s\S]*?)\1\s*[,}\n]/;
  const m = html.match(re);
  if (!m) return null;
  return m[2];
}

function parseQualityString(file) {
  // PlayerJS multi-quality: "[480p]url1,[720p]url2" or "[1080p]url or url2"
  if (!file.includes('[')) return { file, quality: null };
  const quality = {};
  for (const part of file.split(/,(?=\[)/)) {
    const m = part.match(/^\[([^\]]+)\](.+)$/);
    if (m) quality[m[1]] = m[2].split(' or ')[0].trim();
  }
  const keys = Object.keys(quality);
  if (!keys.length) return { file, quality: null };
  const bestKey = keys.sort((a, b) => parseInt(b) - parseInt(a))[0];
  return { file: quality[bestKey], quality };
}

function pickSubtitles(html) {
  const m = html.match(/["']?subtitle["']?\s*:\s*(["'])([\s\S]*?)\1/);
  if (!m || !m[2]) return undefined;
  const subs = [];
  for (const part of m[2].split(',')) {
    const mm = part.match(/^\[([^\]]+)\](.+)$/);
    if (mm) subs.push({ label: mm[1], url: mm[2] });
    else if (/^https?:/.test(part)) subs.push({ label: 'Subtitles', url: part });
  }
  return subs.length ? subs : undefined;
}

const num = (s) => {
  const m = String(s || '').match(/(\d+)/);
  return m ? +m[1] : undefined;
};

// Flattens a PlayerJS JSON playlist into normalized streams.
// Typical shapes:
//   [{title:"Сезон 1", folder:[{title:"Серія 1", file:"..."}]}]
//   [{title:"Озвучка X", folder:[{title:"Сезон 1", folder:[{title:"Серія 1", file}]}]}]
export function flattenPlaylist(list, defaultVoice) {
  const out = [];
  function walk(nodes, ctx) {
    for (const n of nodes || []) {
      const title = decodeEntities(n.title || n.comment || '').replace(/<[^>]*>/g, ' ').trim();
      if (Array.isArray(n.folder)) {
        const next = { ...ctx };
        if (/сезон|season/i.test(title)) next.season = num(title);
        else if (/серія|episode|епізод/i.test(title)) next.episode = num(title);
        else next.voice = title || ctx.voice;
        walk(n.folder, next);
      } else if (n.file) {
        const q = parseQualityString(n.file);
        const s = {
          voice: ctx.voice || defaultVoice || 'Українська',
          season: ctx.season,
          episode: /серія|episode|епізод/i.test(title) ? num(title) : ctx.episode ?? num(title),
          title: title || undefined,
          file: q.file,
        };
        if (q.quality) s.quality = q.quality;
        if (n.subtitle) {
          s.subtitles = String(n.subtitle)
            .split(',')
            .map((p) => p.match(/^\[([^\]]+)\](.+)$/))
            .filter(Boolean)
            .map((m) => ({ label: m[1], url: m[2] }));
        }
        out.push(s);
      }
    }
  }
  walk(list, {});
  return out;
}

// Fetch an iframe player URL and return normalized streams.
export async function extractPlayer(ctx, iframeUrl, { referer, voice } = {}) {
  if (iframeUrl.startsWith('//')) iframeUrl = 'https:' + iframeUrl;
  const html = await ctx.get(iframeUrl, { referer });
  return parsePlayerHtml(html, { voice });
}

export function parsePlayerHtml(html, { voice } = {}) {
  const raw = extractFileValue(html);
  if (!raw) return [];
  const val = raw.replace(/\\\//g, '/');
  if (val.trim().startsWith('[')) {
    try {
      const list = JSON.parse(val);
      return flattenPlaylist(list, voice);
    } catch {
      try {
        return flattenPlaylist(JSON.parse(val.replace(/\\"/g, '"')), voice);
      } catch {
        return [];
      }
    }
  }
  const q = parseQualityString(val);
  const s = { voice: voice || 'Українська', file: q.file };
  if (q.quality) s.quality = q.quality;
  const subs = pickSubtitles(html);
  if (subs) s.subtitles = subs;
  return [s];
}

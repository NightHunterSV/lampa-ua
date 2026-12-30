# Source module contract

Each file `src/sources/<id>.js` default-exports:

```js
export default {
  id: 'uafix',               // short id, [a-z0-9]
  name: 'UAFlix',            // shown in Lampa
  site: 'https://uafix.net', // base URL
  types: ['movie', 'tv'],    // which meta.type it can serve; add 'anime' if anime-only
  animeOnly: false,          // true => only queried when meta.is_anime
  fallback: false,           // true => the plugin asks it only when every other source found nothing (YouTube)
  async find(meta, ctx) { ... return Content | null }
}
```

`meta` (comes from Lampa / TMDB):

```js
{ title: 'Дюна: Частина друга', original_title: 'Dune: Part Two', year: 2024,
  type: 'movie' | 'tv', tmdb_id: 693134, imdb_id: 'tt15239678', is_anime: false,
  alt_titles: [] }
```

`ctx` is from `src/core/http.js` → `ctx.get(url,{referer,headers})`, `ctx.post(url, bodyObj, opts)`,
`ctx.json(url)`, `ctx.log(msg)`. It throws `BlockedError` on bot-check pages: **never try to get
around anti-bot checks** (no UA rotation, no challenge solving, no cookies from browsers). If a site
is blocked, let the error propagate. One exception: a source whose own ajax endpoint requires the
page's `Referer`/`X-Requested-With` (AniTube `playlists.php`) may declare
`relayHeaders: ['Referer', 'X-Requested-With']`; relayed devices then send only those two headers,
only for that source's hosts (Referer only via Android native or the LAN proxy, since XHR cannot set it).

Return `null` when nothing matched. Otherwise a `Content`:

```js
{
  title: 'Дюна: Частина друга', // title as on the site
  url: 'https://site/page',     // page URL on the site
  streams: [
    { voice: 'Дубляж', file: 'https://.../index.m3u8',
      quality: { '1080p': url, '720p': url },   // optional
      subtitles: [{ label, url }],             // optional
      season: 1, episode: 3, title: 'Серія 3'  // only for series
    }
  ]
}
```

Helpers: `src/core/match.js` (`pickBest`, `titleScore`, `stripTags`, `decodeEntities`,
`isUkrainianVoice`), `src/players/playerjs.js` (`extractPlayer(ctx, iframeUrl, {referer, voice})`
for ashdi / zetvideo / tortuga style iframes).

Matching must be strict enough not to return a wrong title: use `pickBest` (title + year).
Try `meta.title` (Ukrainian) first, then `meta.original_title`.
`pickBest` accepts a candidate only when its whole title (or original title) equals one of the card's
names — a card name that is just a word or a prefix of the candidate is not a match — and the year is
within one of the card's. A film candidate without a year is refused, so give candidates their `year`
(read it on the title's page if the search results have none, passing `{...meta, year: undefined}` for
the first pass). For films the API also drops files whose own name states another year (`fileYearOk`).

Test with: `node scripts/try-source.js <id> "<title>" "<original title>" <year> movie|tv`

// Klon UA (klonua.com) — DLE site with ashdi players (/vod/<id>?multivoice, /serial/<id>?multivoice)
// embedded via data-src. Fetch ashdi without Referer so it returns plain HLS URLs / JSON playlists.
import { dleSource } from './dle.js';

export default dleSource({
  id: 'klonua',
  name: 'Klon UA',
  site: 'https://klonua.com',
  hosts: ['klonua.com', 'ashdi.vip'],
  noReferer: true,
});

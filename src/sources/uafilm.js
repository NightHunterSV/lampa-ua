// UAFilm (uafilm.me) — DLE site; main player is franko (Turnstile, skipped), the backup
// player is HDVB UA (hdvbua.pro, plain PlayerJS playlist with Ukrainian voices).
import { dleSource } from './dle.js';

export default dleSource({
  id: 'uafilm',
  name: 'UAFilm',
  site: 'https://uafilm.me',
  hosts: ['uafilm.me', 'hdvbua.pro'],
});

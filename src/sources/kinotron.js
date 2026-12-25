// KinoTron (kinotron.tv) — DLE site with ashdi players (films: /vod/<id>, series: /serial/<id>).
import { dleSource } from './dle.js';

export default dleSource({
  id: 'kinotron',
  name: 'KinoTron',
  site: 'https://kinotron.tv',
  hosts: ['kinotron.tv', 'ashdi.vip'],
  searchPost: true,
});

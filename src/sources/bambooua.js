// BambooUA (bambooua.com) — Asian dramas (and some anime / films) in Ukrainian, DLE site
// with ashdi players (one per voice: dub / subtitles).
import { dleSource } from './dle.js';

export default dleSource({
  id: 'bambooua',
  name: 'BambooUA',
  site: 'https://bambooua.com',
  hosts: ['bambooua.com', 'ashdi.vip'],
  searchPost: true,
  searchPath: '/',
});

// Opens «UA Онлайн» on the TV for every title in Lampa's history and records what each source found.
// Usage: node scripts/tv-history.js [limit] [offset] > report.json   (needs the TV inspector, see tv.js)
const port = process.env.TV_PORT || 7011;
const [limit = 100, offset = 0] = process.argv.slice(2).map(Number);
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const ws = new WebSocket(list[0].webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let seq = 0;
const waiting = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (waiting.has(d.id)) {
    waiting.get(d.id)(d);
    waiting.delete(d.id);
  }
};
function evaluate(expression) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  return new Promise((res) => waiting.set(id, (d) => res(d.result && d.result.result && d.result.result.value)));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const n = await evaluate('(Lampa.Favorite.get({type:"history"})||[]).length');
const out = [];
for (let i = offset; i < Math.min(n, offset + limit); i++) {
  await evaluate(`(function(){var c=(Lampa.Favorite.get({type:"history"})||[])[${i}]; window.ua_online_state=null; Lampa.Activity.push({url:'',title:'UA Онлайн',component:'ua_online',movie:c,page:1}); return 1})()`);
  let st = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    await sleep(3000);
    st = await evaluate('window.ua_online_state ? window.ua_online_state() : null');
    if (st && st.title && st.pending === 0) break;
  }
  const card = await evaluate(`(function(){var c=(Lampa.Favorite.get({type:"history"})||[])[${i}]; return {id:c.id, title:c.title||c.name, original:c.original_title||c.original_name, year:(c.release_date||c.first_air_date||'').slice(0,4)}})()`);
  const row = { i, ...card, ms: Date.now() - t0, state: st };
  out.push(row);
  const found = st ? Object.entries(st.sources).filter(([, v]) => /^\d/.test(v)).map(([k, v]) => k + ':' + v.split(' · ')[0]) : [];
  console.error(`${i} ${card.title} (${card.year}) -> ${found.join(', ') || 'НІЧОГО'}${st && st.pending ? ' [pending ' + st.pending + ']' : ''}`);
  await evaluate('Lampa.Activity.backward(); 1');
  await sleep(1500);
}
console.log(JSON.stringify(out, null, 1));
process.exit(0);

// Plays the first item of each source for one history title on the TV and checks the <video>.
// Usage: node scripts/tv-play.js <history index> [source name ...]   (needs the TV inspector, see tv.js)
const port = process.env.TV_PORT || 7011;
const [idx, ...want] = process.argv.slice(2);
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const ws = new WebSocket(list[0].webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let seq = 0;
const waiting = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (waiting.has(d.id)) (waiting.get(d.id)(d), waiting.delete(d.id));
};
const ev = (expression) => {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  return new Promise((res) => waiting.set(id, (d) => res(d.result && d.result.result && d.result.result.value)));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await ev(`(function(){var c=(Lampa.Favorite.get({type:"history"})||[])[${+idx}]; window.ua_online_state=null; Lampa.Activity.push({url:'',title:'UA Онлайн',component:'ua_online',movie:c,page:1}); return 1})()`);
let st;
for (let t = 0; t < 20; t++) {
  await sleep(3000);
  st = await ev('window.ua_online_state ? window.ua_online_state() : null');
  if (st && st.title && st.pending === 0) break;
}
console.log(st.title, '—', st.type);
const names = await ev(`(function(){$(".ua-online__btn").first().trigger("hover:enter"); var n=$(".selectbox-item").map(function(){return $(this).text()}).get(); Lampa.Select.close(); return n})()`);
const found = names.map((n) => n.replace(/\s+/g, ' ').trim()).filter((n) => /\d/.test(n));
for (const item of found) {
  const name = item.split(' ')[0];
  if (want.length && !want.includes(name)) continue;
  await ev(`(function(){$(".ua-online__btn").first().trigger("hover:enter"); var it=$(".selectbox-item").filter(function(){return $(this).text().replace(/\\s+/g," ").trim().indexOf(${JSON.stringify(name + " ")})===0}).first(); it.trigger("hover:enter"); return it.length})()`);
  await sleep(2500);
  const ep = await ev(`(function(){var e=$(".ua-ep").first(); var t=e.text().replace(/\\s+/g," ").trim().slice(0,60); e.trigger("hover:enter"); return t})()`);
  let v = null;
  let t0 = null;
  for (let t = 0; t < 10; t++) {
    await sleep(2500);
    // Tizen plays through AVPlay (an <object>), browsers through <video>: ask Lampa's player
    v = await ev(`(function(){var o={opened:!!(Lampa.Player.opened&&Lampa.Player.opened()), noty:$(".noty__body").last().text().slice(0,80)}; try{var v=Lampa.PlayerVideo.video(); o.t=v?+(+v.currentTime).toFixed(1):null; o.d=v?Math.round(v.duration):null}catch(e){o.e=e.message} try{o.av=webapis.avplay.getState()}catch(e){} return o})()`);
    if (v && v.t != null) {
      if (t0 == null) t0 = v.t;
      else if (v.t - t0 > 2) break;
    }
  }
  v.advanced = t0 != null && v.t - t0 > 2;
  const ok = v && v.advanced;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name.padEnd(11)} ${ep} -> ${JSON.stringify(v)}`);
  await ev('(function(){try{Lampa.Player.close()}catch(e){} return 1})()');
  await sleep(2500);
}
await ev('Lampa.Activity.backward(); 1');
process.exit(0);

// Opens a TMDB card in UA Онлайн on a TV and plays every variant: each row of a movie, or the first
// episode of every source for a series. Prints whether the video actually advanced.
// Usage: TV_PORT=7011 node scripts/tv-check.js <tmdb id> <movie|tv> "<title>"
// Works with the Tizen inspector (scripts/tv-connect.sh) and webOS (ares-inspect). Mute the TV first.
const port = process.env.TV_PORT || 7011;
const [id, method = 'movie', title = ''] = process.argv.slice(2);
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
  const n = ++seq;
  ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  return new Promise((res) => waiting.set(n, (d) => res(d.result && d.result.result && d.result.result.value)));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// playback position: AVPlay on Tizen, <video> elsewhere
const POS = `(function(){
  try { if (window.webapis && webapis.avplay && Lampa.PlayerVideo.video() && Lampa.PlayerVideo.video().tagName === 'OBJECT') {
    return {st: webapis.avplay.getState(), t: webapis.avplay.getCurrentTime() / 1000}; } } catch (e) { return {st: 'err ' + (e.name || e), t: 0}; }
  var v = Lampa.PlayerVideo.video();
  return v ? {st: v.paused ? 'paused' : 'playing', t: v.currentTime, err: v.error && v.error.code, w: v.videoWidth} : {st: 'none', t: 0};
})()`;

async function playRow(i) {
  await ev(`(function(){ $('.activity--active .ua-ep').eq(${i}).trigger('hover:enter'); return 1 })()`);
  let a = null;
  for (let k = 0; k < 12; k++) {
    await sleep(2500);
    a = await ev(POS);
    if (a && a.t > 0.5) break;
  }
  await sleep(4000);
  const b = await ev(POS);
  const name = await ev('(Lampa.Player.playdata() || {}).title || ""');
  const noty = await ev('$(".noty__body").text()');
  await ev('(function(){ try { Lampa.Player.close() } catch (e) {} return 1 })()');
  await sleep(2500);
  const ok = !!(a && b && b.t > a.t && b.t > 1);
  return { ok, name, a, b, noty };
}

await ev(`(function(){ try { Lampa.Player.close() } catch (e) {} window.ua_online_state = null;
  Lampa.Activity.push({url: '', component: 'full', id: ${+id}, method: '${method}', card: {id: ${+id}, source: 'tmdb', title: ${JSON.stringify(title)}, name: ${JSON.stringify(title)}}, source: 'tmdb'});
  setTimeout(function(){ $('.activity--active .ua-online--button').first().trigger('hover:enter') }, 7000); return 1 })()`);
let st;
for (let t = 0; t < 25; t++) {
  await sleep(3000);
  st = await ev('window.ua_online_state ? window.ua_online_state() : null');
  if (st && st.pending === 0 && t > 3) break;
}
console.log(`${title} (${method}) — sources:`, JSON.stringify(st && st.sources));

const results = [];
if (method === 'movie') {
  const rows = await ev(`$('.activity--active .ua-ep').map(function(){ return $(this).find('.ua-ep__title').text() + ' · ' + $(this).find('.ua-ep__info').text() }).get()`);
  for (let i = 0; i < rows.length; i++) {
    const r = await playRow(i);
    results.push({ row: rows[i], ...r });
    console.log(r.ok ? 'OK  ' : 'FAIL', rows[i], '|', JSON.stringify(r.a), '→', JSON.stringify(r.b), r.noty ? '| ' + r.noty : '');
  }
} else {
  // the source selector: one item per source with its episode count
  const names = await ev(`(function(){ $('.activity--active .ua-online__head .selector').first().trigger('hover:enter');
    var n = $('.selectbox .selectbox-item').map(function(){ return $(this).text().replace(/\\s+/g, ' ').trim() }).get(); return n })()`);
  await ev('(function(){ try { Lampa.Select.close() } catch (e) {} return 1 })()');
  await sleep(1000);
  for (let i = 0; i < names.length; i++) {
    if (!/\d/.test(names[i]) || /не знайдено/.test(names[i])) continue;
    await ev(`(function(){ $('.activity--active .ua-online__head .selector').first().trigger('hover:enter');
      setTimeout(function(){ $('.selectbox .selectbox-item').eq(${i}).trigger('hover:enter') }, 800); return 1 })()`);
    await sleep(4000);
    const r = await playRow(0);
    results.push({ source: names[i], ...r });
    console.log(r.ok ? 'OK  ' : 'FAIL', names[i], '|', r.name, '|', JSON.stringify(r.a), '→', JSON.stringify(r.b), r.noty ? '| ' + r.noty : '');
  }
}
console.log(`summary: ${results.filter((r) => r.ok).length}/${results.length} played`);
ws.close();

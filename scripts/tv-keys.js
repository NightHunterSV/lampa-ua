// Presses remote-control keys in Lampa through the inspector and prints what has focus after each one.
// Usage: TV_PORT=51506 node scripts/tv-keys.js down down enter back ...   (keys: up down left right enter back, or wait:<ms>)
// Every step prints: activity component, Lampa controller, the focused element and any JS errors since the last step.
const port = process.env.TV_PORT || 7011;
const keys = process.argv.slice(2);
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const ws = new WebSocket(list[0].webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params) =>
  new Promise((res) => {
    const i = ++id;
    pending.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (pending.has(d.id)) {
    pending.get(d.id)(d.result);
    pending.delete(d.id);
  }
};
await new Promise((r) => (ws.onopen = r));
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
  return r && r.result ? r.result.value : undefined;
};
const CODES = { up: 38, down: 40, left: 37, right: 39, enter: 13, back: process.env.BACK_CODE ? +process.env.BACK_CODE : 461 };
const STATE = `(function(){
  if (!window.__uiErr) { window.__uiErr = []; window.addEventListener('error', function(e){ window.__uiErr.push(String(e.message).slice(0,120)) }); }
  var f = document.querySelector('.focus');
  var all = [].slice.call(document.querySelectorAll('.focus')).filter(function(e){ return e.offsetParent || e.getClientRects().length });
  f = all[all.length-1] || f;
  var txt = f ? (f.innerText || f.getAttribute('data-name') || '').replace(/\\s+/g,' ').trim().slice(0,60) : '';
  var cls = f ? String(f.className).replace(/\\s*(selector|focus)\\b/g,'').trim().split(/\\s+/).slice(0,2).join('.') : '-';
  var r = f ? f.getBoundingClientRect() : null;
  var vis = r ? (r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth ? '' : ' OFFSCREEN') : '';
  var a = Lampa.Activity.active() || {};
  var at = ((a.card || a.movie || {}).title || (a.card || a.movie || {}).name || '').slice(0,20);
  var err = window.__uiErr.splice(0);
  return (a.component||'?') + (at ? '[' + at + ']' : '') + ' #' + Lampa.Activity.all().length + ' | ctrl=' + (Lampa.Controller.enabled().name||'?') + ' | ' + cls + ' «' + txt + '»' + vis + (err.length ? ' | ERR ' + err.join(' ; ') : '');
})()`;
console.log('start   ', await evalJs(STATE));
for (const k of keys) {
  if (k.startsWith('wait:')) {
    await new Promise((r) => setTimeout(r, +k.slice(5)));
    continue;
  }
  const code = CODES[k];
  for (const type of ['keyDown', 'keyUp'])
    await send('Input.dispatchKeyEvent', { type: type === 'keyDown' ? 'rawKeyDown' : 'keyUp', windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, key: k });
  await new Promise((r) => setTimeout(r, +(process.env.STEP_MS || 900)));
  console.log(k.padEnd(8), await evalJs(STATE));
}
ws.close();
process.exit(0);

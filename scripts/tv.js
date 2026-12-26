// Runs JavaScript inside Lampa on a Tizen TV through the Web Inspector (sdb debug + forward).
// Usage: node scripts/tv.js '<js expression>'   (port: TV_PORT, default 7011)
// Setup: sdb connect <tv-ip>; sdb shell 0 debug <appid>; sdb forward tcp:7011 tcp:<port>
const port = process.env.TV_PORT || 7011;
const expr = process.argv.slice(2).join(' ') || 'document.title';
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const ws = new WebSocket(list[0].webSocketDebuggerUrl);
const timer = setTimeout(() => {
  console.error('timeout');
  process.exit(1);
}, 30000);
ws.onopen = () => {
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: false } }));
};
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id !== 1) return;
  clearTimeout(timer);
  const r = d.result && d.result.result;
  if (d.error) console.log('ERROR', JSON.stringify(d.error));
  else if (d.result.wasThrown || (r && r.subtype === 'error')) console.log('THROWN', r.description || JSON.stringify(r));
  else console.log(typeof r.value === 'string' ? r.value : JSON.stringify(r.value, null, 1));
  ws.close();
  process.exit(0);
};
ws.onerror = (e) => {
  console.error('ws error', e.message || e);
  process.exit(1);
};

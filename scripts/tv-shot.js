// Saves a screenshot of the Lampa page through the inspector: TV_PORT=51506 node scripts/tv-shot.js out.png
import { writeFileSync } from 'node:fs';
const port = process.env.TV_PORT || 7011;
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const ws = new WebSocket(list[0].webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
ws.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'jpeg', quality: 60 } }));
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id !== 1) return;
  if (d.error) console.log('ERROR', JSON.stringify(d.error));
  else writeFileSync(process.argv[2] || 'shot.jpg', Buffer.from(d.result.data, 'base64'));
  process.exit(0);
};

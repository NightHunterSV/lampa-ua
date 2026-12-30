// plugin/ua.js: on play the plugin fronts the card in Lampa's 'history' favourite, the way Lampa's
// own online does — the main-screen «Продовжити» row is that list in order, capped, so a title not
// fronted slides off it even with correct per-episode progress. markHistory() must call
// Favorite.add('history', <card>, 100), only when the card has an id, and never throw.
// Run: node --test test/history-mark.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { parse } from 'acorn';

const src = await readFile(new URL('../plugin/ua.js', import.meta.url), 'utf8');

function cutFn(name) {
  let code = null;
  (function walk(node) {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'FunctionDeclaration' && node.id.name === name) code = src.slice(node.start, node.end);
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') walk(v);
    }
  })(parse(src, { ecmaVersion: 5 }));
  assert.ok(code, `plugin/ua.js has no ${name}`);
  return code;
}

const CODE = cutFn('markHistory');

// run markHistory() against a stub of `movie` and `Lampa.Favorite`
function run({ movie, add }) {
  const calls = [];
  const sandbox = {
    movie,
    Lampa: { Favorite: add === 'missing' ? {} : { add: (...a) => { calls.push(a); if (add === 'throw') throw new Error('boom'); } } },
  };
  vm.runInNewContext(CODE + '\nthis.fn = markHistory;', sandbox);
  sandbox.fn();
  return calls;
}

test('a card with an id is fronted in history, trimmed to 100', () => {
  const movie = { id: 42, original_name: 'X', original_language: 'ja' };
  const calls = run({ movie });
  assert.deepEqual(calls, [['history', movie, 100]]);
});

test('a card with no id is not written to history', () => {
  assert.deepEqual(run({ movie: { original_name: 'X' } }), []);
  assert.deepEqual(run({ movie: null }), []);
});

test('a throwing or absent Favorite.add never breaks playback', () => {
  assert.doesNotThrow(() => run({ movie: { id: 1 }, add: 'throw' }));
  assert.doesNotThrow(() => run({ movie: { id: 1 }, add: 'missing' }));
});

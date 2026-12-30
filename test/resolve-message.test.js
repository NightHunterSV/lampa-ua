// plugin/ua.js: the message shown when an episode or film cannot be resolved. 'empty' means the
// source lists the item but has no stream we can play for it yet (e.g. the newest episode is only
// on players the plugin skips — moonanime, fenix — and not on ashdi): the viewer should be told to
// try another source, not that something broke. Any other reason keeps the generic failure line.
// The function is pure, so it is cut out of the one-file plugin by name and run on its own.
// Run: node --test test/resolve-message.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { parse } from 'acorn';

const src = await readFile(new URL('../plugin/ua.js', import.meta.url), 'utf8');

function cut(name) {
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
  const sandbox = {};
  vm.runInNewContext(code + '\nthis.fn = ' + name + ';', sandbox);
  return sandbox.fn;
}

const resolveFailMsg = cut('resolveFailMsg');

test('an episode with no compatible player points the viewer at another source', () => {
  const msg = resolveFailMsg('empty');
  assert.match(msg, /джерело/i);
  assert.notEqual(msg, resolveFailMsg('error'));
});

test('a failed request keeps the generic line (not the "try another source" one)', () => {
  assert.equal(resolveFailMsg('error'), 'Не вдалося отримати посилання на відео');
  // an unknown / missing reason is treated as a plain failure, never as "no source"
  assert.equal(resolveFailMsg(undefined), resolveFailMsg('error'));
  assert.equal(resolveFailMsg('whatever'), resolveFailMsg('error'));
});

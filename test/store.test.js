// The paper account must be on disk after every change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openStore } from '../lib/store.js';

async function temp(t) { const dir = await mkdtemp(join(tmpdir(), 'store-')); t.after(() => rm(dir, { recursive: true, force: true })); return pathToFileURL(join(dir, 'state.json')); }
const read = async (f) => JSON.parse(await readFile(f, 'utf8')).paper;

test('a change after saves with nothing new is still saved, and is there after a restart', async (t) => {
  const file = await temp(t), store = await openStore('', file), paper = { positions: [] };
  for (let i = 0; i < 3; i++) await store.set('paper', paper);
  paper.positions.push('trade'); await store.set('paper', paper);
  assert.deepEqual(await read(file), { positions: ['trade'] });
  assert.deepEqual((await openStore('', file)).get('paper'), { positions: ['trade'] });
});
test('changes made while a save is running are saved too', async (t) => {
  const file = await temp(t), store = await openStore('', file), paper = { n: 0 };
  const all = []; for (let i = 1; i <= 30; i++) { paper.n = i; all.push(store.set('paper', paper)); if (i % 7 === 0) await new Promise((r) => setTimeout(r, 1)); }
  await Promise.all(all); assert.equal((await read(file)).n, 30);
});
test('a save that fails is reported, and the next one works', async (t) => {
  const file = await temp(t), store = await openStore('', file), loop = {}; loop.self = loop; console.error = () => {};
  await store.set('other', loop); assert.ok(store.error);
  await store.set('other', 1); await store.set('paper', { n: 2 }); assert.equal(store.error, null); assert.equal((await read(file)).n, 2);
});
test('a new database takes over the account in the file, and an old one keeps its own', async (t) => {
  const file = await temp(t); await (await openStore('', file)).set('paper', { n: 7 });
  let row = null; const db = { query: async (q, v) => (q.startsWith('select') ? { rows: row ? [{ value: row }] : [] } : (v && (row = JSON.parse(v[0])), { rows: [] })) };
  const first = await openStore('postgres://x', file, db); assert.equal(first.get('paper').n, 7);
  await first.set('paper', { n: 8 }); assert.equal(row.paper.n, 8); assert.equal((await read(file)).n, 7);
  assert.equal((await openStore('postgres://x', file, db)).get('paper').n, 8);
});

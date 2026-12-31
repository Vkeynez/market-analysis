import test from 'node:test';
import assert from 'node:assert/strict';
import { gently, atOnce } from '../lib/gently.js';
import { Engine } from '../lib/engine.js';

function* work(steps, ms) { let n = 0; for (; n < steps; n++) { for (const end = performance.now() + ms; performance.now() < end;); yield; } return n; }

test('long work lets other work in between its steps, and gives the same result', async () => {
  let turns = 0, on = true; (function turn() { turns++; if (on) setImmediate(turn); })();
  assert.equal(await gently(work(20, 10)), 20); on = false;
  assert.ok(turns >= 8, `${turns}`); assert.equal(atOnce(work(3, 1)), 3);
});
test('jobs in turn do not overlap, and one that fails does not stop the next', async () => {
  const e = new Engine({ shares: [], universe: [], ratings: { setups: {} } }), log = [];
  const job = (name, fail) => function* () { log.push(`${name} in`); yield* work(3, 8); if (fail) throw new Error('bad'); log.push(`${name} out`); };
  const all = [e.inTurn(job('a')), e.inTurn(job('b', true)), e.inTurn(job('c'))];
  await all[0]; await assert.rejects(all[1], /bad/); await all[2];
  assert.deepEqual(log, ['a in', 'a out', 'b in', 'c in', 'c out']);
});

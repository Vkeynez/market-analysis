// Prices shown between the full checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { kiteAll } from '../lib/kite.js';
import { Paper } from '../lib/paper.js';

test('one Kite request brings shares, indices and options together', async () => {
  let asked = 0;
  const run = (bin, args, o, done) => { asked++; assert.deepEqual(args.slice(0, 3), ['--json', 'market', 'quote']); done(null, JSON.stringify({ 'NSE:ITC': { last_price: 298 }, 'NSE:NIFTY 50': { last_price: 25300 }, 'NFO:NIFTY26DEC25300CE': { last_price: 40, depth: { buy: [{ price: 39 }], sell: [{ price: 41 }] } }, 'NFO:X': { last_price: 1 } })); };
  const r = await kiteAll(['ITC.NS', '^NSEI', 'BTC-USD'], new Map([['NFO:NIFTY26DEC25300CE', 'k'], ['NFO:X', 'x']]), { run, bin: 'kite', now: () => 5 });
  assert.equal(asked, 1); assert.deepEqual([...r.quotes.keys()], ['ITC.NS', '^NSEI']); assert.deepEqual([...r.options], [['k', { last: 40, bid: 39, ask: 41, time: 5 }]]);
});
test('a newer quote moves a held share, an older one or an option does not', () => {
  const p = { s: { positions: [{ symbol: 'A', last: 10, priced: 5000 }, { symbol: 'B', last: 10, priced: 9000 }, { symbol: 'C', last: 3, option: {} }] } }, q = (price) => ({ price, time: 7 });
  Paper.prototype.touchShares.call(p, new Map([['A', q(11)], ['B', q(12)], ['C', q(13)]]));
  assert.deepEqual(p.s.positions.map((x) => x.last), [11, 10, 3]);
});

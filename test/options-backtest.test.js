import { test } from 'node:test';
import assert from 'node:assert/strict';
import { optionTrades, testSwing, expiryDays } from '../lib/backtest.js';
import { price } from '../lib/options.js';
import { roundTrip, SLIP } from '../lib/costs.js';
import { BARS } from '../lib/setups.js';
import { Agent } from '../lib/agent.js';

const flat = (date, at = () => 25000) => { const c = Array.from({ length: BARS }, (_, i) => at(i)); return { date, o: [...c], h: c.map((x) => x + 40), l: c.map((x) => x - 40), c, v: c.map(() => 0) }; };
const days = Array.from({ length: 13 }, (_, i) => flat(`2026-06-${String(i + 1).padStart(2, '0')}`));
const setup = { id: 'options:x:long', kind: 'options', side: 1, rule: (f, i) => (i === 10 ? 24900 : NaN) };
const nifty = [{ days, step: 50, lot: 65, monthly: false, ivScale: 1 }];
const run = async (vix) => (await optionTrades(nifty, new Map(vix), [setup])).get(setup.id);

test('a day after a gap in India VIX uses the last value before it, never the same day', async () => {
  const [a, b] = await run([['2026-06-08', 14], ['2026-06-11', null], ['2026-06-12', 30], ['2026-06-13', 99]]);
  assert.deepEqual([a.date, b.date], ['2026-06-12', '2026-06-13']);
  const want = (date, iv) => { const n = expiryDays(date, false), at = (left) => price('CE', 25000, 25000, (n + left * 5 / 1440) / 365, iv), buy = 65 * at(64) * (1 + SLIP.options), sell = 65 * at(4) * (1 - SLIP.options); return (sell - buy - roundTrip('options', buy, sell)) / buy; };
  // Signal on bar 10: bought as bar 11 opens, with 64 bars left, and sold as bar 70 ends, with 4.
  assert.ok(Math.abs(a.ret - want(a.date, 0.14)) < 1e-9); assert.ok(Math.abs(b.ret - want(b.date, 0.3)) < 1e-9);
  assert.deepEqual(await run([['2026-05-20', 14]]), []); // too old to use
});

test('the three-month check leaves out older swing trades', async () => {
  let seed = 5; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647, s = { symbol: 'A', date: [], o: [], h: [], l: [], c: [], v: [] };
  for (let i = 0, p = 100; i < 500; i++) { const o = p, c = p * (1 + (rnd() - 0.48) * 0.04); s.date.push(new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10)); s.o.push(o); s.c.push(c); s.h.push(Math.max(o, c) * 1.01); s.l.push(Math.min(o, c) * 0.99); s.v.push(1000 * (1 + 3 * rnd())); p = c; }
  const all = (await testSwing([s])).filter((r) => r.trades), late = (await testSwing([s], s.date[410])).filter((r) => r.trades);
  assert.ok(all.some((r) => r.from < s.date[410])); assert.ok(late.length > 0 && late.every((r) => r.from >= s.date[410]));
});

test('an unrated option call says why it is left alone', () => {
  const c = { id: 'a', kind: 'options', setupId: 'options:smc-full:long', symbol: 'NIFTY', grade: '-', date: '2026-06-12', bar: 5, status: 'open' };
  const agent = new Agent({ ratings: { setups: {} }, engine: { calls: { options: [c], hero: { calls: [] } }, session: () => ({ date: c.date, state: 'open' }), current: () => ({ closed: 5 }) }, paper: { s: { settings: { on: true, kinds: ['options'], minGrade: 'D' }, positions: [], closed: [], missed: {} } } });
  assert.match(agent.reasons().a, /Not rated/);
});

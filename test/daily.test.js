// The day after a session: finished prices, the price now, and what a card explains.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine, liveKey } from '../lib/engine.js';
import { SWING_SETUPS, DAY_SETUPS, INDEX_SETUPS, swingFeatures, swingWhy, dayWhy, features, history } from '../lib/setups.js';
import { INDEX } from '../lib/feeds.js';
import { toMs, barTime, prevTradingDay, ist } from '../lib/clock.js';

const HOLIDAY = new Set(['2026-12-25']), days = []; for (let d = '2026-12-25'; days.length < 260;) days.unshift((d = prevTradingDay(d, HOLIDAY)));
const time = (d, m = 555) => toMs(d, m) / 1000, price = (i) => 100 + i * 0.2 + (i % 3);
const chart = (last) => ({ candles: days.filter((d) => d <= last).map((d, i) => ({ time: time(d), open: price(i), high: price(i) + 1, low: price(i) - 1, close: price(i) + 0.5, volume: 1000 })) });
const make = (more) => { const e = new Engine({ shares: [], universe: [{ symbol: 'AAA.NS', name: 'AAA' }], ratings: { setups: {} }, source: {}, daily: async () => chart('2026-12-23'), now: () => e.clock, ...more }); e.clock = toMs('2026-12-25', 20); e.holidays = HOLIDAY; return e; };
const before = price(258) + 0.5, quote = (x = {}) => ({ symbol: 'AAA.NS', time: time('2026-12-24', 929), open: before + 1, high: before + 9, low: before - 1, price: before + 8, prevClose: before, volume: 5000, ...x });

test('a day missing from the daily chart is taken from the quote', async () => {
  const e = make({ quotes: async () => [quote()] }), r = await e.loadDaily(e.session()), s = e.series.get('AAA.NS');
  assert.equal(r, undefined); assert.equal(s.date.at(-1), '2026-12-24'); assert.equal(s.c.at(-1), before + 8); assert.equal(s.v.at(-1), 5000); assert.equal(s.date.length, 260);
});
test('a quote from another day or after a split is not used, and the page is told', async () => {
  for (const q of [quote({ time: time('2026-12-23', 929) }), quote({ prevClose: before / 2 })]) {
    const e = make({ quotes: async () => [q] }), r = await e.loadDaily(e.session());
    assert.equal(e.series.get('AAA.NS').date.at(-1), '2026-12-23'); assert.match(r.warn, /2026-12-24 are not out yet/);
  }
});
test('5-minute prices of the finished day fill the gap after midnight', async () => {
  const bars = (d, n = 75) => Array.from({ length: n }, (_, i) => [`${d}T${barTime(i)}:00.000+05:30`, 100, 101, 99, 100, 10]);
  const past = days.slice(-12, -1).flatMap((d) => bars(d)), source = { past5: async () => past, today5: async () => [] };
  for (const [n, want] of [[75, '2026-12-24'], [40, '2026-12-23']]) {
    const e = make({ source, fiveMinutes: async (s) => (s === '^NSEI' ? bars('2026-12-24', n) : []) }), s = e.session();
    e.keys = [{ symbol: 'NIFTY', key: INDEX.NIFTY.key, name: 'NIFTY 50' }]; e.date = s.date;
    await e.loadPast(s); await e.loadToday(); assert.equal(e.current().date, want); assert.equal(e.days.get('NIFTY').at(-1).from, want === '2026-12-24' ? 'Yahoo' : undefined);
  }
});
test('a swing call shows the price now, today\'s entry and a stop reached today', () => {
  const e = make(), c = { id: 1, kind: 'swing', symbol: 'AAA.NS', side: 1, date: '2026-12-24', buyOn: '2026-12-28', entry: 100, stop: 90, target: 120, last: 100, status: 'new', r: 0 };
  e.clock = toMs('2026-12-28', 600); e.prices.set('AAA.NS', { symbol: 'AAA.NS', time: e.clock / 1000, open: 102, high: 104, low: 101, price: 103, source: 'Kite' });
  const now = e.atPrice(c); assert.deepEqual([now.entry, now.stop, now.target, now.r, now.touched, now.from], [102, 92, 122, 0.1, null, 'Kite']); assert.equal(c.entry, 100);
  const old = { ...c, date: '2026-12-22', status: 'open', stop: 101.5 }; assert.equal(e.atPrice(old).touched, 'stop');
  e.clock += 7 * 60_000; assert.equal(e.atPrice(c), c, 'an old price is not the price now');
  e.clock = toMs('2026-12-28', 935); assert.equal(e.atPrice(c).entry, 102); e.dailyDate = '2026-12-28'; assert.equal(e.atPrice(c), c);
  const day = { ...c, kind: 'intraday', status: 'open' }; e.clock = toMs('2026-12-28', 601); e.fetched.set('AAA.NS', e.clock - 5000); assert.equal(e.atPrice(day), day);
  e.fetched.set('AAA.NS', toMs('2026-12-28', 599)); assert.equal(e.atPrice(day).last, 103);
});
test('an index option uses a live Kite price only while it is fresh', () => {
  const e = make(), o = { type: 'CE', strike: 100, expiry: '2026-12-29', ask: 5, bid: 4 }, c = { kind: 'options', symbol: 'NIFTY', status: 'open', option: o };
  e.live.set(liveKey('NIFTY', o), { bid: 6, ask: 7, last: 6.5, time: e.clock }); assert.equal(e.atPrice(c).option.ask, 7); e.clock += 11_000; assert.equal(e.atPrice(c).option.ask, 5);
});
test('the first and last day of a swing trade skip holidays and weekends', () => { assert.deepEqual(make().plan('2026-12-24'), { buyOn: '2026-12-28', until: '2027-01-22' }); });
test('every rule can explain itself with real numbers', () => {
  const n = 260, s = { o: [], h: [], l: [], c: [], v: [] }; let p = 100, seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 4000; i++) { const o = p, c = p * (1 + (rnd() - 0.47) * 0.05); s.o.push(o); s.c.push(c); s.h.push(Math.max(o, c) * (1 + rnd() * 0.01)); s.l.push(Math.min(o, c) * (1 - rnd() * 0.01)); s.v.push(1000 * (0.3 + rnd() * 3)); p = c; }
  const f = swingFeatures(s); let seen = 0;
  for (const setup of SWING_SETUPS) for (let i = n; i < 4000; i++) if (setup.rule(f, i)) { const w = swingWhy(setup, f, i); assert.ok(w.length >= 2 && w.every((r) => r.length === 3 && Number.isFinite(r[1])), setup.id); seen++; break; }
  assert.ok(seen >= 10, `${seen} rules fired`);
  const day = (base) => { const d = { date: 'x', o: [], h: [], l: [], c: [], v: [] }; let q = base; for (let i = 0; i < 75; i++) { const o = q, c = q * (1 + (rnd() - 0.5) * 0.01); d.o.push(o); d.c.push(c); d.h.push(Math.max(o, c) * 1.001); d.l.push(Math.min(o, c) * 0.999); d.v.push(1000 * rnd() * 3); q = c; } return d; };
  let fired = 0;
  for (let k = 0; k < 60; k++) { const list = Array.from({ length: 22 }, () => day(100)), t = day(100 * (1 + (rnd() - 0.5) * 0.04)), x = features(t, history(list), { day: day(100), pdc: 100 });
    for (const setup of [...DAY_SETUPS, ...INDEX_SETUPS]) for (let i = 1; i < 70; i++) if (Number.isFinite(setup.rule(x, i, setup.side))) { const w = dayWhy(setup, x, i); assert.ok(w.length >= 2 && w.every((r) => Number.isFinite(r[1])), setup.id); fired++; break; } }
  assert.ok(fired > 100);
});

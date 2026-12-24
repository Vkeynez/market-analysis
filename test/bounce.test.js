// The option's own chart: a return to its major low of the day.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bounce } from '../lib/expiry.js';
import { parseContracts } from '../lib/feeds.js';
import { recorder } from '../lib/recorder.js';
import { Engine } from '../lib/engine.js';
import { Paper } from '../lib/paper.js';
import { barTime, hhmm, toMs, ist } from '../lib/clock.js';

const DATE = '2026-12-29', NSE = { NIFTY: 25000, BANKNIFTY: 63000, FINNIFTY: 27000, MIDCPNIFTY: 13000 };
// Low of 10 at 9:20, up to 40, back to 11 at 13:19, then 14 and up.
const path = (i, turn = 245) => (i === 5 ? 10 : i < 5 ? 15 : i < turn - 1 ? 30 : i === turn - 1 ? 11 : i === turn ? 14 : 60);
const ohlc = (f, n) => { const c = Array.from({ length: n }, (_, i) => f(i)); return [c, c, c]; };

test('the pattern needs a real rise, a return to the low, and a turn', () => {
  const [l, h, c] = ohlc(path, 260);
  assert.equal(bounce(l, h, c, 244, 1), null); assert.deepEqual(bounce(l, h, c, 245, 1), { major: 10, near: 11 });
  assert.equal(bounce(l, h, c, 246, 1), null); // already far above the low
  assert.deepEqual(bounce(l.slice(0, 246), h, c, 245, 1), { major: 10, near: 11 }); // later bars are not used
  const flat = ohlc((i) => (i < 244 && i > 5 ? 15 : path(i)), 260); assert.equal(bounce(...flat, 245, 1), null); // never doubled
  const broke = ohlc((i) => (i === 244 ? 6 : i === 245 ? 9 : path(i)), 260); assert.equal(bounce(...broke, 245, 1), null); // fell through
});
test('contracts are read for one index and its nearest expiry', () => {
  const x = (s, k, t, e) => ({ underlying_symbol: s, instrument_type: t, strike_price: k, expiry: Date.parse(`${e}T23:59:59+05:30`), lot_size: 65, instrument_key: s + k + t });
  const r = parseContracts([x('NIFTY', 1, 'CE', DATE), x('NIFTY', 1, 'CE', '2027-01-05'), x('FINNIFTY', 2, 'PE', DATE)], 'NIFTY', DATE);
  assert.equal(r.expiry, DATE); assert.deepEqual([...r.keys], [['1CE', 'NIFTY1CE']]);
});

async function tuesday(shares = 0) {
  const c = { lag: 0, now: 0, n: 0, put: null, gone: false }, at = (i) => toMs(DATE, 555 + i), stamp = (d, i) => `${d}T${hhmm(555 + i)}:00+05:30`;
  const spots = { ...NSE }, symbolOf = (key) => Object.keys(NSE).find((s) => key.includes({ NIFTY: 'Nifty 50', BANKNIFTY: 'Nifty Bank', FINNIFTY: 'Fin', MIDCPNIFTY: 'MID SELECT' }[s])) ?? null;
  const bars = (d, key, n) => Array.from({ length: n }, (_, i) => { const p = spots[symbolOf(key)] ?? 80000; return [`${d}T${barTime(i)}:00+05:30`, p, p + 5, p - 5, p, 0]; });
  const step = { NIFTY: 50, BANKNIFTY: 100, FINNIFTY: 50, MIDCPNIFTY: 25 }, minute = () => Math.floor((c.now - at(0)) / 60_000);
  const price = (s, type) => (type === 'PE' && s === 'NIFTY' ? c.put ?? path(minute()) : 0.0003 * NSE[s]);
  const source = {
    holidays: async () => ['2026-12-25'], lotSizes: async () => ({}), fiiDii: async () => ({}), participants: async () => ({}), buildUp: async () => ({}),
    past5: async (k) => { c.n++; return ['2026-12-23', '2026-12-24', '2026-12-28'].flatMap((d) => bars(d, k, 75)); }, today5: async (k) => { c.n++; return bars(DATE, k, Math.min(75, Math.floor(minute() / 5) + 1)); },
    expiries: async () => [DATE, '2027-01-05'], sensexOptions: async () => ({ expiry: '2026-12-31', lot: 20, keys: new Map() }),
    chain: async (s, expiry) => ({ symbol: s, expiry, time: c.now - c.lag, spot: NSE[s], rows: Array.from({ length: 21 }, (_, i) => NSE[s] + (i - 10) * step[s]).map((strike) => ({ strike, ...Object.fromEntries(['CE', 'PE'].map((t) => [t, { last: price(s, t), bid: price(s, t) - 0.1, ask: price(s, t) + 0.1, oi: 1000 }])) })) }),
    nseOptions: async (d, symbols) => new Map(symbols.map((s) => [s, { expiry: DATE, lot: 65, keys: new Map(Array.from({ length: 21 }, (_, i) => NSE[s] + (i - 10) * step[s]).flatMap((k) => ['CE', 'PE'].map((t) => [k + t, `${s}|${t}`]))) }])),
    minutes: async (key) => { c.n++; if (c.gone) throw new Error('down'); const [s, t] = key.split('|'); return Array.from({ length: Math.min(375, minute() + 1) }, (_, i) => { const p = t === 'PE' && s === 'NIFTY' ? path(i) : 0.0003 * NSE[s]; return [stamp(DATE, i), p, p, p, p, 1, 1000]; }); },
  };
  const saved = [], mem = {}, engine = new Engine({ shares: Array.from({ length: shares }, (_, i) => ({ symbol: `S${i}`, isin: `I${i}`, name: `S${i}` })), universe: [], ratings: { setups: {} }, source, now: () => c.now, recorder: { has: async (d, s) => saved.some((x) => x.symbol === s), save: async (x) => { saved.push(x); } } });
  engine.keepOn = true;
  const paper = new Paper({ get: (k) => mem[k], set: async (k, v) => { mem[k] = v; } }, engine, { now: () => c.now, quote: async () => ({}) });
  return { c, engine, paper, saved, run: async (from, to) => { for (c.now = toMs(DATE, from) + 5000; c.now < toMs(DATE, to); c.now += 5000) await engine.tick(); } };
}
test('four indices expiring together: the return is found, bought alone, and stopped under the low', async () => {
  const x = await tuesday(); await x.run(795, 799); assert.equal(x.engine.calls.hero.calls.length, 0);
  x.c.put = 14; await x.run(799, 802); const list = x.engine.calls.hero.calls; assert.equal(list.length, 1);
  const call = list[0]; assert.equal(call.symbol, 'NIFTY'); assert.equal(call.option.type, 'PE'); assert.equal(call.low, 10); assert.equal(call.held, 11); assert.ok(Math.abs(call.stop - 9.9) < 0.01);
  const r = await x.paper.open(call, { by: 'you' }); assert.ok(r.ok, r.error); assert.equal(x.paper.s.positions.length, 1); assert.equal(r.position.stop, call.stop);
  assert.ok(r.position.reserved <= 5000);
  assert.doesNotMatch(x.paper.barred({ ...call, id: 'later', alone: false, side: 1, bar: call.bar, status: 'open' }) ?? '', /Already holding/); // the 14:00 signals stay possible
  x.c.put = 9; await x.run(802, 804); await x.paper.mark(); assert.equal(x.paper.s.closed[0].why, 'Stop loss'); assert.equal(call.status, 'stop');
});
test('NSE prices a minute or two behind do not lose the signal', async () => {
  const x = await tuesday(); x.c.lag = 90_000; x.c.put = 14; await x.run(795, 804);
  assert.equal(x.engine.calls.hero.calls.length, 1); assert.equal(x.engine.calls.hero.calls[0].held, 11);
});
test('requests stay under the limit with 50 shares and four expiring indices', async () => {
  const x = await tuesday(50); await x.run(800, 835); x.c.n = 0; await x.run(840, 870); assert.ok(x.c.n < 1700, `${x.c.n} requests in 30 minutes`); assert.ok(x.c.n > 300);
});
test('no option charts: it says so, and the other signals carry on', async () => {
  const x = await tuesday(); x.c.gone = true; await x.run(760, 762); assert.match(x.engine.problems['Option charts'], /No option charts for NIFTY/); assert.equal(x.engine.problems['Expiry options'], undefined);
});
test('the prices are saved even when nobody is looking', async () => {
  const x = await tuesday(); await x.run(900, 901); x.engine.keepOn = false; await x.run(925, 937); await new Promise((r) => setTimeout(r, 20)); await x.run(937, 938);
  assert.equal(x.saved.length, 4); assert.equal(x.engine.mustRecord(), false);
});
test('after the close the real prices of every expiring index are saved once', async () => {
  const x = await tuesday(); await x.run(925, 938); await new Promise((r) => setTimeout(r, 20)); await x.run(938, 940);
  assert.deepEqual(x.saved.map((s) => s.symbol).sort(), Object.keys(NSE).sort()); assert.equal(x.saved[0].options[Object.keys(x.saved[0].options)[0]][0][0], '09:15');
  const dir = join(await mkdtemp(join(tmpdir(), 'rec-')), 'options'), r = recorder(dir); assert.deepEqual(await r.all(), []); assert.equal(await r.has(DATE, 'NIFTY'), false);
  await r.save(x.saved[0]); assert.deepEqual(await r.all(), [JSON.parse(JSON.stringify(x.saved[0]))]); assert.equal((await readdir(dir)).length, 1); assert.equal(await r.has(DATE, x.saved[0].symbol), true);
});

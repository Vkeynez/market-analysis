import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../lib/engine.js';
import { Paper, sameSlot } from '../lib/paper.js';
import { toMs, barTime, prevTradingDay } from '../lib/clock.js';

const DATE = '2026-12-29', NONE = new Set(), past = []; for (let d = DATE; past.length < 21;) past.unshift((d = prevTradingDay(d, NONE)));
const bars = (d, n, base, volume, move = 0.004) => Array.from({ length: n }, (_, i) => { const p = base * (1 + move * Math.sin(i / 5)); return [`${d}T${barTime(i)}:00+05:30`, p, p * (1 + move), p * (1 - move), p * (1 + move / 2 * Math.cos(i)), volume]; });

// AAA is in the NIFTY 50. B0, B1... are not: `volume` times their usual volume, moving `swing` a day.
function market(shares) {
  const c = { now: 0, asked: [], shares };
  const find = (key) => shares.find((x) => key === `NSE_EQ|${x.symbol}`);
  const source = {
    holidays: async () => NONE, chain: async () => { throw new Error('no chain'); }, expiries: async () => [], flows: async () => null, positions: async () => null, sensexOptions: async () => { throw new Error('none'); },
    past5: async (key) => past.flatMap((d) => bars(d, 75, 100, 1000)),
    today5: async (key) => { c.asked.push(key); if (find(key)?.down) throw new Error('down'); const m = Math.floor((c.now - toMs(DATE, 555)) / 300_000); return m > 0 ? bars(DATE, Math.min(75, m + 1), 100, 1000 * (find(key)?.volume ?? 1)) : []; },
  };
  const quotes = async (symbols) => shares.filter((x) => symbols.includes(x.symbol)).map((x) => ({ symbol: x.symbol, price: 100, time: c.now / 1000, avgVolume: 75_000, volume: 1000 * Math.floor((c.now - toMs(DATE, 555)) / 300_000) * x.volume }));
  const engine = new Engine({ shares: [{ symbol: 'AAA.NS', isin: 'AAA.NS', name: 'AAA' }], universe: [{ symbol: 'AAA.NS', isin: 'AAA.NS', name: 'AAA' }, ...shares.map((x) => ({ symbol: x.symbol, isin: x.symbol, name: x.symbol }))], ratings: { setups: {} }, source, quotes, now: () => c.now });
  engine.date = DATE; engine.holidays = NONE;
  for (const x of shares) { const n = 20, c2 = Array(n).fill(100); engine.series.set(x.symbol, { symbol: x.symbol, name: x.symbol, date: past.slice(-n), o: c2, c: c2, h: c2.map((v) => v * (1 + x.swing / 2)), l: c2.map((v) => v * (1 - x.swing / 2)), v: Array(n).fill(75_000) }); }
  return { c, engine, at: async (m) => { c.now = toMs(DATE, m) + 5000; c.asked = []; return engine.loadBusy(engine.session()); } };
}
const share = (symbol, volume, swing, more) => ({ symbol, volume, swing, ...more });

test('busy shares need heavy volume for the time of day and a wide daily move', async () => {
  const x = market([share('LOUD', 3, 0.04), share('CALM', 3, 0.01), share('THIN', 1, 0.04)]);
  await x.at(570); assert.equal(x.engine.busy.size, 0); // too early
  const r = await x.at(660); assert.deepEqual([...x.engine.busy.keys()], ['LOUD']);
  assert.ok(Math.abs(x.engine.busy.get('LOUD').volume - 3) < 0.5); assert.deepEqual(x.c.asked, ['NSE_EQ|LOUD']);
  assert.equal(x.engine.days.get('LOUD').at(-1).date, DATE); assert.equal(x.engine.days.get('LOUD').length, 22);
  assert.ok(r.again >= 20_000 && r.again <= 6 * 60_000);
  x.c.shares[0].volume = 0.5; await x.at(700); assert.deepEqual([...x.engine.busy.keys()], ['LOUD']); // stays for the day
});
test('at most 30 are followed, and one you hold is never dropped', async () => {
  const x = market(Array.from({ length: 40 }, (_, i) => share(`B${i}`, 2 + i / 10, 0.04)));
  await x.at(660); assert.equal(x.engine.busy.size, 30); assert.ok(x.engine.busy.has('B39') && !x.engine.busy.has('B0')); assert.equal(x.c.asked.length, 30);
  x.engine.held = () => [{ kind: 'intraday', symbol: 'B10' }];
  for (const s of x.c.shares) s.volume = 6 - s.volume / 2; // the quiet ones become the busy ones
  await x.at(700); assert.ok(x.engine.busy.has('B10')); assert.ok(x.engine.busy.has('B0')); assert.ok(x.engine.busy.size <= 30);
});
test('a held share outside the list is followed every minute, also after a restart, after the close and without Yahoo', async () => {
  const x = market([share('LOUD', 1, 0.01)]), e = x.engine; e.held = () => [{ kind: 'intraday', symbol: 'LOUD' }];
  e.keys = e.keys.filter((k) => ['NIFTY', 'AAA.NS'].includes(k.symbol)); await e.loadPast({ ...e.session(), date: DATE, tradingDay: true, minutes: 600 });
  e.quotes = async () => { throw new Error('429'); }; e.series.clear(); e.sharesAt = 0;
  const load = async (m, open) => { x.c.now = toMs(DATE, m) + 5000; x.c.asked = []; await e.loadToday(open); };
  await load(560, true); assert.ok(x.c.asked.includes('NSE_EQ|LOUD')); // before the first pick
  e.barShares = false; await load(561, true); assert.ok(x.c.asked.includes('NSE_EQ|LOUD')); assert.ok(!x.c.asked.includes('NSE_EQ|AAA.NS'));
  await load(935, false); assert.ok(x.c.asked.includes('NSE_EQ|LOUD')); assert.equal(e.days.get('LOUD').at(-1).date, DATE);
});
test('a failed quote request or price is reported, and only what is missing is asked for again', async () => {
  const x = market([share('ONE', 3, 0.04, { down: true }), share('TWO', 3, 0.04)]);
  const r = await x.at(661); assert.match(r.warn, /No new prices for ONE/); assert.equal(r.again, 60_000);
  await x.at(662); assert.deepEqual(x.c.asked, ['NSE_EQ|ONE']);
  x.engine.quotes = async () => { throw new Error('down'); }; const q = await x.at(666); assert.match(q.warn, /No new prices for ONE|not picked again/); assert.ok(x.c.asked.includes('NSE_EQ|TWO'));
});
test('when the source is down it is not asked for every share', async () => {
  const x = market(Array.from({ length: 30 }, (_, i) => share(`B${i}`, 3, 0.04, { down: true }))); await x.at(660);
  assert.equal(x.engine.busy.size, 30); assert.ok(x.c.asked.length < 12, String(x.c.asked.length));
});
test('an app opened late in the day still picks the busy shares once', async () => {
  const x = market([share('LOUD', 3, 0.04), share('THIN', 1, 0.04)]);
  await x.at(870); assert.deepEqual([...x.engine.busy.keys()], ['LOUD']);
  x.c.shares[1].volume = 5; await x.at(880); assert.deepEqual([...x.engine.busy.keys()], ['LOUD']); // no second pick
});
test('one share that cannot be loaded does not stop the others', async () => {
  const x = market([share('ONE', 3, 0.04, { down: true }), share('TWO', 3, 0.04)]);
  await x.at(660); assert.ok(x.engine.days.has('TWO')); assert.ok(!x.engine.days.has('ONE'));
  x.engine.days.set('NIFTY', x.engine.days.get('TWO')); x.engine.dayCalls(); assert.ok(x.engine.calls.intraday.every((c) => c.symbol === 'TWO' && c.setupId.includes('-hot:')));
});
test('the SMC page gets its own calls, and the other pages do not', () => {
  const e = new Engine({ shares: [], universe: [], ratings: { setups: {} }, source: {}, now: () => toMs(DATE, 700) }); e.date = DATE; e.holidays = NONE;
  const call = (setupId, more) => ({ id: setupId, kind: 'intraday', setupId, setup: 'x', how: 'long words', concept: 'SMC', symbol: 'A', status: 'stop', ...more });
  e.calls.intraday = [call('intraday:smc-ob:long', { extra: true }), call('intraday:smc-ob-hot:long', { extra: true }), call('intraday:smc-sweep:long'), call('intraday:orb15:long', { concept: 'Price action' })];
  const page = e.smc('intraday'); assert.equal(page.calls.length, 3); assert.equal(page.count.intraday, 2); assert.equal(page.calls[0].how, undefined);
  assert.deepEqual(e.snapshot().calls.intraday.map((c) => c.setupId), ['intraday:smc-sweep:long', 'intraday:orb15:long']);
});
test('an index can hold one SMC option and one other', () => {
  const o = (setupId, more) => ({ kind: 'options', symbol: 'NIFTY', setupId, ...more });
  assert.ok(sameSlot(o('options:smc-ob:long'), o('options:smc-bos:short'))); assert.ok(!sameSlot(o('options:smc-ob:long'), o('options:orb30:long')));
  assert.ok(sameSlot({ kind: 'intraday', setupId: 'intraday:smc-ob:long' }, { kind: 'intraday', setupId: 'intraday:orb5:long' }));
});
test('two trades opened in the same moment on one index are kept apart', async () => {
  const now = toMs(DATE, 660), mem = {}, option = { type: 'CE', strike: 100, expiry: '2027-01-05', lot: 10 };
  const engine = { session: () => ({ date: DATE, minutes: 660, state: 'open', tradingDay: true }), current: () => ({ date: DATE, live: true, closed: 21, ageMin: 1 }), priceOf: () => 25000, isLive: () => true, quoteOption: () => ({ bid: 10, ask: 10.02, last: 10, time: now }), fetched: new Map(), refreshChain: async () => {} };
  const paper = new Paper({ get: (k) => mem[k], set: async (k, v) => { mem[k] = v; } }, engine, { now: () => now, quote: async () => ({}) });
  const call = (setupId) => ({ id: setupId, kind: 'options', setupId, setup: setupId, symbol: 'NIFTY', name: 'NIFTY', side: 1, sideName: 'Buy call', date: DATE, bar: 20, entry: 25000, stop: 24950, target: 25100, status: 'open', option });
  for (const id of ['options:orb30:long', 'options:smc-ob:long']) { const r = await paper.open(call(id), { by: 'you' }); assert.ok(r.ok, r.error); }
  assert.match((await paper.open(call('options:smc-bos:long'), { by: 'you' })).error, /Already holding/);
  const [a, b] = paper.s.positions, before = paper.equity(); assert.notEqual(a.id, b.id);
  assert.ok((await paper.closeNow(a.id)).ok); assert.deepEqual(paper.s.positions, [b]); assert.ok(before - paper.equity() < 100);
});

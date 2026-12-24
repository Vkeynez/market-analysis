// Expiry-day signals between 14:00 and 14:55.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EXPIRY_SETUPS, expirySignal, pickStrike } from '../lib/expiry.js';
import { parseSensex, sensexChain, EXPIRY_ONLY } from '../lib/feeds.js';
import { Engine } from '../lib/engine.js';
import { Paper } from '../lib/paper.js';
import { barTime, toMs, ist } from '../lib/clock.js';

const DATE = '2026-12-24', setup = (id) => EXPIRY_SETUPS.find((s) => s.id === id);
const day = (f) => { const c = Array.from({ length: 75 }, (_, i) => f(i)); return { date: DATE, o: c.map((x, i) => c[i - 1] ?? x), h: c.map((x) => x + 2), l: c.map((x) => x - 2), c, v: c.map(() => 0) }; };

test('nothing signals before 14:00, and only closed bars count', () => {
  const d = day((i) => (i < 50 ? 1000 : 1100)), late = day((i) => (i < 60 ? 1000 : 1100));
  assert.equal(expirySignal(setup('hero:range:atm'), d), null); // broke out at 13:25, inside the range by 14:00
  assert.deepEqual(expirySignal(setup('hero:range:atm'), late), { side: 1, bar: 60 });
  assert.equal(expirySignal(setup('hero:range:atm'), late, 60), null);
  assert.equal(expirySignal(setup('hero:range:atm'), day((i) => (i < 68 ? 1000 : 1100))), null);
});
test('a pullback must hold the swing low before it, both ways round', () => {
  const path = { 50: 990, 51: 1000, 52: 1010, 53: 1020, 54: 1025, 55: 1028, 56: 1030, 57: 1015, 58: 1034 };
  const up = (low) => day((i) => (i === 57 ? low : path[i] ?? (i < 50 ? 1000 : 1036)));
  assert.deepEqual(expirySignal(setup('hero:pullback:atm'), up(1015)), { side: 1, bar: 58 });
  assert.notEqual(expirySignal(setup('hero:pullback:atm'), up(985))?.bar, 58); // broke the earlier low
  const u = up(1015), down = { ...u, h: u.l.map((x) => 2000 - x), l: u.h.map((x) => 2000 - x), c: u.c.map((x) => 2000 - x) };
  assert.deepEqual(expirySignal(setup('hero:pullback:atm'), down), { side: -1, bar: 58 });
});
test('the strike is at the money, or the first cheap enough one', () => {
  assert.equal(pickStrike('atm', 1, 82340, 100), 82300);
  assert.equal(pickStrike('hero', 1, 82300, 100, (k) => 300 - (k - 82300) / 2), 82800);
  assert.equal(pickStrike('hero', -1, 82300, 100, () => 1), null);
});
test('SENSEX options: nearest expiry, and prices that are too old are left out', async () => {
  const x = (k, t, e, key) => ({ underlying_symbol: 'SENSEX', instrument_type: t, strike_price: k, expiry: Date.parse(`${e}T23:59:59+05:30`), lot_size: 20, instrument_key: key });
  const s = parseSensex([x(100, 'CE', '2026-12-31', 'a'), x(100, 'CE', DATE, 'b'), x(100, 'PE', DATE, 'c'), x(100, 'CE', '2026-12-17', 'd')], DATE);
  assert.equal(s.expiry, DATE); assert.equal(s.lot, 20); assert.deepEqual([...s.keys], [['100CE', 'b'], ['100PE', 'c']]);
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => new Response(JSON.stringify({ data: { candles: [[`${DATE}T${String(u).includes('/b/') ? '14:09' : '13:00'}:00+05:30`, 9, 9, 9, 10, 1, 500]] } }));
  try {
    const c = await sensexChain(s, 100, [100], toMs(DATE, 850) + 5000);
    assert.equal(c.rows[0].CE.last, 10); assert.ok(c.rows[0].CE.bid < 10 && c.rows[0].CE.ask > 10); assert.equal(c.rows[0].PE, undefined);
  } finally { globalThis.fetch = real; }
});

function sensexDay() {
  const c = { now: 0, price: 100, oi: 1000 }, spot = (i) => (i < 58 ? 82000 : 82400);
  const bars = (date, n) => Array.from({ length: n }, (_, i) => { const p = spot(i); return [`${date}T${barTime(i)}:00+05:30`, p, p + 5, p - 5, p, 0]; });
  const source = {
    holidays: async () => ['2026-12-25'], lotSizes: async () => ({}), fiiDii: async () => ({}), participants: async () => ({}), buildUp: async () => ({}),
    past5: async () => ['2026-12-21', '2026-12-22', '2026-12-23'].flatMap((d) => bars(d, 75)), today5: async () => bars(DATE, Math.min(75, Math.floor((ist(c.now).minutes - 555) / 5) + 1)),
    expiries: async () => ['2026-12-29'], chain: async (symbol, expiry) => ({ symbol, expiry, time: c.now, spot: 82000, rows: [{ strike: 82000, CE: { oi: 1, last: 1 }, PE: { oi: 1, last: 1 } }] }),
    sensexOptions: async () => ({ expiry: DATE, lot: 20, keys: new Map([['x', 1]]) }),
    sensexChain: async (x, at, strikes) => ({ symbol: 'SENSEX', expiry: DATE, time: c.now, spot: at, rows: strikes.map((strike) => ({ strike, CE: { last: c.price, bid: c.price - 1, ask: c.price + 1, oi: c.oi, estimated: true }, PE: { last: c.price, bid: c.price - 1, ask: c.price + 1, oi: 1000, estimated: true } })) }),
  };
  const engine = new Engine({ shares: [], universe: [], ratings: { setups: {} }, source, now: () => c.now }), mem = {};
  engine.keepOn = true;
  const paper = new Paper({ get: (k) => mem[k], set: async (k, v) => { mem[k] = v; } }, engine, { now: () => c.now, quote: async () => ({}) });
  return { c, engine, paper, at: async (m) => { c.now = toMs(DATE, m) + 10_000; await engine.tick(); c.now += 10_000; await engine.tick(); } };
}
test('a SENSEX expiry: signal, paper trade, target; and no signal when the app was closed', async () => {
  const x = sensexDay();
  await x.at(815); assert.deepEqual(x.engine.calls.hero.today, ['SENSEX']); assert.match(x.engine.calls.hero.note, /between 14:00 and 14:55/); assert.equal(x.engine.calls.hero.calls.length, 0);
  await x.at(835); x.c.oi = 900; await x.at(851);
  const call = x.engine.calls.hero.calls.find((k) => k.setupId === 'hero:range:atm');
  assert.equal(call.symbol, 'SENSEX'); assert.equal(call.option.strike, 82400); assert.equal(call.entry, 101); assert.ok(Math.abs(call.writers.change + 0.1) < 1e-9);
  const r = await x.paper.open(call, { by: 'you' }); assert.ok(r.ok, r.error); assert.equal(r.position.qty, 40); assert.equal(r.position.writers.minutes, 16);
  x.c.price = 250; await x.at(856); await x.paper.mark();
  assert.equal(x.engine.calls.hero.calls.find((k) => k.id === call.id).status, 'target'); assert.equal(x.paper.s.closed[0].why, 'Target reached');
  const late = sensexDay(); await late.at(880); assert.equal(late.engine.calls.hero.calls.filter((k) => k.setupId === 'hero:range:atm').length, 0);
});
test('an open expiry trade is sold at 15:15', async () => {
  const x = sensexDay(); await x.at(835); await x.at(851);
  const call = x.engine.calls.hero.calls.find((k) => k.setupId === 'hero:range:atm'); assert.ok((await x.paper.open(call, { by: 'you' })).ok);
  await x.at(910); await x.paper.mark(); assert.equal(x.paper.s.closed.length, 0);
  await x.at(915); await x.paper.mark(); assert.equal(x.paper.s.closed[0].why, 'Time limit'); assert.equal(x.paper.s.positions.length, 0);
});
test('every expiry index has a feed key', () => assert.ok(Object.values(EXPIRY_ONLY).every((x) => x.key.includes('|') && x.lot > 0)));

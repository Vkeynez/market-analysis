// Failures seen while reviewing the live engine and paper account.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { Engine } from '../lib/engine.js';
import { Paper, START } from '../lib/paper.js';
import { Agent } from '../lib/agent.js';
import { openStore } from '../lib/store.js';
import { createAuth } from '../lib/auth.js';
import { walkDay, walkSwing } from '../lib/setups.js';
import { INDEX, EXPIRY_ONLY } from '../lib/feeds.js';
import { toMs, barTime, session, ist, prevTradingDay } from '../lib/clock.js';

const HOLIDAYS = ['2026-12-25'], D = (n) => `2026-12-${n}`;
const bars = (date, n, f) => Array.from({ length: n }, (_, i) => { const p = f(i); return [`${date}T${barTime(i)}:00+05:30`, p, p + 0.5, p - 0.5, p + 0.1, 1000]; });
const dates = []; for (let d = D(24); dates.length < 14;) dates.unshift((d = prevTradingDay(d, new Set())));
const quiet = console.error; test.before(() => { console.error = () => {}; }); test.after(() => { console.error = quiet; });

// The real engine with one share, a made-up source and a clock we move.
function live({ fail = () => false, published = () => true, move = () => 100 } = {}) {
  const c = { now: 0 }, name = (key) => (key === INDEX.NIFTY.key ? 'NIFTY' : key === INDEX.BANKNIFTY.key ? 'BANKNIFTY' : Object.keys(EXPIRY_ONLY).find((s) => EXPIRY_ONLY[s].key === key) ?? 'AAA');
  const source = {
    holidays: async () => HOLIDAYS, lotSizes: async () => ({}), fiiDii: async () => ({}), participants: async () => ({}), buildUp: async () => ({}),
    past5: async (key) => { if (fail(name(key), 'past', c.now)) throw new Error('down'); return dates.filter((d) => published(d, c.now)).flatMap((d, k) => bars(d, 75, () => 100 + k)); },
    today5: async (key) => { const s = ist(c.now), n = Math.min(75, Math.floor((s.minutes - 555) / 5) + 1); if (fail(name(key), 'today', c.now)) throw new Error('down'); return n > 0 ? bars(s.date, n, (i) => move(name(key), i)) : []; },
    expiries: async () => [D(29)], sensexOptions: async () => ({ expiry: D(31), lot: 20, keys: new Map() }), chain: async (symbol, expiry) => ({ symbol, expiry, time: c.now, spot: 100, rows: [{ strike: 100, CE: { oi: 1, doi: 1, bid: 5, ask: 5.02, last: 5 }, PE: { oi: 1, doi: 1, bid: 5, ask: 5.02, last: 5 } }] }),
  };
  const engine = new Engine({ shares: [{ symbol: 'AAA.NS', isin: 'X', name: 'AAA' }], universe: [], ratings: { setups: {} }, source, now: () => c.now });
  engine.keepOn = true;
  return { engine, at: async (day, minutes) => { c.now = toMs(day, minutes) + 10_000; await engine.tick(); c.now += 10_000; await engine.tick(); c.now += 20_000; await engine.tick(); } };
}

test('yesterday is fetched again when it was not out yet at midnight', async () => {
  const x = live({ published: (d, now) => d !== D(23) || now > toMs(D(24), 300) });
  await x.at(D(24), 1); assert.equal(x.engine.past.get('NIFTY').at(-1).date, D(22)); assert.deepEqual(x.engine.problems, {});
  await x.at(D(24), 310); await x.at(D(24), 600);
  assert.equal(x.engine.days.get('NIFTY').at(-2).date, D(23)); assert.equal(x.engine.context.NIFTY.pdh, 113.5);
});
test('no day calls, and a warning, while yesterday is missing', async () => {
  const x = live({ published: (d) => d !== D(23), move: (_, i) => (i < 8 ? 100 : 130) });
  await x.at(D(24), 610); assert.match(x.engine.problems['Earlier prices'], /2026-12-23 are missing/); assert.equal(x.engine.calls.intraday.length + x.engine.calls.options.length, 0);
});
test('one failed history request is repeated, also for NIFTY', async () => {
  const x = live({ fail: (s, what, now) => s === 'NIFTY' && what === 'past' && now < toMs(D(24), 545) });
  await x.at(D(24), 540); assert.ok(x.engine.problems['Earlier prices']); await x.at(D(24), 546); await x.at(D(24), 600);
  assert.ok(x.engine.current()?.live); assert.equal(x.engine.problems['Earlier prices'], undefined);
});
test('a share whose prices stop loading makes no new call and has no price', async () => {
  const move = (s, i) => (s === 'AAA' && i >= 9 ? 113.5 : 112), bad = (s, what, now) => s === 'AAA' && what === 'today' && now > toMs(D(24), 604);
  const x = live({ fail: bad, move });
  await x.at(D(24), 601); assert.equal(x.engine.priceOf('AAA.NS'), 113.6); await x.at(D(24), 605); await x.at(D(24), 606);
  assert.equal(x.engine.calls.intraday.length, 0); assert.match(x.engine.problems.Prices, /AAA/); assert.equal(x.engine.priceOf('AAA.NS'), undefined);
  const ok = live({ move }); await ok.at(D(24), 601); await ok.at(D(24), 606); assert.ok(ok.engine.calls.intraday.length > 0);
});

test('a trade already open pays the gap below its stop on the first bar checked', () => {
  const day = { o: [85], h: [86], l: [84], c: [85] }, t = { side: 1, stop: 95, target: 120 };
  assert.equal(walkDay(day, 0, t).exit, 95); assert.equal(walkDay(day, 0, t, true).exit, 85);
  assert.equal(walkSwing(day, 0, t, true).exit, 85); assert.equal(walkSwing({ o: [130], h: [131], l: [129], c: [130] }, 0, t, true).exit, 130);
});

function desk(call, extra = {}) {
  const c = { now: toMs(D(24), 560) }, mem = {}, e = {
    last: 100, days: new Map(), series: new Map(), calls: {}, context: {}, fetched: new Map(), asks: 0, chain: { bid: 5, ask: 5.02, spot: 100, time: 0 },
    session: () => session(c.now, new Set(HOLIDAYS)), current: () => ({ date: D(24), live: true, closed: 1, ageMin: 1 }), currentFor: () => e.current(), priceOf: () => e.last,
    list: () => [call], quoteOption: () => e.chain, refreshChain: async () => { e.chain.time = c.now; }, ...extra };
  const quote = { price: 100, open: 100, time: c.now }, d = { c, e, quote, calls: 0 };
  d.paper = new Paper({ get: (k) => mem[k], set: async (k, v) => { mem[k] = v; } }, e, { now: () => c.now, quote: async (list) => { d.calls++; return Object.fromEntries(list.map((s) => [s, { ...quote }])); } });
  d.agent = (client) => { d.paper.s.settings = { ...d.paper.s.settings, on: true, claude: Boolean(client) }; return new Agent({ engine: e, paper: d.paper, ratings: { setups: {} }, client, now: () => c.now }); };
  return d;
}
const swing = { id: 's', kind: 'swing', setupId: 'x', setup: 'X', grade: 'B', symbol: 'AAA.NS', name: 'AAA', side: 1, sideName: 'Buy', date: D(23), entry: 100, stop: 95, target: 110, status: 'new' };
const option = { ...swing, id: 'o', kind: 'options', symbol: 'NIFTY', name: 'NIFTY 50', date: D(24), bar: 1, stop: 90, target: 130, status: 'open', option: { type: 'CE', strike: 100, expiry: D(29), lot: 65 } };

test('swing trades wait for a price from today', async () => {
  const d = desk(swing), a = d.agent(); d.quote.time = toMs(D(23), 929);
  await a.run(); assert.equal(d.paper.s.positions.length, 0);
  d.quote.time = toMs(D(24), 558); await a.run(); assert.equal(d.paper.s.positions.length, 1);
  d.c.now += 40 * 60_000; assert.match((await d.paper.closeNow(d.paper.s.positions[0].id)).error, /No current price/);
});
test('a swing trade waits while its opening price is missing, and is not made a day late', async () => {
  const d = desk({ ...swing, buyOn: D(24) }), a = d.agent(); d.quote.open = null;
  await a.run(); assert.equal(d.paper.s.positions.length, 0); assert.deepEqual(d.paper.s.decided, []);
  d.quote.open = 100; await a.run(); assert.equal(d.paper.s.positions.length, 1);
  const late = desk({ ...swing, buyOn: D(23) }); assert.match((await late.paper.open({ ...swing, buyOn: D(23) }, {})).error, /earlier day/);
});
test('a new swing trade sets its stop and target from the price paid', async () => {
  const d = desk(swing); Object.assign(d.quote, { price: 93, open: 93.2 });
  const { position: p } = await d.paper.open(swing, {});
  assert.ok(Math.abs(p.entry - p.stop - 5) < 1e-9 && Math.abs(p.target - p.entry - 10) < 1e-9 && p.stop < 93);
  await d.paper.mark(); assert.equal(d.paper.s.positions.length, 1);
  const late = desk(swing); Object.assign(late.quote, { price: 98, open: 93 }); assert.match((await late.paper.open(swing, {})).error, /moved too far/);
});
test('option fills use a new chain, adjust for a moved index, and refuse a wide gap', async () => {
  const d = desk(option); d.e.last = 101; d.e.fetched.set('NIFTY', d.c.now + 1);
  const r = await d.paper.open(option, {}); assert.equal(r.position.entry, 5.52);
  const same = desk(option); same.e.last = 101; assert.equal((await same.paper.open(option, {})).position.entry, 5.02);
  const wide = desk(option); wide.e.chain.ask = 5.2; assert.match((await wide.paper.open(option, {})).error, /too wide/);
  const old = desk(option, { refreshChain: async () => { throw new Error('down'); } }); old.e.chain.time = old.c.now - 200_000;
  const a = old.agent(); await a.run(); assert.equal(old.paper.s.positions.length, 0); assert.deepEqual(old.paper.s.decided, []);
});
test('an option held past expiry is settled at the index close', async () => {
  const d = desk(option); await d.paper.open(option, {});
  d.c.now = toMs(D(30), 600); await d.paper.mark(); assert.equal(d.paper.s.positions.length, 1); // waits for the close
  d.e.days.set('NIFTY', [{ date: D(29), c: [112] }]); d.e.fetched.set('NIFTY', toMs(D(29), 900));
  await d.paper.mark(); assert.equal(d.paper.s.positions.length, 1); // that day's prices stop at 15:00
  d.e.fetched.set('NIFTY', d.c.now); await d.paper.mark();
  assert.equal(d.paper.s.closed[0].exit, 12); assert.equal(d.paper.s.closed[0].why, 'Settled at expiry');
});
test('a long-term share stays when only its prices are missing; quotes are asked for together', async () => {
  const longs = Array.from({ length: 5 }, (_, i) => ({ ...swing, id: `l${i}`, kind: 'long', symbol: `S${i}.NS`, name: `S${i}`, stop: undefined, target: undefined, status: 'open' }));
  const d = desk(null, { list: () => longs }), a = d.agent(); d.c.now = d.quote.time = toMs(D(24), 600);
  await a.run(); assert.equal(d.paper.s.positions.length, 5); assert.equal(d.calls, 1);
  d.calls = 0; await a.run(); assert.equal(d.calls, 1);
  d.e.calls.long = { asOf: D(31), prices: D(31), rows: longs.slice(1) }; await d.paper.mark(); assert.equal(d.paper.s.positions.length, 5);
  d.e.series.set('S0.NS', { date: [D(31)] }); await d.paper.mark(); assert.equal(d.paper.s.positions.length, 4);
});
test('the agent takes no SMC intraday share trade at any rating, but takes SMC options', async () => {
  const day = { ...swing, id: 'd', kind: 'intraday', setupId: 'intraday:smc-po3-hot:short', date: D(24), bar: 1, status: 'open' }, taken = async (call) => { const d = desk(call), a = d.agent(); d.paper.s.settings.minGrade = 'D'; await a.run(); return d.paper.s.positions.length; };
  assert.equal(await taken(day), 0);
  assert.equal(await taken({ ...day, setupId: 'intraday:orb15:long' }), 1);
  assert.equal(await taken({ ...option, setupId: 'options:smc-po3:short' }), 1);
});
test('two requests at once open one trade', async () => {
  const d = desk(option), r = await Promise.all([d.paper.open(option, {}), d.paper.open(option, {})]);
  assert.deepEqual(r.map((x) => x.ok).sort(), [false, true]); assert.ok(d.paper.s.cash < START && d.paper.s.positions.length === 1);
});
test('a short Claude outage does not use up the day', async () => {
  let down = true, asked = 0; const d = desk(swing), a = d.agent({ beta: { messages: { parse: async () => { asked++; if (down) throw new Error('529'); return { stop_reason: 'end_turn', parsed_output: { decisions: [{ call: 1, take: true, reason: 'ok' }] } }; } } } });
  for (let i = 0; i < 60; i++) { d.c.now += 10_000; d.quote.time = d.c.now; await a.run(); }
  assert.ok(asked <= 5, `${asked}`); assert.equal(d.paper.s.log.filter((l) => /did not answer/.test(l.text)).length, 1);
  down = false; d.c.now += 16 * 60_000; d.quote.time = d.c.now; await a.run(); assert.equal(d.paper.s.positions.length, 1);
});

test('a database that is down leaves the account untouched; a file is saved in order', async () => {
  const srv = createServer((s) => s.destroy()).listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r));
  const s = await openStore(`postgres://u:p@127.0.0.1:${srv.address().port}/x`); srv.close();
  assert.equal(s.broken, true); await s.set('paper', { cash: 1 }); assert.equal(s.get('paper'), undefined);
  const file = new URL('state.json', `${pathToFileURL(await mkdtemp(`${tmpdir()}/ma-`))}/`), f = await openStore('', file);
  f.set('a', 1); f.set('a', 2); await f.set('b', 3); assert.deepEqual(JSON.parse(await readFile(file)), { a: 2, b: 3 });
});
test('one visitor guessing passwords does not lock out another', () => {
  const auth = createAuth('correct horse'); for (let i = 0; i < 25; i++) auth.login('x', '1.1.1.1');
  assert.equal(auth.login('correct horse', '1.1.1.1').result, 'wait'); assert.equal(auth.login('correct horse', '2.2.2.2').result, 'ok');
});

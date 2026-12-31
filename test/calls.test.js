import test from 'node:test';
import assert from 'node:assert/strict';
import { price, impliedVol, chainSummary } from '../lib/options.js';
import { charge, roundTrip } from '../lib/costs.js';
import { session, nextTradingDay, toMs } from '../lib/clock.js';
import { ALL_SETUPS, DAY_SETUPS, SWING_SETUPS, history, features, daySignals, dayTrade, walkDay, swingFeatures } from '../lib/setups.js';
import { toDays, measure, grade, expiryDays } from '../lib/backtest.js';
import { parseChain, parseBuildUp, unzipFirst } from '../lib/feeds.js';
import { kiteName, kiteQuotes, kiteOption, kiteOptions, withKite } from '../lib/kite.js';
import { Paper, START } from '../lib/paper.js';
import { Agent } from '../lib/agent.js';
import { deflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';

const near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) <= e, `${a} is not near ${b}`);
const ratings = JSON.parse(readFileSync(new URL('../data/ratings.json', import.meta.url)));

test('option prices match put-call parity and give back their volatility', () => {
  const c = price('CE', 25500, 25500, 7 / 365, 0.13), p = price('PE', 25500, 25500, 7 / 365, 0.13);
  near(c - p, 25500 - 25500 * Math.exp((-0.06 * 7) / 365), 0.02);
  near(impliedVol('CE', c, 25500, 25500, 7 / 365), 0.13, 1e-4);
  assert.equal(impliedVol('CE', 1, 25500, 25000, 7 / 365), null); // below its lowest possible price
  assert.equal(price('PE', 100, 110, 0, 0.2), 10);
});
test('charges match a worked example', () => {
  // Selling one lot at Rs 13,000: 20 brokerage, 19.50 tax, 4.62 exchange, 0.01 SEBI, 4.43 GST.
  near(charge('options', false, 13000), 48.57, 0.02);
  near(charge('delivery', true, 50000), 50000 * (0.001 + 0.00015) + 1.18 * (1.535 + 0.05), 0.01);
  near(roundTrip('intraday', 1e5, 1e5), 82.8, 0.5);
});
test('market hours, weekends and holidays', () => {
  const at = (d, m) => session(toMs(d, m), new Set(['2026-12-25']));
  assert.equal(at('2026-12-24', 554).state, 'before'); assert.equal(at('2026-12-24', 555).state, 'open');
  assert.equal(at('2026-12-24', 930).state, 'after'); assert.equal(at('2026-12-25', 700).state, 'closed'); assert.equal(at('2026-12-26', 700).state, 'closed');
  assert.equal(nextTradingDay('2026-12-24', new Set(['2026-12-25'])), '2026-12-28');
  assert.equal(expiryDays('2026-12-24', false), 5); assert.equal(expiryDays('2026-12-28', false), 8);
});

// Twelve quiet days, then a day that breaks its opening range upwards.
const flat = (date, f = () => 100) => ({ date, ...Object.fromEntries('ohlcv'.split('').map((k) => [k, Array.from({ length: 75 }, (_, i) => (k === 'v' ? 1000 : f(i) + { o: 0, h: 0.5, l: -0.5, c: 0.1 }[k]))])) });
const past = Array.from({ length: 12 }, (_, i) => flat(`2026-12-${String(i + 1).padStart(2, '0')}`));
test('signals use closed bars only and enter at the next open', () => {
  const day = flat('2026-12-13', (i) => (i < 8 ? 100 : 102)), f = features(day, history(past), null);
  const find = (n) => daySignals(f, DAY_SETUPS, n).find((s) => s.setup.id === 'intraday:orb15:long');
  assert.equal(find(8), undefined); assert.equal(find(9).bar, 8);
  // Changing later bars must not change any signal found earlier.
  const other = flat('2026-12-13', (i) => (i < 8 ? 100 : i < 20 ? 102 : 90)), key = (s) => s.map((x) => [x.setup.id, x.bar, x.stop]);
  assert.deepEqual(key(daySignals(features(other, history(past), null), DAY_SETUPS, 20)), key(daySignals(f, DAY_SETUPS, 20)));
});
test('swing rules never look ahead', () => {
  const n = 400, c = Array.from({ length: n }, (_, i) => 100 + i * 0.1 + 6 * Math.sin(i / 7) + 3 * Math.sin(i / 2.3)), s = { c, o: c.map((x, i) => x - Math.sin(i)), v: c.map((_, i) => 1000 + 900 * Math.sin(i * 1.7)), d: c.map((_, i) => 500 + 450 * Math.sin(i * 1.7)) };
  s.h = c.map((x, i) => Math.max(x, s.o[i]) + 0.5); s.l = c.map((x, i) => Math.min(x, s.o[i]) - 0.5);
  const full = swingFeatures(s); let fired = 0;
  for (const cut of [260, 311, 350]) {
    const part = swingFeatures(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.slice(0, cut)])));
    for (const r of SWING_SETUPS) for (let i = 210; i < cut; i++) { assert.equal(Boolean(r.rule(part, i)), Boolean(r.rule(full, i)), `${r.id} on day ${i}`); fired += r.rule(full, i) ? 1 : 0; }
  }
  assert.ok(fired > 20);
});
test('stops, targets and gaps', () => {
  const day = (rows) => ({ o: rows.map((r) => r[0]), h: rows.map((r) => r[1]), l: rows.map((r) => r[2]), c: rows.map((r) => r[3]) }), t = { side: 1, stop: 98, target: 104 };
  assert.deepEqual(walkDay(day([[100, 105, 97, 103]]), 0, t), { exit: 98, bar: 0, why: 'stop' }); // both in one bar: the stop
  assert.equal(walkDay(day([[100, 101, 99, 100], [96, 97, 95, 96]]), 0, t).exit, 96); // opens below the stop
  assert.equal(walkDay(day([[100, 101, 99, 100]]), 0, t), null);
  assert.equal(walkDay(day([[100, 102, 99, 101], [101, 102.5, 100, 102]]), 0, { side: -1, stop: 102.2, target: 96 }).exit, 102.2);
  assert.equal(dayTrade({ setup: DAY_SETUPS[0], stop: 101 }, 100), null); // stop on the wrong side
});
test('grades need both halves, and few trades are not graded', () => {
  const half = (edge, t = 1) => ({ trades: 60, edge, t });
  assert.equal(grade({ trades: 120, edge: 1, t: 2.4 }, half(1), half(1)), 'A');
  assert.equal(grade({ trades: 120, edge: 1, t: 1.2 }, half(1), half(1)), 'B');
  assert.equal(grade({ trades: 120, edge: 1, t: 1.2 }, half(2), half(-1)), 'C');
  assert.equal(grade({ trades: 120, edge: -1, t: -1 }, half(-1), half(-1)), 'D');
  assert.equal(grade({ trades: 50, edge: 1, t: 3 }, half(1), half(1)), '-');
  assert.equal(measure([{ date: 'a', ret: 0.02 }, { date: 'b', ret: -0.01 }]).pf, 2);
  for (const s of ALL_SETUPS) assert.ok(ratings.setups[s.id], `${s.id} has no rating`);
});
test('option chain, build-up and zip files are read correctly', () => {
  const q = (oi, bid, ask) => ({ openInterest: oi, changeinOpenInterest: 5, buyPrice1: bid, sellPrice1: ask, lastPrice: ask, totalTradedVolume: 1 });
  const c = parseChain({ records: { timestamp: '23-Dec-2026 15:45:00', underlyingValue: 102, data: [{ strikePrice: 100, CE: q(10, 4, 5), PE: q(90, 2, 3) }, { strikePrice: 110, CE: q(80, 1, 2), PE: q(10, 9, 10) }] } }, 'NIFTY', '2026-12-29');
  assert.equal(new Date(c.time).toISOString(), '2026-12-23T10:15:00.000Z');
  const s = chainSummary(c); assert.deepEqual([s.atm, s.callWall, s.putWall, s.straddle], [100, 110, 100, 7]); near(s.pcr, 100 / 90, 1e-9);
  const csv = 'FinInstrmTp,TckrSymb,XpryDt,ClsPric,PrvsClsgPric,OpnIntrst,ChngInOpnIntrst\nSTF,AAA,2027-01-25,96,100,50,10\nSTF,AAA,2026-12-29,95,100,150,10\nSTF,SPLIT,2026-12-29,5,100,150,100\n', raw = Buffer.from(csv), z = deflateRawSync(raw);
  const local = Buffer.alloc(33); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8, 8); local.writeUInt16LE(3, 26);
  const dir = Buffer.alloc(49); dir.writeUInt32LE(0x02014b50); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(z.length, 20); dir.writeUInt16LE(3, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt32LE(33 + z.length, 16);
  assert.equal(unzipFirst(Buffer.concat([local, z, dir, end])), csv);
  const b = parseBuildUp(csv, 'x'); assert.deepEqual(b.shortBuild.map((x) => x.symbol), ['AAA']); near(b.shortBuild[0].price, -0.05, 1e-9); near(b.shortBuild[0].oi, 20 / 180, 1e-9);
});
test('Kite prices replace delayed ones, and only quotes are ever requested', async () => {
  assert.equal(kiteName('M&M.NS'), 'NSE:M&M'); assert.equal(kiteName('^NSEI'), 'NSE:NIFTY 50'); assert.equal(kiteName('INR=X'), null);
  let args; const run = (bin, a, o, done) => { args = a; done(null, JSON.stringify({ 'NSE:INFY': { last_price: 1010, volume: 5, timestamp: '2026-12-24 10:00:00', ohlc: { open: 1, high: 2, low: 1, close: 1000 } } })); };
  const [q, other] = withKite([{ symbol: 'INFY.NS', price: 990, delayMin: 15 }, { symbol: 'INR=X', price: 85 }], await kiteQuotes(['INFY.NS', 'INR=X'], { run }));
  assert.deepEqual(args, ['--json', 'market', 'quote', 'NSE:INFY']); assert.equal(other.price, 85);
  assert.deepEqual([q.price, q.change, q.changePct, q.delayMin, q.time], [1010, 10, 1, 0, Date.parse('2026-12-24T10:00:00+05:30') / 1000]);
  await assert.rejects(kiteQuotes(['INFY.NS'], { run: (b, a, o, done) => done(new Error('x'), '{"ok":false,"error":{"message":"session expired"}}') }), /session expired/);
});

test('Kite names for weekly and monthly options, and only sane quotes are used', async () => {
  assert.equal(kiteOption('SENSEX', { type: 'CE', strike: 82400, expiry: '2026-12-24' }), 'BFO:SENSEX26D2482400CE');
  assert.equal(kiteOption('BANKNIFTY', { type: 'CE', strike: 63100, expiry: '2026-12-29' }), 'NFO:BANKNIFTY26DEC63100CE');
  assert.equal(kiteOption('NIFTY', { type: 'PE', strike: 25000, expiry: '2027-01-05' }), 'NFO:NIFTY2710525000PE');
  assert.equal(kiteOption('NIFTY', { type: 'PE', strike: 25000, expiry: '2027-01-25' }), 'NFO:NIFTY27JAN25000PE');
  const book = (b, a) => ({ last_price: 5, depth: { buy: [{ price: b }], sell: [{ price: a }] } }), run = (d) => (bin, a, o, done) => done(null, JSON.stringify({ status: 'success', data: d }));
  const got = await kiteOptions(new Map([['NFO:A', 'a'], ['NFO:B', 'b']]), { run: run({ 'NFO:A': book(4, 6), 'NFO:B': book(0, 6) }), now: 7 });
  assert.deepEqual([...got], [['a', { last: 5, bid: 4, ask: 6, time: 7 }]]);
  await assert.rejects(kiteOptions(new Map([['NFO:B', 'b']]), { run: run({ 'NFO:B': book(0, 0) }) }), /no option prices/);
});

// A stand-in engine with one live call.
function desk(over = {}) {
  let now = toMs('2026-12-24', 600); const mem = {};
  const call = { id: 'c1', kind: 'intraday', setupId: 'x', setup: 'X', grade: 'B', symbol: 'AAA.NS', name: 'AAA', side: 1, sideName: 'Buy', date: '2026-12-24', bar: 9, entry: 100, stop: 98, target: 104, status: 'open', ...over };
  const engine = { last: 100, days: new Map(), series: new Map(), calls: {}, context: {}, session: () => session(now, new Set()), current: () => ({ date: '2026-12-24', live: true, closed: 9, ageMin: 1 }), fetched: new Map(), currentFor: () => engine.current(), priceOf: () => engine.last, list: () => [call], quoteOption: () => null };
  const paper = new Paper({ get: (k) => mem[k], set: async (k, v) => { mem[k] = v; } }, engine, { now: () => now, quote: async () => ({}) });
  return { engine, paper, call, at: (m) => { now = toMs('2026-12-24', m); } };
}
test('paper trades: size, one per call, costs, and limits', async () => {
  const d = desk(), r = await d.paper.open(d.call, { by: 'you' });
  assert.equal(r.position.qty, 999); // a fifth of the account at most
  near(d.paper.equity(), START - r.position.fee, 0.01);
  assert.match((await d.paper.open(d.call, { by: 'you' })).error, /Already holding/);
  d.paper.close(r.position, 104, 'x');
  near(d.paper.equity() - START, d.paper.s.closed[0].pnl, 0.001); assert.ok(d.paper.s.closed[0].pnl < 999 * 4);
  assert.match((await d.paper.open(d.call, { by: 'you' })).error, /already traded/);
  const late = desk(); late.engine.last = 101; assert.match((await late.paper.open(late.call, {})).error, /moved too far/);
  const closed = desk(); closed.at(940); assert.match((await closed.paper.open(closed.call, {})).error, /closed/);
  const evening = desk(); evening.at(890); assert.match((await evening.paper.open(evening.call, {})).error, /too late/);
  const loser = desk(); loser.paper.s.cash = START * 0.97; assert.match((await loser.paper.open(loser.call, {})).error, /Down 2%/);
});
test('settings take only known values', async () => {
  const { paper } = desk(); await paper.settings({ on: 'yes', kinds: ['swing', 'bad'], minGrade: 'Z', riskPct: 50, cash: 1e9 });
  assert.deepEqual(paper.s.settings, { on: false, kinds: ['swing'], minGrade: 'C', riskPct: 0.5, both: true, claude: false }); assert.equal(paper.s.cash, START);
});
test('the agent follows the rating limit, and Claude can only take or skip', async () => {
  const run = async (d, client) => { d.paper.s.settings = { ...d.paper.s.settings, on: true, claude: d.claude ?? true, kinds: ['intraday'] }; const a = new Agent({ engine: d.engine, paper: d.paper, ratings, client, now: () => toMs('2026-12-24', 600) }); await a.run(); return d.paper.s; };
  assert.equal((await run(desk())).positions.length, 1);
  assert.equal((await run(desk({ grade: 'D' }))).positions.length, 0);
  const reply = (x, stop = 'end_turn') => ({ beta: { messages: { parse: async (q) => { assert.equal(q.output_config.effort, 'medium'); return { stop_reason: stop, parsed_output: x }; } } } });
  const took = await run(desk(), reply({ decisions: [{ call: 1, take: true, reason: 'Good record', qty: 1e9 }] }));
  assert.equal(took.positions[0].qty, 999); assert.equal(took.positions[0].reason, 'Good record');
  assert.equal((await run(desk(), reply({ decisions: [{ call: 7, take: true, reason: '' }] }))).positions.length, 0);
  assert.equal((await run(desk(), reply(null, 'refusal'))).positions.length, 0);
  // Unless that setting is ticked, Claude is not asked at all.
  const free = { ...desk(), claude: false }, alone = await run(free, { beta: { messages: { parse: async () => assert.fail('Claude was asked') } } });
  assert.equal(alone.positions.length, 1); assert.equal(alone.positions[0].by, 'rules');
});
test('five-minute prices are placed by time of day', () => {
  const [d] = toDays([['2026-12-23T09:20:00+05:30', 2, 2, 2, 2, 5], ['2026-12-23T09:15:00+05:30', 1, 1, 1, 1, 5], ['2026-12-23T15:35:00+05:30', 9, 9, 9, 9, 9]]);
  assert.deepEqual(d.c.slice(0, 2), [1, 2]); assert.ok(Number.isNaN(d.c[74]));
});
test('connection errors are named, and a dead source is given up on early', async () => {
  const { explain, errorCode } = await import('../lib/net.js'), { pool } = await import('../lib/feeds.js');
  const failed = (cause) => new TypeError('fetch failed', { cause });
  assert.match(explain(failed({ code: 'SELF_SIGNED_CERT_IN_CHAIN' })), /certificates/);
  assert.match(explain(failed({ code: 'ENOTFOUND' })), /look up website addresses/);
  assert.equal(errorCode(failed(new AggregateError([Object.assign(new Error(), { code: 'ETIMEDOUT' })]))), 'ETIMEDOUT');
  assert.match(explain(new DOMException('x', 'TimeoutError')), /timed out/);
  assert.match(explain(Object.assign(new Error('x'), { status: 429 })), /limiting/);
  assert.equal(explain(new Error('Not a zip file')), 'Not a zip file');
  let n = 0; const items = Array(50).fill(0);
  await assert.rejects(pool(items, 4, async () => { n++; throw new Error('down'); }), /down/); assert.ok(n <= 8);
  assert.deepEqual(await pool([1, 2, 3, 4, 5], 1, async (x) => { if (x === 2) throw new Error('one'); return x; }), [1, null, 3, 4, 5]);
});

// A hosted copy: NSE and Yahoo's session refuse it, and its database string is pasted by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as feeds from '../lib/feeds.js';
import { quotes, plain, toPlainQuote } from '../lib/provider.js';
import { openStore, cleanUrl, badUrl, whyNot } from '../lib/store.js';

const ms = (date) => Date.parse(`${date}T23:59:59+05:30`);
const option = (symbol, date, strike, type, lot) => ({ segment: 'NSE_FO', name: symbol, expiry: ms(date), instrument_type: type, underlying_symbol: symbol, instrument_key: `NSE_FO|${symbol}${strike}${type}`, lot_size: lot, strike_price: strike });
const LIST = [{ segment: 'NSE_EQ', name: 'A share', instrument_type: 'EQ' }, option('NIFTY', '2099-01-12', 100, 'CE', 65), { segment: 'NSE_EQ', name: 'B' }, option('NIFTY', '2099-01-05', 100, 'PE', 65), option('RELIANCE', '2099-01-05', 9, 'CE', 500), { ...option('BANKNIFTY', '2099-01-27', 0, 'FUT', 30) }, option('BANKNIFTY', '2099-01-27', 500, 'CE', 30), { segment: 'NSE_EQ', name: 'last' }];
const leg = (oi, prevOi, extra = {}) => ({ marketData: { ltp: 5, bidPrice: 4.9, askPrice: 5.1, volume: 6500, oi, prevOi, ...extra }, analytics: { iv: 12 } });
const CHAIN = { data: { strategyChainData: { lastUpdated: 0, strikeMap: { '150.0': { callOptionData: leg(650, 1300), putOptionData: leg(0, 0, { ltp: 0, bidPrice: 0 }) }, '100.0': { callOptionData: leg(1300, 650) } } }, optionChainExtendedData: { assetLtpc: { ltp: 120, ltt: 1000 } } } };
const HOLIDAYS = { data: [{ date: '2099-01-26', holiday_type: 'TRADING_HOLIDAY', closed_exchanges: ['NSE', 'BSE'] }, { date: '2099-02-01', holiday_type: 'SPECIAL_TIMING', closed_exchanges: ['CDS'] }, { date: '2099-11-08', holiday_type: 'SPECIAL_TIMING', closed_exchanges: [], open_exchanges: [{ exchange: 'NSE', start_time: Date.parse('2099-11-08T14:20:00+05:30') }] }, { date: '2099-03-01', holiday_type: 'TRADING_HOLIDAY', closed_exchanges: ['MCX'] }] };
const meta = (symbol) => ({ symbol, longName: `${symbol} Ltd`, instrumentType: 'EQUITY', fullExchangeName: 'NSE', regularMarketPrice: 98, fulldayChange: -2, chartPreviousClose: 90, regularMarketTime: 50, regularMarketVolume: 7, currentTradingPeriod: { regular: { start: 10, end: 100 } } });

test('where NSE refuses, Upstox gives the option data, and NSE is not asked again for a while', async (t) => {
  const asked = [], real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (u) => {
    const url = String(u); asked.push(new URL(url).host);
    if (/nseindia/.test(url)) return new Response('no', { status: 403 });
    if (/assets\.upstox/.test(url)) return new Response(gzipSync(JSON.stringify(LIST)));
    return Response.json(/holidays/.test(url) ? HOLIDAYS : CHAIN);
  };
  assert.deepEqual(await feeds.holidays(), ['2099-01-26', '2099-11-08']);
  assert.equal(feeds.nseShut(), false); // one refusal can be chance
  assert.deepEqual(await feeds.expiries('NIFTY'), ['2099-01-05', '2099-01-12']);
  assert.deepEqual(await feeds.lotSizes(), { NIFTY: 65, BANKNIFTY: 30 });
  const c = await feeds.chain('NIFTY', '2099-01-05');
  assert.deepEqual(c.rows.map((r) => r.strike), [100, 150]);
  assert.deepEqual([c.spot, c.time, c.rows[0].CE], [120, 1000, { oi: 20, doi: 10, bid: 4.9, ask: 5.1, last: 5, volume: 100, iv: 12 }]); // in lots, as NSE counts
  assert.deepEqual([c.rows[1].PE.last, c.rows[1].PE.bid, c.rows[0].PE], [null, null, undefined]);
  assert.equal(feeds.nseShut(), true);
  await assert.rejects(feeds.fiiDii(), (e) => e.refused === true);
  assert.equal(asked.filter((h) => h === 'www.nseindia.com').length, 2);
  assert.equal(asked.filter((h) => h === 'assets.upstox.com').length, 1); // the large list is kept
  await assert.rejects(feeds.expiries('SENSEX'));
});
test('the index options are read out of the full list without the rest', () => {
  const want = LIST.filter((x) => ['NIFTY', 'BANKNIFTY'].includes(x.underlying_symbol) && x.instrument_type !== 'FUT');
  assert.deepEqual(feeds.indexOptions(Buffer.from(JSON.stringify(LIST))), want);
  assert.deepEqual(feeds.indexOptions(Buffer.from(JSON.stringify(LIST, null, 1).replaceAll('": "', '":"'))), want);
  assert.deepEqual(feeds.indexOptions(Buffer.from('[]')), []);
});
test('where Yahoo opens no session, prices come from its plain page', async (t) => {
  const real = globalThis.fetch, asked = []; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (u) => {
    const url = new URL(u); asked.push(url.pathname);
    if (!/spark/.test(url.pathname)) return new Response('no', { status: 429 });
    const list = url.searchParams.get('symbols').split(','); assert.ok(list.length <= 20);
    return list.includes('S25.NS') ? new Response('', { status: 500 }) : Response.json({ spark: { result: list.map((s) => ({ symbol: s, response: [{ meta: meta(s) }] })) } });
  };
  const got = await quotes(Array.from({ length: 45 }, (_, i) => `S${i}.NS`));
  assert.equal(got.length, 25); // one group that fails does not stop the others
  assert.equal(plain(), true);
  asked.length = 0; await quotes(['S1.NS']); assert.deepEqual(asked, ['/v7/finance/spark']);
  await assert.rejects(quotes(['S25.NS']));
});
test('a plain price has the right change, and says whether the market is open', () => {
  const q = toPlainQuote(meta('X.NS'), 50_000);
  assert.deepEqual([q.price, q.change, q.changePct, q.prevClose, q.open, q.marketState, q.delayMin, q.name], [98, -2, -2, 100, null, 'REGULAR', 15, 'X.NS Ltd']);
  assert.equal(toPlainQuote(meta('X.NS'), 100_000).marketState, 'CLOSED');
});

test('a database string is understood however it was pasted', () => {
  const url = 'postgresql://u:p@ep-x.neon.tech/db?sslmode=require&channel_binding=require';
  for (const s of [url, ` ${url}\n`, `psql '${url}'`, `"${url}"`, `DATABASE_URL=${url}`, `psql \u2018${url}\u2019`]) assert.equal(cleanUrl(s), url);
  assert.equal(cleanUrl(undefined), ''); assert.equal(cleanUrl('  '), '');
  assert.equal(badUrl(url), null);
  for (const s of ["postgresql://postgres.abc:12'x@aws.pooler.supabase.com:5432/postgres", 'postgresql://u:p@/db?host=/cloudsql/x']) { assert.equal(cleanUrl(s), s); assert.equal(badUrl(s), null); }
  for (const s of ['ep-x.neon.tech', 'https://x.supabase.co', 'postgresql://u:[YOUR-PASSWORD]@h.com/db', 'postgresql://u:se/cret@h.com/db']) assert.ok(badUrl(s) && !badUrl(s).includes('cret'), s);
  const gone = Object.assign(new Error('getaddrinfo ENOTFOUND secret'), { code: 'ENOTFOUND' });
  assert.match(whyNot(gone, 'postgresql://postgres:p@db.abc.supabase.co:5432/postgres'), /Session pooler/);
  assert.match(whyNot(gone, url), /does not exist/); assert.doesNotMatch(whyNot(gone, url), /secret/);
  assert.match(whyNot(Object.assign(new Error('x'), { code: '28P01' }), url), /password/);
});
test('an unusable string is reported and nothing is saved', async () => {
  const log = console.error; console.error = () => {};
  const s = await openStore('my database'); console.error = log;
  assert.equal(s.broken, true); assert.match(s.error, /must start with postgresql/); assert.equal(s.place, 'database');
});
test('trades in the file go into a database whose account has none, but not over a restarted one', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hosted-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = pathToFileURL(join(dir, 'state.json')); await writeFile(file, JSON.stringify({ paper: { positions: [{ id: 1 }], closed: [] } }));
  const open = async (row) => { const box = { row }, db = { query: async (q, v) => (q.startsWith('select') ? { rows: box.row ? [{ value: box.row }] : [] } : (v && (box.row = JSON.parse(v[0])), { rows: [] })) }; box.store = await openStore('postgres://x', file, db); return box; };
  const blank = { positions: [], closed: [], cash: 5 };
  for (const row of [null, { paper: blank }]) { const b = await open(row); assert.equal(b.store.get('paper').positions.length, 1); assert.equal(b.row.paper.positions.length, 1); } // saved at once
  assert.equal((await open({ paper: { ...blank, restarted: 1 } })).store.get('paper').positions.length, 0);
  assert.equal((await open({ paper: { ...blank, log: [{ text: 'Account restarted' }] } })).store.get('paper').positions.length, 0); // restarted by an older version
  assert.equal((await open({ paper: { ...blank, closed: [{ id: 9 }] } })).store.get('paper').closed[0].id, 9);
  await writeFile(file, '{bad'); const b = await open({ paper: blank }); assert.equal(b.store.broken, false); assert.equal(b.store.get('paper').cash, 5);
});
test('a copy without trades does not save over trades that another copy put there', async () => {
  let row = null, seen = ''; const log = console.error; console.error = () => {};
  const db = { query: async (q, v) => { if (q.startsWith('select')) return { rows: row ? [{ value: row }] : [] }; if (!v) return { rows: [] }; seen = q; if (/jsonb_path_exists/.test(q) && row?.paper.closed.length) return { rowCount: 0 }; row = JSON.parse(v[0]); return { rowCount: 1 }; } };
  const none = new URL('file:///nothing/here.json'), a = await openStore('postgres://x', none, db); await a.set('paper', { positions: [], closed: [] });
  row = { paper: { positions: [], closed: [{ id: 1 }] } };
  await a.set('paper', { positions: [], closed: [], n: 2 }); console.error = log;
  assert.equal(a.broken, true); assert.equal(row.paper.closed.length, 1);
  assert.equal(await a.connect(), true); assert.equal(a.get('paper').closed.length, 1);
  await a.set('paper', { positions: [], closed: [], restarted: 5 }); assert.doesNotMatch(seen, /jsonb_path_exists/); assert.equal(row.paper.restarted, 5);
});

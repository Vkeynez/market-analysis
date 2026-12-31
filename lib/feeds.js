// Prices and reports for the trading calls. Everything here is public and needs
// no login: Upstox for 5-minute prices, NSE for the option chain and reports.
// NSE refuses some networks, such as cloud servers. There Upstox gives the option
// chain, expiry dates, lot sizes and holidays too; the daily reports have no other source.
import { gunzip, inflateRawSync } from 'node:zlib';
import { promisify } from 'node:util';
import { gently, atOnce } from './gently.js';

const NSE = { 'User-Agent': 'market-analysis/0.1' };
const ARCHIVE = 'https://nsearchives.nseindia.com/content';
export const INDEX = {
  NIFTY: { key: 'NSE_INDEX|Nifty 50', name: 'NIFTY 50', step: 50, lot: 65, monthly: false, ivScale: 1 },
  BANKNIFTY: { key: 'NSE_INDEX|Nifty Bank', name: 'BANK NIFTY', step: 100, lot: 30, monthly: true, ivScale: 1.15 },
};

// Other indices with options, used on their expiry days only.
export const EXPIRY_ONLY = {
  SENSEX: { key: 'BSE_INDEX|SENSEX', name: 'SENSEX', step: 100, lot: 20 },
  FINNIFTY: { key: 'NSE_INDEX|Nifty Fin Service', name: 'FIN NIFTY', step: 50, lot: 60 },
  MIDCPNIFTY: { key: 'NSE_INDEX|NIFTY MID SELECT', name: 'MIDCAP NIFTY', step: 25, lot: 120 },
};

async function get(url, headers = {}, as = 'json') {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw Object.assign(new Error(`${new URL(url).host} returned ${res.status}`), { status: res.status });
  return as === 'buffer' ? Buffer.from(await res.arrayBuffer()) : res[as]();
}

// A part of NSE that refuses twice in a row is left alone for 15 minutes, one that
// does not answer twice in a row for two. A single failure can be chance.
const shut = new Map(); // host -> { until, error, times }
async function nse(url, as) {
  const { host } = new URL(url), was = shut.get(host);
  if (was && Date.now() < was.until) throw was.error;
  try { const r = await get(url, NSE, as); shut.delete(host); return r; }
  catch (e) {
    if ([401, 403].includes(e.status)) e.refused = true;
    if (e.refused || !e.status) { const times = (shut.get(host)?.times ?? 0) + 1; shut.set(host, { times, error: e, until: times < 2 ? 0 : Date.now() + (e.refused ? 15 : 2) * 60_000 }); }
    throw e;
  }
}
// Whether NSE is being left alone at the moment.
export const nseShut = () => Date.now() < (shut.get('www.nseindia.com')?.until ?? 0);
const either = async (first, second) => { try { return await first(); } catch { return second(); } };

// Runs jobs a few at a time. Failed ones give null so one share cannot stop the rest.
// If the first ones all fail, the source is down and the rest are not tried.
export async function pool(items, size, job) {
  const out = Array(items.length).fill(null); let next = 0, failed = 0, done = 0, error;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length && !(failed >= size && failed === done)) { const i = next++; try { out[i] = await job(items[i], i); } catch (e) { failed++; error = e; } done++; }
  }));
  if (failed > items.length / 2 || (failed && failed === done)) throw error;
  return out;
}

// Upstox limits requests per second and per half hour, so they are spaced out.
let slot = 0;
async function upstox(path) {
  const wait = Math.max(0, slot - Date.now()); slot = Math.max(slot, Date.now()) + 60;
  if (wait) await new Promise((r) => setTimeout(r, wait));
  for (let attempt = 0; ; attempt++) {
    try { return (await get(`https://api.upstox.com/v3/historical-candle/${path}`)).data.candles; }
    catch (e) { if (attempt >= 2 || (e.status && e.status !== 429 && e.status < 500)) throw e; await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); }
  }
}
export const today5 = (key) => upstox(`intraday/${encodeURIComponent(key)}/minutes/5`);
// At most one month of 5-minute bars per request; dates are YYYY-MM-DD.
export const past5 = (key, from, to) => upstox(`${encodeURIComponent(key)}/minutes/5/${to}/${from}`);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const isoDate = (d) => { const [day, m, y] = d.split('-'); return `${y}-${String(MONTHS.indexOf(m) + 1).padStart(2, '0')}-${day.padStart(2, '0')}`; };
const nseDate = (iso) => { const [y, m, d] = iso.split('-'); return `${d}-${MONTHS[m - 1]}-${y}`; };

export const holidays = () => either(async () => ((await nse('https://www.nseindia.com/api/holiday-master?type=trading')).CM ?? []).map((h) => isoDate(h.tradingDate)),
  async () => parseHolidays(await get('https://api.upstox.com/v2/market/holidays')));
// The short evening session at Diwali has no closed exchange; NSE's own list calls that day a holiday.
const evening = (h) => h.holiday_type === 'SPECIAL_TIMING' && (h.open_exchanges ?? []).some((x) => x.exchange === 'NSE' && new Date(x.start_time + 19800_000).getUTCHours() >= 12);
export const parseHolidays = (j) => j.data.filter((h) => (h.holiday_type === 'TRADING_HOLIDAY' && h.closed_exchanges.includes('NSE')) || evening(h)).map((h) => h.date);
// NIFTY futures traded at GIFT City for about 21 hours a day. NSE sends blanks when it has none.
export async function giftNifty() {
  const g = (await nse('https://www.nseindia.com/api/marketStatus')).giftnifty;
  if (!(Number(g?.LASTPRICE) > 0)) return null;
  const m = /^(\d+-\w+-\d+) (\d+:\d+)/.exec(g.TIMESTMP ?? '');
  return { price: Number(g.LASTPRICE), change: Number(g.DAYCHANGE), changePct: Number(g.PERCHANGE), time: m ? Date.parse(`${isoDate(m[1])}T${m[2].padStart(5, '0')}:00+05:30`) / 1000 : null };
}
export const expiries = (symbol) => either(async () => (await nse(`https://www.nseindia.com/api/option-chain-contract-info?symbol=${symbol}`)).expiryDates.map(isoDate).sort(),
  async () => { const list = expiryDates(await contracts('NSE'), symbol); if (!list.length) throw new Error(`No expiry dates for ${symbol}.`); return list; });
export const chain = (symbol, expiry) => either(async () => parseChain(await nse(`https://www.nseindia.com/api/option-chain-v3?type=Indices&symbol=${symbol}&expiry=${nseDate(expiry)}`), symbol, expiry), () => upstoxChain(symbol, expiry));
async function upstoxChain(symbol, expiry) {
  const { key } = INDEX[symbol] ?? EXPIRY_ONLY[symbol], lot = lotOf(await contracts('NSE'), symbol, expiry);
  if (!lot) throw new Error(`No lot size for ${symbol}.`);
  return parseUpstoxChain(await get(`https://service.upstox.com/option-analytics-tool/open/v1/strategy-chains?${new URLSearchParams({ assetKey: key, strategyChainType: 'PC_CHAIN', expiry: expiry.split('-').reverse().join('-') })}`), symbol, expiry, lot);
}
// Upstox counts single units and NSE counts lots, so the units are turned into lots.
export function parseUpstoxChain(j, symbol, expiry, lot) {
  // Its `lastUpdated` can jump back by hours while the prices are new, so the time of the index price is used.
  const { ltp: spot, ltt: time } = j.data?.optionChainExtendedData?.assetLtpc ?? {}, rows = Object.entries(j.data?.strategyChainData?.strikeMap ?? {});
  if (!rows.length || !(spot > 0) || !(time > 0)) throw new Error(`Upstox sent no option prices for ${symbol}.`);
  const side = (o) => { const q = o?.marketData; return q && { oi: Math.round(q.oi / lot), doi: Math.round((q.oi - q.prevOi) / lot), bid: q.bidPrice || null, ask: q.askPrice || null, last: q.ltp || null, volume: Math.round(q.volume / lot), iv: o.analytics?.iv || null }; };
  return { symbol, expiry, time, spot, from: 'Upstox', rows: rows.map(([k, r]) => ({ strike: Number(k), CE: side(r.callOptionData), PE: side(r.putOptionData) })).sort((a, b) => a.strike - b.strike) };
}
export function parseChain(j, symbol, expiry) {
  const side = (q) => q && { oi: q.openInterest, doi: q.changeinOpenInterest, bid: q.buyPrice1 || null, ask: q.sellPrice1 || null, last: q.lastPrice || null, volume: q.totalTradedVolume, iv: q.impliedVolatility || null };
  const [date, time] = j.records.timestamp.split(' ');
  return { symbol, expiry, time: Date.parse(`${isoDate(date)}T${time}+05:30`), spot: j.records.underlyingValue, rows: j.records.data.map((r) => ({ strike: r.strikePrice, CE: side(r.CE), PE: side(r.PE) })).sort((a, b) => a.strike - b.strike) };
}

// SENSEX options come from Upstox: its public contract list, then each option's
// one-minute prices. That gives the last trade, not what buyers and sellers ask.
export async function sensexOptions(date) { return parseSensex(await contracts('BSE'), date); }
// The same list for the NSE indices: Map(symbol -> { expiry, lot, keys }).
export async function nseOptions(date, symbols) { const list = await contracts('NSE'); return new Map(symbols.map((s) => [s, parseContracts(list, s, date)])); }
// The list is large and changes once a day, so only the index options are kept, for some hours.
const lists = new Map();
function contracts(exchange) {
  const had = lists.get(exchange);
  if (had && Date.now() < had.until) return had.list;
  const list = get(`https://assets.upstox.com/market-quote/instruments/exchange/${exchange}.json.gz`, {}, 'buffer').then((b) => promisify(gunzip)(b)).then((b) => gently(readOptions(b)));
  lists.set(exchange, { list, until: Date.now() + 4 * 3600_000 });
  // If a new list does not come, the one from before is used for some minutes more.
  return list.catch((e) => {
    if (lists.get(exchange)?.list === list) { if (had && Date.now() - had.until < 12 * 3600_000) lists.set(exchange, { list: had.list, until: Date.now() + 5 * 60_000 }); else lists.delete(exchange); }
    if (had && Date.now() - had.until < 12 * 3600_000) return had.list;
    throw e;
  });
}
// Reads only the index options out of the file: as a whole it takes 80 MB more memory.
export const indexOptions = (buf) => atOnce(readOptions(buf));
function* readOptions(buf) {
  const want = new Set([...Object.keys(INDEX), ...Object.keys(EXPIRY_ONLY)]), mark = '"underlying_symbol":"', out = []; let n = 0;
  for (let from = buf.indexOf('{'); from >= 0;) {
    const end = buf.indexOf('}', from), at = buf.indexOf(mark, from);
    if (end < 0 || at < 0) break;
    if (at < end) { const start = at + mark.length; if (want.has(buf.toString('latin1', start, buf.indexOf('"', start)))) out.push(JSON.parse(buf.toString('utf8', from, end + 1))); }
    from = buf.indexOf('{', at < end ? end : buf.lastIndexOf('{', at));
    if (++n % 500 === 0) yield;
  }
  return out.filter((x) => ['CE', 'PE'].includes(x.instrument_type));
}
const dayOf = (ms) => new Date(ms + 19800_000).toISOString().slice(0, 10);
export const expiryDates = (list, symbol) => [...new Set(list.filter((x) => x.underlying_symbol === symbol).map((x) => dayOf(x.expiry)))].sort();
const lotOf = (list, symbol, expiry) => list.find((x) => x.underlying_symbol === symbol && (!expiry || dayOf(x.expiry) === expiry))?.lot_size;
export const parseSensex = (list, date) => parseContracts(list, 'SENSEX', date);
export function parseContracts(list, symbol, date) {
  const day = dayOf, all = list.filter((x) => x.underlying_symbol === symbol && ['CE', 'PE'].includes(x.instrument_type) && day(x.expiry) >= date);
  const expiry = all.map((x) => day(x.expiry)).sort()[0], near = all.filter((x) => day(x.expiry) === expiry);
  return { expiry, lot: near[0]?.lot_size, keys: new Map(near.map((x) => [`${x.strike_price}${x.instrument_type}`, x.instrument_key])) };
}
// Today's one-minute prices, oldest first: [time, open, high, low, close, volume, open interest].
export const minutes = async (key) => (await upstox(`intraday/${encodeURIComponent(key)}/minutes/1`)).sort((a, b) => (a[0] < b[0] ? -1 : 1));
const EST_GAP = 0.01; // assumed gap on each side of the last trade
export async function sensexChain({ expiry, keys }, spot, strikes, now = Date.now()) {
  const atm = Math.round(spot / 100) * 100;
  // Options deep in the money are never bought here, so a full chain leaves them out.
  const useful = (k, t) => strikes.length < 3 || (t === 'CE' ? k >= atm - 100 : k <= atm + 100);
  const want = strikes.flatMap((k) => ['CE', 'PE'].filter((t) => keys.has(k + t) && useful(k, t)).map((t) => ({ k, t })));
  const got = await pool(want, 6, (x) => minutes(keys.get(x.k + x.t))), rows = new Map(), bars = new Map();
  let time = 0;
  want.forEach(({ k, t }, i) => {
    const c = got[i]?.at(-1);
    if (!c) return;
    bars.set(k + t, got[i]);
    const at = Math.min(now, Date.parse(c[0]) + 60_000), last = c[4], gap = Math.max(0.05, last * EST_GAP);
    if (now - at > 3 * 60_000) return; // has not traded lately
    time = Math.max(time, at);
    rows.set(k, { ...rows.get(k), strike: k, [t]: { last, bid: Math.max(0.05, last - gap), ask: last + gap, oi: c[6], estimated: true, time: at } });
  });
  return { symbol: 'SENSEX', expiry, time, spot, bars, rows: [...rows.values()].sort((a, b) => a.strike - b.strike) };
}

export const lotSizes = () => either(nseLots, async () => {
  const list = await contracts('NSE'), today = dayOf(Date.now()), out = {};
  for (const s of [...Object.keys(INDEX), ...Object.keys(EXPIRY_ONLY)]) { const next = expiryDates(list, s).find((d) => d >= today), n = next && lotOf(list, s, next); if (n) out[s] = n; }
  if (!out.NIFTY) throw new Error('No lot sizes.');
  return out;
});
async function nseLots() {
  const text = await nse(`${ARCHIVE}/fo/fo_mktlots.csv`, 'text');
  const rows = text.split('\n').map((l) => l.split(',').map((x) => x.trim())), out = {};
  for (const s of [...Object.keys(INDEX), ...Object.keys(EXPIRY_ONLY)]) { const n = Number(rows.find((r) => r[1] === s)?.slice(2).find((x) => Number(x) > 0)); if (n) out[s] = n; }
  return out;
}

export async function fiiDii() {
  const rows = await nse('https://www.nseindia.com/api/fiidiiTradeReact');
  const net = (k) => Number(rows.find((r) => r.category.startsWith(k))?.netValue);
  return { date: isoDate(rows[0].date), fii: net('FII'), dii: net('DII') };
}
const compact = (iso) => { const [y, m, d] = iso.split('-'); return { dmy: d + m + y, ymd: y + m + d }; };

// Who holds index futures: share of each group's contracts that are long.
export async function participants(date) {
  const text = await nse(`${ARCHIVE}/nsccl/fao_participant_oi_${compact(date).dmy}.csv`, 'text');
  const rows = text.split('\n').map((l) => l.split(',').map((x) => x.trim()));
  const long = (k) => { const r = rows.find((x) => x[0] === k); return r ? Number(r[1]) / (Number(r[1]) + Number(r[2])) : null; };
  return { date, fii: long('FII'), client: long('Client'), pro: long('Pro') };
}

// First file inside a zip archive, as text.
export function unzipFirst(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0) throw new Error('Not a zip file');
  const at = buf.readUInt32LE(end + 16), size = buf.readUInt32LE(at + 20), local = buf.readUInt32LE(at + 42), method = buf.readUInt16LE(at + 10);
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), data = buf.subarray(start, start + size);
  return (method ? inflateRawSync(data, { maxOutputLength: 200e6 }) : data).toString('utf8');
}
// Price and open interest in share futures over one day.
export async function buildUp(date) {
  return parseBuildUp(unzipFirst(await nse(`${ARCHIVE}/fo/BhavCopy_NSE_FO_0_0_0_${compact(date).ymd}_F_0000.csv.zip`, 'buffer')), date);
}
export function parseBuildUp(csv, date) {
  const lines = csv.split('\n'), head = lines[0].trim().split(','), at = (k) => head.indexOf(k);
  const [type, sym, exp, close, prev, oi, doi] = ['FinInstrmTp', 'TckrSymb', 'XpryDt', 'ClsPric', 'PrvsClsgPric', 'OpnIntrst', 'ChngInOpnIntrst'].map(at), by = new Map();
  for (const l of lines) {
    const c = l.split(',');
    if (c[type] !== 'STF') continue;
    const x = by.get(c[sym]) ?? { symbol: c[sym], exp: '9', oi: 0, doi: 0 };
    x.oi += Number(c[oi]); x.doi += Number(c[doi]);
    if (c[exp] < x.exp) { x.exp = c[exp]; x.price = Number(c[close]) / Number(c[prev]) - 1; }
    by.set(c[sym], x);
  }
  const all = [...by.values()].map((x) => ({ symbol: x.symbol, price: x.price, oi: x.doi / (x.oi - x.doi) })).filter((x) => Math.abs(x.price) < 0.3 && Number.isFinite(x.oi)); // a bigger move is a split or bonus
  const pick = (p, o) => all.filter((x) => x.price * p > 0.01 && x.oi * o > 0.03).sort((a, b) => Math.abs(b.oi) - Math.abs(a.oi)).slice(0, 5);
  return { date, longBuild: pick(1, 1), shortBuild: pick(-1, 1), shortCover: pick(1, -1), longUnwind: pick(-1, -1) };
}

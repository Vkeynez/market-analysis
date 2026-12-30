// Market data source. Everything the app knows about Yahoo Finance is in this
// file: to use a broker feed, export the same functions from another module.
//
// Yahoo's NSE/BSE prices are delayed (each quote reports by how many minutes).
import { readFile } from 'node:fs/promises';

const BASE = 'https://query1.finance.yahoo.com';
const HEADERS = { 'User-Agent': 'Mozilla/5.0' };
const TIMEOUT_MS = 12_000;

export const INDICES = [
  ['^NSEI', 'NIFTY 50'], ['^BSESN', 'SENSEX'], ['^NSEBANK', 'BANK NIFTY'],
  ['^INDIAVIX', 'India VIX'], ['INR=X', 'USD/INR'], ['BZ=F', 'Brent crude ($)'],
].map(([symbol, name]) => ({ symbol, name }));

export const SECTORS = [
  ['^CNXIT', 'IT'], ['^CNXAUTO', 'Auto'], ['^CNXPHARMA', 'Pharma'], ['^CNXFMCG', 'FMCG'],
  ['^CNXMETAL', 'Metal'], ['^CNXENERGY', 'Energy'], ['^CNXREALTY', 'Realty'],
  ['^CNXPSUBANK', 'PSU banks'], ['NIFTY_PVT_BANK.NS', 'Private banks'],
  ['NIFTY_CONSR_DURBL.NS', 'Consumer durables'], ['^CNXMEDIA', 'Media'],
  ['NIFTY_MIDCAP_100.NS', 'Midcap 100'], ['^CNXSC', 'Smallcap 100'],
].map(([symbol, name]) => ({ symbol, name }));

// Markets outside India. The first groups trade day and night.
const world = (list) => list.map(([symbol, name]) => ({ symbol, name }));
export const WORLD = [
  { name: 'Crypto', hours: 'Open 24 hours, every day of the week', items: world([['BTC-USD', 'Bitcoin'], ['ETH-USD', 'Ethereum'], ['SOL-USD', 'Solana'], ['XRP-USD', 'XRP']]) },
  { name: 'Index futures', hours: 'Open about 23 hours a day, Monday to Friday', items: world([['ES=F', 'S&P 500 futures'], ['NQ=F', 'Nasdaq 100 futures'], ['YM=F', 'Dow Jones futures'], ['NIY=F', 'Nikkei 225 futures']]) },
  { name: 'Metals and energy', hours: 'Open about 23 hours a day, Monday to Friday', items: world([['GC=F', 'Gold'], ['SI=F', 'Silver'], ['HG=F', 'Copper'], ['CL=F', 'Crude oil (WTI)'], ['BZ=F', 'Brent crude'], ['NG=F', 'Natural gas']]) },
  { name: 'Currencies', hours: 'Open 24 hours, Monday to Friday. The rupee trades mostly in Indian hours', items: world([['EURUSD=X', 'EUR/USD'], ['GBPUSD=X', 'GBP/USD'], ['JPY=X', 'USD/JPY'], ['INR=X', 'USD/INR'], ['DX-Y.NYB', 'US Dollar Index']]) },
  { name: 'World stock markets', hours: 'Each opens only for its own trading day', items: world([['^GSPC', 'S&P 500, New York'], ['^IXIC', 'Nasdaq, New York'], ['^DJI', 'Dow Jones, New York'], ['^FTSE', 'FTSE 100, London'], ['^GDAXI', 'DAX, Frankfurt'], ['^N225', 'Nikkei 225, Tokyo'], ['^HSI', 'Hang Seng, Hong Kong'], ['000001.SS', 'Shanghai Composite'], ['^KS11', 'KOSPI, Seoul'], ['^AXJO', 'ASX 200, Sydney'], ['^STI', 'Straits Times, Singapore']]) },
];
export const WORLD_STRIP = world([['BTC-USD', 'Bitcoin'], ['ES=F', 'S&P 500 futures'], ['NQ=F', 'Nasdaq futures'], ['GC=F', 'Gold'], ['BZ=F', 'Brent crude'], ['INR=X', 'USD/INR']]);

// Range shown on the page -> what to request. Daily views load two years so the
// 200-day average is complete across the visible part.
const RANGES = {
  '1d': ['1d', '2m'], '5d': ['5d', '15m'], '1mo': ['1mo', '60m'],
  daily: ['2y', '1d'], '5y': ['5y', '1wk'], '10y': ['10y', '1mo'],
};
export const isRange = (r) => Object.hasOwn(RANGES, r);

export class UpstreamError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function getJson(path, params, headers = HEADERS) {
  const res = await fetch(`${BASE}${path}?${new URLSearchParams(params)}`, {
    headers, signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new UpstreamError(res.status, `Yahoo returned ${res.status}`);
  return res.json();
}

// Quotes and fundamentals need a cookie and a matching token.
let session;
async function openSession() {
  const res = await fetch('https://fc.yahoo.com', { headers: HEADERS, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const headers = { ...HEADERS, cookie };
  const token = await fetch(`${BASE}/v1/test/getcrumb`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!token.ok) throw new UpstreamError(token.status, `Yahoo session returned ${token.status}`);
  return { headers, crumb: await token.text() };
}

async function getWithSession(path, params) {
  for (let attempt = 0; ; attempt++) {
    session ??= openSession().catch((e) => { session = undefined; throw e; });
    const used = session;
    const { headers, crumb } = await used;
    try {
      return await getJson(path, { ...params, crumb }, headers);
    } catch (e) {
      if (attempt || ![401, 403].includes(e.status)) throw e;
      if (session === used) session = undefined;
    }
  }
}

export function toQuote(q) {
  const price = q.regularMarketPrice ?? null;
  const change = q.regularMarketChange ?? null;
  return {
    symbol: q.symbol,
    name: q.longName || q.shortName || q.symbol,
    type: q.quoteType,
    exchange: q.fullExchangeName,
    price,
    change,
    changePct: q.regularMarketChangePercent ?? null,
    // regularMarketPreviousClose can be a day old for Indian indices, while the
    // change is right, so the previous close is worked out from the change.
    prevClose: price != null && change != null ? price - change : null,
    open: q.regularMarketOpen ?? null,
    high: q.regularMarketDayHigh ?? null,
    low: q.regularMarketDayLow ?? null,
    volume: q.regularMarketVolume || null,
    avgVolume: q.averageDailyVolume3Month || null,
    high52: q.fiftyTwoWeekHigh ?? null,
    low52: q.fiftyTwoWeekLow ?? null,
    avg50: q.fiftyDayAverage ?? null,
    avg200: q.twoHundredDayAverage ?? null,
    pe: q.trailingPE ?? null,
    marketCap: q.marketCap ?? null,
    dividendYield: q.dividendYield ?? null,
    time: q.regularMarketTime ?? null,
    delayMin: q.exchangeDataDelayedBy ?? null,
    marketState: q.marketState ?? null,
  };
}

const batches = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
let plainUntil = 0;
// Whether Yahoo is giving only its plain prices at the moment.
export const plain = () => Date.now() < plainUntil;
export async function quotes(symbols) {
  if (plain()) return plainQuotes(symbols);
  try {
    const out = await Promise.all(batches(symbols, 100).map((b) => getWithSession('/v7/finance/quote', { symbols: b.join(',') })));
    return out.flatMap((r) => r.quoteResponse?.result ?? []).map(toQuote);
  } catch (e) {
    // Yahoo opens no session for some networks, such as cloud servers. The prices
    // are also on a page without one, with fewer figures.
    const list = await plainQuotes(symbols).catch(() => { throw e; });
    plainUntil = Date.now() + (e.status ? 15 : 1) * 60_000;
    return list;
  }
}
async function plainQuotes(symbols) {
  const got = await Promise.allSettled(batches(symbols, 20).map((b) => getJson('/v7/finance/spark', { symbols: b.join(','), range: '1d', interval: '1d' })));
  const list = got.flatMap((r) => r.value?.spark?.result ?? []).flatMap((r) => (r.response?.[0]?.meta ? [toPlainQuote(r.response[0].meta)] : []));
  if (symbols.length && !list.length) throw got.find((r) => r.reason)?.reason ?? new UpstreamError(502, 'Yahoo sent no prices');
  return list;
}
const LATE = { '^GSPC': 0, '^IXIC': 0, '^DJI': 0, '^N225': 20, '^KS11': 20, '^AXJO': 20, '^STI': 10, 'DX-Y.NYB': 10 }; // minutes, as Yahoo's full quotes say
// The day's opening price, averages and company figures are not on that page.
export function toPlainQuote(m, now = Date.now()) {
  const price = m.regularMarketPrice ?? null, change = m.fulldayChange ?? (price != null && m.chartPreviousClose ? price - m.chartPreviousClose : null), hours = m.currentTradingPeriod?.regular, before = price != null && change != null ? price - change : null;
  return {
    ...toQuote({
      symbol: m.symbol, longName: m.longName, shortName: m.shortName, quoteType: m.instrumentType, fullExchangeName: m.fullExchangeName, regularMarketPrice: m.regularMarketPrice, regularMarketTime: m.regularMarketTime,
      regularMarketDayHigh: m.regularMarketDayHigh, regularMarketDayLow: m.regularMarketDayLow, regularMarketVolume: m.regularMarketVolume, fiftyTwoWeekHigh: m.fiftyTwoWeekHigh, fiftyTwoWeekLow: m.fiftyTwoWeekLow,
      exchangeDataDelayedBy: LATE[m.symbol] ?? (['EQUITY', 'INDEX'].includes(m.instrumentType) ? 15 : m.instrumentType === 'FUTURE' ? 10 : 0),
      marketState: hours && now / 1000 >= hours.start && now / 1000 < hours.end ? 'REGULAR' : 'CLOSED',
    }), change, changePct: before ? (change / before) * 100 : null, prevClose: before,
  };
}
// The opening price of the latest day. It is taken from the daily bar: the first
// bar of the day's chart starts at another price than the official one.
export async function openOf(symbol) {
  const json = await getJson(`/v8/finance/chart/${encodeURIComponent(symbol)}`, { range: '1d', interval: '1d' }), result = json.chart?.result?.[0], bar = result && toCandles(result).at(-1);
  return bar ? { open: bar.open, date: new Date((bar.time + 19800) * 1000).toISOString().slice(0, 10) } : null;
}

export function toCandles(result) {
  const q = result.indicators?.quote?.[0] ?? {};
  return (result.timestamp ?? []).flatMap((time, i) => {
    const [open, high, low, close] = [q.open?.[i], q.high?.[i], q.low?.[i], q.close?.[i]];
    // Yahoo leaves holes for missing bars; skip them rather than fill them in.
    if ([open, high, low, close].some((v) => v == null)) return [];
    return [{ time, open, high, low, close, volume: q.volume?.[i] ?? 0 }];
  });
}

// Weekly and monthly charts end with an extra bar for the latest day, which the
// current week or month already includes. Bars that start a period are at 00:00 IST.
export function dropPartialBar(bars) {
  const last = bars.at(-1);
  return bars.length > 1 && (last.time + 19800) % 86400 ? bars.slice(0, -1) : bars;
}

export async function candles(symbol, range) {
  const [yRange, interval] = RANGES[range];
  const json = await getJson(`/v8/finance/chart/${encodeURIComponent(symbol)}`, { range: yRange, interval, ...(range === '1d' && /=F$/.test(symbol) && { includePrePost: true }) }); // futures trade through the night
  const result = json.chart?.result?.[0];
  if (!result) throw new UpstreamError(404, 'No chart data for this symbol');
  const bars = toCandles(result);
  return { symbol, range, interval, candles: /^1(wk|mo)$/.test(interval) ? dropPartialBar(bars) : bars };
}

// Five days of 5-minute bars, in the form the trading rules read.
export async function fiveMinutes(symbol) {
  const json = await getJson(`/v8/finance/chart/${encodeURIComponent(symbol)}`, { range: '5d', interval: '5m' }), result = json.chart?.result?.[0];
  return result ? toCandles(result).map((c) => [new Date((c.time + 19800) * 1000).toISOString().replace('Z', '+05:30'), c.open, c.high, c.low, c.close, c.volume]) : [];
}

export async function fundamentals(symbol) {
  const json = await getWithSession(`/v10/finance/quoteSummary/${encodeURIComponent(symbol)}`, {
    modules: 'financialData,defaultKeyStatistics,assetProfile',
  });
  const r = json.quoteSummary?.result?.[0] ?? {};
  const f = r.financialData ?? {};
  const k = r.defaultKeyStatistics ?? {};
  const raw = (v) => (typeof v?.raw === 'number' ? v.raw : null);
  return {
    symbol,
    sector: r.assetProfile?.sector ?? null,
    industry: r.assetProfile?.industry ?? null,
    roe: raw(f.returnOnEquity),
    profitMargin: raw(f.profitMargins),
    revenueGrowth: raw(f.revenueGrowth),
    earningsGrowth: raw(f.earningsGrowth),
    debtToEquity: raw(f.debtToEquity) == null ? null : raw(f.debtToEquity) / 100,
    priceToBook: raw(k.priceToBook),
    forwardPE: raw(k.forwardPE),
    promoterHeld: raw(k.heldPercentInsiders),
    latestQuarter: raw(k.mostRecentQuarter),
    target: { low: raw(f.targetLowPrice), mean: raw(f.targetMeanPrice), high: raw(f.targetHighPrice), analysts: raw(f.numberOfAnalystOpinions) },
  };
}

export async function search(q) {
  const json = await getJson('/v1/finance/search', { q, quotesCount: 20, newsCount: 0 });
  return (json.quotes ?? [])
    .filter((x) => /\.(NS|BO)$/.test(x.symbol) || ['^NSEI', '^BSESN', '^NSEBANK'].includes(x.symbol))
    .slice(0, 8)
    .map((x) => ({ symbol: x.symbol, name: x.longname || x.shortname || x.symbol, exchange: x.symbol.endsWith('.BO') ? 'BSE' : 'NSE' }));
}

export function parseConstituents(csv) {
  return csv.trim().split(/\r?\n/).slice(1)
    .map((l) => l.split(','))
    .filter((c) => c.length === 5 && /^[A-Z0-9&-]+$/.test(c[2]))
    .map(([name, sector, code, , isin]) => ({ symbol: `${code}.NS`, name: name.replace(/ Ltd\.$/, ''), sector, isin }));
}

// NSE revises its indices twice a year: use the current list, or the saved copy.
export async function indexList(size) {
  try {
    const res = await fetch(`https://nsearchives.nseindia.com/content/indices/ind_nifty${size}list.csv`, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const list = res.ok ? parseConstituents(await res.text()) : [];
    if (list.length >= size * 0.95) return list;
  } catch { /* use the saved copy */ }
  return parseConstituents(await readFile(new URL(`../data/nifty${size}.csv`, import.meta.url), 'utf8'));
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
});

export function parseRss(xml) {
  const field = (item, tag) => {
    const m = item.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
    return m ? decode(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim() : '';
  };
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)]
    .map(([, item]) => ({ title: field(item, 'title'), link: field(item, 'link'), time: Date.parse(field(item, 'pubDate')) || null }))
    .filter((n) => n.title && n.link.startsWith('https://'));
}

export async function news() {
  const res = await fetch('https://www.business-standard.com/rss/markets-106.rss', { headers: { 'User-Agent': 'market-analysis/0.1' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new UpstreamError(res.status, `News feed returned ${res.status}`);
  return parseRss(await res.text()).slice(0, 10);
}

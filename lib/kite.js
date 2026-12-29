// Live prices through Zerodha's own command-line tool, for people running this
// app on their computer. You sign in with `kite auth login`; this app never sees
// the password. Only `kite market quote` is ever run, so it cannot place orders.
import { execFile } from 'node:child_process';

const NAMES = { '^NSEI': 'NSE:NIFTY 50', '^BSESN': 'BSE:SENSEX', '^NSEBANK': 'NSE:NIFTY BANK', '^INDIAVIX': 'NSE:INDIA VIX',
  '^CNXIT': 'NSE:NIFTY IT', '^CNXAUTO': 'NSE:NIFTY AUTO', '^CNXPHARMA': 'NSE:NIFTY PHARMA', '^CNXFMCG': 'NSE:NIFTY FMCG', '^CNXMETAL': 'NSE:NIFTY METAL', '^CNXENERGY': 'NSE:NIFTY ENERGY', '^CNXREALTY': 'NSE:NIFTY REALTY', '^CNXPSUBANK': 'NSE:NIFTY PSU BANK', '^CNXMEDIA': 'NSE:NIFTY MEDIA', '^CNXSC': 'NSE:NIFTY SMLCAP 100',
  'NIFTY_PVT_BANK.NS': 'NSE:NIFTY PVT BANK', 'NIFTY_CONSR_DURBL.NS': 'NSE:NIFTY CONSR DURBL', 'NIFTY_MIDCAP_100.NS': 'NSE:NIFTY MIDCAP 100' };
export const kiteName = (s) => NAMES[s] ?? (s.endsWith('.NS') ? `NSE:${s.slice(0, -3)}` : s.endsWith('.BO') ? `BSE:${s.slice(0, -3)}` : null);

export function kiteQuotes(symbols, { run = execFile, bin = process.env.KITE_CLI || 'kite' } = {}) {
  return ask(new Map(symbols.map((s) => [kiteName(s), s]).filter(([k]) => k)), run, bin);
}

// Kite's name for an index option: SENSEX26DEC82400CE for the month's last
// expiry, SENSEX26D2482400CE (year, month, day) for a weekly one.
export function kiteOption(symbol, { type, strike, expiry }) {
  const [y, m, d] = expiry.split('-'), month = new Date(Date.parse(expiry) + 7 * 86400_000).getUTCMonth() + 1;
  const when = month !== Number(m) ? ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][m - 1] : `${'123456789OND'[m - 1]}${d}`;
  return `${symbol === 'SENSEX' ? 'BFO' : 'NFO'}:${symbol}${y.slice(2)}${when}${strike}${type}`;
}
// options: Map(Kite name -> any key); gives Map(key -> { last, bid, ask, time }).
export async function kiteOptions(options, { run = execFile, bin = process.env.KITE_CLI || 'kite', now = Date.now() } = {}) {
  const out = optionPrices(await ask(options, run, bin), now);
  if (!out.size) throw new Error('Kite sent no option prices');
  return out;
}

// Keeps the options that have both a buyer and a seller.
export function optionPrices(got, now = Date.now()) {
  const out = new Map();
  for (const [key, q] of got) {
    const bid = q.depth?.buy?.[0]?.price, sell = q.depth?.sell?.[0]?.price;
    if (bid > 0 && sell >= bid) out.set(key, { last: q.last_price, bid, ask: sell, time: now });
  }
  return out;
}
// One request for shares, indices and options together. Gives { quotes, options }.
export async function kiteAll(symbols, options, { run = execFile, bin = process.env.KITE_CLI || 'kite', now = Date.now } = {}) {
  const names = new Map(symbols.map((s) => [kiteName(s), { symbol: s }]).filter(([k]) => k));
  for (const [name, key] of options) if (names.size < 500) names.set(name, { option: key });
  const got = [...await ask(names, run, bin)], pick = (k) => new Map(got.filter(([x]) => k in x).map(([x, q]) => [x[k], q]));
  return { quotes: pick('symbol'), options: optionPrices(pick('option'), now()) };
}

// Kite answers one price request a second, so real ones wait for their turn.
const GAP_MS = 1100;
let turn = 0;
async function myTurn() {
  const at = Math.max(Date.now(), turn); turn = at + GAP_MS;
  if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()));
}
// Asks for quotes by Kite's names; names: Map(Kite name -> key of the answer).
export async function ask(names, run = execFile, bin = process.env.KITE_CLI || 'kite') {
  if (!names.size) return new Map();
  if (run === execFile) await myTurn();
  return new Promise((resolve, reject) => run(bin, ['--json', 'market', 'quote', ...names.keys()], { timeout: 8000, maxBuffer: 20e6 }, (error, stdout) => {
    let data;
    try { data = JSON.parse(stdout); } catch { return reject(new Error(error?.code === 'ENOENT' ? 'Kite CLI is not installed' : 'Kite CLI gave no answer')); }
    if (data.ok === false || error) return reject(new Error(data.error?.message ?? 'Kite CLI failed'));
    data = data.data ?? data;
    resolve(new Map(Object.entries(data).filter(([k, q]) => names.has(k) && q.last_price > 0).map(([k, q]) => [names.get(k), q])));
  }));
}

// Puts Kite's prices over the delayed ones; anything Kite lacks stays as it was.
export function withKite(quotes, live, now = Date.now()) {
  return quotes.map((q) => {
    const k = live.get(q.symbol), prev = k?.ohlc?.close;
    if (!k) return q;
    const change = prev ? k.last_price - prev : q.change;
    return { ...q, price: k.last_price, change, changePct: prev ? (change / prev) * 100 : q.changePct, prevClose: prev || q.prevClose, open: k.ohlc?.open || q.open, high: k.ohlc?.high || q.high, low: k.ohlc?.low || q.low, volume: k.volume || q.volume, delayMin: 0, time: Date.parse(`${String(k.timestamp ?? '').replace(' ', 'T')}+05:30`) / 1000 || Math.floor(now / 1000), source: 'Kite' };
  });
}

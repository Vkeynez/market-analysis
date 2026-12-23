// Live prices through Zerodha's own command-line tool, for people running this
// app on their computer. You sign in with `kite auth login`; this app never sees
// the password. Only `kite market quote` is ever run, so it cannot place orders.
import { execFile } from 'node:child_process';

const NAMES = { '^NSEI': 'NSE:NIFTY 50', '^BSESN': 'BSE:SENSEX', '^NSEBANK': 'NSE:NIFTY BANK', '^INDIAVIX': 'NSE:INDIA VIX' };
export const kiteName = (s) => NAMES[s] ?? (s.endsWith('.NS') ? `NSE:${s.slice(0, -3)}` : s.endsWith('.BO') ? `BSE:${s.slice(0, -3)}` : null);

export function kiteQuotes(symbols, { run = execFile, bin = process.env.KITE_CLI || 'kite' } = {}) {
  const names = new Map(symbols.map((s) => [kiteName(s), s]).filter(([k]) => k));
  if (!names.size) return Promise.resolve(new Map());
  return new Promise((resolve, reject) => run(bin, ['--json', 'market', 'quote', ...names.keys()], { timeout: 8000, maxBuffer: 20e6 }, (error, stdout) => {
    let data;
    try { data = JSON.parse(stdout); } catch { return reject(new Error(error?.code === 'ENOENT' ? 'Kite CLI is not installed' : 'Kite CLI gave no answer')); }
    if (data.ok === false || error) return reject(new Error(data.error?.message ?? 'Kite CLI failed'));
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

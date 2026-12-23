// Option pricing and what the option chain says.
const cdf = (x) => { // normal distribution, error under 1e-7
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const p = Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x > 0 ? 1 - p : p;
};
const RATE = 0.06;

// Black-Scholes price; years is time to expiry.
export function price(type, spot, strike, years, iv) {
  const s = type === 'CE' ? 1 : -1;
  if (years <= 0 || iv <= 0) return Math.max(0, s * (spot - strike));
  const sd = iv * Math.sqrt(years), d1 = (Math.log(spot / strike) + (RATE + iv * iv / 2) * years) / sd;
  return s * (spot * cdf(s * d1) - strike * Math.exp(-RATE * years) * cdf(s * (d1 - sd)));
}
export function impliedVol(type, premium, spot, strike, years) {
  let lo = 0.01, hi = 3;
  if (!(premium > price(type, spot, strike, years, lo)) || premium > price(type, spot, strike, years, hi)) return null;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (price(type, spot, strike, years, m) > premium) hi = m; else lo = m; }
  return (lo + hi) / 2;
}

// rows: [{ strike, CE, PE }] with { oi, doi, bid, ask, last, volume, iv } on each side.
export function chainSummary({ spot, rows }) {
  const sum = (side, key) => rows.reduce((s, r) => s + (r[side]?.[key] ?? 0), 0);
  const best = (list, side) => list.reduce((m, r) => ((r[side]?.oi ?? 0) > (m?.[side]?.oi ?? 0) ? r : m), null)?.strike ?? null;
  const atm = rows.reduce((m, r) => (Math.abs(r.strike - spot) < Math.abs(m.strike - spot) ? r : m), rows[0]);
  const mid = (q) => (q?.bid && q?.ask ? (q.bid + q.ask) / 2 : q?.last ?? null);
  const pain = (x) => rows.reduce((s, r) => s + (r.CE?.oi ?? 0) * Math.max(x - r.strike, 0) + (r.PE?.oi ?? 0) * Math.max(r.strike - x, 0), 0);
  const straddle = mid(atm.CE) != null && mid(atm.PE) != null ? mid(atm.CE) + mid(atm.PE) : null;
  return {
    spot, atm: atm.strike, straddle,
    pcr: sum('CE', 'oi') ? sum('PE', 'oi') / sum('CE', 'oi') : null,
    pcrChange: sum('CE', 'doi') > 0 && sum('PE', 'doi') > 0 ? sum('PE', 'doi') / sum('CE', 'doi') : null,
    callWall: best(rows.filter((r) => r.strike > spot), 'CE'), putWall: best(rows.filter((r) => r.strike < spot), 'PE'),
    maxPain: rows.reduce((m, r) => { const p = pain(r.strike); return p < m.p ? { p, k: r.strike } : m; }, { p: Infinity, k: null }).k,
  };
}

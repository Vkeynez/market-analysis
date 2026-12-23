// Pure calculations, shared by the page and the tests.
// Series functions return one value per input, null until there is enough data.

export function sma(values, n) {
  let sum = 0;
  return values.map((v, i) => {
    sum += v - (i >= n ? values[i - n] : 0);
    return i >= n - 1 ? sum / n : null;
  });
}

// Seeded with the simple average of the first n values.
export function ema(values, n) {
  const k = 2 / (n + 1);
  let prev = null, seed = 0;
  return values.map((v, i) => {
    if (i < n) { seed += v; prev = i === n - 1 ? seed / n : null; return prev; }
    return (prev = v * k + prev * (1 - k));
  });
}

// Wilder's smoothing, as on most Indian charting platforms.
export function rsi(closes, n = 14) {
  let gain = 0, loss = 0;
  return closes.map((c, i) => {
    if (!i) return null;
    const d = c - closes[i - 1], up = Math.max(d, 0), down = Math.max(-d, 0);
    if (i <= n) { gain += up / n; loss += down / n; if (i < n) return null; }
    else { gain = (gain * (n - 1) + up) / n; loss = (loss * (n - 1) + down) / n; }
    if (!gain && !loss) return 50;
    return 100 - 100 / (1 + gain / loss);
  });
}

export function macd(closes, fast = 12, slow = 26, signalN = 9) {
  const f = ema(closes, fast), s = ema(closes, slow);
  const line = closes.map((_, i) => (s[i] == null ? null : f[i] - s[i]));
  const start = line.findIndex((v) => v != null);
  if (start < 0) return { line, signal: line };
  return { line, signal: [...Array(start).fill(null), ...ema(line.slice(start), signalN)] };
}

export function atr(candles, n = 14) {
  let avg = 0;
  return candles.map((c, i) => {
    if (!i) return null;
    const pc = candles[i - 1].close;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    if (i <= n) { avg += tr / n; return i === n ? avg : null; }
    return (avg = (avg * (n - 1) + tr) / n);
  });
}

export const istDate = (sec) => new Date((sec + 19800) * 1000).toISOString().slice(0, 10);

// Restarts each session; null where nothing has traded (indices have no volume).
export function vwap(candles) {
  let day, pv = 0, vol = 0;
  return candles.map((c) => {
    const d = istDate(c.time);
    if (d !== day) { day = d; pv = 0; vol = 0; }
    pv += ((c.high + c.low + c.close) / 3) * c.volume;
    vol += c.volume;
    return vol ? pv / vol : null;
  });
}

export function pivots({ high, low, close }) {
  const p = (high + low + close) / 3;
  return { r2: p + high - low, r1: 2 * p - low, p, s1: 2 * p - high, s2: p - (high - low) };
}

const check = (label, pass, detail) => ({ label, pass, detail });
const two = (n) => n.toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 }).replace('-', '−');

function verdict(checks, [good, mixed, bad]) {
  const known = checks.filter((c) => c.pass != null);
  const passed = known.filter((c) => c.pass).length;
  const share = known.length ? passed / known.length : 0;
  return { passed, total: known.length, label: known.length < 3 ? 'Not enough data' : share >= 0.7 ? good : share <= 0.3 ? bad : mixed };
}

// daily: candles oldest first. sessionOpen: whether the last one is still forming.
export function technicals(daily, price, sessionOpen) {
  // The live price replaces the last close so the reading matches the quote.
  const candles = daily.map((c, i) => (i === daily.length - 1 && price != null
    ? { ...c, close: price, high: Math.max(c.high, price), low: Math.min(c.low, price) } : c));
  if (!candles.length) return null;
  const closes = candles.map((c) => c.close);
  const last = (a) => a.at(-1) ?? null;
  const now = last(closes);
  const s20 = last(sma(closes, 20)), s50 = last(sma(closes, 50)), s200 = last(sma(closes, 200));
  const r = last(rsi(closes)), m = macd(closes);
  const line = last(m.line), signal = last(m.signal);
  const above = (n, avg) => check(`Above ${n}-day average`, avg == null ? null : now > avg, avg == null ? 'Too little history' : two(avg));
  const checks = [
    above(20, s20), above(50, s50), above(200, s200),
    check('20-day average above 50-day', s50 == null ? null : s20 > s50, s50 == null ? 'Too little history' : `${two(s20)} / ${two(s50)}`),
    check('MACD above its signal line', signal == null ? null : line > signal, signal == null ? 'Too little history' : `${two(line)} / ${two(signal)}`),
    check('RSI above 50', r == null ? null : r > 50, r == null ? 'Too little history' : `${r.toFixed(0)}${r >= 70 ? ', overbought' : r <= 30 ? ', oversold' : ''}`),
  ];
  const basis = daily.at(sessionOpen ? -2 : -1);
  return {
    checks, ...verdict(checks, ['Uptrend', 'Mixed', 'Downtrend']),
    rsi: r, atr: last(atr(candles)),
    levels: basis ? { ...pivots(basis), date: istDate(basis.time) } : null,
  };
}

const pct = (v) => `${(v * 100).toFixed(1)}%`;

export function fundamentalsView(quote, f) {
  const test = (label, v, ok, show) => check(label, v == null ? null : ok(v), v == null ? 'Not reported' : show(v));
  const checks = [
    test('Return on equity above 15%', f.roe, (v) => v > 0.15, pct),
    test('Net profit margin above 10%', f.profitMargin, (v) => v > 0.1, pct),
    test('Revenue growing over 10%', f.revenueGrowth, (v) => v > 0.1, pct),
    test('Earnings growing over 10%', f.earningsGrowth, (v) => v > 0.1, pct),
    test('Debt below equity', f.debtToEquity, (v) => v < 1, (v) => `${v.toFixed(2)}x`),
    test('P/E below 25', quote?.pe, (v) => v > 0 && v < 25, (v) => v.toFixed(1)),
  ];
  return { checks, ...verdict(checks, ['Strong on these checks', 'Mixed', 'Weak on these checks']) };
}

// Yearly price return (dividends excluded) over the given number of years.
export function annualReturn(candles, years, price) {
  const end = candles.at(-1);
  if (!end) return null;
  const from = end.time - years * 365.25 * 86400;
  if (candles[0].time > from + 14 * 86400) return null;
  const start = candles.findLast((c) => c.time <= from) ?? candles[0];
  return ((price ?? end.close) / start.close) ** (1 / years) - 1;
}

// Shares to buy (or short, when the stop is above entry) so that hitting the
// stop loses at most riskPct of capital. Never uses more than the capital.
export function positionSize({ capital, riskPct, entry, stop, reward }) {
  if (![capital, riskPct, entry, stop, reward].every((v) => Number.isFinite(v) && v > 0) || riskPct > 100) return null;
  const perShare = Math.abs(entry - stop);
  if (!perShare) return null;
  const byRisk = Math.floor((capital * riskPct) / 100 / perShare);
  const byCapital = Math.floor(capital / entry);
  const shares = Math.min(byRisk, byCapital);
  const short = stop > entry;
  return {
    shares, short, limitedByCapital: byCapital < byRisk,
    cost: shares * entry, loss: shares * perShare, gain: shares * perShare * reward,
    target: entry + (short ? -1 : 1) * perShare * reward,
  };
}

// Expiry-day rules for the last part of the session: signals from 14:00 to
// 14:55, everything sold by 15:15. Shared by the live calls and the backtest.
export const FROM = 57, TO = 68, OUT = 72; // 5-minute bars: 14:00, last entry at 14:55, out at 15:15
const hi = (a, i, j) => Math.max(...a.slice(i, j).filter(Number.isFinite)), lo = (a, i, j) => Math.min(...a.slice(i, j).filter(Number.isFinite));

// Each rule sees closed bars up to i and gives 1 (up), -1 (down) or 0.
const RULES = [
  ['range', 'Afternoon range breakout', 'Price action', 'The index closes outside its 12:00–14:00 range between 14:00 and 14:55.', (d, i) => (d.c[i] > hi(d.h, 33, 57) ? 1 : d.c[i] < lo(d.l, 33, 57) ? -1 : 0)],
  ['day', 'New high or low of the day', 'Price action', 'The index closes beyond the whole day\'s range between 14:00 and 14:55.', (d, i) => (d.c[i] > hi(d.h, 0, i) ? 1 : d.c[i] < lo(d.l, 0, i) ? -1 : 0)],
  ['burst', 'Sudden fast move', 'Momentum', 'A 15-minute move at least 2.5 times the usual one since 12:00, between 14:00 and 14:55.', (d, i) => {
    let n = 0, s = 0; for (let k = 36; k < 57; k++) if (Number.isFinite(d.c[k] - d.c[k - 3])) { s += Math.abs(d.c[k] - d.c[k - 3]); n++; }
    const m = d.c[i] - d.c[i - 3]; return n > 10 && Math.abs(m) >= 2.5 * (s / n) ? Math.sign(m) : 0;
  }],
  ['pullback', 'Pullback that holds', 'Price action', 'After a small pullback that stays above the previous swing low, the index closes above the bar before it (the mirror image for a fall), between 14:00 and 14:55.', (d, i) => pullback(d.l, d.h, d.c, i, 1) - pullback(d.h, d.l, d.c, i, -1)],
];
// 1 when the last two swing lows since 13:00 are rising, the later one is the
// low just made, and bar i closes above the high of the bar before it. With
// highs and lows swapped and side -1 it is the same test for a fall.
function pullback(low, high, c, i, side) {
  const turns = [];
  for (let k = 46; k < i; k++) if (side * (low[k] - low[k - 1]) < 0 && side * (low[k + 1] - low[k]) > 0) turns.push(k);
  const [a, b] = turns.slice(-2);
  return b >= i - 2 && side * (low[b] - low[a]) > 0 && side * (c[i] - high[i - 1]) > 0 ? 1 : 0;
}
// Two ways to trade each one. Prices are fractions of the index level.
export const STYLES = {
  hero: { name: 'cheap option', from: 0.0002, to: 0.0008, target: 3, stop: 0, how: 'Buys a cheap option out of the money; sells at three times its price or at 15:15.' },
  atm: { name: 'at the money', target: 2, stop: 0.5, how: 'Buys the option at the money; sells at double, at half, or at 15:15.' },
};
export const EXPIRY_SETUPS = RULES.flatMap(([rule, name, concept, how, test]) => Object.entries(STYLES).map(([style, x]) => ({ id: `hero:${rule}:${style}`, kind: 'hero', rule: test, style, name: `${name}, ${x.name}`, concept, how: `${how} ${x.how}`, sideName: 'Buy call or put' })));

// First signal of the day for a rule, using bars closed so far.
export function expirySignal(setup, day, closed = 75) {
  for (let i = FROM - 1; i <= Math.min(TO - 1, closed - 1); i++) {
    if (!Number.isFinite(day.c[i])) continue;
    const side = setup.rule(day, i);
    if (side) return { side, bar: i };
  }
  return null;
}
// Picks the strike: at the money, or the nearest one inside the cheap band.
export function pickStrike(style, side, spot, step, premium) {
  const atm = Math.round(spot / step) * step, s = STYLES[style];
  if (!s.from) return atm;
  for (let k = 1; k <= 60; k++) { const K = atm + side * k * step, p = premium(K); if (p < s.from * spot) return null; if (p <= s.to * spot) return K; }
  return null;
}

// ---- backtest ----
// Past option prices by the minute are not public. They are estimated from what
// NSE options really cost at the open of 129 expiry days (data/expiry-model.json):
// `p` is the premium at `m` straddles out of the money, as a share of the
// straddle, and `left` the share of the day's movement still to come at each bar.
export function premiumModel(model, vix, k) {
  const { m: M, p: P, left } = model, open = (model.straddleVix * k * vix) / 100 / Math.sqrt(252);
  const curve = (x) => {
    if (x <= -1) return -x + 0.1314 * Math.exp((x + 1) * 1.5);
    if (x >= 4) return P.at(-1) * Math.exp(-(x - 4) * 0.6);
    const i = M.findIndex((v) => v > x) - 1, f = (x - M[i]) / (M[i + 1] - M[i]);
    return Math.exp(Math.log(P[i]) * (1 - f) + Math.log(P[i + 1]) * f);
  };
  return (day, bar, spot, strike, side) => {
    // Options get dearer on a day that has moved more than usual, and cheaper on a
    // quiet one. How much (the power 0.25) is chosen, not fitted, and so is k.
    let moved = 0; for (let i = 1; i <= Math.min(bar - 1, 56); i++) moved += Math.min(1e-4, (day.c[i] / day.c[i - 1] - 1) ** 2 || 0);
    const usual = (open * 1.253) ** 2 * (1 - left[56]), st = spot * open * Math.sqrt(left[bar]) * Math.min(2.5, Math.max(0.5, moved / usual / model.typical)) ** 0.25;
    return Math.max(0.05, st > spot * 1e-5 ? curve((side * (strike - spot)) / st) * st : side * (spot - strike));
  };
}
const SLIPPAGE = { hero: 0.015, atm: 0.01 };
// indices: [{ days, dates: Set of expiry days, step, lot, k }]; returns Map(id -> trades).
export function expiryTrades(indices, vixBefore, model, cost) {
  const out = new Map(EXPIRY_SETUPS.map((s) => [s.id, []]));
  for (const { days, dates, step, lot, k } of indices) for (const d of days) {
    const vix = vixBefore(d.date);
    if (!dates.has(d.date) || !Number.isFinite(d.o[0]) || !(vix > 0)) continue;
    const at = premiumModel(model, vix, k);
    for (const s of EXPIRY_SETUPS) {
      const g = expirySignal(s, d), b = g?.bar + 1, spot = g && d.o[b];
      if (!(spot > 0)) continue;
      const strike = pickStrike(s.style, g.side, spot, step, (K) => at(d, b, spot, K, g.side));
      if (!strike) continue;
      const x = STYLES[s.style], slip = SLIPPAGE[s.style], buy = at(d, b, spot, strike, g.side) * (1 + slip);
      let sell = null;
      for (let i = b; i < OUT && sell == null; i++) {
        const [best, worst] = g.side > 0 ? [d.h[i], d.l[i]] : [d.l[i], d.h[i]];
        if (x.stop && at(d, i, worst, strike, g.side) <= buy * x.stop) sell = Math.min(buy * x.stop, at(d, i, d.o[i], strike, g.side));
        else if (at(d, i + 1, best, strike, g.side) >= buy * x.target) sell = buy * x.target;
      }
      sell = (sell ?? at(d, OUT, d.c[OUT - 1], strike, g.side)) * (1 - slip);
      const qty = Math.max(1, Math.floor(5000 / buy / lot)) * lot;
      if (sell > 0) out.get(s.id).push({ date: d.date, ret: (qty * (sell - buy) - cost(qty * buy, qty * sell)) / (qty * buy) });
    }
  }
  return out;
}

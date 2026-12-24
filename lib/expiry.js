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
export const EXPIRY_SETUPS = RULES.flatMap(([rule, name, concept, how, test]) => Object.entries(STYLES).map(([style, x]) => ({ id: `hero:${rule}:${style}`, kind: 'hero', rule: test, when: how, style, name: `${name}, ${x.name}`, concept, how: `${how} ${x.how}`, sideName: 'Buy call or put' })));

// Buying the opposite option as well: the same number of each, no stop, and both
// sold together once they are worth this many times what the two cost.
export const PAIR_TARGET = 2.5;
export const PAIR_SETUPS = Object.entries(STYLES).map(([style, x]) => ({ id: `hero:both:${style}`, kind: 'hero', style, name: `Both sides, ${x.name}`, concept: 'Volatility', how: `Buys the option any of the signals points to and the opposite one; sells both when together they are worth ${PAIR_TARGET} times their cost, or at 15:15.`, sideName: 'Buy call and put' }));

// The option's own chart: it comes back to its major low of the day and turns up.
// From 12:30, one option at a time, with a stop just under the low it held.
export const BOUNCE = { from: 0.0001, best: 0.0003, to: 0.0006, start: 750, target: 3, under: 0.9, up: 1.2 };
export const BOUNCE_SETUP = { id: 'hero:bounce', kind: 'hero', name: "Return to the option's major low", concept: 'Price action', sideName: 'Buy call or put', how: `The option had at least doubled from its low of the day, comes back to that low between 12:30 and 14:55, and turns up 20%. Sells at ${BOUNCE.target} times the price paid, 10% under the low it held, or at 15:15.` };
// low, high, close: the option's bars, each lasting `mins` minutes. Tells whether
// the pattern is complete at bar i, using nothing after it.
export function bounce(low, high, close, i, mins) {
  const x = levels(low, high, i, mins), near = x?.near;
  const ok = x && near <= 1.3 * x.major && close[i] >= BOUNCE.up * near && close[i] <= 2 * near && close[i] > close[i - 1];
  return ok ? { major: x.major, near } : null;
}
// Close to that low, before any turn: worth watching second by second.
export function nearLow(low, high, close, i, mins) {
  const x = levels(low, high, i, mins);
  return x && close[i] <= 1.5 * x.major ? x : null;
}
// The day's earlier major low, if the option at least doubled from it and has not
// fallen through it, and the lowest price of the last ten minutes.
function levels(low, high, i, mins) {
  const gap = 30 / mins, back = 10 / mins;
  let major = Infinity, at = -1, top = 0, near = Infinity;
  for (let k = 0; k <= i - gap; k++) if (low[k] < major) { major = low[k]; at = k; }
  if (at < 0) return null;
  for (let k = at + 1; k < i; k++) top = Math.max(top, high[k]);
  for (let k = Math.max(0, i - back + 1); k <= i; k++) near = Math.min(near, low[k]);
  return top >= 2 * major && near >= 0.75 * major ? { major, near } : null;
}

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
  const out = new Map([...EXPIRY_SETUPS, ...PAIR_SETUPS, BOUNCE_SETUP].map((s) => [s.id, []]));
  for (const { days, dates, step, lot, k } of indices) for (const d of days) {
    const vix = vixBefore(d.date);
    if (!dates.has(d.date) || !Number.isFinite(d.o[0]) || !(vix > 0)) continue;
    const at = premiumModel(model, vix, k), moves = new Set();
    for (const side of [1, -1]) { const ret = bounceReturn(d, at, side, step, lot, cost); if (Number.isFinite(ret)) out.get('hero:bounce').push({ date: d.date, ret }); }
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
      // Two rules that fire on the same bar are one move, traded once.
      const move = `${s.style} ${b} ${g.side}`, opposite = !moves.has(move) && pickStrike(s.style, -g.side, spot, step, (K) => at(d, b, spot, K, -g.side));
      if (opposite) { moves.add(move); const ret = pairReturn(d, b, at, [[strike, g.side], [opposite, -g.side]], slip, lot, cost); if (Number.isFinite(ret)) out.get(`hero:both:${s.style}`).push({ date: d.date, ret }); }
    }
  }
  return out;
}
function pairReturn(d, b, at, legs, slip, lot, cost) {
  const buys = legs.map(([K, side]) => at(d, b, d.o[b], K, side) * (1 + slip)), paid = buys[0] + buys[1];
  let sells = null;
  for (let i = b; i < OUT && !sells; i++) for (const x of [d.h[i], d.l[i]]) {
    const v = legs.map(([K, side]) => at(d, i + 1, x, K, side)), sum = v[0] + v[1];
    if (sum >= paid * PAIR_TARGET) { sells = v.map((y) => (y * paid * PAIR_TARGET) / sum); break; }
  }
  sells = (sells ?? legs.map(([K, side]) => at(d, OUT, d.c[OUT - 1], K, side))).map((v) => v * (1 - slip));
  const qty = Math.max(1, Math.floor(5000 / paid / lot)) * lot;
  return buys.reduce((s, buy, n) => s + qty * (sells[n] - buy) - cost(qty * buy, qty * sells[n]), 0) / (qty * paid);
}
// First bounce of the day on one side, among the options in the price range.
function bounceReturn(d, at, side, step, lot, cost) {
  const mid = Math.round(d.c[38] / step) * step, [best, worst] = side > 0 ? [d.h, d.l] : [d.l, d.h], slip = SLIPPAGE.hero;
  const all = Array.from({ length: 41 }, (_, j) => mid + side * (j - 15) * step).map((K) => { const by = (x) => Array.from({ length: OUT }, (_, i) => at(d, i + 1, x[i], K, side)); return { K, low: by(worst), high: by(best), close: by(d.c) }; });
  for (let i = 39; i < TO; i++) {
    const spot = d.o[i + 1], near = all.map((x) => ({ ...x, p: at(d, i + 1, spot, x.K, side) })).filter((x) => x.p >= BOUNCE.from * spot && x.p <= BOUNCE.to * spot).sort((a, b) => Math.abs(a.p - BOUNCE.best * spot) - Math.abs(b.p - BOUNCE.best * spot));
    for (const x of near) {
      const g = bounce(x.low, x.high, x.close, i, 5);
      if (!g) continue;
      const buy = x.p * (1 + slip), stop = g.near * BOUNCE.under, qty = Math.max(1, Math.floor(5000 / buy / lot)) * lot;
      let sell = null;
      for (let k = i + 1; k < OUT && sell == null; k++) sell = x.low[k] <= stop ? Math.min(stop, at(d, k, d.o[k], x.K, side)) : x.high[k] >= buy * BOUNCE.target ? buy * BOUNCE.target : null;
      sell = (sell ?? at(d, OUT, d.c[OUT - 1], x.K, side)) * (1 - slip);
      return (qty * (sell - buy) - cost(qty * buy, qty * sell)) / (qty * buy);
    }
  }
  return null;
}

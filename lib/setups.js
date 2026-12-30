// Every trading rule in the app. The live calls and the backtests both run this
// code, so a rating always describes the rule that is actually making the call.
//
// A rule only sees closed bars. The trade is taken at the next bar's open.

import { SMC_DAY, SMC_SWING, smcDay, smcSwing, busy as isBusy } from './smc.js';

export const BARS = 75;          // 5-minute bars from 09:15 to 15:30
export const LAST_BAR = 70;      // day trades are closed as this bar ends (15:10)
export const TARGET_R = 2;       // target = 2 x the distance to the stop, for every rule
export const SWING = { hold: 20, stopAtr: 2.5 };
export const LONG_COUNT = 20;    // shares held in the long-term list

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const known = (a) => a.filter(Number.isFinite);

// ---- day trades ------------------------------------------------------------
// A day is { date, o, h, l, c, v }, each an array of 75 numbers, NaN if missing.

function daily(day) {
  const c = known(day.c);
  return { h: Math.max(...known(day.h)), l: Math.min(...known(day.l)), c: day.c.findLast(Number.isFinite), o: c.length ? day.o.find(Number.isFinite) : NaN };
}

// What was known before the day started. `days` are the earlier sessions.
export function history(days) {
  const recent = days.slice(-21), d = recent.map(daily), p = d.at(-1);
  if (d.length < 11) return null;
  const tr = d.slice(1).map((x, i) => Math.max(x.h - x.l, Math.abs(x.h - d[i].c), Math.abs(x.l - d[i].c))).slice(-14);
  const vol = recent.slice(-14).map((x) => ({ v: x.v, cum: cumulate(x.v) }));
  const slot = (key) => Array.from({ length: BARS }, (_, b) => mean(vol.map((x) => (Number.isFinite(x[key][b]) ? x[key][b] : 0))));
  const closes = d.slice(-20).map((x) => x.c);
  const last = recent.at(-1);
  return {
    past: recent, pdh: p.h, pdl: p.l, pdc: p.c, atr: mean(tr), avgCum: slot('cum'), avgVol: slot('v'),
    above20: closes.length >= 15 ? p.c > mean(closes) : null,
    bodies: known(last.c.map((c, i) => Math.abs(c - last.o[i]))).slice(-20),
  };
}

function cumulate(a) { let s = 0; return a.map((x) => (s += Number.isFinite(x) ? x : 0)); }

// `index` is { day, pdc } for NIFTY, used for relative strength.
export function features(day, hist, index) {
  const cum = cumulate(day.v);
  let pv = 0; const bodies = [...hist.bodies];
  const vwap = [], body = [], rs = [], rv = [];
  for (let i = 0; i < day.c.length; i++) {
    const tp = (day.h[i] + day.l[i] + day.c[i]) / 3;
    if (Number.isFinite(tp) && day.v[i]) pv += tp * day.v[i];
    vwap.push(cum[i] ? pv / cum[i] : NaN);
    if (Number.isFinite(day.c[i])) bodies.push(Math.abs(day.c[i] - day.o[i]));
    body.push(mean(bodies.slice(-20)));
    rv.push(hist.avgCum[i] ? cum[i] / hist.avgCum[i] : NaN);
    rs.push(index ? day.c[i] / hist.pdc - index.day.c[i] / index.pdc : 0);
  }
  const open = day.o[0];
  return { ...day, ...hist, vwap, body, rv, rs, open, gap: open / hist.pdc - 1, cache: {} };
}

function range(f, n) {
  return (f.cache[`r${n}`] ??= { hi: Math.max(...known(f.h.slice(0, n))), lo: Math.min(...known(f.l.slice(0, n))) });
}

// The latest fair value gap in the previous 12 bars: three bars whose outer two
// do not overlap, with a strong middle bar.
function fvg(f, i, side) {
  for (let k = i - 1; k >= Math.max(2, i - 12); k--) {
    if (k < 6) break;
    const push = (f.c[k - 1] - f.o[k - 1]) / f.body[k];
    if (side > 0 && f.l[k] > f.h[k - 2] && push > 2) return { near: f.l[k], far: f.h[k - 2] };
    if (side < 0 && f.h[k] < f.l[k - 2] && push < -2) return { near: f.h[k], far: f.l[k - 2] };
  }
  return null;
}

const mid = (i) => i >= 6 && i < 57;
const green = (f, i, s) => s * (f.c[i] - f.o[i]) > 0;
const beyond = (f, i, s, level) => s * (f.c[i] - level) > 0 && s * (f.c[i - 1] - level) <= 0;
const heavy = (f, i) => f.v[i] > 2 * f.avgVol[i];
const orb = (n, extra = () => true) => (f, i, s) => {
  const r = range(f, n);
  return i >= n && i < 24 && beyond(f, i, s, s > 0 ? r.hi : r.lo) && extra(f, i, s) ? (s > 0 ? r.lo : r.hi) : NaN;
};
const sweep = (extra = () => true) => (f, i, s) => {
  const level = s > 0 ? f.pdl : f.pdh, wick = s > 0 ? f.l[i] : f.h[i];
  return mid(i) && s * (wick - level) < 0 && s * (f.c[i] - level) > 0 && green(f, i, s) && extra(f, i) ? wick - s * 0.05 * f.atr : NaN;
};
const gapStop = (f, s) => { const r = range(f, 3); return s > 0 ? r.lo : r.hi; };

// Each rule returns the stop price when it fires on bar i, or NaN.
const DAY_RULES = [
  ['orb5', 'Opening range breakout, 5 minutes', 'Price action', 'Close beyond the first 5-minute bar before 11:15.', orb(1)],
  ['orb15', 'Opening range breakout, 15 minutes', 'Price action', 'Close beyond the 09:15–09:30 range before 11:15.', orb(3)],
  ['orb30', 'Opening range breakout, 30 minutes', 'Price action', 'Close beyond the 09:15–09:45 range before 11:15.', orb(6)],
  ['orb30-vol', 'Opening range breakout, 30 minutes, heavy volume', 'Volume', 'As above, with 1.5 times the usual volume for the time of day.', orb(6, (f, i) => f.rv[i] > 1.5)],
  ['orb15-rs', 'Opening range breakout with volume and relative strength', 'Volume', '15-minute breakout with 1.5 times usual volume, 0.5% ahead of NIFTY and on the right side of VWAP.', orb(3, (f, i, s) => f.rv[i] > 1.5 && s * f.rs[i] > 0.005 && s * (f.c[i] - f.vwap[i]) > 0)],
  ['pd-break', "Break of yesterday's high or low, heavy volume", 'Price action', "Close beyond yesterday's high or low on twice the usual volume.", (f, i, s) => (mid(i) && beyond(f, i, s, s > 0 ? f.pdh : f.pdl) && heavy(f, i) ? f.c[i] - s * 0.4 * f.atr : NaN)],
  ['smc-sweep', "SMC liquidity sweep of yesterday's high or low", 'SMC', "Price takes out yesterday's low (or high), then closes back inside.", sweep()],
  ['smc-sweep-vol', 'SMC liquidity sweep, heavy volume', 'SMC', 'The same sweep on twice the usual volume.', sweep(heavy)],
  ['smc-fvg', 'SMC fair value gap retest', 'SMC', 'Price returns to a recent fair value gap and closes away from it, on the right side of VWAP.', (f, i, s) => {
    if (!mid(i) || !green(f, i, s) || !(s * (f.c[i] - f.vwap[i]) > 0)) return NaN;
    const g = fvg(f, i, s), touch = s > 0 ? f.l[i] : f.h[i];
    return g && s * (touch - g.near) <= 0 && s * (f.c[i] - g.far) > 0 ? g.far - s * 0.05 * f.atr : NaN;
  }],
  ['vwap-pull', 'VWAP pullback in a trend', 'VWAP', 'A share ahead of NIFTY dips to VWAP and closes back above it.', (f, i, s) => {
    const touch = s > 0 ? f.l[i] : f.h[i];
    return mid(i) && s * f.rs[i] > 0.005 && s * (touch - f.vwap[i]) <= 0 && s * (f.c[i] - f.vwap[i]) > 0 && green(f, i, s) && s * (f.c[i - 6] - f.vwap[i - 6]) > 0 ? f.vwap[i] - s * 0.25 * f.atr : NaN;
  }],
  ['vwap-stretch', 'Reversal from a stretch away from VWAP', 'VWAP', "More than 0.6 of a normal day's range from VWAP, then a bar back towards it.", (f, i, s) => (mid(i) && s * (f.vwap[i] - f.c[i]) > 0.6 * f.atr && green(f, i, s) ? (s > 0 ? f.l[i] : f.h[i]) - s * 0.2 * f.atr : NaN)],
  ['gap-go', 'Gap and go', 'Price action', 'Opens over 1% away from the last close and keeps going on heavy volume.', (f, i, s) => (i === 2 && s * f.gap > 0.01 && s * (f.c[i] - f.open) > 0 && f.rv[i] > 1.5 ? gapStop(f, s) : NaN)],
  ['gap-fade', 'Gap fade', 'Price action', 'Opens over 1% away from the last close and turns back in the first 15 minutes.', (f, i, s) => (i === 2 && s * f.gap < -0.01 && s * (f.c[i] - f.open) > 0 ? gapStop(f, s) : NaN)],
  ['leader', 'Leader or laggard at 10:15', 'Relative strength', '1.5% ahead of NIFTY at 10:15, on the right side of VWAP and its 20-day average.', (f, i, s) => (i === 11 && s * f.rs[i] > 0.015 && s * (f.c[i] - f.vwap[i]) > 0 && f.above20 === s > 0 ? f.vwap[i] - s * 0.2 * f.atr : NaN)],
  ['late', 'Late momentum from 14:30', 'Momentum', 'Up over 1.5% and 1% ahead of NIFTY at 14:30.', (f, i, s) => (i === 62 && s * (f.c[i] / f.pdc - 1) > 0.015 && s * f.rs[i] > 0.01 ? f.c[i] - s * 0.3 * f.atr : NaN)],
];
// Index rules have no volume to work with.
const INDEX_RULES = [
  ['orb15', 'Opening range breakout, 15 minutes', 'Price action', 'Index closes beyond its 09:15–09:30 range before 11:15.', orb(3)],
  ['orb30', 'Opening range breakout, 30 minutes', 'Price action', 'Index closes beyond its 09:15–09:45 range before 11:15.', orb(6)],
  ['pd-break', "Break of yesterday's high or low", 'Price action', "Index closes beyond yesterday's high or low.", (f, i, s) => (mid(i) && beyond(f, i, s, s > 0 ? f.pdh : f.pdl) ? f.c[i] - s * 0.4 * f.atr : NaN)],
  ['smc-sweep', "SMC liquidity sweep of yesterday's high or low", 'SMC', "Index takes out yesterday's low (or high), then closes back inside.", sweep()],
  ['smc-fvg', 'SMC fair value gap retest', 'SMC', 'Index returns to a recent fair value gap and closes away from it.', (f, i, s) => {
    if (!mid(i) || !green(f, i, s)) return NaN;
    const g = fvg(f, i, s), touch = s > 0 ? f.l[i] : f.h[i];
    return g && s * (touch - g.near) <= 0 && s * (f.c[i] - g.far) > 0 ? g.far - s * 0.05 * f.atr : NaN;
  }],
  ['gap-fade', 'Gap fade', 'Price action', 'Index opens over 0.5% away and turns back in the first 15 minutes.', (f, i, s) => (i === 2 && s * f.gap < -0.005 && s * (f.c[i] - f.open) > 0 ? gapStop(f, s) : NaN)],
  ['trend-day', 'Strong first hour carries on', 'Momentum', 'Index is over 0.5% up or down at 10:15 and closing near the extreme.', (f, i, s) => (i === 11 && s * (f.c[i] / f.pdc - 1) > 0.005 && s * (f.c[i] - (range(f, 12).hi + range(f, 12).lo) / 2) > 0.25 * (range(f, 12).hi - range(f, 12).lo) ? f.c[i] - s * 0.4 * f.atr : NaN)],
];
// The SMC rules on busy, volatile shares only, each rated on its own.
const SMC_GROUP = { 'smc-sweep': 'liquidity', 'smc-sweep-vol': 'liquidity', 'smc-fvg': 'zones', 'smc-choch': 'structure', 'smc-bos': 'structure', 'smc-ob': 'zones' };
const HOT = 'Only on shares with 1.5 times their usual volume for the time of day and a usual daily move above 2%.';
const hot = (rules) => rules.filter(([id, , concept]) => concept === 'SMC' && id !== 'smc-sweep-vol').map(([id, name, concept, how, rule, group]) => [`${id}-hot`, `${name}, busy shares`, concept, `${how} ${HOT}`, (f, i, s) => (isBusy(f, i) ? rule(f, i, s) : NaN), group ?? SMC_GROUP[id]]);
const sides = (kind, rules, words) => rules.flatMap(([id, name, concept, how, rule, group = SMC_GROUP[id]]) => [1, -1].map((side) => ({ extra: !DAY_RULES.some((r) => r[0] === id) && !INDEX_RULES.some((r) => r[0] === id),
  id: `${kind}:${id}:${side > 0 ? 'long' : 'short'}`, kind, name, concept, group, how, side, sideName: words[side > 0 ? 0 : 1], rule,
})));
export const DAY_SETUPS = sides('intraday', [...DAY_RULES, ...SMC_DAY, ...hot([...DAY_RULES, ...SMC_DAY])], ['Buy', 'Sell short']);
// For shares outside the NIFTY 50 that are busy today.
export const HOT_SETUPS = DAY_SETUPS.filter((s) => s.id.includes('-hot:'));
export const INDEX_SETUPS = sides('options', [...INDEX_RULES, ...SMC_DAY], ['Buy call', 'Buy put']);

const RISK = { intraday: [0.002, 0.03], options: [0.0008, 0.015] };

// First bar on which each setup fires, as { setup, bar, stop }, in closed bars only.
export function daySignals(f, setups, upto = f.c.length) {
  const out = [];
  for (const setup of setups) {
    for (let i = 1; i < Math.min(upto, LAST_BAR - 1); i++) {
      const stop = setup.rule(f, i, setup.side);
      if (!Number.isFinite(stop)) continue;
      out.push({ setup, bar: i, stop });
      break;
    }
  }
  return out;
}

// Turns a signal into a trade at the next open, or null if the stop is on the
// wrong side, too tight for costs or too wide.
export function dayTrade(signal, entry) {
  const { setup, stop } = signal, risk = (setup.side * (entry - stop)) / entry, [lo, hi] = RISK[setup.kind];
  if (!(risk > lo && risk < hi)) return null;
  return { side: setup.side, entry, stop, target: entry + setup.side * TARGET_R * Math.abs(entry - stop), risk };
}

// Walks a day trade through its bars. If one bar holds both the stop and the
// target, the stop is assumed. Returns null while the trade is still open.
// The first bar starts at the entry, so its open cannot be past the stop unless
// `held` says the trade was already open before it.
export function walkDay(day, from, trade, held = false) {
  const { side, stop, target } = trade;
  for (let i = from; i < day.c.length; i++) {
    if (!Number.isFinite(day.c[i])) continue;
    const [o, worst, best] = [day.o[i], side > 0 ? day.l[i] : day.h[i], side > 0 ? day.h[i] : day.l[i]];
    if (side * (worst - stop) <= 0) return { exit: (held || i > from) && side * (o - stop) < 0 ? o : stop, bar: i, why: 'stop' };
    if (side * (best - target) >= 0) return { exit: target, bar: i, why: 'target' };
    if (i >= LAST_BAR) return { exit: day.c[i], bar: i, why: 'time' };
  }
  return null;
}

// ---- swing trades ----------------------------------------------------------
// A series is { o, h, l, c, v, d? } of daily arrays without gaps; d is shares delivered.

function rolling(a, n, pick, min = n) { // highest or lowest of the last n
  const out = [], q = []; let count = 0;
  for (let i = 0; i < a.length; i++) {
    while (q.length && !pick(a[q.at(-1)], a[i])) q.pop();
    q.push(i); count++;
    if (q[0] <= i - n) q.shift();
    out.push(count >= min ? a[q[0]] : NaN);
  }
  return out;
}
const highest = (a, n) => rolling(a, n, (x, y) => x > y);
const lowest = (a, n) => rolling(a, n, (x, y) => x < y);
export function average(a, n) {
  let s = 0;
  return a.map((x, i) => { s += x - (i >= n ? a[i - n] : 0); return i >= n - 1 ? s / n : NaN; });
}

export function swingFeatures(s) {
  const { o, h, l, c, v } = s, n = c.length;
  const tr = c.map((_, i) => (i ? Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])) : h[i] - l[i]));
  const f = { ...s, n, atr: average(tr, 14), s20: average(c, 20), s50: average(c, 50), s200: average(c, 200), vavg: average(v, 20), davg: s.d ? average(s.d, 20) : null,
    hh10: highest(h, 10), ll10: lowest(l, 10), hh20: highest(h, 20), hh55: highest(h, 55), hh250: highest(h, 250), rng7: lowest(h.map((x, i) => x - l[i]), 7) };
  f.volat = f.atr.map((x, i) => x / c[i]); f.volatMax = highest(f.volat.map((x) => (Number.isFinite(x) ? x : 0)), 60);
  f.rsi2 = c.map((x, i) => {
    if (i < 2) return NaN;
    const a = x - c[i - 1], b = c[i - 1] - c[i - 2], up = Math.max(a, 0) + Math.max(b, 0), dn = Math.max(-a, 0) + Math.max(-b, 0);
    return dn ? 100 - 100 / (1 + up / dn) : 100;
  });
  f.dvol = v.map((_, i) => { let m = 0; for (let k = Math.max(1, i - 10); k < i; k++) if (c[k] < c[k - 1]) m = Math.max(m, v[k]); return m; });
  // Swing points: a bar beyond the 3 bars on each side, so known only 3 bars later.
  f.swingHi = Array(n).fill(NaN); f.swingLo = Array(n).fill(NaN);
  let hi = NaN, lo = NaN;
  for (let i = 0; i < n; i++) {
    const p = i - 3;
    if (p >= 3) {
      let top = true, low = true;
      for (let k = p - 3; k <= i; k++) { if (h[k] > h[p]) top = false; if (l[k] < l[p]) low = false; }
      if (top) hi = h[p]; if (low) lo = l[p];
    }
    f.swingHi[i] = hi; f.swingLo[i] = lo;
  }
  f.bos = c.map((x, i) => x > f.swingHi[i] && c[i - 1] <= f.swingHi[i - 1]);
  f.up = c.map((x, i) => x > f.s200[i] && f.s50[i] > f.s200[i]);
  // Latest fair value gap (15 days) and order block (20 days), known before today.
  f.gap = Array(n).fill(null); f.block = Array(n).fill(null);
  let g = null, b = null;
  for (let i = 0; i < n; i++) {
    f.gap[i] = g && i - g.i <= 15 ? g : null; f.block[i] = b && i - b.i <= 20 ? b : null;
    if (i > 2 && l[i] > h[i - 2] && c[i - 1] - o[i - 1] > f.atr[i - 2]) g = { i, near: l[i], far: h[i - 2] };
    if (f.bos[i] && c[i] - o[i] > f.atr[i - 1]) { for (let k = i - 1; k >= Math.max(0, i - 6); k--) if (c[k] < o[k]) { b = { i, near: h[k], far: l[k] }; break; } }
  }
  f.pos = c.map((x, i) => (x - l[i]) / (h[i] - l[i] || NaN));
  return f;
}
const vol = (f, i, k) => f.v[i] > k * f.vavg[i - 1];
const sweepLow = (f, i) => f.l[i] < f.swingLo[i] && f.c[i] > f.swingLo[i] && f.pos[i] > 0.6 && f.c[i - 1] > f.swingLo[i];
const delivery = (f, i) => f.davg && f.d[i] > 2 * f.davg[i - 1] && vol(f, i, 1.5) && f.c[i] > f.c[i - 1] && f.pos[i] > 0.6;
const SWING_RULES = [
  ['high52-vol', 'New 52-week high, heavy volume', 'Momentum', 'Closes above its 250-day high on twice its usual volume.', (f, i) => f.c[i] > f.hh250[i - 1] && vol(f, i, 2)],
  ['high52', 'New 52-week high', 'Momentum', 'Closes above its 250-day high.', (f, i) => f.c[i] > f.hh250[i - 1]],
  ['break55', '55-day breakout, heavy volume', 'Price action', 'Closes above its 55-day high on 1.5 times usual volume, in an uptrend.', (f, i) => f.c[i] > f.hh55[i - 1] && vol(f, i, 1.5) && f.up[i]],
  ['break20', '20-day breakout, heavy volume', 'Price action', 'Closes above its 20-day high on 1.5 times usual volume, in an uptrend.', (f, i) => f.c[i] > f.hh20[i - 1] && vol(f, i, 1.5) && f.up[i]],
  ['vcp', 'Volatility contraction breakout', 'Price action', 'Breaks a 20-day high out of a tight, quiet range in an uptrend.', (f, i) => f.c[i] > f.hh20[i - 1] && f.volat[i - 1] < 0.75 * f.volatMax[i - 1] && (f.hh10[i - 1] - f.ll10[i - 1]) / f.c[i] < 0.08 && f.up[i]],
  ['nr7', 'Narrowest day of seven, then a breakout', 'Price action', "Closes above the high of the narrowest day in seven, in an uptrend.", (f, i) => f.h[i - 1] - f.l[i - 1] === f.rng7[i - 1] && f.c[i] > f.h[i - 1] && f.up[i]],
  ['pullback', 'Pullback to the 20-day average', 'Trend', 'Dips to its 20-day average and closes back above it, in an uptrend.', (f, i) => f.up[i] && f.s20[i] > f.s50[i] && f.l[i] <= f.s20[i] && f.c[i] > f.s20[i] && f.c[i] > f.o[i] && Math.min(...f.c.slice(i - 5, i)) > f.s50[i]],
  ['rsi2', 'Two-day RSI dip in an uptrend', 'Mean reversion', 'RSI(2) below 10 while the longer trend is up.', (f, i) => f.up[i] && f.rsi2[i] < 10],
  ['pocket', 'Pocket pivot', 'Volume', "Up day on more volume than any down day in ten, near the 20-day average.", (f, i) => f.up[i] && f.c[i] > f.c[i - 1] && f.v[i] > f.dvol[i] && f.c[i] > f.s50[i] && f.l[i] <= f.s20[i] * 1.01],
  ['delivery', 'Delivery spike on an up day', 'Institutional volume', 'Twice the usual shares taken to delivery on a strong up day.', (f, i) => delivery(f, i)],
  ['delivery-up', 'Delivery spike in an uptrend', 'Institutional volume', 'The same delivery spike while the longer trend is up.', (f, i) => delivery(f, i) && f.up[i]],
  ['smc-sweep', 'SMC liquidity sweep of a swing low', 'SMC', 'Dips under the last swing low and closes back above it, near the high.', (f, i) => sweepLow(f, i)],
  ['smc-choch', 'SMC change of character', 'SMC', 'Closes above the last swing high after falling highs and lows.', (f, i) => f.bos[i] && f.swingHi[i - 1] < f.swingHi[i - 11] && f.swingLo[i - 1] < f.swingLo[i - 11]],
  ['smc-bos', 'SMC break of structure', 'SMC', 'Closes above the last swing high in an uptrend.', (f, i) => f.bos[i] && f.up[i]],
  ['smc-fvg', 'SMC fair value gap retest', 'SMC', 'Returns to a recent fair value gap in an uptrend and closes higher.', (f, i) => { const g = f.gap[i]; return Boolean(g) && f.l[i] <= g.near && f.c[i] > g.far && f.c[i] > f.o[i] && f.up[i] && Math.min(...f.c.slice(g.i, i)) > g.far; }],
  ['smc-ob', 'SMC order block retest', 'SMC', 'Returns to the last down bar before a strong break of structure.', (f, i) => { const b = f.block[i]; return Boolean(b) && f.l[i] <= b.near && f.c[i] > b.far && f.c[i] > f.o[i] && f.c[i - 1] > b.near && f.up[i]; }],
];
export const SWING_SETUPS = [...SWING_RULES, ...SMC_SWING].map(([id, name, concept, how, rule, group = SMC_GROUP[id]]) => ({ id: `swing:${id}`, kind: 'swing', extra: !SWING_RULES.some((r) => r[0] === id), name, concept, group, how, side: 1, sideName: 'Buy', rule }));

// Trade levels for a swing signal on day i, given the price paid the next day.
export function swingTrade(f, i, entry) {
  const gap = SWING.stopAtr * f.atr[i];
  return gap > 0 && gap < entry * 0.4 ? { side: 1, entry, stop: entry - gap, target: entry + TARGET_R * gap, risk: gap / entry } : null;
}
export function walkSwing(s, from, trade, held = false) {
  for (let i = from; i < s.c.length; i++) {
    if (s.l[i] <= trade.stop) return { exit: held || i > from ? Math.min(s.o[i], trade.stop) : trade.stop, bar: i, why: 'stop' };
    if (s.h[i] >= trade.target) return { exit: held || i > from ? Math.max(s.o[i], trade.target) : trade.target, bar: i, why: 'target' };
    if (i - from + 1 >= SWING.hold) return { exit: s.c[i], bar: i, why: 'time' };
  }
  return null;
}

// ---- long-term lists -------------------------------------------------------
// `closes[k]` is the close k month-ends ago (0 = the latest); vol is the yearly
// volatility of daily returns; high is the 250-day high.
const over = (x, a, b) => x.closes[a] / x.closes[b] - 1;
export const LONG_SETUPS = [
  ['momentum', '12-month momentum', 'Momentum', 'The 20 strongest shares over the past year, leaving out the latest month. Reviewed monthly.', (xs) => xs.map((x) => over(x, 1, 12))],
  ['momentum-risk', 'Momentum adjusted for risk', 'Momentum', 'Strength over 12 and 6 months, divided by how much the share swings.', (xs) => add(z(xs.map((x) => over(x, 1, 12) / x.vol)), z(xs.map((x) => over(x, 1, 6) / x.vol6)))],
  ['momentum-calm', 'Momentum with low volatility', 'Momentum', 'Strong shares that also swing less.', (xs) => add(z(xs.map((x) => over(x, 1, 12) / x.vol)), z(xs.map((x) => -x.vol)))],
  ['near-high', 'Near the 52-week high', 'Momentum', 'The 20 shares closest to their one-year high.', (xs) => xs.map((x) => x.closes[0] / x.high)],
  ['low-vol', 'Low volatility', 'Low risk', 'The 20 calmest shares.', (xs) => xs.map((x) => -x.vol)],
  ['losers', 'Buying the biggest losers', 'Mean reversion', 'The 20 weakest shares over the past year.', (xs) => xs.map((x) => -over(x, 1, 12))],
].map(([id, name, concept, how, score]) => ({ id: `long:${id}`, kind: 'long', name, concept, how, side: 1, sideName: 'Buy', score }));
function z(a) { const m = mean(known(a)), sd = Math.sqrt(mean(known(a).map((x) => (x - m) ** 2))); return a.map((x) => (x - m) / sd); }
const add = (a, b) => a.map((x, i) => x + b[i]);

// Highest scores first; shares without a full history are left out.
export function rankLong(setup, shares, count = LONG_COUNT) {
  const score = setup.score(shares);
  return shares.map((x, i) => ({ ...x, score: score[i] })).filter((x) => Number.isFinite(x.score)).sort((a, b) => b.score - a.score).slice(0, count);
}

// Month-end view of one share at day i. `ends` are day numbers of month-ends up to i.
export function longView(c, h, ends) {
  const i = ends.at(-1);
  if (ends.length < 13 || i < 250) return null;
  const r = []; for (let k = i - 249; k <= i; k++) r.push(Math.max(-0.25, Math.min(0.25, c[k] / c[k - 1] - 1)));
  const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
  return { closes: ends.slice(-13).reverse().map((e) => c[e]), vol: sd(r), vol6: sd(r.slice(-120)), high: Math.max(...h.slice(i - 249, i + 1)) };
}

export const ALL_SETUPS = [...DAY_SETUPS, ...INDEX_SETUPS, ...SWING_SETUPS, ...LONG_SETUPS];

// ---- the numbers behind a signal ---------------------------------------------
// What the rule saw when it fired, as [label, value, unit]: 'rs' is a price,
// 'x' a multiple, 'pct' a fraction, 'num' a plain number.
export function swingWhy(setup, f, i) {
  const id = setup.id.split(':')[1], close = ['Closing price', f.c[i], 'rs'], volume = ['Shares traded, against its 20-day average', f.v[i] / f.vavg[i - 1], 'x'];
  const trend = [['Average of 50 days', f.s50[i], 'rs'], ['Average of 200 days', f.s200[i], 'rs']], swing = (k, name) => [name, k[i], 'rs'];
  const rows = {
    'high52-vol': () => [close, ['Highest price of the 250 days before', f.hh250[i - 1], 'rs'], volume],
    high52: () => [close, ['Highest price of the 250 days before', f.hh250[i - 1], 'rs'], volume],
    break55: () => [close, ['Highest price of the 55 days before', f.hh55[i - 1], 'rs'], volume, ...trend],
    break20: () => [close, ['Highest price of the 20 days before', f.hh20[i - 1], 'rs'], volume, ...trend],
    vcp: () => [close, ['Highest price of the 20 days before', f.hh20[i - 1], 'rs'], ['Width of the last 10 days', (f.hh10[i - 1] - f.ll10[i - 1]) / f.c[i], 'pct'], ...trend],
    nr7: () => [close, ['High of the narrow day before', f.h[i - 1], 'rs'], ['Range of that day', f.h[i - 1] - f.l[i - 1], 'rs'], ...trend],
    pullback: () => [['Lowest price of the day', f.l[i], 'rs'], ['Average of 20 days', f.s20[i], 'rs'], close, ...trend],
    rsi2: () => [['Two-day RSI', f.rsi2[i], 'num'], close, ...trend],
    pocket: () => [close, volume, ['Shares traded, against the busiest falling day of ten', f.v[i] / f.dvol[i], 'x'], ['Average of 20 days', f.s20[i], 'rs']],
    'smc-sweep': () => [['Last swing low', f.swingLo[i], 'rs'], ['Lowest price of the day', f.l[i], 'rs'], close],
    'smc-choch': () => [['Last swing high', f.swingHi[i], 'rs'], close],
    'smc-bos': () => [['Last swing high', f.swingHi[i], 'rs'], close, ...trend],
    'smc-fvg': () => [['Fair value gap, from', f.gap[i].far, 'rs'], ['Fair value gap, to', f.gap[i].near, 'rs'], ['Lowest price of the day', f.l[i], 'rs'], close],
    'smc-ob': () => [['Order block, from', f.block[i].far, 'rs'], ['Order block, to', f.block[i].near, 'rs'], ['Lowest price of the day', f.l[i], 'rs'], close],
  }[id]?.() ?? (setup.extra ? smcRows(smcSwing(id.slice(4), f, i), 1, ['Lowest price of the day', f.l[i], 'rs'], close) : [close, volume]);
  return [...rows, ['Usual daily move (14 days)', f.atr[i], 'rs']].filter((r) => Number.isFinite(r[1]));
}
// The level swept or broken and the zone retested, for the rules in smc.js.
function smcRows(r, s, wick, close) {
  if (!r) return [close];
  const low = s > 0 ? 'low' : 'high', [a, b] = r.zone ? [s * r.zone.far, s * r.zone.near].sort((x, y) => x - y) : [];
  return [r.swept != null && [`The ${low} that was swept`, s * r.swept, 'rs'], r.zone && ['Zone it returned to, from', a, 'rs'], r.zone && ['Zone it returned to, to', b, 'rs'], r.level != null && ['Level swept or broken', s * r.level, 'rs'], wick, close].filter(Boolean);
}
export function dayWhy(setup, f, i) {
  const id = setup.id.split(':')[1].replace(/-hot$/, ''), s = setup.side, up = s > 0, close = ['Price at the signal', f.c[i], 'rs'], wick = [up ? 'Lowest price of that bar' : 'Highest price of that bar', up ? f.l[i] : f.h[i], 'rs'];
  const busy = ['Volume so far, against usual for the time', f.rv[i], 'x'], bar = ['Volume of that bar, against usual', f.v[i] / f.avgVol[i], 'x'], ahead = ['Move compared with NIFTY', f.rs[i], 'pct'], vwap = ['VWAP', f.vwap[i], 'rs'];
  const open = (n, t) => { const r = range(f, n); return [[`High of 09:15 to ${t}`, r.hi, 'rs'], [`Low of 09:15 to ${t}`, r.lo, 'rs'], close]; }, old = [up ? "Yesterday's high" : "Yesterday's low", up ? f.pdh : f.pdl, 'rs'], swept = [up ? "Yesterday's low" : "Yesterday's high", up ? f.pdl : f.pdh, 'rs'];
  const gap = ['Gap at the open', f.gap, 'pct'], first = ['Opening price', f.open, 'rs'], g = id === 'smc-fvg' ? fvg(f, i, s) : null;
  const rows = {
    orb5: () => open(1, '09:20'), orb15: () => open(3, '09:30'), orb30: () => open(6, '09:45'), 'orb30-vol': () => [...open(6, '09:45'), busy], 'orb15-rs': () => [...open(3, '09:30'), busy, ahead, vwap],
    'pd-break': () => [old, close, bar], 'smc-sweep': () => [swept, wick, close], 'smc-sweep-vol': () => [swept, wick, close, bar],
    'smc-fvg': () => [...(g ? [['Fair value gap, from', g.far, 'rs'], ['Fair value gap, to', g.near, 'rs']] : []), close, vwap],
    'vwap-pull': () => [vwap, wick, close, ahead], 'vwap-stretch': () => [vwap, close], 'gap-go': () => [gap, first, close, busy], 'gap-fade': () => [gap, first, close],
    leader: () => [ahead, vwap, close], late: () => [['Move since yesterday', f.c[i] / f.pdc - 1, 'pct'], ahead, close], 'trend-day': () => [['Move since yesterday', f.c[i] / f.pdc - 1, 'pct'], close],
  }[id]?.() ?? smcRows(smcDay(id.slice(4), f, i, s), s, wick, close);
  if (setup.id.includes('-hot:')) rows.push(busy, ['Usual daily move, of the price', f.atr / f.pdc, 'pct']);
  return [...rows, ['Usual daily move (14 days)', f.atr, 'rs']].filter((r) => Number.isFinite(r[1]) && !(setup.kind === 'options' && (r === vwap || r === busy || r === bar || r === ahead)));
}

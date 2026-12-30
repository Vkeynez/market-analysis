// Candle patterns and support and resistance, written as exact rules so that
// they can be tested on index options. The app does not use them. Like in smc.js, every rule is written once, for buying; for
// selling it runs on prices turned upside down. A rule on bar i uses nothing
// later than bar i.

const NEAR = 0.1;  // two prices this close, in usual daily moves, are one level
const neg = (a) => a.map((x) => -x);
const inTime = (i) => i >= 6 && i < 57; // 09:45 to 14:00

// Joins `n` bars into one. `end` is the 5-minute bar on which each one closes.
function join(days, n) {
  const out = { o: [], h: [], l: [], c: [], end: [] };
  days.forEach((d, k) => {
    for (let i = 0; i + n <= d.c.length; i += n) {
      const cut = (key) => d[key].slice(i, i + n), h = cut('h'), l = cut('l');
      out.o.push(d.o[i]); out.h.push(Math.max(...h)); out.l.push(Math.min(...l)); out.c.push(d.c[i + n - 1]);
      out.end.push(k === days.length - 1 ? i + n - 1 : -1); // -1: an earlier day
    }
  });
  return out;
}

// Levels where price turned at least three times, on two or more of the last ten
// days: turns on 15-minute bars, grouped when they are within NEAR of each other.
export function levels(days, atr) {
  const turns = [];
  days.slice(-10).forEach((d, day) => {
    const { h, l } = join([d], 3);
    for (let p = 2; p < h.length - 2; p++) {
      const around = [p - 2, p - 1, p + 1, p + 2];
      if (around.every((k) => h[p] > h[k])) turns.push({ p: h[p], day });
      if (around.every((k) => l[p] < l[k])) turns.push({ p: l[p], day });
    }
  });
  const out = []; let left = turns.sort((a, b) => a.p - b.p);
  for (;;) {
    let best = [];
    const wide = (a) => a.at(-1).p - a[0].p; // of two groups of one size, the tighter one
    for (const t of left) { const near = left.filter((x) => Math.abs(x.p - t.p) <= (NEAR / 2) * atr); if (near.length > best.length || (near.length === best.length && wide(near) < wide(best) - 1e-9)) best = near; }
    if (best.length < 3) return out;
    if (new Set(best.map((t) => t.day)).size > 1) out.push(best.reduce((s, t) => s + t.p, 0) / best.length);
    left = left.filter((t) => !best.includes(t));
  }
}

function view(f, s) {
  return (f.cache[`pat${s}`] ??= (() => {
    const flip = (d) => (s > 0 ? d : { o: neg(d.o), h: neg(d.l), l: neg(d.h), c: neg(d.c) });
    const today = flip(f), days = [...f.past.slice(-3).map(flip), today], mean = (f.pdh + f.pdl + f.pdc) / 3;
    const signed = (a) => a.map((x) => s * x).sort((a, b) => b - a), step = f.pdc > 35_000 ? 500 : 100, from = Math.round(f.pdc / step) - 15;
    return {
      ...today, atr: f.atr, frames: { 5: join(days, 1), 15: join(days, 3) }, day: turnsToday(today),
      levels: {
        zone: signed(f.cache.levels ??= levels(f.past, f.atr)),
        pivot: signed([mean, 2 * mean - f.pdl, 2 * mean - f.pdh, mean + f.pdh - f.pdl, mean - f.pdh + f.pdl]),
        round: signed(Array.from({ length: 31 }, (_, k) => (from + k) * step)),
        yesterday: signed([f.pdh, f.pdl, f.pdc]),
      },
    };
  })());
}

// Today's own support: two lows at one price, at least four bars apart. A low is
// known two bars later. Gives the level that stood before each bar.
function turnsToday({ h, l, c }) {
  const find = (a, better) => {
    const out = [], seen = []; let level = NaN;
    for (let i = 0; i < c.length; i++) {
      out.push({ level, seen: [...seen] });
      const p = i - 2;
      if (p >= 2 && [p - 2, p - 1, p + 1, p + 2].every((k) => better(a[p], a[k]))) seen.push({ p: a[p], at: p });
    }
    return out;
  };
  return { lows: find(l, (x, y) => x < y), highs: find(h, (x, y) => x > y) };
}
function dayLevel(x, i, kind) {
  const seen = x.day[kind][i].seen, last = seen.at(-1);
  const twin = last && seen.findLast((t) => last.at - t.at >= 4 && Math.abs(t.p - last.p) <= (NEAR / 2) * x.atr);
  return twin ? [(twin.p + last.p) / 2] : [];
}
const at = (x, i, kind) => (kind === 'low' ? dayLevel(x, i, 'lows') : kind === 'high' ? dayLevel(x, i, 'highs') : x.levels[kind]);

// ---- candle patterns -------------------------------------------------------
// `b` are the bars and k the one that has just closed; body and range are the
// usual ones of the 20 bars before the pattern. Each gives the pattern's lowest price.
const PATTERNS = [
  ['engulf', 'Engulfing candle', 'After a fall, a rising candle whose body covers the whole body of the falling one before it.', 2, (b, k, u) => {
    const slack = 0.1 * u.body;
    return b.c[k - 1] < b.o[k - 1] && b.c[k] > b.o[k - 1] && b.o[k] <= b.c[k - 1] + slack && b.c[k] - b.o[k] > Math.max(u.body, b.o[k - 1] - b.c[k - 1]);
  }, true],
  ['pin', 'Pin bar (hammer or shooting star)', 'After a fall, a candle whose lower wick is at least two thirds of its height, closing near its top.', 1, (b, k, u) => {
    const size = b.h[k] - b.l[k];
    return size >= u.range && Math.min(b.o[k], b.c[k]) - b.l[k] >= size * 2 / 3 && b.h[k] - Math.max(b.o[k], b.c[k]) <= size * 0.15;
  }, true],
  ['star', 'Morning or evening star', 'After a fall, a strong falling candle, a small one, then a rising one that closes above the middle of the first.', 3, (b, k, u) => {
    const first = b.o[k - 2] - b.c[k - 2];
    return first > u.body && Math.abs(b.c[k - 1] - b.o[k - 1]) < 0.5 * first && b.c[k] > b.o[k] && b.c[k] > (b.o[k - 2] + b.c[k - 2]) / 2;
  }, true],
  ['soldiers', 'Three soldiers or crows', 'Three rising candles in a row, each at least of usual size and closing near its top.', 3, (b, k, u) => [k - 2, k - 1, k].every((j, n) => b.c[j] - b.o[j] >= 0.8 * u.body && b.h[j] - b.c[j] <= 0.3 * (b.h[j] - b.l[j]) && (!n || b.c[j] > b.c[j - 1])), false],
  ['inside', 'Inside bar breakout', 'A candle that stays within the one before it, then a close above both.', 3, (b, k) => b.h[k - 1] <= b.h[k - 2] && b.l[k - 1] >= b.l[k - 2] && b.c[k] > b.h[k - 2], false],
];
function candle(x, i, minutes, length, test, turn) {
  const b = x.frames[minutes], n = minutes / 5;
  if ((i + 1) % n) return null;
  const k = b.end.indexOf(i), start = k - length + 1;
  if (k < 0 || b.end[start] < 0) return null; // the pattern must be of one day
  const before = Array.from({ length: 20 }, (_, j) => start - 1 - j).filter((j) => j >= 0 && Number.isFinite(b.c[j]));
  if (before.length < 15) return null;
  const usual = (of) => before.reduce((sum, j) => sum + of(j), 0) / before.length;
  if (!test(b, k, { body: usual((j) => Math.abs(b.c[j] - b.o[j])), range: usual((j) => b.h[j] - b.l[j]) })) return null;
  const low = Math.min(...b.l.slice(start, k + 1));
  // A turn needs something to turn from: the lowest price of the six bars before.
  return turn && !(low <= Math.min(...b.l.slice(start - 6, start))) ? null : low;
}
const LEVELS = ['zone', 'pivot', 'yesterday', 'low'];
const atSupport = (x, i, low) => LEVELS.some((kind) => at(x, i, kind).some((v) => Math.abs(low - v) <= (NEAR / 2) * x.atr && x.c[i] > v));

// ---- support and resistance ------------------------------------------------
const touches = (x, i, v) => x.l[i] <= v + 0.02 * x.atr && x.c[i] > v && x.c[i] > x.o[i];
const under = (x, i, v) => Math.min(x.l[i], v - (NEAR / 2) * x.atr);
const bounce = (kind) => (x, i) => { const v = at(x, i, kind).find((p) => touches(x, i, p) && x.c[i - 1] > p); return v === undefined ? null : under(x, i, v); };
const broken = (kind) => (x, i) => (at(x, i, kind).some((v) => x.c[i] > v && x.c[i - 1] <= v && x.c[i] - x.o[i] > 0.05 * x.atr) ? x.c[i] - 0.35 * x.atr : null);
// Price closed above the level within two hours, moved away, and comes back to it.
const retest = (kind) => (x, i) => {
  const v = at(x, i, kind).find((p) => {
    if (!touches(x, i, p) || !(x.c[i - 1] > p)) return false;
    let far = -Infinity;
    for (let k = i - 1; k >= Math.max(1, i - 24); k--) { if (x.c[k] <= p) return false; far = Math.max(far, x.h[k]); if (x.c[k - 1] <= p) return far - p > NEAR * x.atr; }
    return false;
  });
  return v === undefined ? null : under(x, i, v);
};
const SELL = 'When selling, everything is the other way round.';
const WHAT = { zone: 'a level where price turned at least three times in the last ten days', pivot: "one of yesterday's pivot points (P, R1, R2, S1, S2)", round: 'a round number (100 points in NIFTY, 500 in BANK NIFTY)' };
const NAMES = { zone: 'support or resistance zone', pivot: 'pivot point', round: 'round number' };

// Rules in the shape of setups.js: [id, name, concept, how, rule].
const rule = (fn) => (f, i, s) => { if (!inTime(i)) return NaN; const x = view(f, s), low = fn(x, i); return low === null ? NaN : s * low - s * 0.05 * f.atr; };
export const CANDLE_RULES = PATTERNS.flatMap(([id, name, how, length, test, turn]) => [5, 15].flatMap((m) => [
  [`cdl-${id}-${m}`, `${name}, ${m} minutes`, 'Candles', `${how} ${SELL}`, rule((x, i) => candle(x, i, m, length, test, turn))],
  [`cdl-${id}-${m}-sr`, `${name} at a level, ${m} minutes`, 'Candles', `${how} Only when its low is at support: a tested level, a pivot point, or yesterday's high, low or close. ${SELL}`, rule((x, i) => { const low = candle(x, i, m, length, test, turn); return low !== null && atSupport(x, i, low) ? low : null; })],
]));
export const LEVEL_RULES = [
  ...Object.keys(WHAT).flatMap((k) => [
    [`sr-${k}-bounce`, `Bounce off a ${NAMES[k]}`, 'Support and resistance', `Price comes down to ${WHAT[k]} and closes back above it, higher than it opened. ${SELL}`, rule(bounce(k))],
    [`sr-${k}-break`, `Break of a ${NAMES[k]}`, 'Support and resistance', `A strong candle closes above ${WHAT[k]}. ${SELL}`, rule(broken(k))],
    [`sr-${k}-retest`, `Break and retest of a ${NAMES[k]}`, 'Support and resistance', `Price breaks above ${WHAT[k]}, moves away, and holds it on the way back. ${SELL}`, rule(retest(k))],
  ]),
  ['sr-day-bounce', "Third touch of today's support or resistance", 'Support and resistance', `Two lows of today at one price, then a third touch that closes higher. ${SELL}`, rule(bounce('low'))],
  ['sr-day-break', "Break of today's double top or bottom", 'Support and resistance', `Two highs of today at one price, then a strong candle that closes above them. ${SELL}`, rule(broken('high'))],
];
export const PATTERN_SETUPS = [...CANDLE_RULES, ...LEVEL_RULES].flatMap(([id, name, concept, how, fires]) => [1, -1].map((side) => ({ id: `options:${id}:${side > 0 ? 'long' : 'short'}`, kind: 'options', name, concept, how, side, sideName: side > 0 ? 'Buy call' : 'Buy put', rule: fires })));

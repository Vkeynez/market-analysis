// Smart Money Concepts, written as exact rules so that they can be tested.
//
// Every rule is written once, for buying. For selling, the same rule runs on
// prices turned upside down. A rule on bar i uses nothing later than bar i.

const strong = 2; // a strong bar has a body this many times the usual one
const neg = (a) => a.map((x) => -x);

// The bars as a buyer sees them. `s` is 1 to buy and -1 to sell.
function dayView(f, s) {
  const up = s > 0;
  return (f.cache[`smc${s}`] ??= build({
    n: f.c.length, o: up ? f.o : neg(f.o), h: up ? f.h : neg(f.l), l: up ? f.l : neg(f.h), c: up ? f.c : neg(f.c),
    atr: () => f.atr, body: (i) => f.body[i], pdl: up ? f.pdl : -f.pdh, pdh: up ? f.pdh : -f.pdl, trend: f.above20 == null ? null : f.above20 === up,
    vwap: (i) => s * f.vwap[i], side: s,
  }, { pivot: 2, age: 24, memory: 18, near: 0.04 }));
}
function swingView(f) {
  if (f.smc) return f.smc;
  let sum = 0; const size = f.c.map((c, i) => Math.abs(c - f.o[i])), body = size.map((x, i) => { sum += x - (i >= 20 ? size[i - 20] : 0); return sum / Math.min(i + 1, 20); });
  return (f.smc = build({ n: f.n, o: f.o, h: f.h, l: f.l, c: f.c, atr: (i) => f.atr[i - 1], body: (i) => body[i], pdl: NaN, pdh: NaN, side: 1 }, { pivot: 3, age: 25, memory: 12, near: 0.25 }));
}

// Walks the bars once and notes, for each, what was known when it opened (the
// zones) or when it closed (swing points, breaks and sweeps).
function build(x, { pivot, age, memory, near }) {
  const { n, o, h, l, c } = x, list = () => Array(n).fill(null);
  const S = { lo: list(), broke: list(), block: list(), gap: list(), turned: list(), breaker: list(), leg: list(), swept: list(), sweep: list(), equal: list(), dip: list(), both: list() };
  let hi = null, lo = null, lastLo = null, trend = 0, block = null, gap = null, turned = null, breaker = null, leg = null, swept = null, downBlock = null, downGap = null, both = null;
  const fresh = (z, i) => (z && i - z.at <= age ? z : null), left = (z, i) => (z && z.at < i && l[i] <= z.near ? null : z); // a zone counts for its first retest only
  for (let i = 0; i < n; i++) {
    [block, gap, turned, breaker, both, leg] = [block, gap, turned, breaker, both, leg].map((z) => fresh(z, i));
    if (swept && i - swept.at > memory) swept = null;
    S.block[i] = block; S.gap[i] = gap; S.turned[i] = turned; S.breaker[i] = breaker; S.both[i] = both; S.leg[i] = leg; S.swept[i] = swept;
    if (!Number.isFinite(c[i])) continue;
    [block, gap, turned, breaker, both] = [block, gap, turned, breaker, both].map((z) => left(z, i));
    if (leg && c[i] < leg.low) leg = null;
    // Liquidity: a dip under a level that stops lie below, closing back above it.
    const twice = lo && lastLo && !lo.broken && lo.at - lastLo.at >= 4 && Math.abs(lo.p - lastLo.p) <= near * x.atr(i) ? Math.min(lo.p, lastLo.p) : NaN;
    const took = (level) => l[i] < level && c[i] > level;
    S.lo[i] = lo && !lo.broken ? lo : null; S.equal[i] = twice; if (S.lo[i] && took(lo.p)) S.dip[i] = { low: l[i], level: lo.p };
    const which = took(x.pdl) ? ['pd', x.pdl] : took(twice) ? ['eq', twice] : lo && !lo.broken && took(lo.p) ? ['swing', lo.p] : null;
    if (swept && c[i] < swept.low) swept = null;
    if (which) { swept = { at: i, low: l[i], kind: which[0], level: which[1] }; S.sweep[i] = swept; }
    // Structure: closes beyond the last swing high or low.
    if (hi && !hi.broken && c[i] > hi.p) {
      let from = i; for (let k = i; k >= Math.max(0, hi.at); k--) if (l[k] < l[from]) from = k;
      const source = swept;
      leg = { at: i, low: l[from], from, choch: trend < 0, swept: source };
      S.broke[i] = { kind: trend < 0 ? 'choch' : trend > 0 ? 'bos' : 'first', level: hi.p, low: l[from], swept: source };
      for (let k = i - 1; k >= Math.max(0, from - 2); k--) if (c[k] < o[k]) { block = { at: i, near: h[k], far: l[k], choch: trend < 0, swept: source }; break; }
      hi.broken = true; trend = 1;
    }
    if (lo && !lo.broken && c[i] < lo.p) {
      let from = i; for (let k = i; k >= Math.max(0, lo.at); k--) if (h[k] > h[from]) from = k;
      for (let k = i - 1; k >= Math.max(0, from - 2); k--) if (c[k] > o[k]) { downBlock = { at: i, top: h[k], bottom: l[k] }; break; }
      lo.broken = true; trend = -1;
    }
    // A selling block or gap that price closes above becomes a place to buy.
    downBlock = fresh(downBlock, i); downGap = fresh(downGap, i);
    if (downBlock && c[i] > downBlock.top) { breaker = { at: i, near: downBlock.top, far: downBlock.bottom, swept }; downBlock = null; }
    if (downGap && c[i] > downGap.top) { turned = { at: i, near: downGap.top, far: downGap.bottom, swept }; downGap = null; }
    if (i >= 2) {
      const push = (c[i - 1] - o[i - 1]) / x.body(i);
      if (l[i] > h[i - 2] && push > strong) gap = { at: i, near: l[i], far: h[i - 2], swept };
      if (h[i] < l[i - 2] && push < -strong) downGap = { at: i, top: l[i - 2], bottom: h[i] };
    }
    // Where a breaker and a gap overlap, from the bar on which both are there.
    if (breaker && gap && Math.max(breaker.at, gap.at) === i && meet(breaker, gap)) both = { at: i, near: Math.min(breaker.near, gap.near), far: Math.max(breaker.far, gap.far), stop: breaker.far };
    // A swing point is known only `pivot` bars later.
    const p = i - pivot;
    if (p >= pivot) {
      let top = true, low = true;
      for (let k = p - pivot; k <= i; k++) { if (k < p ? h[k] >= h[p] : h[k] > h[p]) top = false; if (k < p ? l[k] <= l[p] : l[k] < l[p]) low = false; }
      if (top) hi = { p: h[p], at: p }; if (low) { lastLo = lo; lo = { p: l[p], at: p }; }
    }
  }
  return Object.assign(x, S);
}

const green = (x, i) => x.c[i] > x.o[i];
const back = (x, i, z) => (z && x.l[i] <= z.near && x.c[i] > z.far && green(x, i) ? z : null);
const under = (x, i, z) => z && z.far;
const meet = (a, b) => a && b && Math.min(a.near, b.near) > Math.max(a.far, b.far);
// The lower half of the last move up, where buyers are said to get a fair price.
function cheap(x, i, from = 0.5, to = 1) {
  const g = x.leg[i]; if (!g || i <= g.at) return null;
  let top = -Infinity; for (let k = g.from; k < i; k++) if (x.h[k] > top) top = x.h[k];
  const near = top - from * (top - g.low), far = top - to * (top - g.low);
  return x.l[i] <= near && x.c[i] > g.low && green(x, i) ? { near, far, low: g.low, swept: g.swept } : null;
}
const breakUp = (x, i, kind) => { const b = x.broke[i]; return b?.kind === kind ? b : null; };

// Each rule gives { stop, zone? , level? } when it fires on bar i, or nothing.
// `zone` and `level` are shown as the reason for the call.
const zoned = (z) => z && { stop: under(null, 0, z), zone: z };
export const GROUPS = { liquidity: 'Liquidity', structure: 'Structure', zones: 'Order blocks and gaps', price: 'Premium and discount', combined: 'Combined' };
const RULES = [
  ['sweep-eq', 'liquidity', 'Equal highs or lows swept', 'Price dips under two matching lows, where many stops wait, and closes back above them.', (x, i) => { const s = x.sweep[i], e = x.equal[i]; return s && x.l[i] < e && x.c[i] > e && green(x, i) ? { stop: x.l[i], level: e } : null; }],
  ['sweep-swing', 'liquidity', 'Last swing high or low swept', 'Price dips under the last swing low and closes back above it.', (x, i) => { const s = x.dip[i]; return s && green(x, i) ? { stop: s.low, level: s.level } : null; }],
  ['sweep-open', 'liquidity', 'Opening range swept (Judas swing)', 'After 09:45, price dips under the low of the first 30 minutes and closes back above it.', (x, i) => { if (i < 6) return null; let low = Infinity; for (let k = 0; k < 6; k++) if (x.l[k] < low) low = x.l[k]; return x.l[i] < low && x.c[i] > low && x.c[i - 1] > low && green(x, i) ? { stop: x.l[i], level: low } : null; }, 'day'],
  ['induce', 'liquidity', 'Inducement into an order block', 'A small low is swept in the same bar that reaches an order block, and price closes back above that low.', (x, i) => { const z = back(x, i, x.block[i]), low = x.lo[i]; return z && low && low.p > z.far && x.l[i] < low.p && x.c[i] > low.p && low.at > z.at ? { stop: z.far, zone: z, level: low.p } : null; }],
  ['bos', 'structure', 'Break of structure', 'Closes above the last swing high while the short trend is already up.', (x, i) => { const b = breakUp(x, i, 'bos'); return b && { stop: b.low, level: b.level }; }],
  ['choch', 'structure', 'Change of character', 'Closes above the last swing high after a falling structure: the first sign of a turn.', (x, i) => { const b = breakUp(x, i, 'choch'); return b && { stop: b.low, level: b.level }; }],
  ['displace', 'structure', 'Displacement', 'A bar with 2.5 times the usual body breaks the last swing high and closes near its top.', (x, i) => { const b = x.broke[i]; return b && x.c[i] - x.o[i] > 2.5 * x.body(i) && x.h[i] - x.c[i] < 0.25 * (x.h[i] - x.l[i]) ? { stop: x.l[i], level: b.level } : null; }],
  ['ob', 'zones', 'Order block retest', 'The first return to the last down bar before a break of structure, closing higher.', (x, i) => zoned(back(x, i, x.block[i]))],
  ['breaker', 'zones', 'Breaker block retest', 'A selling block that price broke through, now holding from above on the first retest.', (x, i) => zoned(back(x, i, x.breaker[i]))],
  ['fvg-first', 'zones', 'Fair value gap, first retest', 'The first return to a gap left by a strong move, closing higher.', (x, i) => zoned(back(x, i, x.gap[i]))],
  ['ifvg', 'zones', 'Inverse fair value gap', 'A selling gap that price closed above, now holding from above on the first retest.', (x, i) => zoned(back(x, i, x.turned[i]))],
  ['discount', 'price', 'Pullback into discount', 'After a break of structure, price comes back to the cheaper half of the move and closes higher.', (x, i) => { const z = cheap(x, i); return z && { stop: z.low, zone: z }; }],
  ['ote', 'price', 'Optimal trade entry, 62 to 79%', 'After a break of structure, price comes back 62 to 79% of the move and closes higher.', (x, i) => { const z = cheap(x, i, 0.62, 0.79); return z && x.l[i] >= z.low && x.c[i] > z.far ? { stop: z.low, zone: z } : null; }],
  ['po3', 'combined', 'Power of three', 'A quiet first hour, a dip under its low, then a close above its middle.', (x, i) => {
    if (i < 12) return null; let top = -Infinity, low = Infinity;
    for (let k = 0; k < 12; k++) { if (x.h[k] > top) top = x.h[k]; if (x.l[k] < low) low = x.l[k]; }
    if (!(top - low < 0.5 * x.atr(i))) return null;
    let dip = Infinity; for (let k = 12; k <= i; k++) if (x.l[k] < dip) dip = x.l[k];
    const half = (top + low) / 2; return dip < low && x.c[i] > half && x.c[i - 1] <= half ? { stop: dip, level: low } : null;
  }, 'day'],
  ['sweep-choch', 'combined', 'Sweep, then change of character', 'Stops are swept first, and price then closes above the last swing high.', (x, i) => { const b = x.broke[i]; return b && b.kind !== 'bos' && b.swept ? { stop: Math.min(b.low, b.swept.low), level: b.level, swept: b.swept.level } : null; }],
  ['sweep-fvg', 'combined', 'Sweep, then fair value gap', 'Stops are swept, a strong move leaves a gap, and price returns to that gap.', (x, i) => { const z = back(x, i, x.gap[i]); return z?.swept ? { ...zoned(z), swept: z.swept.level } : null; }],
  ['choch-ob', 'combined', 'Change of character, then order block', 'The structure turns, and price returns to the order block of that turn.', (x, i) => { const z = back(x, i, x.block[i]); return z?.choch ? zoned(z) : null; }],
  ['ob-fvg', 'combined', 'Order block with a fair value gap', 'Price returns to an order block that overlaps or touches a gap left by the same move.', (x, i) => { const z = back(x, i, x.block[i]), g = x.gap[i]; return z && g && g.far <= z.near + 0.1 * x.atr(i) && g.near >= z.far && Math.abs(g.at - z.at) <= 3 ? zoned(z) : null; }],
  ['unicorn', 'combined', 'Breaker with a fair value gap (unicorn)', 'Price returns to where a breaker block and a fair value gap overlap.', (x, i) => { const z = back(x, i, x.both[i]); return z && { stop: z.stop, zone: z }; }],
  ['trend-ob', 'combined', 'Order block with the bigger trend', 'An order block retest in the direction of the longer trend.', (x, i, up) => (up ? zoned(back(x, i, x.block[i])) : null)],
  ['trend-sweep', 'combined', 'Sweep with the bigger trend', 'Any sweep of a low, only while the longer trend is up.', (x, i, up) => { const s = x.sweep[i]; return up && s && green(x, i) ? { stop: s.low, level: s.level } : null; }],
  ['full', 'combined', 'Full model: sweep, turn, retest', 'Stops are swept, the structure turns, and price returns to the order block or gap in the cheaper half of the move.', (x, i) => { const b = back(x, i, x.block[i]), g = back(x, i, x.gap[i]), z = b?.swept && b.choch ? b : g?.swept && x.leg[i]?.choch ? g : null; return z && cheap(x, i) ? { ...zoned(z), swept: z.swept.level } : null; }],
];
const SELL = 'When selling, everything is the other way round.';
const inTime = (i) => i >= 6 && i < 57; // 09:45 to 14:00
// Shares that are both busy and jumpy: 1.5 times the usual volume for the time
// of day, and a usual daily move above 2% of the price.
export const busy = (f, i) => f.rv[i] > 1.5 && f.atr / f.pdc > 0.02;

const fires = new Map(RULES.map(([id, , , , rule]) => [id, rule]));
export function smcDay(id, f, i, s) { return inTime(i) ? fires.get(id)(dayView(f, s), i, dayView(f, s).trend) || null : null; }
export function smcSwing(id, f, i) { return fires.get(id)(swingView(f), i, f.up[i]) || null; }

// Rules in the shape of setups.js: [id, name, concept, how, rule, group].
export const SMC_DAY = RULES.map(([id, group, name, how]) => [`smc-${id}`, `SMC: ${name}`, 'SMC', `${how} ${SELL}`, (f, i, s) => { const r = smcDay(id, f, i, s); return r ? s * r.stop - s * 0.05 * f.atr : NaN; }, group]);
export const SMC_SWING = RULES.filter((r) => r[5] !== 'day' && !['bos', 'choch', 'ob', 'sweep-swing'].includes(r[0])).map(([id, group, name, how]) => [`smc-${id}`, `SMC: ${name}`, 'SMC', how, (f, i) => Boolean(smcSwing(id, f, i)), group]);

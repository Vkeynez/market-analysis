// The backtest agent's engine: replays the rules in setups.js over past prices,
// takes off costs, and turns the result into a rating.
import { DAY_SETUPS, HOT_SETUPS, INDEX_SETUPS, SWING_SETUPS, LONG_SETUPS, LONG_COUNT, LAST_BAR, history, features, daySignals, dayTrade, walkDay, swingFeatures, swingTrade, walkSwing, longView, rankLong } from './setups.js';
import { EXPIRY_SETUPS, PAIR_SETUPS, BOUNCE_SETUP, expiryTrades } from './expiry.js';
import { price } from './options.js';
import { roundTrip, SLIP } from './costs.js';

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const breathe = () => new Promise((r) => setImmediate(r)); // keeps the web server responsive

// trades: [{ date, ret, edge }] net of costs. Trades on the same dates move
// together, so significance is judged on one average per period, not per trade.
export function measure(trades, period = (d) => d) {
  if (!trades.length) return { trades: 0 };
  const net = trades.map((t) => t.ret), edge = trades.map((t) => t.edge ?? t.ret), groups = new Map();
  trades.forEach((t, i) => { const k = period(t.date); groups.set(k, [...(groups.get(k) ?? []), edge[i]]); });
  const g = [...groups.values()].map(mean), m = mean(g), sd = Math.sqrt(g.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, g.length - 1));
  const gain = net.filter((x) => x > 0).reduce((s, x) => s + x, 0), loss = -net.filter((x) => x < 0).reduce((s, x) => s + x, 0);
  return { trades: net.length, win: net.filter((x) => x > 0).length / net.length, avg: mean(net), edge: mean(edge), pf: loss ? gain / loss : null, t: g.length > 2 && sd ? m / (sd / Math.sqrt(g.length)) : null };
}

// A: made money after costs in both halves, and luck is an unlikely reason.
// B: made money in both halves, but it could still be luck.
// C: mixed or close to zero. D: lost money. -: too few trades to say.
export function grade(all, first, second, min = 100) {
  if (all.trades < min || !first.trades || !second.trades) return '-';
  const held = [first, second].every((x) => x.edge > 0 && x.t > 0);
  if (held) return all.t >= 2 ? 'A' : 'B';
  return all.edge < 0 && (all.t <= -1.5 || (first.edge < 0 && second.edge < 0)) ? 'D' : 'C';
}
export function result(setup, trades, period, min) {
  const sorted = [...trades].sort((a, b) => (a.date < b.date ? -1 : 1)), dates = [...new Set(sorted.map((t) => t.date))];
  const cut = dates[Math.floor(dates.length / 2)];
  const [all, first, second] = [sorted, sorted.filter((t) => t.date < cut), sorted.filter((t) => t.date >= cut)].map((t) => measure(t, period));
  return { id: setup.id, grade: grade(all, first, second, min), from: dates[0], to: dates.at(-1), ...all, first, second };
}

// shares: Map(symbol -> [day]); index: [day] for NIFTY, by the same dates.
// `others` are shares tested only on the rules for busy shares.
export async function testDay(shares, index, others) {
  const trades = await dayTrades(shares, index, others);
  return DAY_SETUPS.map((s) => result(s, trades.get(s.id)));
}
// Every trade of every rule: Map(setup id -> [{ date, ret }]).
export async function dayTrades(shares, index, others = new Map()) {
  const trades = new Map(DAY_SETUPS.map((s) => [s.id, []]));
  const nifty = new Map(index.map((d, i) => [d.date, { day: d, pdc: i ? index[i - 1].c.findLast(Number.isFinite) : NaN }]));
  for (const [days, setups] of [...[...shares.values()].map((d) => [d, DAY_SETUPS]), ...[...others.values()].map((d) => [d, HOT_SETUPS])]) {
    for (let k = 11; k < days.length; k++) {
      const hist = history(days.slice(Math.max(0, k - 21), k)), ref = nifty.get(days[k].date);
      if (!hist || !ref) continue;
      for (const sig of daySignals(features(days[k], hist, ref), setups)) {
        const entry = days[k].o[sig.bar + 1], t = dayTrade(sig, entry), x = t && walkDay(days[k], sig.bar + 1, t);
        if (!x) continue;
        const cost = roundTrip('intraday', 1e5, 1e5) / 1e5 + 2 * SLIP.intraday;
        trades.get(sig.setup.id).push({ date: days[k].date, ret: t.side * (x.exit / entry - 1) - cost });
      }
    }
    await breathe();
  }
  return trades;
}

const DAY = 86400_000;
// Days until the option the app would pick expires: the next Tuesday at least
// three days away, or the last Tuesday of the month for BANK NIFTY.
export function expiryDays(date, monthly) {
  for (let n = 3; ; n++) {
    const d = new Date(Date.parse(date) + n * DAY);
    if (d.getUTCDay() === 2 && (!monthly || new Date(+d + 7 * DAY).getUTCMonth() !== d.getUTCMonth())) return n;
  }
}
// Past option prices by the minute are not public, so each option is priced
// with Black-Scholes at the last India VIX from before the day. vix: Map(date -> value),
// in which some days are missing.
export async function testOptions(indices, vix, setups = INDEX_SETUPS) {
  const trades = await optionTrades(indices, vix, setups);
  return setups.map((s) => result(s, trades.get(s.id), undefined, 60));
}
// Every trade of every rule: Map(setup id -> [{ date, ret }]).
export async function optionTrades(indices, vix, setups = INDEX_SETUPS) {
  const trades = new Map(setups.map((s) => [s.id, []])), known = [...vix].filter(([, v]) => v > 0).sort(([a], [b]) => (a < b ? -1 : 1));
  const before = (date) => { const x = known.findLast(([d]) => d < date); return x && Date.parse(date) - Date.parse(x[0]) <= 10 * DAY ? x[1] : NaN; };
  for (const { days, step, lot, monthly, ivScale } of indices) {
    for (let k = 11; k < days.length; k++) {
      const hist = history(days.slice(Math.max(0, k - 21), k)), iv = before(days[k].date) / 100 * ivScale;
      if (!hist || !(iv > 0)) continue;
      for (const sig of daySignals(features(days[k], hist, null), setups)) {
        const spot = days[k].o[sig.bar + 1], t = dayTrade(sig, spot), x = t && walkDay(days[k], sig.bar + 1, t);
        if (!x) continue;
        const type = t.side > 0 ? 'CE' : 'PE', strike = Math.round(spot / step) * step, n = expiryDays(days[k].date, monthly);
        const years = (bar) => (n + (LAST_BAR + 4 - bar) * 5 / 1440) / 365; // left as the bar ends; the entry is as the signal bar ends
        const buy = price(type, spot, strike, years(sig.bar), iv) * (1 + SLIP.options), sell = price(type, x.exit, strike, years(x.bar), iv) * (1 - SLIP.options);
        trades.get(sig.setup.id).push({ date: days[k].date, ret: (lot * (sell - buy) - roundTrip('options', lot * buy, lot * sell)) / (lot * buy) });
      }
    }
    await breathe();
  }
  return trades;
}

export function testExpiry(indices, vixBefore, model) {
  const t = expiryTrades(indices, vixBefore, model, (b, s) => roundTrip('options', b, s));
  return [...EXPIRY_SETUPS, ...PAIR_SETUPS, BOUNCE_SETUP].map((s) => result(s, t.get(s.id), undefined, 60));
}

const SWING_COST = roundTrip('delivery', 5e4, 5e4) / 5e4 + 2 * SLIP.delivery;
const month = (d) => d.slice(0, 7);

// series: [{ symbol, date, o, h, l, c, v, d?, ok? }]; ok marks days when the
// share was among the liquid ones being tested.
// `from` leaves out trades that began before it.
export async function testSwing(series, from = '') {
  const trades = new Map(SWING_SETUPS.map((s) => [s.id, []]));
  // Average share over the same days, so a rising market is not taken for skill.
  const move = new Map();
  for (const s of series) for (let i = 1; i < s.c.length; i++) {
    if (s.ok && !s.ok[i]) continue;
    const m = move.get(s.date[i]) ?? { n: 0, day: 0, rest: 0 };
    m.n++; m.day += clip(s.c[i] / s.c[i - 1] - 1); m.rest += clip(s.c[i] / s.o[i] - 1); move.set(s.date[i], m);
  }
  let level = 0; const dates = [...move.keys()].sort(), at = new Map();
  for (const d of dates) { const m = move.get(d); level += Math.log1p(m.day / m.n); at.set(d, { level, rest: Math.log1p(m.rest / m.n) }); }
  for (const s of series) {
    const f = swingFeatures(s);
    for (const setup of SWING_SETUPS) {
      let busy = -1;
      for (let i = 201; i < f.n - 1; i++) {
        if (i < busy || (s.ok && !s.ok[i]) || !setup.rule(f, i)) continue;
        const t = swingTrade(f, i, f.o[i + 1]), x = t && walkSwing(f, i + 1, t);
        if (!x) continue;
        busy = x.bar;
        const a = at.get(s.date[i + 1]), b = at.get(s.date[x.bar]);
        if (!a || !b || s.date[i + 1] < from) continue;
        const ret = x.exit / t.entry - 1 - SWING_COST;
        trades.get(setup.id).push({ date: s.date[i + 1], ret, edge: ret - (Math.exp(a.rest + b.level - a.level) - 1) });
      }
    }
    await breathe();
  }
  return SWING_SETUPS.map((s) => result(s, trades.get(s.id), month));
}
const clip = (x) => Math.max(-0.25, Math.min(0.25, x));

// Holds the top 20 of each list from one month-end to the next. The edge is
// against holding every share on the list equally.
export async function testLong(series) {
  const all = [...new Set(series.flatMap((s) => s.date))].sort(), ends = all.filter((d, i) => i + 1 < all.length && month(d) !== month(all[i + 1]));
  const shares = series.map((s) => { const at = new Map(s.date.map((d, i) => [d, i])); return { s, idx: ends.map((e) => at.get(e) ?? -1) }; });
  const trades = new Map(LONG_SETUPS.map((s) => [s.id, []])), held = new Map(LONG_SETUPS.map((s) => [s.id, new Set()]));
  for (let m = 12; m < ends.length - 1; m++) {
    const views = [];
    for (const { s, idx } of shares) {
      const e = idx.slice(m - 12, m + 1), i = idx[m];
      if (e.includes(-1) || idx[m + 1] < 0 || (s.ok && !s.ok[i])) continue;
      const v = longView(s.c, s.h, e);
      if (v) views.push({ symbol: s.symbol, ...v, next: Math.max(-0.6, Math.min(1.5, s.c[idx[m + 1]] / s.c[i] - 1)) });
    }
    if (views.length < 60) continue;
    const market = mean(views.map((v) => v.next));
    for (const setup of LONG_SETUPS) {
      const top = rankLong(setup, views), old = held.get(setup.id), fresh = top.filter((x) => !old.has(x.symbol)).length / LONG_COUNT;
      held.set(setup.id, new Set(top.map((x) => x.symbol)));
      const ret = mean(top.map((x) => x.next)) - fresh * SWING_COST;
      trades.get(setup.id).push({ date: ends[m], ret, edge: ret - market, market });
    }
    await breathe();
  }
  const yearly = (r) => (r.length ? r.reduce((p, x) => p * (1 + x), 1) ** (12 / r.length) - 1 : null);
  return LONG_SETUPS.map((s) => {
    const t = trades.get(s.id); let peak = 1, eq = 1, fall = 0;
    for (const x of t) { eq *= 1 + x.ret; peak = Math.max(peak, eq); fall = Math.min(fall, eq / peak - 1); }
    return { ...result(s, t, undefined, 24), yearly: yearly(t.map((x) => x.ret)), market: yearly(t.map((x) => x.market)), worstFall: fall };
  });
}

// ---- turning price feeds into days ----
// candles: [[time with +05:30, o, h, l, c, v]] of 5 minutes, in any order.
export function toDays(candles) {
  const days = new Map();
  for (const [t, o, h, l, c, v] of candles) {
    const bar = (Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16)) - 555) / 5;
    if (!(bar >= 0 && bar < 75) || !Number.isInteger(bar)) continue;
    const date = t.slice(0, 10);
    let d = days.get(date);
    if (!d) { d = { date }; for (const k of 'ohlcv') d[k] = Array(75).fill(NaN); days.set(date, d); }
    d.o[bar] = o; d.h[bar] = h; d.l[bar] = l; d.c[bar] = c; d.v[bar] = v;
  }
  return [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

// Turns live prices into the trading calls on the page. It works only while
// someone is looking or the paper agent is on.
import { explain } from './net.js';
import * as feeds from './feeds.js';
import * as provider from './provider.js';
import { DAY_SETUPS, INDEX_SETUPS, SWING_SETUPS, LONG_SETUPS, SWING, LONG_COUNT, TARGET_R, history, features, daySignals, dayTrade, walkDay, swingFeatures, swingTrade, walkSwing, longView, rankLong } from './setups.js';
import { toDays } from './backtest.js';
import { chainSummary, impliedVol, price } from './options.js';
import { session, ist, barTime, toMs, prevTradingDay, OPEN, CLOSE } from './clock.js';

const { INDEX } = feeds;
const IDLE_MS = 15 * 60_000;
const shift = (date, days) => new Date(Date.parse(date) + days * 86400_000).toISOString().slice(0, 10);
const round = (x, step = 0.05) => Math.round(x / step) * step;
const STALE_MS = 3 * 60_000; // a price older than this is not used for a trade
const HERO = { from: 10 * 60, to: 13 * 60 + 30, min: 5, max: 20, spread: 0.1 };

export class Engine {
  constructor({ shares, universe, ratings, source = feeds, daily = (s) => provider.candles(s, 'daily'), now = Date.now }) {
    Object.assign(this, { shares, universe, ratings, source, daily, now });
    this.keys = [...Object.entries(INDEX).map(([symbol, x]) => ({ symbol, key: x.key, name: x.name })), ...shares.map((s) => ({ symbol: s.symbol, key: `NSE_EQ|${s.isin}`, name: s.name }))];
    this.past = new Map(); this.days = new Map(); this.series = new Map(); this.fetched = new Map(); this.chains = new Map(); this.expiries = {}; this.lots = {};
    this.holidays = new Set(); this.context = {}; this.problems = {}; this.next = {}; this.seen = 0; this.keepOn = false;
    this.calls = { intraday: [], options: [], hero: { calls: [], note: 'Loading…' }, swing: [], long: null };
  }

  start() { const loop = async () => { await this.tick().catch((e) => console.error('Calls:', e)); this.timer = setTimeout(loop, 5000); }; loop(); }
  watch() { this.seen = this.now(); }
  grade(id) { return this.ratings.setups[id]?.grade ?? '-'; }
  session() { return session(this.now(), this.holidays); }

  // Runs a job when it is due; a failed one is tried again after a minute. A job
  // that got only part of its data returns { again, warn } to be run again sooner.
  async due(name, everyMs, job) {
    if ((this.next[name] ?? 0) > this.now()) return false;
    try {
      const r = await job(); this.next[name] = this.now() + (r?.again ?? everyMs);
      if (r?.warn) this.problems[name] = r.warn; else delete this.problems[name];
      return true;
    }
    catch (e) { this.next[name] = this.now() + 60_000; this.problems[name] = explain(e); console.error(`${name}: ${this.problems[name]}`); return false; }
  }

  async tick() {
    if (!this.keepOn && this.now() - this.seen > IDLE_MS) return;
    await this.due('Holiday list', 86400_000, async () => { this.holidays = new Set(await this.source.holidays()); });
    const s = this.session(), open = s.tradingDay && s.minutes >= OPEN && s.minutes < CLOSE + 20;
    if (this.date !== s.date) { this.date = s.date; this.dailyMissing = null; for (const k of ['Earlier prices', 'Prices', 'Daily prices', 'Market reports', 'Lot sizes']) delete this.next[k]; }
    await this.due('Earlier prices', 86400_000, () => this.loadPast(s));
    // New 5-minute bars are fetched a few seconds after each one closes.
    const bar = Math.floor((s.minutes - OPEN) / 5);
    if (open && bar !== this.bar) { this.bar = bar; this.next.Prices = this.now() + 4000; }
    const fresh = await this.due('Prices', open ? 60_000 : 3600_000, () => this.loadToday());
    const chains = await this.due('Option chain', open ? 120_000 : 3600_000, () => this.loadChains(s.date));
    if (fresh || chains) this.dayCalls();
    const daily = await this.due('Daily prices', 6 * 3600_000, () => this.loadDaily(s));
    if (daily) this.dailyCalls();
    if (s.tradingDay && s.minutes >= CLOSE + 30 && this.closedFor !== s.date) { this.closedFor = s.date; this.dailyMissing = null; delete this.next['Daily prices']; }
    await this.due('Lot sizes', 86400_000, async () => { this.lots = await this.source.lotSizes(); });
    await this.due('Market reports', 3600_000, () => this.loadReports(s));
    this.updated = this.now();
  }

  // The day before the current session must be there: its high, low and close
  // are used by many rules. The source adds it only some hours after midnight.
  hasYesterday(symbol, date = this.date) { return (this.past.get(symbol)?.at(-1)?.date ?? '') >= this.yesterday(date); }
  yesterday(date) {
    const want = prevTradingDay(date, this.holidays);
    if (this.holidays.size) return want;
    // Without the holiday list, take the latest day that NIFTY has.
    return this.past.get('NIFTY')?.at(-1)?.date ?? want;
  }
  async loadPast(s) {
    const from = shift(s.date, -30), to = shift(s.date, -1), want = prevTradingDay(s.date, this.holidays);
    const need = this.keys.filter((k) => (this.past.get(k.symbol)?.at(-1)?.date ?? '') < want || this.past.get(k.symbol)[0].date < shift(from, -5));
    const got = await feeds.pool(need, 4, (k) => this.source.past5(k.key, from, to));
    need.forEach((k, i) => { if (got[i]?.length) this.past.set(k.symbol, toDays(got[i])); });
    this.next.Prices = 0;
    if (!this.past.has('NIFTY')) throw new Error('NIFTY prices did not load.');
    const late = need.filter((k) => (this.past.get(k.symbol)?.at(-1)?.date ?? '') < want);
    if (!late.length) return;
    const matters = s.tradingDay && s.minutes >= OPEN - 15;
    return { again: matters ? (late.length > 10 ? 5 : 1) * 60_000 : 10 * 60_000, warn: matters ? `Prices for ${want} are missing for ${late.length === this.keys.length ? 'everything' : late.slice(0, 4).map((k) => k.name).join(', ')}${late.length > 4 && late.length < this.keys.length ? ` and ${late.length - 4} more` : ''}.` : undefined };
  }
  async loadToday() {
    const asked = this.now();
    const got = await feeds.pool(this.keys, 4, (k) => this.source.today5(k.key));
    this.keys.forEach((k, i) => {
      if (!got[i] || !this.past.has(k.symbol)) return;
      // Complete days seen live are kept until the history has them.
      const by = new Map((this.days.get(k.symbol) ?? []).filter((d) => Number.isFinite(d.c[74])).map((d) => [d.date, d]));
      for (const d of [...this.past.get(k.symbol), ...toDays(got[i])]) by.set(d.date, d);
      this.days.set(k.symbol, [...by.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-30));
      this.fetched.set(k.symbol, asked);
    });
    const failed = this.keys.filter((k, i) => !got[i]);
    if (failed.some((k) => k.symbol === 'NIFTY')) throw new Error('NIFTY prices did not load.');
    if (failed.length) return { again: 30_000, warn: `No new prices for ${failed.slice(0, 4).map((k) => k.name).join(', ')}${failed.length > 4 ? ` and ${failed.length - 4} more` : ''}.` };
  }
  async loadChains(date) {
    for (const symbol of Object.keys(INDEX)) {
      const list = (this.expiries[symbol] = (await this.source.expiries(symbol)).filter((e) => e >= date));
      const trade = list.find((e) => (Date.parse(e) - Date.parse(date)) / 86400_000 >= 3);
      for (const e of new Set([list[0], trade])) await this.refreshChain(symbol, e, 0);
      this.expiries[`${symbol} trade`] = trade;
    }
  }
  // Gets a new option chain unless the last one was fetched within `maxAge`.
  async refreshChain(symbol, expiry, maxAge = 15_000) {
    const id = `${symbol} ${expiry}`, had = this.chains.get(id);
    if (had && this.now() - had.fetched < maxAge) return;
    this.chains.set(id, { ...await this.source.chain(symbol, expiry), fetched: this.now() });
  }
  async loadDaily(s) {
    // After a full load, only the shares that failed are asked for again.
    const full = !this.dailyMissing || this.now() - this.dailyFull > 6 * 3600_000, items = full ? this.universe : this.dailyMissing;
    if (full) this.dailyFull = this.now();
    const got = await feeds.pool(items, 5, (u) => this.daily(u.symbol));
    const today = s.date, done = !s.tradingDay || s.minutes >= CLOSE + 30;
    items.forEach((u, i) => {
      if (!got[i]) return;
      const bars = got[i].candles.map((c) => ({ ...c, date: ist(c.time * 1000).date })).filter((c) => c.date < today || (done && c.date === today));
      if (bars.length < 60) return;
      this.series.set(u.symbol, { symbol: u.symbol, name: u.name, date: bars.map((b) => b.date), o: bars.map((b) => b.open), h: bars.map((b) => b.high), l: bars.map((b) => b.low), c: bars.map((b) => b.close), v: bars.map((b) => b.volume) });
    });
    const missing = items.filter((u, i) => !got[i]);
    this.dailyMissing = missing.length ? missing : null;
    if (missing.length) return { again: 5 * 60_000, warn: `No daily prices for ${missing.slice(0, 4).map((u) => u.name).join(', ')}${missing.length > 4 ? ` and ${missing.length - 4} more` : ''}.` };
  }
  async loadReports(s) {
    const jobs = { flows: () => this.source.fiiDii() };
    let last = s.tradingDay && s.minutes >= 19 * 60 ? s.date : shift(s.date, -1);
    while ([0, 6].includes(new Date(last).getUTCDay()) || this.holidays.has(last)) last = shift(last, -1);
    if (this.context.participants?.date !== last) jobs.participants = () => this.source.participants(last);
    if (this.context.buildUp?.date !== last) jobs.buildUp = () => this.source.buildUp(last);
    let error;
    for (const [k, job] of Object.entries(jobs)) { try { this.context[k] = await job(); } catch (e) { error = e; } }
    if (error) throw error;
  }

  // The session the calls describe, and how many of its 5-minute bars have closed.
  current() {
    const s = this.session(), nifty = this.days.get('NIFTY'), last = nifty?.at(-1);
    if (!last) return null;
    const live = last.date === s.date && s.minutes < CLOSE;
    const bars = last.c.findLastIndex(Number.isFinite) + 1;
    return { date: last.date, live, closed: live ? this.closedBars('NIFTY', bars) : 75, bars, ageMin: live ? s.minutes - (OPEN + bars * 5 - 5) : null };
  }
  // A bar counts as closed only if its prices were fetched after it closed.
  closedBars(symbol, bars = 75) { return Math.max(0, Math.min(bars, Math.floor((ist(this.fetched.get(symbol) ?? 0).minutes - OPEN) / 5))); }
  // The share's own view of the session: its prices may be older than NIFTY's.
  currentFor(symbol) { const cur = this.current(); return cur?.live ? { ...cur, closed: Math.min(cur.closed, this.closedBars(symbol)) } : cur; }
  priceOf(symbol) { if (this.current()?.live && !(this.now() - this.fetched.get(symbol) < STALE_MS)) return undefined; const cur = this.current(), d = this.days.get(symbol)?.at(-1); return d && d.date === cur?.date ? d.c.findLast(Number.isFinite) : undefined; }

  dayCalls() {
    const cur = this.current();
    if (!cur) return;
    const known = (symbol) => !cur.live || this.hasYesterday(symbol, cur.date) || this.days.get(symbol)?.at(-2)?.date >= this.yesterday(cur.date);
    const nifty = this.days.get('NIFTY'), ref = { day: nifty.at(-1), pdc: nifty.at(-2)?.c.findLast(Number.isFinite) };
    const find = (symbol, name, setups, kind, index) => {
      const days = this.days.get(symbol), day = days?.at(-1), hist = days && known(symbol) && known('NIFTY') && history(days.slice(-22, -1)), mine = this.currentFor(symbol);
      if (!hist || day.date !== cur.date) return [];
      const f = features(day, hist, index), last = day.c.findLast(Number.isFinite);
      return daySignals(f, setups, mine.closed).flatMap(({ setup, bar, stop }) => {
        const next = day.o[bar + 1], entry = Number.isFinite(next) ? next : day.c[bar], t = dayTrade({ setup, stop }, entry);
        if (!t) return [];
        const x = Number.isFinite(next) ? walkDay(cut(day, mine), bar + 1, t) : null;
        const r = (t.side * ((x?.exit ?? last) - entry)) / Math.abs(entry - t.stop);
        return [{ id: `${cur.date}|${setup.id}|${symbol}`, kind, setupId: setup.id, setup: setup.name, how: setup.how, concept: setup.concept, grade: this.grade(setup.id), symbol, name, side: t.side, sideName: setup.sideName, date: cur.date, bar: bar + 1, time: barTime(bar + 1), entry: round(t.entry), stop: round(t.stop), target: round(t.target), last, status: x?.why ?? (cur.live ? 'open' : 'time'), exitTime: x ? barTime(x.bar + 1) : null, r }];
      });
    };
    const latest = (a, b) => b.bar - a.bar || a.name.localeCompare(b.name);
    this.calls.intraday = this.shares.flatMap((s) => find(s.symbol, s.name, DAY_SETUPS, 'intraday', ref)).sort(latest);
    this.calls.options = Object.entries(INDEX).flatMap(([symbol, x]) => find(symbol, x.name, INDEX_SETUPS, 'options', null).map((c) => ({ ...c, option: this.contract(symbol, c) }))).sort(latest);
    this.calls.hero = this.hero(cur);
    for (const symbol of Object.keys(INDEX)) this.context[symbol] = this.indexView(symbol, cur);
  }

  // The option for an index call: at the money, at least three days to expiry.
  contract(symbol, call) {
    const chain = this.chains.get(`${symbol} ${this.expiries[`${symbol} trade`]}`), type = call.side > 0 ? 'CE' : 'PE';
    if (!chain) return null;
    const strike = round(call.entry, INDEX[symbol].step), q = chain.rows.find((r) => r.strike === strike)?.[type];
    if (!q) return null;
    const mid = q.bid && q.ask ? (q.bid + q.ask) / 2 : q.last, years = Math.max(1, toMs(chain.expiry, CLOSE) - this.now()) / (365 * 86400_000);
    const iv = mid ? impliedVol(type, mid, chain.spot, strike, years) : null, at = (level) => (iv ? round(price(type, level, strike, years, iv)) : null);
    return { type, strike, expiry: chain.expiry, lot: this.lots[symbol] ?? INDEX[symbol].lot, bid: q.bid, ask: q.ask, last: q.last, stop: at(call.stop), target: at(call.target), time: chain.time };
  }
  quoteOption(symbol, o) {
    const chain = this.chains.get(`${symbol} ${o.expiry}`), q = chain?.rows.find((r) => r.strike === o.strike)?.[o.type];
    return q ? { ...q, time: chain.time, spot: chain.spot } : null;
  }

  // Cheap NIFTY options on expiry day, only after a real move has started.
  hero(cur) {
    const s = this.session(), expiry = this.expiries.NIFTY?.[0], day = this.days.get('NIFTY')?.at(-1);
    const odds = this.ratings.setups['hero:cheap']?.odds;
    if (!expiry) return { calls: [], note: 'Waiting for the option chain.', odds };
    if (expiry !== s.date) return { calls: [], note: 'No NIFTY expiry today.', nextExpiry: expiry, odds };
    if (!cur.live || s.minutes < HERO.from) return { calls: [], note: cur.live ? 'NIFTY expires today. Checked from 10:00 to 13:30.' : 'NIFTY expires today. The market is not open.', odds };
    if (s.minutes > HERO.to) return { calls: [], note: 'NIFTY expires today. No new hero/zero calls after 13:30.', odds };
    const chain = this.chains.get(`NIFTY ${expiry}`), i = cur.closed - 1;
    if (!chain || i < 9) return { calls: [], note: 'Waiting for the option chain.', odds };
    const { straddle } = chainSummary(chain), hi = Math.max(...day.h.slice(0, 9)), lo = Math.min(...day.l.slice(0, 9)), spot = day.c[i];
    const side = spot > hi ? 1 : spot < lo ? -1 : 0;
    if (!side || side * (spot - day.o[0]) < 0.5 * straddle) return { calls: [], note: 'NIFTY expires today, but it has not broken out of its first-hour range strongly enough.', odds };
    const type = side > 0 ? 'CE' : 'PE';
    const pick = chain.rows.filter((r) => side * (r.strike - spot) > 0 && r[type]?.bid && r[type].ask >= HERO.min && r[type].ask <= HERO.max && (r[type].ask - r[type].bid) / r[type].ask <= HERO.spread && side * (r.strike - spot) + r[type].ask <= straddle)
      .sort((a, b) => side * (a.strike - b.strike))[0];
    if (!pick) return { calls: [], note: 'NIFTY has moved, but no option at ₹5–20 is within reach of its strike.', odds };
    const q = pick[type];
    return { note: null, odds, calls: [{ id: `${s.date}|hero:cheap|NIFTY`, kind: 'hero', setupId: 'hero:cheap', setup: 'Cheap option on expiry day', how: 'NIFTY has broken its first-hour range by at least half the expected move.', concept: 'Expiry', grade: this.grade('hero:cheap'), symbol: 'NIFTY', name: 'NIFTY 50', side, sideName: side > 0 ? 'Buy call' : 'Buy put', date: s.date, bar: i + 1, time: barTime(i + 1), entry: q.ask, stop: 0, target: round(q.ask * 3), last: q.last, status: 'open', option: { type, strike: pick.strike, expiry, lot: this.lots.NIFTY ?? INDEX.NIFTY.lot, bid: q.bid, ask: q.ask, last: q.last, time: chain.time } }] };
  }

  indexView(symbol, cur) {
    const chain = this.chains.get(`${symbol} ${this.expiries[symbol]?.[0]}`), days = this.days.get(symbol), hist = days && history(days.slice(-22, -1)), day = days?.at(-1);
    if (!hist) return null;
    const hi = Math.max(...day.h.slice(0, cur.closed).filter(Number.isFinite)), lo = Math.min(...day.l.slice(0, cur.closed).filter(Number.isFinite));
    return {
      name: INDEX[symbol].name, last: day.c.findLast(Number.isFinite), pdh: hist.pdh, pdl: hist.pdl, atr: hist.atr,
      sweep: lo < hist.pdl ? (hi > hist.pdh ? 'both' : 'low') : hi > hist.pdh ? 'high' : 'none',
      chain: chain ? { ...chainSummary(chain), expiry: chain.expiry, time: chain.time } : null,
    };
  }

  dailyCalls() {
    const calls = [], all = [...this.series.values()], lastDate = all.map((s) => s.date.at(-1)).sort().at(Math.floor(all.length / 2));
    for (const s of all) {
      if (s.date.at(-1) !== lastDate || s.c.length < 205) continue;
      const f = swingFeatures(s), n = s.c.length;
      for (const setup of SWING_SETUPS) {
        for (let i = n - 1; i >= n - 5; i--) {
          if (!setup.rule(f, i)) continue;
          const fresh = i === n - 1, t = swingTrade(f, i, fresh ? s.c[i] : s.o[i + 1]), x = t && !fresh ? walkSwing(s, i + 1, t) : null;
          if (t) calls.push({ id: `${s.date[i]}|${setup.id}|${s.symbol}`, kind: 'swing', setupId: setup.id, setup: setup.name, how: setup.how, concept: setup.concept, grade: this.grade(setup.id), symbol: s.symbol, name: s.name, side: 1, sideName: 'Buy', date: s.date[i], entry: round(t.entry), stop: round(t.stop), target: round(t.target), last: s.c.at(-1), status: x?.why ?? (fresh ? 'new' : 'open'), exitDate: x ? s.date[x.bar] : null, r: ((x?.exit ?? s.c.at(-1)) - t.entry) / (t.entry - t.stop), holdDays: SWING.hold });
          break;
        }
      }
    }
    this.calls.swing = calls.sort((a, b) => (a.date === b.date ? a.name.localeCompare(b.name) : a.date < b.date ? 1 : -1));
    // A list made with many shares missing would name the wrong ones.
    if ((this.dailyMissing?.length ?? 0) <= this.universe.length * 0.03) this.calls.long = this.longList(all, lastDate);
  }

  // The best-rated long-term list, as it stood at the last month-end.
  longList(all, lastDate) {
    const order = 'ABCD-', best = LONG_SETUPS.reduce((m, s) => (order.indexOf(this.grade(s.id)) < order.indexOf(this.grade(m.id)) ? s : m));
    const views = all.flatMap((s) => {
      const ends = s.date.flatMap((d, i) => (i + 1 < s.date.length && d.slice(0, 7) !== s.date[i + 1].slice(0, 7) ? [i] : [])), v = longView(s.c, s.h, ends);
      return v ? [{ symbol: s.symbol, name: s.name, asOf: s.date[ends.at(-1)], since: s.c.at(-1) / s.c[ends.at(-1)] - 1, last: s.c.at(-1), ...v }] : [];
    });
    if (views.length < 60) return null;
    const asOf = views.map((v) => v.asOf).sort().at(-1);
    const rows = rankLong(best, views.filter((v) => v.asOf === asOf)).map((v) => ({ id: `${asOf}|${best.id}|${v.symbol}`, kind: 'long', setupId: best.id, setup: best.name, grade: this.grade(best.id), symbol: v.symbol, name: v.name, side: 1, sideName: 'Buy', entry: v.last, last: v.last, yearReturn: v.closes[1] / v.closes[12] - 1, since: v.since, status: 'open' }));
    return { setupId: best.id, setup: best.name, how: best.how, grade: this.grade(best.id), asOf, prices: lastDate, count: LONG_COUNT, rows };
  }

  list() { return [...this.calls.intraday, ...this.calls.options, ...this.calls.hero.calls, ...this.calls.swing, ...(this.calls.long?.rows ?? [])]; }
  snapshot() { return { now: this.now(), session: this.session(), current: this.current(), updated: this.updated ?? null, calls: this.calls, context: this.context, problems: this.problems, loaded: { day: this.days.has('NIFTY'), daily: this.series.size > 0 }, targetR: TARGET_R }; }
}

// Leaves out the bar still being formed, so a call's result never changes back.
function cut(day, cur) { return cur.live ? { ...day, c: day.c.map((x, i) => (i < cur.closed ? x : NaN)) } : day; }

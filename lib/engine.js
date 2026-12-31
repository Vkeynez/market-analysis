// Turns live prices into the trading calls on the page. It works only while
// someone is looking or the paper agent is on.
import { explain } from './net.js';
import * as feeds from './feeds.js';
import * as provider from './provider.js';
import { DAY_SETUPS, HOT_SETUPS, INDEX_SETUPS, SWING_SETUPS, LONG_SETUPS, SWING, LONG_COUNT, TARGET_R, history, features, daySignals, dayTrade, walkDay, swingFeatures, swingTrade, walkSwing, longView, rankLong, swingWhy, dayWhy } from './setups.js';
import { EXPIRY_SETUPS, STYLES, PAIR_TARGET, BOUNCE, BOUNCE_SETUP, bounce, expirySignal, pickStrike, nearLow } from './expiry.js';
import { toDays } from './backtest.js';
import { chainSummary, impliedVol, price } from './options.js';
import { gently, atOnce } from './gently.js';
import { session, ist, hhmm, barTime, toMs, prevTradingDay, nextTradingDay, OPEN, CLOSE } from './clock.js';

const { INDEX, EXPIRY_ONLY } = feeds, EXPIRING = { ...INDEX, ...EXPIRY_ONLY };
const IDLE_MS = 15 * 60_000;
const shift = (date, days) => new Date(Date.parse(date) + days * 86400_000).toISOString().slice(0, 10);
const round = (x, step = 0.05) => Math.round(x / step) * step;
const SETTLE_MS = 32_000; // the price feed can repeat an unfinished bar for 30 seconds after it closed
const LIVE_MS = 10_000; // how long a quote from Kite counts as live
const CHARTS_PER_MIN = 24; // option charts asked of Upstox each minute, over all NSE indices
const STALE_MS = 3 * 60_000; // a price older than this is not used for a trade
const YAHOO = { NIFTY: '^NSEI', BANKNIFTY: '^NSEBANK', SENSEX: '^BSESN' };

const BUSY = { most: 30, volume: 1.5, move: 0.02, from: 580, to: 845 }; // busy shares outside the NIFTY 50; 09:40 to 14:05

export class Engine {
  constructor({ shares, universe, ratings, store = null, recorder = null, source = feeds, daily = (s) => provider.candles(s, 'daily'), quotes = null, openOf = null, fiveMinutes = null, now = Date.now }) {
    Object.assign(this, { shares, universe, ratings, store, recorder, source, daily, quotes, openOf, fiveMinutes, now });
    this.busy = new Map(); // shares outside the NIFTY 50 with heavy volume and wide daily moves
    this.prices = new Map(); // the latest quote of each share, for showing calls at their price now
    this.keys = [...Object.entries(EXPIRING).map(([symbol, x]) => ({ symbol, key: x.key, name: x.name })), ...shares.map((s) => ({ symbol: s.symbol, key: `NSE_EQ|${s.isin}`, name: s.name }))];
    this.past = new Map(); this.days = new Map(); this.series = new Map(); this.fetched = new Map(); this.chains = new Map(); this.expiries = {}; this.lots = {};
    this.holidays = new Set(); this.picks = new Map(); this.interest = new Map(); this.live = new Map(); this.held = () => []; this.missed = new Set(); this.contracts = new Map(); this.ready = new Map(); this.context = {}; this.problems = {}; this.next = {}; this.seen = 0; this.keepOn = false;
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

  // Runs a slow job without holding up the rest for more than a moment.
  async aside(name, everyMs, job, then) {
    this.running ??= {};
    this.running[name] ??= this.due(name, everyMs, job).then((ok) => (ok ? then?.() : undefined)).finally(() => { delete this.running[name]; });
    let timer; await Promise.race([this.running[name], new Promise((r) => { timer = setTimeout(r, 1500); })]); clearTimeout(timer);
  }

  // The calls are worked out with pauses, one job after the other, so an older one never ends last.
  inTurn(job) { return (this.turn = (this.turn ?? Promise.resolve()).catch(() => {}).then(() => gently(job()))); }

  loadHolidays() { return this.due('Holiday list', 86400_000, async () => { this.holidays = new Set(await this.source.holidays()); }); }

  async tick() {
    if (!this.keepOn && this.now() - this.seen > IDLE_MS && !this.mustRecord()) return;
    await this.loadHolidays();
    const s = this.session(), open = s.tradingDay && s.minutes >= OPEN && s.minutes < CLOSE + 20;
    if (this.date !== s.date) { this.date = s.date; this.dailyMissing = null; this.busy.clear(); for (const k of ['Busy shares', 'Earlier prices', 'Prices', 'Expiry dates', 'Option records', 'Daily prices', 'Market reports', 'Lot sizes']) delete this.next[k]; }
    await this.due('Earlier prices', 86400_000, () => this.loadPast(s));
    // New 5-minute bars are fetched once their closing price is final.
    const bar = Math.floor((s.minutes - OPEN) / 5);
    if (open && bar !== this.bar) { this.bar = bar; this.next.Prices = this.now() - this.fetched.get('NIFTY') < 5 * 60_000 ? Math.max(this.now(), this.finalAt(s)) : 0; this.barShares = true; }
    const fresh = await this.due('Prices', open ? 60_000 : 3600_000, () => this.loadToday(open));
    if (fresh) await this.inTurn(() => this.dayWork());
    if (s.tradingDay && s.minutes >= OPEN) await this.aside('Busy shares', 5 * 60_000, () => this.loadBusy(s), () => this.inTurn(() => this.dayWork()));
    await this.due('Expiry dates', 12 * 3600_000, () => this.loadExpiries(s));
    if (s.tradingDay && s.minutes >= BOUNCE.start && s.minutes < 920 && this.expiringToday(s.date).length) {
      if (fresh) this.next['Expiry options'] = 0;
      await this.due('Expiry options', s.minutes < 840 && ![...this.picks.values()].some((c) => c.status === 'open') ? 120_000 : 30_000, () => this.expiryCalls(s));
      if (s.minutes < 895) await this.due('Option charts', 60_000, () => this.bounceCalls(s)); else delete this.problems['Option charts'];
    } else {
      delete this.problems['Expiry options']; delete this.problems['Option charts'];
      // A call whose option had no buyer at the end is over all the same.
      if (s.minutes >= 920) for (const c of this.picks.values()) if (c.status === 'open') { Object.assign(c, { status: 'time', exitTime: '15:15' }); this.savePicks(); }
      this.heroNote();
    }
    if (this.recorder && s.tradingDay && s.minutes >= CLOSE + 5 && this.expiringToday(s.date).length) await this.aside('Option records', 12 * 3600_000, () => this.recordOptions(s.date));
    await this.aside('Option chain', open ? 120_000 : 3600_000, () => this.loadChains(s.date), () => this.inTurn(() => this.dayWork()));
    await this.aside('Daily prices', 6 * 3600_000, () => this.loadDaily(s), () => this.inTurn(() => this.dailyWork()));
    if (s.tradingDay && s.minutes >= CLOSE + 30 && this.closedFor !== s.date) { this.closedFor = s.date; this.dailyMissing = null; delete this.next['Daily prices']; }
    await this.due('Lot sizes', 86400_000, async () => { this.lots = await this.source.lotSizes(); });
    await this.due('Market reports', 3600_000, () => this.loadReports(s));
    this.updated = this.now();
  }

  // On an expiry day the prices are saved after the close even if nobody is looking.
  mustRecord() {
    const s = this.session();
    return Boolean(this.recorder) && s.tradingDay && s.minutes >= CLOSE + 5 && this.recorded !== s.date && (this.expiryDate !== s.date || this.expiringToday(s.date).length > 0);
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
    const { past } = this;
    await gently((function* () { for (const [i, k] of need.entries()) { if (got[i]?.length) past.set(k.symbol, toDays(got[i])); yield; } })());
    this.next.Prices = 0;
    if (!this.past.has('NIFTY')) throw new Error('NIFTY prices did not load.');
    const late = need.filter((k) => (this.past.get(k.symbol)?.at(-1)?.date ?? '') < want);
    if (!late.length) return;
    const matters = s.tradingDay && s.minutes >= OPEN - 15;
    if (!matters) await this.fillDay(late, want);
    return { again: matters ? (late.length > 10 ? 5 : 1) * 60_000 : 10 * 60_000, warn: matters ? `Prices for ${want} are missing for ${late.length === this.keys.length ? 'everything' : late.slice(0, 4).map((k) => k.name).join(', ')}${late.length > 4 && late.length < this.keys.length ? ` and ${late.length - 4} more` : ''}.` : undefined };
  }
  // After midnight Upstox no longer gives the finished day as today's prices and
  // does not have it as history yet, so until then the indices come from Yahoo.
  // Its share prices differ too much: the same rules gave other calls on them.
  async fillDay(late, want) {
    const need = this.fiveMinutes ? late.filter((k) => k.symbol in YAHOO && !this.days.get(k.symbol)?.some((d) => d.date === want)) : [];
    if (!need.length) return;
    const got = await feeds.pool(need, 4, (k) => this.fiveMinutes(YAHOO[k.symbol])).catch(() => []);
    need.forEach((k, i) => { const d = got[i] && toDays(got[i]).find((x) => x.date === want); if (d?.c.filter(Number.isFinite).length >= 70 && Number.isFinite(d.c[74])) this.days.set(k.symbol, [...(this.days.get(k.symbol) ?? []), { ...d, from: 'Yahoo' }]); });
  }
  // Shares of the NIFTY 200, outside the NIFTY 50, that trade far more than usual
  // for the time of day and usually move over 2% a day. Picked again every five
  // minutes; one that was picked stays for the day while there is room.
  async loadBusy(s) {
    if (!this.quotes || !this.series.size || s.minutes < BUSY.from) return { again: 30_000 };
    let warn;
    // After 14:05 no rule can fire, so a new pick is only for an app opened late.
    if (s.minutes < BUSY.to || !this.busy.size) try { await this.pickBusy(s); } catch (e) { warn = `Busy shares were not picked again: ${explain(e)}`; }
    const done = Math.min(this.finalAt(s), toMs(s.date, CLOSE) + SETTLE_MS + 1000), need = [...this.busy.values()].filter((k) => !(this.fetched.get(k.symbol) >= done)), got = new Set();
    // One share that fails does not stop the rest; if the first few all fail, the source is down.
    await feeds.pool(need, 3, async (k) => { await this.loadShare(k, s); got.add(k.symbol); }).catch(() => {});
    const failed = need.filter((k) => !got.has(k.symbol));
    if (failed.length) warn = `No new prices for ${failed.slice(0, 4).map((k) => k.name).join(', ')}${failed.length > 4 ? ` and ${failed.length - 4} more` : ''}.`;
    // Asked for again just after the next 5-minute bar is final.
    return { again: warn ? 60_000 : s.minutes >= CLOSE ? 3600_000 : Math.max(20_000, this.finalAt(s) + 5 * 60_000 + 4000 - this.now()), warn };
  }
  // Average shares a day over three months: from the quote, or else from the daily prices.
  usualVolume(q) { if (q.avgVolume > 0) return q.avgVolume; const v = this.series.get(q.symbol)?.v.slice(-63).filter((x) => x > 0) ?? []; return v.length > 20 ? v.reduce((a, b) => a + b, 0) / v.length : null; }
  // Fills in the averages that Yahoo's plain prices lack.
  withHistory(q) {
    const c = this.series.get(q.symbol)?.c, mean = (n) => (c?.length >= n ? c.slice(-n).reduce((a, b) => a + b, 0) / n : null);
    return { ...q, avgVolume: q.avgVolume ?? this.usualVolume(q), avg50: q.avg50 ?? mean(50), avg200: q.avg200 ?? mean(200) };
  }
  async pickBusy(s) {
    const mine = new Set(this.shares.map((x) => x.symbol)), others = new Map(this.universe.filter((u) => u.isin && !mine.has(u.symbol)).map((u) => [u.symbol, u]));
    const held = new Set(this.held().map((p) => p.symbol)), done = this.volumeDone(s.minutes), got = await this.quotes([...others.keys()]);
    const list = got.flatMap((q) => {
      const x = this.series.get(q.symbol); if (!x || !(q.volume > 0) || !(this.usualVolume(q) > 0) || ist(q.time * 1000).date !== s.date) return [];
      const n = x.c.length, move = x.c.slice(-14).reduce((t, c, k) => { const i = n - 14 + k; return t + Math.max(x.h[i] - x.l[i], Math.abs(x.h[i] - x.c[i - 1]), Math.abs(x.l[i] - x.c[i - 1])); }, 0) / 14 / x.c.at(-1), volume = q.volume / this.usualVolume(q) / done;
      return volume > BUSY.volume && move > BUSY.move ? [{ symbol: q.symbol, volume, move }] : [];
    }).sort((a, b) => b.volume * b.move - a.volume * a.move).slice(0, BUSY.most);
    const now = new Set(list.map((x) => x.symbol));
    for (const symbol of [...this.busy.keys()]) if (this.busy.size + list.filter((x) => !this.busy.has(x.symbol)).length > BUSY.most && !now.has(symbol) && !held.has(symbol)) this.busy.delete(symbol);
    for (const x of list) if (this.busy.size < BUSY.most || this.busy.has(x.symbol)) { const u = others.get(x.symbol); this.busy.set(x.symbol, { ...x, name: u.name, key: `NSE_EQ|${u.isin}` }); }
  }
  // The history, when it is not there yet, and today's prices of one share.
  async loadShare(k, s) {
    if ((this.past.get(k.symbol)?.at(-1)?.date ?? '') < prevTradingDay(s.date, this.holidays)) { const d = toDays(await this.source.past5(k.key, shift(s.date, -30), shift(s.date, -1))); if (d.length) this.past.set(k.symbol, d); }
    const asked = this.now(), bars = await this.source.today5(k.key);
    if (!this.past.has(k.symbol)) throw new Error('No history.');
    this.keepDay(k.symbol, bars, asked);
  }
  // Complete days seen live are kept until the history has them.
  keepDay(symbol, bars, asked) {
    const by = new Map((this.days.get(symbol) ?? []).filter((d) => Number.isFinite(d.c[74])).map((d) => [d.date, d]));
    for (const d of [...this.past.get(symbol), ...toDays(bars)]) by.set(d.date, d);
    this.days.set(symbol, [...by.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-30));
    this.fetched.set(symbol, asked);
  }
  // Day trades of the paper account in shares outside the NIFTY 50. They are
  // followed every minute whatever the list of busy shares says.
  heldAside() {
    const mine = new Set(this.keys.map((k) => k.symbol)), symbols = new Set(this.held().filter((p) => p.kind === 'intraday' && !mine.has(p.symbol)).map((p) => p.symbol));
    return this.universe.filter((u) => u.isin && symbols.has(u.symbol)).map((u) => ({ symbol: u.symbol, name: u.name, key: `NSE_EQ|${u.isin}` }));
  }
  // The part of a day's shares usually traded by now, from the NIFTY 50.
  volumeDone(minutes) {
    const bar = Math.min(74, Math.max(0, Math.floor((minutes - OPEN) / 5))), parts = [];
    for (const { symbol } of this.shares) for (const d of (this.past.get(symbol) ?? []).slice(-5)) { let all = 0, part = 0; d.v.forEach((v, i) => { if (v > 0) { all += v; if (i < bar) part += v; } }); if (all) parts.push(part / all); }
    return parts.length ? Math.max(0.02, parts.reduce((a, b) => a + b, 0) / parts.length) : Math.max(0.02, bar / 75);
  }
  // When the bar that closed last has its final price.
  finalAt(s) { return toMs(s.date, OPEN + Math.floor((s.minutes - OPEN) / 5) * 5) + SETTLE_MS + 1000; }
  // Upstox allows 2,000 requests in 30 minutes. Indices are asked for every
  // minute, and shares after each bar and once in between.
  async loadToday(open = false) {
    const asked = this.now(), all = !open || this.barShares || !(asked - this.sharesAt < 140_000), held = new Set(this.held().map((p) => p.symbol)), today = this.expiringToday(this.date);
    const keys = all ? this.keys : this.keys.filter((k) => k.symbol in INDEX || today.includes(k.symbol) || held.has(k.symbol) || this.retry?.has(k.symbol));
    if (all) { this.sharesAt = asked; this.barShares = false; }
    const got = await feeds.pool(keys, 4, (k) => this.source.today5(k.key)), extra = this.heldAside(), lost = [];
    await feeds.pool(extra, 3, (k) => this.loadShare(k, this.session()).catch(() => { lost.push(k); }));
    keys.forEach((k, i) => { if (got[i] && this.past.has(k.symbol)) this.keepDay(k.symbol, got[i], asked); });
    const failed = keys.filter((k, i) => !got[i]);
    this.retry = new Set(failed.map((k) => k.symbol)); // only these are asked for again soon
    if (failed.some((k) => k.symbol === 'NIFTY')) throw new Error('NIFTY prices did not load.');
    failed.push(...lost);
    if (failed.length) return { again: 30_000, warn: `No new prices for ${failed.slice(0, 4).map((k) => k.name).join(', ')}${failed.length > 4 ? ` and ${failed.length - 4} more` : ''}.` };
    const wait = open ? this.finalAt(this.session()) - asked : 0;
    if (wait > 0) { this.barShares = true; return { again: wait }; }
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
  async refreshChain(symbol, expiry, maxAge = 15_000, strike) {
    const id = `${symbol} ${expiry}`, had = this.chains.get(id), row = strike && had?.rows.find((r) => r.strike === strike);
    if (had && this.now() - Math.max(had.fetched, row?.fetched ?? 0) < maxAge && (!strike || row)) return;
    let chain;
    // One SENSEX strike costs two requests, the chain sixteen.
    if (symbol === 'SENSEX' && strike && had && this.sensex && this.now() - had.fetched < 65_000) {
      const spot = this.priceOf(symbol), part = await this.source.sensexChain(this.sensex, spot, [strike], this.now());
      if (part.rows[0]) Object.assign(had, { spot, bars: new Map([...(had.bars ?? []), ...(part.bars ?? [])]), time: Math.max(had.time, part.time), rows: [...had.rows.filter((r) => r.strike !== strike), { ...part.rows[0], fetched: this.now() }].sort((a, b) => a.strike - b.strike) });
      return;
    }
    if (symbol === 'SENSEX') {
      const spot = this.priceOf(symbol), atm = Math.round(spot / 100) * 100;
      if (!this.sensex || !(spot > 0)) throw new Error('No SENSEX prices.');
      const strikes = new Set(Array.from({ length: 13 }, (_, i) => atm + (i - 6) * 100));
      for (const c of this.picks.values()) if (c.symbol === symbol && c.status === 'open') for (const o of [c.option, c.other?.option]) if (o) strikes.add(o.strike);
      if (strike) strikes.add(strike);
      chain = await this.source.sensexChain(this.sensex, spot, [...strikes], this.now());
    } else chain = await this.source.chain(symbol, expiry);
    this.chains.set(id, { ...chain, fetched: this.now() });
  }
  async loadDaily(s) {
    // After a full load, only the shares that failed are asked for again.
    const full = !this.dailyMissing || this.now() - this.dailyFull > 6 * 3600_000, items = full ? this.universe : this.dailyMissing;
    if (full) this.dailyFull = this.now();
    const got = await feeds.pool(items, 5, (u) => this.daily(u.symbol));
    const today = s.date, done = !s.tradingDay || s.minutes >= CLOSE + 30;
    const { series } = this;
    await gently((function* () { for (const [i, u] of items.entries()) {
      yield;
      if (!got[i]) continue;
      const bars = got[i].candles.map((c) => ({ ...c, date: ist(c.time * 1000).date })).filter((c) => c.date < today || (done && c.date === today));
      if (bars.length < 60) continue;
      series.set(u.symbol, { symbol: u.symbol, name: u.name, date: bars.map((b) => b.date), o: bars.map((b) => b.open), h: bars.map((b) => b.high), l: bars.map((b) => b.low), c: bars.map((b) => b.close), v: bars.map((b) => b.volume) });
    } })());
    const missing = items.filter((u, i) => !got[i]);
    this.dailyMissing = missing.length ? missing : null;
    const want = s.tradingDay && done ? today : prevTradingDay(today, this.holidays);
    await this.addLastDay(want);
    const short = [...this.series.values()].filter((x) => x.date.at(-1) < want).length;
    if (!missing.length && short > this.series.size / 2) return { again: 15 * 60_000, warn: `Daily prices for ${want} are not out yet, so swing and long-term calls are older than that.` };
    if (missing.length) return { again: 5 * 60_000, warn: `No daily prices for ${missing.slice(0, 4).map((u) => u.name).join(', ')}${missing.length > 4 ? ` and ${missing.length - 4} more` : ''}.` };
  }
  // Yahoo's daily chart can lack the last finished day for hours, while its quote
  // for the share already has that day's prices.
  async addLastDay(want) {
    const before = prevTradingDay(want, this.holidays), short = [...this.series.values()].filter((x) => x.date.at(-1) === before);
    if (!this.quotes || !short.length) return;
    const got = new Map((await this.quotes(short.map((x) => x.symbol)).catch(() => [])).map((q) => [q.symbol, q]));
    // Yahoo's plain prices lack the opening price: it is asked for by itself.
    const lack = this.openOf ? short.filter((x) => { const q = got.get(x.symbol); return q && q.open == null && ist(q.time * 1000).date === want; }) : [], opens = await feeds.pool(lack, 4, (x) => this.openOf(x.symbol)).catch(() => []);
    lack.forEach((x, i) => { if (opens[i]?.date === want) got.set(x.symbol, { ...got.get(x.symbol), open: opens[i].open }); });
    for (const x of short) {
      const q = got.get(x.symbol), last = x.c.at(-1);
      // A previous close that differs means a split or bonus: wait for the chart.
      if (!q || ist(q.time * 1000).date !== want || ![q.open, q.high, q.low, q.price, q.volume].every((v) => v > 0) || Math.abs(q.prevClose / last - 1) > 0.01) continue;
      for (const [k, v] of Object.entries({ date: want, o: q.open, h: q.high, l: q.low, c: q.price, v: q.volume })) x[k].push(v);
    }
  }
  async loadReports(s) {
    const jobs = { flows: () => this.source.fiiDii() };
    let last = s.tradingDay && s.minutes >= 19 * 60 ? s.date : shift(s.date, -1);
    while ([0, 6].includes(new Date(last).getUTCDay()) || this.holidays.has(last)) last = shift(last, -1);
    if (this.context.participants?.date !== last) jobs.participants = () => this.source.participants(last);
    if (this.context.buildUp?.date !== last) jobs.buildUp = () => this.source.buildUp(last);
    let error;
    let refused = false;
    for (const [k, job] of Object.entries(jobs)) { try { this.context[k] = await job(); } catch (e) { if (e.refused) refused = true; else error = e; } }
    this.context.noReports = refused;
    if (error) throw error;
    if (refused) return { again: 5 * 60_000 };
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
  closedBars(symbol, bars = 75) { return Math.max(0, Math.min(bars, Math.floor((ist((this.fetched.get(symbol) ?? 0) - SETTLE_MS).minutes - OPEN) / 5))); }
  // The share's own view of the session: its prices may be older than NIFTY's.
  currentFor(symbol) { const cur = this.current(); return cur?.live ? { ...cur, closed: Math.min(cur.closed, this.closedBars(symbol)) } : cur; }
  priceOf(symbol) { if (this.current()?.live && !(this.now() - this.fetched.get(symbol) < STALE_MS)) return undefined; const cur = this.current(), d = this.days.get(symbol)?.at(-1); return d && d.date === cur?.date ? d.c.findLast(Number.isFinite) : undefined; }

  dayCalls() { atOnce(this.dayWork()); }
  * dayWork() {
    const cur = this.current();
    if (!cur) return;
    const known = (symbol) => !cur.live || this.hasYesterday(symbol, cur.date) || (this.days.get(symbol)?.at(-2)?.date >= this.yesterday(cur.date) && !this.days.get(symbol).at(-2).from);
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
        return [{ id: `${cur.date}|${setup.id}|${symbol}`, kind, setupId: setup.id, ...(setup.extra && { extra: true }), setup: setup.name, how: setup.how, concept: setup.concept, grade: this.grade(setup.id), symbol, name, side: t.side, sideName: setup.sideName, date: cur.date, bar: bar + 1, time: barTime(bar + 1), entry: round(t.entry), stop: round(t.stop), target: round(t.target), last, status: x?.why ?? (cur.live ? 'open' : 'time'), exitTime: x ? barTime(x.bar + 1) : null, exit: x?.exit ?? null, r, why: dayWhy(setup, f, bar) }];
      });
    };
    const latest = (a, b) => b.bar - a.bar || a.name.localeCompare(b.name);
    // The index options come first: they are few, and the agent waits for them.
    const options = [], intraday = [];
    for (const [symbol, x] of Object.entries(INDEX)) { options.push(...find(symbol, x.name, INDEX_SETUPS, 'options', null).map((c) => ({ ...c, option: this.contract(symbol, c) }))); yield; }
    this.calls.options = options.sort(latest);
    for (const [list, setups] of [[this.shares, DAY_SETUPS], [[...this.busy.values()], HOT_SETUPS]]) for (const s of list) { intraday.push(...find(s.symbol, s.name, setups, 'intraday', ref)); yield; }
    this.calls.intraday = intraday.sort(latest);
    for (const symbol of Object.keys(INDEX)) { this.context[symbol] = this.indexView(symbol, cur); yield; }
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
  isLive(symbol, o) { const q = this.live.get(liveKey(symbol, o)); return Boolean(q) && this.now() - q.time < LIVE_MS; }
  quoteOption(symbol, o) {
    const chain = this.chains.get(`${symbol} ${o.expiry}`), q = chain?.rows.find((r) => r.strike === o.strike)?.[o.type];
    if (!q) return null;
    // How much the option moves for each point of the index, from its neighbours.
    const mid = (r) => (r?.[o.type]?.bid && r[o.type].ask ? (r[o.type].bid + r[o.type].ask) / 2 : null), at = chain.rows.findIndex((r) => r.strike === o.strike), a = chain.rows[at - 1], b = chain.rows[at + 1];
    const delta = mid(a) && mid(b) ? Math.min(1, Math.abs(mid(a) - mid(b)) / (b.strike - a.strike)) : 0.5;
    const live = this.live.get(liveKey(symbol, o)), now = live && this.now() - live.time < LIVE_MS;
    return { ...q, time: q.time ?? chain.time, spot: chain.spot, delta, ...(now && { ...live, estimated: false }) };
  }

  // Open interest seen during the last hour, to tell if option writers are leaving.
  noteInterest(symbol, chain) {
    const seen = (this.interest.get(symbol) ?? []).filter((x) => chain.time - x.time < 60 * 60_000);
    if (chain.time > (seen.at(-1)?.time ?? 0)) seen.push({ time: chain.time, oi: new Map(chain.rows.flatMap((r) => ['CE', 'PE'].filter((t) => r[t]?.oi > 0).map((t) => [r.strike + t, r[t].oi]))) });
    this.interest.set(symbol, seen);
  }
  // Change over about 20 minutes, on the strikes within five steps of the price.
  // A buyer of calls gains when call writers buy back. Not backtested: past
  // open interest by the minute is not public.
  writers(symbol, type, spot, step) {
    const seen = this.interest.get(symbol) ?? [], now = seen.at(-1), then = seen.findLast((x) => now.time - x.time >= 15 * 60_000);
    if (!then) return null;
    const near = [...now.oi.keys()].filter((k) => k.endsWith(type) && then.oi.has(k) && Math.abs(parseFloat(k) - spot) <= 5 * step), sum = (x) => near.reduce((a, k) => a + x.oi.get(k), 0);
    return near.length >= 3 ? { change: sum(now) / sum(then) - 1, minutes: Math.round((now.time - then.time) / 60_000) } : null;
  }

  // Which indices expire today, and when each one expires next.
  async loadExpiries(s) {
    const dates = {}, failed = [];
    for (const symbol of Object.keys(EXPIRING)) {
      try {
        if (symbol === 'SENSEX') { this.sensex = await this.source.sensexOptions(s.date); dates[symbol] = this.sensex.expiry; } else dates[symbol] = (await this.source.expiries(symbol)).find((e) => e >= s.date);
      } catch (e) { failed.push(EXPIRING[symbol].name); dates[symbol] = this.expiring?.[symbol]; }
    }
    this.expiring = dates; this.expiryDate = s.date;
    const nse = this.expiringToday(s.date).filter((x) => x !== 'SENSEX');
    if (nse.length && this.source.nseOptions) try { this.contracts = await this.source.nseOptions(s.date, nse); } catch { failed.push('option contracts'); }
    // Calls already shown today come back after a restart.
    const seen = this.picks.size ? [...this.picks.values()] : this.store?.get('expiryCalls') ?? [];
    this.picks = new Map(seen.filter((c) => c.date === s.date).map((c) => [c.id, c])); this.missed.clear();
    this.heroNote();
    if (failed.length) return { again: 5 * 60_000, warn: `No expiry dates for ${failed.join(', ')}.` };
  }
  savePicks() { return this.store?.set('expiryCalls', [...this.picks.values()]); }
  expiringToday(date) { return this.expiryDate === date ? Object.keys(EXPIRING).filter((x) => this.expiring[x] === date) : []; }
  heroNote() {
    const s = this.session(), names = this.expiringToday(s.date).map((x) => EXPIRING[x].name), next = Object.entries(this.expiring ?? {}).filter(([, d]) => d > s.date || (d === s.date && s.minutes >= 915)).map(([x, d]) => ({ name: EXPIRING[x].name, date: d })).filter((x) => x.date !== s.date).sort((a, b) => (a.date < b.date ? -1 : 1));
    const who = `${names.join(' and ')} ${names.length > 1 ? 'expire' : 'expires'} today.`;
    const note = !this.expiring ? 'Waiting for the expiry dates.' : !names.length || !s.tradingDay ? 'No index expires today.' : s.minutes < BOUNCE.start ? `${who} Bounces from an option's own low can come from 12:30, the other signals from 14:00, and the last at 14:55.` : s.minutes < 897 ? `${who} No signal yet.` : `${who} There are no new signals after 14:55.`;
    this.calls.hero = { calls: [...(this.picks?.values() ?? [])].sort((a, b) => b.bar - a.bar || a.name.localeCompare(b.name)), note, today: names, next };
  }

  // Expiry-day signals from 14:00. The option is chosen once, when a signal
  // appears, and its price is followed from then on.
  async expiryCalls(s) {
    const failed = [];
    for (const symbol of this.expiringToday(s.date)) {
      const x = EXPIRING[symbol], day = this.days.get(symbol)?.at(-1), cur = this.currentFor(symbol), spot = this.priceOf(symbol);
      if (!cur?.live || day?.date !== s.date || !(spot > 0)) { failed.push(x.name); continue; }
      const waiting = EXPIRY_SETUPS.some((x) => { const id = `${s.date}|${x.id}|${symbol}`, g = !this.picks.has(id) && !this.missed.has(id) && expirySignal(x, day, cur.closed); return g && cur.closed - g.bar <= 2; });
      try { await this.refreshChain(symbol, s.date, waiting ? 15_000 : 45_000); } catch { failed.push(x.name); continue; }
      const chain = this.chains.get(`${symbol} ${s.date}`), side = { 1: 'CE', '-1': 'PE' };
      this.noteInterest(symbol, chain);
      for (const setup of EXPIRY_SETUPS) {
        const id = `${s.date}|${setup.id}|${symbol}`, sig = !this.picks.has(id) && !this.missed.has(id) && expirySignal(setup, day, cur.closed);
        // Seen too late (the app was closed), its buying price is unknown.
        if (!sig || cur.closed - sig.bar > 2 || chain.time < toMs(s.date, OPEN + (sig.bar + 1) * 5)) continue;
        const type = side[sig.side], ask = (K) => chain.rows.find((r) => r.strike === K)?.[type]?.ask ?? Infinity, strike = pickStrike(setup.style, sig.side, spot, x.step, ask), q = chain.rows.find((r) => r.strike === strike)?.[type];
        // As in the backtest, a signal with no option in the price band is passed over.
        if (!strike && chain.rows.some((r) => r[type]?.ask < STYLES[setup.style].from * spot)) this.missed.add(id);
        if (!q?.bid || !q.ask || (q.time ?? chain.time) < toMs(s.date, OPEN + (sig.bar + 1) * 5)) continue;
        const { target, stop } = STYLES[setup.style], lot = (symbol === 'SENSEX' ? this.sensex.lot : this.lots[symbol]) ?? x.lot;
        this.picks.set(id, { id, kind: 'hero', setupId: setup.id, setup: setup.name, how: setup.how, when: setup.when, concept: setup.concept, grade: this.grade(setup.id), style: setup.style, symbol, name: x.name, side: sig.side, sideName: sig.side > 0 ? 'Buy call' : 'Buy put', date: s.date, bar: sig.bar + 1, time: barTime(sig.bar + 1), entry: q.ask, stop: round(q.ask * stop), target: round(q.ask * target), last: q.last, status: 'open', r: 0, writers: this.writers(symbol, type, spot, x.step), option: { type, strike, expiry: s.date, lot, bid: q.bid, ask: q.ask, last: q.last, estimated: q.estimated, time: q.time ?? chain.time } });
        this.findOther(this.picks.get(id), chain, spot, x.step); this.savePicks();
      }
      for (const c of this.picks.values()) {
        if (c.symbol === symbol && c.status === 'open' && c.style && !c.other && !c.noOther && cur.closed - c.bar < 2 && this.findOther(c, chain, spot, x.step)) this.savePicks();
        if (c.symbol === symbol) this.updateCall(c, s);
      }
    }
    this.heroNote();
    if (failed.length) return { again: 20_000, warn: `No expiry option prices for ${failed.join(', ')}.` };
  }

  updateCall(c, s) {
    const q = c.status === 'open' && this.quoteOption(c.symbol, c.option);
    if (!q?.bid) return;
    const now = q.bid, status = now >= c.target ? 'target' : c.stop && now <= c.stop ? 'stop' : s.minutes >= 915 ? 'time' : 'open';
    Object.assign(c, { last: q.last, status, r: (now - c.entry) / (c.entry - c.stop), option: { ...c.option, bid: q.bid, ask: q.ask, last: q.last, estimated: q.estimated, time: q.time } });
    if (status !== 'open') { c.exitTime = s.time; this.savePicks(); }
  }

  // Watches the options' own charts for a return to the day's major low. One
  // signal a day for calls and one for puts, on each index.
  async bounceCalls(s) {
    const names = this.expiringToday(s.date), failed = [], each = Math.max(1, Math.floor(CHARTS_PER_MIN / 2 / Math.max(1, names.filter((x) => x !== 'SENSEX').length)));
    let wait = false;
    for (const symbol of names) {
      const x = EXPIRING[symbol], cur = this.currentFor(symbol), spot = this.priceOf(symbol), known = symbol === 'SENSEX' ? this.sensex : this.contracts.get(symbol), idOf = (side) => `${s.date}|${BOUNCE_SETUP.id}|${symbol}|${side}`;
      // A side bought on live prices is still checked for ten minutes, to compare.
      const sides = [1, -1].filter((side) => { const p = this.picks.get(idOf(side)); return !p || (p.quick && !p.minute && this.now() - p.at < 10 * 60_000); });
      if (!sides.length) continue;
      if (!cur?.live || !(spot > 0) || !known?.keys.size) { failed.push(x.name); continue; }
      const id = `${symbol} ${s.date}`, typeOf = (side) => (side > 0 ? 'CE' : 'PE');
      try { await this.refreshChain(symbol, s.date, 50_000); } catch { failed.push(x.name); continue; }
      // Cheap options only, the ones nearest the best price first.
      const cheap = (side) => this.chains.get(id).rows.map((r) => ({ side, strike: r.strike, type: typeOf(side), ask: r[typeOf(side)]?.ask })).filter((o) => o.ask >= BOUNCE.from * spot && o.ask <= BOUNCE.to * spot).sort((a, b) => Math.abs(a.ask - BOUNCE.best * spot) - Math.abs(b.ask - BOUNCE.best * spot));
      let list = sides.flatMap((side) => cheap(side).slice(0, symbol === 'SENSEX' ? 20 : each)), charts;
      if (symbol === 'SENSEX') charts = list.map((o) => this.chains.get(id).bars?.get(o.strike + o.type)); // came with the prices
      else { list = list.filter((o) => known.keys.has(o.strike + o.type)); try { charts = await feeds.pool(list, 6, (o) => this.source.minutes(known.keys.get(o.strike + o.type))); } catch { failed.push(x.name); continue; } }
      for (const side of sides) for (const [n, o] of list.entries()) {
        const c = o.side === side && charts[n], newest = c?.length - 1;
        if (!(newest > 30) || this.now() - Date.parse(c[newest][0]) > STALE_MS) continue;
        if (!this.picks.has(idOf(side))) this.watchLow(symbol, side, o, c, known.lot);
        // The turn may be one of the last three minutes: NSE's prices run a minute or two behind.
        const turn = [0, 1, 2].map((k) => newest - k).find((i) => bounce(c.map((b) => b[3]), c.map((b) => b[2]), c.map((b) => b[4]), i, 1)), last = turn ?? newest;
        const g = bounce(c.map((b) => b[3]), c.map((b) => b[2]), c.map((b) => b[4]), last, 1);
        if (!g) continue;
        // The price to pay must be from after the turn, and still near the low.
        if (symbol !== 'SENSEX') await this.refreshChain(symbol, s.date, 15_000).catch(() => {});
        const chain = this.chains.get(id), q = chain.rows.find((r) => r.strike === o.strike)?.[o.type];
        if (!q?.bid || !q.ask || (q.time ?? chain.time) < Date.parse(c[last][0])) { wait = true; continue; }
        if (q.ask > 2.1 * g.near || q.bid <= g.near || !this.inBand(symbol, q.ask)) continue;
        const made = this.picks.get(idOf(side));
        if (made) made.minute = { time: hhmm(s.minutes), price: q.ask, strike: o.strike }; // for comparing the two ways
        else this.addBounce(s, symbol, side, o, g, { ...q, time: q.time ?? chain.time }, known.lot);
        this.savePicks(); break;
      }
    }
    this.heroNote();
    if (failed.length) return { again: 60_000, warn: `No option charts for ${failed.join(', ')}.` };
    if (wait) return { again: 20_000 };
  }
  addBounce(s, symbol, side, o, g, q, lot, more = {}) {
    const x = EXPIRING[symbol], id = `${s.date}|${BOUNCE_SETUP.id}|${symbol}|${side}`;
    this.picks.set(id, { id, kind: 'hero', alone: true, at: this.now(), since: q.time, low: g.major, held: g.near, setupId: BOUNCE_SETUP.id, setup: BOUNCE_SETUP.name, how: BOUNCE_SETUP.how, concept: BOUNCE_SETUP.concept, grade: this.grade(BOUNCE_SETUP.id), symbol, name: x.name, side, sideName: side > 0 ? 'Buy call' : 'Buy put', date: s.date, bar: Math.floor((s.minutes - OPEN) / 5), time: hhmm(s.minutes), entry: q.ask, stop: Math.max(0.05, round(g.near * BOUNCE.under)), target: round(q.ask * BOUNCE.target), last: q.last, status: 'open', r: 0, writers: this.writers(symbol, o.type, this.priceOf(symbol), x.step), option: { type: o.type, strike: o.strike, expiry: s.date, lot: lot ?? this.lots[symbol] ?? x.lot, bid: q.bid, ask: q.ask, last: q.last, estimated: q.estimated, time: q.time }, ...more });
    for (const [k, r] of this.ready) if (r.symbol === symbol && r.side === side) this.ready.delete(k);
  }
  // Keeps an option on the "get ready" list while it trades close to its major low.
  watchLow(symbol, side, o, c, lot) {
    const x = nearLow(c.map((b) => b[3]), c.map((b) => b[2]), c.map((b) => b[4]), c.length - 1, 1), option = { type: o.type, strike: o.strike, expiry: this.date }, key = liveKey(symbol, option), had = this.ready.get(key), live = had?.priced > this.now() - LIVE_MS;
    if (!x) { this.ready.delete(key); return; }
    this.ready.set(key, { symbol, name: EXPIRING[symbol].name, side, option, lot, ...x, last: live ? had.last : c.at(-1)[4], priced: live ? had.priced : null, seen: this.now(), bars: c.map((b) => [Date.parse(b[0]), b[2], b[3], b[4]]), ticks: had?.ticks ?? [] });
  }
  inBand(symbol, ask) { const spot = this.priceOf(symbol); return ask >= BOUNCE.from * spot && ask <= BOUNCE.to * spot; }
  watched() { const s = this.session(); if (s.minutes < BOUNCE.start || s.minutes >= 895) return []; return [...this.ready.values()].filter((r) => r.option.expiry === s.date && this.now() - r.seen < STALE_MS); }
  // Called after each set of live prices: the same rule as on the one-minute
  // charts, but on the minute still running. Returns true if a call was added.
  quick() {
    const s = this.session(); let added = false;
    if (s.state !== 'open') return false;
    for (const c of this.picks.values()) if (this.isLive(c.symbol, c.option)) this.updateCall(c, s);
    for (const r of this.watched()) {
      const q = this.live.get(liveKey(r.symbol, r.option)), now = this.now();
      if (!this.ready.has(liveKey(r.symbol, r.option)) || !q || now - q.time >= LIVE_MS || q.time === r.priced) continue;
      r.ticks = [...r.ticks.filter(([t]) => now - t < 12 * 60_000), [q.time, q.last]]; r.last = q.last; r.priced = q.time;
      // The chart, then the live prices of the minutes it does not finish.
      const from = r.bars.at(-1)[0], bars = r.bars.map((b) => [...b]);
      for (const [t, p] of r.ticks) {
        const m = Math.floor(t / 60_000) * 60_000, b = bars.at(-1);
        if (m < from) continue;
        if (m > b[0]) bars.push([m, p, p, p]); else { b[1] = Math.max(b[1], p); b[2] = Math.min(b[2], p); b[3] = p; }
      }
      const low = bars.map((b) => b[2]), high = bars.map((b) => b[1]), close = bars.map((b) => b[3]), last = bars.length - 1, x = nearLow(low, high, low, last, 1);
      if (x) Object.assign(r, x);
      const g = bounce(low, high, close, last, 1);
      // The buyers must have come up too: one odd trade is not a turn.
      if (!g || q.bid < 1.1 * g.near || q.ask > 2.1 * g.near || (q.ask - q.bid) / q.ask > 0.1 || !this.inBand(r.symbol, q.ask)) continue;
      this.addBounce(s, r.symbol, r.side, r.option, g, q, r.lot, { quick: true }); this.savePicks(); added = true;
    }
    if (added) this.heroNote();
    return added;
  }
  // After the close: saves the day's real option prices, 1.2% either side of the
  // day's range, for testing rules on real prices later.
  async recordOptions(date) {
    const failed = [];
    for (const symbol of this.expiringToday(date)) {
      const x = EXPIRING[symbol], known = symbol === 'SENSEX' ? this.sensex : this.contracts.get(symbol), day = this.days.get(symbol)?.at(-1);
      if (await this.recorder.has(date, symbol)) continue;
      if (!known?.keys.size || known.expiry !== date || day?.date !== date) { failed.push(x.name); continue; }
      const lo = Math.min(...day.l.filter(Number.isFinite)) * 0.988, hi = Math.max(...day.h.filter(Number.isFinite)) * 1.012, names = [...known.keys.keys()].filter((k) => parseFloat(k) >= lo && parseFloat(k) <= hi);
      try {
        const got = await feeds.pool(names, 4, (k) => this.source.minutes(known.keys.get(k)));
        if (got.some((c) => !c)) throw new Error('Some options did not load.');
        await this.recorder.save({ date, symbol, step: x.step, lot: known.lot, index: day, options: Object.fromEntries(names.map((k, i) => [k, got[i].map(([t, ...v]) => [t.slice(11, 16), ...v])])) });
      } catch (e) { console.error(`Option records, ${x.name}:`, e.message); failed.push(x.name); }
    }
    if (!failed.length) this.recorded = date;
    if (failed.length) return { again: 10 * 60_000, warn: `Today's option prices are not saved yet for ${failed.join(', ')}.` };
  }

  // The opposite option, for buying both sides. `noOther` means none fits the price
  // band; without it a price was only missing, and the next refresh tries again.
  findOther(c, chain, spot, step) {
    const type = c.option.type === 'CE' ? 'PE' : 'CE', row = (K) => chain.rows.find((r) => r.strike === K)?.[type];
    const strike = STYLES[c.style].from ? pickStrike(c.style, -c.side, spot, step, (K) => row(K)?.ask ?? Infinity) : c.option.strike, q = row(strike);
    c.noOther = !strike && chain.rows.some((r) => row(r.strike)?.ask < STYLES[c.style].from * spot);
    c.other = q?.bid && q.ask ? { entry: q.ask, sellAt: round((c.entry + q.ask) * PAIR_TARGET), option: { type, strike, expiry: c.option.expiry, lot: c.option.lot } } : null;
    return Boolean(c.other || c.noOther);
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

  // The day a swing signal is bought, and the last day it is held.
  plan(signal) { let day = nextTradingDay(signal, this.holidays); const buyOn = day; for (let k = 1; k < SWING.hold; k++) day = nextTradingDay(day, this.holidays); return { buyOn, until: day }; }

  * dailyWork() {
    const calls = [], all = [...this.series.values()], lastDate = all.map((s) => s.date.at(-1)).sort().at(Math.floor(all.length / 2));
    for (const s of all) {
      yield;
      if (s.date.at(-1) !== lastDate || s.c.length < 205) continue;
      const f = swingFeatures(s), n = s.c.length;
      for (const setup of SWING_SETUPS) {
        for (let i = n - 1; i >= n - 5; i--) {
          if (!setup.rule(f, i)) continue;
          const fresh = i === n - 1, t = swingTrade(f, i, fresh ? s.c[i] : s.o[i + 1]), x = t && !fresh ? walkSwing(s, i + 1, t) : null;
          if (t) calls.push({ id: `${s.date[i]}|${setup.id}|${s.symbol}`, kind: 'swing', setupId: setup.id, ...(setup.extra && { extra: true }), setup: setup.name, how: setup.how, concept: setup.concept, grade: this.grade(setup.id), symbol: s.symbol, name: s.name, side: 1, sideName: 'Buy', date: s.date[i], entry: round(t.entry), stop: round(t.stop), target: round(t.target), last: s.c.at(-1), status: x?.why ?? (fresh ? 'new' : 'open'), exitDate: x ? s.date[x.bar] : null, exit: x?.exit ?? null, bought: fresh ? null : s.date[i + 1], ...this.plan(s.date[i]), why: swingWhy(setup, f, i), r: ((x?.exit ?? s.c.at(-1)) - t.entry) / (t.entry - t.stop), holdDays: SWING.hold });
          break;
        }
      }
    }
    // A list made with many shares missing would name the wrong ones.
    const long = (this.dailyMissing?.length ?? 0) <= this.universe.length * 0.03 ? yield* this.longList(all, lastDate) : this.calls.long;
    this.dailyDate = lastDate; this.calls.long = long;
    this.calls.swing = calls.sort((a, b) => (a.date === b.date ? a.name.localeCompare(b.name) : a.date < b.date ? 1 : -1));
  }

  // The best-rated long-term list, as it stood at the last month-end.
  * longList(all, lastDate) {
    const order = 'ABCD-', best = LONG_SETUPS.reduce((m, s) => (order.indexOf(this.grade(s.id)) < order.indexOf(this.grade(m.id)) ? s : m));
    const views = [];
    for (const s of all) {
      yield;
      const ends = s.date.flatMap((d, i) => (i + 1 < s.date.length && d.slice(0, 7) !== s.date[i + 1].slice(0, 7) ? [i] : [])), v = longView(s.c, s.h, ends);
      if (v) views.push({ symbol: s.symbol, name: s.name, asOf: s.date[ends.at(-1)], since: s.c.at(-1) / s.c[ends.at(-1)] - 1, last: s.c.at(-1), ...v });
    }
    if (views.length < 60) return null;
    const asOf = views.map((v) => v.asOf).sort().at(-1);
    const rows = rankLong(best, views.filter((v) => v.asOf === asOf)).map((v) => ({ id: `${asOf}|${best.id}|${v.symbol}`, kind: 'long', setupId: best.id, setup: best.name, grade: this.grade(best.id), symbol: v.symbol, name: v.name, side: 1, sideName: 'Buy', entry: v.last, last: v.last, yearReturn: v.closes[1] / v.closes[12] - 1, since: v.since, status: 'open' }));
    return { setupId: best.id, setup: best.name, how: best.how, grade: this.grade(best.id), asOf, prices: lastDate, count: LONG_COUNT, rows };
  }

  // A call at the share's price now. The rules themselves keep using finished bars.
  atPrice(c) {
    if (c.kind === 'options') {
      const o = c.option && c.status === 'open' && this.isLive(c.symbol, c.option) && this.live.get(liveKey(c.symbol, c.option));
      return o ? { ...c, priced: o.time, from: 'Kite', option: { ...c.option, bid: o.bid, ask: o.ask, last: o.last, time: o.time } } : c;
    }
    const q = this.prices.get(c.symbol), s = this.session(), t = q && ist(q.time * 1000);
    if (!q || !(q.price > 0) || t.date !== s.date || !['open', 'new'].includes(c.status)) return c;
    if (c.kind === 'intraday' && !(s.state === 'open' && q.time * 1000 > (this.fetched.get(c.symbol) ?? 0))) return c; // the 5-minute price is the newer one
    if (s.state === 'open' ? this.now() / 1000 - q.time > ((q.delayMin ?? 0) + 6) * 60 : s.state !== 'after' || this.dailyDate >= s.date) return c;
    const now = { ...c, last: q.price, priced: q.time * 1000, from: q.source ?? 'Yahoo', late: q.delayMin ?? 0 };
    if (c.kind === 'long') return now;
    // Bought at today's open: the levels move with the price really paid.
    if (c.status === 'new' && c.buyOn === s.date && q.open > 0) { const by = q.open - c.entry; Object.assign(now, { entry: q.open, stop: round(c.stop + by), target: round(c.target + by), bought: s.date, opened: true }); }
    if (c.status === 'open' || now.opened) now.r = (c.side * (q.price - now.entry)) / Math.abs(now.entry - now.stop);
    if (c.kind === 'swing' && (now.opened || c.date < s.date)) now.touched = q.low <= now.stop ? 'stop' : q.high >= now.target ? 'target' : null;
    return now;
  }
  // Shares whose price now is worth asking for.
  wanted() { return [...new Set([...this.calls.swing.filter((c) => ['open', 'new'].includes(c.status) && (!c.extra || this.now() - (this.smcSeen ?? 0) < 5 * 60_000)), ...(this.calls.long?.rows ?? [])].map((c) => c.symbol))]; }

  hasShares() { return this.shares.some((x) => this.days.get(x.symbol)?.at(-1)?.date === this.current()?.date); }
  // The SMC calls of one kind. The words of each rule are in the ratings, once.
  smc(kind) {
    this.watch(); this.smcSeen = this.now();
    const mine = (c) => c.concept === 'SMC' || c.concept?.startsWith('SMC');
    const lists = { intraday: this.calls.intraday, options: this.calls.options, swing: this.calls.swing }, count = Object.fromEntries(Object.entries(lists).map(([k, l]) => [k, l.filter((c) => mine(c) && !c.setupId.includes('-hot:')).length]));
    return { now: this.now(), kind, count, daily: this.dailyDate ?? null, session: this.session(), current: this.current(), loaded: Boolean(kind === 'swing' ? this.dailyDate : kind === 'intraday' ? this.current() && this.hasShares() : this.current()), busy: [...this.busy.values()].map(({ symbol, name, volume, move }) => ({ symbol, name, volume, move })), calls: lists[kind].filter(mine).map((c) => { const { how, concept, setup, ...x } = this.atPrice(c); return x; }) };
  }
  list() { return [...this.calls.intraday, ...this.calls.options, ...this.calls.hero.calls, ...this.calls.swing, ...(this.calls.long?.rows ?? [])]; }
  snapshot() { const at = (c) => this.atPrice(c); return { now: this.now(), daily: this.dailyDate ?? null, session: this.session(), current: this.current(), updated: this.updated ?? null, calls: { ...this.calls, intraday: this.calls.intraday.filter((c) => !c.extra).map(at), options: this.calls.options.map(at), swing: this.calls.swing.filter((c) => !c.extra).map(at), long: this.calls.long && { ...this.calls.long, rows: this.calls.long.rows.map(at) }, hero: { ...this.calls.hero, ready: this.watched().map((r) => ({ name: r.name, option: r.option, low: r.major, last: r.last, live: r.priced > this.now() - LIVE_MS, from: r.near <= 1.3 * r.major ? round(Math.ceil(r.near * BOUNCE.up * 20 - 1e-9) / 20) : null })) } }, context: this.context, problems: this.problems, loaded: { day: this.days.has('NIFTY'), shares: this.hasShares(), daily: this.series.size > 0 }, targetR: TARGET_R }; }
}

export const liveKey = (symbol, o) => `${symbol} ${o.expiry} ${o.strike}${o.type}`;
// Leaves out the bar still being formed, so a call's result never changes back.
function cut(day, cur) { return cur.live ? { ...day, c: day.c.map((x, i) => (i < cur.closed ? x : NaN)) } : day; }

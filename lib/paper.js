// A practice account. Nothing here can reach a broker: fills are worked out
// from public prices, with slippage and all taxes and charges taken off.
import { charge, SLIP } from './costs.js';
import { walkDay, walkSwing, LAST_BAR } from './setups.js';
import { ist, OPEN } from './clock.js';

export const START = 500_000;
const KEEP = 500;
const LIMIT = { open: 10, dayLoss: 0.02, lateR: 0.3, lastEntry: 14 * 60 + 45 };
const COST = { intraday: 'intraday', options: 'options', hero: 'options', swing: 'delivery', long: 'delivery' };
export const DEFAULTS = { on: false, kinds: ['intraday', 'options', 'swing', 'long'], minGrade: 'C', riskPct: 0.5 };

export class Paper {
  constructor(store, engine, { now = Date.now, quote } = {}) {
    Object.assign(this, { store, engine, now, quote });
    this.s = { cash: START, start: START, since: ist(now()).date, positions: [], closed: [], log: [], curve: [], settings: DEFAULTS, ...store.get('paper') };
    this.s.settings = { ...DEFAULTS, ...this.s.settings };
  }
  save() { return this.store.set('paper', this.s); }
  note(text, extra = {}) { this.s.log.unshift({ time: this.now(), text, ...extra }); this.s.log.length = Math.min(this.s.log.length, 200); }

  value(p) { return p.reserved + p.side * (p.last - p.entry) * p.qty; }
  equity() { return this.s.cash + this.s.positions.reduce((s, p) => s + this.value(p), 0); }
  dayStart() { const today = ist(this.now()).date; return this.s.curve.findLast((x) => x.date < today)?.equity ?? this.s.start; }

  // Why a call cannot be taken right now, or null if it can.
  blocked(call, last) {
    const s = this.engine.session(), cur = this.engine.current(), day = ['intraday', 'options', 'hero'].includes(call.kind);
    if (s.state !== 'open') return 'The market is closed.';
    if (!cur?.live || cur.ageMin > 10) return 'Live prices are too old.';
    if (!['open', 'new'].includes(call.status)) return 'This call has already ended.';
    if (day && call.date !== s.date) return 'This call is from an earlier day.';
    if (day && s.minutes >= LIMIT.lastEntry) return 'No new day trades after 14:45.';
    if (this.s.positions.some((p) => p.symbol === call.symbol && (p.kind === call.kind || p.callId === call.id))) return 'Already holding this one.';
    if (this.s.closed.some((p) => p.callId === call.id)) return 'This call was already traded.';
    if (call.kind !== 'long' && this.s.positions.filter((p) => p.kind !== 'long').length >= LIMIT.open) return `Already ${LIMIT.open} open trades.`;
    if (this.equity() < this.dayStart() * (1 - LIMIT.dayLoss)) return 'Down 2% today, so no new trades.';
    if (!(last > 0)) return 'No current price.';
    if (['intraday', 'options', 'swing'].includes(call.kind)) {
      const risk = Math.abs(call.entry - call.stop), move = call.side * (last - call.entry);
      if (move > LIMIT.lateR * risk) return 'The price has already moved too far.';
      if (call.side * (last - call.stop) <= 0.2 * risk) return 'The price is already near the stop.';
    }
    return null;
  }

  async priceNow(call) { return ['intraday', 'options', 'hero'].includes(call.kind) ? this.engine.priceOf(call.symbol) : (await this.quote([call.symbol]))[call.symbol]; }

  async open(call, { by, reason = '' }) {
    const last = await this.priceNow(call), why = this.blocked(call, last);
    if (why) return { ok: false, error: why };
    const cost = COST[call.kind], equity = this.equity(), s = this.engine.session(), o = call.option;
    let entry, qty;
    if (cost === 'options') {
      const q = o && this.engine.quoteOption(call.symbol, o);
      if (!q?.ask || !q.bid || this.now() - q.time > 6 * 60_000) return { ok: false, error: 'No fresh option price.' };
      if ((q.ask - q.bid) / q.ask > (call.kind === 'hero' ? 0.1 : 0.03)) return { ok: false, error: 'The gap between buyers and sellers is too wide.' };
      entry = q.ask; qty = o.lot;
      if (entry * qty > equity * (call.kind === 'hero' ? 0.01 : 0.05)) return { ok: false, error: 'One lot is too large for this account.' };
    } else {
      entry = last * (1 + call.side * SLIP[cost]);
      const cap = equity * { intraday: 0.2, swing: 0.1, long: 0.025 }[call.kind];
      qty = Math.floor(Math.min(cap / entry, call.kind === 'long' ? Infinity : (equity * this.s.settings.riskPct) / 100 / Math.abs(entry - call.stop)));
    }
    const reserved = entry * qty, fee = charge(cost, call.side > 0 || cost === 'options', reserved);
    if (qty < 1) return { ok: false, error: 'The position would be smaller than one share.' };
    if (reserved + fee > this.s.cash) return { ok: false, error: 'Not enough cash.' };
    // Options are always bought, so their value rises with the premium.
    const p = { id: `${this.now()}-${call.symbol}`, callId: call.id, kind: call.kind, setupId: call.setupId, setup: call.setup, grade: call.grade, symbol: call.symbol, name: call.name, sideName: call.sideName, side: cost === 'options' ? 1 : call.side, dir: call.side, qty, entry, last: entry, reserved, fee, stop: call.stop ?? null, target: call.target ?? null, option: o ?? null, date: s.date, bar: Math.floor((s.minutes - OPEN) / 5), time: this.now(), by, reason };
    this.s.cash -= reserved + fee; this.s.positions.push(p);
    this.note(`${call.sideName} ${label(p)}: ${qty} at ₹${entry.toFixed(2)}`, { reason, by });
    await this.save();
    return { ok: true, position: p };
  }

  close(p, exit, why) {
    const cost = COST[p.kind], fee = charge(cost, p.side < 0, exit * p.qty), pnl = p.side * (exit - p.entry) * p.qty - p.fee - fee;
    this.s.cash += p.reserved + p.side * (exit - p.entry) * p.qty - fee;
    this.s.positions = this.s.positions.filter((x) => x.id !== p.id);
    this.s.closed.unshift({ ...p, exit, last: exit, fee: p.fee + fee, pnl, why, closed: this.now(), closedDate: ist(this.now()).date });
    this.s.closed.length = Math.min(this.s.closed.length, KEEP);
    this.note(`Closed ${label(p)} at ₹${exit.toFixed(2)}: ${pnl >= 0 ? 'made' : 'lost'} ₹${Math.abs(pnl).toFixed(0)}`, { reason: why, by: p.by });
  }
  async closeNow(id) {
    const p = this.s.positions.find((x) => x.id === id);
    if (!p) return { ok: false, error: 'That trade is not open.' };
    if (this.engine.session().state !== 'open') return { ok: false, error: 'The market is closed.' };
    await this.mark();
    if (!this.s.positions.includes(p)) return { ok: true };
    if (!(p.last > 0)) return { ok: false, error: 'No current price.' };
    this.close(p, p.last * (1 - p.side * (COST[p.kind] === 'options' ? 0 : SLIP[COST[p.kind]])), 'Closed by you');
    await this.save();
    return { ok: true };
  }

  // Updates prices and applies stops, targets and time limits.
  async mark() {
    const e = this.engine, cur = e.current(), s = e.session();
    if (!cur || !this.s.positions.length) return this.track(s);
    const slow = this.s.positions.filter((p) => ['swing', 'long'].includes(p.kind)), quotes = slow.length ? await this.quote(slow.map((p) => p.symbol)).catch(() => ({})) : {};
    for (const p of [...this.s.positions]) {
      if (p.kind === 'intraday') {
        const day = e.days.get(p.symbol)?.find((d) => d.date === p.date);
        if (!day) continue;
        const live = cur.live && cur.date === p.date, last = day.c.findLast(Number.isFinite);
        // The bar the trade was opened in also holds earlier prices, so only
        // its latest price counts; later bars are checked in full.
        const x = walkDay({ ...day, c: day.c.map((v, i) => (!live || i < cur.closed ? v : NaN)) }, p.bar + 1, p);
        p.last = last;
        if (x) this.close(p, x.exit * (1 - p.side * SLIP.intraday), WHY[x.why]);
        else if (live && p.side * (last - p.stop) <= 0) this.close(p, last * (1 - p.side * SLIP.intraday), WHY.stop);
      } else if (p.option) {
        const q = e.quoteOption(p.symbol, p.option), fresh = q?.bid && this.now() - q.time < 6 * 60_000;
        if (q?.bid || q?.last) p.last = q.bid ?? q.last;
        if (s.state !== 'open' || !fresh) {
          if (p.option.expiry < s.date) this.close(p, 0, 'Expired before it could be sold');
          continue;
        }
        const spot = e.priceOf(p.symbol), late = p.date < s.date || s.minutes >= OPEN + LAST_BAR * 5 + 5;
        const why = p.kind === 'hero' ? (q.bid >= p.target ? 'target' : late || s.minutes >= 900 ? 'time' : null)
          : p.dir * (spot - p.stop) <= 0 ? 'stop' : p.dir * (spot - p.target) >= 0 ? 'target' : late ? 'time' : null;
        if (why) this.close(p, q.bid, WHY[why]);
      } else {
        if (quotes[p.symbol] > 0) p.last = quotes[p.symbol];
        if (p.kind === 'long') {
          const list = e.calls.long;
          if (s.state === 'open' && list && list.asOf > p.date && !list.rows.some((r) => r.symbol === p.symbol) && quotes[p.symbol] > 0) this.close(p, p.last * (1 - SLIP.delivery), 'Left the monthly list');
          continue;
        }
        const d = e.series.get(p.symbol), from = d ? d.date.findIndex((x) => x > p.date) : -1, x = from >= 0 ? walkSwing(d, from, p) : null;
        if (x) this.close(p, x.exit * (1 - SLIP.delivery), WHY[x.why]);
        else if (s.state === 'open' && quotes[p.symbol] > 0 && (p.last <= p.stop || p.last >= p.target)) this.close(p, p.last * (1 - SLIP.delivery), WHY[p.last <= p.stop ? 'stop' : 'target']);
      }
    }
    return this.track(s);
  }
  track(s) {
    const equity = this.equity(), last = this.s.curve.at(-1);
    if (last?.date === s.date) last.equity = equity;
    else if (s.tradingDay && s.minutes >= OPEN) { this.s.curve.push({ date: s.date, equity }); this.s.curve = this.s.curve.slice(-750); }
    return this.save();
  }

  settings(input) {
    const c = this.s.settings, out = { ...c };
    if (typeof input.on === 'boolean') out.on = input.on;
    if (Array.isArray(input.kinds)) out.kinds = Object.keys(COST).filter((k) => input.kinds.includes(k));
    if (['A', 'B', 'C', 'D'].includes(input.minGrade)) out.minGrade = input.minGrade;
    if (Number(input.riskPct) >= 0.1 && Number(input.riskPct) <= 2) out.riskPct = Number(input.riskPct);
    if (out.on !== c.on) this.note(out.on ? 'Agent switched on' : 'Agent switched off');
    this.s.settings = out;
    return this.save();
  }
  reset() {
    this.s = { cash: START, start: START, since: ist(this.now()).date, positions: [], closed: [], log: [], curve: [], settings: { ...this.s.settings, on: false } };
    this.note('Account restarted'); return this.save();
  }
  // Results by setup, from real forward trades only.
  record() {
    const by = {};
    for (const p of this.s.closed) { const r = (by[p.setupId] ??= { trades: 0, wins: 0, pnl: 0 }); r.trades++; r.wins += p.pnl > 0; r.pnl += p.pnl; }
    return by;
  }
  view() {
    const equity = this.equity(), today = ist(this.now()).date;
    return { equity, cash: this.s.cash, start: this.s.start, since: this.s.since, today: this.s.curve.at(-1)?.date === today ? equity - this.dayStart() : 0, positions: this.s.positions.map((p) => ({ ...p, pnl: p.side * (p.last - p.entry) * p.qty - p.fee })), closed: this.s.closed.slice(0, 50), closedCount: this.s.closed.length, wins: this.s.closed.filter((p) => p.pnl > 0).length, log: this.s.log.slice(0, 40), curve: this.s.curve, settings: this.s.settings, record: this.record(), saved: this.store.place };
  }
}
const WHY = { stop: 'Stop loss', target: 'Target reached', time: 'Time limit' };
const label = (p) => (p.option ? `${p.symbol} ${p.option.strike} ${p.option.type}` : p.symbol.replace(/\.NS$/, ''));

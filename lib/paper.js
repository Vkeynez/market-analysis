// A practice account. Nothing here can reach a broker: fills are worked out
// from public prices, with slippage and all taxes and charges taken off.
import { charge, SLIP } from './costs.js';
import { walkDay, walkSwing, LAST_BAR } from './setups.js';
import { PAIR_TARGET } from './expiry.js';
import { ist, toMs, OPEN, CLOSE } from './clock.js';

export const START = 500_000;
const KEEP = 500;
const LIMIT = { open: 10, option: 0.1, dayLoss: 0.02, lateR: 0.3, lastEntry: 14 * 60 + 45, lastHero: 14 * 60 + 58 };
const SPREAD = { options: 0.0075, hero: 0.1 }; // widest accepted gap between bid and ask
const QUOTE_MS = 3 * 60_000, SLOW_MS = 25 * 60_000; // oldest price used: options and day trades; delayed share quotes
const COST = { intraday: 'intraday', options: 'options', hero: 'options', swing: 'delivery', long: 'delivery' };
export const DEFAULTS = { on: false, kinds: ['intraday', 'options', 'swing', 'long'], minGrade: 'C', riskPct: 0.5, both: true, claude: false }; // both: hero/zero trades also buy the opposite option; claude: with an API key, Claude may turn calls down

export class Paper {
  // `others` knows the trades that other people have shared.
  constructor(store, engine, { now = Date.now, quote, others = null } = {}) {
    Object.assign(this, { store, engine, now, quote, others });
    this.load();
  }
  blank() { return { cash: START, start: START, since: ist(this.now()).date, positions: [], closed: [], log: [], curve: [], decided: [], missed: {}, asked: { date: '', n: 0 }, settings: DEFAULTS }; }
  load() { this.s = { ...this.blank(), ...this.store.get('paper') }; this.s.settings = { ...DEFAULTS, ...this.s.settings }; }
  save() { return this.store.set('paper', this.s); }
  // Remembers why the agent has not taken a call, for showing on the page.
  miss(id, why) { const m = this.s.missed; if (m[id] === why) return; delete m[id]; m[id] = why; for (const k of Object.keys(m).slice(0, -80)) delete m[k]; }
  note(text, extra = {}) { this.s.log.unshift({ time: this.now(), text, ...extra }); this.s.log.length = Math.min(this.s.log.length, 200); }

  value(p) { return p.reserved + p.side * (p.last - p.entry) * p.qty; }
  equity() { return this.s.cash + this.s.positions.reduce((s, p) => s + this.value(p), 0); }
  dayStart() { const today = ist(this.now()).date; return this.s.curve.findLast((x) => x.date < today)?.equity ?? this.s.start; }

  // Why a call cannot be taken whatever its price is, or null.
  barred(call) {
    const s = this.engine.session(), cur = this.engine.current(), day = ['intraday', 'options', 'hero'].includes(call.kind);
    if (this.store.broken) return 'The paper account could not be loaded from the database.';
    if (s.state !== 'open') return 'The market is closed.';
    if (!cur?.live || cur.ageMin > 10) return 'Live prices are too old.';
    if (!['open', 'new'].includes(call.status)) return 'This call has already ended.';
    if (day && call.date !== s.date) return 'This call is from an earlier day.';
    if (day && s.minutes >= (call.kind === 'hero' ? LIMIT.lastHero : LIMIT.lastEntry)) return 'It is too late in the day for a new trade.';
    if (call.kind === 'hero') {
      if (call.alone ? this.now() - call.at > 5 * 60_000 : cur.closed - call.bar > 2) return 'This signal is too old: its option price has changed too much since.';
      if ([...this.s.positions, ...this.s.closed].some((p) => p.kind === 'hero' && !p.alone === !call.alone && p.symbol === call.symbol && p.date === call.date && p.dir === call.side && p.callBar === call.bar)) return 'This move was already traded.';
    }
    if (this.s.positions.some((p) => p.symbol === call.symbol && (sameSlot(p, call) || p.callId === call.id))) return 'Already holding this one.';
    if (this.s.closed.some((p) => p.callId === call.id)) return 'This call was already traded.';
    if (isNew(call) && call.buyOn < s.date) return 'This call was to be bought on an earlier day.'; // the daily prices are behind
    const taken = this.others?.taken(call);
    if (taken) return taken;
    if (call.kind !== 'long' && this.s.positions.filter((p) => p.kind !== 'long' && !p.second).length >= LIMIT.open) return `Already ${LIMIT.open} open trades.`;
    if (this.equity() < this.dayStart() * (1 - LIMIT.dayLoss)) return 'Down 2% today, so no new trades.';
    return null;
  }
  // Why a call cannot be taken right now, or null if it can. `q` is { price, time }.
  blocked(call, q) {
    const why = this.barred(call), last = q?.price;
    if (why) return why;
    if (!(last > 0)) return NO_PRICE;
    // Delayed quotes still show yesterday's close for a while after the open.
    if (q.time < toMs(this.engine.session().date, OPEN) || this.now() - q.time > SLOW_MS) return 'Waiting for a price from today.';
    // A new swing call is bought at today's open, wherever that is, as tested.
    if (isNew(call)) return !(q.open > 0) ? NO_OPEN : Math.abs(last - q.open) > LIMIT.lateR * (call.entry - call.stop) ? 'The price has already moved too far from the open.' : null;
    if (['intraday', 'options', 'swing'].includes(call.kind)) {
      const risk = Math.abs(call.entry - call.stop), move = call.side * (last - call.entry);
      if (move > LIMIT.lateR * risk) return 'The price has already moved too far.';
      if (call.side * (last - call.stop) <= 0.2 * risk) return 'The price is already near the stop.';
    }
    return null;
  }

  // Latest prices for some calls, with one request for all that need a quote.
  async prices(calls) {
    const slow = calls.filter((c) => ['swing', 'long'].includes(c.kind)), quotes = slow.length ? await this.quote([...new Set(slow.map((c) => c.symbol))], slow.filter(isNew).map((c) => c.symbol)).catch(() => ({})) : {};
    return new Map(calls.map((c) => [c.id, slow.includes(c) ? quotes[c.symbol] : { price: this.engine.priceOf(c.symbol), time: this.now() }]));
  }

  // The option's price at this moment. When the index has moved since the chain
  // was made, the fill is moved against us by about what the option would move.
  async optionNow(symbol, o, dir, maxAge) {
    if (!this.engine.isLive?.(symbol, o)) await this.engine.refreshChain(symbol, o.expiry, maxAge, o.strike).catch(() => {}); // a live price needs no waiting
    const q = this.engine.quoteOption(symbol, o), spot = this.engine.priceOf(symbol);
    if (!q?.ask || !q.bid || !(spot > 0) || this.now() - q.time > QUOTE_MS) return null;
    const moved = !this.engine.isLive?.(symbol, o) && q.time < this.engine.fetched.get(symbol) ? (q.delta ?? 0.5) * dir * (spot - (q.spot ?? spot)) : 0;
    return { ...q, buy: q.ask + Math.max(0, moved), sell: Math.max(0.05, q.bid + Math.min(0, moved)) };
  }

  // `again` in the answer means the same call may work a little later.
  async open(call, { by, reason = '', price, since }) {
    const cost = COST[call.kind], o = call.option;
    // Comes before the prices, so they are still new when the trade is made.
    const unsure = this.barred(call) ? null : await this.others?.fresh(since);
    if (unsure) return { ok: false, error: unsure, again: true, unsure: true };
    if (['rules', 'claude'].includes(by) && !this.s.settings.on) return { ok: false, error: 'The agent is off.', again: true, unsure: true }; // switched off during the wait
    if (call.kind === 'hero' && this.s.settings.both && !call.alone) return this.openBoth(call, { by, reason });
    const now = price ?? (await this.prices([call])).get(call.id), q = cost === 'options' && o && !this.barred(call) ? await this.optionNow(call.symbol, o, call.side) : null;
    // Nothing below waits, so two requests can never both pass these checks.
    const why = this.blocked(call, now), last = now?.price;
    if (why) return { ok: false, error: why, again: [NO_PRICE, NO_OPEN, 'Waiting for a price from today.'].includes(why) };
    const equity = this.equity(), s = this.engine.session();
    let entry, qty, { stop = null, target = null } = call;
    if (cost === 'options') {
      // The chain must be newer than the signal, or it shows the price before the move.
      if (!q || q.time < (call.since ?? toMs(s.date, OPEN + call.bar * 5))) return { ok: false, error: 'No fresh option price.', again: true };
      if ((q.ask - q.bid) / q.ask > SPREAD[call.kind]) return { ok: false, error: 'The gap between buyers and sellers is too wide.', again: true };
      entry = q.buy; qty = o.lot;
      if (call.kind === 'hero') {
        // Its stop and target are multiples of the price paid; it may use 1% of the account.
        if (call.alone && q.bid <= call.stop) return { ok: false, error: 'The option has already fallen to its stop.' };
        if (entry > call.entry * 1.2) return { ok: false, error: 'The option price has already moved too far.', again: true };
        stop = call.alone ? call.stop : entry * (call.stop / call.entry); target = entry * (call.target / call.entry);
        qty = Math.max(1, Math.floor((equity * 0.01) / entry / o.lot)) * o.lot;
      }
      // One BANK NIFTY lot costs about 5 to 7% of the starting account.
      const most = call.kind === 'hero' ? 0.01 : LIMIT.option;
      if (entry * qty > equity * most) return { ok: false, error: `One lot costs ₹${Math.round(entry * qty).toLocaleString('en-IN')}, more than ${most * 100}% of this account.` };
    } else {
      entry = last * (1 + call.side * SLIP[cost]);
      // Its stop and target keep their distance from the price really paid.
      if (isNew(call)) { stop = entry - (call.entry - call.stop); target = entry + (call.target - call.entry); }
      const cap = equity * { intraday: 0.2, swing: 0.1, long: 0.025 }[call.kind];
      qty = Math.floor(Math.min(cap / entry, call.kind === 'long' ? Infinity : (equity * this.s.settings.riskPct) / 100 / Math.abs(entry - stop)));
    }
    const reserved = entry * qty, fee = charge(cost, call.side > 0 || cost === 'options', reserved);
    if (qty < 1) return { ok: false, error: 'The position would be smaller than one share.' };
    if (reserved + fee > this.s.cash) return { ok: false, error: 'Not enough cash.' };
    // Options are always bought, so their value rises with the premium.
    const p = { id: `${this.now()}-${call.symbol}-${call.setupId}`, callId: call.id, kind: call.kind, setupId: call.setupId, alone: Boolean(call.alone), setup: call.setup, grade: call.grade, symbol: call.symbol, name: call.name, sideName: call.sideName, side: cost === 'options' ? 1 : call.side, dir: call.side, callBar: call.bar ?? null, qty, entry, last: entry, reserved, fee, stop, target, option: o ?? null, writers: call.writers ?? null, date: s.date, bar: Math.floor((s.minutes - OPEN) / 5), time: this.now(), priced: now.time, by, reason };
    this.s.cash -= reserved + fee; this.s.positions.push(p);
    this.note(`${call.sideName} ${label(p)}: ${qty} at ₹${entry.toFixed(2)}, ${rupees(reserved)} used`, { reason, by });
    await this.save();
    return { ok: true, position: p };
  }

  // The option of the call and the opposite one: the same number of each, with 1%
  // of the account for the two together. They are sold together, without a stop.
  async openBoth(call, { by, reason }) {
    const legs = call.other && [{ option: call.option, dir: call.side }, { option: call.other.option, dir: -call.side }], quotes = [];
    if (!this.barred(call) && legs) for (const l of legs) quotes.push(await this.optionNow(call.symbol, l.option, l.dir));
    // Nothing below waits, so two requests can never both pass these checks.
    const why = this.barred(call), s = this.engine.session(), equity = this.equity();
    if (why) return { ok: false, error: why };
    if (!legs) return call.noOther ? { ok: false, error: 'No opposite option in the same price range, so both sides cannot be bought.' } : { ok: false, error: 'No price for the opposite option yet.', again: true };
    if (quotes.length < 2 || quotes.some((q) => !q || q.time < toMs(s.date, OPEN + call.bar * 5))) return { ok: false, error: 'No fresh option price.', again: true };
    if (quotes.some((q) => (q.ask - q.bid) / q.ask > SPREAD.hero)) return { ok: false, error: 'The gap between buyers and sellers is too wide.', again: true };
    const paid = quotes[0].buy + quotes[1].buy, { lot } = call.option;
    if (paid > (call.entry + call.other.entry) * 1.2) return { ok: false, error: 'The option prices have already moved too far.', again: true };
    const qty = Math.max(1, Math.floor((equity * 0.01) / paid / lot)) * lot;
    if (paid * qty > equity * 0.01) return { ok: false, error: 'One lot of each side is too large for this account.' };
    const pair = `${this.now()}-${call.symbol}`, setupId = `hero:both:${call.style}`;
    const made = legs.map(({ option, dir }, n) => {
      const entry = quotes[n].buy, reserved = entry * qty;
      return { id: `${pair}-${option.type}`, pair, second: n === 1, pairAt: paid * PAIR_TARGET, callId: call.id, kind: 'hero', setupId, setup: `${call.setup}, both sides`, grade: this.engine.grade(setupId), symbol: call.symbol, name: call.name, sideName: dir > 0 ? 'Buy call' : 'Buy put', side: 1, dir, callBar: call.bar, qty, entry, last: entry, reserved, fee: charge('options', true, reserved), stop: null, target: null, option, writers: call.writers ?? null, date: s.date, bar: Math.floor((s.minutes - OPEN) / 5), time: this.now(), priced: quotes[n].time, by, reason };
    });
    const cost = made.reduce((t, p) => t + p.reserved + p.fee, 0);
    if (cost > this.s.cash) return { ok: false, error: 'Not enough cash.' };
    this.s.cash -= cost; this.s.positions.push(...made);
    this.note(`Buy both sides: ${made.map((p) => `${label(p)} at ₹${p.entry.toFixed(2)}`).join(' and ')}, ${qty} of each, ${rupees(paid * qty)} used`, { reason, by });
    await this.save();
    return { ok: true, position: made[0] };
  }
  twin(p) { return p.pair && this.s.positions.find((x) => x.pair === p.pair && x.id !== p.id); }

  close(p, exit, why) {
    if (!this.s.positions.includes(p)) return;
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
    const twin = this.twin(p);
    if (twin) { // both sides go together; one that nobody bids for stays until it is settled
      const now = []; for (const x of [p, twin]) now.push([x, (await this.optionNow(x.symbol, x.option, x.dir)) ?? (await this.optionNow(x.symbol, x.option, x.dir, 0))]);
      // Never sells the cheaper side and leaves the dearer one behind.
      if (!now.reduce((a, b) => (b[0].last > a[0].last ? b : a))[1]) return { ok: false, error: 'No current price. Try again in a minute.' };
      for (const [x, q] of now) if (q) this.close(x, q.sell, 'Closed by you');
      await this.save();
      return { ok: true };
    }
    const option = p.option && await this.optionNow(p.symbol, p.option, p.dir);
    const old = !(p.last > 0 && p.priced >= toMs(ist(this.now()).date, OPEN) && this.now() - p.priced <= (['swing', 'long'].includes(p.kind) ? SLOW_MS : QUOTE_MS));
    if (p.option ? !option : old) return { ok: false, error: 'No current price. Try again in a minute.' };
    this.close(p, option ? option.sell : p.last * (1 - p.side * SLIP[COST[p.kind]]), 'Closed by you');
    await this.save();
    return { ok: true };
  }

  // Sells hero/zero trades the moment a live price reaches the target or stop. It
  // waits for nothing, so a busy agent or a slow price source cannot delay it.
  async sellLive() {
    const e = this.engine; let sold = false;
    if (this.store.broken || e.session().state !== 'open') return;
    for (const p of [...this.s.positions]) {
      if (p.kind !== 'hero' || !this.s.positions.includes(p) || !e.isLive(p.symbol, p.option)) continue;
      const twin = this.twin(p), bid = (x) => e.quoteOption(x.symbol, x.option)?.bid ?? 0;
      if (twin && !e.isLive(twin.symbol, twin.option)) continue;
      const now = bid(p), why = !now ? null : p.pair ? (twin && bid(twin) && now + bid(twin) >= p.pairAt ? 'target' : null) : now >= p.target ? 'target' : p.stop > 0 && now <= p.stop ? 'stop' : null;
      if (why) for (const x of [p, twin]) if (x) { this.close(x, bid(x), WHY[why]); sold = true; }
    }
    if (sold) await this.save();
  }

  // Shows the newest option prices without waiting for the next full check.
  touch() { for (const p of this.s.positions) { const q = p.option && this.engine.quoteOption(p.symbol, p.option); if (q?.bid && q.time >= (p.priced ?? 0)) { p.last = q.bid; p.priced = q.time; } } }

  // The same for shares, from quotes that are newer than the price shown.
  touchShares(quotes) {
    for (const p of this.s.positions) { const q = !p.option && quotes.get(p.symbol); if (q?.price > 0 && q.time * 1000 > (p.priced ?? 0)) { p.last = q.price; p.priced = q.time * 1000; } }
  }

  // Updates prices and applies stops, targets and time limits.
  async mark() {
    if (this.store.broken) return;
    const e = this.engine, cur = e.current(), s = e.session();
    if (!cur || !this.s.positions.length) return this.track(s);
    const slow = this.s.positions.filter((p) => ['swing', 'long'].includes(p.kind)), quotes = slow.length ? await this.quote(slow.map((p) => p.symbol)).catch(() => ({})) : {};
    for (const p of [...this.s.positions]) {
      if (p.kind === 'intraday') {
        const day = e.days.get(p.symbol)?.find((d) => d.date === p.date);
        if (!day) continue;
        const live = cur.live && cur.date === p.date, last = day.c.findLast(Number.isFinite), { closed } = e.currentFor(p.symbol);
        // The bar the trade was opened in also holds earlier prices, so only
        // its latest price counts; later bars are checked in full.
        const x = walkDay({ ...day, c: day.c.map((v, i) => (!live || i < closed ? v : NaN)) }, p.bar + 1, p, true);
        // A quote that came later than these bars stays on show.
        if (!live || !(p.priced > e.fetched.get(p.symbol))) { p.last = last; if (live) p.priced = e.fetched.get(p.symbol); }
        if (x) this.close(p, x.exit * (1 - p.side * SLIP.intraday), WHY[x.why]);
        else if (live && p.side * (last - p.stop) <= 0) this.close(p, last * (1 - p.side * SLIP.intraday), WHY.stop);
      } else if (p.option) {
        // The regular refresh is too slow for an open trade.
        if (s.state === 'open' && p.option.expiry >= s.date && !e.isLive?.(p.symbol, p.option)) await e.refreshChain(p.symbol, p.option.expiry, 25_000, p.option.strike).catch(() => {});
        const q = e.quoteOption(p.symbol, p.option), fresh = q?.bid && this.now() - q.time < 6 * 60_000;
        if (q?.bid || q?.last) { p.last = q.bid ?? q.last; p.priced = q.time; }
        if (p.option.expiry < s.date || (p.option.expiry === s.date && s.minutes >= CLOSE)) { this.settle(p); continue; }
        if (s.state !== 'open' || !fresh) continue;
        const spot = e.priceOf(p.symbol), late = p.date < s.date || s.minutes >= OPEN + LAST_BAR * 5 + 5;
        const twin = this.twin(p);
        if (twin && !p.sell) {
          if (!e.isLive?.(p.symbol, twin.option)) await e.refreshChain(p.symbol, twin.option.expiry, 25_000, twin.option.strike).catch(() => {});
          const q2 = e.quoteOption(p.symbol, twin.option), worth = q2?.bid && this.now() - q2.time < 6 * 60_000 ? q2.bid : 0;
          if (q.bid + worth >= p.pairAt) p.sell = twin.sell = 'target';
        }
        const why = p.pair ? p.sell ?? (p.date < s.date || s.minutes >= 915 ? 'time' : null) : p.kind === 'hero' ? (q.bid >= p.target ? 'target' : p.stop > 0 && q.bid <= p.stop ? 'stop' : p.date < s.date || s.minutes >= 915 ? 'time' : null)
          : p.dir * (spot - p.stop) <= 0 ? 'stop' : p.dir * (spot - p.target) >= 0 ? 'target' : late ? 'time' : null;
        if (!why) continue;
        const now = await this.optionNow(p.symbol, p.option, p.dir); // the chain may be older than the trigger
        if (now) this.close(p, now.sell, WHY[why]);
      } else {
        const q = quotes[p.symbol], today = q?.price > 0 && q.time >= toMs(s.date, OPEN);
        if (q?.price > 0 && q.time >= (p.priced ?? 0)) { p.last = q.price; p.priced = q.time; }
        if (p.kind === 'long') {
          // A share missing from the list only because its prices failed is kept.
          const list = e.calls.long, known = list && e.series.get(p.symbol)?.date.at(-1) >= list.prices;
          if (s.state === 'open' && known && list.asOf > p.date && !list.rows.some((r) => r.symbol === p.symbol) && today) this.close(p, p.last * (1 - SLIP.delivery), 'Left the monthly list');
          continue;
        }
        const d = e.series.get(p.symbol), from = d ? d.date.findIndex((x) => x > p.date) : -1, x = from >= 0 ? walkSwing(d, from, p, true) : null;
        if (x) this.close(p, x.exit * (1 - SLIP.delivery), WHY[x.why]);
        else if (s.state === 'open' && today && (p.last <= p.stop || p.last >= p.target)) this.close(p, p.last * (1 - SLIP.delivery), WHY[p.last <= p.stop ? 'stop' : 'target']);
      }
    }
    return this.track(s);
  }
  // An option held past its expiry gets what the exchange would have paid.
  settle(p) {
    // Only once the prices of that whole day are in.
    const done = this.engine.fetched.get(p.symbol) >= toMs(p.option.expiry, CLOSE) + 32_000;
    const { type, strike, expiry } = p.option, spot = done && this.engine.days.get(p.symbol)?.find((d) => d.date === expiry)?.c.findLast(Number.isFinite);
    if (spot > 0) this.close(p, Math.max(0, type === 'CE' ? spot - strike : strike - spot), 'Settled at expiry');
    else if (Date.parse(ist(this.now()).date) - Date.parse(expiry) > 25 * 86400_000) this.close(p, 0, 'Expired, and its settlement price is not available');
  }
  track(s) {
    const equity = this.equity(), last = this.s.curve.at(-1);
    if (last?.date === s.date) last.equity = equity;
    else if (s.tradingDay && s.minutes >= OPEN) { this.s.curve.push({ date: s.date, equity }); this.s.curve = this.s.curve.slice(-750); }
    return this.save();
  }

  settings(input) {
    if (this.store.broken) return { ok: false, error: 'The paper account could not be loaded from the database.' };
    const c = this.s.settings, out = { ...c };
    if (typeof input.on === 'boolean') out.on = input.on;
    if (Array.isArray(input.kinds)) out.kinds = Object.keys(COST).filter((k) => input.kinds.includes(k));
    if (['A', 'B', 'C', 'D'].includes(input.minGrade)) out.minGrade = input.minGrade;
    if (Number(input.riskPct) >= 0.1 && Number(input.riskPct) <= 2) out.riskPct = Number(input.riskPct);
    if (typeof input.both === 'boolean') out.both = input.both;
    if (typeof input.claude === 'boolean') out.claude = input.claude;
    if (out.on !== c.on) this.note(out.on ? 'Agent switched on' : 'Agent switched off');
    this.s.settings = out;
    return this.save();
  }
  reset() {
    if (this.store.broken) return { ok: false, error: 'The paper account could not be loaded from the database.' };
    this.s = { ...this.blank(), restarted: this.now(), settings: { ...this.s.settings, on: false } };
    this.note('Account restarted'); return this.save();
  }
  // Finished trades, with the two sides of a pair counted as one.
  finished() {
    const out = new Map();
    for (const p of this.s.closed) if (!this.s.positions.some((x) => x.pair && x.pair === p.pair)) { const k = p.pair ?? p.id, had = out.get(k); out.set(k, { setupId: p.setupId, pnl: p.pnl + (had?.pnl ?? 0) }); }
    return [...out.values()];
  }
  // Results by setup, from real forward trades only.
  record() {
    const by = {};
    for (const p of this.finished()) { const r = (by[p.setupId] ??= { trades: 0, wins: 0, pnl: 0 }); r.trades++; r.wins += p.pnl > 0; r.pnl += p.pnl; }
    return by;
  }
  view() {
    const equity = this.equity(), today = ist(this.now()).date, finished = this.finished();
    return { equity, cash: this.s.cash, start: this.s.start, since: this.s.since, today: this.s.curve.at(-1)?.date === today ? equity - this.dayStart() : 0, positions: this.s.positions.map((p) => ({ ...p, pnl: p.side * (p.last - p.entry) * p.qty - p.fee })), closed: this.s.closed.slice(0, 50), closedCount: finished.length, wins: finished.filter((p) => p.pnl > 0).length, log: this.s.log.slice(0, 40), curve: this.s.curve, settings: this.s.settings, record: this.record(), saved: this.store.place, storeError: this.store.error ?? null };
  }
}
// An index can hold one SMC option trade and one from the other rules.
const smc = (x) => x.setupId.includes(':smc-');
// The agent leaves these alone at any rating: none of 98 made money after costs in the backtest.
export const stopped = (x) => x.kind === 'intraday' && smc(x);
export const sameSlot = (a, b) => a.kind === b.kind && !a.alone === !b.alone && (a.kind !== 'options' || smc(a) === smc(b));
const isNew = (call) => call.kind === 'swing' && call.status === 'new';
const NO_PRICE = 'No current price.', NO_OPEN = 'Waiting for today’s opening price.';
const WHY = { stop: 'Stop loss', target: 'Target reached', time: 'Time limit' };
const rupees = (v) => `₹${Math.round(v).toLocaleString('en-IN')}`;
const label = (p) => (p.option ? `${p.symbol} ${p.option.strike} ${p.option.type}` : p.symbol.replace(/\.NS$/, ''));

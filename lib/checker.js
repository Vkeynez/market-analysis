// The backtest agent. The main ratings come from years of history (see
// research/); after each market day this re-tests the same rules on the most
// recent months, to show whether they still behave as rated.
import { explain } from './net.js';
import { testDay, testOptions, testSwing, toDays } from './backtest.js';
import { INDEX, EXPIRY_ONLY, pool } from './feeds.js';
import { ist, CLOSE } from './clock.js';

const MONTHS = 3;
export class Checker {
  constructor({ engine, store, vix, now = Date.now }) { Object.assign(this, { engine, store, vix, now }); this.load(); this.running = false; }
  load() { this.state = this.store.get('check') ?? null; }

  // Once per market day, after the close.
  due() {
    const s = this.engine.session();
    return s.tradingDay && s.minutes >= CLOSE + 45 && this.state?.date !== s.date && this.engine.series.size > 100 && !((this.retry ?? 0) > this.now());
  }
  async run() {
    if (this.running) return;
    this.running = true; this.error = null;
    try {
      const e = this.engine, end = ist(this.now()).date, spans = [];
      for (let m = 0; m < MONTHS; m++) { const d = (n) => new Date(Date.parse(end) - n * 86400_000).toISOString().slice(0, 10); spans.push([d(30 * m + 30), d(30 * m + (m ? 1 : 0))]); }
      const jobs = e.keys.filter((k) => !(k.symbol in EXPIRY_ONLY)).flatMap((k) => spans.map(([from, to]) => ({ k, from, to })));
      this.progress = 0;
      const got = await pool(jobs, 3, async (j) => { const c = await e.source.past5(j.k.key, j.from, j.to); this.progress = Math.max(this.progress, ++this.n / jobs.length); return c; }, (this.n = 0));
      const by = new Map();
      jobs.forEach((j, i) => { if (got[i]) by.set(j.k.symbol, [...(by.get(j.k.symbol) ?? []), ...got[i]]); });
      const days = new Map([...by].map(([s, c]) => [s, toDays(c)])), nifty = days.get('NIFTY');
      if (!nifty) throw new Error('No NIFTY prices');
      const indices = Object.entries(INDEX).filter(([s]) => days.has(s)).map(([s, x]) => ({ ...x, days: days.get(s) }));
      for (const s of Object.keys(INDEX)) days.delete(s);
      const [a, b, c] = [await testDay(days, nifty), await testOptions(indices, await this.vix()), await testSwing([...e.series.values()], spans.at(-1)[0])];
      this.state = { date: end, time: this.now(), setups: Object.fromEntries([...a, ...b, ...c].map((r) => [r.id, { trades: r.trades, win: r.win, avg: r.avg, edge: r.edge, from: r.from, to: r.to }])) };
      await this.store.set('check', this.state);
    } catch (e) { this.error = explain(e); this.retry = this.now() + 30 * 60_000; console.error('Check:', this.error); }
    finally { this.running = false; }
  }
  view() { return { ...this.state, running: this.running, progress: this.running ? this.progress : null, error: this.error ?? null }; }
}

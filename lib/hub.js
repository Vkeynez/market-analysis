import { explain } from './net.js';

// Polls quotes once for every open page and pushes them out. Nothing is
// requested while no page is open; failures back off up to five minutes.
const OPEN_MS = 10_000;
const CLOSED_MS = 60_000;
const MAX_BACKOFF_MS = 300_000; // when the source refuses or limits requests
const OFFLINE_MS = 30_000; // when it could not be reached at all

export class QuoteHub {
  // pace() may give a time in ms between polls, or nothing for the usual one.
  constructor({ fetchQuotes, baseSymbols, pace = () => null }) {
    this.pace = pace;
    this.fetchQuotes = fetchQuotes;
    this.base = baseSymbols;
    this.clients = new Set();
    this.latest = new Map();
    this.failures = 0;
    this.polling = false;
    this.again = false;
  }

  add(send, symbols) {
    const client = { send, symbols: new Set([...this.base, ...symbols]) };
    this.clients.add(client);
    const known = [...client.symbols].filter((s) => this.latest.has(s));
    if (known.length) send('quotes', known.map((s) => this.latest.get(s)));
    // A page asking only for symbols already being polled waits for the next poll.
    if (!this.timer || (known.length < client.symbols.size && !this.failures)) this.poll();
    return () => {
      this.clients.delete(client);
      if (!this.clients.size) { clearTimeout(this.timer); this.timer = undefined; }
    };
  }

  delay() {
    if (this.failures) return Math.min(OPEN_MS * 2 ** this.failures, this.offline ? OFFLINE_MS : MAX_BACKOFF_MS);
    const own = this.pace([...this.clients].some((c) => c.symbols.has('BTC-USD')));
    if (own) return own;
    return this.latest.get('^NSEI')?.marketState === 'REGULAR' ? OPEN_MS : CLOSED_MS;
  }

  async poll() {
    if (this.polling) { this.again = true; return; }
    this.polling = true;
    clearTimeout(this.timer);
    try {
      const wanted = new Set([...this.clients].flatMap((c) => [...c.symbols]));
      for (const q of await this.fetchQuotes([...wanted])) this.latest.set(q.symbol, q);
      this.failures = 0;
      for (const c of this.clients) c.send('quotes', [...c.symbols].filter((s) => this.latest.has(s)).map((s) => this.latest.get(s)));
    } catch (e) {
      this.failures++;
      this.offline = !e.status;
      console.error('Quote poll failed:', explain(e));
      for (const c of this.clients) c.send('problem', { message: explain(e), retryInSec: this.delay() / 1000 });
    }
    this.polling = false;
    const soon = this.again && !this.failures;
    this.again = false;
    this.timer = this.clients.size ? setTimeout(() => this.poll(), soon ? 250 : this.delay()) : undefined;
  }
}

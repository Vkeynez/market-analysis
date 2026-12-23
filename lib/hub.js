// Polls quotes once for every open page and pushes them out. Nothing is
// requested while no page is open; failures back off up to five minutes.
const OPEN_MS = 10_000;
const CLOSED_MS = 60_000;
const MAX_BACKOFF_MS = 300_000;

export class QuoteHub {
  constructor({ fetchQuotes, baseSymbols }) {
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
    if (this.failures) return Math.min(OPEN_MS * 2 ** this.failures, MAX_BACKOFF_MS);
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
      console.error('Quote poll failed:', e.message);
      for (const c of this.clients) c.send('problem', { message: e.message, retryInSec: this.delay() / 1000 });
    }
    this.polling = false;
    const soon = this.again && !this.failures;
    this.again = false;
    this.timer = this.clients.size ? setTimeout(() => this.poll(), soon ? 250 : this.delay()) : undefined;
  }
}

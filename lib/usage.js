// What the requests to Claude used and about what they cost. It is kept apart
// from the paper account, so starting that account again does not erase it.
import { ist } from './clock.js';

// Dollars per million tokens: input, writing to the cache (5 minutes), reading
// from it, output. From platform.claude.com/docs/en/about-claude/pricing, 31 Dec
// 2026. The other models can answer in place of the first when it declines.
const PRICES = {
  'claude-opus-5-6': [4, 5, 0.2, 20], 'claude-opus-5-5': [4, 5, 0.2, 20], 'claude-opus-5': [5, 6.25, 0.5, 25],
  'claude-opus-4-8': [5, 6.25, 0.5, 25], 'claude-opus-4-7': [5, 6.25, 0.5, 25], 'claude-opus-4-6': [5, 6.25, 0.5, 25],
  'claude-sonnet-5-6': [2, 2.5, 0.1, 10], 'claude-sonnet-5-5': [2, 2.5, 0.1, 10], 'claude-sonnet-5': [2, 2.5, 0.2, 10],
};
const KEEP_DAYS = 62;
const none = () => ({ n: 0, unknown: 0, input: 0, output: 0, cost: 0 });
const plus = (a, b) => Object.fromEntries(Object.keys(none()).map((k) => [k, a[k] + b[k]]));

// One answer. `iterations` lists every model that worked on it. The plain
// numbers cover only the last one. The cost is null for a model not listed above.
export function measure(reply) {
  const u = reply?.usage;
  if (!u) return null;
  const out = { input: 0, output: 0, cost: 0 };
  for (const x of u.iterations?.length ? u.iterations : [u]) {
    const write = x.cache_creation_input_tokens ?? 0, read = x.cache_read_input_tokens ?? 0, input = x.input_tokens ?? 0, output = x.output_tokens ?? 0;
    const p = PRICES[x.model ?? reply.model];
    out.input += input + write + read; out.output += output;
    out.cost = p && out.cost != null ? out.cost + (input * p[0] + write * p[1] + read * p[2] + output * p[3]) / 1e6 : null;
  }
  return out;
}

// Adds one request. `reply` is null when no answer came back.
export function count(store, now, reply) {
  const date = ist(now).date, was = store.get('usage') ?? { since: now, days: [], total: none() }, m = measure(reply);
  const one = { n: 1, unknown: m?.cost == null ? 1 : 0, input: m?.input ?? 0, output: m?.output ?? 0, cost: m?.cost ?? 0 };
  const today = was.days.find((d) => d.date === date) ?? none();
  return store.set('usage', {
    ...was, total: plus(was.total, one), last: m ? { time: now, ...m } : was.last ?? null,
    days: [...was.days.filter((d) => d.date !== date), { date, ...plus(today, one) }].slice(-KEEP_DAYS),
  });
}

// Anthropic gives an app no way to read the credits left, so you enter them once.
// From then on, what this app spends is taken off.
export function setBalance(store, now, amount) {
  if (store.broken) return { ok: false, error: 'The database could not be reached, so this cannot be saved now.' };
  if (typeof amount !== 'number' || !(amount >= 0 && amount <= 100_000)) return { ok: false, error: 'Enter the credits as a number of dollars, for example 4.87.' };
  const was = store.get('usage') ?? { since: now, days: [], total: none() };
  return { ok: true, saved: store.set('usage', { ...was, balance: { amount, time: now, spent: was.total.cost } }) };
}

export function usageView(store, now, asked, limit) {
  const u = store.get('usage'), date = ist(now).date, days = u?.days ?? [], sum = (l) => l.reduce(plus, none());
  const today = sum(days.filter((d) => d.date === date));
  return {
    balance: u?.balance ? { amount: u.balance.amount, time: u.balance.time, left: Math.max(0, u.balance.amount - (u.total.cost - u.balance.spent)) } : null,
    limit, since: u?.since ?? null, last: u?.last ?? null, today, month: sum(days.filter((d) => d.date.slice(0, 7) === date.slice(0, 7))), total: u?.total ?? none(),
    uncounted: Math.max(0, (asked?.date === date ? asked.n : 0) - today.n), // made today before counting began
  };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { measure, count, usageView } from '../lib/usage.js';
import { Agent } from '../lib/agent.js';
import { toMs } from '../lib/clock.js';

const mem = () => { const all = {}; return { get: (k) => all[k], set: async (k, v) => { all[k] = v; } }; };
const M = 1e6, near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test('a request costs its tokens at the price of each model that worked on it', () => {
  near(measure({ model: 'claude-opus-5-6', usage: { input_tokens: M, output_tokens: M, cache_creation_input_tokens: M, cache_read_input_tokens: M } }).cost, 29.2);
  // The plain numbers cover only the last model, so the list is used instead.
  const two = measure({ model: 'claude-opus-4-8', usage: { input_tokens: M, output_tokens: M, iterations: [{ type: 'message', model: 'claude-opus-5-6', input_tokens: M, output_tokens: 0 }, { type: 'fallback_message', model: 'claude-opus-4-8', input_tokens: M, output_tokens: M }] } });
  near(two.cost, 34); assert.equal(two.input, 2 * M);
  const other = measure({ model: 'new', usage: { input_tokens: 5, output_tokens: 7 } }); assert.equal(other.cost, null); assert.equal(other.input, 5);
  assert.equal(measure(null), null);
});
test('days, months and the total are added up, and unknown costs are counted apart', async () => {
  const s = mem(), r = { model: 'claude-opus-5-6', usage: { input_tokens: M, output_tokens: 0 } };
  await count(s, toMs('2026-12-30', 600), r); await count(s, toMs('2026-12-31', 600), r); await count(s, toMs('2026-12-31', 601), null);
  const v = usageView(s, toMs('2026-12-31', 700), { date: '2026-12-31', n: 5 }, 40);
  assert.deepEqual([v.today.n, v.today.unknown, v.month.n, v.total.n, v.uncounted, v.limit], [2, 1, 3, 3, 3, 40]); near(v.today.cost, 4); near(v.month.cost, 8);
  const next = usageView(s, toMs('2027-01-01', 700), { date: '2026-12-31', n: 5 }, 40);
  assert.deepEqual([next.today.n, next.month.n, next.total.n, next.uncounted], [0, 0, 3, 0]);
  assert.equal(usageView(mem(), 0, { date: '', n: 0 }, 40).total.n, 0);
});
test('the agent counts every request to Claude, also one that fails', async () => {
  const store = mem(), at = toMs('2026-12-31', 600), call = { id: 'a', kind: 'options', setupId: 'x', name: 'N' };
  const paper = { store, s: { settings: {}, asked: { date: '', n: 0 } }, view: () => ({ equity: 1, today: 0, positions: [] }) };
  const agent = (parse) => new Agent({ engine: { context: {} }, paper, ratings: { setups: {} }, now: () => at, client: { beta: { messages: { parse } } } });
  const usage = { input_tokens: 1000, output_tokens: 100 };
  const a = agent(async () => ({ model: 'claude-opus-5-6', usage, stop_reason: 'end_turn', parsed_output: { decisions: [{ call: 1, take: true, reason: 'ok' }] } }));
  assert.equal((await a.askClaude([call]))[0].take, true); near(a.usage.today.cost, 0.006);
  await assert.rejects(agent(async () => ({ model: 'claude-opus-5-6', usage, stop_reason: 'refusal' })).askClaude([call]), /No usable answer/);
  await assert.rejects(agent(async () => { throw new Error('529'); }).askClaude([call]), /529/);
  assert.deepEqual([a.usage.today.n, a.usage.today.unknown], [3, 1]); near(a.usage.today.cost, 0.012);
});

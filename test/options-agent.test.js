// What the agent says about option calls, and the size of one lot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '../lib/agent.js';
import { Paper } from '../lib/paper.js';
import { toMs } from '../lib/clock.js';

const D = '2026-12-29', now = toMs(D, 640), option = { type: 'PE', strike: 63100, expiry: '2027-01-25', lot: 30 };
const call = (more) => ({ id: 'a', kind: 'options', setupId: 's', setup: 'Range', grade: 'C', symbol: 'BANKNIFTY', name: 'BANK NIFTY', side: -1, sideName: 'Buy put', date: D, bar: 16, status: 'open', entry: 63127, stop: 63490, target: 62400, option, ...more });
function make(list, ask = 886) {
  const engine = { calls: { options: list, hero: { calls: [] } }, list: () => list, session: () => ({ date: D, state: 'open', minutes: 640 }), current: () => ({ live: true, closed: 17, date: D, ageMin: 1 }), priceOf: () => 63127, quoteOption: () => ({ bid: ask - 2, ask, last: ask, time: now, spot: 63127 }), refreshChain: async () => {}, fetched: new Map(), days: new Map() }, mem = {};
  const paper = new Paper({ get: (k) => mem[k], set: async (k, v) => { mem[k] = v; } }, engine, { now: () => now, quote: async () => ({}) });
  paper.s.settings = { ...paper.s.settings, on: true, kinds: ['options'] };
  return { paper, agent: new Agent({ engine, paper, ratings: {}, now: () => now }) };
}
test('the agent takes a BANK NIFTY call by itself', async () => {
  const { paper, agent } = make([call()]); await agent.run();
  assert.equal(paper.s.positions.length, 1); assert.equal(paper.s.positions[0].qty, 30); assert.deepEqual(agent.reasons(), {});
});
test('a lot that is too dear is refused, with its cost', async () => {
  const { paper, agent } = make([call()], 1800); await agent.run();
  assert.equal(paper.s.positions.length, 0); assert.match(agent.reasons().a, /One lot costs ₹54,000, more than 10%/);
});
test('each call not taken has its reason', async () => {
  const why = (set, more) => { const { paper, agent } = make([call(more)]); Object.assign(paper.s.settings, set); return agent.reasons().a; };
  assert.match(why({ on: false }), /agent is off/); assert.match(why({ kinds: ['swing'] }), /not ticked/); assert.match(why({}, { grade: 'D' }), /Rated D/);
  assert.match(why({}, { bar: 7 }), /up to 10 minutes old/); assert.match(why({}), /looking at it now/);
  const { paper, agent } = make([call({ last: 1 })]); agent.engine.priceOf = () => 62900; await agent.run();
  assert.equal(paper.s.positions.length, 0); assert.match(agent.reasons().a, /already moved too far/);
});
test('a second signal on the same index says another trade was open', async () => {
  const { agent } = make([call(), call({ id: 'b' })]); await agent.run(); const r = agent.reasons();
  assert.deepEqual(Object.keys(r).length, 1); assert.match(Object.values(r)[0], /Another BANK NIFTY option trade/);
});

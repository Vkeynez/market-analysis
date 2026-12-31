import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Sharing, runGit, read, cleanName, BRANCH } from '../lib/share.js';
import { Paper } from '../lib/paper.js';
import { Agent } from '../lib/agent.js';

const NOW = Date.parse('2026-12-29T11:00:00+05:30');
const git = (dir, ...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const id = (dir) => { git(dir, 'config', 'user.name', 'Real Name'); git(dir, 'config', 'user.email', 'secret@example.com'); };
async function world(t) {
  const root = await mkdtemp(join(tmpdir(), 'share-')); t.after(() => rm(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(root, 'hub.git')]);
  const first = join(root, 'one'); git(root, 'clone', '-q', 'hub.git', 'one'); id(first);
  await writeFile(join(first, 'server.js'), '1'); git(first, 'checkout', '-qb', 'main'); git(first, 'add', '.'); git(first, 'commit', '-qm', 'Code'); git(first, 'push', '-qu', 'origin', 'main');
  git(root, 'clone', '-q', 'hub.git', 'two'); id(join(root, 'two'));
  return { root, one: first, two: join(root, 'two') };
}
const call = (x = {}) => ({ id: '2026-12-29|options:orb:long|NIFTY', kind: 'options', setupId: 'options:orb:long', symbol: 'NIFTY', name: 'NIFTY', side: 1, status: 'open', date: '2026-12-29', bar: 20, entry: 100, stop: 98, target: 104, ...x });
const trade = (x = {}) => ({ id: 'p1', callId: call().id, kind: 'options', setupId: 'options:orb:long', alone: false, symbol: 'NIFTY', name: 'NIFTY', sideName: 'Buy call', side: 1, dir: 1, qty: 65, entry: 200, last: 210, reserved: 13000, fee: 25, option: { type: 'CE', strike: 26000, expiry: '2027-01-05', lot: 65 }, date: '2026-12-29', time: NOW - 1000, priced: NOW - 1000, reason: 'Because', ...x });
function app(dir, c = { now: NOW }) {
  const mem = {}, store = { get: (k) => mem[k], set: async (k, v) => { mem[k] = v; } };
  const engine = { universe: [{ symbol: 'INFY.NS' }], prices: new Map(), session: () => ({ state: 'open', date: '2026-12-29', minutes: 660, tradingDay: true }), current: () => ({ live: true, ageMin: 1, date: '2026-12-29', closed: 21 }), quoteOption: () => null, priceOf: () => 100 };
  const paper = new Paper(store, engine, { now: () => c.now, quote: async () => ({}) }), sharing = new Sharing({ dir, store, paper, engine, now: () => c.now });
  paper.others = sharing;
  return { c, mem, paper, sharing, engine };
}

test('one person shares, another sees it, and no code or file of either copy changes', async (t) => {
  const w = await world(t), a = app(w.one), b = app(w.two), before = [git(w.one, 'rev-parse', 'HEAD'), git(w.one, 'ls-files', '-s')];
  await writeFile(join(w.one, 'server.js'), 'half finished work'); await writeFile(join(w.one, 'mine.txt'), 'x');
  a.paper.s.positions.push(trade()); await a.sharing.sync();
  assert.equal(a.sharing.view().name, 'Real Name'); assert.equal((await a.sharing.push('  ')).ok, false);
  const r = await a.sharing.push('Ravi'); assert.ok(r.ok, r.error);
  assert.equal(a.sharing.view().changed, false); a.paper.s.positions.push(trade({ id: 'p2' })); assert.equal(a.sharing.view().changed, true);
  await b.sharing.sync(); const [p] = b.sharing.view().people;
  assert.equal(p.name, 'Ravi'); assert.equal(p.positions[0].entry * p.positions[0].qty, 13000); assert.equal(p.positions[0].pnl, 625);
  assert.deepEqual([git(w.one, 'rev-parse', 'HEAD'), git(w.one, 'ls-files', '-s')], before); assert.equal(await readFile(join(w.one, 'server.js'), 'utf8'), 'half finished work');
  assert.equal(git(w.one, 'status', '--short'), 'M server.js\n?? mine.txt'); assert.equal(git(w.root + '/hub.git', 'rev-list', '--count', 'main'), '1');
  // The email of the Git account is not published, and only this one file is.
  assert.doesNotMatch(git(w.root + '/hub.git', 'log', BRANCH, '--format=%an %ae %cn %ce %B'), /secret|Real/); assert.equal(git(w.root + '/hub.git', 'ls-tree', '--name-only', BRANCH).split('\n').length, 1);
});
test('two people who share at the same moment both stay on the list, and sharing again replaces only your own', async (t) => {
  const w = await world(t), a = app(w.one), b = app(w.two); a.paper.s.positions.push(trade()); b.paper.s.positions.push(trade({ id: 'q', symbol: 'BANKNIFTY', name: 'BANK NIFTY' }));
  const r = await Promise.all([a.sharing.push('Ravi'), b.sharing.push('Asha'), a.sharing.sync(0), b.sharing.sync(0)]); assert.ok(r[0].ok, r[0].error); assert.ok(r[1].ok, r[1].error);
  a.paper.s.positions = []; assert.ok((await a.sharing.push('Ravi')).ok);
  await Promise.all([a.sharing.sync(0), b.sharing.sync(0)]);
  assert.deepEqual(a.sharing.view().people.map((x) => [x.name, x.positions.length]), [['Asha', 1]]); assert.deepEqual(b.sharing.view().people.map((x) => [x.name, x.positions.length]), [['Ravi', 0]]);
});
test('a trade that somebody else has is not taken again, and the latest list is fetched first', async (t) => {
  const w = await world(t), a = app(w.one), b = app(w.two); await b.sharing.sync();
  a.paper.s.positions.push(trade()); await a.sharing.push('Ravi');
  assert.equal(b.paper.barred(call()), null); // not known here yet
  assert.equal((await b.paper.open(call(), { by: 'you' })).error, 'Ravi already has this trade.'); assert.equal(b.paper.s.positions.length, 0);
  assert.equal(b.sharing.taken(call({ id: 'other rule', setupId: 'options:trend:long' })), 'Ravi already has this trade.'); // same index, same way
  assert.equal(b.sharing.taken(call({ id: 'fall', side: -1 })), null); assert.equal(b.sharing.taken(call({ id: 'x', setupId: 'options:smc-ob:long' })), null); assert.equal(b.sharing.taken(call({ id: 'x', symbol: 'BANKNIFTY' })), null);
  // Both sides of a pair block both directions.
  const hero = (dir, second) => trade({ id: `h${dir}`, callId: 'h', kind: 'hero', setupId: 'hero:both:atm', pair: 'x', second, dir });
  a.paper.s.positions = [trade(), hero(1, false), hero(-1, true)]; await a.sharing.push('Ravi'); await b.sharing.sync(0);
  for (const side of [1, -1]) assert.equal(b.sharing.taken(call({ id: 'n', kind: 'hero', setupId: 'hero:range:atm', side })), 'Ravi already has this trade.');
  assert.equal(b.sharing.taken(call({ id: 'n', kind: 'hero', alone: true })), null); a.paper.s.positions.length = 1;
  // Buying both sides here is a repeat of one side there.
  a.paper.s.positions = [trade({ kind: 'hero', callId: 'h', setupId: 'hero:range:atm', dir: -1 }), trade()]; await a.sharing.push('Ravi'); await b.sharing.sync(0); const up = call({ id: 'n', kind: 'hero', setupId: 'hero:range:atm' });
  assert.equal(b.sharing.taken(up), 'Ravi already has this trade.'); b.paper.s.settings = { ...b.paper.s.settings, both: false }; assert.equal(b.sharing.taken(up), null); a.paper.s.positions.shift();
  b.c.now += 86400_000; assert.equal(b.sharing.taken(call({ id: 'tomorrow' })), null); // yesterday's day trade is over
  a.paper.s.closed = [{ ...a.paper.s.positions.pop(), exit: 220, pnl: 1200, why: 'Target reached', closed: NOW }]; await a.sharing.push('Ravi'); await b.sharing.sync(0);
  assert.equal(b.sharing.taken(call()), 'Ravi already traded this one.'); assert.equal(a.sharing.taken(call()), null); // never your own
});
test('without an answer from the repository a trade waits only if others share', async (t) => {
  const w = await world(t), a = app(w.one), b = app(w.two), alone = app(w.two); a.paper.s.positions.push(trade({ symbol: 'SENSEX', callId: 'z' }));
  git(w.two, 'remote', 'set-url', 'origin', join(w.root, 'gone.git')); assert.equal(await alone.sharing.fresh(), null);
  git(w.two, 'remote', 'set-url', 'origin', join(w.root, 'hub.git')); await a.sharing.push('Ravi'); await b.sharing.sync();
  git(w.two, 'remote', 'set-url', 'origin', join(w.root, 'gone.git')); 
  const r = await b.paper.open(call(), {}); assert.match(r.error, /Could not check which trades others have taken/); assert.ok(r.again);
  const later = app(w.two); assert.match(await later.sharing.fresh(), /Could not check/); assert.equal(later.sharing.view().people[0].name, 'Ravi'); // known from the last time
  // A new copy knows only what git clone brought, and that is enough to wait.
  git(w.root, 'clone', '-q', 'hub.git', 'three'); const c = app(join(w.root, 'three')); git(join(w.root, 'three'), 'remote', 'set-url', 'origin', join(w.root, 'gone.git')); assert.match(await c.sharing.fresh(), /Could not check/);
});
test('a newer version of the code is noticed, and then a missing restart', async (t) => {
  const w = await world(t), b = app(w.two); await b.sharing.sync(); assert.deepEqual(b.sharing.view().code, { update: false, restart: false });
  await writeFile(join(w.one, 'server.js'), '2'); git(w.one, 'commit', '-qam', 'New'); git(w.one, 'push', '-q');
  await b.sharing.sync(0); assert.deepEqual(b.sharing.view().code, { update: true, restart: false });
  git(w.two, 'pull', '-q'); await b.sharing.sync(0); assert.deepEqual(b.sharing.view().code, { update: false, restart: true });
});
test('sharing is off outside a copy of its own, and says why it failed without showing a password', async (t) => {
  const w = await world(t), none = app(w.root); await none.sharing.sync(); assert.match(none.sharing.view().off, /git clone/); assert.equal(await none.sharing.fresh(), null);
  const inner = join(w.one, 'inner'); execFileSync('mkdir', [inner]); const x = app(inner); assert.match((await x.sharing.push('Ravi')).error, /git clone/);
  const bad = app(w.one); bad.sharing.git = async () => { throw new Error("fatal: strange https://ravi:hunter2@github.com/x failed"); }; bad.sharing.ready = Promise.resolve();
  const r = await bad.sharing.push('Ravi'); assert.match(r.error, /strange/); assert.doesNotMatch(r.error, /hunter2/);
});
test('a shared file with wrong or strange contents cannot get through', () => {
  const ok = { v: 1, name: 'Ravi', at: NOW, equity: 5e5, start: 5e5, closedCount: 0, wins: 0, positions: [], closed: [] }, put = (x) => read(JSON.stringify({ ...ok, ...x }));
  for (const x of ['', 'null', '[]', '{}', '{"v":1}', JSON.stringify({ ...ok, name: ' ' }), JSON.stringify({ ...ok, at: 'now' })]) assert.equal(read(x), null);
  assert.equal(put({ positions: [trade({ qty: 'x' }), trade({ entry: 0 }), trade({ option: { type: 'CE', strike: '1', expiry: 'x' } }), trade({ kind: '__proto__' }), null, 5] }).positions.length, 0);
  const [p] = put({ positions: [trade({ evil: 1, reason: 'a'.repeat(999), name: 'A\u202eB\n' })] }).positions; assert.equal(p.evil, undefined); assert.equal(p.reason.length, 300); assert.equal(p.name, 'A B ');
  for (const bad of [{ date: { toString: 1 } }, { date: ['2026-12-29'] }]) assert.equal(put({ positions: [trade(bad)] }).positions[0].date, null);
  for (const o of [{ expiry: { toString: 1 } }, { strike: { toString: 1 } }]) assert.equal(put({ positions: [trade({ option: { ...trade().option, ...o } })] }).positions.length, 0);
  assert.equal(put({ positions: Array(500).fill(trade()) }).positions.length, 60); assert.equal(cleanName(' a <b>\n c '), 'a b c');
});
test('trades that must have ended are not shown as open, and the total follows the prices', async (t) => {
  const w = await world(t), a = app(w.one), b = app(w.two), share = trade({ id: 's', callId: 's', kind: 'swing', option: null, symbol: 'INFY.NS', name: 'Infosys', qty: 10, entry: 1500, last: 1500, fee: 0 });
  a.paper.s.positions = [trade(), share]; await a.sharing.push('Ravi'); await b.sharing.sync(); const total = b.sharing.view().people[0].equity;
  b.engine.prices.set('INFY.NS', { price: 1600, time: NOW / 1000 + 60 }); let [p] = b.sharing.view().people; assert.equal(p.positions.length, 2); assert.equal(p.equity - total, 1000);
  assert.deepEqual(b.sharing.symbols(), ['INFY.NS']); b.c.now += 86400_000; [p] = b.sharing.view().people; assert.deepEqual([p.positions.map((x) => x.id), p.ended], [['s'], 1]);
});
test('a private tag stays private when trades are shared', async (t) => {
  const w = await world(t), a = app(w.one); git(w.one, 'config', 'push.followTags', 'true'); git(w.one, 'tag', '-a', 'mine', '-m', 'x');
  assert.ok((await a.sharing.push('Ravi')).ok); assert.equal(git(join(w.root, 'hub.git'), 'tag'), '');
});
test('the agent asks others once, before Claude, and takes the next call when the best one is taken', async () => {
  const mem = {}, c = { now: NOW }, engine = { session: () => ({ state: 'open', date: '2026-12-29', minutes: 660 }), current: () => ({ live: true, ageMin: 1, closed: 21 }), list: () => [call({ grade: 'B' }), call({ id: 'down', side: -1, stop: 102, target: 96, grade: 'C' })] };
  const paper = new Paper({ get: (k) => mem[k], set: async (k, v) => { mem[k] = v; } }, engine, { now: () => c.now }); Object.assign(paper.s.settings, { on: true, claude: true }); paper.mark = async () => {}; paper.prices = async (l) => new Map(l.map((x) => [x.id, { price: 100, time: NOW }]));
  let asked = 0, checks = 0, unsure = 'Could not check'; const opened = []; paper.others = { done: 1, fresh: async () => { checks++; return unsure; }, taken: (x) => (x.side > 0 ? 'Ravi already has this trade.' : null) };
  const agent = new Agent({ engine, paper, ratings: { setups: {} }, now: () => c.now, client: {} }); agent.askClaude = async (l) => { asked++; return l.map((x) => ({ call: x, take: true, by: 'claude', reason: '' })); };
  paper.open = async (x) => { opened.push(x.id); return { ok: true }; };
  await agent.run(); assert.deepEqual([asked, checks, opened.length], [0, 1, 0]); unsure = null; await agent.run(); assert.deepEqual([asked, checks, opened], [1, 2, ['down']]);
});
test('a slow answer counts for the next try, a clock set back does not block, and a deleted list is forgotten', async (t) => {
  const w = await world(t), a = app(w.one), b = app(w.two); a.paper.s.positions = [trade()]; await a.sharing.push('Ravi'); git(w.two, 'fetch', '-q'); git(w.root + '/hub.git', 'branch', '-D', BRANCH);
  assert.equal(await b.sharing.fresh(), null); assert.equal(b.sharing.taken(call()), null); // only the old copy from the last pull had it
  b.c.now -= 3600_000; const n = b.sharing.done; assert.equal(await b.sharing.fresh(), null); assert.equal(b.sharing.done, n + 1);
  Object.assign(b.sharing, { owed: b.sharing.done, slow: b.c.now }); const m = b.sharing.started; assert.equal(await b.sharing.fresh(), null); assert.equal(b.sharing.started, m);
  await b.sharing.fresh(); assert.equal(b.sharing.started, m); // used once, and then the pause after a slow answer holds
});
test('long-term shares count by the age of the list, day trades end with the market, and a pair is one trade', async (t) => {
  const w = await world(t), a = app(w.one), b = app(w.two), leg = (id, second) => trade({ id, callId: 'h', kind: 'hero', setupId: 'hero:both:atm', pair: 'x', second });
  a.paper.s.positions = [trade({ id: 'l', callId: 'old', kind: 'long', setupId: 'long:momentum', option: null, symbol: 'INFY.NS', date: '2026-10-30' }), leg('1', false), leg('2', true)]; await a.sharing.push('Ravi'); await b.sharing.sync();
  let [p] = b.sharing.view().people; assert.deepEqual([p.open, p.ended], [2, 0]); assert.equal(b.sharing.taken(call({ id: 'new', kind: 'long', setupId: 'long:momentum', symbol: 'INFY.NS' })), 'Ravi already has this trade.');
  b.c.now += 5 * 3600_000; [p] = b.sharing.view().people; assert.deepEqual([p.open, p.ended], [1, 1]);
});
test('a hosted copy reads what others share but never pushes', async (t) => {
  const w = await world(t), a = app(w.one), b = app(w.two); b.sharing.hosted = true; a.paper.s.positions = [trade()]; await a.sharing.push('Ravi');
  assert.match((await b.sharing.push('Asha')).error, /server/); await b.sharing.sync(0); assert.equal(b.sharing.view().people.length, 1); assert.equal(b.sharing.taken(call()), 'Ravi already has this trade.');
});
test('git that does not answer is given up on time', async (t) => {
  const w = await world(t), started = Date.now(); await assert.rejects(runGit(w.one)(['-c', 'alias.wait=!sleep 20', 'wait'], { wait: 300 }), /timed out/); assert.ok(Date.now() - started < 3000);
});

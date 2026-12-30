// Shares paper trades through this app's own Git repository. Each person's trades
// are one file on a separate branch, so sharing never touches the code, the files
// on this computer or anyone else's trades.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { sameSlot } from './paper.js';
import { ist, CLOSE } from './clock.js';

export const BRANCH = 'paper-trades';
const OURS = `refs/app/${BRANCH}`, CODE = 'refs/app/code/';
const WAIT_MS = 30_000, SIGN_IN_MS = 180_000, PAUSE_MS = 10_000, CHECK_MS = 8000, MOST_BYTES = 2_000_000, PEOPLE = 30, CLOSED = 200;
const FILE = /^[a-f0-9]{16}\.json$/;

// Runs git without ever asking a question: there is nobody to type an answer.
export function runGit(dir) {
  return (args, { input = '', env = {}, wait = WAIT_MS } = {}) => new Promise((ok, fail) => {
    const p = spawn('git', args, { cwd: dir, detached: process.platform !== 'win32', windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...env } });
    const out = []; let size = 0, err = '';
    const stop = () => { try { process.platform === 'win32' ? spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {}) : process.kill(-p.pid, 'SIGKILL'); } catch { /* already ended */ } };
    // Answers at once: a program that git started may hold on for longer.
    const timer = setTimeout(() => { stop(); p.stdout.destroy(); p.stderr.destroy(); fail(new Error('timed out')); }, wait);
    p.stdout.on('data', (b) => { size += b.length; if (size > MOST_BYTES * 2) stop(); else out.push(b); });
    p.stderr.on('data', (b) => { err = (err + b).slice(-4000); });
    p.stdin.on('error', () => {});
    p.on('error', (e) => { clearTimeout(timer); fail(e); });
    p.on('close', (code) => { clearTimeout(timer); code === 0 ? ok(Buffer.concat(out).toString('utf8')) : fail(Object.assign(new Error(err.trim() || `git ${args[0]} failed`), { code })); });
    p.stdin.end(input);
  });
}
// What went wrong, in words for the page. Never shows a password kept in an address.
function plain(e) {
  const t = String(e.message).replace(/\/\/[^/@\s]*@/g, '//');
  if (e.code === 'ENOENT') return 'Git is not installed on this computer.';
  if (/could not read Username|Authentication failed|Permission to .* denied|Permission denied|403|Write access|protected branch|Repository not found/i.test(t)) return 'GitHub refused it. This computer must be signed in to GitHub with an account that can push to this repository.';
  if (t === 'timed out') return 'GitHub did not answer in time. If a sign-in window opened, finish signing in and try again.';
  if (/resolve host|timed out|Failed to connect|Connection (refused|reset)|Network is unreachable/i.test(t)) return 'GitHub could not be reached. Check your internet connection.';
  return `Git said: ${t.split('\n').filter(Boolean).at(-1).slice(0, 200)}`;
}

// ---- the shared file ----
const n = (v) => (Number.isFinite(v) ? v : null), text = (v, most) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, most) : '');
const KINDS = ['intraday', 'options', 'hero', 'swing', 'long'];
// Only known fields of the right type get through, in both directions: the file
// can be written by anyone who can push to the repository.
function trade(p, over) {
  if (!p || typeof p !== 'object' || !KINDS.includes(p.kind)) return null;
  const o = p.option, qty = n(p.qty), entry = n(p.entry), last = n(p.last), time = n(p.time), side = p.side === -1 ? -1 : 1;
  if (!(qty > 0 && entry > 0 && last >= 0 && time > 0) || !p.name) return null;
  if (o && !(['CE', 'PE'].includes(o.type) && Number.isFinite(o.strike) && o.strike > 0 && isDate(o.expiry))) return null;
  const out = { id: text(p.id, 80), callId: text(p.callId, 120), setupId: text(p.setupId, 60), alone: p.alone === true, dir: p.dir === -1 ? -1 : 1, date: isDate(p.date) ? p.date : null, kind: p.kind, symbol: text(p.symbol, 30), name: text(p.name, 60), sideName: text(p.sideName, 20), side, qty, entry, last, fee: Math.max(0, n(p.fee) ?? 0), time, priced: n(p.priced), reason: text(p.reason, 300), setup: text(p.setup, 100), option: o ? { type: o.type, strike: o.strike, expiry: o.expiry } : null, pair: p.pair ? text(p.pair, 60) : null, second: p.second === true, pairAt: n(p.pairAt) };
  if (!over) return out;
  const pnl = n(p.pnl), exit = n(p.exit), closed = n(p.closed);
  return pnl == null || exit == null || !(closed > 0) ? null : { ...out, exit, pnl, closed, why: text(p.why, 80) };
}
const isDate = (d) => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d));
const trades = (list, over, most) => (Array.isArray(list) ? list : []).slice(0, most).map((p) => trade(p, over)).filter(Boolean);
export const cleanName = (v) => text(v, 60).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30);
// One bad file is left out and never stops the others from loading.
export function read(json) { try { return known(JSON.parse(json)); } catch { return null; } }
function known(d) {
  const name = cleanName(d?.name), at = n(d?.at), equity = n(d?.equity), start = n(d?.start);
  if (d?.v !== 1 || !name || !(at > 0 && at < 8e15) || equity == null || !(start > 0)) return null;
  return { name, at, equity, start, closedCount: n(d.closedCount) ?? 0, wins: n(d.wins) ?? 0, positions: trades(d.positions, false, 60), closed: trades(d.closed, true, CLOSED) };
}

// Whether a trade that was open when it was shared can still be open. Day trades
// end the same day, and nobody holds an option after it expires.
const DAILY = ['swing', 'long'];
// A long-term share has no time limit, so there the age of the shared list counts.
function still(p, at, now) {
  const t = ist(now), age = (now - (p.kind === 'long' ? at : Date.parse(p.date))) / 86400_000;
  return Boolean(p.date) && (DAILY.includes(p.kind) ? age < 45 : p.date === t.date && t.minutes < CLOSE) && !(p.option?.expiry < t.date);
}

export class Sharing {
  // `hosted`: on a server, which cannot push and gets new code by itself.
  constructor({ dir, store, paper, engine, hosted = false, now = Date.now, git = runGit(dir) }) {
    Object.assign(this, { hosted, store, paper, engine, now, git });
    this.people = []; this.error = null; this.started = 0; this.done = 0; // syncs: the last one started, and the last one that worked
    this.off = null; this.code = { update: false, restart: false }; this.known = new Set(engine.universe?.map((u) => u.symbol) ?? []);
  }
  // Runs once: is this a copy made with git, and which branch does its code follow?
  setup() {
    return (this.ready ??= (async () => {
      try {
        // The app must be the whole repository, so a folder kept inside another one never shares there.
        const inside = await this.git(['rev-parse', '--show-prefix']);
        if (inside.trim()) throw new Error('not its own repository');
        await this.git(['remote', 'get-url', 'origin']);
      } catch (e) { this.off = e.code === 'ENOENT' ? plain(e) : 'Sharing works only in a copy of the app made with git clone.'; return; }
      // Older versions do not know this option.
      const [major, minor] = ((await this.git(['--version'])).match(/(\d+)\.(\d+)/) ?? [0, 0, 0]).slice(1).map(Number);
      this.quiet = major > 2 || (major === 2 && minor >= 29) ? ['--no-write-fetch-head'] : [];
      this.head = (await this.git(['rev-parse', 'HEAD']).catch(() => '')).trim();
      const up = (await this.git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).catch(() => '')).trim();
      this.follows = up.startsWith('origin/') ? up.slice(7) : null;
      this.suggested = cleanName(await this.git(['config', 'user.name']).catch(() => ''));
    })());
  }
  me() { return this.store.get('share') ?? {}; }

  // The star lets a branch be missing. Nothing a `git pull` in another window
  // uses is written, so the two cannot get in each other's way.
  fetch() { return (this.line = (this.line ?? Promise.resolve()).catch(() => {}).then(() => this.ask())); } // one at a time
  ask() {
    const code = this.follows ? [`+refs/heads/${this.follows}*:${CODE}${this.follows}*`] : [];
    return this.git(['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--quiet', '--no-tags', '--prune', ...this.quiet, '--refmap=', 'origin', `+refs/heads/${BRANCH}*:${OURS}*`, ...code], { env: { GCM_INTERACTIVE: 'never' } });
  }
  tip(ref = OURS) { return this.git(['rev-parse', '--verify', '--quiet', ref]).then((x) => x.trim(), () => null); }

  recent(t, ms) { const age = this.now() - t; return age >= 0 && age < ms; } // the computer's clock can be set back

  // Gets what others have shared and whether the app has a newer version. Many
  // open pages share one request.
  sync(pause = PAUSE_MS) {
    if (this.flight) return this.flight;
    if (this.recent(this.checked, pause)) return Promise.resolve();
    const mine = ++this.started;
    return (this.flight = (async () => {
      await this.setup();
      if (this.off) return;
      try { if (this.seen === undefined) await this.load(true); await this.fetch(); await this.load(); await this.version(); this.error = null; this.good = this.now(); this.done = mine; }
      catch (e) { this.error = plain(e); }
      this.checked = this.now();
    })().finally(() => { this.flight = null; }));
  }
  async load(first = false) {
    // Until the first answer from GitHub, what the last `git pull` brought is used.
    const tip = await this.tip() ?? (first ? await this.tip(`refs/remotes/origin/${BRANCH}`) : null);
    if (tip === this.seen) return;
    const files = tip ? (await this.git(['ls-tree', '-z', '-l', tip])).split('\0').filter(Boolean).map((l) => l.match(/^\d+ blob ([a-f0-9]+) +(\d+)\t(.+)$/)).filter((m) => m && FILE.test(m[3]) && Number(m[2]) <= MOST_BYTES).slice(0, 200) : [];
    const people = [];
    for (const [, blob, , file] of files) { const x = read(await this.git(['cat-file', 'blob', blob])); if (x) people.push({ id: file.slice(0, 16), ...x }); }
    this.people = people.sort((a, b) => b.at - a.at).slice(0, PEOPLE); this.seen = tip;
  }
  async version() {
    if (this.hosted || !this.follows || !this.head) return;
    const news = CODE + this.follows, behind = Number(await this.git(['rev-list', '--count', `HEAD..${news}`]).catch(() => 0));
    // Already pulled, but this program started before that.
    const old = await this.git(['diff', '--quiet', this.head, 'HEAD', '--', 'server.js', 'lib', 'data', 'package.json']).then(() => false, (e) => e.code === 1);
    this.code = { update: behind > 0, restart: old };
  }

  mark() { const { positions, closed } = this.paper.s; return `${positions.map((p) => p.id).join()}|${closed[0]?.id ?? ''}`; }
  file(name) {
    const s = this.paper.s, v = this.paper.view();
    return JSON.stringify({ v: 1, name, at: this.now(), equity: v.equity, start: v.start, closedCount: v.closedCount, wins: v.wins, positions: trades(s.positions, false, 60), closed: trades(s.closed, true, CLOSED) });
  }
  async push(input) {
    const name = cleanName(input);
    if (this.hosted) return { ok: false, error: 'This copy is on a server and cannot share to GitHub.' };
    if (!name) return { ok: false, error: 'Type the name others should see.' };
    if (this.store.broken) return { ok: false, error: 'The paper account could not be loaded from the database.' };
    if (this.pushing) return { ok: false, error: 'Already sharing.' };
    this.pushing = true;
    try {
      await this.setup();
      if (this.off) return { ok: false, error: this.off };
      const id = FILE.test(`${this.me().id}.json`) ? this.me().id : randomBytes(8).toString('hex'), mark = this.mark(), text = this.file(name), at = this.now();
      // Kept before the push, so a push that worked but was not answered is not shared twice.
      await this.store.set('share', { ...this.me(), id, name });
      const who = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: 'paper@localhost', GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: 'paper@localhost' };
      const blob = (await this.git(['hash-object', '-w', '--stdin'], { input: text })).trim();
      for (let left = 4; ; left--) {
        await this.fetch();
        const parent = await this.tip(), rest = parent ? (await this.git(['ls-tree', '-z', parent])).split('\0').filter((l) => l && !l.endsWith(`\t${id}.json`)) : [];
        const tree = (await this.git(['mktree', '-z'], { input: [...rest, `100644 blob ${blob}\t${id}.json`].map((l) => `${l}\0`).join('') })).trim();
        const commit = (await this.git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'Share paper trades'], { env: who })).trim();
        // Sent to the address, not to "origin", so git does not touch a reference that a pull may be using.
        const to = (await this.git(['remote', 'get-url', '--push', 'origin'])).trim();
        try { await this.git(['push', '--quiet', '--no-follow-tags', to, `${commit}:refs/heads/${BRANCH}`], { wait: SIGN_IN_MS }); break; }
        // Somebody else shared at the same moment: put this on top of theirs.
        catch (e) { if (left <= 1 || !/fetch first|non-fast-forward|cannot lock ref|failed to update ref|reference already exists/i.test(e.message)) throw e; }
      }
      await this.store.set('share', { id, name, at, mark });
      return { ok: true };
    } catch (e) { return { ok: false, error: `Not shared. ${plain(e)}` }; }
    finally { this.pushing = false; }
  }

  others() { return this.people.filter((x) => x.id !== this.me().id); }
  // Asked before every new trade: gets the latest shared trades, in a request that
  // starts after the question. Returns why the trade must wait, or null. Trades
  // made in one go can share one answer: `since` is the sync to accept.
  async fresh(since = 0) {
    await this.setup();
    const late = (t, ms) => this.recent(t, ms);
    // An answer that came just after the last question gave up counts for this one.
    if (this.off || (since && this.done >= since && late(this.good, PAUSE_MS)) || (this.owed && this.done >= this.owed && late(this.good, PAUSE_MS * 2))) { this.owed = 0; return null; }
    const need = this.started + 1;
    let timer;
    // After a failure it does not ask again at once, so that the agent is not held up.
    if (!(this.error && late(this.checked, PAUSE_MS)) && !(late(this.slow, WAIT_MS) && !(this.good > this.slow))) {
      const limit = new Promise((r) => { timer = setTimeout(() => { this.slow = this.now(); this.owed = need; r(); }, CHECK_MS); });
      await Promise.race([limit, (async () => { await this.flight; await this.sync(0); })()]);
      clearTimeout(timer);
    }
    // With nobody else sharing there is nothing to repeat, so a failure does not matter.
    return this.done >= need || !this.others().length ? null : `Could not check which trades others have taken, so this one was not taken. ${this.error ?? 'GitHub is slow to answer.'}`;
  }
  // Who else has this trade: the same call, or an open one of the same type, in
  // the same share or index and the same direction. Null when nobody has.
  taken(call) {
    // With this setting a hero call buys both directions.
    const two = call.kind === 'hero' && !call.alone && this.paper.s.settings.both;
    for (const x of this.others()) {
      if (x.closed.some((p) => p.callId === call.id)) return `${x.name} already traded this one.`;
      // Whoever holds both sides of a pair holds both directions.
      if (x.positions.some((p) => p.callId === call.id || (p.symbol === call.symbol && (two || p.pair || p.dir === call.side) && sameSlot(p, call) && still(p, x.at, this.now())))) return `${x.name} already has this trade.`;
    }
    return null;
  }

  // Shares held by others whose price this app can follow too.
  symbols() { return [...new Set(this.others().flatMap((x) => x.positions.filter((p) => !p.option && this.known.has(p.symbol) && still(p, x.at, this.now()))).map((p) => p.symbol))].slice(0, 60); }
  // Their open trades at the newest price known here.
  priced(p) {
    const q = p.option ? this.engine.quoteOption(p.symbol, p.option) : this.engine.prices.get(p.symbol), last = p.option ? q?.bid : q?.price, time = p.option ? q?.time : q?.time * 1000;
    const x = last > 0 && time > (p.priced ?? 0) ? { ...p, last, priced: time } : p;
    return { ...x, pnl: x.side * (x.last - x.entry) * x.qty - x.fee };
  }
  view() {
    const me = this.me(), count = (list) => list.filter((p) => !(p.second && list.some((y) => y.pair === p.pair && y !== p))).length; // both sides of a pair are one trade
    return { hosted: this.hosted, off: this.off, error: this.error, name: me.name ?? this.suggested ?? '', at: me.at ?? null, changed: me.at ? me.mark !== this.mark() : false, code: this.code,
      people: this.others().map((x) => {
        const open = x.positions.filter((p) => still(p, x.at, this.now())), positions = open.map((p) => this.priced(p));
        // The total moves with the prices of the trades below it.
        return { ...x, closed: x.closed.slice(0, 50), positions, open: count(open), ended: count(x.positions) - count(open), equity: positions.reduce((t, p, i) => t + p.side * (p.last - open[i].last) * p.qty, x.equity) };
      }) };
  }
}

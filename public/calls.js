// Trading calls, the paper-trading agent and the backtest ratings.
import { $, el, get, post, num, signed, pct, tone, isoDay, code, store, pairs, fill } from '/dom.js';
import { tile } from '/home.js';
import { meter } from '/pictures.js';

const rs = (v, d = 2) => (v == null ? '–' : `₹${num(v, d)}`);
const money = (v) => (v == null ? '–' : `${v < 0 ? '−' : v > 0 ? '+' : ''}₹${num(Math.abs(v), 0)}`);
const share = (v, d = 0) => (v == null ? '–' : `${num(v * 100, d)}%`);
const time = (ms) => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
const GRADES = { A: 'made money in both halves of the test, and unlikely to be luck', B: 'made money in both halves, but it could be luck', C: 'mixed or close to zero', D: 'lost money after costs', '-': 'too few trades to say' };
const chip = (g) => el('span', { class: `chip g${g === '-' ? 'x' : g}`, title: `Backtest: ${GRADES[g]}` }, g === '-' ? 'Not rated' : `Rated ${g}`);
const STATUS = { open: 'Open', new: 'New: buy at the next open', target: 'Hit target', stop: 'Hit stop', time: 'Closed on time' };
const SECTIONS = [
  ['intraday', 'Intraday shares', 'NIFTY 50 shares, closed by 15:10 the same day.'],
  ['options', 'Index options', 'NIFTY and BANK NIFTY direction, using an at-the-money option with at least three days left.'],
  ['hero', 'Expiry day: hero or zero', 'NIFTY, SENSEX, BANK NIFTY, FIN NIFTY and MIDCAP NIFTY options on the day they expire. Bounces from an option\'s own low come from 12:30, the other signals from 14:00, and the last at 14:55. All are sold by 15:15.'],
  ['swing', 'Swing trades', 'NIFTY 200 shares, held for up to 20 trading days.'],
  ['long', 'Long term', ''],
];
const SHOWN = 6;
let calls, paper, ratings, showLost = store.get('showLost', false), ratingKind = 'all';
const expanded = new Set(), busy = new Set();
let message = null, failed = null, loadedAt = 0;

async function act(key, path, data) {
  if (busy.has(key)) return;
  busy.add(key); message = null; draw();
  try { const r = await post(path, data); if (r.settings) paper = r; }
  catch (e) { message = { key, text: e.message }; }
  busy.delete(key); draw();
}
const said = (key) => message?.key === key && el('p', { class: 'say', role: 'alert' }, message.text);
const lost = (c) => c.grade === 'D' || c.grade === '-';
const optionName = (o) => `${num(o.strike, 0)} ${o.type === 'CE' ? 'call' : 'put'}, ${isoDay(o.expiry)}`;

function card(c) {
  const o = c.option, held = paper?.positions.some((p) => p.callId === c.id), over = !['open', 'new'].includes(c.status);
  const canTrade = !over && !failed && calls.session.state === 'open' && calls.current?.live;
  const both = c.kind === 'hero' && !c.alone && paper?.settings.both, two = both && c.other;
  const rows = two ? [[over ? 'Price at the end' : 'Option price', `${rs(o.last)}${o.estimated ? ' (last trade)' : ''}`], ['Price at signal', rs(c.entry)], ['Opposite option', `${optionShort(c.other).trim()} at ${rs(c.other.entry)}`], ['Target for both', `${rs(c.other.sellAt)} together`], ['Can lose', `${rs((c.entry + c.other.entry) * o.lot, 0)} a lot of each, all of it`]] : o
    ? over && c.kind !== 'hero' ? [['Index entry', num(c.entry)], ['Index stop', num(c.stop)], ['Index target', num(c.target)]]
      : [[over ? 'Price at the end' : 'Option price', o.bid && o.ask && !o.estimated ? `${rs(o.bid)} to ${rs(o.ask)}` : `${rs(o.last)}${o.estimated ? ' (last trade)' : ''}`], ...(c.kind === 'hero' ? [['Price at signal', rs(c.entry)], ...(c.alone ? [['Earlier low, then this one', `${rs(c.low)}, then ${rs(c.held)}`]] : []), [c.status === 'target' ? 'Target, reached' : over ? 'Target, not reached' : 'Target', rs(c.target)], ...(c.stop ? [['Stop', rs(c.stop)]] : []), ['Can lose', `${rs(c.entry * o.lot, 0)} a lot, all of it`]]
      : [['Index entry', num(c.entry)], ['Index stop', `${num(c.stop)}${o.stop ? ` (option about ${rs(o.stop)})` : ''}`], ['Index target', `${num(c.target)}${o.target ? ` (option about ${rs(o.target)})` : ''}`], ['Lot', `${o.lot}, about ${rs((o.ask ?? o.last) * o.lot, 0)}`]])]
    : [['Entry', rs(c.entry)], ['Stop', rs(c.stop)], ['Target', rs(c.target)], ['Last price', rs(c.last)]];
  const done = paper?.closed.filter((p) => p.callId === c.id) ?? [], made = done.reduce((t, p) => t + p.pnl, 0);
  const mine = c.kind === 'hero' && paper && !held && (done.length ? [el('b', {}, 'Your paper account traded this: '), el('b', { class: tone(made) }, money(made))] : over ? ['Signal only. Your paper account has no trade on it.'] : null);
  const when = c.kind === 'swing' ? `Signal on ${isoDay(c.date)}` : `${c.time}${c.exitTime ? ` to ${c.exitTime}` : ''}`;
  return el('li', { class: `call${over ? ' over' : ''}` },
    el('div', { class: 'top' }, el('div', {}, c.symbol.endsWith('.NS') ? el('button', { class: 'name', type: 'button', 'data-key': `n${c.id}`, onclick: () => document.dispatchEvent(new CustomEvent('open-share', { detail: c.symbol })) }, c.name) : el('b', { class: 'name' }, c.name),
      el('p', {}, el('b', { class: c.side > 0 ? 'up' : 'down' }, c.sideName), o ? ` ${optionName(o)}` : '')), chip(c.grade)),
    !over && !two && c.target > 0 && c.last > 0 && c.stop != null && (() => { const now = c.kind === 'hero' ? o.bid ?? o.last : c.last, place = (v) => (v - c.stop) / (c.target - c.stop); return el('div', {}, meter(place(c.entry), place(now)), el('div', { class: 'ends' }, el('span', {}, c.stop ? 'Stop' : 'Zero'), el('span', {}, 'Target'))); })(),
    pairs(rows),
    el('p', { class: 'note' }, `${c.setup}. ${two ? `${c.when} Both sides are bought and sold together at 2.5 times their cost, or at 15:15. The result below is for this ${o.type === 'CE' ? 'call' : 'put'} alone, ${c.stop ? `sold at ${rs(c.target)}, at its stop of ${rs(c.stop)}` : `sold at ${rs(c.target)}`} or at 15:15.` : c.how}${both && !c.other && !over ? (c.noOther ? ' There is no opposite option in the same price range, so both sides cannot be bought.' : ' Waiting for a price for the opposite option.') : ''}${c.status === 'new' ? ' These prices use the last close: if it opens elsewhere, move the stop and target by the same amount.' : ''}`),
    c.quick && el('p', { class: 'note' }, `Found on live prices at ${new Date(c.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })}, for ${rs(c.entry)}.${c.minute ? ` The one-minute check found it at ${c.minute.time}, for ${rs(c.minute.price)}${c.minute.strike === o.strike ? '' : ` on the ${num(c.minute.strike, 0)}`}.` : ''}`),
    c.writers && el('p', { class: 'note' }, `Open ${o.type === 'CE' ? 'calls' : 'puts'} near the price ${c.writers.change < 0 ? 'fell' : 'rose'} ${num(Math.abs(c.writers.change) * 100, 1)}% in ${c.writers.minutes} minutes before the signal${c.writers.change <= -0.02 ? ': writers were leaving' : ''}. Not backtested.`),
    el('div', { class: 'foot' }, el('span', {}, `${when} · `, el('b', { class: over ? tone(c.r) : '' }, STATUS[c.status]), c.r != null && c.status !== 'new' ? el('span', { class: tone(c.r) }, ` ${signed(c.r, 1)} × risk`) : ''),
      held ? el('b', {}, 'In paper account') : canTrade && (!both || two) ? el('button', { type: 'button', class: 'act', 'data-key': `t${c.id}`, disabled: busy.has(c.id), onclick: () => act(c.id, '/api/paper/trade', { call: c.id }) }, two ? 'Paper trade both' : 'Paper trade') : ''),
    mine && el('p', { class: 'note' }, mine),
    said(c.id));
}

const problemOf = (names) => names.map((n) => calls.problems[n]).find(Boolean);
function group(id, title, sub) {
  const x = calls.calls[id];
  if (id === 'long') return longGroup(title, x);
  const all = id === 'hero' ? x.calls : x, bad = all.filter(lost).length, list = id === 'hero' || showLost ? all : all.filter((c) => !lost(c));
  const shown = expanded.has(id) ? list : list.slice(0, SHOWN);
  let empty = id === 'hero' ? x.note : `No call right now.${bad ? ` ${bad} ${bad === 1 ? 'signal is' : 'signals are'} hidden because ${bad === 1 ? 'its setup' : 'their setups'} lost money in testing.` : ''}`;
  const loaded = id === 'swing' ? calls.loaded.daily : calls.loaded.day, down = problemOf(id === 'swing' ? ['Daily prices'] : ['Prices', 'Earlier prices']);
  if (!loaded) empty = down ? 'Prices could not be loaded, so there are no calls to show. Trying again.' : 'Loading prices…';
  if (id === 'hero' && !x.today?.length && x.next?.length) empty += ` Next: ${x.next.filter((n) => n.date === x.next[0].date).map((n) => n.name).join(', ')} on ${isoDay(x.next[0].date)}.`;
  const tested = id === 'hero' && ratings ? ratings.setups.filter((s) => s.kind === 'hero' && s.rating?.trades).map((s) => s.rating.avg * 100) : [];
  const odds = tested.length > 0 && `In testing, all ${tested.length} ways of trading this window ${Math.max(...tested) < 0 ? `lost money: ${num(-Math.max(...tested), 0)}% to ${num(-Math.min(...tested), 0)}% of the option price per trade on average` : `averaged ${pct(Math.min(...tested), 0)} to ${pct(Math.max(...tested), 0)} per trade`}.`;
  return el('section', { class: 'group', 'data-kind': id }, el('h3', {}, title, list.length ? el('span', { class: 'dim' }, ` ${list.length}`) : ''), el('p', { class: 'note' }, sub),
    odds && el('p', { class: 'note' }, odds),
    id === 'hero' && x.today?.length > 0 && paper && !(paper.settings.on && paper.settings.kinds.includes('hero')) && el('p', { class: 'say' }, 'The agent will not take these by itself: turn it on and tick Hero/zero, or press Paper trade on a card.'),
    id === 'hero' && readyList(x.ready),
    list.length ? el('ul', { class: 'cards' }, shown.map(card)) : el('p', { class: 'empty' }, empty),
    list.length > SHOWN && el('button', { type: 'button', class: 'more', 'data-key': `m${id}`, onclick: () => { expanded.has(id) ? expanded.delete(id) : expanded.add(id); draw(); } }, expanded.has(id) ? 'Show fewer' : `Show all ${list.length}`));
}
// Options close to their low of the day, before any signal.
function readyList(list) {
  if (!list?.length) return null;
  const how = paper?.kite?.live ? 'Checked with live prices from Kite about every 2 seconds.' : `Checked once a minute${paper?.kite?.on ? `, because Kite is not giving prices${paper.kite.error ? `: ${paper.kite.error}` : ' yet'}` : '. Start the app with Kite to check every 2 seconds'}.`;
  return el('div', { class: 'ready' }, el('h4', {}, 'Get ready: near the low of the day'), el('p', { class: 'note' }, `These are not signals yet. ${how}`),
    el('ul', {}, list.map((r) => el('li', {}, el('b', {}, optionShort(r)), el('span', {}, `${rs(r.last)}${r.live ? ' live' : ''}`), el('span', { class: 'note' }, `Low ${rs(r.low)}. ${r.from ? `Signal if it turns up to about ${rs(r.from)}` : 'Not back at the low yet'}`)))));
}
function longGroup(title, x) {
  if (!x) return el('section', { class: 'group', 'data-kind': 'long' }, el('h3', {}, title), el('p', { class: 'empty' }, calls.problems['Daily prices'] ? 'Daily prices could not be loaded. Trying again.' : 'Loading a year of prices…'));
  const r = ratings?.setups.find((s) => s.id === x.setupId)?.rating;
  return el('section', { class: 'group', 'data-kind': 'long' }, el('h3', {}, title, ' ', chip(x.grade)), el('p', { class: 'note' }, `${x.how} Hold all ${x.count} in equal amounts, not a few picks. List of ${isoDay(x.asOf)}.`),
    r && el('p', { class: 'note' }, `In testing (${isoDay(r.from, true)} to ${isoDay(r.to, true)}) this made ${share(r.yearly)} a year against ${share(r.market)} for the average share, but fell ${share(-r.worstFall)} at its worst.`),
    el('ol', { class: 'picks' }, x.rows.map((c) => el('li', {}, el('button', { type: 'button', 'data-key': c.id, onclick: () => document.dispatchEvent(new CustomEvent('open-share', { detail: c.symbol })) }, c.name), el('span', {}, rs(c.last)), el('span', { class: tone(c.yearReturn), title: 'Rise over the 11 months used for the ranking' }, pct(c.yearReturn * 100, 0))))));
}

function drawCalls() {
  if (!calls) { if (failed) $('calls-when').textContent = `${failed} Trying again.`; return; }
  const { session: s, current: cur, problems } = calls, bad = Object.keys(problems);
  const day = cur && isoDay(cur.date), stale = cur?.live && cur.ageMin > 10;
  $('calls-when').textContent = failed ? `Not updating since ${time(loadedAt)}, so do not act on these calls. ${failed} Trying again.` : [!cur ? (bad.length ? 'Prices could not be loaded.' : 'Loading prices…') : cur.live ? `Live: prices up to ${hhmm(cur)}${stale ? `, which is ${Math.round(cur.ageMin)} minutes behind` : ''}.` : `The market is closed. Day calls below are from ${day}.`, bad.length ? `Not loaded: ${bad.join(', ').toLowerCase()}. ${[...new Set(Object.values(problems))].slice(0, 2).join(' ')}` : ''].join(' ');
  $('show-lost').checked = showLost;
  fill($('call-list'), SECTIONS.map(([id, t, sub]) => group(id, t, sub)));
}
const hhmm = (cur) => { const m = 555 + cur.bars * 5; const now = new Date(calls.now + 19800e3); const n = Math.min(m, now.getUTCHours() * 60 + now.getUTCMinutes()); return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; };

const twinOf = (p) => p.pair && paper.positions.find((x) => x.pair === p.pair && x.id !== p.id);
const feedNote = () => (paper.kite?.live ? 'Option prices are live from Kite, about every 2 seconds.' : `Option prices are 1 to 2 minutes old, because free sources publish them once a minute.${paper.kite?.on ? ` Kite is not giving prices${paper.kite.error ? `: ${paper.kite.error}` : ' yet'}.` : ' Start the app with Kite for faster ones.'}`);
const KINDS = { intraday: 'Intraday', options: 'Options', hero: 'Hero/zero', swing: 'Swing', long: 'Long term' };
function drawAgent() {
  if (!paper) return;
  const s = paper.settings, set = (x) => act('settings', '/api/paper/settings', x);
  const on = $('agent-on'); on.textContent = s.on ? 'Turn off' : 'Turn on'; on.setAttribute('aria-pressed', s.on); on.disabled = busy.has('settings');
  const total = paper.equity - paper.start;
  const who = paper.mode === 'claude' ? 'Claude decides which calls to take and gives its reason.' : 'It takes every call that meets your settings. Add an Anthropic API key on the server to have Claude choose.';
  fill($('agent-body'), [
    el('p', {}, s.on ? el('b', {}, 'On. ') : el('b', {}, 'Off. '), `It trades practice money only, during market hours. ${who}`),
    pairs([['Account value', rs(paper.equity, 0)], ['Since ' + isoDay(paper.since), el('span', { class: tone(total) }, `${money(total)} (${pct((total / paper.start) * 100)})`)], ['Today', el('span', { class: tone(paper.today) }, money(paper.today))], ['Finished trades', paper.closedCount ? `${paper.closedCount}, ${paper.wins} made money` : 'None yet']], 'kv two'),
    el('div', { class: 'set' }, el('fieldset', {}, el('legend', {}, 'Trades'), Object.entries(KINDS).map(([k, t]) => el('label', {}, el('input', { type: 'checkbox', checked: s.kinds.includes(k), 'data-key': `k${k}`, onchange: (e) => set({ kinds: e.target.checked ? [...s.kinds, k] : s.kinds.filter((x) => x !== k) }) }), ` ${t}`))),
      el('label', {}, 'Lowest rating to trade', el('select', { 'data-key': 'grade', onchange: (e) => set({ minGrade: e.target.value }) }, ['A', 'B', 'C', 'D'].map((g) => el('option', { value: g, selected: g === s.minGrade }, g === 'D' ? 'D (lost in testing)' : g)))),
      el('label', {}, 'Risk per trade', el('select', { 'data-key': 'risk', onchange: (e) => set({ riskPct: Number(e.target.value) }) }, [0.25, 0.5, 1, 2].map((g) => el('option', { value: g, selected: g === s.riskPct }, `${g}%`)))),
      el('label', {}, el('input', { type: 'checkbox', checked: s.both, 'data-key': 'both', onchange: (e) => set({ both: e.target.checked }) }), ' Hero/zero: buy the opposite option too')),
    paper.storeError && el('p', { class: 'say', role: 'alert' }, `The account is not being saved: ${paper.storeError}`),
    s.on && el('p', { class: 'note' }, 'It takes only new signals, up to 10 minutes old (5 for a bounce from an option\u2019s own low). Signals from before it was switched on are left alone.'),
    ...(ratings ? s.kinds : []).filter((k) => k !== 'hero' && !ratings.setups.some((x) => x.kind === k && x.rating && 'ABCD'.indexOf(x.rating.grade) >= 0 && x.rating.grade <= s.minGrade)).map((k) => el('p', { class: 'note' }, `${KINDS[k]}: nothing will be traded, because no setup is rated ${s.minGrade} or better.`)),
    s.kinds.includes('hero') && el('p', { class: 'note' }, `Hero/zero trades ignore the lowest rating. Each uses at most 1% of the account${s.both ? ', for both sides together. Both are sold when together they are worth 2.5 times what they cost (150% profit before charges), or at 15:15' : ''}. A bounce from an option\u2019s own low is bought alone, with a stop.`),
    said('settings'),
    el('h3', {}, 'Open trades'),
    paper.positions.some((p) => p.option) && el('p', { class: 'note' }, feedNote()),
    paper.positions.length ? el('ul', { class: 'pos' }, paper.positions.map((p) => el('li', {}, el('div', {}, el('b', {}, p.name), p.option ? ` ${optionName(p.option)}` : ` ${p.sideName.toLowerCase()}`, el('p', { class: 'note' }, `${num(p.qty, 0)} at ${rs(p.entry)}, now ${rs(p.last)}${p.priced ? ` at ${new Date(p.priced).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })}` : ''}. ${p.reason}`), twinOf(p) && el('p', { class: 'note' }, `Both sides together: ${rs(p.last + twinOf(p).last)} now, sold at ${rs(p.pairAt)}.`), said(p.id)), el('b', { class: tone(p.pnl) }, money(p.pnl)), calls?.session.state === 'open' && el('button', { type: 'button', class: 'act', 'data-key': `c${p.id}`, disabled: busy.has(p.id), onclick: () => act(p.id, '/api/paper/close', { id: p.id }) }, twinOf(p) ? 'Close both' : 'Close')))) : el('p', { class: 'empty' }, 'No open trades.'),
    el('h3', {}, 'What it did'),
    paper.log.length ? el('ul', { class: 'log' }, paper.log.slice(0, expanded.has('log') ? 40 : 6).map((l) => el('li', {}, el('span', { class: 'dim' }, `${new Date(l.time).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })}, ${time(l.time)}`), el('div', {}, l.text, l.reason && el('p', { class: 'note' }, l.reason))))) : el('p', { class: 'empty' }, 'Nothing yet.'),
    paper.log.length > 6 && el('button', { type: 'button', class: 'more', 'data-key': 'mlog', onclick: () => { expanded.has('log') ? expanded.delete('log') : expanded.add('log'); drawAgent(); } }, expanded.has('log') ? 'Show less' : 'Show more'),
    el('button', { type: 'button', class: 'more', 'data-key': 'reset', onclick: () => confirm('Start the paper account again? This erases its trades and history.') && act('settings', '/api/paper/reset') }, 'Start the account again'),
  ]);
}

function drawSignals() {
  if (!calls) return;
  const k = calls.context, out = [], reading = $('signals-body').querySelector('details')?.open;
  for (const id of ['NIFTY', 'BANKNIFTY']) {
    const x = k[id], c = x?.chain;
    if (!x) continue;
    const SWEEP = { none: 'Inside yesterday’s range', high: 'Went above yesterday’s high', low: 'Went below yesterday’s low', both: 'Went past both ends of yesterday' };
    out.push(el('h3', {}, x.name), pairs([
      ...(c ? [['Expected range to ' + isoDay(c.expiry), c.straddle ? `${num(x.last - c.straddle, 0)} to ${num(x.last + c.straddle, 0)}` : '–'], ['Most call open interest above', num(c.callWall, 0)], ['Most put open interest below', num(c.putWall, 0)], ['Put/call ratio', num(c.pcr)], ['Max pain', num(c.maxPain, 0)]] : [['Option chain', 'Not loaded']]),
      ["Yesterday's high and low", `${num(x.pdh, 0)} and ${num(x.pdl, 0)}`], ['Liquidity', SWEEP[x.sweep]]]));
  }
  if (k.flows) out.push(el('h3', {}, `Institutions, ${isoDay(k.flows.date)}`), pairs([['Foreign (FII), net', `${signed(k.flows.fii, 0)} cr`, ''], ['Domestic (DII), net', `${signed(k.flows.dii, 0)} cr`], ...(k.participants ? [['FII index futures that are long', share(k.participants.fii)], ['Individuals’ index futures that are long', share(k.participants.client)]] : [])]));
  if (k.buildUp) {
    const line = (t, list) => [t, list.length ? list.map((x) => `${x.symbol} ${pct(x.price * 100, 1)}`).join(', ') : 'None'];
    out.push(el('h3', {}, `Share futures, ${isoDay(k.buildUp.date)}`), pairs([line('Price up, open interest up', k.buildUp.longBuild), line('Price down, open interest up', k.buildUp.shortBuild), line('Price up, open interest down', k.buildUp.shortCover), line('Price down, open interest down', k.buildUp.longUnwind)], 'kv wide'));
  }
  if (ratings) out.push(el('details', { open: Boolean(reading) }, el('summary', {}, 'Do these predict anything?'), el('ul', { class: 'ideas' }, ratings.ideas.map((i) => el('li', {}, el('b', {}, i.name), el('p', { class: 'note' }, `${i.found} ${i.use}`))))));
  fill($('signals-body'), out.length ? out : [el('p', { class: 'empty' }, 'Loading…')]);
}

function drawRatings() {
  if (!ratings) return;
  const kinds = [['all', 'All'], ...Object.entries(KINDS)], hero = { id: 'hero:cheap', kind: 'hero', name: 'Cheap NIFTY option on expiry morning', concept: 'Expiry', sideName: 'Buy', rating: ratings.hero };
  fill($('rating-kinds'), kinds.map(([k, t]) => el('button', { type: 'button', 'data-key': k, 'aria-pressed': String(ratingKind === k), onclick: () => { ratingKind = k; drawRatings(); } }, t)));
  const order = 'ABC-D', list = [...ratings.setups, hero].filter((s) => ratingKind === 'all' || s.kind === ratingKind).sort((a, b) => order.indexOf(a.rating?.grade ?? '-') - order.indexOf(b.rating?.grade ?? '-') || (b.rating?.t ?? -9) - (a.rating?.t ?? -9));
  $('rating-head').replaceChildren(el('tr', {}, ['Setup', 'Rating', 'Trades', 'Won', 'Average after costs', 'Against market', 'Last 3 months', 'Paper trades'].map((t) => el('th', { scope: 'col' }, t))));
  fill($('rating-rows'), list.map((s) => {
    const r = s.rating, c = ratings.check.setups?.[s.id], p = ratings.record[s.id];
    return el('tr', {}, el('td', {}, el('b', {}, s.name), el('span', { class: 'note' }, ` ${KINDS[s.kind]}, ${s.sideName.toLowerCase()} · ${s.concept}`)), el('td', {}, chip(r?.grade ?? '-')), el('td', {}, num(r?.trades, 0)), el('td', {}, share(r?.win)), el('td', { class: tone(r?.avg) }, r ? pct(r.avg * 100) : '–'),
      el('td', { class: ['swing', 'long'].includes(s.kind) ? tone(r?.edge) : '' }, ['swing', 'long'].includes(s.kind) && r ? pct(r.edge * 100) : '–'), el('td', { class: c?.trades ? tone(c.avg) : '' }, c?.trades ? `${pct(c.avg * 100)} (${num(c.trades, 0)})` : '–'), el('td', { class: p ? tone(p.pnl) : '' }, p ? `${money(p.pnl)} (${p.trades})` : '–'));
  }));
  const k = ratings.check, dated = [...ratings.setups].map((s) => s.rating).filter(Boolean);
  $('rating-kinds').hidden = false;
  $('ratings-when').textContent = `The backtest agent replays the exact rules behind the calls on past prices, ${isoDay(dated.map((r) => r.from).sort()[0], true)} to ${isoDay(dated.map((r) => r.to).sort().at(-1), true)}, and takes off costs.`;
  fill($('rating-key'), [
    el('p', {}, k.running ? `Checking the latest three months: ${share(k.progress)} of prices loaded.` : k.date ? `Latest three months checked on ${isoDay(k.date)}. It checks again after each market day.` : 'The latest three months have not been checked yet. It runs after each market day.', k.error ? ` The last check failed: ${k.error}` : '', ' ', !k.running && el('button', { type: 'button', class: 'more', 'data-key': 'check', onclick: async () => { try { await post('/api/ratings/check'); } catch (e) { ratings.check.error = e.message; drawRatings(); return; } ratings.check.running = true; ratings.check.progress = 0; drawRatings(); loadRatings(); } }, 'Check now')),
    el('p', {}, ['A', 'B', 'C', 'D'].map((g) => `${g}: ${GRADES[g]}. `).join('')),
    el('p', {}, 'Averages are per trade; long-term rows are per month. Option results use modelled prices, because past option prices by the minute are not public. Many setups were tested, so a B or C can still be chance.'),
  ]);
}
// ---- cards on the board ----
// Counts down to the expiry window every second, on the market's clock.
function tick() {
  const s = (Date.now() / 1000 + 19800) % 86400;
  for (const x of document.querySelectorAll('[data-until]')) { const d = Math.floor(x.dataset.until * 60 - s), z = (v) => String(v).padStart(2, '0'); x.textContent = d > 0 ? `${x.dataset.words} ${d >= 3600 ? `${Math.floor(d / 3600)}:` : ''}${z(Math.floor(d / 60) % 60)}:${z(d % 60)}` : 'Closed'; }
}
setInterval(tick, 1000);
const pill = (n) => [money(n), tone(n)];
const optionShort = (c) => `${c.name ?? ''} ${num(c.option.strike, 0)} ${c.option.type === 'CE' ? 'call' : 'put'}`;
const outcome = (c) => (c.status === 'open' ? (c.r == null ? 'Open' : `${signed(Math.round(c.r * 10) / 10 || 0, 1)} × risk`) : STATUS[c.status]);
function drawTiles() {
  const alert = $('calls-alert'), cur = calls?.current, stale = cur?.live && cur.ageMin > 10;
  alert.hidden = !(failed || stale || (calls && Object.keys(calls.problems).length)); alert.textContent = alert.hidden ? '' : failed && !calls ? `${failed} Trying again.` : $('calls-when').textContent;
  const trades = paper && paper.positions.filter((p) => !(p.second && twinOf(p))).length;
  if (paper) tile('paper', { nav: paper.positions.length || '', big: rs(paper.equity, 0), pill: pill(paper.today), sub: paper.settings.on ? `Agent is on, trading ${paper.settings.kinds.map((k) => KINDS[k].toLowerCase()).join(', ')}` : 'Agent is off',
    art: { start: paper.start, points: [...paper.curve.slice(-40, -1).map((x) => x.equity), paper.equity].map((x) => Math.round(x / 50) * 50) },
    rows: paper.positions.slice(0, 4).map((p) => [p.option ? optionShort(p) : p.name, money(p.pnl), tone(p.pnl)]), more: paper.positions.length ? `${trades} open ${trades === 1 ? 'trade' : 'trades'}, ${paper.closedCount} finished` : `No open trades, ${paper.closedCount} finished` });
  if (ratings) { const n = (g) => ratings.setups.filter((s) => s.rating?.grade === g).length; tile('ratings', { big: `${n('A') + n('B')} of ${ratings.setups.length}`, sub: 'setups made money in testing', art: { counts: ['A', 'B', 'C', 'D'].map(n) }, more: `D means it lost money. ${n('D')} did.` }); }
  if (!calls) return;
  const { hero, options, intraday, swing, long } = calls.calls, good = (x) => x.filter((c) => !lost(c)), open = (x) => x.filter((c) => ['open', 'new'].includes(c.status));
  const wait = calls.loaded.day ? null : { sub: 'Loading prices…' };
  const now = new Date(calls.now + 19800e3), when = !cur || cur.date === now.toISOString().slice(0, 10) ? 'today' : `on ${isoDay(cur.date)}`, at = Math.min(375, Math.max(0, now.getUTCHours() * 60 + now.getUTCMinutes() - 555)), openNow = calls.session.state === 'open';
  const next = hero.next?.[0], who = hero.today?.length ? (hero.today.length > 2 ? `${hero.today.length} expire` : hero.today.join(', ')) : null, left = who && openNow && at < 195 ? 750 : who && openNow && at < 340 ? 895 : null;
  tile('hero', { big: who ?? (next ? isoDay(next.date) : null), pill: left ? [el('span', { 'data-until': left, 'data-words': left === 750 ? 'Opens in' : 'Closes in' }, '…')] : who ? [hero.today.length > 2 ? 'Today' : 'Expires today'] : next ? ['Next expiry'] : null, sub: hero.calls.length ? hero.note.replace('No signal yet.', 'Signals come until 14:55.') : hero.note,
    art: { expiry: Boolean(who), at: who ? at : 0, open: openNow, next: next && isoDay(next.date) },
    rows: [...hero.calls.map((c) => [optionShort(c), outcome(c)]), ...(hero.ready ?? []).map((r) => [optionShort(r), `Near its low, ${rs(r.last)}`])].slice(0, 3), nav: hero.calls.length || (hero.ready?.length ? 'Ready' : who ? 'Today' : ''), more: hero.calls.length || hero.ready?.length ? null : 'Every way of trading this window lost money in testing' }); tick();
  const o = good(options), n = calls.context.NIFTY, c = n?.chain, place = (x, v) => Math.min(1, Math.max(0, (v - x.stop) / (x.target - x.stop)));
  tile('options', wait ?? { nav: open(o).length || '', big: `${open(o).length} open`, pill: [`${o.length} ${when}`], sub: 'Calls on NIFTY and BANK NIFTY rated C or better',
    art: { list: o.slice(0, 5).map((x) => ({ name: x.option ? optionShort(x) : x.name, state: x.status, from: Math.round(place(x, x.entry) * 100) / 100, at: x.status === 'target' ? 1 : x.status === 'stop' ? 0 : Math.round(place(x, x.last) * 100) / 100, result: outcome(x) })) }, more: o.length ? 'The thin mark is where the index was when the call came.' : `No call ${when}` });
  const best = good(intraday), count = (s) => intraday.filter((x) => x.status === s).length;
  tile('intraday', wait ?? { big: best.length ? `${open(best).length} open` : 'No trade', pill: [`${intraday.length} signals${when === 'today' ? '' : ` ${when}`}`], sub: best.length ? 'Calls rated C or better' : intraday.length ? 'Every signal comes from a setup that lost money in testing' : 'No signal yet', art: intraday.length ? { target: count('target'), stop: count('stop'), open: count('open'), time: count('time') } : null, rows: intraday.length ? [['Reached target', String(count('target')), '', 'won'], ['Hit stop', String(count('stop')), '', 'lost'], count('open') || !count('time') ? ['Still open', String(count('open')), '', 'on'] : ['Closed on time', String(count('time')), '', 'time']] : [] });
  const sw = good(swing), hung = open(sw).filter((x) => x.status === 'open').slice(0, 5); tile('swing', calls.loaded.daily ? { nav: open(sw).length || '', big: `${sw.filter((x) => x.status === 'new').length} new`, pill: [`${open(sw).length} open`], sub: 'Rated C or better, held for days to weeks', art: { list: hung.map((x) => Math.round(x.r * 20) / 20) }, rows: [...sw.filter((x) => x.status === 'new').slice(0, 1), ...hung].slice(0, 4).map((x) => [x.name, x.status === 'new' ? 'New' : outcome(x)]) } : { sub: 'Loading a year of prices…' });
  tile('long', long ? { big: `${long.count} shares`, pill: [`Rated ${long.grade}`], sub: long.setup, art: { list: long.rows.map((x) => Math.round(x.yearReturn * 100) / 100) }, rows: long.rows.slice(0, 4).map((x) => [x.name, pct(x.yearReturn * 100, 0), tone(x.yearReturn)]), more: 'Rise over the 11 months used for the ranking' } : { sub: 'Loading a year of prices…' });
  const f = calls.context.flows;
  tile('chain', c ? { big: num(n.last, 0), pill: [`Put/call ${num(c.pcr)}`], sub: `NIFTY between the option writers, to ${isoDay(c.expiry)}`, art: c.putWall && c.callWall ? { put: c.putWall, call: c.callWall, spot: Math.round(n.last / 5) * 5, pain: c.maxPain ?? n.last } : null, rows: [['Max pain, the thin mark', num(c.maxPain, 0)], ...(f ? [[`Foreign investors, ${isoDay(f.date)}`, `${signed(f.fii, 0)} cr`, tone(f.fii)], ['Domestic institutions', `${signed(f.dii, 0)} cr`, tone(f.dii)]] : [])] } : { sub: 'Loading the option chain…' });
}
function draw() { drawCalls(); drawAgent(); drawTiles(); }

const calm = async (job) => { try { await job(); } catch { /* the next try is scheduled */ } };
async function loadCalls() {
  try { const [c, p] = await Promise.all([get('/api/calls'), get('/api/paper')]); calls = c; paper = p; failed = null; loadedAt = Date.now(); drawSignals(); }
  catch (e) { failed = e.message; }
  if (document.activeElement?.tagName === 'SELECT') { drawCalls(); drawTiles(); } else draw(); // a redraw would close an open menu
  const wait = failed ? 10_000 : !calls?.updated || !calls.calls.long ? 3000 : calls.calls.hero.ready?.length || (paper?.kite?.live && calls.calls.hero.calls.some((c) => c.status === 'open')) ? 3000 : calls.session.state === 'open' ? 15_000 : 60_000;
  setTimeout(loadCalls, wait);
}
// Open trades are refreshed far more often than the calls.
setInterval(async () => {
  if (document.hidden || !paper?.positions.length || calls?.session.state !== 'open' || busy.size || document.activeElement?.tagName === 'SELECT') return;
  await calm(async () => { paper = await get('/api/paper'); drawAgent(); drawTiles(); });
}, 3000);
let ratingTimer;
async function loadRatings() {
  clearTimeout(ratingTimer);
  await calm(async () => { ratings = await get('/api/ratings'); drawRatings(); });
  ratingTimer = setTimeout(loadRatings, ratings?.check.running ? 3000 : 300_000);
}
$('show-lost').addEventListener('change', (e) => { showLost = e.target.checked; store.set('showLost', showLost); drawCalls(); });
$('agent-on').addEventListener('click', () => act('settings', '/api/paper/settings', { on: !paper?.settings.on }));
await loadRatings();
loadCalls();

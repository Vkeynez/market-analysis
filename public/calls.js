// Trading calls, the paper-trading agent and the backtest ratings.
import { $, el, get, post, num, signed, pct, tone, isoDay, code, store, pairs, fill } from '/dom.js';
import { tile } from '/home.js';
import { meter } from '/pictures.js';
import { startSmc } from '/smc.js';

const rs = (v, d = 2) => (v == null ? '–' : `₹${num(v, d)}`);
const money = (v) => (v == null ? '–' : `${v < 0 ? '−' : v > 0 ? '+' : ''}₹${num(Math.abs(v), 0)}`);
const share = (v, d = 0) => (v == null ? '–' : `${num(v * 100, d)}%`);
const time = (ms) => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
const GRADES = { A: 'made money in both halves of the test, and unlikely to be luck', B: 'made money in both halves, but it could be luck', C: 'mixed or close to zero', D: 'lost money after costs', '-': 'too few trades to say' };
// Swing and long-term rules are compared with the average share.
const AGAINST = { A: 'beat the average share in both halves of the test, and unlikely to be luck', B: 'beat the average share in both halves, but it could be luck', D: 'did worse than the average share' };
const meaning = (g, kind) => (['swing', 'long'].includes(kind) && AGAINST[g]) || GRADES[g];
const chip = (g, kind) => el('span', { class: `chip g${g === '-' ? 'x' : g}`, title: `Backtest: ${meaning(g, kind)}` }, g === '-' ? 'Not rated' : `Rated ${g}`);
const CHART = (symbol) => document.dispatchEvent(new CustomEvent('open-share', { detail: symbol }));
// Profit or loss at a price, as a part of what was paid: (−6.9%).
const part = (c, v) => (c.side * (v - c.entry)) / c.entry, inPct = (x) => `(${pct(x * 100, Math.abs(x) < 0.01 ? 2 : 1)})`;
const at = (c, v) => [rs(v), ' ', el('b', { class: tone(part(c, v)) }, inPct(part(c, v)))];
const UNIT = { rs: (v) => rs(v), x: (v) => `${num(v, 1)} times`, pct: (v) => pct(v * 100, 1), num: (v) => num(v, 1) };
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
  busy.add(key); message = null; draw(); smc.draw();
  try { const r = await post(path, data); if (r.settings) paper = r; }
  catch (e) { message = { key, text: e.message }; }
  busy.delete(key); draw(); smc.draw();
}
const said = (key) => message?.key === key && el('p', { class: 'say', role: 'alert' }, message.text);
const lost = (c) => c.grade === 'D' || c.grade === '-';
const optionName = (o) => `${num(o.strike, 0)} ${o.type === 'CE' ? 'call' : 'put'}, ${isoDay(o.expiry)}`;

function card(c) {
  const o = c.option, mineNow = paper?.positions.filter((p) => p.callId === c.id) ?? [], held = mineNow.length > 0, over = !['open', 'new'].includes(c.status);
  const spent = c.kind === 'options' && o && !over && (o.target <= (o.ask ?? o.last) || o.stop >= (o.ask ?? o.last)) && o.target != null;
  const canTrade = !over && !c.touched && !spent && !failed && calls.session.state === 'open' && calls.current?.live;
  const both = c.kind === 'hero' && !c.alone && paper?.settings.both, two = both && c.other;
  const opt = o && c.kind !== 'hero' && !over, pay = o ? (c.kind === 'hero' ? c.entry : o.ask ?? o.last) : c.entry, change = (v) => [rs(v), ' ', el('b', { class: tone(v - pay) }, inPct(v / pay - 1))];
  const rows = two ? [[over ? 'Price at the end' : 'Option price', `${rs(o.last)}${o.estimated ? ' (last trade)' : ''}`], ['Price at signal', rs(c.entry)], ['Opposite option', `${optionShort(c.other).trim()} at ${rs(c.other.entry)}`], ['Target for both', [`${rs(c.other.sellAt)} `, el('b', { class: 'up' }, inPct(c.other.sellAt / (c.entry + c.other.entry) - 1))]], ['Stop loss', 'None: all of it can go']]
    : c.kind === 'hero' ? [['Price at signal', rs(c.entry)], ['Stop loss', c.stop ? change(c.stop) : 'None: all of it can go'], [c.status === 'target' ? 'Target, reached' : over ? 'Target, not reached' : 'Target', change(c.target)], [over ? 'Price at the end' : 'Price now', o.bid && o.ask && !o.estimated ? `${rs(o.bid)} to ${rs(o.ask)}` : `${rs(o.last)}${o.estimated ? ' (last trade)' : ''}`]]
    : opt ? [['Buy the option at about', rs(pay)], ['Stop loss, about', o.stop ? change(o.stop) : '–'], ['Target, about', o.target ? change(o.target) : '–'], ['Index stop and target', `${num(c.stop, 0)} and ${num(c.target, 0)}`]]
    : c.kind === 'options' ? [['Index entry', num(c.entry)], ['Index stop', [`${num(c.stop)} `, el('b', { class: 'dim' }, `(${pct((c.stop / c.entry - 1) * 100)})`)]], ['Index target', [`${num(c.target)} `, el('b', { class: 'dim' }, `(${pct((c.target / c.entry - 1) * 100)})`)]], c.exit ? ['Index at the end', num(c.exit)] : ['Index now', num(c.last)]]
    : [[c.status === 'new' && !c.opened ? 'Buy at about' : 'Entry', rs(c.entry)], ['Stop loss', at(c, c.stop)], ['Target', at(c, c.target)], over && c.exit ? [c.side < 0 ? 'Bought back at' : 'Sold at', at(c, c.exit)] : [c.priced ? `Price now, ${time(c.priced)}` : c.kind === 'swing' ? 'Last close' : 'Last price', rs(c.last)]];
  const done = paper?.closed.filter((p) => p.callId === c.id) ?? [], made = done.reduce((t, p) => t + p.pnl, 0);
  const other = !held && holder(c), mine = o && paper && !held && (done.length || !other) && (done.length ? [el('b', {}, `Your paper account traded this with ${rs(usedIn(done), 0)}: `), el('b', { class: tone(made) }, money(made))] : paper.reasons?.[c.id] ? [`Not in your paper account. ${paper.reasons[c.id]}`] : over && c.kind === 'hero' ? ['Signal only. Your paper account has no trade on it.'] : null);
  const when = `Signal ${isoDay(c.date)}, ${c.kind === 'swing' ? '15:30' : c.time}`, key = `open ${c.id}`, wide = expanded.has(key), flip = () => { wide ? expanded.delete(key) : expanded.add(key); drawCalls(); smc.draw(); };
  const state = c.touched ? `Reached its ${c.touched} today` : c.opened ? 'Open since 09:15 today' : c.status === 'new' && c.buyOn ? `New: buy on ${isoDay(c.buyOn)}, 09:15` : STATUS[c.status];
  const extra = [`${two ? `Both sides are bought and sold together at 2.5 times their cost, or at 15:15. The result shown is for this ${o.type === 'CE' ? 'call' : 'put'} alone, ${c.stop ? `sold at ${rs(c.target)}, at its stop of ${rs(c.stop)}` : `sold at ${rs(c.target)}`} or at 15:15.` : ''}${both && !c.other && !over ? (c.noOther ? ' There is no opposite option in the same price range, so both sides cannot be bought.' : ' Waiting for a price for the opposite option.') : ''}`.trim(),
    c.quick && `Found on live prices at ${new Date(c.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })}, for ${rs(c.entry)}.${c.minute ? ` The one-minute check found it at ${c.minute.time}, for ${rs(c.minute.price)}${c.minute.strike === o.strike ? '' : ` on the ${num(c.minute.strike, 0)}`}.` : ''}`,
    c.writers && `Open ${o.type === 'CE' ? 'calls' : 'puts'} near the price ${c.writers.change < 0 ? 'fell' : 'rose'} ${num(Math.abs(c.writers.change) * 100, 1)}% in ${c.writers.minutes} minutes before the signal${c.writers.change <= -0.02 ? ': writers were leaving' : ''}. Not backtested.`].filter(Boolean);
  return el('li', { class: `call${over ? ' over' : ''}${wide ? ' wide' : ''}` },
    el('div', { class: 'top' }, el('div', {}, el('button', { class: 'name', type: 'button', 'data-key': `n${c.id}`, 'aria-expanded': String(wide), onclick: flip }, c.name),
      el('p', {}, el('b', { class: c.side > 0 ? 'up' : 'down' }, c.sideName), o ? ` ${optionName(o)}` : '')), chip(c.grade, c.kind)),
    !over && !two && c.target > 0 && c.last > 0 && c.stop != null && (() => { const now = c.kind === 'hero' ? o.bid ?? o.last : c.last, place = (v) => (v - c.stop) / (c.target - c.stop); return el('div', {}, meter(place(c.entry), place(now)), el('div', { class: 'ends' }, el('span', {}, c.stop ? 'Stop' : 'Zero'), el('span', {}, 'Target'))); })(),
    pairs(rows),
    el('p', { class: 'rule-name' }, c.setup),
    wide && about(c, { two, over, pay, opt, extra, rate: ratings?.setups.find((x) => x.id === c.setupId)?.rating }),
    el('span', { class: 'hint', 'aria-hidden': 'true', onclick: flip }, wide ? 'Close' : 'Why and how'),
    el('div', { class: 'foot' }, el('span', {}, `${when} · `, el('b', { class: over ? tone(c.r) : '' }, state), c.r != null && (c.status !== 'new' || c.opened) ? el('span', { class: tone(c.r) }, ` ${signed(c.r, 1)} × risk`) : ''),
      held ? el('b', {}, `Paper trade: ${rs(usedIn(mineNow), 0)} used`) : other ? el('b', {}, `${other.name} has traded this`) : canTrade && (!both || two) ? el('button', { type: 'button', class: 'act', 'data-key': `t${c.id}`, disabled: busy.has(c.id), onclick: () => act(c.id, '/api/paper/trade', { call: c.id }) }, two ? 'Paper trade both' : 'Paper trade') : ''),
    mine && el('p', { class: 'note' }, mine),
    said(c.id));
}

// The opened card: why the call was made, how to trade it, what it can make or
// lose, and how the same rule did in testing.
function about(c, { two, over, pay, opt, extra, rate }) {
  const o = c.option, swing = c.kind === 'swing', hero = c.kind === 'hero', short = c.side < 0 && c.kind === 'intraday', buy = short ? 'Sell' : 'Buy', sell = short ? 'Buy back' : 'Sell';
  const past = c.kind === 'options' && (over || !o), seen = hero ? (c.alone ? [['Earlier low of this option', rs(c.low)], ['Low it held this time', rs(c.held)], ['Price when it turned up', rs(c.entry)]] : []) : (c.why ?? []).map(([k, v, unit]) => [k, unit === 'rs' && (o || past) ? num(v) : UNIT[unit](v)]);
  const signal = swing ? `${isoDay(c.date)}, 15:30` : `${isoDay(c.date)}, ${c.time}`;
  const did = c.touched ? null : { target: 'It reached the target', stop: 'It hit the stop', time: 'It was closed on time' }[c.status], ended = over && (c.exitDate ? isoDay(c.exitDate) : c.exitTime ? `${isoDay(c.date)}, ${c.exitTime}` : null);
  const start = swing ? (c.bought ? `${isoDay(c.bought)}, 09:15` : `${isoDay(c.buyOn)}, 09:15`) : signal, name = o ? `the ${optionName(o)}` : c.kind === 'options' ? `a ${c.side > 0 ? 'call' : 'put'}` : '';
  const steps = [[`${signal}: the signal`, swing ? 'This rule is checked once a day, on the closing price, so the time is always the close.' : hero ? 'Found while the market was open.' : 'The 5-minute bar that met the rule closed at this time.'],
    [`${start}: ${buy.toLowerCase()}${name ? ` ${name}` : ''}${two ? ' and the opposite one' : ''} ${past ? `with the index at ${num(c.entry)}` : `at ${c.status === 'new' && !c.opened ? 'about ' : ''}${rs(two ? c.entry + c.other.entry : pay)}`}`, c.status === 'new' && !c.opened ? 'This uses the last close. If it opens at another price, move the stop and the target by the same amount.' : opt ? 'The price asked now, not the price at the signal.' : swing ? 'The opening price.' : hero && !over && !two && o.ask ? `It costs ${rs(o.ask)} now, so the profit and loss below no longer fit a new trade exactly.` : ''],
    two ? [`${sell} both when together they are worth ${rs(c.other.sellAt)}`, 'There is no stop.'] : past ? [`${sell} for a profit when the index is at ${num(c.target)}`, ''] : [`${sell} at ${opt ? 'about ' : ''}${rs(opt ? o.target : c.target)} for a profit`, opt ? `That is when the index reaches ${num(c.target)}.` : ''],
    !two && [past ? `${sell} to stop the loss when the index is at ${num(c.stop)}` : c.stop ? `${sell} at ${opt ? 'about ' : ''}${rs(opt ? o.stop : c.stop)} to stop the loss` : 'There is no stop', past ? '' : c.stop ? (opt ? `That is when the index reaches ${num(c.stop)}.` : 'If the price jumps past the stop, the loss is bigger.') : 'If it does not rise, all the money is lost.'],
    [swing ? `${isoDay(c.until)}: sell at the close if neither came` : `${hero ? '15:15' : '15:10'}: close it if ${two || !c.stop ? 'the target has not come' : 'neither came'}`, swing ? `Held for ${c.holdDays} trading days at most.` : ''],
    over && did && [`${ended ? `${ended}: ` : ''}${did.toLowerCase()}`, '']].filter(Boolean);
  // One share or one lot, then a round example.
  const cost = two ? c.entry + c.other.entry : pay, gain = two ? c.other.sellAt - cost : o && !hero && !over ? (o.target ?? NaN) - pay : c.side * (c.target - c.entry), loss = two || (hero && !c.stop) ? cost : opt ? pay - (o.stop ?? NaN) : Math.abs(c.entry - c.stop);
  const up = hero && !two ? c.target - c.entry : gain, qty = o ? o.lot : Math.floor(100_000 / c.entry), what = o ? `1 lot of ${o.lot}${two ? ' on each side' : ''}, costing ${rs(cost * o.lot, 0)}` : qty ? `${num(qty, 0)} ${qty === 1 ? 'share' : 'shares'}, about ${rs(qty * c.entry, 0)}` : null, known = Number.isFinite(up) && Number.isFinite(loss) && !past;
  const box = (label, v, t) => el('div', { class: t }, el('span', {}, label), el('b', {}, `${t === 'up' ? '+' : '−'}${rs(v)}`), ` ${inPct((t === 'up' ? v : -v) / cost)}`, what && el('small', {}, `${t === 'up' ? '+' : '−'}${rs(v * qty, 0)} on ${o ? 'one lot' : `${num(qty, 0)} ${qty === 1 ? 'share' : 'shares'}`}`));
  const gone = known && (up <= 0 ? 'The option already costs more than it should be worth at the target, so there is no profit left in this call.' : loss <= 0 ? 'The option is already at or under its price at the stop.' : null);
  return el('div', { class: 'more-about' },
    el('div', {}, el('h4', {}, 'Why this call'), el('p', {}, `${c.how}${c.side < 0 && !hero ? ' Here it is used the other way round, for a fall.' : ''}`), seen.length > 0 && el('p', { class: 'note' }, `What the rule saw on ${signal}:`), seen.length > 0 && pairs(seen), extra.map((t) => el('p', { class: 'note' }, t))),
    el('div', {}, el('h4', {}, over ? 'How it was traded' : 'How to trade it'), el('ol', { class: 'steps' }, steps.map(([b, t]) => el('li', {}, el('b', {}, b), t && el('span', {}, t))))),
    el('div', {}, el('h4', {}, 'Profit and loss'), gone ? el('p', {}, gone) : known ? el('div', { class: 'stakes' }, box('If it reaches the target', up, 'up'), box(c.stop && !two ? 'If it hits the stop' : 'If it goes to zero', loss, 'down')) : el('p', {}, !over ? 'Waiting for the option price.' : `The option prices at that time were not kept. The index moved ${num(Math.abs((c.exit ?? c.last) - c.entry))} points ${c.side * ((c.exit ?? c.last) - c.entry) >= 0 ? 'in its favour' : 'against it'}.`), known && !gone && el('p', { class: 'note' }, `${opt ? 'Worked out from the option price now, so it changes with it. ' : ''}Per ${o ? 'unit' : 'share'}${what ? `, and for ${what}` : ''}. Before brokerage and taxes.`),
      el('h4', {}, 'How this rule did in testing'), rate?.trades ? [el('p', {}, `${num(rate.trades, 0)} trades from ${isoDay(rate.from, true)} to ${isoDay(rate.to, true)}: ${share(rate.win)} made money, and the average was ${pct(rate.avg * 100, hero ? 0 : 2)} a trade after costs.`), el('p', { class: 'note' }, `Rated ${c.grade}: ${meaning(c.grade, c.kind)}.`)] : el('p', {}, 'There were too few trades to rate it.'),
      c.symbol.endsWith('.NS') && el('button', { type: 'button', class: 'link', 'data-key': `g${c.id}`, onclick: () => CHART(c.symbol) }, 'See the chart and analysis')));
}

const problemOf = (names) => names.map((n) => calls.problems[n]).find(Boolean);
function group(id, title, sub) {
  const x = calls.calls[id];
  if (id === 'long') return longGroup(title, x);
  const all = id === 'hero' ? x.calls : x, bad = all.filter(lost).length, list = id === 'hero' || showLost ? all : all.filter((c) => !lost(c));
  const shown = expanded.has(id) ? list : list.slice(0, SHOWN);
  let empty = id === 'hero' ? x.note : `No call right now.${bad ? ` ${bad} ${bad === 1 ? 'signal is' : 'signals are'} hidden because ${bad === 1 ? 'its setup' : 'their setups'} lost money in testing.` : ''}`;
  const loaded = id === 'swing' ? calls.loaded.daily : calls.loaded.day, down = problemOf(id === 'swing' ? ['Daily prices'] : ['Prices', 'Earlier prices']);
  if (id === 'intraday' && loaded && !calls.loaded.shares && calls.current) empty = `The 5-minute share prices of ${isoDay(calls.current.date)} come out some hours after midnight, so these calls are not shown until then.`;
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
  const how = paper?.kite?.live ? 'Checked with live prices from Kite about every second.' : `Checked once a minute${paper?.kite?.on ? `, because Kite is not giving prices${paper.kite.error ? `: ${paper.kite.error}` : ' yet'}` : '. Start the app with Kite to check every 2 seconds'}.`;
  return el('div', { class: 'ready' }, el('h4', {}, 'Get ready: near the low of the day'), el('p', { class: 'note' }, `These are not signals yet. ${how}`),
    el('ul', {}, list.map((r) => el('li', {}, el('b', {}, optionShort(r)), el('span', {}, `${rs(r.last)}${r.live ? ' live' : ''}`), el('span', { class: 'note' }, `Low ${rs(r.low)}. ${r.from ? `Signal if it turns up to about ${rs(r.from)}` : 'Not back at the low yet'}`)))));
}
function longGroup(title, x) {
  if (!x) return el('section', { class: 'group', 'data-kind': 'long' }, el('h3', {}, title), el('p', { class: 'empty' }, calls.problems['Daily prices'] ? 'Daily prices could not be loaded. Trying again.' : 'Loading a year of prices…'));
  const r = ratings?.setups.find((s) => s.id === x.setupId)?.rating;
  return el('section', { class: 'group', 'data-kind': 'long' }, el('h3', {}, title, ' ', chip(x.grade)), el('p', { class: 'note' }, `${x.how} Hold all ${x.count} in equal amounts, not a few picks. List of ${isoDay(x.asOf)}.`),
    r && el('p', { class: 'note' }, `In testing (${isoDay(r.from, true)} to ${isoDay(r.to, true)}) this made ${share(r.yearly)} a year against ${share(r.market)} for the average share, but fell ${share(-r.worstFall)} at its worst.`),
    el('ol', { class: 'picks' }, x.rows.map((c, i) => { const key = `open ${c.id}`, wide = expanded.has(key); return el('li', {},
      el('div', { class: 'line' }, el('button', { type: 'button', 'data-key': c.id, 'aria-expanded': String(wide), onclick: () => { wide ? expanded.delete(key) : expanded.add(key); drawCalls(); } }, c.name), el('span', {}, rs(c.last)), el('span', { class: tone(c.yearReturn), title: 'Rise over the 11 months used for the ranking' }, pct(c.yearReturn * 100, 0))),
      wide && el('div', { class: 'more-pick' }, el('p', {}, `Why: number ${i + 1} on the list. It moved ${pct(c.yearReturn * 100, 0)} in the 11 months the ranking uses, and ${pct(c.since * 100, 1)} since the list was made on ${isoDay(x.asOf)}, after the close.`), el('p', {}, `How: put the same amount in all ${x.count}, buy at any price near ${rs(c.last)}${c.priced ? ` (${time(c.priced)})` : ' (last close)'}, and sell it when it leaves the list at a month-end. This method has no stop loss and no target, so none is shown.`), el('button', { type: 'button', class: 'link', 'data-key': `g${c.id}`, onclick: () => CHART(c.symbol) }, 'See the chart and analysis'))); })));
}

function drawCalls() {
  if (!calls) { if (failed) $('calls-when').textContent = `${failed} Trying again.`; return; }
  const { session: s, current: cur, problems } = calls, bad = Object.keys(problems);
  const day = cur && isoDay(cur.date), stale = cur?.live && cur.ageMin > 10;
  $('calls-when').textContent = failed ? `Not updating since ${time(loadedAt)}, so do not act on these calls. ${failed} Trying again.` : [!cur ? (bad.length ? 'Prices could not be loaded.' : 'Loading prices…') : cur.live ? `Live: prices up to ${hhmm(cur)}${stale ? `, which is ${Math.round(cur.ageMin)} minutes behind` : ''}.` : $('calls').dataset.only === 'swing' || $('calls').dataset.only === 'long' ? `The market is closed. Worked out from daily prices up to ${calls.daily ? isoDay(calls.daily) : '…'}.` : `The market is closed. These calls are from ${day}.`, bad.length ? `Not loaded: ${bad.join(', ').toLowerCase()}. ${[...new Set(Object.values(problems))].slice(0, 2).join(' ')}` : ''].join(' ');
  $('show-lost').checked = showLost;
  fill($('call-list'), SECTIONS.map(([id, t, sub]) => group(id, t, sub)));
}
const hhmm = (cur) => { const m = 555 + cur.bars * 5; const now = new Date(calls.now + 19800e3); const n = Math.min(m, now.getUTCHours() * 60 + now.getUTCMinutes()); return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; };

// What a paper trade cost to open, before charges.
const used = (p) => p.entry * p.qty, usedIn = (list) => list.reduce((t, p) => t + used(p), 0);
const result = (p) => [money(p.pnl), el('small', {}, pct((p.pnl / used(p)) * 100, 1))];
const twinOf = (p) => p.pair && paper.positions.find((x) => x.pair === p.pair && x.id !== p.id);
const secs = (ms) => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
const feedNote = () => { const has = (x) => paper.positions.some((p) => Boolean(p.option) === x); return paper.kite?.live ? 'Prices are live from Kite, about every second.' : [has(false) && 'Shares: from Yahoo, every 3 seconds.', has(true) && 'Options: 1 to 2 minutes old, because free sources publish them once a minute.'].filter(Boolean).join(' '); };
const signIn = () => paper.kite?.on && paper.kite.error && calls?.session.state === 'open' && el('p', { class: 'warn' }, /session|login|sign/i.test(paper.kite.error) ? ['Your Kite sign-in has expired; it ends every morning. For live prices, run ', el('code', {}, 'kite auth login'), ' in a new terminal window. No restart is needed.'] : `Kite is not giving prices: ${paper.kite.error}`);
// Each part is filled on its own, so the settings can stay still while prices move.
const PARTS = ['account', 'settings', 'open', 'share', 'today', 'done', 'log', 'claude'].map((k) => el('div', { class: `part-${k}` })); $('agent-body').append(...PARTS); PARTS[1].after(PARTS[7]);
const shownAt = new Map();
const KINDS = { intraday: 'Intraday', options: 'Options', hero: 'Hero/zero', swing: 'Swing', long: 'Long term' };
let paperFailed = false;
// Flashes a result whose price has just changed.
function moved(p) { const was = shownAt.get(p.id); if (was?.last === p.last) return Date.now() - was.at < 900 ? was.way : ''; const way = was ? (p.last > was.last ? 'went-up' : 'went-down') : ''; shownAt.set(p.id, { last: p.last, way, at: Date.now() }); return way; }
const dayOf = (ms) => new Date(ms).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
const titleOf = (p) => [el('b', {}, p.name), p.option ? ` ${optionName(p.option)}` : ` ${p.sideName.toLowerCase()}`];
const openLines = (p) => [...titleOf(p), el('p', {}, 'Money used: ', el('b', {}, rs(used(p), 0)), `, for ${num(p.qty, 0)} ${p.side < 0 ? 'sold' : 'bought'} at ${rs(p.entry)}${p.fee ? `. Charges ${rs(p.fee, 0)}` : ''}`), el('p', { class: 'note' }, `Now ${rs(p.last)}${p.priced ? ` ${dayOf(p.priced) === dayOf(Date.now()) ? '' : `on ${dayOf(p.priced)}, `}at ${secs(p.priced)}`.replace(', at', ',') : ''}. ${p.reason}`)];
const endedRow = (p) => el('li', {}, el('div', {}, ...titleOf(p), el('p', {}, 'Money used: ', el('b', {}, rs(used(p), 0)), `. Charges ${rs(p.fee, 0)}`), el('p', { class: 'note' }, `${p.why}. ${num(p.qty, 0)} ${p.side < 0 ? 'sold' : 'bought'} at ${rs(p.entry)} on ${dayOf(p.time)}, ${time(p.time)}, and ${p.side < 0 ? 'bought back' : 'sold'} at ${rs(p.exit)} on ${dayOf(p.closed)}, ${time(p.closed)}.`)), el('b', { class: tone(p.pnl) }, result(p)));
const when = (ms) => (dayOf(ms) === dayOf(Date.now()) ? `today at ${time(ms)}` : `on ${dayOf(ms)}, ${time(ms)}`);
// Sharing through the repository: the button for my own trades, then what others
// have shared. The first part is filled only when it changes, so that a name can
// be typed while prices move.
let myName = null, shareKey = null;
const shareMine = el('div', { class: 'share-mine' }), shareOthers = el('div', {}); PARTS[3].append(shareMine, shareOthers);
// One box for good, so a redraw cannot move the cursor while a name is typed.
const nameBox = el('input', { type: 'text', maxlength: 30, autocomplete: 'off', 'data-key': 'share-name', oninput: (e) => { myName = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') publish(); } });
const publish = () => act('share', '/api/share', { name: myName ?? paper.shared.name });
function drawShare() {
  const x = paper.shared;
  if (!x) return;
  const wait = busy.has('share'), key = JSON.stringify([x.off, x.error, x.name, x.at && when(x.at), x.changed, wait, message?.key === 'share' && message.text]);
  if (key !== shareKey) {
    shareKey = key;
    if (myName == null) nameBox.value = x.name;
    const typing = document.activeElement === nameBox && [nameBox.selectionStart, nameBox.selectionEnd];
    fill(shareMine, x.hosted ? [el('h3', {}, 'Share with others'), el('p', { class: 'note' }, 'Everyone who signs in here uses this same paper account, so they already see these trades. For a second person, give them the address and the password.')] : [el('h3', {}, 'Share with others'), x.off ? el('p', { class: 'note' }, x.off) : el('p', { class: 'note' }, 'Puts your paper trades in this app\u2019s GitHub repository. Others see them when they refresh their page. Anyone who can open the repository can see them.'),
      !x.off && el('div', { class: 'share-form' }, el('label', {}, 'Your name', nameBox), el('button', { type: 'button', class: `act${x.at && !x.changed ? '' : ' go'}`, 'data-key': 'share', disabled: wait, onclick: publish }, wait ? 'Sharing\u2026' : 'Share my trades')),
      !x.off && el('p', { class: 'note' }, !x.at ? 'Not shared yet.' : `Last shared ${when(x.at)}. ${x.changed ? 'Your trades have changed since then.' : 'No trade has changed since then.'}`), said('share'), x.error && el('p', { class: 'say' }, `Could not get the latest shared trades. ${x.error}`)]);
    if (typing) { nameBox.focus({ preventScroll: true }); nameBox.setSelectionRange(...typing); }
  }
  fill(shareOthers, x.people.map((p) => { const id = `who ${p.id}`, shut = expanded.has(id), all = expanded.has(`all ${p.id}`), total = p.equity - p.start; return el('div', { class: 'person' },
    el('button', { type: 'button', class: 'person-top', 'data-key': id, 'aria-expanded': String(!shut), onclick: () => { shut ? expanded.delete(id) : expanded.add(id); drawAgent(); } }, el('span', {}, el('b', {}, p.name), el('small', {}, `Shared ${when(p.at)}`)), el('span', {}, `${p.open} open, ${p.closedCount} finished`, el('small', { class: tone(total) }, money(total)))),
    !shut && el('p', { class: 'note' }, p.positions.length ? 'Open trades' : 'No open trades'), !shut && el('ul', { class: 'pos' }, p.positions.map((t) => el('li', {}, el('div', {}, ...openLines(t)), el('b', { class: `${tone(t.pnl)} ${moved({ id: p.id + t.id, last: t.last })}` }, result(t))))), !shut && p.ended > 0 && el('p', { class: 'note' }, `${p.ended} more ${p.ended === 1 ? 'was' : 'were'} open when shared and must have ended since. The result has not been shared yet.`), !shut && p.closed.length > 0 && el('p', { class: 'note' }, 'Finished trades'), !shut && el('ul', { class: 'pos' }, p.closed.slice(0, all ? 50 : 3).map(endedRow)),
    !shut && p.closed.length > 3 && el('button', { type: 'button', class: 'more', 'data-key': `all ${p.id}`, onclick: () => { all ? expanded.delete(`all ${p.id}`) : expanded.add(`all ${p.id}`); drawAgent(); } }, all ? 'Show less' : 'Show more')); }));
}
const holder = (c) => paper?.shared?.people.find((x) => [...x.positions, ...x.closed].some((p) => p.callId === c.id));
// What asking Claude used and cost. The prices are in dollars, as on the bill.
// Four decimals, because one request costs only a few cents.
const usd = (v) => `$${num(v, 4)}`;
// One box for good, so a redraw cannot move the cursor while a number is typed.
const creditBox = el('input', { type: 'text', inputmode: 'decimal', maxlength: 12, autocomplete: 'off', placeholder: '4.87', 'data-key': 'credit-box', onkeydown: (e) => { if (e.key === 'Enter') saveCredit(); } });
async function saveCredit() {
  const typed = creditBox.value.replace(/[$,\s]/g, '');
  await act('credit', '/api/usage/balance', { amount: /^\d+(\.\d*)?$|^\.\d+$/.test(typed) ? Number(typed) : null });
  if (message?.key !== 'credit') { creditBox.value = ''; expanded.delete('credit'); draw(); }
}
const billing = (text) => el('a', { href: 'https://platform.claude.com/spending/billing', target: '_blank', rel: 'noopener' }, text);
function drawUsage() {
  const u = paper.usage;
  if (!u || !(paper.hasClaude || u.total.n)) return fill(PARTS[7], []);
  const some = (n) => `${n} request${n === 1 ? '' : 's'}`, row = (x) => `${x.cost ? 'about ' : ''}${usd(x.cost)}, for ${some(x.n)}`;
  const b = u.balance, asking = !b || expanded.has('credit'), typing = document.activeElement === creditBox && [creditBox.selectionStart, creditBox.selectionEnd];
  fill(PARTS[7], [
    el('h3', {}, 'Claude API usage'),
    b && pairs([['Credits left', el('b', {}, `about ${usd(b.left)}`)], ['You entered', `$${num(b.amount, 2)} on ${dayOf(b.time)}, ${time(b.time)}`]], 'kv two'),
    b && !asking && el('button', { type: 'button', class: 'more', 'data-key': 'credit-edit', onclick: () => { expanded.add('credit'); drawUsage(); creditBox.focus(); } }, 'Change the credits'),
    asking && el('p', { class: 'note' }, 'Anthropic does not let an app read your credits. Copy the balance from ', billing('the Billing page'), ' and enter it here. The app then takes off what it spends.'),
    asking && el('div', { class: 'share-form' }, el('label', {}, 'Credits left, in dollars', creditBox), el('button', { type: 'button', class: 'act go', 'data-key': 'credit', disabled: busy.has('credit'), onclick: saveCredit }, busy.has('credit') ? 'Saving\u2026' : 'Save')),
    said('credit'),
    el('p', { class: 'note' }, paper.mode === 'claude' ? 'Claude is asked when there are new calls to decide on.' : 'Claude is not being asked now, so nothing is being added. Tick \u201cLet Claude turn calls down\u201d to ask it.'),
    pairs([['Requests today', `${u.today.n + u.uncounted} of ${u.limit} allowed`], ['Cost today', row(u.today)], ['Cost this month', row(u.month)],
      ...(u.since ? [[`Cost since ${dayOf(u.since)}`, row(u.total)], ['Tokens sent', num(u.total.input, 0)], ['Tokens written by Claude', num(u.total.output, 0)]] : []),
      ...(u.last ? [['Last answer', `${dayOf(u.last.time)}, ${time(u.last.time)}, ${u.last.cost == null ? 'cost not known' : `about ${usd(u.last.cost)}`}`]] : [])], 'kv two'),
    u.uncounted > 0 && el('p', { class: 'note' }, `The cost leaves out ${some(u.uncounted)} made today before the app began to count.`),
    u.total.unknown > 0 && el('p', { class: 'note' }, `The cost leaves out ${some(u.total.unknown)} with no answer or no known price.`),
    el('p', { class: 'note' }, 'Worked out from Anthropic\u2019s list prices, for this app only. ', 'Other uses of the same key and new credits are not seen here. ', billing('See your real bill')),
  ]);
  if (typing) { creditBox.focus({ preventScroll: true }); creditBox.setSelectionRange(...typing); }
}
function drawAgent() {
  if (!paper) return;
  const s = paper.settings, set = (x) => act('settings', '/api/paper/settings', x);
  const on = $('agent-on'); on.textContent = s.on ? 'Turn off' : 'Turn on'; on.setAttribute('aria-pressed', s.on); on.disabled = busy.has('settings');
  const total = paper.equity - paper.start;
  const who = paper.mode === 'claude' ? 'Claude decides which calls to take and gives its reason.' : `It takes every call that meets your settings${paper.hasClaude ? ', without asking Claude.' : '. Add an Anthropic API key on the server to have Claude choose.'}`;
  fill(PARTS[0], [
    el('p', {}, s.on ? el('b', {}, 'On. ') : el('b', {}, 'Off. '), `It trades practice money only, during market hours. ${who} ${paper.storeError ? '' : paper.saved === 'database' ? 'Trades are saved in your cloud database.' : paper.shared?.hosted ? '' : 'Trades are saved in a file on this computer.'}`),
    paper.shared?.hosted && !paper.storeError && paper.saved !== 'database' && el('p', { class: 'say', role: 'alert' }, el('b', {}, 'No database is connected. '), 'Your trades are lost and the agent is switched off each time Render restarts or goes to sleep. Add DATABASE_URL in Render, under Environment.'),
    paper.shared?.hosted && el('p', { class: 'note' }, s.on ? 'Open this page once each trading day, around 09:10. The app then stays awake until the market closes, so you can close the page.' : 'While the agent is off, the app goes to sleep 15 minutes after you close the page.'),
    paper.storeError && el('p', { class: 'say', role: 'alert' }, el('b', {}, 'The account is not being saved. '), paper.storeError[0].toUpperCase() + paper.storeError.slice(1)),
    pairs([['Account value', rs(paper.equity, 0)], ['Since ' + isoDay(paper.since), el('span', { class: tone(total) }, `${money(total)} (${pct((total / paper.start) * 100)})`)], ['Today', el('span', { class: tone(paper.today) }, money(paper.today))], ['Money in open trades', rs(usedIn(paper.positions), 0)], ['Cash left', rs(paper.cash, 0)], ['Finished trades', paper.closedCount ? `${paper.closedCount}, ${paper.wins} made money` : 'None yet']], 'kv two')]);
  // Refilling would close a menu the user has open.
  if (document.activeElement?.tagName !== 'SELECT' || !PARTS[1].contains(document.activeElement)) fill(PARTS[1], [
    el('div', { class: 'set' }, el('fieldset', {}, el('legend', {}, 'Trades'), Object.entries(KINDS).map(([k, t]) => el('label', {}, el('input', { type: 'checkbox', checked: s.kinds.includes(k), 'data-key': `k${k}`, onchange: (e) => set({ kinds: e.target.checked ? [...s.kinds, k] : s.kinds.filter((x) => x !== k) }) }), ` ${t}`))),
      el('label', {}, 'Lowest rating to trade', el('select', { 'data-key': 'grade', onchange: (e) => set({ minGrade: e.target.value }) }, ['A', 'B', 'C', 'D'].map((g) => el('option', { value: g, selected: g === s.minGrade }, g === 'D' ? 'D (lost in testing)' : g)))),
      el('label', {}, 'Risk per trade', el('select', { 'data-key': 'risk', onchange: (e) => set({ riskPct: Number(e.target.value) }) }, [0.25, 0.5, 1, 2].map((g) => el('option', { value: g, selected: g === s.riskPct }, `${g}%`)))),
      el('label', {}, el('input', { type: 'checkbox', checked: s.both, 'data-key': 'both', onchange: (e) => set({ both: e.target.checked }) }), ' Hero/zero: buy the opposite option too'),
      paper.hasClaude && el('label', {}, el('input', { type: 'checkbox', checked: s.claude, 'data-key': 'claude', onchange: (e) => set({ claude: e.target.checked }) }), ' Let Claude turn calls down')),
    s.on && el('p', { class: 'note' }, 'It takes only new signals, up to 10 minutes old (5 for a bounce from an option\u2019s own low). Signals from before it was switched on are left alone.'),
    ...(ratings ? s.kinds : []).filter((k) => k !== 'hero' && !ratings.setups.some((x) => x.kind === k && !x.id.startsWith('intraday:smc-') && x.rating && 'ABCD'.indexOf(x.rating.grade) >= 0 && x.rating.grade <= s.minGrade)).map((k) => el('p', { class: 'note' }, `${KINDS[k]}: nothing will be traded, because no setup ${k === 'intraday' ? 'it may use ' : ''}is rated ${s.minGrade} or better.`)),
    s.kinds.includes('hero') && el('p', { class: 'note' }, `Hero/zero trades ignore the lowest rating. Each uses at most 1% of the account${s.both ? ', for both sides together. Both are sold when together they are worth 2.5 times what they cost (150% profit before charges), or at 15:15' : ''}. A bounce from an option\u2019s own low is bought alone, with a stop.`),
    said('settings')]);
  const live = calls?.session.state === 'open';
  fill(PARTS[2], [
    el('h3', {}, 'Open trades'), signIn(),
    paper.positions.length > 0 && el('p', { class: 'note' }, live ? [el('b', { class: 'beat' }, el('i', { class: paperFailed ? 'dot-off' : 'dot-on' }), paperFailed ? `Not updating since ${secs(paper.now)}. ` : `Updated ${secs(paper.now)}. `), feedNote()] : 'The market is closed, so prices are not moving.'),
    paper.positions.length ? el('ul', { class: 'pos' }, paper.positions.map((p) => el('li', {}, el('div', {}, ...openLines(p), twinOf(p) && el('p', { class: 'note' }, `Both sides together: ${rs(usedIn([p, twinOf(p)]), 0)} used. They are worth ${rs(p.last + twinOf(p).last)} now, and are sold at ${rs(p.pairAt)}.`), said(p.id)), el('b', { class: `${tone(p.pnl)} ${moved(p)}` }, result(p)), calls?.session.state === 'open' && el('button', { type: 'button', class: 'act', 'data-key': `c${p.id}`, disabled: busy.has(p.id), onclick: () => act(p.id, '/api/paper/close', { id: p.id }) }, twinOf(p) ? 'Close both' : 'Close')))) : el('p', { class: 'empty' }, 'No open trades.'),
  ]);
  drawShare();
  drawUsage();
  drawOptionCalls();
  const ended = expanded.has('done') ? paper.closed : paper.closed.slice(0, 6);
  fill(PARTS[5], [
    el('h3', {}, 'Finished trades'),
    ...(paper.closed.length ? [el('p', { class: 'note' }, 'A trade moves here when it is sold: at its target, its stop, its time limit, or by you. The result is after charges.'),
      el('ul', { class: 'pos' }, ended.map(endedRow))]
      : [el('p', { class: 'empty' }, 'None yet. A trade moves here when it is sold.')]),
    paper.closed.length > 6 && el('button', { type: 'button', class: 'more', 'data-key': 'mdone', onclick: () => { expanded.has('done') ? expanded.delete('done') : expanded.add('done'); drawAgent(); } }, expanded.has('done') ? 'Show less' : 'Show more'),
  ]);
  fill(PARTS[6], [
    el('h3', {}, 'What it did'),
    paper.log.length ? el('ul', { class: 'log' }, paper.log.slice(0, expanded.has('log') ? 40 : 6).map((l) => el('li', {}, el('span', { class: 'dim' }, `${new Date(l.time).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })}, ${time(l.time)}`), el('div', {}, l.text, l.reason && el('p', { class: 'note' }, l.reason))))) : el('p', { class: 'empty' }, 'Nothing yet.'),
    paper.log.length > 6 && el('button', { type: 'button', class: 'more', 'data-key': 'mlog', onclick: () => { expanded.has('log') ? expanded.delete('log') : expanded.add('log'); drawAgent(); } }, expanded.has('log') ? 'Show less' : 'Show more'),
    el('button', { type: 'button', class: 'more', 'data-key': 'reset', onclick: () => confirm('Start the paper account again? This erases its trades and history.') && act('settings', '/api/paper/reset') }, 'Start the account again'),
  ]);
}

// What became of one call in the paper account, or null when nothing is known.
const taker = (p) => (p.by === 'you' ? 'Taken by you' : p.by ? 'Taken by the agent' : 'Taken');
function fate(c) {
  const open = paper?.positions.filter((p) => p.callId === c.id) ?? [];
  if (open.length) return [el('b', {}, taker(open[0])), ` with ${rs(usedIn(open), 0)}, and still open.`];
  const done = paper?.closed.filter((p) => p.callId === c.id) ?? [], made = done.reduce((t, p) => t + p.pnl, 0);
  if (done.length) return [el('b', {}, taker(done[0])), ` with ${rs(usedIn(done), 0)}, and finished: `, el('b', { class: tone(made) }, money(made)), `. ${done[0].why}.`];
  return paper?.reasons?.[c.id] ? [el('b', {}, 'Not taken. '), paper.reasons[c.id]] : null;
}
function drawOptionCalls() {
  const list = calls && calls.current?.date === calls.session.date ? [...calls.calls.hero.calls, ...calls.calls.options].filter((c) => fate(c) && !(lost(c) && c.kind === 'options' && paper.settings.minGrade !== 'D')) : [];
  fill(PARTS[4], list.length ? [el('h3', {}, 'Today\u2019s option calls'), el('ul', { class: 'log' }, list.map((c) => el('li', {}, el('span', { class: 'dim' }, c.time), el('div', {}, el('b', {}, c.name), c.option ? ` ${optionName(c.option)}` : ` ${c.sideName.toLowerCase()}`, el('p', { class: 'note' }, fate(c))))))] : []);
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
  if (k.noReports) out.push(el('p', { class: 'note' }, 'NSE does not give its daily figures of institutions and share futures to this network, so they are not shown.'));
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
    return el('tr', {}, el('td', {}, el('b', {}, s.name), el('span', { class: 'note' }, ` ${KINDS[s.kind]}, ${s.sideName.toLowerCase()} · ${s.concept}`)), el('td', {}, chip(r?.grade ?? '-', s.kind)), el('td', {}, num(r?.trades, 0)), el('td', {}, share(r?.win)), el('td', { class: tone(r?.avg) }, r ? pct(r.avg * 100) : '–'),
      el('td', { class: ['swing', 'long'].includes(s.kind) ? tone(r?.edge) : '' }, ['swing', 'long'].includes(s.kind) && r ? pct(r.edge * 100) : '–'), el('td', { class: c?.trades ? tone(c.avg) : '' }, c?.trades ? `${pct(c.avg * 100)} (${num(c.trades, 0)})` : '–'), el('td', { class: p ? tone(p.pnl) : '' }, p ? `${money(p.pnl)} (${p.trades})` : '–'));
  }));
  const k = ratings.check, dated = [...ratings.setups].map((s) => s.rating).filter(Boolean);
  $('rating-kinds').hidden = false;
  $('ratings-when').textContent = `The backtest agent replays the exact rules behind the calls on past prices, ${isoDay(dated.map((r) => r.from).sort()[0], true)} to ${isoDay(dated.map((r) => r.to).sort().at(-1), true)}, and takes off costs.`;
  fill($('rating-key'), [
    el('p', {}, k.running ? `Checking the latest three months: ${share(k.progress)} of prices loaded.` : k.date ? `Latest three months checked on ${isoDay(k.date)}. It checks again after each market day.` : 'The latest three months have not been checked yet. It runs after each market day.', k.error ? ` The last check failed: ${k.error}` : '', ' ', !k.running && el('button', { type: 'button', class: 'more', 'data-key': 'check', onclick: async () => { try { await post('/api/ratings/check'); } catch (e) { ratings.check.error = e.message; drawRatings(); return; } ratings.check.running = true; ratings.check.progress = 0; drawRatings(); loadRatings(); } }, 'Check now')),
    el('p', {}, ['A', 'B', 'C', 'D'].map((g) => `${g}: ${GRADES[g]}. `).join(''), 'Swing and long-term setups are compared with the average share instead.'),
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
  const news = paper?.shared?.code, late = news?.update ? 'A newer version of this app is available. Stop the app, run git pull, and start it again.' : news?.restart ? 'This app was updated. Stop it and start it again to use the new version.' : '';
  $('update').hidden = !late; $('update').textContent = late;
  const friend = paper?.shared?.people.find((x) => x.positions.length);
  const trades = paper && paper.positions.filter((p) => !(p.second && twinOf(p))).length;
  if (paper) tile('paper', { nav: paper.positions.length || '', big: rs(paper.equity, 0), pill: pill(paper.today), sub: paper.settings.on ? `Agent is on, trading ${paper.settings.kinds.map((k) => KINDS[k].toLowerCase()).join(', ')}` : 'Agent is off',
    art: { start: paper.start, points: [...paper.curve.slice(-40, -1).map((x) => x.equity), paper.equity].map((x) => Math.round(x / 50) * 50) },
    rows: paper.positions.slice(0, 4).map((p) => [p.option ? optionShort(p) : p.name, money(p.pnl), tone(p.pnl)]), more: paper.positions.length ? `${trades} open ${trades === 1 ? 'trade' : 'trades'} using ${rs(usedIn(paper.positions), 0)}, ${paper.closedCount} finished${friend ? `. ${friend.name} shared ${friend.open} open` : ''}` : `No open trades, ${paper.closedCount} finished${friend ? `. ${friend.name} shared ${friend.open} open` : ''}` });
  if (ratings) { const n = (g) => ratings.setups.filter((s) => s.rating?.grade === g).length; tile('ratings', { big: `${n('A') + n('B')} of ${ratings.setups.length}`, sub: 'setups are rated A or B in testing', art: { counts: ['A', 'B', 'C', 'D'].map(n) }, more: `D means it lost money. ${n('D')} did.` }); }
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
const smc = startSmc({ card, chip, share, state: () => ({ calls, ratings, paper }) });
function draw() { drawCalls(); drawAgent(); drawTiles(); }

const calm = async (job) => { try { await job(); } catch { /* the next try is scheduled */ } };
async function loadCalls() {
  try { const [c, p] = await Promise.all([get('/api/calls'), get('/api/paper')]); calls = c; paper = p; failed = null; loadedAt = Date.now(); drawSignals(); }
  catch (e) { failed = e.message; }
  draw(); smc.draw();
  const wait = failed ? 10_000 : !calls?.updated || !calls.calls.long ? 3000 : calls.calls.hero.ready?.length || (paper?.kite?.live && calls.calls.hero.calls.some((c) => c.status === 'open')) ? 3000 : calls.session.state === 'open' ? 15_000 : 60_000;
  setTimeout(loadCalls, wait);
}
// Open trades are refreshed every second, one request at a time.
(async function follow() {
  if (!document.hidden && (paper?.positions.length || paper?.shared?.people.some((x) => x.positions.length)) && calls?.session.state === 'open' && !busy.size) {
    try { const p = await get('/api/paper'); if (!busy.size) paper = p; paperFailed = false; } catch { paperFailed = true; }
    drawAgent(); drawTiles();
  }
  setTimeout(follow, 1000);
})();
// Gets what others have shared: when the page opens, and every minute after that.
async function loadShared(first) {
  if (!document.hidden && !busy.size) await calm(async () => { const p = await get('/api/shared', first ? { refresh: 1 } : {}); if (busy.size) return; paper = p; draw(); smc.draw(); });
  setTimeout(loadShared, 60_000, false);
}
let ratingTimer;
async function loadRatings() {
  clearTimeout(ratingTimer);
  await calm(async () => { ratings = await get('/api/ratings'); drawRatings(); smc.draw(); });
  ratingTimer = setTimeout(loadRatings, !ratings ? 10_000 : ratings.check.running ? 3000 : 300_000);
}
document.addEventListener('view', (e) => { if (calls && ['hero', 'options', 'intraday', 'swing', 'long'].includes(e.detail)) drawCalls(); });
$('show-lost').addEventListener('change', (e) => { showLost = e.target.checked; store.set('showLost', showLost); drawCalls(); });
$('agent-on').addEventListener('click', () => act('settings', '/api/paper/settings', { on: !paper?.settings.on }));
await loadRatings();
loadCalls();
loadShared(true);

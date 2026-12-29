// Copies the paper account of the running app into data/state.json, so that it
// is still there after a restart: npm run save-paper. Versions before 29 Dec
// 2026 could stop saving the account by themselves.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';

const file = new URL(process.env.STATE_FILE ? `file://${process.env.STATE_FILE}` : '../data/state.json', import.meta.url), url = `http://127.0.0.1:${process.env.PORT || 3000}/api/paper`;
try {
  const r = await fetch(url).catch(() => { throw new Error(`The app is not running at ${url.slice(0, -10)}, so there is nothing to copy. Run this before you stop it.`); });
  const v = await r.json().catch(() => ({}));
  if (!r.ok || !Array.isArray(v.positions) || !v.settings) throw new Error('The app did not give its paper account, so nothing was changed.');
  if (v.saved !== 'file') throw new Error('This app keeps its account in a database, so there is nothing to copy.');
  const text = await readFile(file, 'utf8').catch((e) => { if (e.code === 'ENOENT') return '{}'; throw e; }), state = JSON.parse(text), old = state.paper ?? {};
  // The app gives its latest 50 finished trades and 40 notes; older ones are taken from the file.
  const has = new Set(v.closed.map((p) => p.id)), before = v.log.at(-1)?.time;
  const closed = [...v.closed, ...(v.closed.length < 50 ? [] : (old.closed ?? []).filter((p) => !has.has(p.id)))], log = [...v.log, ...(v.log.length < 40 ? [] : (old.log ?? []).filter((l) => l.time < before))];
  const positions = v.positions.map(({ pnl, ...p }) => p), decided = [...new Set([...(old.decided ?? []), ...[...positions, ...closed].map((p) => p.callId)])];
  state.paper = { ...old, cash: v.cash, start: v.start, since: v.since, positions, closed, log, curve: v.curve, settings: v.settings, decided };
  await mkdir(new URL('.', file), { recursive: true });
  if (text !== '{}') await writeFile(new URL(`${file}.before`), text);
  await writeFile(new URL(`${file}.tmp`), JSON.stringify(state)); await rename(new URL(`${file}.tmp`), file);
  console.log(`Saved: ${positions.length} open and ${closed.length} finished trades, and your settings. You can stop the app now.`);
} catch (e) { console.error(e.message); process.exitCode = 1; }

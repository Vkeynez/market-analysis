// Keeps the paper account and test results: in Postgres when DATABASE_URL is
// set (hosted, where files do not last), otherwise in data/state.json.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';

const WAIT_MS = 10_000;

// People paste the string with the words around it: psql '...', quotes, or DATABASE_URL=.
// Only what is around it goes: a password may hold a quote.
export const cleanUrl = (text) => { const s = (text ?? '').trim(), i = s.search(/postgres(ql)?:\/\//i); return i <= 0 ? s : s.slice(i).replace(/['"\u2018\u2019\u201c\u201d];?$/, ''); };
const host = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
const POOLER = 'This is Supabase\u2019s Direct connection, which most hosting services cannot reach. In Supabase press Connect and copy the Session pooler string instead.';
// What is wrong with the string itself, or null. It never repeats any of it, as it holds a password.
export function badUrl(url) {
  if (!/^postgres(ql)?:\/\//i.test(url)) return 'DATABASE_URL is not a connection string. It must start with postgresql://.';
  if (/\[?YOUR[-_]PASSWORD\]?/i.test(url)) return 'DATABASE_URL still has YOUR-PASSWORD in it. Put the database password there.';
  if (!host(url) && !/[?&]host=[^&]/i.test(url)) return 'DATABASE_URL cannot be read. Copy it again; if the password has a sign such as @ / # or ?, make a new one with only letters and digits.';
  return null;
}
export function whyNot(e, url) {
  const code = e.code ?? '', direct = /^db\..+\.supabase\.co$/i.test(host(url));
  if (direct && /ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|ECONNREFUSED/.test(code)) return POOLER;
  if (code === 'ENOTFOUND') return 'the server named in DATABASE_URL does not exist (ENOTFOUND). Copy the whole string again from your database\u2019s Connect button.';
  if (code === '28P01' || /password authentication failed/i.test(e.message)) return 'the database refused the password in DATABASE_URL. Copy the string again from your database\u2019s Connect button.';
  if (/tenant or user not found/i.test(e.message)) return 'the database does not know the user in DATABASE_URL. Copy the string again from your database\u2019s Connect button.';
  return `the database did not answer (${code || e.message}).`;
}
const restarted = (all) => Boolean(all?.paper?.restarted || all?.paper?.log?.some((x) => x.text === 'Account restarted'));
const hasTrades = (all) => Boolean(all?.paper?.positions?.length || all?.paper?.closed?.length);

export async function openStore(url = process.env.DATABASE_URL, file = new URL('../data/state.json', import.meta.url), db = null) {
  url = cleanUrl(url);
  let all = {}, saved = '', dirty = false, running = null;
  async function load() {
    if (!url) {
      const text = await readFile(file, 'utf8').catch((e) => { if (e.code === 'ENOENT') return '{}'; throw e; });
      return JSON.parse(text);
    }
    const bad = badUrl(url);
    if (bad) throw Object.assign(new Error(bad), { plain: true });
    if (!db) {
      const { default: pg } = await import('pg');
      db = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: WAIT_MS, query_timeout: WAIT_MS });
      db.on('error', (e) => console.error('Database:', e.message));
    }
    await db.query('create table if not exists app_state (id int primary key, value jsonb not null)');
    const row = (await db.query('select value from app_state where id = 1')).rows[0];
    // A new database starts with the account kept in the file until now. So does one
    // where another copy of the app already saved an account that has no trades yet.
    if (row && (hasTrades(row.value) || restarted(row.value))) return row.value;
    let kept;
    try { kept = JSON.parse(await readFile(file, 'utf8').catch(() => '{}')); } catch (e) { if (row) return row.value; throw Object.assign(new Error('data/state.json on this computer is damaged.'), { plain: true, cause: e }); }
    if (row && !hasTrades(kept)) return row.value;
    if (hasTrades(kept)) { const text = JSON.stringify(kept); await write(text); saved = text; }
    return kept;
  }
  async function write(text) {
    if (url) {
      // An account without trades is never saved over one with trades, which another
      // copy of the app put there since. That one is loaded instead.
      const now = JSON.parse(text), unused = !hasTrades(now) && !restarted(now);
      const r = await db.query(`insert into app_state values (1, $1) on conflict (id) do update set value = excluded.value${unused ? ` where jsonb_path_exists(app_state.value, '$.paper.positions[*]') is not true and jsonb_path_exists(app_state.value, '$.paper.closed[*]') is not true` : ''}`, [text]);
      if (r.rowCount === 0) { store.broken = true; throw new Error('another copy of the app has saved trades there. They are being loaded.'); }
      return r;
    }
    const tmp = new URL(`${file}.tmp`);
    await mkdir(new URL('.', file), { recursive: true }); await writeFile(tmp, text); await rename(tmp, file);
  }
  // One save at a time, always of the newest state, and none if nothing changed.
  async function flush() {
    // Without this wait, a save with nothing new would end before `running` is
    // set below. It would then stay set, and nothing would be saved again.
    await null;
    while (dirty) {
      dirty = false;
      try {
        const text = JSON.stringify(all);
        if (text === saved) continue;
        await write(text); saved = text; store.error = null;
      } catch (e) { store.error = e.message || e.code; console.error('Could not save:', store.error); }
    }
    running = null;
  }
  const store = {
    place: url ? 'database' : 'file', broken: false, error: null,
    get: (key) => all[key],
    set(key, value) {
      if (store.broken) return Promise.resolve(); // never save an empty account over a real one
      all[key] = value; dirty = true;
      return (running ??= flush());
    },
    async connect() {
      try { saved = ''; all = await load(); store.broken = false; store.error = null; }
      catch (e) { store.broken = true; store.error = e.plain ? e.message : whyNot(e, url); console.error('Paper account:', store.error); }
      return !store.broken;
    },
  };
  // A damaged local file must stop the app, not be replaced.
  if (!url) { all = await load(); return store; }
  await store.connect();
  return store;
}

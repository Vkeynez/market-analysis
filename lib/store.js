// Keeps the paper account and test results: in Postgres when DATABASE_URL is
// set (hosted, where files do not last), otherwise in data/state.json.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';

const WAIT_MS = 10_000;

export async function openStore(url = process.env.DATABASE_URL, file = new URL('../data/state.json', import.meta.url), db = null) {
  let all = {}, saved = '', dirty = false, running = null;
  async function load() {
    if (!url) {
      const text = await readFile(file, 'utf8').catch((e) => { if (e.code === 'ENOENT') return '{}'; throw e; });
      return JSON.parse(text);
    }
    if (!db) {
      const { default: pg } = await import('pg');
      db = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: WAIT_MS, query_timeout: WAIT_MS });
      db.on('error', (e) => console.error('Database:', e.message));
    }
    await db.query('create table if not exists app_state (id int primary key, value jsonb not null)');
    const row = (await db.query('select value from app_state where id = 1')).rows[0];
    if (row) return row.value;
    // A new database starts with the account kept in the file until now.
    return JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
  }
  async function write(text) {
    if (url) return db.query('insert into app_state values (1, $1) on conflict (id) do update set value = excluded.value', [text]);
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
      try { all = await load(); store.broken = false; store.error = null; }
      catch (e) { store.broken = true; store.error = `the database did not answer (${e.code ?? e.message}).`; console.error('Paper account:', store.error); }
      return !store.broken;
    },
  };
  // A damaged local file must stop the app, not be replaced.
  if (!url) { all = await load(); return store; }
  await store.connect();
  return store;
}

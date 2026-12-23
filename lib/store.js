// Keeps the paper account and test results: in Postgres when DATABASE_URL is
// set (hosted, where files do not last), otherwise in data/state.json.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';

export async function openStore(url = process.env.DATABASE_URL, file = new URL('../data/state.json', import.meta.url)) {
  let saveAll, all = {};
  if (url) {
    const { default: pg } = await import('pg');
    const db = new pg.Pool({ connectionString: url, max: 2 });
    db.on('error', (e) => console.error('Database:', e.message));
    await db.query('create table if not exists app_state (id int primary key, value jsonb not null)');
    all = (await db.query('select value from app_state where id = 1')).rows[0]?.value ?? {};
    saveAll = (text) => db.query('insert into app_state values (1, $1) on conflict (id) do update set value = excluded.value', [text]);
  } else {
    const text = await readFile(file, 'utf8').catch((e) => { if (e.code === 'ENOENT') return '{}'; throw e; });
    all = JSON.parse(text);
    saveAll = async (t) => { const tmp = new URL(`${file}.tmp`); await mkdir(new URL('.', file), { recursive: true }); await writeFile(tmp, t); await rename(tmp, file); };
  }
  let queue = Promise.resolve();
  return {
    place: url ? 'database' : 'file',
    get: (key) => all[key],
    // Saves run one after another, so an older one can never overwrite a newer one.
    set(key, value) {
      all[key] = value;
      const text = JSON.stringify(all);
      return (queue = queue.then(() => saveAll(text)).catch((e) => console.error('Could not save:', e.message)));
    },
  };
}

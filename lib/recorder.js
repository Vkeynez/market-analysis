// Keeps the real minute-by-minute option prices of each expiry day, one file per
// index, so that rules can later be tested on real prices instead of estimates.
import { access, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import { join } from 'node:path';

export function recorder(dir) {
  const file = (date, symbol) => join(dir, `${date}-${symbol}.json.gz`);
  return {
    has: (date, symbol) => access(file(date, symbol)).then(() => true, () => false),
    async save(x) { const to = file(x.date, x.symbol); await mkdir(dir, { recursive: true }); await writeFile(`${to}.tmp`, gzipSync(JSON.stringify(x))); await rename(`${to}.tmp`, to); },
    async all() { const names = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json.gz')).sort(); return Promise.all(names.map(async (f) => JSON.parse(gunzipSync(await readFile(join(dir, f)))))); },
  };
}

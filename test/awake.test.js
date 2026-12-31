import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needed, stayAwake } from '../lib/awake.js';
import { session, toMs } from '../lib/clock.js';

const at = (date, h, m, holidays = []) => session(toMs(date, h * 60 + m), new Set(holidays)), on = { settings: { on: true }, positions: [] }, off = (...kinds) => ({ settings: { on: false }, positions: kinds.map((kind) => ({ kind })) });
test('the hosted app stays awake only in market hours and only when there is work', async () => {
  assert.equal(needed(at('2026-12-31', 9, 0), on), true); assert.equal(needed(at('2026-12-31', 15, 49), on), true);
  for (const s of [at('2026-12-31', 8, 59), at('2026-12-31', 15, 50), at('2027-01-02', 11, 0), at('2026-12-25', 11, 0, ['2026-12-25'])]) assert.equal(needed(s, on), false);
  const noon = at('2026-12-31', 12, 0);
  assert.deepEqual([off(), off('long', 'swing'), off('options'), off('intraday')].map((s) => needed(noon, s)), [false, false, true, true]);
  const seen = [], visit = stayAwake({ url: 'https://app.example', engine: { session: () => noon }, paper: { s: on }, get: async (u) => { seen.push(String(u)); throw new Error('no answer'); } });
  assert.equal(await visit(), true); assert.deepEqual(seen, ['https://app.example/health']);
  assert.equal(stayAwake({ url: undefined }), null); // not on Render
});

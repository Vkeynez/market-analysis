// Long work, written as a generator that yields between its steps, is run here with
// pauses. On a small server (Render's free plan gives a tenth of a processor) the
// web server could otherwise not answer for many seconds, and Render shows a 502
// error to visitors while an app does not answer its checks.
const STEP_MS = 15;

export async function gently(steps) {
  for (let from = performance.now(); ;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (performance.now() - from < STEP_MS) continue;
    await new Promise((go) => setImmediate(go));
    from = performance.now();
  }
}
// The same work without pauses.
export function atOnce(steps) {
  for (;;) { const r = steps.next(); if (r.done) return r.value; }
}

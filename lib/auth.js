// One shared password for a private site. The signed cookie holds only an expiry
// date; changing the password signs everyone out.
import { createHmac, scryptSync, timingSafeEqual } from 'node:crypto';

const DAYS = 30;
const MAX_FAILURES = 20; // from one address
const MAX_ALL = 1000; // from everywhere
const WINDOW_MS = 15 * 60_000;

export function createAuth(password, { secure = true, now = Date.now } = {}) {
  const key = scryptSync(password, 'market-analysis-session', 32);
  const sign = (text) => createHmac('sha256', key).update(text).digest();
  let failures = [];

  return {
    // Returns a Set-Cookie value, 'wrong' or 'wait'.
    login(attempt, from = '') {
      failures = failures.filter((f) => f.t > now() - WINDOW_MS);
      if (failures.length >= MAX_ALL || failures.filter((f) => f.from === from).length >= MAX_FAILURES) return { result: 'wait' };
      const ok = timingSafeEqual(sign(`password:${attempt}`), sign(`password:${password}`));
      if (!ok) { failures.push({ t: now(), from }); return { result: 'wrong' }; }
      const expires = String(now() + DAYS * 86400_000);
      const cookie = `session=${expires}.${sign(`session:${expires}`).toString('base64url')}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}${secure ? '; Secure' : ''}`;
      return { result: 'ok', cookie };
    },
    allowed(cookieHeader = '') {
      const value = cookieHeader.split(/;\s*/).find((c) => c.startsWith('session='))?.slice(8) ?? '';
      const [expires, mac = ''] = value.split('.');
      if (!/^\d{13}$/.test(expires) || Number(expires) < now()) return false;
      const given = Buffer.from(mac, 'base64url'), wanted = sign(`session:${expires}`);
      return given.length === wanted.length && timingSafeEqual(given, wanted);
    },
  };
}

export const loginPage = (message = '') => `<!doctype html><html lang="en-IN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Sign in</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:light-dark(#fff,#191919);color:light-dark(#191919,#efefef)}form{display:grid;gap:12px;width:min(320px,88vw)}h1{font-size:22px;margin:0}input,button{font:inherit;height:44px;padding:0 12px;border-radius:6px;border:1px solid #888}button{background:light-dark(#191919,#efefef);color:light-dark(#fff,#191919);cursor:pointer}p{margin:0;color:light-dark(#c92a2b,#f07475)}</style>
<form method="post" action="/login"><h1>Market analysis</h1><label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required autofocus>${message ? `<p role="alert">${message}</p>` : ''}<button>Sign in</button></form></html>`;

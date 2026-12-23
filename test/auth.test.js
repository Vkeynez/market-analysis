import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuth } from '../lib/auth.js';

test('only a cookie signed with the current password is accepted, until it expires', () => {
  let t = 1_800_000_000_000;
  const auth = createAuth('correct horse', { now: () => t });
  assert.equal(auth.login('nope').result, 'wrong');
  const { cookie } = auth.login('correct horse');
  assert.match(cookie, /HttpOnly; SameSite=Lax; .*Secure/);
  const sent = `a=1; ${cookie.split(';')[0]}`;
  assert.equal(auth.allowed(sent), true);
  assert.equal(auth.allowed(sent.replace('session=18', 'session=19')), false);
  assert.equal(auth.allowed('session=1.x'), false);
  assert.equal(auth.allowed(undefined), false);
  assert.equal(createAuth('changed password', { now: () => t }).allowed(sent), false);
  t += 31 * 86400_000;
  assert.equal(auth.allowed(sent), false);
});

test('guessing is stopped after 20 wrong passwords', () => {
  let t = 1_800_000_000_000;
  const auth = createAuth('correct horse', { now: () => t });
  for (let i = 0; i < 20; i++) auth.login('x');
  assert.equal(auth.login('correct horse').result, 'wait');
  t += 16 * 60_000;
  assert.equal(auth.login('correct horse').result, 'ok');
});

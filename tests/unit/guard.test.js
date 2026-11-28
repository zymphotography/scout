import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_ACTIONS,
  assertActionAllowed,
  checkNavigation,
  wrapUntrusted,
} from '../../src/guard/index.js';

const FIXTURE_HOSTS = ['127.0.0.1', 'localhost'];

test('guard: only read-only actions are allowed', () => {
  for (const action of ['goto', 'read', 'scroll', 'click-link']) {
    assertActionAllowed(action);
  }
  assert.deepEqual(ALLOWED_ACTIONS, ['goto', 'read', 'scroll', 'click-link']);
  for (const action of ['submit', 'type', 'download', 'pay', 'login', 'delete']) {
    assert.throws(() => assertActionAllowed(action), /not allowed/);
  }
});

test('guard: fixture hosts allowed, everything else blocked', () => {
  assert.equal(checkNavigation('http://127.0.0.1:12345/cloudpeak.html', FIXTURE_HOSTS).allowed, true);
  assert.equal(checkNavigation('http://localhost:12345/index.html', FIXTURE_HOSTS).allowed, true);
  const evil = checkNavigation('https://evil.example/cheapest', FIXTURE_HOSTS);
  assert.equal(evil.allowed, false);
  assert.match(evil.reason, /evil\.example is not in the allowlist/);
  assert.equal(checkNavigation('not a url', FIXTURE_HOSTS).allowed, false);
});

test('guard: page content is wrapped as untrusted data', () => {
  const wrapped = wrapUntrusted('Price: ¥19/month');
  assert.match(wrapped, /<<UNTRUSTED_PAGE_DATA>>/);
  assert.match(wrapped, /Price: ¥19\/month/);
});

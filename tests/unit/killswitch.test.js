import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KillSwitch, isStopRequested } from '../../src/killswitch/index.js';

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'scout-killswitch-'));
}

test('isStopRequested helper: false for missing/null dir, false when no STOP file, true when STOP exists', () => {
  assert.equal(isStopRequested(null), false);
  assert.equal(isStopRequested(undefined), false);
  assert.equal(isStopRequested(join(tmpdir(), 'scout-no-such-dir-xyz')), false);
  const dir = tempDir();
  assert.equal(isStopRequested(dir), false);
  writeFileSync(join(dir, 'STOP'), '');
  assert.equal(isStopRequested(dir), true);
});

test('KillSwitch: fresh instance is not requested and not force', () => {
  const ks = new KillSwitch({ runDir: tempDir() });
  assert.equal(ks.isStopRequested(), false);
  assert.equal(ks.isForceStop(), false);
  assert.deepEqual(ks.state, { requested: false, force: false, source: null, requestedAt: null });
});

test('KillSwitch: requestStop once -> requested, not force, source + timestamp stored', () => {
  let t = 1_000;
  const ks = new KillSwitch({ runDir: tempDir(), now: () => t });
  ks.requestStop('http');
  assert.equal(ks.isStopRequested(), true);
  assert.equal(ks.isForceStop(), false);
  assert.deepEqual(ks.state, { requested: true, force: false, source: 'http', requestedAt: 1_000 });
});

test('KillSwitch: second requestStop within 5 s -> force', () => {
  let t = 1_000;
  const ks = new KillSwitch({ runDir: tempDir(), now: () => t });
  ks.requestStop('file');
  t = 1_000 + 4_999; // 4999 ms later: still inside the window
  ks.requestStop('http');
  assert.equal(ks.isStopRequested(), true);
  assert.equal(ks.isForceStop(), true);
  assert.equal(ks.state.force, true);
  // The first request's timestamp/source are kept.
  assert.equal(ks.state.requestedAt, 1_000);
  assert.equal(ks.state.source, 'file');
});

test('KillSwitch: second requestStop after >5 s -> still not force', () => {
  let t = 1_000;
  const ks = new KillSwitch({ runDir: tempDir(), now: () => t });
  ks.requestStop('test');
  t = 1_000 + 5_001; // past the window
  ks.requestStop('test');
  assert.equal(ks.isStopRequested(), true);
  assert.equal(ks.isForceStop(), false);
  assert.equal(ks.state.force, false);
});

test('KillSwitch: STOP file appearing in runDir is detected on every call (no latch before it exists)', () => {
  const dir = tempDir();
  const ks = new KillSwitch({ runDir: dir });
  assert.equal(ks.isStopRequested(), false);
  assert.equal(ks.isStopRequested(), false);
  writeFileSync(join(dir, 'STOP'), '');
  assert.equal(ks.isStopRequested(), true);
  assert.equal(ks.state.source, 'file');
  assert.equal(existsSync(join(dir, 'STOP')), true);
});

test('KillSwitch: no runDir -> only the in-memory flag counts', () => {
  const ks = new KillSwitch({});
  assert.equal(ks.isStopRequested(), false);
  ks.requestStop('test');
  assert.equal(ks.isStopRequested(), true);
});

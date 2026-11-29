// E2E kill switch: STOP via POST /stop and via the STOP file.
//
// These tests run the real CLI (`node src/cli.js run
// examples/tasks/demo.json`) and rely on the orchestrator guarantees
// in the task brief:
//  - out/<runId>/ is created at run start (so the STOP file can be
//    placed there mid-run);
//  - the monitor is started at run start on 127.0.0.1:$SCOUT_MONITOR_PORT
//    (default 7777);
//  - between steps the orchestrator awaits SCOUT_STEP_DELAY_MS ms (env,
//    default 0) and checks the kill switch;
//  - STOP file or POST /stop -> graceful stop: partial report with
//    status STOPPED_BY_USER, process exits 0, trace ends with
//    STOP_REQUESTED + RUN_END.
//  - Second POST /stop within 5 s -> immediate abort (status still
//    STOPPED_BY_USER, partial report written).
//
// NOTE: these tests FAIL until the coordinator wires the orchestrator
// (SCOUT_STEP_DELAY_MS / STOP handling / monitor startup). That is
// expected — they are written against the guarantees above.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { get as httpGet, request as httpRequest } from 'node:http';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyTrace } from '../../src/audit/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT_DIR = join(ROOT, 'out');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function spawnRun(monitorPort) {
  const child = spawn(process.execPath, ['src/cli.js', 'run', 'examples/tasks/demo.json'], {
    cwd: ROOT,
    env: {
      ...process.env,
      SCOUT_LLM_MODE: 'mock',
      SCOUT_MONITOR_PORT: String(monitorPort),
      SCOUT_STEP_DELAY_MS: '400',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  return { child, output: () => ({ stdout, stderr }) };
}

function httpStatus(url) {
  return new Promise((resolve) => {
    const req = httpGet(url, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', () => resolve(null));
    req.setTimeout(2_000, () => {
      req.destroy();
      resolve(null);
    });
  });
}

function httpPostJson(url) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: 'POST' }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(body) });
        } catch (err) {
          reject(new Error(`POST ${url} returned non-JSON (${res.statusCode}): ${body}`));
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function waitFor(fn, { timeoutMs = 20_000, intervalMs = 250, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`timed out after ${timeoutMs} ms waiting for: ${label} (last value: ${JSON.stringify(last)})`);
}

function waitForExit(child, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null) return resolve(child.exitCode);
    const timer = setTimeout(() => reject(new Error(`child did not exit within ${timeoutMs} ms`)), timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

function killChild(child) {
  if (child.exitCode === null && !child.killed) {
    child.kill('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, 2_000).unref();
  }
}

function runDirs() {
  try {
    return readdirSync(OUT_DIR)
      .filter((name) => name.startsWith('run-'))
      .map((name) => ({ name, mtime: statSync(join(OUT_DIR, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

function assertStoppedReport(runId, output) {
  const reportPath = join(OUT_DIR, runId, 'report.json');
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(report.status, 'STOPPED_BY_USER', `report.json status should be STOPPED_BY_USER; stdout: ${output.stdout} stderr: ${output.stderr}`);
  assert.ok(Array.isArray(report.candidates), 'report should carry a candidates array (possibly partial)');

  const tracePath = report.trace ?? join(ROOT, 'traces', `${runId}.jsonl`);
  const traceText = readFileSync(tracePath, 'utf8');
  const verified = verifyTrace(tracePath);
  assert.equal(verified.ok, true, `trace hash chain must verify: ${verified.error ?? ''}`);
  const lines = traceText.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.ok(lines.length > 0, 'trace should not be empty');
  assert.equal(lines[lines.length - 1].type, 'RUN_END', 'trace must end with RUN_END');
  assert.ok(lines.some((e) => e.type === 'STOP_REQUESTED'), 'trace must contain STOP_REQUESTED');
  // At least one candidate extracted, or (if stopped before the first
  // extraction) a trace that still ends with RUN_END — the latter is
  // already asserted above.
  assert.ok(report.candidates.length >= 1 || lines[lines.length - 1].type === 'RUN_END');
  return report;
}

test('e2e kill switch: POST /stop -> graceful stop, STOPPED_BY_USER, valid trace ending RUN_END', { timeout: 120_000 }, async () => {
  const port = 17777;
  const { child, output } = spawnRun(port);
  try {
    await waitFor(async () => (await httpStatus(`http://127.0.0.1:${port}/`)) === 200, {
      timeoutMs: 20_000,
      label: `monitor on 127.0.0.1:${port} to answer 200 (orchestrator must start it; env SCOUT_MONITOR_PORT)`,
    });

    const stop = await httpPostJson(`http://127.0.0.1:${port}/stop`);
    assert.equal(stop.status, 200);
    assert.equal(stop.json.ok, true);
    assert.equal(stop.json.stopRequested, true);

    const code = await waitForExit(child, 60_000);
    assert.equal(code, 0, `run should exit 0 after a graceful stop; stdout: ${output().stdout} stderr: ${output().stderr}`);

    const runId = output().stdout.match(/run (run-\S+) —/)?.[1] ?? runDirs()[0]?.name;
    assert.ok(runId, `could not determine runId; stdout: ${output().stdout}`);
    assertStoppedReport(runId, output());
  } finally {
    killChild(child);
  }
});

test('e2e kill switch: STOP file in out/<runId>/ -> graceful stop, STOPPED_BY_USER', { timeout: 120_000 }, async () => {
  const port = 17778;
  const before = new Set(runDirs().map((d) => d.name));
  const spawnAt = Date.now();
  const { child, output } = spawnRun(port);
  try {
    await waitFor(async () => (await httpStatus(`http://127.0.0.1:${port}/`)) === 200, {
      timeoutMs: 20_000,
      label: `monitor on 127.0.0.1:${port} to answer 200 (orchestrator must start it; env SCOUT_MONITOR_PORT)`,
    });

    // The run dir is created at run start: wait for a NEW out/run-* dir,
    // then drop the STOP file into it mid-run. Oldest fresh dir created
    // after this test spawned is this run's own dir (newest-first would
    // risk grabbing a run dir created by a concurrent test file; the
    // suite runs files serially, but this is cheap insurance).
    const runDir = await waitFor(() => {
      const fresh = runDirs().filter((d) => !before.has(d.name) && d.mtime >= spawnAt);
      if (fresh.length === 0) return null;
      fresh.sort((a, b) => a.mtime - b.mtime);
      return fresh[0].name;
    }, { timeoutMs: 15_000, label: 'a new out/run-* directory to appear (orchestrator must create it at run start)' });
    writeFileSync(join(OUT_DIR, runDir, 'STOP'), '');

    const code = await waitForExit(child, 60_000);
    assert.equal(code, 0, `run should exit 0 after a STOP-file stop; stdout: ${output().stdout} stderr: ${output().stderr}`);

    const runId = output().stdout.match(/run (run-\S+) —/)?.[1] ?? runDir;
    assertStoppedReport(runId, output());
  } finally {
    killChild(child);
  }
});

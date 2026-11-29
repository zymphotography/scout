// E2E kill switch, random stops: 20 trials, 20/20 clean.
//
// Each trial spawns the real CLI (`node src/cli.js run
// examples/tasks/demo.json`) with SCOUT_STEP_DELAY_MS=400, waits for
// the monitor, then triggers a stop at a RANDOM delay (0–2000 ms
// after monitor-up) via a RANDOM trigger (STOP file or POST /stop).
// A seeded PRNG (mulberry32, fixed seed) makes the 20 trials
// reproducible: same seed -> same delays and triggers.
//
// Every trial must end cleanly:
//  - process exits 0
//  - report.json status is STOPPED_BY_USER (partial report)
//  - trace hash chain verifies, ends with RUN_END, contains STOP_REQUESTED
//
// If the run finishes before the random delay elapses (harness miss,
// not a product failure), the trial is retried once with delay 0 and
// the miss is counted in the summary.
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
const TRIALS = 20;
const STEP_DELAY_MS = 400;
const MAX_DELAY_MS = 3500;
const PORT_BASE = 17800;

// NOTE: this test shares out/ and traces/ with the other e2e files,
// so the suite must run test files serially
// (package.json: "test": "node --test --test-concurrency=1").
// The STOP-file branch below also picks the OLDEST fresh run dir
// created after this trial spawned, never the newest, so a stray
// run dir from a concurrent file cannot steal the STOP file.

// mulberry32 — small seeded PRNG, deterministic across runs.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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
      SCOUT_STEP_DELAY_MS: String(STEP_DELAY_MS),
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
  return { candidates: report.candidates.length, events: lines.length };
}

test('e2e kill switch: 20 random mid-run stops, 20/20 clean', { timeout: 600_000 }, async () => {
  const rand = mulberry32(20261129);
  const results = [];
  let misses = 0;

  for (let trial = 1; trial <= TRIALS; trial += 1) {
    const trigger = rand() < 0.5 ? 'file' : 'http';
    let delayMs = Math.floor(rand() * (MAX_DELAY_MS + 1));
    const port = PORT_BASE + trial;
    let outcome = null;

    // Up to 2 attempts: a harness miss (run finished before the
    // random delay) retries once with delay 0.
    for (let attempt = 1; attempt <= 2 && !outcome; attempt += 1) {
      if (attempt === 2) {
        misses += 1;
        delayMs = 0;
      }
      const before = new Set(runDirs().map((d) => d.name));
      const spawnAt = Date.now();
      const { child, output } = spawnRun(port);
      try {
        await waitFor(async () => (await httpStatus(`http://127.0.0.1:${port}/`)) === 200, {
          timeoutMs: 20_000,
          label: `monitor on 127.0.0.1:${port} to answer 200`,
        });
        await sleep(delayMs);
        if (child.exitCode !== null) {
          // Run already finished — harness miss, retry (attempt 2).
          continue;
        }
        if (trigger === 'file') {
          // Oldest fresh dir created after this trial spawned: the
          // trial's own run dir. (Newest-first would risk grabbing a
          // run dir created by a concurrent test file.)
          const runDir = await waitFor(() => {
            const fresh = runDirs().filter((d) => !before.has(d.name) && d.mtime >= spawnAt);
            if (fresh.length === 0) return null;
            fresh.sort((a, b) => a.mtime - b.mtime);
            return fresh[0].name;
          }, { timeoutMs: 15_000, label: 'a new out/run-* directory to appear' });
          writeFileSync(join(OUT_DIR, runDir, 'STOP'), '');
        } else {
          const stop = await httpPostJson(`http://127.0.0.1:${port}/stop`);
          assert.equal(stop.status, 200);
          assert.equal(stop.json.ok, true);
          assert.equal(stop.json.stopRequested, true);
        }
        const code = await waitForExit(child, 60_000);
        assert.equal(code, 0, `trial ${trial}: run should exit 0 after a graceful stop; stdout: ${output().stdout} stderr: ${output().stderr}`);
        const runId = output().stdout.match(/run (run-\S+) —/)?.[1] ?? runDirs()[0]?.name;
        assert.ok(runId, `trial ${trial}: could not determine runId; stdout: ${output().stdout}`);
        outcome = assertStoppedReport(runId, output());
      } finally {
        killChild(child);
      }
    }

    assert.ok(outcome, `trial ${trial}: stop never landed (2 harness misses in a row)`);
    results.push({ trial, trigger, delayMs, ...outcome });
    console.log(`trial ${String(trial).padStart(2, '0')}/${TRIALS}: trigger=${trigger} delay=${delayMs}ms candidates=${outcome.candidates} traceEvents=${outcome.events} — OK`);
  }

  const byCandidates = new Map();
  for (const r of results) byCandidates.set(r.candidates, (byCandidates.get(r.candidates) ?? 0) + 1);
  console.log(`kill-switch random-stop: ${results.length}/${TRIALS} clean stops, ${misses} harness miss(es), stop-point spread (candidates verified): ${JSON.stringify([...byCandidates.entries()])}`);
  assert.equal(results.length, TRIALS);
});

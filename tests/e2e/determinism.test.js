// H30–38 reliability: fixture mode is deterministic — three
// identical runs must produce identical candidate verdicts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function runDemo() {
  const out = execFileSync('node', ['src/cli.js', 'run', 'examples/tasks/demo.json'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 110_000,
    // Deterministic: force mock mode even if a local .env holds a key.
    env: { ...process.env, SCOUT_LLM_MODE: 'mock' },
  });
  const runId = out.match(/run (run-\S+) — completed/)?.[1];
  assert.ok(runId, `demo should complete; got: ${out}`);
  return JSON.parse(readFileSync(join(ROOT, 'out', runId, 'report.json'), 'utf8'));
}

test('e2e determinism: three demo runs give identical results', { timeout: 300_000 }, () => {
  const first = runDemo();
  const second = runDemo();
  const third = runDemo();
  const strip = (report) =>
    report.candidates.map((c) => ({
      provider: c.provider,
      priceMonthlyCny: c.priceMonthlyCny,
      region: c.region,
      payments: c.payments,
      trafficTb: c.trafficTb,
      meetsConditions: c.meetsConditions,
      failReasons: c.failReasons,
      status: c.status,
    }));
  assert.deepEqual(strip(second), strip(first));
  assert.deepEqual(strip(third), strip(first));
  assert.deepEqual(first.winners, ['CloudPeak', 'LanTao Cloud']);
});

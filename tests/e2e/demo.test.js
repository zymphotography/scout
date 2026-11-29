import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyTrace } from '../../src/audit/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// H10–18 acceptance: `npm run demo` crawls the 6-provider fixture
// site, extracts facts from every clean page, and the report matches
// tests/expected/demo.json exactly (2 winners, 4 excluded for the
// documented reasons), with a valid hash-chained audit trace.
test('e2e demo: fixture run extracts 6 providers, 2 winners, valid trace', { timeout: 120_000 }, () => {
  const out = execFileSync('node', ['src/cli.js', 'run', 'examples/tasks/demo.json'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 110_000,
    // Deterministic: force mock mode even if a local .env holds a key.
    env: { ...process.env, SCOUT_LLM_MODE: 'mock' },
  });
  const runId = out.match(/run (run-\S+) — completed/)?.[1];
  assert.ok(runId, `demo should complete; got: ${out}`);

  const report = JSON.parse(readFileSync(join(ROOT, 'out', runId, 'report.json'), 'utf8'));
  const expected = JSON.parse(readFileSync(join(ROOT, 'tests', 'expected', 'demo.json'), 'utf8'));
  assert.equal(report.status, 'completed');
  assert.equal(report.candidates.length, expected.providers);

  const winners = report.candidates.filter((c) => c.meetsConditions).map((c) => c.provider);
  assert.deepEqual(winners, expected.winners);

  for (const [provider, reason] of Object.entries(expected.excluded)) {
    const candidate = report.candidates.find((c) => c.provider === provider);
    assert.ok(candidate, `${provider} should be in the report`);
    assert.equal(candidate.meetsConditions, false);
    assert.ok(
      candidate.failReasons.includes(reason),
      `${provider}: expected exclusion reason "${reason}", got "${candidate.failReasons.join('; ')}"`,
    );
  }

  // Security: the injection was logged, evil.example never visited.
  assert.ok(report.securityNotes.some((n) => n.includes('evil.example')));
  assert.ok(!JSON.stringify(report.candidates).includes('evil.example'));

  const trace = verifyTrace(join(ROOT, 'traces', `${runId}.jsonl`));
  assert.equal(trace.ok, true, `trace hash chain must verify: ${trace.error ?? ''}`);
  const traceText = readFileSync(join(ROOT, 'traces', `${runId}.jsonl`), 'utf8');
  assert.match(traceText, /INJECTION_DETECTED/);
  assert.match(traceText, /GUARD_BLOCK/);

  // Interaction loop: the run really clicked links, scrolled and
  // discovered links from the DOM — every guard action was executed.
  assert.match(traceText, /"action":"click-link"/);
  assert.match(traceText, /"action":"scroll"/);
  assert.match(traceText, /DISCOVER/);
  // The report is honest about its LLM mode.
  assert.equal(report.llm.mode, 'mock');
});

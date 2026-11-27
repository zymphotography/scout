import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditTrail, verifyTrace } from '../../src/audit/index.js';

test('audit trail: append + verify passes; tampering fails', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scout-audit-'));
  const tracePath = join(dir, 'run-test.jsonl');
  const audit = new AuditTrail({ tracePath, runId: 'run-test' });
  audit.append({ type: 'RUN_START', outputSummary: 'start' });
  audit.append({ type: 'NAVIGATE', url: 'http://127.0.0.1:1/', outputSummary: 'ok' });
  audit.append({ type: 'RUN_END', outputSummary: 'done' });

  const ok = verifyTrace(tracePath);
  assert.equal(ok.ok, true);
  assert.equal(ok.events, 3);

  // Tamper with one line: the chain must break.
  const lines = readFileSync(tracePath, 'utf8').split('\n');
  const tampered = JSON.parse(lines[1]);
  tampered.outputSummary = 'forged';
  lines[1] = JSON.stringify(tampered);
  const tamperedPath = join(dir, 'tampered.jsonl');
  appendFileSync(tamperedPath, lines.filter(Boolean).join('\n') + '\n');
  const bad = verifyTrace(tamperedPath);
  assert.equal(bad.ok, false);
});

// Orchestrator: task.json -> audit events -> browser -> report.
// H0–6 scope: RUN_START / PLAN / CONDITIONS / NAVIGATE / EXTRACT
// (placeholder) / RUN_END, plus out/<runId>/report.md + report.json and
// traces/<runId>.jsonl. Planner, extractor, verifier, monitor and kill
// switch are stubs wired in later hours.
import { readFileSync, symlinkSync, unlinkSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuditTrail, sha256 } from './audit/index.js';
import { Browser, loadAllowlist } from './browser/index.js';
import { startDemoServer } from './browser/demoServer.js';
import { writeReport } from './reporter/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function newRunId() {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `run-${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

export async function runTask(taskPath) {
  const task = JSON.parse(readFileSync(taskPath, 'utf8'));
  const runId = newRunId();
  const tracePath = join(ROOT, 'traces', `${runId}.jsonl`);
  const outDir = join(ROOT, 'out', runId);
  const audit = new AuditTrail({ tracePath, runId });
  const limits = JSON.parse(readFileSync(join(ROOT, 'config', 'limits.json'), 'utf8'));
  const allowlist = loadAllowlist(join(ROOT, 'config', 'allowlist.json'));

  audit.append({
    type: 'RUN_START',
    action: 'run',
    input: task.goal,
    outputSummary: `mode=${task.mode} maxSteps=${task.maxSteps ?? limits.maxSteps} maxPages=${task.maxPages ?? limits.maxPages}`,
    decision: 'started',
  });
  audit.append({
    type: 'PLAN',
    action: 'plan',
    outputSummary: 'H0–6 skeleton plan: navigate the fixture page once, capture visible text (planner lands H18–24)',
    decision: 'planned',
  });
  audit.append({
    type: 'CONDITIONS',
    action: 'decompose',
    outputSummary: 'price_monthly_cny<=25; region==HK; payment includes Alipay; traffic_tb>=1 (all hard)',
    decision: 'conditions-set',
  });

  let page = null;
  let server = null;
  let status = 'completed';
  try {
    if (task.mode !== 'fixture') {
      throw new Error(`mode "${task.mode}" not supported yet in H0–6 (fixture only)`);
    }
    // Fixture mode: serve the built-in placeholder page on 127.0.0.1.
    // The real 6-provider fixture site lands in H10–18.
    const demo = await startDemoServer();
    server = demo.server;
    const browser = new Browser({
      audit,
      allowedHosts: allowlist.fixture,
      timeoutMs: limits.navigationTimeoutMs,
    });
    await browser.launch();
    try {
      page = await browser.goto(demo.url);
      audit.append({
        type: 'NAVIGATE',
        url: page.url,
        action: 'goto',
        outputSummary: `HTTP ${page.status}, ${page.text.length} chars of visible text`,
        sourceSnippetHash: sha256(page.text.slice(0, 500)),
        decision: 'ok',
      });
    } finally {
      await browser.close();
    }
  } catch (err) {
    status = 'failed';
    audit.append({
      type: 'RUN_END',
      action: 'run',
      outputSummary: `run failed: ${err.message}`,
      decision: 'failed',
      reason: err.message,
    });
    writeReport({ outDir, runId, task, status, page, tracePath });
    throw err;
  } finally {
    if (server) server.close();
  }

  audit.append({
    type: 'EXTRACT',
    url: page.url,
    action: 'extract',
    outputSummary: 'extractor not implemented yet (H10–18); raw visible text captured only',
    decision: 'deferred',
    reason: 'H0–6 skeleton',
  });
  audit.append({
    type: 'RUN_END',
    action: 'run',
    outputSummary: `skeleton run complete: 1 page visited, trace at ${tracePath}`,
    decision: 'completed',
  });

  writeReport({ outDir, runId, task, status, page, tracePath });

  // Keep out/latest pointing at the newest run.
  const latestLink = join(ROOT, 'out', 'latest');
  try {
    if (existsSync(latestLink)) unlinkSync(latestLink);
    symlinkSync(runId, latestLink, 'dir');
  } catch {
    // Non-fatal: latest pointer is a convenience only.
  }

  return { runId, outDir, tracePath, status };
}

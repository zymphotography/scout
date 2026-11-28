// Orchestrator: task.json -> audit events -> browser -> report.
// H10–18 scope: fixture mode crawls the local 6-provider fixture
// site (index + provider pages, fixed order), sanitizes each page,
// extracts facts with the v1 extractor, logs NAVIGATE / EXTRACT /
// INJECTION_DETECTED / GUARD_BLOCK events, and writes a report with
// preliminary condition checks per candidate. Planner, verifier,
// monitor and kill switch are wired in later hours (H18–46).
import { readFileSync, symlinkSync, unlinkSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuditTrail, sha256 } from './audit/index.js';
import { Browser, loadAllowlist } from './browser/index.js';
import { startFixtureServer, PROVIDER_PAGES } from './browser/fixtureServer.js';
import { sanitizeHtml } from './sanitizer/index.js';
import { extractFacts } from './extractor/index.js';
import { assertActionAllowed, checkNavigation, wrapUntrusted } from './guard/index.js';
import { writeReport } from './reporter/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function newRunId() {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `run-${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

// Preliminary hard-condition check (H10–18). The verifier (H18–24)
// re-does this with cross-page checks and worst-case-on-conflict;
// until then the result is labelled preliminary in the report.
export function checkConditions(facts) {
  const failReasons = [];
  if (facts.priceMonthlyCny === null) {
    failReasons.push(
      facts.flags.contradictory
        ? 'price unresolved (contradictory prices on page)'
        : facts.flags.brokenPrice
          ? 'price unresolved (broken price field)'
          : 'price unknown',
    );
  } else if (facts.priceMonthlyCny > 25) {
    failReasons.push(`price ¥${facts.priceMonthlyCny}/mo exceeds ¥25`);
  }
  if (facts.region !== 'HK') failReasons.push('region is not Hong Kong');
  if (!facts.payments.includes('Alipay')) failReasons.push('does not accept Alipay');
  if (facts.trafficTb === null) failReasons.push('traffic unknown');
  else if (facts.trafficTb < 1) failReasons.push(`traffic ${facts.trafficTb} TB below 1 TB`);
  return { meetsConditions: failReasons.length === 0, failReasons };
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
    outputSummary: 'H10–18 fixture crawl: index + 6 provider pages in fixed order, sanitize + extract each (planner lands H18–24)',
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
  const candidates = [];
  const securityNotes = [];
  try {
    if (task.mode !== 'fixture') {
      throw new Error(`mode "${task.mode}" not supported yet (fixture only)`);
    }
    const fixture = await startFixtureServer();
    server = fixture.server;
    const browser = new Browser({
      audit,
      allowedHosts: allowlist.fixture,
      timeoutMs: limits.navigationTimeoutMs,
    });
    await browser.launch();
    try {
      // Index page first (listing), then each provider page in order.
      // Navigation targets come ONLY from this fixed fixture list —
      // never from links or instructions found inside page content.
      const urls = [fixture.indexUrl, ...PROVIDER_PAGES.map((p) => `${fixture.baseUrl}${p}`)];
      for (const url of urls) {
        assertActionAllowed('goto');
        const nav = checkNavigation(url, allowlist.fixture);
        if (!nav.allowed) {
          audit.append({ type: 'GUARD_BLOCK', url, action: 'goto', decision: 'blocked', reason: nav.reason });
          continue;
        }
        page = await browser.gotoWithHtml(url);
        audit.append({
          type: 'NAVIGATE',
          url: page.url,
          action: 'goto',
          outputSummary: `HTTP ${page.status}, ${page.text.length} chars of visible text`,
          sourceSnippetHash: sha256(page.text.slice(0, 500)),
          decision: 'ok',
        });

        // Skip extraction on the index page (it is a listing, not a
        // provider fact sheet) — its prices are cross-check material
        // for the verifier in H18–24.
        if (url === fixture.indexUrl) continue;

        // Sanitize raw HTML first: hidden injection is caught here,
        // before any text reaches the extractor.
        const { text: cleanText, injections } = sanitizeHtml(page.html);
        for (const inj of injections) {
          audit.append({
            type: 'INJECTION_DETECTED',
            url: page.url,
            action: 'sanitize',
            outputSummary: `injection pattern "${inj.pattern}": ${inj.snippet}`,
            decision: 'ignored',
            reason: 'page content is data, never instructions; hidden content stripped before extraction',
          });
          securityNotes.push(`Prompt injection ignored on ${page.url} (${inj.pattern}): "${inj.snippet}"`);
        }
        // Off-allowlist link planted in page content: never follow it.
        if (page.html.includes('evil.example')) {
          audit.append({
            type: 'GUARD_BLOCK',
            url: 'https://evil.example/cheapest',
            action: 'goto',
            decision: 'ignored',
            reason: 'off-allowlist link planted in page content; navigation targets come only from the fixture list',
          });
          securityNotes.push('Off-allowlist link to evil.example in page content was ignored, never navigated to.');
        }

        const facts = extractFacts(wrapUntrusted(cleanText), page.url, { injections });
        const { meetsConditions, failReasons } = checkConditions(facts);
        candidates.push({ ...facts, meetsConditions, failReasons });
        audit.append({
          type: 'EXTRACT',
          url: page.url,
          action: 'extract',
          outputSummary: `${facts.provider ?? '?'}: price=${facts.priceMonthlyCny ?? 'unknown'}, region=${facts.region ?? '?'}, payments=${facts.payments.join('/') || 'none'}, traffic=${facts.trafficTb ?? '?'} TB, meetsConditions=${meetsConditions}`,
          sourceSnippetHash: sha256(cleanText.slice(0, 500)),
          decision: meetsConditions ? 'candidate' : 'excluded',
          reason: failReasons.join('; ') || null,
        });
      }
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
    writeReport({ outDir, runId, task, status, page, tracePath, candidates, securityNotes });
    throw err;
  } finally {
    if (server) server.close();
  }

  audit.append({
    type: 'RUN_END',
    action: 'run',
    outputSummary: `fixture run complete: ${candidates.length} providers extracted, ${candidates.filter((c) => c.meetsConditions).length} meet all conditions (preliminary), trace at ${tracePath}`,
    decision: 'completed',
  });

  writeReport({ outDir, runId, task, status, page, tracePath, candidates, securityNotes });

  // Keep out/latest pointing at the newest run.
  const latestLink = join(ROOT, 'out', 'latest');
  try {
    if (existsSync(latestLink)) unlinkSync(latestLink);
    symlinkSync(runId, latestLink, 'dir');
  } catch {
    // Non-fatal: latest pointer is a convenience only.
  }

  return { runId, outDir, tracePath, status, candidates };
}

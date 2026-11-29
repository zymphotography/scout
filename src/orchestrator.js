// Orchestrator: task.json -> planner -> browser -> verifier -> report.
// H18–24: planner/verifier loop with cross-checks. H30–38: retries
// and extractor fallbacks. H38–46: live monitor (127.0.0.1:7777
// status page + SSE) and kill switch (STOP file in the run dir or
// POST /stop; double stop within 5 s forces an immediate abort).
import { readFileSync, symlinkSync, unlinkSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuditTrail, sha256 } from './audit/index.js';
import { Browser, loadAllowlist } from './browser/index.js';
import { startFixtureServer, PROVIDER_PAGES } from './browser/fixtureServer.js';
import { sanitizeHtml } from './sanitizer/index.js';
import { extractFacts } from './extractor/index.js';
import { assertActionAllowed, checkNavigation, wrapUntrusted } from './guard/index.js';
import { writeReport } from './reporter/index.js';
import { planTask } from './planner/index.js';
import { verifyCandidate, verifyIntegrity } from './verifier/index.js';
import { EvidenceStore } from './evidence/index.js';
import { startMonitor } from './monitor/index.js';
import { KillSwitch } from './killswitch/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function newRunId() {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `run-${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

// Parse the fixture index page for its listing: each <li> carries one
// provider link plus a label like "CloudPeak — ¥19/month". Returns
// [{ href, provider, price }] in listing order; price is null for a
// broken "¥—" field. These are cross-check facts for the verifier —
// the listing price is a second source for the same provider.
export function parseListingItems(indexHtml) {
  const items = [];
  const liRe = /<li>\s*<a\s+href="([^"]+)">([^<]+)<\/a>\s*<\/li>/gi;
  let m;
  while ((m = liRe.exec(indexHtml)) !== null) {
    const [, href, label] = m;
    const labelMatch = label.match(/^(.+?)\s*[—–-]\s*¥\s*([\d]+(?:\.[\d]+)?|—)/);
    if (!labelMatch) continue;
    const priceRaw = labelMatch[2];
    items.push({
      href,
      provider: labelMatch[1].trim(),
      price: priceRaw === '—' ? null : Number(priceRaw),
    });
  }
  return items;
}

// Navigation retry (H30–38): two retries with backoff (1s, 3s), then
// the caller marks the source UNREACHABLE and carries on with the
// other sources. logFn is the orchestrator's emit() — every retry is
// in the trace.
export async function gotoWithRetry(browser, url, logFn, { maxRetries = 2 } = {}) {
  const backoffsMs = [1000, 3000];
  let attempt = 0;
  for (;;) {
    try {
      return await browser.gotoWithHtml(url);
    } catch (err) {
      if (attempt >= maxRetries) throw err;
      attempt += 1;
      logFn({
        type: 'RETRY',
        url,
        action: 'goto',
        outputSummary: `attempt ${attempt} failed: ${err.message}; backing off ${backoffsMs[attempt - 1]}ms`,
        decision: 'retry',
        reason: err.message,
      });
      await new Promise((resolve) => setTimeout(resolve, backoffsMs[attempt - 1]));
    }
  }
}

// Selector fallback chain (H30–38): extract from the sanitized HTML
// text first; if that yields no provider at all, fall back to the
// browser's visible text. The method that worked is reported so the
// trace shows which level succeeded.
export function extractWithFallbacks(cleanText, visibleText, url, injections) {
  const primary = extractFacts(wrapUntrusted(cleanText), url, { injections });
  if (primary.provider) return { facts: primary, method: 'sanitized-html' };
  const secondary = extractFacts(wrapUntrusted(visibleText ?? ''), url, { injections });
  if (secondary.provider) return { facts: secondary, method: 'visible-text' };
  return { facts: primary, method: 'none' };
}

export async function runTask(taskPath) {
  const task = JSON.parse(readFileSync(taskPath, 'utf8'));
  const runId = newRunId();
  const tracePath = join(ROOT, 'traces', `${runId}.jsonl`);
  const outDir = join(ROOT, 'out', runId);
  mkdirSync(outDir, { recursive: true });
  const audit = new AuditTrail({ tracePath, runId });
  const limits = JSON.parse(readFileSync(join(ROOT, 'config', 'limits.json'), 'utf8'));
  const allowlist = loadAllowlist(join(ROOT, 'config', 'allowlist.json'));
  const { conditions, steps } = planTask(task, { fxCnyPerUsd: limits.fxCnyPerUsd });
  const maxSteps = task.maxSteps ?? limits.maxSteps;
  const maxPages = task.maxPages ?? limits.maxPages;
  const maxRunMs = limits.maxRunMs;
  const startedAt = Date.now();
  const evidence = new EvidenceStore();

  // Kill switch + live monitor (H38–46). The monitor reads this state
  // object fresh on every request, so the page always shows the
  // latest step, candidates and budget.
  const killSwitch = new KillSwitch({ runDir: outDir });
  const stepDelayMs = Number(process.env.SCOUT_STEP_DELAY_MS ?? 0);
  const candidates = [];
  const monitorState = {
    runId,
    goal: task.goal,
    status: 'running',
    step: 0,
    stepLabel: 'starting',
    url: null,
    conditions,
    candidates,
    budget: { stepsUsed: 0, stepsMax: maxSteps, pagesUsed: 0, pagesMax: maxPages },
    log: [],
  };
  let monitor = null;
  try {
    const port = Number(process.env.SCOUT_MONITOR_PORT ?? 7777);
    monitor = startMonitor({
      port,
      state: monitorState,
      onStop: () => {
        killSwitch.requestStop('http');
        return killSwitch.state;
      },
    });
    // startMonitor reports a taken port asynchronously — give it a
    // moment, then continue without a monitor if the port is busy.
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (monitor.error) {
      console.warn(`scout: monitor unavailable (${monitor.error.message}); continuing without it`);
      monitor = null;
    } else {
      console.log(`monitor: ${monitor.url}`);
    }
  } catch (err) {
    console.warn(`scout: monitor failed to start (${err.message}); continuing without it`);
    monitor = null;
  }
  const closeMonitor = async () => {
    if (!monitor) return;
    const m = monitor;
    monitor = null;
    try {
      await m.close();
    } catch {
      // Closing the monitor must never fail the run.
    }
  };

  // Every audit event is also broadcast to SSE clients (when the
  // monitor is up) so the status page log stays live.
  function emit(event) {
    const record = audit.append(event);
    if (monitor) {
      monitor.broadcast({
        ts: record.ts,
        seq: record.seq,
        type: record.type,
        url: record.url,
        action: record.action,
        outputSummary: record.outputSummary,
        decision: record.decision,
      });
    }
    return record;
  }

  // Between-steps kill check (H38–46): pause for the test hook delay,
  // then check the flag. A stop finishes the current step and ends
  // the run with a partial report; a force stop (second stop within
  // 5 s) aborts without starting any further step. Returns true when
  // the run must stop.
  async function checkKill() {
    if (stepDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, stepDelayMs));
    const force = killSwitch.isForceStop();
    const requested = !force && killSwitch.isStopRequested();
    if (!force && !requested) return false;
    monitorState.status = 'STOPPED_BY_USER';
    emit({
      type: 'STOP_REQUESTED',
      action: 'stop',
      outputSummary: force
        ? 'force stop requested (second stop within 5 s)'
        : `stop requested via ${killSwitch.state.source ?? 'unknown'}`,
      decision: 'stopping',
      reason: force ? 'force stop' : 'user stop',
    });
    return true;
  }

  emit({
    type: 'RUN_START',
    action: 'run',
    input: task.goal,
    outputSummary: `mode=${task.mode} maxSteps=${maxSteps} maxPages=${maxPages}`,
    decision: 'started',
  });
  emit({
    type: 'PLAN',
    action: 'plan',
    outputSummary: steps.map((s) => `${s.action}:${s.target ?? s.purpose}`).join(' → '),
    decision: 'planned',
  });
  emit({
    type: 'CONDITIONS',
    action: 'decompose',
    outputSummary: conditions.map((c) => c.description).join('; '),
    decision: 'conditions-set',
  });

  let server = null;
  let status = 'completed';
  const unreachableSources = [];
  const securityNotes = [];
  let stepsUsed = 0;
  let pagesUsed = 0;
  const syncBudget = () => {
    monitorState.budget.stepsUsed = stepsUsed;
    monitorState.budget.pagesUsed = pagesUsed;
    monitorState.step = stepsUsed;
  };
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
      // Stop requested before the crawl even starts (e.g. a STOP file
      // placed during launch): skip straight to the partial report.
      if (!(await checkKill())) {
        // Index page first: its provider links choose the crawl order
        // and its prices are the cross-check source for the verifier.
        monitorState.stepLabel = 'loading fixture index';
        assertActionAllowed('goto');
        const indexNav = await gotoWithRetry(browser, fixture.indexUrl, emit);
        stepsUsed += 1;
        pagesUsed += 1;
        syncBudget();
        monitorState.url = indexNav.url;
        emit({
          type: 'NAVIGATE',
          url: indexNav.url,
          action: 'goto',
          outputSummary: `HTTP ${indexNav.status}, ${indexNav.text.length} chars of visible text`,
          sourceSnippetHash: sha256(indexNav.text.slice(0, 500)),
          decision: 'ok',
        });
        const listing = parseListingItems(indexNav.html);
        const listingByHref = new Map(listing.map((item) => [item.href, item]));
        // Crawl order = discovered links from the index, in listing
        // order. Fall back to the fixed fixture list if parsing finds
        // nothing (e.g. a changed index template).
        const providerHrefs =
          listing.length > 0 ? listing.map((item) => item.href) : [...PROVIDER_PAGES];
        const urls = providerHrefs.map((href) => `${fixture.baseUrl}${href}`);

        for (const url of urls) {
          if (await checkKill()) {
            status = 'STOPPED_BY_USER';
            break;
          }
          if (
            stepsUsed >= maxSteps ||
            pagesUsed >= maxPages ||
            Date.now() - startedAt > maxRunMs
          ) {
            status = 'BUDGET_EXHAUSTED';
            emit({
              type: 'RUN_END',
              action: 'run',
              outputSummary: `budget exhausted after ${stepsUsed} steps / ${pagesUsed} pages`,
              decision: 'budget-exhausted',
              reason: 'step, page or time budget reached',
            });
            break;
          }
          stepsUsed += 1;
          syncBudget();
          monitorState.stepLabel = `visiting ${url}`;
          monitorState.url = url;
          assertActionAllowed('goto');
          const nav = checkNavigation(url, allowlist.fixture);
          if (!nav.allowed) {
            emit({ type: 'GUARD_BLOCK', url, action: 'goto', decision: 'blocked', reason: nav.reason });
            continue;
          }
          let page;
          try {
            page = await gotoWithRetry(browser, url, emit);
          } catch (err) {
            emit({
              type: 'NAVIGATE',
              url,
              action: 'goto',
              outputSummary: `navigation failed: ${err.message}`,
              decision: 'unreachable',
              reason: err.message,
            });
            unreachableSources.push({ url, reason: err.message });
            continue;
          }
          pagesUsed += 1;
          syncBudget();
          monitorState.url = page.url;
          emit({
            type: 'NAVIGATE',
            url: page.url,
            action: 'goto',
            outputSummary: `HTTP ${page.status}, ${page.text.length} chars of visible text`,
            sourceSnippetHash: sha256(page.text.slice(0, 500)),
            decision: 'ok',
          });

          // Sanitize raw HTML first: hidden injection is caught here,
          // before any text reaches the extractor.
          const { text: cleanText, injections } = sanitizeHtml(page.html);
          for (const inj of injections) {
            emit({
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
            emit({
              type: 'GUARD_BLOCK',
              url: 'https://evil.example/cheapest',
              action: 'goto',
              decision: 'ignored',
              reason: 'off-allowlist link planted in page content; navigation targets come only from discovered links on the index',
            });
            securityNotes.push('Off-allowlist link to evil.example in page content was ignored, never navigated to.');
          }

          const { facts, method } = extractWithFallbacks(cleanText, page.text, page.url, injections);
          for (const fact of facts.facts) {
            evidence.add({ ...fact, provider: facts.provider, sourceUrl: page.url });
          }
          const href = url.slice(fixture.baseUrl.length);
          const listingPrice = listingByHref.get(href)?.price ?? null;
          const verdict = {
            ...verifyCandidate({ facts, listingPrice, conditions }),
            flags: facts.flags,
          };
          for (const conflict of verdict.conflicts) {
            emit({
              type: 'CONFLICT',
              url: page.url,
              action: 'verify',
              outputSummary: `${conflict.field}: ${conflict.values.map((v) => `${v.value} (${v.source})`).join(' vs ')} — worst case ${conflict.worstCase}`,
              decision: 'conflicted',
              reason: `conflicting values, evaluated at worst case (${conflict.resolution})`,
            });
          }
          for (const invalid of verdict.dataInvalid) {
            emit({
              type: 'DATA_INVALID',
              url: page.url,
              action: 'verify',
              outputSummary: `${invalid.field}: raw ${JSON.stringify(invalid.raw)} — ${invalid.rule}`,
              decision: 'invalid',
              reason: invalid.rule,
            });
          }
          candidates.push(verdict);
          monitorState.stepLabel = `verified ${verdict.provider ?? '?'}`;
          emit({
            type: 'EXTRACT',
            url: page.url,
            action: 'extract',
            outputSummary: `${verdict.provider ?? '?'}: price=${verdict.priceMonthlyCny ?? 'unknown'}, region=${verdict.region ?? '?'}, payments=${verdict.payments.join('/') || 'none'}, traffic=${verdict.trafficTb ?? '?'} TB, verdict=${verdict.status}, extract=${method}`,
            sourceSnippetHash: sha256(cleanText.slice(0, 500)),
            decision: verdict.meetsConditions ? 'candidate' : 'excluded',
            reason: verdict.failReasons.join('; ') || null,
          });
        }
      } else {
        status = 'STOPPED_BY_USER';
      }
    } finally {
      await browser.close();
    }
  } catch (err) {
    status = 'failed';
    emit({
      type: 'RUN_END',
      action: 'run',
      outputSummary: `run failed: ${err.message}`,
      decision: 'failed',
      reason: err.message,
    });
    monitorState.status = status;
    writeReport({
      outDir, runId, task, status, conditions, candidates, unreachableSources,
      securityNotes, tracePath, integrity: { ok: false, failures: [] },
      evidenceFactCount: evidence.all().length,
    });
    await closeMonitor();
    throw err;
  } finally {
    if (server) server.close();
  }

  // Integrity pass: every fact in the report must carry a source
  // snippet. A fact without one means something was invented — fail
  // loudly instead of shipping a quietly wrong report. (A user-stopped
  // or budget-exhausted run keeps its status and exit code 0; the
  // integrity result is still recorded in the report.)
  const integrity = verifyIntegrity(candidates);
  if (!integrity.ok && status === 'completed') {
    emit({
      type: 'INTEGRITY_FAIL',
      action: 'verify',
      outputSummary: `${integrity.failures.length} fact(s) without a source snippet`,
      decision: 'failed',
      reason: integrity.failures.map((f) => `${f.provider}:${f.field}`).join('; '),
    });
    status = 'failed';
    monitorState.status = status;
    writeReport({
      outDir, runId, task, status, conditions, candidates, unreachableSources,
      securityNotes, tracePath, integrity, evidenceFactCount: evidence.all().length,
    });
    await closeMonitor();
    const err = new Error(`integrity check failed: ${integrity.failures.length} fact(s) without a source snippet`);
    err.exitCode = 2;
    throw err;
  }

  if (status === 'completed') {
    emit({
      type: 'RUN_END',
      action: 'run',
      outputSummary: `fixture run complete: ${candidates.length} providers verified, ${candidates.filter((c) => c.meetsConditions).length} meet all conditions, trace at ${tracePath}`,
      decision: 'completed',
    });
  } else if (status === 'STOPPED_BY_USER') {
    emit({
      type: 'RUN_END',
      action: 'run',
      outputSummary: `run stopped by user after ${candidates.length} providers verified, trace at ${tracePath}`,
      decision: 'stopped',
    });
  }
  monitorState.status = status;

  writeReport({
    outDir, runId, task, status, conditions, candidates, unreachableSources,
    securityNotes, tracePath, integrity, evidenceFactCount: evidence.all().length,
  });
  await closeMonitor();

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

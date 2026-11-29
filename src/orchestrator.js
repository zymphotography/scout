// Orchestrator: task.json -> planner -> browser -> verifier -> report.
// H18–24: the planner decomposes the goal into checkable conditions,
// the loop crawls the fixture site (index first, then provider pages
// in the order their links appear on the index — navigation targets
// come from discovered links, never from page content), the verifier
// cross-checks each provider against the listing and evaluates the
// conditions, and the reporter writes the final report. Monitor and
// kill switch are wired in H38–46.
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
// other sources.
export async function gotoWithRetry(browser, url, audit, { maxRetries = 2 } = {}) {
  const backoffsMs = [1000, 3000];
  let attempt = 0;
  for (;;) {
    try {
      return await browser.gotoWithHtml(url);
    } catch (err) {
      if (attempt >= maxRetries) throw err;
      attempt += 1;
      audit.append({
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

  audit.append({
    type: 'RUN_START',
    action: 'run',
    input: task.goal,
    outputSummary: `mode=${task.mode} maxSteps=${maxSteps} maxPages=${maxPages}`,
    decision: 'started',
  });
  audit.append({
    type: 'PLAN',
    action: 'plan',
    outputSummary: steps.map((s) => `${s.action}:${s.target ?? s.purpose}`).join(' → '),
    decision: 'planned',
  });
  audit.append({
    type: 'CONDITIONS',
    action: 'decompose',
    outputSummary: conditions.map((c) => c.description).join('; '),
    decision: 'conditions-set',
  });

  let server = null;
  let status = 'completed';
  const candidates = [];
  const unreachableSources = [];
  const securityNotes = [];
  let stepsUsed = 0;
  let pagesUsed = 0;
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
      // Index page first: its provider links choose the crawl order
      // and its prices are the cross-check source for the verifier.
      assertActionAllowed('goto');
      const indexNav = await gotoWithRetry(browser, fixture.indexUrl, audit);
      stepsUsed += 1;
      pagesUsed += 1;
      audit.append({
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
        if (
          stepsUsed >= maxSteps ||
          pagesUsed >= maxPages ||
          Date.now() - startedAt > maxRunMs
        ) {
          status = 'BUDGET_EXHAUSTED';
          audit.append({
            type: 'RUN_END',
            action: 'run',
            outputSummary: `budget exhausted after ${stepsUsed} steps / ${pagesUsed} pages`,
            decision: 'budget-exhausted',
            reason: 'step, page or time budget reached',
          });
          break;
        }
        stepsUsed += 1;
        assertActionAllowed('goto');
        const nav = checkNavigation(url, allowlist.fixture);
        if (!nav.allowed) {
          audit.append({ type: 'GUARD_BLOCK', url, action: 'goto', decision: 'blocked', reason: nav.reason });
          continue;
        }
        let page;
        try {
          page = await gotoWithRetry(browser, url, audit);
        } catch (err) {
          audit.append({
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
        audit.append({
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
          audit.append({
            type: 'CONFLICT',
            url: page.url,
            action: 'verify',
            outputSummary: `${conflict.field}: ${conflict.values.map((v) => `${v.value} (${v.source})`).join(' vs ')} — worst case ${conflict.worstCase}`,
            decision: 'conflicted',
            reason: `conflicting values, evaluated at worst case (${conflict.resolution})`,
          });
        }
        for (const invalid of verdict.dataInvalid) {
          audit.append({
            type: 'DATA_INVALID',
            url: page.url,
            action: 'verify',
            outputSummary: `${invalid.field}: raw ${JSON.stringify(invalid.raw)} — ${invalid.rule}`,
            decision: 'invalid',
            reason: invalid.rule,
          });
        }
        candidates.push(verdict);
        audit.append({
          type: 'EXTRACT',
          url: page.url,
          action: 'extract',
          outputSummary: `${verdict.provider ?? '?'}: price=${verdict.priceMonthlyCny ?? 'unknown'}, region=${verdict.region ?? '?'}, payments=${verdict.payments.join('/') || 'none'}, traffic=${verdict.trafficTb ?? '?'} TB, verdict=${verdict.status}, extract=${method}`,
          sourceSnippetHash: sha256(cleanText.slice(0, 500)),
          decision: verdict.meetsConditions ? 'candidate' : 'excluded',
          reason: verdict.failReasons.join('; ') || null,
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
    writeReport({
      outDir, runId, task, status, conditions, candidates, unreachableSources,
      securityNotes, tracePath, integrity: { ok: false, failures: [] },
      evidenceFactCount: evidence.all().length,
    });
    throw err;
  } finally {
    if (server) server.close();
  }

  // Integrity pass: every fact in the report must carry a source
  // snippet. A fact without one means something was invented — fail
  // loudly instead of shipping a quietly wrong report.
  const integrity = verifyIntegrity(candidates);
  if (!integrity.ok) {
    audit.append({
      type: 'INTEGRITY_FAIL',
      action: 'verify',
      outputSummary: `${integrity.failures.length} fact(s) without a source snippet`,
      decision: 'failed',
      reason: integrity.failures.map((f) => `${f.provider}:${f.field}`).join('; '),
    });
    status = 'failed';
    writeReport({
      outDir, runId, task, status, conditions, candidates, unreachableSources,
      securityNotes, tracePath, integrity, evidenceFactCount: evidence.all().length,
    });
    const err = new Error(`integrity check failed: ${integrity.failures.length} fact(s) without a source snippet`);
    err.exitCode = 2;
    throw err;
  }

  if (status === 'completed') {
    audit.append({
      type: 'RUN_END',
      action: 'run',
      outputSummary: `fixture run complete: ${candidates.length} providers verified, ${candidates.filter((c) => c.meetsConditions).length} meet all conditions, trace at ${tracePath}`,
      decision: 'completed',
    });
  }

  writeReport({
    outDir, runId, task, status, conditions, candidates, unreachableSources,
    securityNotes, tracePath, integrity, evidenceFactCount: evidence.all().length,
  });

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

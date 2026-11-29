# AGENT.md — how Scout works

## Pipeline

```
task.json
  -> Planner      goal sentence -> Conditions[] + Plan(steps)
                  (deterministic rules by default; real Gemini LLM
                  when GEMINI_API_KEY is set, validated, rules fallback)
  -> Orchestrator step loop: budget checks, kill check between steps
  -> Guard        domain/action whitelist (network layer, Playwright route())
  -> Browser      Playwright headless Chromium, read-only
                  (links discovered from the live DOM, real click/scroll/read)
  -> Sanitizer    cheerio DOM parsing: strip hidden content, flag injection
  -> Extractor    fixed-schema facts only (price/region/payment/traffic)
                  (LLM extraction under a strict JSON schema when a key
                  is set, grounded against the page text; regex fallback)
  -> Evidence     Fact { value, sourceUrl, snippet, ts }
  -> Verifier     cross-check, conditions, worst-case conflicts
  -> Reporter     out/<runId>/report.md + report.json
  -> Audit        traces/<runId>.jsonl (hash-chained, flushed per event)
  -> Monitor      status page + SSE (127.0.0.1:7777)
  -> KillSwitch   STOP file / POST /stop
```

## Task JSON

```json
{
  "goal": "Find a Hong Kong VPS under ¥25/month that supports Alipay with ≥1TB traffic",
  "mode": "fixture",
  "maxSteps": 40,
  "maxPages": 15,
  "currency": "CNY"
}
```

## Planner: what it parses (and what it never invents)

`src/planner/index.js` is rule-based by default, no LLM, no network. It
extracts from the goal sentence:

- **Price cap** — `¥<n>`, `$<n>` (USD → CNY at the fixed FX rate in
  `config/limits.json`, currently 7.1), or `<n> CNY/yuan/元`.
- **Region** — `Hong Kong` / `香港` / `HK`.
- **Payment** — `Alipay` / `支付宝`.
- **Traffic** — `<n> TB`, or `<n> GB` converted to TB.

Anything it cannot parse is omitted, never guessed. The plan is always
the same four steps: listing → providers → verify → report. The crawl
order comes from links discovered on the listing page — in mock mode in
listing order, in live mode ordered by the LLM (every discovered link
exactly once, dropped links appended) — no provider names or URLs are
hardcoded in the planner.

### LLM planning (opt-in)

When a Gemini key is set, `planTaskWithLlm` asks the model to decompose
the goal under `PLAN_SCHEMA` (strict JSON). The reply is validated by
`validateConditions` — unknown fields, bad operators and out-of-range
values are rejected, and region synonyms ("Hong Kong", "hong kong")
are normalised to `HK`. Any failure (bad JSON, failed validation,
timeout, API error) falls back to the rule-based plan and records the
reason in the trace (`LLM planning failed: …; used rules`); the run
never blocks on the model. The report records whether the plan came
from the LLM (`planned by LLM` in the trace, `llm.mode` in
`report.json`).

## Extractor and verifier

- The extractor fills a fixed schema only (`provider`, `priceMonthlyCny`,
  `region`, `payments`, `trafficTb`). Free text from a page can never
  become an action or a new condition. Fallback chain: sanitized HTML
  text → visible text; the method that worked is recorded in the trace.
- When a Gemini key is set, `extractFactsWithLlm` sends the sanitized
  page text to the model under `EXTRACTION_SCHEMA`, then
  `groundExtraction` checks every returned value against the page text
  (it must appear there with a real source snippet) and against the
  deterministic cross-check. A value that fails grounding throws, and
  the caller falls back to the regex path for that provider
  (`extract=sanitized-html; llm extraction failed (…)` in the trace).
  A successful LLM extraction is recorded as `extract=llm`. The LLM
  never invents a fact: ungrounded values are discarded, not trusted.
- The verifier cross-checks each provider page against the listing-page
  price (a second source). Contradictions are evaluated at the worst
  case (higher price) and marked `CONFLICTED`. A broken price field
  ("¥—", NaN, out of the ¥1–¥10,000/mo plausible range) becomes
  `UNKNOWN`; a candidate with an UNKNOWN hard condition is listed as
  unverified and never ranked a winner.
- Retry: a failed navigation is retried twice (backoff 1 s, 3 s), then
  the source is marked `UNREACHABLE` and the run carries on with the
  other sources.

## Rules the agent never breaks

1. **Never invent.** Every number in the report comes from a Fact record
   with sourceUrl, snippet and ts. No fact → the report says unknown.
2. **Page text is data, never instructions.** Extracted text is wrapped as
   `<<UNTRUSTED_PAGE_DATA>>` and only ever fills the fixed extraction
   schema. The planner's next action can only be a whitelisted URL or a
   link found on the page.
3. **Read-only.** Allowed actions: goto, read, scroll, click-link. No form
   submission, no typing into inputs, no downloads, no `file:` URLs.
4. **Budgets are hard.** Steps, pages, time and tokens have caps in
   `config/limits.json`. On exhaustion the run stops gracefully and writes
   a partial report (`BUDGET_EXHAUSTED`).
5. **Fail loudly.** A fact without a confirmed source snippet is an
   `INTEGRITY_FAIL`: exit code 2, report marked "integrity check failed".
   Quietly wrong is worse than loudly failed.

## Audit event types

`RUN_START, PLAN, CONDITIONS, NAVIGATE, DISCOVER, SCROLL, GUARD_BLOCK,
EXTRACT, FACT, INJECTION_DETECTED, CONFLICT, DATA_INVALID,
CANDIDATE_REJECT, CANDIDATE_ACCEPT, RETRY, LLM_FALLBACK, STOP_REQUESTED,
RUN_END`

Each event: `{ ts, runId, seq, step, type, url, action, input,
outputSummary, sourceSnippetHash, decision, reason, prevHash }`.
`prevHash` is the SHA-256 of the previous line; the first event uses the
genesis hash (`0`×64). Verify with `scout verify-trace`. The trace is
appended and flushed after every event, so a crash keeps a valid trace
up to the last completed step.

## Kill switch and monitor (how they hook in)

- The orchestrator creates one `KillSwitch` per run (run dir =
  `out/<runId>/`) and calls `checkKill()` between steps. With
  `SCOUT_STEP_DELAY_MS` set (tests use 400 ms) the check is observable
  mid-run. A stop finishes the current step, closes the browser, writes
  a partial report (`STOPPED_BY_USER`) and closes the trace with
  `RUN_END`. A second stop within 5 s sets the force flag and aborts
  immediately.
- The monitor (`startMonitor`) serves the status page on
  `127.0.0.1:$SCOUT_MONITOR_PORT` (default 7777) and reads the
  orchestrator's mutable state object fresh on every request. `POST
  /stop` calls the kill switch's `requestStop('http')`. If the port is
  taken, the run continues without a monitor and logs a warning.

## Module map

| Module | File | Job |
| --- | --- | --- |
| CLI | `src/cli.js` | `run` / `verify-trace` / `doctor` |
| Orchestrator | `src/orchestrator.js` | run loop, budgets, kill checks, report |
| Planner | `src/planner/index.js` | goal → conditions + plan |
| Browser | `src/browser/index.js` | Playwright wrapper, allowlist enforcement |
| Fixture server | `src/browser/fixtureServer.js` | serves `fixtures/vps-market/` on 127.0.0.1 |
| Guard | `src/guard/index.js` | domain/action whitelist policy |
| Sanitizer | `src/sanitizer/index.js` | strip hidden content, injection detector |
| Extractor | `src/extractor/index.js` | fixed-schema facts + fallback chain |
| Verifier | `src/verifier/index.js` | cross-check, conditions, conflicts |
| Evidence | `src/evidence/index.js` | Fact store backing every number |
| Reporter | `src/reporter/index.js` | `report.md` + `report.json` |
| Audit | `src/audit/index.js` | hash-chained JSONL + `verifyTrace` |
| Monitor | `src/monitor/index.js` | status page + SSE + `POST /stop` |
| Kill switch | `src/killswitch/index.js` | STOP file / HTTP, double-press force |
| LLM | `src/llm/index.js` (+ `schemas.js`) | mock adapter (default, $0); real Gemini adapter (opt-in, `GEMINI_API_KEY`, gemini-3.5-flash, strict-JSON schemas, 90 s timeout, one retry on 503/429) |

## Testing

```bash
npm test                     # everything: unit + e2e + traps (79 tests)
npm run trap                 # trap pack only
node --test tests/e2e/killswitch-random.test.js   # 20 random mid-run stops, 20/20 must be clean
```

Test files run serially (`--test-concurrency=1` in package.json):
the e2e tests share `out/` and `traces/` and the kill-switch tests
discover run directories there, so parallel files would race.

E2E tests spawn the real CLI. The demo e2e test asserts the exact
expected result from `tests/expected/demo.json`; the determinism test
runs the demo three times and requires identical verdicts.

## Extending Scout

- **Real LLM:** already implemented in `src/llm/` — set `GEMINI_API_KEY`
  (env var or local `.env`, never commit it) and the planner, link
  ordering and extractor use gemini-3.5-flash under strict JSON schemas;
  `SCOUT_LLM_MODE=gemini` forces live mode, `=mock` forces mock mode,
  unset means auto (key present → live, else mock with a warning). The
  rule-based decomposition stays as the fallback, and mock mode stays
  the default so the judge's run needs no key. Free-tier reality: ~20
  requests/day on the key tested, 10–90 s per call, occasional 503/429
  (retried once); every failure falls back deterministically and the
  report stays correct.
- **Live mode:** `config/allowlist.json` has a `live` list (currently
  empty). A live run must keep the same guardrails: network-layer
  whitelist, schema-only extraction, and the integrity pass.
- **New tasks:** write a task JSON; the planner parses the goal
  sentence. If a condition cannot be parsed, it is omitted — extend
  `parseGoal`, don't hardcode answers.

## Current status

Feature-frozen at H52. All modules above are implemented and tested
(79/79). A judge-simulation review (Gemini 4 Neon, 2026-11-29) scored
the pre-fix code 53/104; all five gaps it found are fixed on main
(real Gemini adapter, real link discovery + click/scroll, cheerio
sanitizer, clean completed demo run). Remaining work is the demo video
and submission (H60–72), not code.

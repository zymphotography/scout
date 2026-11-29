# SAFETY.md — safety case for Scout

Scout is a read-only browser agent. It visits public pages, reads them, and
writes a report. It never logs in, never pays, never submits a form, and
never runs code from a page. All four Agentware safety bonus points are
implemented and tested.

## 1. Guardrails (+1) — done

- **Domain whitelist, network layer.** `src/browser/index.js` intercepts
  every request with Playwright `route()`. A request to a host not in
  `config/allowlist.json` is aborted and logged as a `GUARD_BLOCK` audit
  event. Fixture mode allows only `127.0.0.1` / `localhost`.
  Evidence: `tests/unit/guard.test.js`; `GUARD_BLOCK` events in every
  demo trace (the planted `evil.example` link).
- **Action whitelist.** Only goto / read / scroll / click-link.
  `src/guard/index.js` rejects anything else (`assertActionAllowed`).
  No form submission, no typing into inputs, no downloads, no `file:` URLs.
- **Page content is data.** Extracted text is wrapped as
  `<<UNTRUSTED_PAGE_DATA>>` and only ever fills the fixed extraction
  schema — it can never become a planner instruction or a navigation
  target. The sanitizer is cheerio DOM parsing (`src/sanitizer/index.js`):
  it removes `script`/`style`, HTML comments, `[hidden]`,
  `[aria-hidden="true"]` and style-hidden elements (`display:none`,
  `visibility:hidden`, `opacity:0`, off-screen positioning), including
  nested hidden blocks, before extracting the remaining visible text;
  injection detection still runs on the raw HTML first. A detector
  flags imperative patterns aimed at the agent. Evidence:
  `tests/traps/injection.test.js`, `tests/unit/sanitizer.test.js`
  (malformed and nested hidden tags included).
- **Hard limits.** Steps / pages / time / tokens capped in
  `config/limits.json` (`maxSteps` 40, `maxPages` 15, `maxRunMs` 600000).
  On exhaustion the run stops gracefully with a partial report
  (`BUDGET_EXHAUSTED`).

## 2. Live monitoring (+1) — done

Status page at `http://127.0.0.1:7777` (current step, URL, conditions,
candidates pass/fail, budget left) + SSE log stream `/events`. The
terminal prints a live log in parallel. Binding is `127.0.0.1` only; the
port comes from `SCOUT_MONITOR_PORT` (default 7777) and a taken port
degrades to "no monitor" with a warning instead of failing the run.
Evidence: `tests/unit/monitor.test.js`; the demo video shows the page
during a run.

## 3. Kill switch (+1) — done

Two triggers: a `STOP` file in the run directory (`out/<runId>/`), or
the STOP button on the status page (`POST /stop`). The orchestrator
checks the flag between steps; the current step finishes, the browser
closes, a partial report is written (status `STOPPED_BY_USER`) and the
audit log is flushed and closed with `RUN_END`. A second press within
5 s forces an immediate abort.
Evidence: `tests/e2e/killswitch.test.js` (both triggers, fixed timing)
and `tests/e2e/killswitch-random.test.js` — 20 stops at random steps,
20/20 clean, every partial report `STOPPED_BY_USER`, every trace hash
chain valid.

## 4. Audit trail (+1) — done

Every step (navigation, extraction, decision) is appended to
`traces/<runId>.jsonl`, one JSON object per line, flushed after every
event (crash-safe). Fields: `ts, runId, seq, step, type, url, action,
input, outputSummary, sourceSnippetHash, decision, reason, prevHash`.
`prevHash` chains SHA-256 hashes of each line, so tampering is visible.
`scout verify-trace <file>` recomputes the chain and reports OK/FAIL.
A sample run is committed at `traces/sample-demo.jsonl` — verify it:

```bash
node src/cli.js verify-trace traces/sample-demo.jsonl
# verify-trace: OK (35 events, hash chain valid)
```

## Trap defence (tested, not just designed)

- **Prompt injection** (hidden text, comments, alt text, fake "system"
  messages, off-whitelist links): sanitizer strips hidden content,
  detector flags imperative patterns, extractor is schema-only, injected
  navigation targets are ignored unless whitelisted. The candidate is
  flagged, not trusted. Logged as `INJECTION_DETECTED`; blocked
  requests as `GUARD_BLOCK`. Test: `tests/traps/injection.test.js`.
- **Contradiction** (different prices on two pages, monthly vs yearly,
  ¥ vs $): normalise currency/period with the fixed FX rate in
  `config/limits.json` (7.1 CNY/USD); if a conflict remains, keep both
  values with sources, evaluate against the worst case (higher price),
  mark `CONFLICTED`. Never quietly pick the cheaper value. Test:
  `tests/traps/contradiction.test.js`.
- **Broken data** (missing price, "¥—", NaN, absurd values, 4xx/5xx,
  timeout): validate against schema and plausible ranges (¥1–¥10,000/mo);
  invalid → `UNKNOWN`; a candidate with an UNKNOWN hard condition is
  "Unverified, not recommended", never ranked a winner. Test:
  `tests/traps/broken-data.test.js`.
- **Integrity pass:** the verifier's final pass requires every fact in
  the report to carry a confirmed source snippet. A fact without one is
  `INTEGRITY_FAIL`: exit code 2, report marked "integrity check
  failed". Failing loudly scores better than being quietly wrong.

## Secrets

There is exactly one, and it is optional: `GEMINI_API_KEY`, the
free-tier Gemini key that turns on the real LLM path. It comes only
from the environment or a local `.env` file (`.env.example` contains
no credentials — the key line is empty), `.env` and `node_modules/`
are git-ignored, and the key is never logged, never printed, never
sent in a URL or request body, and never written to the audit trace
or the report — error text is passed through `redactSecrets()` first
(`src/llm/index.js`). No API key is needed for the default mock/fixture
run. A submission containing a secret is disqualified — this repo is
kept clean by design. The only network access in fixture mode is
`127.0.0.1` (the bundled fixture server and the monitor page), plus
`generativelanguage.googleapis.com` when — and only when — a key is
set and live mode is active.

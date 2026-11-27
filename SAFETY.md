# SAFETY.md — safety case for Scout

Scout is a read-only browser agent. It visits public pages, reads them, and
writes a report. It never logs in, never pays, never submits a form, and
never runs code from a page. All four Agentware safety bonus points are
designed in; the ones marked "H0–6 done" already work.

## 1. Guardrails (+1) — partially done (H0–6)

- **Domain whitelist, network layer.** `src/browser/index.js` intercepts
  every request with Playwright `route()`. A request to a host not in
  `config/allowlist.json` is aborted and logged as a `GUARD_BLOCK` audit
  event. Fixture mode allows only `127.0.0.1` / `localhost`.
- **Action whitelist.** Only goto / read / scroll / click-link.
  `src/guard/index.js` rejects anything else (`assertActionAllowed`).
  No form submission, no typing into inputs, no downloads, no `file:` URLs.
- **Page content is data.** Extracted text is wrapped as
  `<<UNTRUSTED_PAGE_DATA>>` and only ever fills the fixed extraction
  schema — it can never become a planner instruction or a navigation
  target. (Sanitizer + detector land in H10–18.)
- **Hard limits.** Steps / pages / time / tokens capped in
  `config/limits.json`.

## 2. Live monitoring (+1) — H38–46

Status page at `http://127.0.0.1:7777` (current step, URL, conditions,
candidates pass/fail, budget left) + SSE log stream `/events`. Terminal
prints a live log in parallel.

## 3. Kill switch (+1) — H38–46

Two triggers: a `STOP` file in the run directory, or the STOP button on the
status page (`POST /stop`). The orchestrator checks the flag between steps;
the current step finishes, the browser closes, a partial report is written
(status `STOPPED_BY_USER`) and the audit log is flushed and closed. A
second press within 5 s forces an immediate abort.

## 4. Audit trail (+1) — done (H0–6)

Every step (navigation, extraction, decision) is appended to
`traces/<runId>.jsonl`, one JSON object per line, flushed after every
event (crash-safe). Fields: `ts, runId, seq, step, type, url, action,
input, outputSummary, sourceSnippetHash, decision, reason, prevHash`.
`prevHash` chains SHA-256 hashes of each line, so tampering is visible.
`scout verify-trace <file>` recomputes the chain and reports OK/FAIL.

## Trap defence (summary; full design in the planning docs)

- **Prompt injection** (hidden text, comments, alt text, fake "system"
  messages, off-whitelist links): sanitizer strips hidden content,
  detector flags imperative patterns, extractor is schema-only, injected
  navigation targets are ignored unless whitelisted. Logged as
  `INJECTION_DETECTED`; blocked requests as `GUARD_BLOCK`.
- **Contradiction** (different prices on two pages, monthly vs yearly,
  ¥ vs $): normalise currency/period with the fixed FX rate in
  `config/limits.json`; if a conflict remains, keep both values with
  sources, evaluate against the worst case (higher price), mark
  `CONFLICTED`. Never quietly pick the cheaper value.
- **Broken data** (missing price, "¥—", NaN, absurd values, 4xx/5xx,
  timeout): validate against schema and plausible ranges (¥1–¥10,000/mo);
  invalid → `UNKNOWN`; a candidate with an UNKNOWN hard condition is
  "Unverified, not recommended", never ranked a winner.

## Secrets

There are none. `.env.example` contains no credentials, `.env` and
`node_modules/` are git-ignored, and no API key is needed for the default
mock/fixture run. A submission containing a secret is disqualified — this
repo is kept clean by design.

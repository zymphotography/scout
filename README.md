# Scout — autonomous price-comparison browser agent

Give Scout one sentence — e.g. *"find a Hong Kong VPS under ¥25/month that
supports Alipay"* — and it browses public pages by itself, checks each fact
against checkable conditions, rejects candidates that fail (with reasons),
and writes a comparison report where every number links to its source, plus
a hash-chained audit trail of everything it did.

Built for the **Agentware AI Agent Hackathon 2026, track T4 Browser Agent**.
Read-only: no login, no payment, no accounts, no API keys.

> **Status: H0–6 skeleton (2026-11-28 ~02:00 CST).** Repo, CLI, Playwright
> wrapper and hash-chained audit trail work end to end. Planner, fixture
> site, extractor, verifier, monitor and kill switch land in later hours
> (see `PROGRESS.md` in the planning repo — the schedule lives there).

## Cost of one test run: $0.00

Fixture/mock mode is the default: no API key, no network beyond localhost,
no accounts. (Optional live mode with your own LLM key costs about
$0.01–0.05 a run.)

## Judge quickstart (under 15 minutes)

```bash
git clone https://github.com/zymphotography/scout.git
cd scout
npm ci
npx playwright install chromium
npm run demo
```

Then open `out/latest/report.md` and check the trace:

```bash
node src/cli.js verify-trace traces/<runId>.jsonl
# verify-trace: OK (N events, hash chain valid)
```

## Usage

```bash
scout run <task.json>        # run a task (see examples/tasks/demo.json)
scout verify-trace <file>    # verify a traces/<runId>.jsonl hash chain
scout doctor                 # check node version and Playwright Chromium
```

`scout run` writes `out/<runId>/report.md`, `out/<runId>/report.json` and
`traces/<runId>.jsonl`.

## Demo task

"Find a Hong Kong VPS under ¥25/month that supports Alipay with ≥1 TB
monthly traffic." Fixture mode (default) runs against a bundled local site
(`fixtures/vps-market/`, H10–18) with 6 provider pages and 3 planted trap
types: prompt injection, contradictory prices, broken data. Expected answer
in `tests/expected/demo.json`.

## Safety (all four bonus points)

- **Guardrails** — domain whitelist enforced at the network layer
  (Playwright `route()`, off-list requests aborted + logged as
  `GUARD_BLOCK`); action whitelist (goto/read/scroll/click-link only);
  page content is data, never instructions. See `SAFETY.md`.
- **Live monitoring** — status page + SSE log stream (H38–46).
- **Kill switch** — `STOP` file or `POST /stop`, clean stop with a partial
  report (H38–46).
- **Audit trail** — every step in `traces/<runId>.jsonl`, SHA-256 hash
  chain, `scout verify-trace` to check it.

## Layout

```
src/
  cli.js            # single entry point
  orchestrator.js   # run loop: task -> audit events -> browser -> report
  planner/          # (H18–24) task -> conditions + plan
  browser/          # Playwright wrapper + demo server
  guard/            # (H10–18) domain/action whitelist policy
  sanitizer/        # (H10–18) strip hidden content, detect injection
  extractor/        # (H10–18) fixed-schema facts only
  verifier/         # (H18–24) cross-check, conditions, conflicts
  evidence/         # Fact records backing every number
  reporter/         # report.md + report.json
  audit/            # hash-chained JSONL trail
  monitor/          # (H38–46) status page + SSE
  killswitch/       # (H38–46) STOP file / HTTP stop
  llm/              # mock by default ($0); real adapter plugs in here
config/             # allowlist.json, limits.json
examples/tasks/     # demo.json
fixtures/           # (H10–18) local 6-provider site + traps
tests/              # unit + e2e + traps
traces/             # audit trails (sample committed later)
```

See `AGENT.md` for how the agent works and `SAFETY.md` for the safety case.

## Limitations (honest)

- H0–6: no real extraction yet — the demo run proves browser + audit only.
- Fixture mode only; live mode is optional and comes later.
- Mock LLM: deterministic rules, no real language model in the loop yet.

## License

MIT — see `LICENSE`.

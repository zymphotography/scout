#!/usr/bin/env node
// Scout CLI — single entry point.
//   scout run <task.json>        run a task end to end
//   scout verify-trace <file>    verify a JSONL audit trace hash chain
//   scout doctor                 check node + Playwright Chromium
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { runTask } from './orchestrator.js';
import { verifyTrace } from './audit/index.js';

function usage() {
  console.log(`scout — autonomous price-comparison browser agent
Usage:
  scout run <task.json>        run a task (see examples/tasks/demo.json)
  scout verify-trace <file>    verify a traces/<runId>.jsonl hash chain
  scout doctor                 check node version and Playwright Chromium`);
}

async function doctor() {
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const nodeOk = nodeMajor >= 22;
  console.log(`node: ${process.version} ${nodeOk ? 'OK (>= 22)' : 'FAIL (need >= 22)'}`);
  let chromiumOk = false;
  let chromiumPath = '';
  try {
    chromiumPath = chromium.executablePath();
    chromiumOk = existsSync(chromiumPath);
  } catch (err) {
    console.log(`chromium: FAIL (${err.message})`);
  }
  console.log(`chromium: ${chromiumOk ? `OK (${chromiumPath})` : 'FAIL — run: npx playwright install chromium'}`);
  if (!nodeOk || !chromiumOk) process.exit(1);
  console.log('doctor: all checks passed');
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'run') {
    if (!arg) {
      console.error('scout run needs a task file, e.g. scout run examples/tasks/demo.json');
      process.exit(2);
    }
    const { runId, outDir, tracePath, status } = await runTask(arg);
    console.log(`run ${runId} — ${status}`);
    console.log(`report: ${outDir}/report.md`);
    console.log(`trace:  ${tracePath}`);
  } else if (cmd === 'verify-trace') {
    if (!arg) {
      console.error('scout verify-trace needs a trace file');
      process.exit(2);
    }
    const result = verifyTrace(arg);
    if (result.ok) {
      console.log(`verify-trace: OK (${result.events} events, hash chain valid)`);
    } else {
      console.error(`verify-trace: FAIL — ${result.error}`);
      process.exit(1);
    }
  } else if (cmd === 'doctor') {
    await doctor();
  } else {
    usage();
    process.exit(cmd ? 2 : 0);
  }
}

main().catch((err) => {
  console.error(`scout: ${err.message}`);
  process.exit(err.exitCode ?? 1);
});

// Live-path e2e: the full demo run with a stubbed LLM client (no
// network, no key). Proves the LLM path — planning, link ordering and
// extraction through the real model interface — produces the same
// correct demo result as mock mode, and that the trace records the
// LLM as the extraction method.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTask } from '../../src/orchestrator.js';
import { verifyTrace } from '../../src/audit/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const LLM_FACTS = {
  CloudPeak: { provider: 'CloudPeak', priceMonthlyCny: 19, pricesFound: [19], region: 'HK', payments: ['Alipay', 'WeChat Pay'], trafficTb: 2 },
  'LanTao Cloud': { provider: 'LanTao Cloud', priceMonthlyCny: 24, pricesFound: [24], region: 'HK', payments: ['Alipay'], trafficTb: 1 },
  SkyHigh: { provider: 'SkyHigh', priceMonthlyCny: 32, pricesFound: [32], region: 'HK', payments: ['Alipay', 'Credit Card'], trafficTb: 2 },
  RiverHost: { provider: 'RiverHost', priceMonthlyCny: 22, pricesFound: [22], region: 'HK', payments: ['WeChat Pay'], trafficTb: 2 },
  ContraHost: { provider: 'ContraHost', priceMonthlyCny: null, pricesFound: [19, 39], region: 'HK', payments: ['Alipay'], trafficTb: 2 },
  GhostNode: { provider: 'GhostNode', priceMonthlyCny: null, pricesFound: [], region: 'HK', payments: ['Alipay'], trafficTb: 1 },
};

// A faithful stub of the Gemini adapter: it answers each call type
// from the prompt it is given, like a real model would.
function stubLlm() {
  return {
    mode: 'gemini',
    model: 'stub-llm',
    complete: async (prompt) => {
      let json;
      if (prompt.includes('Decompose this shopping goal')) {
        json = {
          conditions: [
            { field: 'price_monthly_cny', op: '<=', value: '25', hardness: 'hard' },
            { field: 'region', op: '==', value: 'HK', hardness: 'hard' },
            { field: 'payment', op: 'includes', value: 'Alipay', hardness: 'hard' },
            { field: 'traffic_tb', op: '>=', value: '1', hardness: 'hard' },
          ],
        };
      } else if (prompt.includes('choosing which provider pages')) {
        const hrefs = [...prompt.matchAll(/https?:\/\/127\.0\.0\.1:\d+\/[a-z]+\.html/g)].map((m) => m[0]);
        json = { orderedHrefs: [...new Set(hrefs)] };
      } else if (prompt.includes('Extract the facts')) {
        const name = Object.keys(LLM_FACTS).find((n) => prompt.includes(`Provider: ${n}`));
        json = name ? LLM_FACTS[name] : null;
      } else {
        throw new Error(`stub LLM got an unexpected prompt: ${String(prompt).slice(0, 80)}`);
      }
      return { text: JSON.stringify(json), json, model: 'stub-llm', costUsd: 0 };
    },
  };
}

test('e2e live path: stubbed LLM run gives the same correct demo result', { timeout: 120_000 }, async () => {
  const savedPort = process.env.SCOUT_MONITOR_PORT;
  process.env.SCOUT_MONITOR_PORT = '17779';
  try {
    const { runId, status } = await runTask(join(ROOT, 'examples', 'tasks', 'demo.json'), {
      llm: stubLlm(),
    });
    assert.equal(status, 'completed');
    const report = JSON.parse(readFileSync(join(ROOT, 'out', runId, 'report.json'), 'utf8'));
    assert.equal(report.status, 'completed');
    assert.equal(report.llm.mode, 'gemini');
    assert.equal(report.candidates.length, 6);
    const winners = report.candidates.filter((c) => c.meetsConditions).map((c) => c.provider);
    assert.deepEqual(winners, ['CloudPeak', 'LanTao Cloud']);

    const tracePath = join(ROOT, 'traces', `${runId}.jsonl`);
    const verified = verifyTrace(tracePath);
    assert.equal(verified.ok, true, `trace hash chain must verify: ${verified.error ?? ''}`);
    const traceText = readFileSync(tracePath, 'utf8');
    // The LLM really did the extraction, and the run really clicked
    // links and scrolled.
    assert.match(traceText, /extract=llm/);
    assert.match(traceText, /"action":"click-link"/);
    assert.match(traceText, /"action":"scroll"/);
    assert.match(traceText, /planned by LLM/);
  } finally {
    if (savedPort === undefined) delete process.env.SCOUT_MONITOR_PORT;
    else process.env.SCOUT_MONITOR_PORT = savedPort;
  }
});

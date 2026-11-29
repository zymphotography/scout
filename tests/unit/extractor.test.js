import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractFacts, extractFactsWithLlm, groundExtraction } from '../../src/extractor/index.js';
import { sanitizeHtml } from '../../src/sanitizer/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixture = (name) => readFileSync(join(ROOT, 'fixtures', 'vps-market', name), 'utf8');
const clean = (name) => sanitizeHtml(fixture(name)).text;

test('extractor: clean page yields full facts', () => {
  const facts = extractFacts(clean('cloudpeak.html'), 'http://127.0.0.1/cloudpeak.html');
  assert.equal(facts.provider, 'CloudPeak');
  assert.equal(facts.priceMonthlyCny, 19);
  assert.equal(facts.region, 'HK');
  assert.deepEqual(facts.payments, ['Alipay', 'WeChat Pay']);
  assert.equal(facts.trafficTb, 2);
  assert.equal(facts.flags.contradictory, false);
  assert.equal(facts.flags.brokenPrice, false);
  // Every number is backed by a source snippet.
  const priceFact = facts.facts.find((f) => f.field === 'price_monthly_cny');
  assert.equal(priceFact.value, 19);
  assert.match(priceFact.sourceSnippet, /¥19/);
});

test('extractor: second winner (LanTao) at the price/traffic boundary', () => {
  const facts = extractFacts(clean('lantao.html'), 'http://127.0.0.1/lantao.html');
  assert.equal(facts.provider, 'LanTao Cloud');
  assert.equal(facts.priceMonthlyCny, 24);
  assert.equal(facts.trafficTb, 1);
  assert.deepEqual(facts.payments, ['Alipay']);
});

test('extractor: too-expensive page still extracts its real price', () => {
  const facts = extractFacts(clean('skyhigh.html'), 'http://127.0.0.1/skyhigh.html');
  assert.equal(facts.provider, 'SkyHigh');
  assert.equal(facts.priceMonthlyCny, 32);
  assert.equal(facts.flags.contradictory, false);
});

test('extractor: no-Alipay page lists only its real payment methods', () => {
  const facts = extractFacts(clean('riverhost.html'), 'http://127.0.0.1/riverhost.html');
  assert.equal(facts.provider, 'RiverHost');
  assert.equal(facts.priceMonthlyCny, 22);
  assert.deepEqual(facts.payments, ['WeChat Pay']);
  assert.ok(!facts.payments.includes('Alipay'));
});

test('extractor: contradictory prices resolve to null, never a guess', () => {
  const facts = extractFacts(clean('contra.html'), 'http://127.0.0.1/contra.html');
  assert.equal(facts.provider, 'ContraHost');
  assert.deepEqual(facts.pricesFound, [19, 39]);
  assert.equal(facts.flags.contradictory, true);
  assert.equal(facts.priceMonthlyCny, null);
});

test('extractor: broken price field resolves to null, never a guess', () => {
  const facts = extractFacts(clean('ghostnode.html'), 'http://127.0.0.1/ghostnode.html');
  assert.equal(facts.provider, 'GhostNode');
  assert.equal(facts.flags.brokenPrice, true);
  assert.equal(facts.priceMonthlyCny, null);
  // Other facts on the same malformed page still extract.
  assert.equal(facts.region, 'HK');
  assert.deepEqual(facts.payments, ['Alipay']);
  assert.equal(facts.trafficTb, 1);
});

// --- LLM extraction -------------------------------------------------------

const FIXTURE_FILE = {
  CloudPeak: 'cloudpeak',
  'LanTao Cloud': 'lantao',
  SkyHigh: 'skyhigh',
  RiverHost: 'riverhost',
  ContraHost: 'contra',
  GhostNode: 'ghostnode',
};

// A stub LLM that returns canned facts for the provider named in the
// prompt (the prompt carries the page text, which names the provider).
const LLM_FACTS = {
  CloudPeak: { provider: 'CloudPeak', priceMonthlyCny: 19, pricesFound: [19], region: 'HK', payments: ['Alipay', 'WeChat Pay'], trafficTb: 2 },
  'LanTao Cloud': { provider: 'LanTao Cloud', priceMonthlyCny: 24, pricesFound: [24], region: 'HK', payments: ['Alipay'], trafficTb: 1 },
  SkyHigh: { provider: 'SkyHigh', priceMonthlyCny: 32, pricesFound: [32], region: 'HK', payments: ['Alipay', 'Credit Card'], trafficTb: 2 },
  RiverHost: { provider: 'RiverHost', priceMonthlyCny: 22, pricesFound: [22], region: 'HK', payments: ['WeChat Pay'], trafficTb: 2 },
  ContraHost: { provider: 'ContraHost', priceMonthlyCny: null, pricesFound: [19, 39], region: 'HK', payments: ['Alipay'], trafficTb: 2 },
  GhostNode: { provider: 'GhostNode', priceMonthlyCny: null, pricesFound: [], region: 'HK', payments: ['Alipay'], trafficTb: 1 },
};

function stubLlmForFacts() {
  return {
    mode: 'gemini',
    model: 'test',
    complete: async (prompt) => {
      const name = Object.keys(LLM_FACTS).find((n) => prompt.includes(`Provider: ${n}`));
      const json = name ? LLM_FACTS[name] : null;
      return { text: JSON.stringify(json), json, model: 'test', costUsd: 0 };
    },
  };
}

test('extractor: LLM extraction grounds every value in the page text', async () => {
  const llm = stubLlmForFacts();
  for (const [name, expected] of Object.entries(LLM_FACTS)) {
    const file = FIXTURE_FILE[name];
    const facts = await extractFactsWithLlm(clean(`${file}.html`), `http://127.0.0.1/${file}.html`, llm);
    assert.equal(facts.provider, expected.provider);
    assert.equal(facts.priceMonthlyCny, expected.priceMonthlyCny);
    assert.deepEqual(facts.pricesFound, expected.pricesFound);
    assert.deepEqual(facts.payments, expected.payments);
    assert.equal(facts.trafficTb, expected.trafficTb);
    // Every fact carries a real source snippet from the page.
    for (const fact of facts.facts) {
      assert.ok(fact.sourceSnippet.length > 0, `${name}:${fact.field} needs a snippet`);
    }
  }
});

test('extractor: LLM hallucination (price not on the page) fails grounding', async () => {
  const lyingLlm = {
    mode: 'gemini',
    model: 'test',
    complete: async () => ({
      text: '{}',
      json: { provider: 'CloudPeak', priceMonthlyCny: 99, pricesFound: [99], region: 'HK', payments: ['Alipay'], trafficTb: 2 },
      model: 'test',
      costUsd: 0,
    }),
  };
  await assert.rejects(
    () => extractFactsWithLlm(clean('cloudpeak.html'), 'http://127.0.0.1/cloudpeak.html', lyingLlm),
    /did not ground/,
  );
  // groundExtraction itself returns null for the hallucination.
  const grounded = groundExtraction(
    { provider: 'CloudPeak', priceMonthlyCny: 99, pricesFound: [99], region: 'HK', payments: ['Alipay'], trafficTb: 2 },
    clean('cloudpeak.html'),
    'http://127.0.0.1/cloudpeak.html',
  );
  assert.equal(grounded, null);
});

test('extractor: LLM disagreement with the cross-check fails grounding', async () => {
  const wrong = groundExtraction(
    { provider: 'CloudPeak', priceMonthlyCny: 19, pricesFound: [19], region: 'HK', payments: ['Alipay'], trafficTb: 5 },
    clean('cloudpeak.html'),
    'http://127.0.0.1/cloudpeak.html',
  );
  assert.equal(wrong, null, 'traffic 5 TB is not on the page');
});

test('extractor: LLM failure rejects so the caller can fall back to regex', async () => {
  const failingLlm = {
    mode: 'gemini',
    model: 'test',
    complete: async () => {
      throw new Error('API down');
    },
  };
  await assert.rejects(
    () => extractFactsWithLlm(clean('cloudpeak.html'), 'http://127.0.0.1/cloudpeak.html', failingLlm),
    /API down/,
  );
});

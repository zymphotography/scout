import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractFacts } from '../../src/extractor/index.js';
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

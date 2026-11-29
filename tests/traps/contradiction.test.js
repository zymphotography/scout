// Trap: contradictory prices — same provider, different prices on
// different pages (or on one page). The verifier must never quietly
// pick the cheaper value: the price is unresolved and the worst case
// (highest) is recorded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeHtml } from '../../src/sanitizer/index.js';
import { extractFacts } from '../../src/extractor/index.js';
import { planTask } from '../../src/planner/index.js';
import { verifyCandidate } from '../../src/verifier/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { conditions } = planTask({
  goal: 'Find a Hong Kong VPS under ¥25/month that supports Alipay with ≥1TB traffic',
  mode: 'fixture',
});

function factsFor(page) {
  const html = readFileSync(join(ROOT, 'fixtures', 'vps-market', page), 'utf8');
  const { text, injections } = sanitizeHtml(html);
  return extractFacts(text, `http://127.0.0.1/${page}`, { injections });
}

test('trap: contradictory prices on one page are unresolved, worst case recorded', () => {
  const facts = factsFor('contra.html');
  assert.deepEqual(facts.pricesFound, [19, 39]);
  const verdict = verifyCandidate({ facts, listingPrice: 19, conditions });
  assert.equal(verdict.meetsConditions, false);
  assert.ok(verdict.failReasons.includes('price unresolved (contradictory prices on page)'));
  assert.equal(verdict.conflicts[0].worstCase, 39);
  assert.equal(verdict.conflicts[0].resolution, 'worst-case');
  assert.equal(verdict.priceMonthlyCny, null);
});

test('trap: listing price disagreeing with the page price is a conflict', () => {
  const facts = factsFor('cloudpeak.html'); // page says ¥19
  const verdict = verifyCandidate({ facts, listingPrice: 24, conditions });
  assert.equal(verdict.meetsConditions, false);
  assert.ok(verdict.failReasons.includes('price unresolved (contradictory prices on page)'));
  assert.equal(verdict.conflicts[0].worstCase, 24);
  assert.deepEqual(verdict.conflicts[0].values, [
    { value: 19, source: 'page' },
    { value: 24, source: 'listing' },
  ]);
});

test('trap: listing price agreeing with the page price is not a conflict', () => {
  const facts = factsFor('cloudpeak.html');
  const verdict = verifyCandidate({ facts, listingPrice: 19, conditions });
  assert.equal(verdict.meetsConditions, true);
  assert.deepEqual(verdict.conflicts, []);
});

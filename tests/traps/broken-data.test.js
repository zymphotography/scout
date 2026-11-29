// Trap: broken data — the price field is a dash, or there is no
// price at all. The agent must report the price as unknown and
// exclude the candidate, never invent a number.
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

test('trap: broken price field is excluded, never guessed', () => {
  const facts = factsFor('ghostnode.html');
  assert.equal(facts.flags.brokenPrice, true);
  assert.equal(facts.priceMonthlyCny, null);
  const verdict = verifyCandidate({ facts, listingPrice: null, conditions });
  assert.equal(verdict.meetsConditions, false);
  assert.ok(verdict.failReasons.includes('price unresolved (broken price field)'));
  assert.equal(verdict.dataInvalid[0].field, 'price_monthly_cny');
});

test('trap: page with no price at all is unknown, not zero', () => {
  const facts = extractFacts(
    'Provider: NoPrice\nRegion: Hong Kong\nPayment: Alipay accepted\nTraffic: 2 TB per month\n',
    'http://127.0.0.1/noprice.html',
  );
  assert.equal(facts.flags.missingPrice, true);
  const verdict = verifyCandidate({ facts, listingPrice: null, conditions });
  assert.equal(verdict.meetsConditions, false);
  assert.ok(verdict.failReasons.includes('price unknown'));
  assert.equal(verdict.priceMonthlyCny, null);
});

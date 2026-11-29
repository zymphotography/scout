import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractFacts } from '../../src/extractor/index.js';
import { sanitizeHtml } from '../../src/sanitizer/index.js';
import { parseGoal } from '../../src/planner/index.js';
import { verifyCandidate, verifyIntegrity } from '../../src/verifier/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEMO_GOAL = 'Find a Hong Kong VPS under ¥25/month that supports Alipay with ≥1TB traffic';

// Listing-page prices from fixtures/vps-market/index.html.
const LISTING_PRICES = {
  cloudpeak: 19,
  lantao: 24,
  skyhigh: 32,
  riverhost: 22,
  contra: 19,
  ghostnode: null,
};

function demoCandidates() {
  const conditions = parseGoal(DEMO_GOAL);
  return Object.entries(LISTING_PRICES).map(([page, listingPrice]) => {
    const raw = readFileSync(join(ROOT, 'fixtures', 'vps-market', `${page}.html`), 'utf8');
    const { text, injections } = sanitizeHtml(raw);
    const facts = extractFacts(text, `http://127.0.0.1/${page}.html`, { injections });
    return verifyCandidate({ facts, listingPrice, conditions });
  });
}

test('verifier: demo outcome — winners are CloudPeak and LanTao Cloud', () => {
  const candidates = demoCandidates();
  const winners = candidates.filter((c) => c.meetsConditions).map((c) => c.provider);
  assert.deepEqual(winners, ['CloudPeak', 'LanTao Cloud']);
  for (const winner of candidates.filter((c) => c.meetsConditions)) {
    assert.equal(winner.status, 'accepted');
    assert.deepEqual(winner.failReasons, []);
  }
});

test('verifier: demo outcome — the four exclusion reasons match exactly', () => {
  const candidates = demoCandidates();
  const excluded = Object.fromEntries(
    candidates.filter((c) => !c.meetsConditions).map((c) => [c.provider, c.failReasons[0]]),
  );
  assert.deepEqual(excluded, {
    SkyHigh: 'price ¥32/mo exceeds ¥25',
    RiverHost: 'does not accept Alipay',
    ContraHost: 'price unresolved (contradictory prices on page)',
    GhostNode: 'price unresolved (broken price field)',
  });
  for (const candidate of candidates.filter((c) => !c.meetsConditions)) {
    assert.equal(candidate.status, 'excluded');
  }
});

test('verifier: ContraHost conflict records worst-case ¥39', () => {
  const candidates = demoCandidates();
  const contra = candidates.find((c) => c.provider === 'ContraHost');
  assert.equal(contra.priceMonthlyCny, null);
  assert.equal(contra.worstCasePriceMonthlyCny, 39);
  assert.equal(contra.conflicts.length, 1);
  assert.equal(contra.conflicts[0].field, 'price_monthly_cny');
  assert.equal(contra.conflicts[0].resolution, 'worst-case');
  assert.equal(contra.conflicts[0].worstCase, 39);
  assert.deepEqual(
    contra.conflicts[0].values.map((v) => v.value).sort((a, b) => a - b),
    [19, 39],
  );
});

test('verifier: GhostNode broken price is a dataInvalid entry', () => {
  const candidates = demoCandidates();
  const ghost = candidates.find((c) => c.provider === 'GhostNode');
  assert.equal(ghost.priceMonthlyCny, null);
  assert.equal(ghost.dataInvalid.length, 1);
  assert.equal(ghost.dataInvalid[0].field, 'price_monthly_cny');
  assert.equal(ghost.dataInvalid[0].raw, '¥—');
});

test('verifier: verifyIntegrity fails a fact without a source snippet', () => {
  const bad = verifyIntegrity([
    {
      provider: 'NoSource',
      facts: [{ field: 'price_monthly_cny', value: 19, sourceSnippet: '' }],
    },
  ]);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.failures, [
    { provider: 'NoSource', field: 'price_monthly_cny', reason: 'missing source snippet' },
  ]);
});

test('verifier: verifyIntegrity passes the demo candidates', () => {
  const result = verifyIntegrity(demoCandidates());
  assert.deepEqual(result, { ok: true, failures: [] });
});

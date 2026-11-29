import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGoal, planTask, planTaskWithLlm, validateConditions } from '../../src/planner/index.js';

const DEMO_GOAL = 'Find a Hong Kong VPS under ¥25/month that supports Alipay with ≥1TB traffic';

const DEMO_CONDITIONS = [
  { field: 'price_monthly_cny', op: '<=', value: 25, hardness: 'hard', description: 'price_monthly_cny <= 25' },
  { field: 'region', op: '==', value: 'HK', hardness: 'hard', description: 'region == HK' },
  { field: 'payment', op: 'includes', value: 'Alipay', hardness: 'hard', description: 'payment includes Alipay' },
  { field: 'traffic_tb', op: '>=', value: 1, hardness: 'hard', description: 'traffic_tb >= 1' },
];

test('planner: demo goal parses to exactly the four conditions', () => {
  assert.deepEqual(parseGoal(DEMO_GOAL), DEMO_CONDITIONS);
});

test('planner: "$20" converts USD to CNY at fx 7.1', () => {
  const conditions = parseGoal('Find a Hong Kong VPS under $20/month that supports Alipay with ≥1TB traffic');
  const price = conditions.find((c) => c.field === 'price_monthly_cny');
  assert.deepEqual(price, {
    field: 'price_monthly_cny',
    op: '<=',
    value: 142,
    hardness: 'hard',
    description: 'price_monthly_cny <= 142',
  });
});

test('planner: goal with no traffic mention omits the traffic condition', () => {
  const conditions = parseGoal('Find a Hong Kong VPS under ¥25/month that supports Alipay');
  assert.equal(conditions.length, 3);
  assert.ok(!conditions.some((c) => c.field === 'traffic_tb'));
  assert.deepEqual(
    conditions.map((c) => c.field),
    ['price_monthly_cny', 'region', 'payment'],
  );
});

test('planner: planTask returns conditions plus the four steps', () => {
  const plan = planTask({ goal: DEMO_GOAL });
  assert.deepEqual(plan.conditions, DEMO_CONDITIONS);
  assert.deepEqual(plan.steps, [
    { action: 'goto', target: 'listing', purpose: 'collect provider links and listing prices' },
    { action: 'goto', target: 'provider', purpose: 'extract facts per provider page' },
    { action: 'verify', purpose: 'cross-check facts and evaluate conditions' },
    { action: 'report', purpose: 'write report.md and report.json' },
  ]);
});

// --- LLM planning -------------------------------------------------------

function stubLlm(json, { throws = null } = {}) {
  return {
    mode: 'gemini',
    model: 'test',
    complete: async () => {
      if (throws) throw new Error(throws);
      return { text: JSON.stringify(json), json, model: 'test', costUsd: 0 };
    },
  };
}

const LLM_CONDITIONS = {
  conditions: [
    { field: 'price_monthly_cny', op: '<=', value: '25', hardness: 'hard' },
    { field: 'region', op: '==', value: 'HK', hardness: 'hard' },
    { field: 'payment', op: 'includes', value: 'Alipay', hardness: 'hard' },
    { field: 'traffic_tb', op: '>=', value: '1', hardness: 'hard' },
  ],
};

test('planner: planTaskWithLlm uses validated LLM conditions', async () => {
  const plan = await planTaskWithLlm({ goal: DEMO_GOAL }, stubLlm(LLM_CONDITIONS));
  assert.equal(plan.llmUsed, true);
  assert.deepEqual(plan.conditions, DEMO_CONDITIONS);
});

test('planner: planTaskWithLlm falls back to rules on invalid LLM output', async () => {
  const bad = { conditions: [{ field: 'price_monthly_cny', op: '<=', value: 'banana', hardness: 'hard' }] };
  const plan = await planTaskWithLlm({ goal: DEMO_GOAL }, stubLlm(bad));
  assert.equal(plan.llmUsed, false);
  assert.ok(plan.fallbackReason);
  assert.deepEqual(plan.conditions, DEMO_CONDITIONS);
});

test('planner: planTaskWithLlm falls back to rules when the LLM throws', async () => {
  const plan = await planTaskWithLlm({ goal: DEMO_GOAL }, stubLlm(null, { throws: 'API down' }));
  assert.equal(plan.llmUsed, false);
  assert.match(plan.fallbackReason, /API down/);
  assert.deepEqual(plan.conditions, DEMO_CONDITIONS);
});

test('planner: validateConditions rejects unknown fields, bad ops and out-of-range values', () => {
  assert.equal(validateConditions([{ field: 'uptime', op: '>=', value: '99', hardness: 'hard' }]), null);
  assert.equal(validateConditions([{ field: 'region', op: '<=', value: 'HK', hardness: 'hard' }]), null);
  assert.equal(validateConditions([{ field: 'price_monthly_cny', op: '<=', value: '0', hardness: 'hard' }]), null);
  assert.equal(validateConditions([{ field: 'payment', op: 'includes', value: 'Bitcoin', hardness: 'hard' }]), null);
  assert.equal(validateConditions('not an array'), null);
  // The model often writes "Hong Kong" instead of "HK" — normalised.
  const hk = validateConditions([{ field: 'region', op: '==', value: 'Hong Kong', hardness: 'hard' }]);
  assert.equal(hk[0].value, 'HK');
  const hkLower = validateConditions([{ field: 'region', op: '==', value: 'hong kong', hardness: 'hard' }]);
  assert.equal(hkLower[0].value, 'HK');
  const ok = validateConditions([{ field: 'price_monthly_cny', op: '<=', value: '25', hardness: 'hard' }]);
  assert.deepEqual(ok, [DEMO_CONDITIONS[0]]);
});

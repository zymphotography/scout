// Planner (H18–24): rule-based goal decomposition + step plan.
//
// parseGoal turns a goal sentence into checkable Conditions — no LLM,
// no network, no guessing: any component that cannot be parsed from
// the text is omitted, never invented. planTask pairs the conditions
// with the fixed 4-step Scout plan (listing -> providers -> verify ->
// report). No fixture URLs or provider names are hardcoded here.
export function parseGoal(goal, { fxCnyPerUsd = 7.1 } = {}) {
  const text = String(goal ?? '');
  const conditions = [];

  // Price cap: ¥<n>, $<n> (USD -> CNY at fxCnyPerUsd), or <n> CNY/yuan/元.
  let price = null;
  const yenMatch = text.match(/¥\s*([\d]+(?:\.[\d]+)?)/);
  const usdMatch = !yenMatch && text.match(/\$\s*([\d]+(?:\.[\d]+)?)/);
  const cnyMatch = !yenMatch && !usdMatch && text.match(/([\d]+(?:\.[\d]+)?)\s*(?:CNY|yuan|元)/i);
  if (yenMatch) {
    price = Number(yenMatch[1]);
  } else if (usdMatch) {
    price = Math.round(Number(usdMatch[1]) * fxCnyPerUsd * 100) / 100;
  } else if (cnyMatch) {
    price = Number(cnyMatch[1]);
  }
  if (price !== null && !Number.isNaN(price)) {
    conditions.push({
      field: 'price_monthly_cny',
      op: '<=',
      value: price,
      hardness: 'hard',
      description: `price_monthly_cny <= ${price}`,
    });
  }

  // Region: Hong Kong / 香港 / standalone HK.
  if (/Hong Kong|香港/i.test(text) || /\bHK\b/.test(text)) {
    conditions.push({
      field: 'region',
      op: '==',
      value: 'HK',
      hardness: 'hard',
      description: 'region == HK',
    });
  }

  // Payment: Alipay / 支付宝.
  if (/Alipay|支付宝/i.test(text)) {
    conditions.push({
      field: 'payment',
      op: 'includes',
      value: 'Alipay',
      hardness: 'hard',
      description: 'payment includes Alipay',
    });
  }

  // Traffic: <n> TB, or <n> GB converted to TB (2 decimals).
  let traffic = null;
  const tbMatch = text.match(/([\d]+(?:\.[\d]+)?)\s*TB\b/i);
  const gbMatch = !tbMatch && text.match(/([\d]+(?:\.[\d]+)?)\s*GB\b/i);
  if (tbMatch) {
    traffic = Number(tbMatch[1]);
  } else if (gbMatch) {
    traffic = Math.round((Number(gbMatch[1]) / 1024) * 100) / 100;
  }
  if (traffic !== null && !Number.isNaN(traffic)) {
    conditions.push({
      field: 'traffic_tb',
      op: '>=',
      value: traffic,
      hardness: 'hard',
      description: `traffic_tb >= ${traffic}`,
    });
  }

  return conditions;
}

export function planTask(task, opts = {}) {
  const conditions = parseGoal(task.goal, opts);
  const steps = [
    { action: 'goto', target: 'listing', purpose: 'collect provider links and listing prices' },
    { action: 'goto', target: 'provider', purpose: 'extract facts per provider page' },
    { action: 'verify', purpose: 'cross-check facts and evaluate conditions' },
    { action: 'report', purpose: 'write report.md and report.json' },
  ];
  return { conditions, steps };
}

// --- LLM planning -------------------------------------------------------
// The LLM decomposes the same goal sentence into conditions. Every
// returned condition is validated against the known schema before it
// is trusted; anything invalid, or an LLM failure, falls back to the
// rule-based parseGoal above (which stays the fallback, never the
// other way round).

import { PLAN_SCHEMA } from '../llm/schemas.js';

const CONDITION_SPEC = {
  price_monthly_cny: { ops: ['<='], coerce: (v) => Number(v), valid: (v) => v >= 1 && v <= 100000 },
  // The prompt tells the model to answer "HK", but it often writes
  // "Hong Kong" instead — normalise both spellings to "HK".
  region: {
    ops: ['=='],
    coerce: (v) => {
      const s = String(v).trim().toLowerCase();
      return s === 'hong kong' || s === 'hk' ? 'HK' : String(v);
    },
    valid: (v) => v === 'HK',
  },
  payment: {
    ops: ['includes'],
    coerce: (v) => String(v),
    valid: (v) => ['Alipay', 'WeChat Pay', 'PayPal', 'Credit Card'].includes(v),
  },
  traffic_tb: { ops: ['>='], coerce: (v) => Number(v), valid: (v) => v > 0 && v <= 10000 },
};

export function validateConditions(raw) {
  if (!Array.isArray(raw)) return null;
  const conditions = [];
  for (const item of raw) {
    const spec = CONDITION_SPEC[item?.field];
    if (!spec || !spec.ops.includes(item?.op)) return null;
    const value = spec.coerce(item?.value);
    if (typeof value === 'number' && Number.isNaN(value)) return null;
    if (!spec.valid(value)) return null;
    const hardness = item?.hardness === 'soft' ? 'soft' : 'hard';
    conditions.push({
      field: item.field,
      op: item.op,
      value,
      hardness,
      description: `${item.field} ${item.op} ${value}`,
    });
  }
  return conditions;
}

const PLAN_PROMPT = (goal) => `Decompose this shopping goal into checkable conditions.
Goal: ${goal}
Rules:
- Use only these fields: price_monthly_cny (monthly price in CNY), region (only "HK" for Hong Kong), payment (one of Alipay, WeChat Pay, PayPal, Credit Card), traffic_tb (monthly traffic in TB).
- Operators: price_monthly_cny uses <=, region uses ==, payment uses includes, traffic_tb uses >=.
- value is always a string; numbers as plain digits, e.g. "25".
- hardness is "hard" unless the goal says "prefer" or "ideally".
- Only include a condition when the goal states it. Never invent one.
- Return only the JSON object with a "conditions" array.`;

export async function planTaskWithLlm(task, llm, opts = {}) {
  const fallback = { ...planTask(task, opts), llmUsed: false, fallbackReason: null };
  try {
    const res = await llm.complete(PLAN_PROMPT(task.goal), { responseSchema: PLAN_SCHEMA });
    const conditions = validateConditions(res?.json?.conditions);
    if (!conditions || conditions.length === 0) {
      return { ...fallback, fallbackReason: 'LLM returned no usable conditions' };
    }
    return { conditions, steps: fallback.steps, llmUsed: true, fallbackReason: null };
  } catch (err) {
    return { ...fallback, fallbackReason: String(err?.message ?? err) };
  }
}

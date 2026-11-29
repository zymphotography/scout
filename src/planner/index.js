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

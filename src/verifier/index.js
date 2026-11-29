// Verifier (H18–24): cross-check facts across pages, evaluate
// conditions, flag CONFLICT / DATA_INVALID / INTEGRITY_FAIL.
//
// verifyCandidate takes one provider's extractor output plus the
// listing-page price for that provider and the planner conditions.
// Rules, in order:
//   (a) contradictory prices (on-page flag, or >1 distinct observed
//       price across page + listing) -> price unresolved, worst-case
//       (max observed) recorded, priceMonthlyCny stays null;
//   (b) broken price field ("¥—") -> DATA_INVALID;
//   (c) missing price -> "price unknown";
//   (d) otherwise evaluate each condition generically.
// A candidate is 'accepted' only when failReasons is empty.
export function verifyCandidate({ facts, listingPrice = null, conditions = [] }) {
  const failReasons = [];
  const conflicts = [];
  const dataInvalid = [];
  let worstCasePriceMonthlyCny = null;
  let priceMonthlyCny = facts.priceMonthlyCny ?? null;
  const priceRule = 'price must be a number in ¥1–¥10,000/month';

  // (a) Collect price observations: page prices, then the listing price.
  const observations = [];
  const seenValues = new Set();
  const observe = (value, source) => {
    if (typeof value === 'number' && !Number.isNaN(value) && !seenValues.has(value)) {
      seenValues.add(value);
      observations.push({ value, source });
    }
  };
  for (const p of facts.pricesFound ?? []) observe(p, 'page');
  if (typeof listingPrice === 'number') observe(listingPrice, 'listing');
  const distinctObserved = observations.length;
  const contradictory = Boolean(facts.flags?.contradictory) || distinctObserved > 1;

  if (contradictory) {
    worstCasePriceMonthlyCny = Math.max(...observations.map((o) => o.value));
    priceMonthlyCny = null;
    failReasons.push('price unresolved (contradictory prices on page)');
    conflicts.push({
      field: 'price_monthly_cny',
      values: observations,
      resolution: 'worst-case',
      worstCase: worstCasePriceMonthlyCny,
    });
  } else if (facts.flags?.brokenPrice) {
    // (b) Broken price field.
    priceMonthlyCny = null;
    failReasons.push('price unresolved (broken price field)');
    dataInvalid.push({ field: 'price_monthly_cny', raw: '¥—', rule: priceRule });
  } else if (facts.flags?.missingPrice || priceMonthlyCny === null) {
    // (c) No price anywhere.
    priceMonthlyCny = null;
    failReasons.push('price unknown');
    dataInvalid.push({ field: 'price_monthly_cny', raw: null, rule: priceRule });
  } else {
    // (d) Evaluate each condition generically.
    for (const cond of conditions) {
      if (cond.field === 'price_monthly_cny' && cond.op === '<=') {
        if (priceMonthlyCny > cond.value) {
          failReasons.push(`price ¥${priceMonthlyCny}/mo exceeds ¥${cond.value}`);
        }
      } else if (cond.field === 'region' && cond.op === '==') {
        if (facts.region !== cond.value) {
          failReasons.push(cond.value === 'HK' ? 'region is not Hong Kong' : `region is not ${cond.value}`);
        }
      } else if (cond.field === 'payment' && cond.op === 'includes') {
        if (!(facts.payments ?? []).includes(cond.value)) {
          failReasons.push(`does not accept ${cond.value}`);
        }
      } else if (cond.field === 'traffic_tb' && cond.op === '>=') {
        if (facts.trafficTb === null || facts.trafficTb === undefined) {
          failReasons.push('traffic unknown');
        } else if (facts.trafficTb < cond.value) {
          failReasons.push(`traffic ${facts.trafficTb} TB below ${cond.value} TB`);
        }
      }
    }
  }

  const meetsConditions = failReasons.length === 0;
  return {
    provider: facts.provider,
    sourceUrl: facts.sourceUrl,
    priceMonthlyCny,
    pricesFound: facts.pricesFound ?? [],
    region: facts.region,
    payments: facts.payments ?? [],
    trafficTb: facts.trafficTb,
    facts: facts.facts ?? [],
    meetsConditions,
    failReasons,
    conflicts,
    dataInvalid,
    status: meetsConditions ? 'accepted' : 'excluded',
    worstCasePriceMonthlyCny,
  };
}

// Every Fact backing a number in the report must carry a non-empty
// source snippet, or the evidence chain is broken.
export function verifyIntegrity(candidates) {
  const failures = [];
  for (const candidate of candidates ?? []) {
    for (const fact of candidate.facts ?? []) {
      const snippet = fact.sourceSnippet;
      if (typeof snippet !== 'string' || snippet.trim() === '') {
        failures.push({
          provider: candidate.provider,
          field: fact.field,
          reason: 'missing source snippet',
        });
      }
    }
  }
  return { ok: failures.length === 0, failures };
}

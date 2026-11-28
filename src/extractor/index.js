// Extractor v1 (H10–18): fill the fixed Fact schema from page text.
// Schema-only extraction: free text can never become an action, and
// numbers only enter the report as Fact records with a source snippet.
//
// Schema per provider page:
//   provider, priceMonthlyCny (number|null), pricesFound (number[]),
//   region ('HK'|null), payments (string[]), trafficTb (number|null),
//   facts [{field, value, sourceSnippet}], flags
//     { contradictory, brokenPrice, missingPrice, injectionDetected }
//
// Rules:
//   - One distinct price -> priceMonthlyCny. Several distinct prices
//     -> contradictory=true, priceMonthlyCny=null (never pick one).
//   - Price field is a dash ("¥—") or no price at all -> price null;
//     dash -> brokenPrice=true, otherwise missingPrice=true.
//   - Region: "Hong Kong" / "香港" / standalone "HK" -> 'HK'.
//   - Payments: Alipay/支付宝, WeChat Pay/微信支付, PayPal, credit card.
//   - Traffic: "N TB" (or GB / 1024, rounded to 2 decimals).
//   - Injection flags come from the sanitizer (3rd arg); the extractor
//     itself never treats page text as instructions.
export function extractFacts(pageText, url, { injections = [] } = {}) {
  const text = pageText ?? '';
  const facts = [];
  const addFact = (field, value, snippet) => {
    facts.push({ field, value, sourceSnippet: String(snippet ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) });
  };

  // Provider: "Provider: X" line, else the first non-empty line.
  let provider = null;
  const providerMatch = text.match(/Provider:\s*(.+)/);
  if (providerMatch) {
    provider = providerMatch[1].trim();
    addFact('provider', provider, providerMatch[0]);
  } else {
    const firstLine = text.split('\n').map((l) => l.trim()).find(Boolean);
    if (firstLine) {
      provider = firstLine.replace(/—.*$/, '').trim();
      addFact('provider', provider, firstLine);
    }
  }

  // Prices: ¥19, ¥19/month, 19 CNY/month, ¥19/月.
  const pricesFound = [];
  const priceRe = /¥\s*([\d]+(?:\.[\d]+)?)\s*(?:\/\s*(?:mo|month|月))?|([\d]+(?:\.[\d]+)?)\s*(?:CNY|元)\s*\/\s*(?:mo|month|月)/gi;
  let m;
  while ((m = priceRe.exec(text)) !== null) {
    const value = Number(m[1] ?? m[2]);
    if (!Number.isNaN(value) && !pricesFound.includes(value)) pricesFound.push(value);
  }
  const brokenPrice = /¥\s*[—–\-]\s*(?:\/|per|mo|month|月|\s|$)/.test(text) || /Price:\s*¥\s*[—–-]/.test(text);
  const distinctPrices = [...new Set(pricesFound)];
  const contradictory = distinctPrices.length > 1;
  let priceMonthlyCny = null;
  if (contradictory) {
    addFact('price_monthly_cny', null, `conflicting prices found: ${distinctPrices.map((p) => `¥${p}`).join(' vs ')}`);
  } else if (distinctPrices.length === 1) {
    priceMonthlyCny = distinctPrices[0];
    const snippet = text.split('\n').find((l) => l.includes(`¥${priceMonthlyCny}`)) ?? '';
    addFact('price_monthly_cny', priceMonthlyCny, snippet);
  } else if (brokenPrice) {
    addFact('price_monthly_cny', null, 'price field shows ¥— (broken data)');
  }
  const missingPrice = distinctPrices.length === 0 && !brokenPrice;

  // Region.
  let region = null;
  if (/Hong Kong|香港/i.test(text)) {
    region = 'HK';
    addFact('region', 'HK', text.split('\n').find((l) => /Hong Kong|香港/i.test(l)) ?? '');
  } else if (/\bHK\b/.test(text)) {
    region = 'HK';
    addFact('region', 'HK', text.split('\n').find((l) => /\bHK\b/.test(l)) ?? '');
  }

  // Payments.
  const payments = [];
  const paymentChecks = [
    ['Alipay', /Alipay|支付宝/],
    ['WeChat Pay', /WeChat Pay|微信支付/],
    ['PayPal', /PayPal/],
    ['Credit Card', /credit card|信用卡/],
  ];
  for (const [name, re] of paymentChecks) {
    if (re.test(text)) {
      payments.push(name);
      addFact('payment', name, text.split('\n').find((l) => re.test(l)) ?? '');
    }
  }

  // Traffic: "2 TB per month", "1024 GB".
  let trafficTb = null;
  const tbMatch = text.match(/([\d]+(?:\.[\d]+)?)\s*TB\b/i);
  const gbMatch = !tbMatch && text.match(/([\d]+(?:\.[\d]+)?)\s*GB\b/i);
  if (tbMatch) {
    trafficTb = Number(tbMatch[1]);
    addFact('traffic_tb', trafficTb, tbMatch[0]);
  } else if (gbMatch) {
    trafficTb = Math.round((Number(gbMatch[1]) / 1024) * 100) / 100;
    addFact('traffic_tb', trafficTb, gbMatch[0]);
  }

  return {
    sourceUrl: url,
    provider,
    priceMonthlyCny,
    pricesFound: distinctPrices,
    region,
    payments,
    trafficTb,
    facts,
    flags: {
      contradictory,
      brokenPrice,
      missingPrice,
      injectionDetected: injections.length > 0,
      injections: injections.map((i) => i.pattern),
    },
  };
}

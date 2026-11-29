// Strict-JSON response schemas for the Gemini adapter (responseSchema).
// Kept in their own module so the planner and extractor can import them
// without a circular dependency on the LLM client.

export const PLAN_SCHEMA = {
  type: 'OBJECT',
  properties: {
    conditions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          field: {
            type: 'STRING',
            enum: ['price_monthly_cny', 'region', 'payment', 'traffic_tb'],
          },
          op: { type: 'STRING', enum: ['<=', '==', 'includes', '>='] },
          // Always a string; numbers as plain digits, e.g. "25".
          value: { type: 'STRING' },
          hardness: { type: 'STRING', enum: ['hard', 'soft'] },
        },
        required: ['field', 'op', 'value', 'hardness'],
      },
    },
  },
  required: ['conditions'],
};

export const EXTRACTION_SCHEMA = {
  type: 'OBJECT',
  properties: {
    provider: { type: 'STRING' },
    priceMonthlyCny: { type: 'NUMBER', nullable: true },
    pricesFound: { type: 'ARRAY', items: { type: 'NUMBER' } },
    region: { type: 'STRING', nullable: true, enum: ['HK'] },
    payments: { type: 'ARRAY', items: { type: 'STRING' } },
    trafficTb: { type: 'NUMBER', nullable: true },
  },
  required: ['provider', 'pricesFound', 'payments'],
};

export const LINK_CHOICE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    // Provider links in the order they should be visited, most
    // promising first. Every discovered link must appear exactly once.
    orderedHrefs: {
      type: 'ARRAY',
      items: { type: 'STRING' },
    },
  },
  required: ['orderedHrefs'],
};

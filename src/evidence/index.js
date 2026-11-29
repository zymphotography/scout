// Evidence store (H18–24): Fact records { field, value, sourceUrl,
// sourceSnippet, ts } backing every number in the report. add() stamps
// an ISO timestamp when the caller does not supply one.
export class EvidenceStore {
  constructor() {
    this.facts = [];
  }

  add(fact) {
    const stored = { ...fact, ts: fact.ts ?? new Date().toISOString() };
    this.facts.push(stored);
    return stored;
  }

  all() {
    return [...this.facts];
  }

  byProvider(provider) {
    return this.facts.filter((f) => f.provider === provider);
  }

  byField(field) {
    return this.facts.filter((f) => f.field === field);
  }

  toJSON() {
    return [...this.facts];
  }
}

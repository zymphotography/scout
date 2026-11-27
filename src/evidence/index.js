// TODO (H18–24): evidence store — Fact records { value, sourceUrl,
// snippet, ts } backing every number in the report.
export class EvidenceStore {
  constructor() {
    this.facts = [];
  }
  add(fact) {
    this.facts.push(fact);
  }
}

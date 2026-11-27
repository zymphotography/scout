// TODO (H18–24): LLM interface. Default mode is mock: deterministic
// rule-based planner + recorded responses, $0, no key needed.
// A real provider adapter plugs in here behind the same interface.
export function mockComplete(_prompt) {
  return { text: '', model: 'mock', costUsd: 0 };
}

// LLM interface (H18–24). Default mode is mock: deterministic,
// $0, no key needed, no network I/O. A real provider adapter plugs
// in behind the same interface; any non-mock mode refuses until one
// exists, rather than silently reading an API key from the env.
import { parseGoal } from '../planner/index.js';

const DEMO_GOAL = 'Find a Hong Kong VPS under ¥25/month that supports Alipay with ≥1TB traffic';
const NO_LIVE_LLM = 'mock: no live LLM configured; deterministic mock response';

export function mockComplete(prompt) {
  const text = String(prompt ?? '');
  if (/plan|decompose/i.test(text)) {
    // Recorded planning response: the demo goal's four conditions,
    // produced by the same rule-based planner the orchestrator uses.
    return { text: JSON.stringify(parseGoal(DEMO_GOAL)), model: 'mock', costUsd: 0 };
  }
  return { text: NO_LIVE_LLM, model: 'mock', costUsd: 0 };
}

export function complete(prompt, { mode = 'mock' } = {}) {
  if (mode === 'mock') return mockComplete(prompt);
  throw new Error('live LLM mode requires an API key; mock is the default');
}

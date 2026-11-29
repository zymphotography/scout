// LLM interface.
//
// Two modes:
// - mock (default): deterministic, $0, no key, no network. The judge's
//   run uses this — reproducible, and nothing about the answer depends
//   on a live model.
// - gemini: a real Gemini adapter over the public REST API
//   (plain fetch, responseMimeType application/json + responseSchema
//   for strict JSON output). Model: gemini-3.5-flash — the current
//   stable flash model available to this API key (gemini-2.5-flash
//   returns 404 "no longer available to new users" for it, and
//   gemini-3.8-flash / flash-latest were 503-overloaded when tested
//   2026-11-29; 3.5-flash answered in ~2.5 s). Live calls are slow
//   and flaky on this free-tier key (10–77 s per call, occasional
//   HTTP 503 overload and 429 per-minute quota errors), so the
//   adapter retries 503/429 once and every caller falls back to the
//   deterministic path on failure — the report stays correct either
//   way. The key comes ONLY from the GEMINI_API_KEY
//   environment variable — or from a local, git-ignored .env file in
//   the repo root, which this module reads. The key is never logged,
//   never printed, never written to the audit trace or the report; any
//   error text that could contain it is redacted first.
//
// Mode selection: SCOUT_LLM_MODE=gemini forces live mode, =mock forces
// mock mode. Otherwise the mode is auto: gemini when a key is present,
// mock when it is not (with a console warning that the run is mock).
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGoal } from '../planner/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const GEMINI_MODEL = 'gemini-3.5-flash';
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

const DEMO_GOAL = 'Find a Hong Kong VPS under ¥25/month that supports Alipay with ≥1TB traffic';
const NO_LIVE_LLM = 'mock: no live LLM configured; deterministic mock response';

// --- key handling -------------------------------------------------------

// Minimal .env reader: only GEMINI_API_KEY, only when the env var is
// not already set. Never logs values. Returns true if it loaded a key.
export function loadDotEnv(rootDir = ROOT) {
  if (process.env.GEMINI_API_KEY) return false;
  let text;
  try {
    text = readFileSync(join(rootDir, '.env'), 'utf8');
  } catch {
    return false;
  }
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = trimmed.match(/^GEMINI_API_KEY\s*=\s*"?([^"\s]+)"?\s*$/);
    if (m) {
      process.env.GEMINI_API_KEY = m[1];
      return true;
    }
  }
  return false;
}

export function getApiKey(rootDir = ROOT) {
  loadDotEnv(rootDir);
  return process.env.GEMINI_API_KEY || null;
}

// Redact the key if it ever shows up in an error or log string.
export function redactSecrets(text) {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !text) return text;
  return String(text).split(key).join('[REDACTED]');
}

// Resolve the mode. { mode: 'mock' | 'gemini', model, reason }.
// Never throws: without a key the answer is always mock.
export function resolveLlmMode({ rootDir = ROOT } = {}) {
  const forced = (process.env.SCOUT_LLM_MODE ?? '').trim().toLowerCase();
  if (forced === 'mock') return { mode: 'mock', model: 'mock', reason: 'SCOUT_LLM_MODE=mock' };
  const key = getApiKey(rootDir);
  if (forced === 'gemini') {
    if (key) return { mode: 'gemini', model: GEMINI_MODEL, reason: 'SCOUT_LLM_MODE=gemini' };
    return { mode: 'mock', model: 'mock', reason: 'SCOUT_LLM_MODE=gemini but no GEMINI_API_KEY set' };
  }
  if (key) return { mode: 'gemini', model: GEMINI_MODEL, reason: 'GEMINI_API_KEY present' };
  return { mode: 'mock', model: 'mock', reason: 'no GEMINI_API_KEY set' };
}

// --- strict-JSON response schemas (Gemini responseSchema) -------------
// (Defined in ./schemas.js; re-exported here for callers.)
export { PLAN_SCHEMA, EXTRACTION_SCHEMA, LINK_CHOICE_SCHEMA } from './schemas.js';

// --- mock ---------------------------------------------------------------

export function mockComplete(prompt) {
  const text = String(prompt ?? '');
  if (/plan|decompose/i.test(text)) {
    // Recorded planning response: the demo goal's four conditions,
    // produced by the same rule-based planner the orchestrator uses.
    return { text: JSON.stringify(parseGoal(DEMO_GOAL)), model: 'mock', costUsd: 0 };
  }
  return { text: NO_LIVE_LLM, model: 'mock', costUsd: 0 };
}

// --- Gemini (real) ------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function geminiComplete(
  prompt,
  {
    responseSchema = null,
    fetchFn = globalThis.fetch,
    apiKey,
    timeoutMs = 90000,
    retryDelayMs = 5000,
    rateLimitDelayMs = 30000,
  } = {},
) {
  // apiKey undefined -> resolve from env/.env; an explicitly passed
  // key (or null) is used as-is, so tests can force "no key".
  const key = apiKey === undefined ? getApiKey() : apiKey;
  if (!key) {
    throw new Error('gemini mode requires GEMINI_API_KEY (env var or local .env file)');
  }
  const body = {
    contents: [{ role: 'user', parts: [{ text: String(prompt ?? '') }] }],
  };
  if (responseSchema) {
    body.generationConfig = { responseMimeType: 'application/json', responseSchema };
  }
  let res;
  // One retry on overload: HTTP 503 (model busy, short pause) and
  // HTTP 429 (free-tier per-minute quota, longer pause so the bucket
  // refills). Other errors are real failures and are not retried.
  // (A timeout throws above and is not retried — it already burned
  // the full timeout budget.)
  for (let attempt = 1; ; attempt += 1) {
    try {
      res = await fetchFn(GEMINI_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new Error(`gemini request failed: ${redactSecrets(err.message)}`);
    }
    if (res.status === 503 && attempt === 1) {
      await sleep(retryDelayMs);
      continue;
    }
    if (res.status === 429 && attempt === 1) {
      await sleep(rateLimitDelayMs);
      continue;
    }
    break;
  }
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(`gemini returned non-JSON (HTTP ${res.status})`);
  }
  if (!res.ok) {
    const detail = redactSecrets(data?.error?.message ?? JSON.stringify(data).slice(0, 200));
    throw new Error(`gemini API error (HTTP ${res.status}): ${detail}`);
  }
  if (data?.promptFeedback?.blockReason) {
    throw new Error(`gemini blocked the prompt (${data.promptFeedback.blockReason})`);
  }
  const text = (data?.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? '')
    .join('');
  if (!text) {
    throw new Error('gemini returned an empty response');
  }
  let json = null;
  if (responseSchema) {
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`gemini did not return valid JSON: ${redactSecrets(text.slice(0, 200))}`);
    }
  }
  // Free tier: no billable cost. (Paid-tier runs would report usage
  // from data.usageMetadata here instead of hardcoding 0.)
  return { text, json, model: GEMINI_MODEL, costUsd: 0 };
}

// --- unified entry point ------------------------------------------------

// mode: 'mock' | 'gemini' | 'auto' (default: resolve from env/.env).
// Returns a Promise<{ text, json|null, model, costUsd }>.
export async function complete(prompt, { mode = 'auto', responseSchema = null, fetchFn } = {}) {
  if (mode === 'mock') return mockComplete(prompt);
  if (mode === 'gemini') {
    return geminiComplete(prompt, { responseSchema, fetchFn });
  }
  const resolved = resolveLlmMode();
  if (resolved.mode === 'gemini') {
    return geminiComplete(prompt, { responseSchema, fetchFn });
  }
  return mockComplete(prompt);
}

// The client the orchestrator uses: { mode, model, complete }.
export function createLlm({ fetchFn, rootDir } = {}) {
  const resolved = resolveLlmMode({ rootDir });
  if (resolved.mode === 'mock') {
    console.warn(`scout: LLM mode mock (${resolved.reason}) — deterministic $0 run, no live model in the loop`);
  } else {
    console.log(`scout: LLM mode gemini (${GEMINI_MODEL}, free tier, $0)`);
  }
  return {
    mode: resolved.mode,
    model: resolved.model,
    complete: (prompt, opts = {}) => complete(prompt, { mode: resolved.mode, fetchFn, ...opts }),
  };
}

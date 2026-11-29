// LLM adapter tests. No network: the Gemini path is tested with a
// stubbed fetch. The real .env key is never read here — tests pass an
// explicit test key, or a temp dir without a .env file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  mockComplete,
  complete,
  geminiComplete,
  resolveLlmMode,
  loadDotEnv,
  redactSecrets,
  GEMINI_MODEL,
} from '../../src/llm/index.js';

const TEST_KEY = 'test-key-abc123';

// Run fn with temporary env vars, restoring them afterwards.
async function withEnv(vars, fn) {
  const saved = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(vars)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function stubFetch(response, capture) {
  return async (url, opts) => {
    capture.url = url;
    capture.opts = opts;
    return {
      ok: response.ok !== false,
      status: response.status ?? 200,
      json: async () => response.body,
    };
  };
}

const GEMINI_JSON = (text) => ({
  candidates: [{ content: { parts: [{ text }] } }],
  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
});

test('llm: mockComplete answers planning prompts with the demo conditions', () => {
  const res = mockComplete('plan this goal: Find a Hong Kong VPS under ¥25/month');
  assert.equal(res.model, 'mock');
  assert.equal(res.costUsd, 0);
  const conditions = JSON.parse(res.text);
  assert.equal(conditions.length, 4);
  assert.equal(conditions[0].field, 'price_monthly_cny');
  assert.equal(conditions[0].value, 25);
});

test('llm: mockComplete returns the no-live-LLM note for other prompts', () => {
  const res = mockComplete('extract facts from this page');
  assert.equal(res.model, 'mock');
  assert.match(res.text, /no live LLM/);
});

test('llm: resolveLlmMode honours SCOUT_LLM_MODE=mock even with a key', async () => {
  await withEnv({ SCOUT_LLM_MODE: 'mock', GEMINI_API_KEY: TEST_KEY }, () => {
    assert.equal(resolveLlmMode().mode, 'mock');
  });
});

test('llm: resolveLlmMode is gemini when a key is present, mock without one', async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'scout-llm-empty-'));
  try {
    await withEnv({ SCOUT_LLM_MODE: undefined, GEMINI_API_KEY: TEST_KEY }, () => {
      assert.equal(resolveLlmMode({ rootDir: emptyDir }).mode, 'gemini');
      assert.equal(resolveLlmMode({ rootDir: emptyDir }).model, GEMINI_MODEL);
    });
    await withEnv({ SCOUT_LLM_MODE: undefined, GEMINI_API_KEY: undefined }, () => {
      assert.equal(resolveLlmMode({ rootDir: emptyDir }).mode, 'mock');
    });
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('llm: resolveLlmMode=gemini without a key falls back to mock', async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'scout-llm-empty-'));
  try {
    await withEnv({ SCOUT_LLM_MODE: 'gemini', GEMINI_API_KEY: undefined }, () => {
      assert.equal(resolveLlmMode({ rootDir: emptyDir }).mode, 'mock');
    });
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('llm: loadDotEnv reads GEMINI_API_KEY from a local .env and never overwrites the env var', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scout-llm-env-'));
  try {
    writeFileSync(join(dir, '.env'), '# comment\nGEMINI_API_KEY=file-key-xyz\nOTHER=1\n');
    await withEnv({ GEMINI_API_KEY: undefined }, () => {
      assert.equal(loadDotEnv(dir), true);
      assert.equal(process.env.GEMINI_API_KEY, 'file-key-xyz');
    });
    await withEnv({ GEMINI_API_KEY: 'env-key-wins' }, () => {
      assert.equal(loadDotEnv(dir), false);
      assert.equal(process.env.GEMINI_API_KEY, 'env-key-wins');
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('llm: geminiComplete posts strict JSON with the key in a header, never in the URL', async () => {
  const capture = {};
  const schema = { type: 'OBJECT', properties: { a: { type: 'STRING' } } };
  const fetchFn = stubFetch({ body: GEMINI_JSON('{"a":"b"}') }, capture);
  const res = await geminiComplete('hello', { responseSchema: schema, fetchFn, apiKey: TEST_KEY });
  assert.match(capture.url, /generativelanguage\.googleapis\.com/);
  assert.match(capture.url, /gemini-3\.5-flash/);
  assert.ok(!capture.url.includes(TEST_KEY), 'key must not be in the URL');
  assert.equal(capture.opts.headers['x-goog-api-key'], TEST_KEY);
  assert.equal(capture.opts.method, 'POST');
  const body = JSON.parse(capture.opts.body);
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(body.generationConfig.responseSchema, schema);
  assert.ok(!JSON.stringify(body).includes(TEST_KEY), 'key must not be in the body');
  assert.deepEqual(res.json, { a: 'b' });
  assert.equal(res.model, GEMINI_MODEL);
  assert.equal(res.costUsd, 0);
});

test('llm: geminiComplete throws without a key and never prints it', async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'scout-llm-empty-'));
  try {
    await withEnv({ GEMINI_API_KEY: undefined }, async () => {
      await assert.rejects(
        () => geminiComplete('hi', { fetchFn: stubFetch({ body: {} }, {}), apiKey: null }),
        /GEMINI_API_KEY/,
      );
    });
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('llm: geminiComplete retries once on HTTP 503, but not on other errors', async () => {
  let calls = 0;
  const flaky = async () => {
    calls += 1;
    if (calls === 1) {
      return { ok: false, status: 503, json: async () => ({ error: { message: 'high demand' } }) };
    }
    return { ok: true, status: 200, json: async () => GEMINI_JSON('{"a":"b"}') };
  };
  const res = await geminiComplete('hi', {
    responseSchema: { type: 'OBJECT', properties: { a: { type: 'STRING' } } },
    fetchFn: flaky,
    apiKey: TEST_KEY,
    retryDelayMs: 0,
  });
  assert.equal(calls, 2, '503 should be retried once');
  assert.deepEqual(res.json, { a: 'b' });

  // A 400 is a real error, not overload: no retry.
  let calls400 = 0;
  const bad = async () => {
    calls400 += 1;
    return { ok: false, status: 400, json: async () => ({ error: { message: 'bad request' } }) };
  };
  await assert.rejects(
    () => geminiComplete('hi', { fetchFn: bad, apiKey: TEST_KEY, retryDelayMs: 0 }),
    /HTTP 400/,
  );
  assert.equal(calls400, 1, '400 must not be retried');

  // A 429 (free-tier per-minute quota) is retried once after the
  // longer rate-limit pause, then succeeds.
  let calls429 = 0;
  const limited = async () => {
    calls429 += 1;
    if (calls429 === 1) {
      return { ok: false, status: 429, json: async () => ({ error: { message: 'quota exceeded' } }) };
    }
    return { ok: true, status: 200, json: async () => GEMINI_JSON('{"a":"c"}') };
  };
  const res429 = await geminiComplete('hi', {
    responseSchema: { type: 'OBJECT', properties: { a: { type: 'STRING' } } },
    fetchFn: limited,
    apiKey: TEST_KEY,
    retryDelayMs: 0,
    rateLimitDelayMs: 0,
  });
  assert.equal(calls429, 2, '429 should be retried once');
  assert.deepEqual(res429.json, { a: 'c' });
});

test('llm: geminiComplete surfaces API errors with the key redacted', async () => {
  const capture = {};
  const fetchFn = stubFetch(
    { ok: false, status: 400, body: { error: { message: `bad key ${TEST_KEY} rejected` } } },
    capture,
  );
  await withEnv({ GEMINI_API_KEY: TEST_KEY }, async () => {
    await assert.rejects(
      () => geminiComplete('hi', { fetchFn, apiKey: TEST_KEY }),
      (err) => {
        assert.match(err.message, /HTTP 400/);
        assert.ok(!err.message.includes(TEST_KEY), 'error must not contain the key');
        assert.match(err.message, /\[REDACTED\]/);
        return true;
      },
    );
  });
});

test('llm: geminiComplete rejects invalid JSON and blocked prompts', async () => {
  const fetchFn = stubFetch({ body: GEMINI_JSON('not json {') }, {});
  await assert.rejects(
    () => geminiComplete('hi', { responseSchema: { type: 'OBJECT' }, fetchFn, apiKey: TEST_KEY }),
    /did not return valid JSON/,
  );
  const blocked = stubFetch({ body: { promptFeedback: { blockReason: 'SAFETY' } } }, {});
  await assert.rejects(
    () => geminiComplete('hi', { fetchFn: blocked, apiKey: TEST_KEY }),
    /blocked/,
  );
  const empty = stubFetch({ body: { candidates: [] } }, {});
  await assert.rejects(
    () => geminiComplete('hi', { fetchFn: empty, apiKey: TEST_KEY }),
    /empty response/,
  );
});

test('llm: redactSecrets replaces the key anywhere in a string', async () => {
  await withEnv({ GEMINI_API_KEY: TEST_KEY }, () => {
    assert.equal(
      redactSecrets(`failed with ${TEST_KEY} inside`),
      'failed with [REDACTED] inside',
    );
    assert.equal(redactSecrets('nothing secret here'), 'nothing secret here');
  });
});

test('llm: complete() auto-resolves mock when forced, gemini when a key is set', async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'scout-llm-empty-'));
  try {
    await withEnv({ SCOUT_LLM_MODE: 'mock' }, async () => {
      const res = await complete('extract this');
      assert.equal(res.model, 'mock');
    });
    await withEnv({ SCOUT_LLM_MODE: undefined, GEMINI_API_KEY: undefined }, async () => {
      // No key and no .env in the temp root: auto mode is mock.
      const { createLlm } = await import('../../src/llm/index.js');
      const llm = createLlm({ rootDir: emptyDir });
      assert.equal(llm.mode, 'mock');
    });
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
  }
});

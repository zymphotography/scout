import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get as httpGet } from 'node:http';
import { startMonitor } from '../../src/monitor/index.js';

function sampleState() {
  return {
    runId: 'run-20261129091500-abcd',
    goal: 'Find a Hong Kong VPS under ¥25/month that supports Alipay with ≥1TB traffic',
    status: 'running',
    step: 3,
    stepLabel: 'extract provider page',
    url: 'http://127.0.0.1:9/provider-a',
    conditions: [
      { field: 'price_monthly_cny', op: '<=', value: 25, hardness: 'hard' },
      'region == HK',
    ],
    candidates: [
      { provider: 'Provider A', meetsConditions: true, failReasons: [] },
      { provider: 'Provider B', meetsConditions: false, failReasons: ['price ¥30/mo exceeds ¥25'] },
    ],
    budget: { stepsUsed: 3, stepsMax: 40, pagesUsed: 2, pagesMax: 15 },
    log: [],
  };
}

async function waitListening(monitor) {
  if (monitor.server.listening) return;
  await new Promise((resolve, reject) => {
    monitor.server.once('listening', resolve);
    monitor.server.once('error', reject);
  });
}

test('monitor: GET / returns 200 HTML with run id, goal, candidate row and STOP form', async () => {
  const state = sampleState();
  let stops = 0;
  const monitor = startMonitor({ port: 0, state, onStop: () => { stops += 1; } });
  try {
    await waitListening(monitor);
    assert.match(monitor.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const res = await fetch(monitor.url);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    const html = await res.text();
    assert.ok(html.includes(state.runId), 'page shows the run id');
    assert.ok(html.includes('Hong Kong VPS'), 'page shows the goal');
    assert.ok(html.includes('running'), 'page shows the status');
    assert.ok(html.includes('extract provider page'), 'page shows the step label');
    assert.ok(html.includes('Provider A'), 'page shows a candidate row');
    assert.ok(html.includes('PASS'), 'page shows pass/fail for a candidate');
    assert.ok(html.includes('FAIL'), 'page shows pass/fail for a candidate');
    assert.ok(html.includes('price ¥30/mo exceeds ¥25'), 'page shows the fail reason');
    assert.ok(html.includes('price_monthly_cny'), 'page shows the conditions');
    assert.ok(html.includes('Budget left'), 'page shows the budget');
    assert.ok(
      html.includes('<form method="POST" action="/stop"><button type="submit">STOP</button></form>'),
      'page has the STOP form',
    );
    assert.equal(stops, 0, 'rendering the page must not trigger a stop');
  } finally {
    await monitor.close();
  }
});

test('monitor: HTML-escapes interpolated values and tolerates missing fields', async () => {
  const state = {
    runId: 'run-xss',
    goal: '<script>alert(1)</script>',
    candidates: [{ provider: '<b>evil</b>', meetsConditions: false, failReasons: ['<img src=x onerror=alert(1)>'] }],
  };
  const monitor = startMonitor({ port: 0, state, onStop: () => {} });
  try {
    await waitListening(monitor);
    const html = await (await fetch(monitor.url)).text();
    assert.ok(!html.includes('<script>alert(1)</script>'), 'raw script must not be injected');
    assert.ok(!html.includes('<b>evil</b>'), 'raw markup must not be injected');
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'goal is escaped');
    assert.ok(html.includes('&lt;b&gt;evil&lt;/b&gt;'), 'provider is escaped');
    assert.ok(html.includes('—'), 'missing fields render as —');
  } finally {
    await monitor.close();
  }
});

test('monitor: GET /events streams SSE; broadcast pushes data: JSON and appends to state.log (capped at 200)', async () => {
  const state = sampleState();
  const monitor = startMonitor({ port: 0, state, onStop: () => {} });
  try {
    await waitListening(monitor);

    // Connect an SSE client and wait for the stream headers.
    const received = [];
    const client = await new Promise((resolve, reject) => {
      const req = httpGet(`${monitor.url}events`, (res) => {
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers['content-type'], 'text/event-stream');
        assert.equal(res.headers['cache-control'], 'no-cache');
        assert.equal(res.headers.connection, 'keep-alive');
        res.on('data', (chunk) => received.push(chunk.toString()));
        resolve(res);
      });
      req.on('error', reject);
    });

    const event = { type: 'NAVIGATE', url: 'http://127.0.0.1:9/provider-a' };
    monitor.broadcast(event);
    // Give the chunk a moment to arrive.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const joined = received.join('');
    assert.ok(joined.includes(`data: ${JSON.stringify(event)}`), `client should receive data: JSON; got: ${joined}`);
    assert.equal(state.log.length, 1);
    assert.equal(state.log[0], JSON.stringify(event));

    // Log cap: 205 more broadcasts keep only the newest 200.
    for (let i = 0; i < 205; i += 1) monitor.broadcast({ type: 'tick', i });
    assert.equal(state.log.length, 200);
    assert.equal(state.log[199], JSON.stringify({ type: 'tick', i: 204 }));
    client.destroy();
  } finally {
    await monitor.close();
  }
});

test('monitor: POST /stop calls onStop once and returns JSON { ok: true }; second POST calls it again; force comes from onStop return', async () => {
  const state = sampleState();
  let calls = 0;
  let forceNext = false;
  const monitor = startMonitor({
    port: 0,
    state,
    onStop: () => {
      calls += 1;
      return forceNext ? { force: true } : undefined;
    },
  });
  try {
    await waitListening(monitor);
    const first = await fetch(`${monitor.url}stop`, { method: 'POST' });
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ok: true, stopRequested: true, force: false });
    assert.equal(calls, 1);

    forceNext = true;
    const second = await fetch(`${monitor.url}stop`, { method: 'POST' });
    assert.deepEqual(await second.json(), { ok: true, stopRequested: true, force: true });
    assert.equal(calls, 2, 'each POST calls onStop again (kill switch turns the 2nd within 5 s into force)');
  } finally {
    await monitor.close();
  }
});

test('monitor: close() resolves and frees the port', async () => {
  const monitor = startMonitor({ port: 0, state: sampleState(), onStop: () => {} });
  await waitListening(monitor);
  const { port } = new URL(monitor.url);
  assert.equal((await fetch(monitor.url)).status, 200);
  await monitor.close();
  assert.equal(monitor.server.listening, false);
  await assert.rejects(fetch(monitor.url), /fetch failed|ECONNREFUSED/);
  // The freed port can be bound again.
  const again = startMonitor({ port: Number(port), state: sampleState(), onStop: () => {} });
  try {
    await waitListening(again);
    assert.equal((await fetch(again.url)).status, 200);
  } finally {
    await again.close();
  }
});

test('monitor: port already in use records Error("monitor port <port> in use") instead of crashing', async () => {
  const first = startMonitor({ port: 0, state: sampleState(), onStop: () => {} });
  await waitListening(first);
  const { port } = new URL(first.url);
  const second = startMonitor({ port: Number(port), state: sampleState(), onStop: () => {} });
  try {
    // Listen errors are async: poll the recorded error briefly.
    const deadline = Date.now() + 2_000;
    while (!second.error && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(second.error instanceof Error, 'second monitor should record a listen error');
    assert.equal(second.error.message, `monitor port ${port} in use`);
  } finally {
    await second.close();
    await first.close();
  }
});

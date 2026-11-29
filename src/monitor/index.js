// Live monitor — HTTP status page + SSE log stream + POST /stop.
//
//   startMonitor({ port = 7777, state, onStop })
//     -> { server, url, broadcast(event), close() }
//
// `state` is a MUTABLE object owned by the orchestrator (it mutates it
// as the run progresses); the monitor reads it fresh on every request,
// so the page always shows the latest step, candidates and budget.
// Missing fields render as '—'.
//
// Routes:
//   GET  /        HTML status page (run id, goal, status, step + label,
//                  current URL, conditions, candidates table, budget
//                  left, STOP button as a POST form).
//   GET  /events Server-Sent Events stream; broadcast(event) pushes
//                  `data: <JSON>\n\n` to every connected client and
//                  appends a one-line string to state.log (capped at
//                  200 entries, oldest dropped).
//   POST /stop   Calls onStop() exactly once per request and responds
//                  JSON { ok: true, stopRequested: true, force }.
//                  force comes from the kill switch when onStop returns
//                  { force }; otherwise false. A second POST within 5 s
//                  calls onStop again and the kill switch turns it into
//                  a force stop.
//
// Binding: 127.0.0.1 only, never a public interface.
//
// Port-in-use: server.listen() reports EADDRINUSE asynchronously, so
// startMonitor cannot throw it synchronously. Instead the error is
// recorded on the returned object as `monitor.error` (an
// Error('monitor port <port> in use')) and also emitted on
// `monitor.server` ('error' event). The caller (orchestrator) should
// check `monitor.error` after start / listen for 'error' on the server
// and continue without a monitor if the port is taken.
import { createServer } from 'node:http';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function display(value) {
  return value === null || value === undefined || value === '' ? '—' : String(value);
}

function formatCondition(condition) {
  if (condition === null || condition === undefined) return '—';
  if (typeof condition === 'string') return condition;
  if (typeof condition === 'object') {
    const field = condition.field ?? condition.name ?? '';
    const op = condition.op ?? '';
    const value = condition.value ?? '';
    const hardness = condition.hardness ? ` (${condition.hardness})` : '';
    const text = [field, op, value].filter((part) => part !== '').join(' ');
    return text ? text + hardness : JSON.stringify(condition);
  }
  return String(condition);
}

function formatBudget(budget) {
  if (!budget || typeof budget !== 'object') return '—';
  const stepsLeft =
    typeof budget.stepsMax === 'number' && typeof budget.stepsUsed === 'number'
      ? budget.stepsMax - budget.stepsUsed
      : '—';
  const pagesLeft =
    typeof budget.pagesMax === 'number' && typeof budget.pagesUsed === 'number'
      ? budget.pagesMax - budget.pagesUsed
      : '—';
  const stepsUsed = typeof budget.stepsUsed === 'number' ? budget.stepsUsed : '—';
  const stepsMax = typeof budget.stepsMax === 'number' ? budget.stepsMax : '—';
  const pagesUsed = typeof budget.pagesUsed === 'number' ? budget.pagesUsed : '—';
  const pagesMax = typeof budget.pagesMax === 'number' ? budget.pagesMax : '—';
  return `steps ${stepsUsed}/${stepsMax} (left: ${stepsLeft}), pages ${pagesUsed}/${pagesMax} (left: ${pagesLeft})`;
}

function renderPage(state) {
  const s = state ?? {};
  const conditions = Array.isArray(s.conditions) ? s.conditions : [];
  const candidates = Array.isArray(s.candidates) ? s.candidates : [];
  const log = Array.isArray(s.log) ? s.log : [];
  const step = s.step ?? '—';
  const stepLabel = s.stepLabel ? ` — ${escapeHtml(display(s.stepLabel))}` : '';

  const conditionItems =
    conditions.length === 0
      ? '<li>—</li>'
      : conditions.map((c) => `<li>${escapeHtml(formatCondition(c))}</li>`).join('\n');

  const candidateRows =
    candidates.length === 0
      ? '<tr><td colspan="3">—</td></tr>'
      : candidates
          .map((c) => {
            const provider = c.provider ?? c.name ?? '?';
            const pass = c.meetsConditions ?? c.pass;
            const result = pass === true ? 'PASS' : pass === false ? 'FAIL' : '—';
            const reason =
              (Array.isArray(c.failReasons) ? c.failReasons.join('; ') : '') ||
              c.reason ||
              '—';
            return `<tr><td>${escapeHtml(provider)}</td><td>${escapeHtml(result)}</td><td>${escapeHtml(reason)}</td></tr>`;
          })
          .join('\n');

  const recentLog = log.slice(-20).map((line) => escapeHtml(line)).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Scout — ${escapeHtml(display(s.runId))}</title>
</head>
<body>
<h1>Scout — ${escapeHtml(display(s.runId))}</h1>
<p>Goal: ${escapeHtml(display(s.goal))}</p>
<p>Status: ${escapeHtml(display(s.status))}</p>
<p>Step: ${escapeHtml(display(step))}${stepLabel}</p>
<p>URL: ${escapeHtml(display(s.url))}</p>
<h2>Conditions</h2>
<ul>
${conditionItems}
</ul>
<h2>Candidates</h2>
<table>
<thead><tr><th>Provider</th><th>Result</th><th>Reason</th></tr></thead>
<tbody>
${candidateRows}
</tbody>
</table>
<p>Budget left: ${escapeHtml(formatBudget(s.budget))}</p>
<h2>Log</h2>
<pre>${recentLog}</pre>
<form method="POST" action="/stop"><button type="submit">STOP</button></form>
</body>
</html>
`;
}

export function startMonitor({ port = 7777, state = {}, onStop = () => undefined } = {}) {
  const monitorState = state ?? {};
  const clients = new Set();
  let listenError = null;

  const server = createServer(async (req, res) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      pathname = '/';
    }

    try {
      if (req.method === 'GET' && pathname === '/') {
        const html = renderPage(monitorState);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        // Flush headers immediately so the client knows the stream is open.
        if (typeof res.flushHeaders === 'function') res.flushHeaders();
        clients.add(res);
        const remove = () => clients.delete(res);
        req.on('close', remove);
        res.on('close', remove);
        return;
      }

      if (req.method === 'POST' && pathname === '/stop') {
        // Drain the request body (a form POST has one) before replying.
        req.resume();
        let force = false;
        try {
          const result = await onStop();
          if (result && typeof result === 'object' && 'force' in result) {
            force = Boolean(result.force);
          }
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, stopRequested: false, force: false, error: err?.message ?? String(err) }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, stopRequested: true, force }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      try {
        res.end(`monitor error: ${err?.message ?? String(err)}`);
      } catch {
        // Response already gone; nothing more to do.
      }
    }
  });

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      listenError = new Error(`monitor port ${port} in use`);
    } else {
      listenError = err;
    }
  });

  server.listen(port, '127.0.0.1');

  function broadcast(event) {
    const line = typeof event === 'string' ? event : JSON.stringify(event);
    if (!Array.isArray(monitorState.log)) monitorState.log = [];
    monitorState.log.push(line);
    while (monitorState.log.length > 200) monitorState.log.shift();
    const payload = `data: ${line}\n\n`;
    for (const client of [...clients]) {
      try {
        client.write(payload);
      } catch {
        clients.delete(client);
      }
    }
  }

  function close() {
    return new Promise((resolve) => {
      for (const client of [...clients]) {
        try {
          client.end();
        } catch {
          // Already closed; ignore.
        }
      }
      clients.clear();
      if (typeof server.closeAllConnections === 'function') {
        try {
          server.closeAllConnections();
        } catch {
          // Not critical; server.close() below still runs.
        }
      }
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });
  }

  const monitor = {
    server,
    // Getter: server.address() is only populated once listening, so
    // resolve the actual port lazily (this is what makes port 0 work).
    get url() {
      const address = server.address();
      const actualPort = address && typeof address === 'object' ? address.port : port;
      return `http://127.0.0.1:${actualPort}/`;
    },
    broadcast,
    close,
    // Set to Error('monitor port <port> in use') if listen fails with
    // EADDRINUSE (async — check after start, or listen for 'error' on
    // monitor.server). Null while the port is fine / not yet known.
    get error() {
      return listenError;
    },
  };
  return monitor;
}

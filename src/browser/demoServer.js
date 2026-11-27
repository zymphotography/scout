// Minimal built-in static page for the H0–6 smoke-test demo run.
// This is NOT the real fixture site (fixtures/vps-market/, H10–18) —
// just one tiny page served on 127.0.0.1 so the browser + audit path
// can be proven end to end without fetching any external site.
import http from 'node:http';

const PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Scout demo placeholder</title></head>
<body>
<h1>Scout demo placeholder page (H0–6 smoke test)</h1>
<p>Hong Kong VPS — ¥19/month — Alipay accepted — 2 TB traffic.</p>
<p>This page is a temporary stand-in. The real 6-provider fixture site
lands in H10–18 under fixtures/vps-market/.</p>
</body>
</html>
`;

export function startDemoServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PAGE);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}/` });
    });
  });
}

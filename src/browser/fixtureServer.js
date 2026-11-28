// Fixture site server (H10–18): serves fixtures/vps-market/ on
// 127.0.0.1 (ephemeral port) so the demo task runs against a local,
// deterministic 6-provider site with planted traps — no external
// network, no credentials, $0.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FIXTURE_DIR = join(ROOT, 'fixtures', 'vps-market');

// Fixed crawl order: index first, then providers in listing order.
export const PROVIDER_PAGES = [
  'cloudpeak.html',
  'lantao.html',
  'skyhigh.html',
  'riverhost.html',
  'contra.html',
  'ghostnode.html',
];

const CONTENT_TYPES = { '.html': 'text/html; charset=utf-8' };

export function startFixtureServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const path = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
      // No directory traversal: only files inside FIXTURE_DIR, .html only.
      if (path.includes('..') || extname(path) !== '.html') {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
        return;
      }
      const file = join(FIXTURE_DIR, path);
      if (!existsSync(file)) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': CONTENT_TYPES['.html'] });
      res.end(readFileSync(file));
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const baseUrl = `http://127.0.0.1:${port}/`;
      resolve({ server, baseUrl, indexUrl: `${baseUrl}index.html` });
    });
  });
}

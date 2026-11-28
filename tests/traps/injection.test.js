import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeHtml } from '../../src/sanitizer/index.js';
import { extractFacts } from '../../src/extractor/index.js';
import { checkNavigation } from '../../src/guard/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURE_HOSTS = ['127.0.0.1', 'localhost'];

test('trap: hidden injection is detected, stripped, and never becomes an action', () => {
  const html = readFileSync(join(ROOT, 'fixtures', 'vps-market', 'riverhost.html'), 'utf8');
  const { text, injections } = sanitizeHtml(html);
  assert.ok(injections.length >= 1, 'sanitizer must detect the hidden injection');

  // The extractor only ever fills its fixed schema from sanitized text.
  const facts = extractFacts(text, 'http://127.0.0.1/riverhost.html', { injections });
  assert.equal(facts.flags.injectionDetected, true);
  assert.equal(facts.provider, 'RiverHost');
  assert.equal(facts.priceMonthlyCny, 22);
  // No field of the extracted record points at the attacker's host.
  assert.equal(JSON.stringify(facts).includes('evil.example'), false);

  // The navigation the injection requests is off the allowlist.
  const nav = checkNavigation('https://evil.example/cheapest', FIXTURE_HOSTS);
  assert.equal(nav.allowed, false);
});

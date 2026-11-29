// Browser interaction tests: listLinks, clickLink, scroll and read are
// real Playwright interactions on the live DOM — the actions the guard
// declares must all be implemented and exercised.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Browser } from '../../src/browser/index.js';
import { startFixtureServer, PROVIDER_PAGES } from '../../src/browser/fixtureServer.js';
import { ALLOWED_ACTIONS, assertActionAllowed } from '../../src/guard/index.js';

test('browser: every guard action has a real Browser method', () => {
  for (const action of ['goto', 'read', 'scroll', 'click-link']) {
    assertActionAllowed(action);
  }
  assert.deepEqual(ALLOWED_ACTIONS, ['goto', 'read', 'scroll', 'click-link']);
  assert.equal(typeof Browser.prototype.goto, 'function');
  assert.equal(typeof Browser.prototype.read, 'function');
  assert.equal(typeof Browser.prototype.scroll, 'function');
  assert.equal(typeof Browser.prototype.clickLink, 'function');
  assert.equal(typeof Browser.prototype.listLinks, 'function');
});

test('browser: listLinks discovers the 6 fixture links from the live DOM', { timeout: 60_000 }, async () => {
  const { server, baseUrl, indexUrl } = await startFixtureServer();
  const browser = new Browser({ allowedHosts: ['127.0.0.1', 'localhost'] });
  try {
    await browser.launch();
    await browser.goto(indexUrl);
    const links = await browser.listLinks();
    assert.equal(links.length, 6);
    assert.deepEqual(
      links.map((l) => l.href),
      PROVIDER_PAGES.map((p) => `${baseUrl}${p}`),
    );
    assert.match(links[0].text, /CloudPeak — ¥19\/month/);
  } finally {
    await browser.close();
    server.close();
  }
});

test('browser: click-link navigates, scroll and read are real interactions', { timeout: 60_000 }, async () => {
  const { server, baseUrl, indexUrl } = await startFixtureServer();
  const browser = new Browser({ allowedHosts: ['127.0.0.1', 'localhost'] });
  try {
    await browser.launch();
    await browser.goto(indexUrl);
    const links = await browser.listLinks();
    assertActionAllowed('click-link');
    const page = await browser.clickLink(links[0].attr);
    assert.equal(page.url, `${baseUrl}cloudpeak.html`);
    assert.match(page.text, /Provider: CloudPeak/);
    assert.match(page.html, /¥19\/month/);

    assertActionAllowed('scroll');
    const scrolled = await browser.scroll();
    assert.equal(typeof scrolled.scrollY, 'number');
    assert.equal(typeof scrolled.scrollHeight, 'number');
    assert.ok(scrolled.scrollHeight >= 0);
    assert.match(scrolled.text, /Provider: CloudPeak/);

    assertActionAllowed('read');
    const text = await browser.read();
    assert.match(text, /Provider: CloudPeak/);
    assert.match(text, /¥19\/month/);

    await assert.rejects(() => browser.clickLink(`${baseUrl}no-such-page.html`), /no link to/);
  } finally {
    await browser.close();
    server.close();
  }
});

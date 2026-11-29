// Playwright wrapper: headless Chromium, read-only browsing.
// Domain whitelist is enforced at the network layer via page.route():
// any request to a host not on the allowlist is aborted and logged as a
// GUARD_BLOCK audit event. Page content is data, never instructions.
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

export function loadAllowlist(configPath) {
  return JSON.parse(readFileSync(configPath, 'utf8'));
}

export function isHostAllowed(url, allowedHosts) {
  try {
    return allowedHosts.includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

export class Browser {
  constructor({ audit = null, allowedHosts = [], timeoutMs = 15000 }) {
    this.audit = audit;
    this.allowedHosts = allowedHosts;
    this.timeoutMs = timeoutMs;
    this.browser = null;
    this.page = null;
  }

  async launch() {
    this.browser = await chromium.launch({ headless: true });
    const context = await this.browser.newContext();
    this.page = await context.newPage();
    await this.page.route('**/*', async (route) => {
      const url = route.request().url();
      if (isHostAllowed(url, this.allowedHosts)) {
        await route.continue();
      } else {
        this.audit?.append({
          type: 'GUARD_BLOCK',
          url,
          action: 'route',
          decision: 'blocked',
          reason: `host ${new URL(url).hostname} is not in the allowlist`,
        });
        await route.abort();
      }
    });
  }

  // Navigate and return { status, url, text } — visible text only.
  async goto(url) {
    const response = await this.page.goto(url, {
      timeout: this.timeoutMs,
      waitUntil: 'domcontentloaded',
    });
    const text = await this.page.evaluate(
      () => (document.body ? document.body.innerText : ''),
    );
    return { status: response ? response.status() : null, url: this.page.url(), text };
  }

  // Navigate and return { status, url, text, html } — visible text plus
  // raw HTML, so the sanitizer can inspect hidden content (scripts,
  // comments, display:none) that innerText never shows. The HTML is
  // data for the sanitizer/extractor only, never executed.
  async gotoWithHtml(url) {
    const response = await this.page.goto(url, {
      timeout: this.timeoutMs,
      waitUntil: 'domcontentloaded',
    });
    const text = await this.page.evaluate(
      () => (document.body ? document.body.innerText : ''),
    );
    const html = await this.page.content();
    return { status: response ? response.status() : null, url: this.page.url(), text, html };
  }

  // Discover links on the current page from the live DOM — no regex
  // over raw HTML. Returns [{ href, attr, text }] in document order:
  // href is resolved to an absolute URL, attr is the raw href
  // attribute (what clickLink matches on), text is the link label.
  async listLinks() {
    const links = await this.page.locator('a').all();
    const out = [];
    for (const link of links) {
      const href = await link.getAttribute('href');
      if (!href) continue;
      const text = (await link.innerText()).replace(/\s+/g, ' ').trim();
      let absolute;
      try {
        absolute = new URL(href, this.page.url()).href;
      } catch {
        continue;
      }
      out.push({ href: absolute, attr: href, text });
    }
    return out;
  }

  // Click a real link on the current page (action 'click-link') and
  // return { status, url, text, html } like gotoWithHtml. The caller
  // checks the guard first; this method only clicks anchors that are
  // actually on the page. `attr` is the link's raw href attribute as
  // returned by listLinks; Playwright's locator click handles the
  // navigation (an evaluate-based click can lose its execution
  // context mid-navigation).
  async clickLink(attr) {
    const selector = `a[href="${String(attr).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
    const locator = this.page.locator(selector);
    if ((await locator.count()) === 0) {
      throw new Error(`no link to ${attr} on this page`);
    }
    await locator.first().click({ timeout: this.timeoutMs });
    await this.page.waitForLoadState('domcontentloaded', { timeout: this.timeoutMs });
    const text = await this.page.evaluate(
      () => (document.body ? document.body.innerText : ''),
    );
    const html = await this.page.content();
    return { status: null, url: this.page.url(), text, html };
  }

  // Scroll to the bottom of the current page (action 'scroll').
  // Returns { scrollY, scrollHeight, text } — text re-read after the
  // scroll, so lazy content that only appears on scroll is seen.
  async scroll() {
    const { scrollY, scrollHeight } = await this.page.evaluate(() => {
      window.scrollTo(0, document.body ? document.body.scrollHeight : 0);
      return { scrollY: window.scrollY, scrollHeight: document.body ? document.body.scrollHeight : 0 };
    });
    const text = await this.page.evaluate(
      () => (document.body ? document.body.innerText : ''),
    );
    return { scrollY, scrollHeight, text };
  }

  // Re-read the visible text of the current page (action 'read').
  async read() {
    return this.page.evaluate(() => (document.body ? document.body.innerText : ''));
  }

  async close() {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
      this.page = null;
    }
  }
}

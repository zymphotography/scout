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

  async close() {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
      this.page = null;
    }
  }
}

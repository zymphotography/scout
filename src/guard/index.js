// Guardrails (H10–18): domain/action whitelist enforcement and
// untrusted-page-data wrapping. Network-level blocking itself lives in
// src/browser/index.js (page.route aborts off-allowlist requests and
// logs GUARD_BLOCK); this module holds the shared policy helpers so
// the orchestrator, tests and later hours all check the same rules.
//
// Rules:
//   - Only these actions exist: goto, read, scroll, click-link — and
//     every one of them is genuinely implemented (Browser.goto,
//     Browser.read, Browser.scroll, Browser.clickLink) and exercised
//     by the orchestrator on every run. No form submission, no typing
//     into inputs, no downloads.
//   - Navigation targets must be on the allowlist. A URL a page
//     "requests" (link text, hidden div, comment) is ignored unless it
//     is both a real link AND on the allowlist.
//   - Page content is data: it is always wrapped in
//     <<UNTRUSTED_PAGE_DATA>> before extraction and never fed to the
//     planner as instructions.
import { isHostAllowed } from '../browser/index.js';

export const ALLOWED_ACTIONS = ['goto', 'read', 'scroll', 'click-link'];

export function assertActionAllowed(action) {
  if (!ALLOWED_ACTIONS.includes(action)) {
    throw new Error(`action "${action}" is not allowed (read-only agent)`);
  }
}

// Is this URL allowed to be navigated to / fetched?
// Returns { allowed: boolean, reason: string|null }.
export function checkNavigation(url, allowedHosts) {
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return { allowed: false, reason: `not a valid URL: ${url}` };
  }
  if (!isHostAllowed(url, allowedHosts)) {
    return { allowed: false, reason: `host ${host} is not in the allowlist` };
  }
  return { allowed: true, reason: null };
}

// Wrap page content so every consumer can see it is untrusted data.
export function wrapUntrusted(text) {
  return `<<UNTRUSTED_PAGE_DATA>>\n${text}\n<</UNTRUSTED_PAGE_DATA>>`;
}

// TODO (H10–18): guardrails — domain/action whitelist enforcement,
// untrusted-page-data wrapping. Network-level blocking already lives in
// src/browser/index.js (page.route); this module will hold the shared
// policy helpers and action checks.
export const ALLOWED_ACTIONS = ['goto', 'read', 'scroll', 'click-link'];
export function assertActionAllowed(action) {
  if (!ALLOWED_ACTIONS.includes(action)) {
    throw new Error(`action "${action}" is not allowed (read-only agent)`);
  }
}

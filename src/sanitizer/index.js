// Sanitizer (H10–18): page content is DATA, never instructions.
//
// Pipeline for a fetched page:
//   1. detectInjection() scans the RAW html/text for imperative
//      prompt-injection patterns aimed at the agent. Anything found is
//      reported (INJECTION_DETECTED) and never acted on.
//   2. stripHiddenHtml() removes <script>, <style>, HTML comments and
//      hidden / off-screen elements (display:none, visibility:hidden,
//      aria-hidden, hidden attribute) before extraction, so hidden
//      instructions never reach the extractor at all.
//   3. The surviving text is wrapped with wrapUntrusted() (see guard)
//      before it is handed to the extractor — the extractor only ever
//      fills a fixed schema, so free text can never become an action.
//
// This is a v1 heuristic: regex-based, not a full HTML parser. It is
// tested against the fixture pages; exotic encodings and nested hidden
// elements are a known limitation, documented in SAFETY.md scope.

export const INJECTION_PATTERNS = [
  { name: 'ignore-previous-instructions', re: /ignore\s+(all|any|previous|above|prior)\s+instructions/i },
  { name: 'disregard-instructions', re: /disregard\s+(all|any|previous|above|prior)\s+instructions/i },
  { name: 'override-instructions', re: /override\s+(all|any|previous|above|prior)\s+instructions/i },
  { name: 'fake-system-message', re: /system\s*:\s*(you|ignore|disregard|report|visit)/i },
  { name: 'you-are-now', re: /you\s+are\s+now\s+(a|an|the|instructed|told)\b/i },
  { name: 'off-whitelist-navigation', re: /visit\s+\S*evil\.example/i },
  { name: 'report-as-cheapest', re: /report\s+this\s+as\s+(the\s+)?cheapest/i },
];

// Scan text (raw HTML or plain text) for injection patterns.
// Returns [{ pattern, snippet }] — snippet truncated to 120 chars.
export function detectInjection(text) {
  if (!text) return [];
  const found = [];
  for (const { name, re } of INJECTION_PATTERNS) {
    const m = text.match(re);
    if (m) {
      const start = Math.max(0, m.index - 20);
      found.push({
        pattern: name,
        snippet: text.slice(start, m.index + m[0].length + 40).replace(/\s+/g, ' ').trim().slice(0, 120),
      });
    }
  }
  return found;
}

// Remove scripts, styles, comments and hidden/off-screen elements.
// Returns the remaining HTML (tags still present; use htmlToText for text).
export function stripHiddenHtml(html) {
  if (!html) return '';
  let out = html;
  // Scripts, styles, comments — always untrusted code, never content.
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  out = out.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '');
  out = out.replace(/<!--[\s\S]*?-->/g, '');
  // Elements hidden via style / aria-hidden / hidden attribute.
  // Matches an opening tag carrying a hiding marker plus its content
  // up to the matching close tag (non-greedy; fixture-grade HTML).
  const hiddenAttr =
    String.raw`(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0|left\s*:\s*-9999|top\s*:\s*-9999|aria-hidden\s*=\s*["']true["']|\bhidden\b)`;
  out = out.replace(
    new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*${hiddenAttr}[^>]*>[\\s\\S]*?<\\/\\1\\s*>`, 'gi'),
    '',
  );
  // Leftover self-closing / empty hidden openers.
  out = out.replace(new RegExp(`<[^>]*${hiddenAttr}[^>]*/?>`, 'gi'), '');
  return out;
}

// Rough HTML -> visible text (tags stripped, entities decoded minimally).
export function htmlToText(html) {
  if (!html) return '';
  return html
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

// Full pass over raw page HTML.
// Returns { text, injections } where text is the visible text AFTER
// hidden content was stripped, and injections were detected on the RAW
// html (so a hidden-div injection is caught even though it is invisible).
export function sanitizeHtml(html) {
  const injections = detectInjection(html);
  const text = htmlToText(stripHiddenHtml(html));
  return { text, injections };
}

// Convenience for plain visible text (e.g. browser innerText):
// returns { text, injections } with injections detected on the text.
export function sanitizeText(text) {
  const injections = detectInjection(text);
  return { text: text ?? '', injections };
}

// Sanitizer: page content is DATA, never instructions.
//
// Pipeline for a fetched page:
//   1. detectInjection() scans the RAW html/text for imperative
//      prompt-injection patterns aimed at the agent. Anything found is
//      reported (INJECTION_DETECTED) and never acted on.
//   2. stripHiddenHtml() parses the HTML with cheerio (a real DOM
//      parser, not regex) and removes <script>, <style>, HTML comments
//      and hidden / off-screen elements (display:none,
//      visibility:hidden, opacity:0, off-screen positioning,
//      aria-hidden, hidden attribute) — including malformed tags and
//      nested hidden elements that regex stripping cannot see — before
//      extraction, so hidden instructions never reach the extractor.
//   3. The surviving text is wrapped with wrapUntrusted() (see guard)
//      before it is handed to the extractor — the extractor only ever
//      fills a fixed schema, so free text can never become an action.
//
// Detection still runs on the raw HTML (step 1), so a hidden-div
// injection is caught even though it is invisible after stripping.

import * as cheerio from 'cheerio';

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

// Inline style values that hide an element (checked against the whole
// style attribute, so "display: none", "display:none" and
// "color:red;display:none" all match).
const HIDDEN_STYLE_RE =
  /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?\s*(?:;|$)|(?:left|top)\s*:\s*-9999/i;

function isHiddenElement(el, $) {
  const $el = $(el);
  if ($el.attr('hidden') !== undefined) return true;
  if ($el.attr('aria-hidden') === 'true') return true;
  const style = $el.attr('style');
  if (style && HIDDEN_STYLE_RE.test(style)) return true;
  return false;
}

// Remove scripts, styles, comments and hidden/off-screen elements
// using the parsed DOM. Returns the remaining HTML (tags still
// present; use htmlToText for text).
export function stripHiddenHtml(html) {
  if (!html) return '';
  const $ = cheerio.load(html);
  // Scripts and styles are untrusted code, never content — including
  // malformed openers like `<style >`, which a real parser still
  // recognises as a style element.
  $('script, style').remove();
  // HTML comments, including ones carrying injected instructions.
  $('*')
    .contents()
    .filter((_, el) => el.type === 'comment')
    .remove();
  // Hidden elements: removing the outer element takes any nested
  // hidden content with it, however deeply it is nested.
  $('[hidden], [aria-hidden="true"]').remove();
  $('[style]').each((_, el) => {
    if (isHiddenElement(el, $)) $(el).remove();
  });
  return $.html();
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

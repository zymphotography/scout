// Reporter: writes out/<runId>/report.md + report.json.
// H0–6: placeholder content — real report fields arrive with the
// extractor/verifier in later hours. Files are real and complete.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function writeReport({ outDir, runId, task, status, page, tracePath }) {
  mkdirSync(outDir, { recursive: true });

  const report = {
    runId,
    goal: task.goal,
    mode: task.mode,
    currency: task.currency ?? 'CNY',
    status,
    page: page
      ? { url: page.url, status: page.status, textChars: page.text.length }
      : null,
    conditions: [
      { field: 'price_monthly_cny', op: '<=', value: 25, hardness: 'hard' },
      { field: 'region', op: '==', value: 'HK', hardness: 'hard' },
      { field: 'payment', op: 'includes', value: 'Alipay', hardness: 'hard' },
      { field: 'traffic_tb', op: '>=', value: 1, hardness: 'hard' },
    ],
    candidates: [],
    trace: tracePath,
    note: 'H0–6 skeleton run: browser + audit path proven; extraction, verification and ranking land in later hours.',
  };

  const md = [
    `# Scout report — ${runId}`,
    '',
    `- Goal: ${task.goal}`,
    `- Mode: ${task.mode}`,
    `- Status: ${status}`,
    '',
    '## Conditions',
    '',
    '- price_monthly_cny <= 25 (hard)',
    '- region == HK (hard)',
    '- payment includes Alipay (hard)',
    '- traffic_tb >= 1 (hard)',
    '',
    '## Result',
    '',
    page
      ? `Visited ${page.url} (HTTP ${page.status}), captured ${page.text.length} chars of visible text.`
      : 'No page visited.',
    '',
    'No candidates ranked yet — extractor/verifier arrive in H10–24.',
    '',
    `Audit trace: ${tracePath}`,
    '',
  ].join('\n');

  writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  writeFileSync(join(outDir, 'report.md'), md);
  return report;
}

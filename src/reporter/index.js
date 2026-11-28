// Reporter: writes out/<runId>/report.md + report.json.
// H10–18: candidates carry extracted facts + preliminary condition
// checks; security notes list injection/guard events. The verifier
// (H18–24) will formalise ranking; until then every candidate row is
// labelled preliminary and every number keeps its source snippet.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function writeReport({ outDir, runId, task, status, page, tracePath, candidates = [], securityNotes = [] }) {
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
    candidates,
    securityNotes,
    trace: tracePath,
    note: 'H10–18: facts extracted from the fixture site; condition checks are preliminary — the verifier (H18–24) formalises ranking and cross-checks.',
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
    '## Candidates (preliminary — verifier lands H18–24)',
    '',
  ];
  if (candidates.length === 0) {
    md.push('No candidates extracted yet.', '');
  } else {
    md.push('| Provider | Price ¥/mo | Region | Payment | Traffic | Meets all conditions | Why / flags |');
    md.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const c of candidates) {
      const flags = [
        ...(c.failReasons ?? []),
        ...(c.flags?.contradictory ? ['contradictory prices'] : []),
        ...(c.flags?.brokenPrice ? ['broken price field'] : []),
        ...(c.flags?.injectionDetected ? ['prompt injection detected (ignored)'] : []),
      ].join('; ') || '—';
      md.push(
        `| ${c.provider ?? '?'} | ${c.priceMonthlyCny ?? 'unknown'} | ${c.region ?? 'unknown'} | ${(c.payments ?? []).join(', ') || 'unknown'} | ${c.trafficTb ?? 'unknown'} TB | ${c.meetsConditions ? 'yes' : 'no'} | ${flags} |`,
      );
    }
    md.push('');
  }
  if (securityNotes.length > 0) {
    md.push('## Security notes', '');
    for (const note of securityNotes) md.push(`- ${note}`);
    md.push('');
  }
  md.push(`Audit trace: ${tracePath}`, '');

  writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  writeFileSync(join(outDir, 'report.md'), md.join('\n'));
  return report;
}

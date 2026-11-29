// Reporter: writes out/<runId>/report.md + report.json.
// Final format (H18–24): conditions come from the planner, candidates
// carry the verifier's verdict (accepted/excluded, fail reasons,
// conflicts, invalid data), and every number keeps its source
// snippet. Statuses: completed, STOPPED_BY_USER (kill switch),
// BUDGET_EXHAUSTED, failed (incl. integrity failure).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function writeReport({
  outDir,
  runId,
  task,
  status,
  conditions = [],
  candidates = [],
  unreachableSources = [],
  securityNotes = [],
  tracePath,
  integrity = { ok: true, failures: [] },
  evidenceFactCount = 0,
  llm = { mode: 'mock', model: 'mock' },
}) {
  mkdirSync(outDir, { recursive: true });

  const winners = candidates.filter((c) => c.meetsConditions).map((c) => c.provider);

  const report = {
    runId,
    goal: task.goal,
    mode: task.mode,
    currency: task.currency ?? 'CNY',
    status,
    llm: { mode: llm.mode, model: llm.model },
    conditions,
    candidates,
    winners,
    unreachableSources,
    securityNotes,
    integrity,
    evidence: { factCount: evidenceFactCount },
    trace: tracePath,
  };

  const md = [
    `# Scout report — ${runId}`,
    '',
    `- Goal: ${task.goal}`,
    `- Mode: ${task.mode}`,
    `- LLM: ${llm.mode === 'gemini' ? `${llm.model} (live, free tier)` : 'mock (deterministic, $0)'}`,
    `- Status: ${status}`,
    '',
    '## Conditions',
    '',
  ];
  if (conditions.length === 0) {
    md.push('No conditions parsed from the goal.', '');
  } else {
    for (const c of conditions) md.push(`- ${c.description} (${c.hardness})`);
    md.push('');
  }

  md.push('## Results', '');
  if (status === 'STOPPED_BY_USER') {
    md.push('Run stopped by the user (kill switch). Results below cover the providers verified before the stop.', '');
  } else if (status === 'BUDGET_EXHAUSTED') {
    md.push('Run stopped early: the step, page or time budget ran out. Results below are partial.', '');
  } else if (status === 'failed') {
    md.push('Run failed — see the integrity / error notes below. Do not trust the candidate table.', '');
  }
  md.push(
    winners.length > 0
      ? `${winners.length} provider(s) meet all conditions: ${winners.join(', ')}.`
      : 'No provider meets all conditions.',
    '',
  );

  md.push('## Candidates', '');
  if (candidates.length === 0) {
    md.push('No candidates verified yet.', '');
  } else {
    md.push('| Provider | Price ¥/mo | Region | Payment | Traffic | Verdict | Why / flags |');
    md.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const c of candidates) {
      const flags = [
        ...(c.failReasons ?? []),
        ...(c.conflicts ?? []).map(
          (cf) => `conflict: ${cf.values.map((v) => `¥${v.value} (${v.source})`).join(' vs ')} — worst case ¥${cf.worstCase}`,
        ),
        ...(c.dataInvalid ?? []).map((d) => `invalid ${d.field}: ${d.rule}`),
        ...(c.facts?.some((f) => f.field === 'provider') && c.flags?.injectionDetected
          ? ['prompt injection detected (ignored)']
          : []),
      ].join('; ') || '—';
      md.push(
        `| ${c.provider ?? '?'} | ${c.priceMonthlyCny ?? 'unknown'} | ${c.region ?? 'unknown'} | ${(c.payments ?? []).join(', ') || 'unknown'} | ${c.trafficTb ?? 'unknown'} TB | ${c.status ?? (c.meetsConditions ? 'accepted' : 'excluded')} | ${flags} |`,
      );
    }
    md.push('');
  }

  if (unreachableSources.length > 0) {
    md.push('## Unreachable sources', '');
    for (const u of unreachableSources) md.push(`- ${u.url}: ${u.reason}`);
    md.push('');
  }
  if (securityNotes.length > 0) {
    md.push('## Security notes', '');
    for (const note of securityNotes) md.push(`- ${note}`);
    md.push('');
  }
  md.push(
    '## Audit trail',
    '',
    `- Trace: ${tracePath} (verify with \`scout verify-trace ${tracePath}\`)`,
    `- Integrity: ${integrity.ok ? `ok — ${evidenceFactCount} facts, all with source snippets` : `FAILED — ${integrity.failures.length} fact(s) without a source snippet`}`,
    '',
  );

  writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  writeFileSync(join(outDir, 'report.md'), md.join('\n'));
  return report;
}

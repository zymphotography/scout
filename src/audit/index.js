// Audit trail: hash-chained JSONL event log.
// Every event is one JSON object per line in traces/<runId>.jsonl.
// The hash chain makes tampering visible: each event records prevHash,
// the SHA-256 of the previous line. `scout verify-trace` recomputes it.
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const GENESIS_HASH = '0'.repeat(64);

export function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export class AuditTrail {
  constructor({ tracePath, runId }) {
    this.tracePath = tracePath;
    this.runId = runId;
    this.seq = 0;
    this.prevHash = GENESIS_HASH;
    mkdirSync(dirname(tracePath), { recursive: true });
  }

  append(event) {
    const record = {
      ts: new Date().toISOString(),
      runId: this.runId,
      seq: this.seq,
      step: event.step ?? this.seq,
      type: event.type,
      url: event.url ?? null,
      action: event.action ?? null,
      input: event.input ?? null,
      outputSummary: event.outputSummary ?? null,
      sourceSnippetHash: event.sourceSnippetHash ?? null,
      decision: event.decision ?? null,
      reason: event.reason ?? null,
      prevHash: this.prevHash,
    };
    const line = JSON.stringify(record);
    // Flush after every event (appendFileSync) so a crash keeps a valid
    // trace up to the last completed step.
    appendFileSync(this.tracePath, line + '\n');
    this.prevHash = sha256(line);
    this.seq += 1;
    return record;
  }
}

// Recompute the hash chain of a trace file.
// Returns { ok, events, error } — ok is false on any broken link, bad
// sequence number, or malformed line.
export function verifyTrace(tracePath) {
  let raw;
  try {
    raw = readFileSync(tracePath, 'utf8');
  } catch (err) {
    return { ok: false, events: 0, error: `cannot read trace: ${err.message}` };
  }
  const lines = raw.split('\n').filter((l) => l.length > 0);
  if (lines.length === 0) {
    return { ok: false, events: 0, error: 'trace is empty' };
  }
  let expectedPrev = GENESIS_HASH;
  for (let i = 0; i < lines.length; i += 1) {
    let record;
    try {
      record = JSON.parse(lines[i]);
    } catch {
      return { ok: false, events: i, error: `line ${i + 1} is not valid JSON` };
    }
    if (record.seq !== i) {
      return { ok: false, events: i, error: `line ${i + 1}: seq ${record.seq}, expected ${i}` };
    }
    if (record.prevHash !== expectedPrev) {
      return { ok: false, events: i, error: `line ${i + 1}: prevHash mismatch (hash chain broken)` };
    }
    expectedPrev = sha256(lines[i]);
  }
  return { ok: true, events: lines.length, error: null };
}

// Kill switch — two triggers, one flag.
//
// Trigger 1: a file named STOP in the run directory (out/<runId>/).
//   The orchestrator (or a human) drops the file in; KillSwitch checks
//   for it on every isStopRequested() call, so no polling loop or
//   watcher is needed.
// Trigger 2: POST /stop on the monitor status page, which calls
//   requestStop('http') on the shared instance.
//
// Semantics (see PLAN, safety requirements):
// - First requestStop(): requested=true, requestedAt=now(), source stored.
// - A further requestStop() while requested and < 5000 ms after the
//   first forces an immediate abort (force=true). A second request
//   after >= 5000 ms is still a (graceful) stop request, not a force.
// - On stop the orchestrator finishes the current step, closes the
//   browser, writes a partial report (status STOPPED_BY_USER) and
//   flushes/closes the audit log. A force stop aborts immediately.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Back-compat helper: true iff join(runDir, 'STOP') exists.
// False for a missing/null/undefined runDir (and for any fs error).
export function isStopRequested(runDir) {
  if (!runDir) return false;
  try {
    return existsSync(join(runDir, 'STOP'));
  } catch {
    return false;
  }
}

export class KillSwitch {
  constructor({ runDir = null, now = () => Date.now() } = {}) {
    this.runDir = runDir ?? null;
    this._now = now;
    this._requested = false;
    this._force = false;
    this._source = null;
    this._requestedAt = null;
  }

  // source is 'file' | 'http' | 'test'.
  requestStop(source) {
    const t = this._now();
    if (!this._requested) {
      this._requested = true;
      this._requestedAt = t;
      this._source = source ?? null;
    } else if (t - this._requestedAt < 5000) {
      // Second stop within 5 s of the first: force an immediate abort.
      this._force = true;
    }
    // A second request >= 5 s after the first stays a graceful stop.
    return this.state;
  }

  // True if the flag is set OR a STOP file exists in runDir.
  // The file is checked on every call; a newly appeared file latches
  // the flag (source 'file') so state stays consistent afterwards.
  isStopRequested() {
    if (this._requested) return true;
    if (this.runDir && isStopRequested(this.runDir)) {
      this._requested = true;
      if (this._source === null) this._source = 'file';
      if (this._requestedAt === null) this._requestedAt = this._now();
      return true;
    }
    return false;
  }

  // True only when a second stop arrived within 5 s of the first.
  isForceStop() {
    return this._force;
  }

  get state() {
    return {
      requested: this._requested,
      force: this._force,
      source: this._source,
      requestedAt: this._requestedAt,
    };
  }
}

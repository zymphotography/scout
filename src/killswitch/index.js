// TODO (H38–46): kill switch — STOP file in the run dir and/or
// POST /stop; orchestrator checks the flag between steps, finishes the
// current step, closes the browser, writes a partial report
// (status STOPPED_BY_USER) and flushes/closes the audit log.
export function isStopRequested(_runDir) {
  return false;
}

import type { ManagedConnectionState } from '@happier-dev/connection-supervisor';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';

/** What a log says about a connection to the Home: why it is down and when it is tried again. */
export function describeConnectionState(state: ManagedConnectionState) {
  return {
    phase: state.phase,
    reason: state.reason,
    attempt: state.attempt,
    nextRetryAt: state.nextRetryAt,
    lastErrorMessage: state.lastErrorMessage ? redactBugReportSensitiveText(state.lastErrorMessage) : null,
  };
}

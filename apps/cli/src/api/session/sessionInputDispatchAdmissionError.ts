import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';

/** A protected input could not be admitted before any provider effect. */
export class SessionInputDispatchAdmissionError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  static requesterSettingsUnavailable(cause?: Error): SessionInputDispatchAdmissionError {
    return new SessionInputDispatchAdmissionError('held', { reason: REQUESTER_ADMITTED_FACTS_UNAVAILABLE, cause });
  }

  constructor(status: 'rejected' | 'held' | 'outcomeUnknown',
    options?: ErrorOptions & Readonly<{ reason?: typeof REQUESTER_ADMITTED_FACTS_UNAVAILABLE }>) {
    super('Session input is not currently admitted for provider dispatch', options);
    this.code = options?.reason ?? (status === 'rejected' ? 'session_input_rejected' : status === 'held' ? 'session_input_held' : 'session_input_admission_unavailable');
    this.retryable = status !== 'rejected';
  }
}

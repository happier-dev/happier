import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';

/** A protected input could not be admitted before any provider effect. */
export class SessionInputDispatchAdmissionError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly localId?: string;
  /** Set only while the Home can't be reached: the prompt loop keeps the input waiting instead of blocking it. */
  readonly status?: 'preparation_pending';

  /** The Home gave no answer. Nothing was refused, and nothing reached the Agent. */
  static homeUnreachable(cause?: unknown): SessionInputDispatchAdmissionError {
    return new SessionInputDispatchAdmissionError('outcomeUnknown', { status: 'preparation_pending', cause });
  }

  static requesterSettingsUnavailable(cause?: Error): SessionInputDispatchAdmissionError {
    return new SessionInputDispatchAdmissionError('held', { reason: REQUESTER_ADMITTED_FACTS_UNAVAILABLE, cause });
  }

  constructor(status: 'rejected' | 'held' | 'outcomeUnknown',
    options?: ErrorOptions & Readonly<{
      reason?: typeof REQUESTER_ADMITTED_FACTS_UNAVAILABLE;
      status?: 'preparation_pending';
      localId?: string;
    }>) {
    super('Session input is not currently admitted for provider dispatch', options);
    this.code = options?.reason ?? (status === 'rejected' ? 'session_input_rejected' : status === 'held' ? 'session_input_held' : 'session_input_admission_unavailable');
    this.retryable = status !== 'rejected';
    if (options?.status) this.status = options.status;
    if (options?.localId) this.localId = options.localId;
  }
}

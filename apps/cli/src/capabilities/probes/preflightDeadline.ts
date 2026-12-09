/**
 * The reason an Agent preflight's own deadline aborts with. A probe lifetime reads it to tell its
 * deadline (which may keep what the probe already observed) apart from a caller's cancellation or a
 * retired generation (which never do).
 */
export class AgentPreflightDeadlineError extends Error {
  constructor() {
    super('Agent preflight timed out');
    this.name = 'AgentPreflightDeadlineError';
  }
}

/** Whether `signal` ended at an Agent preflight deadline rather than by cancellation or retirement. */
export function isAgentPreflightDeadlineAbort(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true && signal.reason instanceof AgentPreflightDeadlineError;
}

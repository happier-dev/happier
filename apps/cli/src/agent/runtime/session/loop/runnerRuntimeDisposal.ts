import type { RunnerTerminationEvent } from '@/agent/runtime/lifecycle/runnerTerminationOutcome';
import type { RuntimeTurnDisposeReason } from '@happier-dev/agent-session-host/runtimeTurnOperations';

export function resolveRunnerRuntimeDisposalReason(
  event: RunnerTerminationEvent,
): RuntimeTurnDisposeReason {
  return event.kind === 'killSession' ? 'session_closed' : 'host_shutdown';
}

export async function abortAndDisposeRunnerRuntime(input: Readonly<{
  /** Runs first: input claimed but not yet dispatched is handed back before disposal can take time. */
  retireUndispatchedInput: () => void;
  /** A supported planned replacement can finish its Agent while settlement is still live. */
  beforeDisposal?: () => Promise<void>;
  abortActiveTurn: () => Promise<void>;
  disposeRuntime: (reason: RuntimeTurnDisposeReason) => Promise<void>;
  reason: RuntimeTurnDisposeReason;
}>): Promise<void> {
  input.retireUndispatchedInput();
  if (input.beforeDisposal) await input.beforeDisposal();
  // Native cancellation can wait for a terminal provider event forever. The
  // cancellation owner handles its diagnostics; retirement is best effort and
  // must not hold disposal or runner termination behind that acknowledgement.
  void Promise.resolve().then(() => input.abortActiveTurn()).catch(() => undefined);
  await Promise.resolve().then(() => input.disposeRuntime(input.reason));
}

export async function requestExplicitRunnerStop(input: Readonly<{
  retireUndispatchedInput: () => void;
  abortActiveTurn: () => Promise<void>;
  disposeRuntime: (reason: RuntimeTurnDisposeReason) => Promise<void>;
  requestTermination: (event: RunnerTerminationEvent) => void;
  stoppedByPerson?: boolean;
}>): Promise<void> {
  await abortAndDisposeRunnerRuntime({ ...input, reason: 'session_closed' });
  input.requestTermination({ kind: 'killSession', ...(input.stoppedByPerson ? { stoppedByPerson: true } : {}) });
}

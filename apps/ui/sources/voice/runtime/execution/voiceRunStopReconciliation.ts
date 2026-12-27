import { isExecutionRunTerminalStatus } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { sessionExecutionRunGet } from '@/sync/ops/sessionExecutionRuns';
import { readRpcErrorCode } from '@/sync/runtime/rpcErrors';
import type { VoiceAgentHandle } from '@/voice/agent/types';
import { isVoiceAgentNotFoundError } from '@/voice/agent/voiceAgentErrorGuards';

/** Execution custody retired locally without an acknowledgement of remote Stop. */
export class VoiceRunStopUnconfirmedError extends Error {
  readonly rpcErrorCode = 'target_unavailable';

  constructor(
    readonly rpcSessionId: string,
    readonly runId: string | null,
    cause: unknown,
  ) {
    super('Voice remote Stop is unconfirmed', { cause });
    this.name = 'VoiceRunStopUnconfirmedError';
  }
}

/** Asks the execution owner whether this exact Run was stopped by somebody, or ended or is gone. A refusal code alone never says so. */
export async function observeVoiceRunEnd(input: Readonly<{
  accountLifetime: ServerAccountScopeLifetime;
  rpcSessionId: string;
  runId: string | null;
  signal?: AbortSignal;
}>): Promise<'gone' | 'stopped' | 'unreachable'> {
  input.signal?.throwIfAborted();
  // Publisher presence (including active:false) cannot establish Run finality.
  // Only the execution owner's exact Run observation can release custody.
  if (!input.runId) return 'unreachable';

  const observed = await sessionExecutionRunGet(input.rpcSessionId, {
    runId: input.runId, includeStructured: false,
  }, { scope: input.accountLifetime.scope, signal: input.signal }).catch(() => null);
  input.signal?.throwIfAborted();
  if (observed && 'run' in observed && observed.run.runId === input.runId
    && isExecutionRunTerminalStatus(observed.run.status)) {
    return observed.run.status === 'cancelled' && observed.run.error?.code !== 'execution_run_idle_ended' ? 'stopped' : 'gone';
  }
  if (observed && 'errorCode' in observed && observed.errorCode === 'execution_run_not_found') return 'gone';
  return 'unreachable';
}

/** The Run behind this handle is gone, so its work goes to a new one. A Run somebody stopped, or any other refusal, stays refused. */
export async function isVoiceRunGone(error: unknown, handle: VoiceAgentHandle | null, signal?: AbortSignal): Promise<boolean> {
  if (isVoiceAgentNotFoundError(error)) return true;
  if (!handle || readRpcErrorCode(error) !== 'execution_run_not_allowed') return false;
  return await observeVoiceRunEnd({ accountLifetime: handle.accountLifetime, rpcSessionId: handle.rpcSessionId,
    runId: handle.voiceAgentId, signal: signal ?? handle.signal }) === 'gone';
}

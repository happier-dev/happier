import { isExecutionRunTerminalStatus } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { sessionExecutionRunGet } from '@/sync/ops/sessionExecutionRuns';
import { createRpcCallError, readRpcErrorCode } from '@/sync/runtime/rpcErrors';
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

/** Asks the execution owner whether this exact Run still runs, was stopped by somebody, or ended or is gone. Throws its refusal to answer. */
export async function readVoiceRunState(input: Readonly<{
  accountLifetime: ServerAccountScopeLifetime;
  rpcSessionId: string;
  runId: string;
  signal?: AbortSignal;
}>): Promise<'running' | 'gone' | 'stopped'> {
  const observed = await sessionExecutionRunGet(input.rpcSessionId, {
    runId: input.runId, includeStructured: false,
  }, { scope: input.accountLifetime.scope, signal: input.signal });
  input.signal?.throwIfAborted();
  if (!('run' in observed)) {
    if (observed.errorCode === 'execution_run_not_found') return 'gone';
    throw createRpcCallError(observed);
  }
  if (!isExecutionRunTerminalStatus(observed.run.status)) return 'running';
  return observed.run.status === 'cancelled' && observed.run.error?.code !== 'execution_run_idle_ended' ? 'stopped' : 'gone';
}

/** How this exact Run ended, for a caller that was refused. A refusal code alone never says so. */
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

  const state = await readVoiceRunState({ ...input, runId: input.runId }).catch(() => null);
  input.signal?.throwIfAborted();
  return state === 'gone' || state === 'stopped' ? state : 'unreachable';
}

/** The Run behind this handle is gone, so its work goes to a new one. A Run somebody stopped, or any other refusal, stays refused. */
export async function isVoiceRunGone(error: unknown, handle: VoiceAgentHandle | null, signal?: AbortSignal): Promise<boolean> {
  if (isVoiceAgentNotFoundError(error)) return true;
  const code = readRpcErrorCode(error);
  // The Home answers target_unavailable without passing the request on when the Session has no process.
  if (!handle || code !== 'execution_run_not_allowed' && code !== 'target_unavailable') return false;
  return await observeVoiceRunEnd({ accountLifetime: handle.accountLifetime, rpcSessionId: handle.rpcSessionId,
    runId: handle.voiceAgentId, signal: signal ?? handle.signal }) === 'gone';
}

import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { READ_ONLY_WORKSPACE_SHELL_COMMANDS } from '@/agent/permissions/workspaceWritePolicy';
import type { ExecutionRunIntentProfile, ExecutionRunProfileStartParams } from '@/agent/executionRuns/profiles/ExecutionRunIntentProfile';
import type { ExecutionRunState } from './executionRunTypes';
import { readScmAccountScope, runWithScmAccountScope, runWithoutScmAccountScope } from '@/scm/accountScope';
import { runWithScmComparisonOperations } from '@/scm/comparisons/comparisonOperations';
import { resolveExecutionRunRequesterAccountId } from './requesterScope';

export function withRunShellGuidance(prompt: string, permissionMode: string): string {
  if (permissionMode.trim().toLowerCase() === 'no_tools') return prompt;
  const mode = executionRunPermissionIntentV1(permissionMode);
  if (mode !== 'read-only' && mode !== 'plan') return prompt;
  return [
    `This Run is read-only. Of the shell commands that need approval, only these are allowed: ${READ_ONLY_WORKSPACE_SHELL_COMMANDS.join(', ')}.`,
    'Send them plainly, without scripts or redirections, and read files with your own reading tools.',
    prompt,
  ].filter(Boolean).join('\n\n');
}

export function buildExecutionRunProfileStartParams(run: ExecutionRunState): ExecutionRunProfileStartParams {
  return {
    ...(run.executionAuthorization ? { executionAuthorization: run.executionAuthorization } : {}),
    ...(run.scmComparisonOperations ? { scmComparisonOperations: run.scmComparisonOperations } : {}),
    ...(run.admittedAccountId !== undefined ? { admittedAccountId: run.admittedAccountId } : {}),
    ...(run.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: run.requesterWorkAttributionV1 } : {}),
    ...(run.workflowOriginSessionId ? { workflowOriginSessionId: run.workflowOriginSessionId } : {}),
    sessionId: run.sessionId,
    runId: run.runId,
    callId: run.callId,
    sidechainId: run.sidechainId,
    intent: run.intent,
    backendId: run.backendId,
    backendTarget: run.backendTarget,
    ...(run.launch?.modelId !== undefined ? { modelId: run.launch.modelId } : {}),
    ...(run.launch?.modelSelection ? { modelSelection: run.launch.modelSelection } : {}),
    ...(run.launch?.connectedServicesSelection !== undefined ? { connectedServices: run.launch.connectedServicesSelection } : {}),
    instructions: run.instructions,
    intentInput: run.intentInput,
    permissionMode: run.permissionMode,
    retentionPolicy: run.retentionPolicy,
    runClass: run.runClass,
    ioMode: run.ioMode,
    startedAtMs: run.startedAtMs,
  };
}

type ExecutionRunScmRequester = Pick<ExecutionRunProfileStartParams, 'admittedAccountId' | 'requesterWorkAttributionV1'>;

/** Starts and retained Runs use the same recorded requester for SCM evidence. */
export function readExecutionRunScmRequesterAccountId(run: ExecutionRunScmRequester | undefined): string | null | undefined {
  if (!run) return undefined;
  return run.admittedAccountId === undefined ? resolveExecutionRunRequesterAccountId(run) : run.admittedAccountId;
}

export function runWithScmExecutionRunAccountScope<T>(
  run: (ExecutionRunScmRequester & Pick<ExecutionRunProfileStartParams, 'scmComparisonOperations' | 'executionAuthorization'
    | 'workflowOriginSessionId'>) | undefined,
  effect: () => T,
): T {
  const originSessionId = run?.workflowOriginSessionId;
  const requester = readExecutionRunScmRequesterAccountId(run);
  const execute = () => run?.scmComparisonOperations ? runWithScmComparisonOperations(run.scmComparisonOperations, effect) : effect();
  if (requester === null && !originSessionId) return runWithoutScmAccountScope(execute);
  // A detached Workflow Run can read origin Session evidence only under its retained requester.
  const accountId = requester ?? (originSessionId ? undefined : readScmAccountScope());
  return accountId || originSessionId ? runWithScmAccountScope(accountId, execute, run?.executionAuthorization, originSessionId) : execute();
}

export function bindScmExecutionRunProfileAccountScope(profile: ExecutionRunIntentProfile): ExecutionRunIntentProfile {
  function bind<Params extends Readonly<{ start: ExecutionRunProfileStartParams }>, Result>(effect: (params: Params) => Result) {
    return (params: Params): Result => runWithScmExecutionRunAccountScope(params.start, () => effect(params));
  }
  return { ...profile,
    ...(profile.onStarted ? { onStarted: bind(profile.onStarted) } : {}),
    ...(profile.onBeforeRetainedInput ? { onBeforeRetainedInput: bind(profile.onBeforeRetainedInput) } : {}),
    ...(profile.onTurnComplete ? { onTurnComplete: bind(profile.onTurnComplete) } : {}),
    ...(profile.onTurnFailed ? { onTurnFailed: bind(profile.onTurnFailed) } : {}),
    ...(profile.onTerminal ? { onTerminal: bind(profile.onTerminal) } : {}),
  };
}

import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import {
  ActionExecuteResultSchema,
  projectActionExecuteFailure,
  type ActionApprovalRequestCreatedResult,
  type ActionExecuteResult,
} from '@happier-dev/protocol/actions/actionExecutionResult';

import { daemonPost, type DaemonControlRequestOptions } from '../controlHttp';
import type { SignedRootActionExecuteRequest } from './signedRootActionControl';

export async function requestDaemonSignedRootActionExecution(
  request: SignedRootActionExecuteRequest,
  options: DaemonControlRequestOptions & Readonly<{ authorityCeiling?: 'account_automation';
    onApprovalRequested?: (approval: ActionApprovalRequestCreatedResult) => void }> = {},
): Promise<ActionExecuteResult> {
  if (options.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
  const { SIGNED_ROOT_ACTION_EXECUTE_PATH } = await import('./signedRootActionPaths');
  const { loadActionSpecAsync, resolveActionExecutionPlacementForInput } = await import('@happier-dev/protocol/actions/actionSpecsAsync');
  const spec = await loadActionSpecAsync(request.actionId)
    ?? (await import('@happier-dev/protocol/actions/actionSpecs')).getActionSpec(request.actionId);
  const { sideEffectClass } = spec;
  const executionPlacement = resolveActionExecutionPlacementForInput(spec, request.input, undefined, request.surface ?? 'cli');
  // These roots compose the same daemon-owned change and development controls.
  const usesPluginControl = request.actionId === 'plugins.install'
    || request.actionId === 'plugins.uninstall'
    || request.actionId === 'plugins.dev.submit'
    || request.actionId === 'plugins.dev.unregister'
    || request.actionId === 'plugins.reload'
    || request.actionId === 'plugins.change.status'
    || request.actionId === 'plugins.list';
  const result = await daemonPost(SIGNED_ROOT_ACTION_EXECUTE_PATH, request, {
    ...options,
    ...(options.onApprovalRequested ? { onJsonLine(value: unknown) {
      const execution = ActionExecuteResultSchema.parse(value);
      const approval = execution.ok ? ActionApprovalRequestCreatedResultAnswerSchema.safeParse(execution.result) : null;
      if (approval?.success) options.onApprovalRequested!(approval.data);
    } } : {}),
    // Creation, Stop/refresh completion and wait observation have domain-owned lifetimes;
    // client and contributed Actions may also wait for approval and completion.
    timeoutMs: options.timeoutMs !== undefined ? options.timeoutMs
      : usesPluginControl ? (await import('@/plugins/daemon/controlClient')).pluginControlOptions(options).timeoutMs
      : request.actionId === 'session.spawn_new' || request.actionId === 'session.wait.idle' || request.actionId === 'session.stop'
        || request.actionId === 'workflow.run.wait' || request.actionId === 'execution.run.wait' || request.actionId === 'wait'
        || (request.actionId === 'action.operations.get' && request.input && typeof request.input === 'object'
          && 'waitForTerminal' in request.input && request.input.waitForTerminal === true)
        || request.actionId === 'session.runtime.refresh' || request.actionId === 'action.invoke' || executionPlacement === 'client'
        || request.actionId === 'daemon.filesystem.upload' || request.actionId === 'daemon.filesystem.download'
        || (request.actionId === 'daemon.filesystem.copy' && request.input && typeof request.input === 'object'
          && 'kind' in request.input && request.input.kind === 'prepared_transfer') ? null : 300_000,
    mutation: sideEffectClass !== 'none' && sideEffectClass !== 'read',
  });
  if (result && typeof result === 'object' && typeof result.error === 'string') {
    return projectActionExecuteFailure({
      ...result,
      ok: false,
      errorCode: result.errorCode ?? 'daemon_unavailable',
      error: result.error,
    });
  }
  return result as ActionExecuteResult;
}

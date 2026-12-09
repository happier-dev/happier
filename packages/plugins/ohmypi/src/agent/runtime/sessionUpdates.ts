import { isRecord } from '@happier-dev/plugin-sdk';
import { readNonBlankOpaqueIdentifier, type AgentAcpRuntimeDefinition, type AgentAcpRuntimeExtensions } from '@happier-dev/plugin-sdk/agents/runtime';

type ProjectTaskChildren = NonNullable<NonNullable<AgentAcpRuntimeDefinition['sessionUpdates']>['projectToolChildObservations']>;
type TaskChild = NonNullable<ReturnType<ProjectTaskChildren>>[number];

export const ohMyPiRetryNotifications = {
  '_omp/retry/start'(params, context) {
    if (!isRecord(params) || typeof params.sessionId !== 'string' || typeof params.attempt !== 'number') return;
    context.currentTurn?.submitRetryEvidence?.({
      providerSessionId: params.sessionId, retry: { attempt: params.attempt, reason: 'unknown' },
    });
  },
  '_omp/retry/end'(params, context) {
    if (!isRecord(params) || typeof params.sessionId !== 'string' || typeof params.success !== 'boolean') return;
    context.currentTurn?.submitRetryEvidence?.({ providerSessionId: params.sessionId, retry: null });
  },
} satisfies NonNullable<AgentAcpRuntimeExtensions['notifications']>;

function readProgressStatus(status: unknown): TaskChild['status'] | null {
  switch (status) {
    case 'pending': return 'starting';
    case 'running':
    case 'completed':
    case 'failed':
    case 'aborted': return status;
    default: return null;
  }
}

/** Oh My Pi v19.4.9 retains per-member IDs in task tool progress and results. */
export const projectOhMyPiTaskChildren: ProjectTaskChildren = (update, tool) => {
  if (tool.name !== 'task' || !isRecord(update)) return null;
  if (update.sessionUpdate === 'tool_call') return [];
  if (update.sessionUpdate !== 'tool_call_update' || !isRecord(update.rawOutput) || !isRecord(update.rawOutput.details)) return null;
  const { progress, results } = update.rawOutput.details;
  if (!Array.isArray(progress) && !Array.isArray(results)) return null;

  const children = new Map<string, TaskChild>();
  if (Array.isArray(progress)) {
    for (const member of progress) {
      if (!isRecord(member)) continue;
      const id = readNonBlankOpaqueIdentifier(member.id);
      const status = readProgressStatus(member.status);
      if (id && status) children.set(id, { child: { id }, status, label: id });
    }
  }
  if (Array.isArray(results)) {
    for (const result of results) {
      if (!isRecord(result) || !Number.isInteger(result.exitCode)) continue;
      const id = readNonBlankOpaqueIdentifier(result.id);
      if (!id) continue;
      const status = result.aborted === true ? 'aborted' : result.exitCode === 0 ? 'completed' : 'failed';
      children.set(id, {
        child: { id }, status, label: id,
        ...(typeof result.output === 'string' && result.output ? { output: { id, text: result.output } } : {}),
      });
    }
  }
  return children.size ? [...children.values()] : null;
};

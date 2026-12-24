import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';

type WorkflowStepInteraction = Pick<RpcActionExecutorContext,
  'executionRunPermissionRequestStore' | 'executionRunWorkflowObservationSink'>;

const held = new Map<string, WorkflowStepInteraction>();
const keyOf = (runId: string, actionRequestId: string) => JSON.stringify([runId, actionRequestId]);

/**
 * Once a person allows a step's message, the approval replay sends it, not the step that asked.
 * While that step waits it lends its own question store and observation sink, so the Agent's
 * questions reach the person from the first moment of its answer.
 */
export function holdWorkflowStepInteraction(input: Readonly<{
  runId: string; actionRequestId: string; context: WorkflowStepInteraction;
}>): () => void {
  const key = keyOf(input.runId, input.actionRequestId);
  const interaction: WorkflowStepInteraction = {
    executionRunPermissionRequestStore: input.context.executionRunPermissionRequestStore,
    executionRunWorkflowObservationSink: input.context.executionRunWorkflowObservationSink,
  };
  held.set(key, interaction);
  return () => { if (held.get(key) === interaction) held.delete(key); };
}

/** Only the replay of exactly this Run's request finds its waiting step. */
export function readHeldWorkflowStepInteraction(
  replay: Pick<RpcActionExecutorContext, 'executionRunWorkflowRunId' | 'actionRequestId'>,
): WorkflowStepInteraction | undefined {
  return replay.executionRunWorkflowRunId && replay.actionRequestId
    ? held.get(keyOf(replay.executionRunWorkflowRunId, replay.actionRequestId)) : undefined;
}

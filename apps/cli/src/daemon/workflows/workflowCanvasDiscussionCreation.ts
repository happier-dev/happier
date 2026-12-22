import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows';
import { projectWorkflowDiscussionProducerV1, type WorkflowCanvasDiscussionCreationV1 } from '@happier-dev/protocol/workflows/workflowDiscussionPublicationV1';
import type { WorkflowCoordinatorInvocation } from './coordinator';
import { WorkflowInputResolutionError } from './input';
import type { WorkflowProducerBinding, WorkflowScopeFrame } from './workflowScopeBinding';

function invocationAddress(row: WorkflowCoordinatorInvocation) {
  return { runId: row.runId, invocationRecordId: row.recordId, invocationAttempt: String(row.attempt) };
}

/** Resolve the catalog declaration once before Action admission. */
export async function resolveWorkflowCanvasDiscussionCreation(
  declaration: NonNullable<WorkflowActionLeafV1['canvasDiscussionPublication']>,
  binding: WorkflowProducerBinding,
  frame: WorkflowScopeFrame,
): Promise<WorkflowCanvasDiscussionCreationV1 | undefined> {
  try {
    const [result, save] = await Promise.all([binding.resolve(declaration.result), binding.resolve(declaration.save)]);
    if (!result?.blockKind || save?.lifecycle !== 'completed') return undefined;
    const resultAddress = invocationAddress(result);
    const producer = projectWorkflowDiscussionProducerV1({ ...resultAddress, blockKind: result.blockKind,
      lifecycle: result.lifecycle, result: result.result, execution: result.execution });
    if (producer?.outcome !== 'answer') return undefined;
    const ordinal = frame.scope.slice(result.path.scope.length).flatMap(segment => segment.kind === 'iteration' ? [segment.index] : []);
    if (!ordinal.length) return undefined;
    return { source: { result: resultAddress, save: invocationAddress(save), ordinal }, producer };
  } catch (error) {
    if (error instanceof WorkflowInputResolutionError) return undefined;
    throw error;
  }
}

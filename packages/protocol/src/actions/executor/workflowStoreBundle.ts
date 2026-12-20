import { parseWorkflowDefinitionRefV1 } from '../../workflows/workflowDefinitionRefV1.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '../../workflows/workflowV1.js';
import type { WorkflowDefinitionGetResultV1 } from '../../workflows/actionsV1.js';
import type { WorkflowStorePorts } from './workflowStoreActions.js';

/** Read the saved invocation graph once per Artifact through the admitted requester's existing port. */
export async function* readWorkflowBundleMembers(input: Readonly<{
  definition: WorkflowDefinitionV1;
  ports: Pick<WorkflowStorePorts, 'getWorkflowDefinition'>;
  signal?: AbortSignal;
}>): AsyncGenerator<WorkflowDefinitionGetResultV1> {
  const visited = new Set<string>();
  async function* visit(definition: WorkflowDefinitionV1): AsyncGenerator<WorkflowDefinitionGetResultV1> {
    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
      if (block.kind !== 'workflow') continue;
      const ref = parseWorkflowDefinitionRefV1(block.workflowRef);
      if (ref?.kind !== 'artifact' || visited.has(ref.artifactId)) continue;
      visited.add(ref.artifactId);
      const member = await input.ports.getWorkflowDefinition({ definitionId: ref.artifactId,
        ...(input.signal ? { signal: input.signal } : {}) });
      yield member;
      yield* visit(member.definition);
    }
  }
  yield* visit(input.definition);
}

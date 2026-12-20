import { parseWorkflowDefinitionRefV1 } from '../../workflows/workflowDefinitionRefV1.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '../../workflows/workflowV1.js';
import type { WorkflowDefinitionGetResultV1 } from '../../workflows/actionsV1.js';
import type { WorkflowStorePorts } from './workflowStoreActions.js';

/** Read the saved invocation graph once per Artifact through the admitted requester's existing port, one depth wave in parallel. */
export async function* readWorkflowBundleMembers(input: Readonly<{
  definition: WorkflowDefinitionV1;
  ports: Pick<WorkflowStorePorts, 'getWorkflowDefinition'>;
  signal?: AbortSignal;
}>): AsyncGenerator<WorkflowDefinitionGetResultV1> {
  const visited = new Set<string>();
  let frontier: WorkflowDefinitionV1[] = [input.definition];
  while (frontier.length > 0) {
    const waveIds: string[] = [];
    for (const definition of frontier) {
      for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
        if (block.kind !== 'workflow') continue;
        const ref = parseWorkflowDefinitionRefV1(block.workflowRef);
        if (ref?.kind !== 'artifact' || visited.has(ref.artifactId)) continue;
        visited.add(ref.artifactId);
        waveIds.push(ref.artifactId);
      }
    }
    if (waveIds.length === 0) break;
    const members = await Promise.all(
      waveIds.map(definitionId => input.ports.getWorkflowDefinition({
        definitionId,
        ...(input.signal ? { signal: input.signal } : {}),
      })),
    );
    frontier = [];
    for (const member of members) {
      yield member;
      frontier.push(member.definition);
    }
  }
}

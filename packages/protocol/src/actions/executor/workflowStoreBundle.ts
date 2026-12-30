import { parseWorkflowDefinitionRefV1 } from '../../workflows/workflowDefinitionRefV1.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '../../workflows/workflowV1.js';
import type { WorkflowDefinitionGetResultV1 } from '../../workflows/actionsV1.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import type { WorkflowStorePorts } from './workflowStoreActions.js';

/**
 * Read the saved invocation graph once per Artifact through the admitted requester's existing port.
 * Pass `readAll: true` when the caller consumes every member so each depth wave fans out in parallel;
 * omit it for early-exit scans so later siblings are never opened after an earlier match.
 */
export async function* readWorkflowBundleMembers(input: Readonly<{
  definition: WorkflowDefinitionV1;
  ports: Pick<WorkflowStorePorts, 'getWorkflowDefinition'>;
  readAll?: true;
  signal?: AbortSignal;
}>): AsyncGenerator<WorkflowDefinitionGetResultV1> {
  const visited = new Set<string>();
  const collectWaveIds = (definitions: readonly WorkflowDefinitionV1[]): string[] => {
    const ids: string[] = [];
    for (const definition of definitions) {
      for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
        if (block.kind !== 'workflow') continue;
        const ref = parseWorkflowDefinitionRefV1(block.workflowRef);
        if (ref?.kind !== 'artifact' || visited.has(ref.artifactId)) continue;
        visited.add(ref.artifactId);
        ids.push(ref.artifactId);
      }
    }
    return ids;
  };
  if (!input.readAll) {
    async function* visitLazy(definition: WorkflowDefinitionV1): AsyncGenerator<WorkflowDefinitionGetResultV1> {
      for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
        if (block.kind !== 'workflow') continue;
        const ref = parseWorkflowDefinitionRefV1(block.workflowRef);
        if (ref?.kind !== 'artifact' || visited.has(ref.artifactId)) continue;
        visited.add(ref.artifactId);
        const member = await input.ports.getWorkflowDefinition({
          definitionId: ref.artifactId,
          ...(input.signal ? { signal: input.signal } : {}),
        });
        yield member;
        yield* visitLazy(member.definition);
      }
    }
    yield* visitLazy(input.definition);
    return;
  }
  let frontier: WorkflowDefinitionV1[] = [input.definition];
  while (frontier.length > 0) {
    const waveIds = collectWaveIds(frontier);
    if (waveIds.length === 0) break;
    const pending = waveIds.map(definitionId => {
      const read = input.ports.getWorkflowDefinition({
        definitionId,
        ...(input.signal ? { signal: input.signal } : {}),
      });
      // Observe sibling rejections while awaiting earlier members in traversal order.
      void read.catch(() => undefined);
      return read;
    });
    frontier = [];
    for (const read of pending) {
      const member = await read.catch((error: unknown) => {
        const failure = readActionFailureEnvelope(error);
        const details = failure?.details;
        if (failure?.errorCode === 'not_found' || (failure?.errorCode === 'content_unavailable'
          && details && typeof details === 'object' && 'reason' in details && details.reason === 'not_found')) return null;
        throw error;
      });
      if (!member) continue;
      yield member;
      frontier.push(member.definition);
    }
  }
}

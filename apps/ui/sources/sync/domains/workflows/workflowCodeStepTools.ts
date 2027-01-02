import { readWorkflowRunMaterializationSourceV1, type WorkflowRunStartRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { extractCodeModeToolReferences } from '@happier-dev/protocol/workflows/extractCodeModeToolReferences';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';

import { workflowBlockReferenceLabel } from './workflowBlockLabel';

/** The Code steps whose code calls Happier Actions or MCP tools, by the name a person sees. */
export function readCodeStepsWithTools(definition: Parameters<typeof workflowDefinitionInvocationBlocksV1>[0]): readonly string[] {
  return [...new Set(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).flatMap(block => {
    if (block.kind !== 'code') return [];
    const { all, hasDynamicCalls } = extractCodeModeToolReferences(block.code);
    return all.length > 0 || hasDynamicCalls ? [workflowBlockReferenceLabel(block)] : [];
  }))];
}

/** The same for a start that carries its Workflow. A saved one isn't at hand here, so nothing is said about it. */
export function readStartCodeStepsWithTools(started: WorkflowRunStartRequestV1['source']): readonly string[] {
  const source = readWorkflowRunMaterializationSourceV1(started);
  const definition = source.kind === 'inline' ? WorkflowDefinitionV1Schema.safeParse(source.definition).data : undefined;
  return definition ? readCodeStepsWithTools(definition) : [];
}

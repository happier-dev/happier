import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from './workflowV1.js';

/** The environment values a Workflow carries in its own body, by name and in step order, for whoever is about to share it. */
export function listWorkflowEnvironmentNamesV1(definition: WorkflowDefinitionV1): readonly string[] {
  const names = new Set(Object.keys(definition.defaults.environmentVariables ?? {}));
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
    if (!('execution' in block) || !block.execution || !('environmentVariables' in block.execution)) continue;
    for (const name of Object.keys(block.execution.environmentVariables ?? {})) names.add(name);
  }
  return [...names];
}

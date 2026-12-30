import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

/**
 * Where a suite's Agent for repairs is chosen; the value itself is always the suite's own default Agent. `whoRunsIt`:
 * an Agent step of the suite reads the same default, so its place is the one choice. `repairs`: beside the switch,
 * because nothing else in the suite uses an Agent. `null`: nothing looks for repairs by itself.
 */
export type SuiteRepairAgentPlace = 'whoRunsIt' | 'repairs' | null;

export function readSuiteRepairAgentPlace(
    definition: Pick<WorkflowDefinitionV1, 'purpose' | 'automaticLocatorRepair' | 'blocks' | 'defaults' | 'onRunFailure' | 'alwaysAtEnd'>,
): SuiteRepairAgentPlace {
    if (definition.purpose !== 'suite' || definition.automaticLocatorRepair === false) return null;
    return walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).some((block) => block.kind === 'step') ? 'whoRunsIt' : 'repairs';
}

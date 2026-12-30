import { collectWorkflowLeavesV1 } from '@happier-dev/protocol/workflows/workflowDestinationsV1';
import { resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { workflowBlockCardName } from './workflowBlockLabel';

type WorkflowAuthoredStepsSource = Pick<WorkflowDefinitionV1, 'blocks' | 'defaults' | 'onRunFailure' | 'alwaysAtEnd'>;

/** Read the saved choices without resolving Roles or choices supplied by the runner. */
export function readAuthoredWorkflowSteps(definition: WorkflowAuthoredStepsSource) {
    return collectWorkflowLeavesV1(definition).flatMap(leaf => {
        if (leaf.kind !== 'step') return [];
        const { selection } = resolveWorkflowStepSelectionV1({ defaults: definition.defaults, step: leaf.execution, purpose: 'authoring' });
        return [{ name: workflowBlockCardName(leaf), selection }];
    });
}

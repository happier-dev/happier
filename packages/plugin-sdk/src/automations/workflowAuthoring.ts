import { parseWorkflowLiteralEngineSelectionV1 as parseCanonicalSelection } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import type { WorkflowLiteralEngineSelectionV1 } from '@happier-dev/protocol/workflows/workflowV1';

export {
    document,
    input,
    literal,
    result,
} from '@happier-dev/protocol/workflows/builtins/definitionParts';
export { formatWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
/** Project the authored selection without publishing a validator-specific result type. */
export const parseWorkflowLiteralEngineSelectionV1: (input: unknown) =>
    { success: true; data: WorkflowLiteralEngineSelectionV1 } | { success: false } = parseCanonicalSelection;

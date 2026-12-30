import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { projectNativeJsonValueForTransport, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { omitLegacyReviewCostFieldsV1, type ReviewStartInput } from '@happier-dev/protocol/reviews/reviewStart';
import { createWorkflowBlockId } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowActionFieldBindingV1, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

/** A reusable Review uses the selected workspace. A source Session is a Run input. */
export function buildWorkflowReviewRecipe(input: ReviewStartInput): Readonly<{
    definition: WorkflowDefinitionV1;
    inputs: Readonly<Record<string, JsonValue>>;
}> {
    const { sessionId: _sessionId, sourceSession, ...recipe } = omitLegacyReviewCostFieldsV1(input);
    const bindings: Record<string, WorkflowActionFieldBindingV1> = {};
    for (const [key, value] of Object.entries({ ...recipe, target: { kind: 'detached' } })) {
        if (value !== undefined) bindings[key] = { kind: 'literal', value: projectNativeJsonValueForTransport(value) };
    }
    if (sourceSession) bindings.sourceSession = { kind: 'input', name: 'sourceSession' };
    return {
        definition: {
            version: 1, defaults: {}, inputs: sourceSession ? [{ name: 'sourceSession',
                valueType: 'json', required: true, inputType: { hostType: 'session' }, defaultFrom: 'origin_session' }] : [],
            blocks: [{ kind: 'action', id: createWorkflowBlockId('action', new Set()), actionId: REVIEW_START_ACTION_ID_V1, input: bindings }],
        },
        inputs: sourceSession ? { sourceSession } : {},
    };
}

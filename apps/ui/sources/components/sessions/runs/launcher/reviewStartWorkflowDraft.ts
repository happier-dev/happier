import { ReviewStartInputSchema, type ReviewStartInput } from '@happier-dev/protocol/reviews/reviewStart';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowActionFieldBindingV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { randomUUID } from '@/platform/randomUUID';
import { createWorkflowEditorDraft, insertWorkflowEditorBlock } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';

import { compileReviewLauncherInput } from './reviewLauncherSelection';

/** Keep the current recipe as one editable Action; runtime admission still owns its execution graph. */
export function buildReviewStartWorkflowDraftSeed(params: Readonly<{
    input: Record<string, unknown>;
    costConsents?: readonly Readonly<{ stepIndex: number; reviewerIndex: number; consent: Readonly<{ optionKey: string }> }>[];
    instructions: string;
    sourceSession: Readonly<{ serverId: string; sessionId: string }> | null;
    name: string;
    project: WorkflowDefinitionDraftSeed['project'];
    executionTarget: NonNullable<WorkflowDefinitionDraftSeed['executionTarget']>;
}>): WorkflowDefinitionDraftSeed {
    const { sessionId: _sessionId, sourceSession, ...input } = ReviewStartInputSchema.parse(
        compileReviewLauncherInput(params.input, params.instructions, params.sourceSession));
    const { reviewers, steps, engines, newRoundCostConsent: _newRoundCostConsent, ...recipe } = input;
    const savedEngines = engines && { ...engines };
    const withoutCostConsent = (roster: ReviewStartInput['reviewers'], stepIndex: number) => roster.map((reviewer, reviewerIndex) => {
        if (reviewer.kind !== 'engine') return reviewer;
        const cost = params.costConsents?.find(slot => slot.stepIndex === stepIndex && slot.reviewerIndex === reviewerIndex);
        if (!cost) return reviewer;
        const key = cost.consent.optionKey;
        const engineOptions = savedEngines?.[reviewer.engineId];
        if (savedEngines && engineOptions && key in engineOptions) {
            const { [key]: _engineConsent, ...retained } = engineOptions;
            savedEngines[reviewer.engineId] = retained;
        }
        if (!reviewer.options || !(key in reviewer.options)) return reviewer;
        const { [key]: _consent, ...options } = reviewer.options;
        return { ...reviewer, options };
    });
    const savedReviewers = withoutCostConsent(reviewers, 0);
    const savedSteps = steps?.map((step, index) => ({ ...step, reviewers: withoutCostConsent(step.reviewers, index) }));
    const bindings: Record<string, WorkflowActionFieldBindingV1> = {};
    // Workflow Reviews execute against the admitted workspace; a source Session is an input, never placement.
    for (const [key, value] of Object.entries({ ...recipe, reviewers: savedReviewers, steps: savedSteps, engines: savedEngines, target: { kind: 'detached' } })) {
        if (value !== undefined) bindings[key] = { kind: 'literal', value: projectNativeJsonValueForTransport(value) };
    }
    if (sourceSession) bindings.sourceSession = { kind: 'input', name: 'sourceSession' };
    const initialDraft = createWorkflowEditorDraft({ draftId: randomUUID(), name: params.name, blocks: [] });
    const inserted = insertWorkflowEditorBlock({ ...initialDraft, inputs: sourceSession ? [{ name: 'sourceSession',
        valueType: 'json', required: true, inputType: { hostType: 'session' }, defaultFrom: 'origin_session' }] : [] }, {
        request: { kind: 'action', actionId: 'review.start' }, list: { kind: 'root' },
    });
    const draft = updateWorkflowBlock(inserted.draft, inserted.block.id, block => block.kind === 'action'
        ? { ...block, input: bindings } : block);
    return { name: params.name, draft, ...(sourceSession ? { inputValues: { sourceSession } } : {}), executionTarget: params.executionTarget, ...(params.project ? { project: params.project } : {}) };
}

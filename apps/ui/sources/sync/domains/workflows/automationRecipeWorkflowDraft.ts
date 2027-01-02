import { LEGACY_AUTOMATION_WORKFLOW_STEP_ID } from '@happier-dev/protocol/automations/automationLegacyWorkflowV1';
import { buildWorkflowSelectionFromServerStartSpawnDraftV1 } from '@happier-dev/protocol/workflows/workflowSessionAuthoringV1';
import type { AutomationRunExecutionTargetV1, AutomationRunTemplateV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

import {
    buildWorkflowEditorDraftFromDefinition,
} from './workflowAuthoring';
import type { WorkflowEditorDraft } from './workflowEditorDraft';
import type { WorkflowAuthoringTarget } from './workflowProjectTarget';

type OneShotSessionTarget = Extract<AutomationRunExecutionTargetV1, { kind: 'existingSession' | 'newSession' }>;

/** Read-only current one-shot composer handoff. Retained 0.2 conversion belongs to Protocol. */
export type AutomationWorkflowEditorProjection = Readonly<{
    draft: WorkflowEditorDraft;
    origin: Readonly<{ kind: 'legacy'; target: OneShotSessionTarget }>;
    /** The exact placement the recipe already records, when it records one. */
    project: WorkflowAuthoringTarget | null;
}>;

/** The single step id an adapted one-shot recipe uses, matching editor-created ids. */
export { LEGACY_AUTOMATION_WORKFLOW_STEP_ID };

function legacyProject(
    target: OneShotSessionTarget,
): WorkflowAuthoringTarget | null {
    if (target.kind === 'newSession') {
        const machineId = target.spawn.executionTarget.machineId;
        return target.spawn.directory.kind === 'path'
            ? { machineId, directory: target.spawn.directory.path,
                ...(target.spawn.sessionPlacement === undefined ? {} : { sessionPlacement: target.spawn.sessionPlacement }) }
            : { machineId, directory: target.spawn.directory };
    }
    return null;
}

/** Presentation of current one-shot targets, not retained-0.2 conversion authority. */
function oneShotExecutionSelection(
    target: OneShotSessionTarget,
    machineId: string | null,
): WorkflowStepExecutionSelection | null {
    if (target.kind === 'existingSession') {
        return machineId === null ? {} : { conversation: { kind: 'existing_session', sessionId: target.sessionId, machineId } };
    }
    const checkout = target.spawn.checkoutCreationDraft;
    if (checkout?.branchMode === 'existing') return null;
    return {
        ...buildWorkflowSelectionFromServerStartSpawnDraftV1(target.spawn),
        ...(checkout ? { workspace: { kind: 'new_worktree', source: { kind: 'original' },
            displayName: checkout.displayName, baseRef: checkout.baseRef } } : {}),
        conversation: { kind: 'fresh', ...(target.spawn.directory.kind !== 'path' ? { directory: target.spawn.directory } : {}) },
    };
}

/** Opens a current one-shot recipe as the canonical one-step Workflow draft. */
export function projectLegacyAutomationRecipeToEditorDraft(params: Readonly<{
    draftId: string;
    name: string;
    program: AutomationRunTemplateV1;
    target: AutomationRunExecutionTargetV1;
    /** The Automation's enabled assignment, used only where the target omits one. */
    machineId: string | null;
}>): AutomationWorkflowEditorProjection | null {
    if (params.target.kind !== 'existingSession' && params.target.kind !== 'newSession') return null;
    const defaults = oneShotExecutionSelection(params.target, params.machineId);
    if (defaults === null) return null;
    return {
        draft: buildWorkflowEditorDraftFromDefinition({
            draftId: params.draftId,
            name: params.name,
            definition: { version: 1, inputs: [], defaults,
                blocks: [{ kind: 'step', id: LEGACY_AUTOMATION_WORKFLOW_STEP_ID,
                    document: { text: params.program.prompt, references: [...(params.program.mentions ?? [])], attachments: [] },
                    input: [], result: { kind: 'text' } }] },
        }),
        origin: { kind: 'legacy', target: params.target },
        project: legacyProject(params.target),
    };
}

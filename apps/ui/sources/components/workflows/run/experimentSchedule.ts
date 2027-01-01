import { bindReviewedExperimentCommandsV1 } from '@happier-dev/protocol/workflows/builtins/improveThroughExperiments';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { isWorkflowPoolProject } from '@/sync/domains/workflows/workflowProjectTarget';

import { prepareWorkflowSentenceEditorEntry } from '../authoring/workflowSentenceAuthoring';
import { buildTriggerDefinition, createDefaultWhen } from '../triggers/sessionTriggerForm';
import { createWorkflowTriggerClientId } from '../triggers/workflowTriggerStarts';

type ExperimentScheduleReview = Readonly<{
    name: string;
    definition: WorkflowDefinitionV1;
    project: WorkflowRunsOnTargetV1;
    inputs: Readonly<Record<string, JsonValue>>;
    roleOverrides?: readonly RoleOverrideV1[];
    settings?: LeveledSettingChoicesV1;
}>;

/** Open the ordinary trigger editor with the reviewed recipe. The schedule starts off until the person enables it. */
export function prepareExperimentScheduleEditorEntry(review: ExperimentScheduleReview, accountLifetime: ServerAccountScopeLifetime) {
    const { name, project, roleOverrides, settings } = review;
    const { definition, inputs } = bindReviewedExperimentCommandsV1(review.definition, review.inputs);
    const trigger = buildTriggerDefinition({ when: createDefaultWhen('schedule'), enabled: false, sessionId: null });
    if (trigger === null) return null;
    const recipe = settings === undefined ? definition : { ...definition, defaults: { ...definition.defaults,
        settings: { ...definition.defaults.settings, ...settings },
    } };
    return prepareWorkflowSentenceEditorEntry({ name, definition: recipe, ...(isWorkflowPoolProject(project) ? {} : { project }) }, accountLifetime, {
        triggers: {
            rows: [{ identity: { clientId: createWorkflowTriggerClientId() }, trigger, enabled: trigger.enabled }],
            project,
            inputs,
            ...(roleOverrides === undefined ? {} : { roleOverrides: [...roleOverrides] }),
        },
    });
}

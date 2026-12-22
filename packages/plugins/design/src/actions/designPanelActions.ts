import { z } from 'zod/v4';
import { isRecord } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import {
    formatWorkflowDefinitionRefV1,
    parseWorkflowLiteralEngineSelectionV1,
    WorkflowDirectRunAdmissionIdV1Schema,
} from '@happier-dev/plugin-sdk/automations';

import { DesignPanelTargetSchema } from './designPanelResultActions.js';
import { designId } from '../artifacts/designMarkup.js';
import { designPanelPublication, DESIGN_PANEL_WORKFLOW } from '../workflows/designPanel.js';
import { defineDesignAccountAction } from './designActions.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';

const pinnedArtifact = {
    ref: z.strictObject({ serverId: designId, artifactId: designId }),
    revision: ArtifactRevisionV1Schema,
};
const engineSelection = z.union([z.string(), z.looseObject({})]);
const input = z.strictObject({
    runId: WorkflowDirectRunAdmissionIdV1Schema,
    sessionId: z.optional(designId),
    brief: z.string().trim().min(1),
    target: DesignPanelTargetSchema,
    system: z.strictObject(pinnedArtifact).optional(),
    evidence: z.array(z.strictObject(pinnedArtifact)).optional(),
    engines: z.array(engineSelection).min(1),
    judgeEngine: engineSelection.optional(),
});

export function designPanelRegenerationInput(accepted: unknown, sessionId: string) {
    if (!isRecord(accepted) || !Array.isArray(accepted.judgeSelection)) {
        throw new Error('The original Design panel inputs are unavailable.');
    }
    const { brief, target, system, evidence, engines, judgeSelection: [judgeEngine] } = accepted;
    const next = input.parse({ runId: globalThis.crypto.randomUUID(), sessionId, brief, target,
        ...(system == null ? {} : { system }), ...(evidence === undefined ? {} : { evidence }), engines,
        ...(judgeEngine === undefined ? {} : { judgeEngine }) });
    return projectNativeJsonValueForTransport(next);
}

function selectEngine(engine: z.infer<typeof engineSelection>) {
    const parsed = parseWorkflowLiteralEngineSelectionV1(engine);
    if (!parsed.success) throw new PluginError({ code: 'invalid_input', message: 'Select a model available for Workflow execution.' });
    return parsed.data;
}

export const designPanelStartAction = {
    ...defineDesignAccountAction(DESIGN_ACTION_IDS.panelStart, 'Start a Design panel', input, true,
        async ({ runId, sessionId, brief, target, system, evidence, engines, judgeEngine }, context) => {
            const targets = context.sessionTargetsV1?.targets;
            const session = sessionId && targets?.length === 1 ? targets[0] : undefined;
            if (sessionId && !session) {
                throw new PluginError({ code: 'session_target_unavailable', message: 'Select a Session on this Home.' });
            }
            const serverId = session?.serverId ?? context.accountScope?.serverId;
            if ([target, ...(system ? [system] : []), ...(evidence ?? [])]
                .some(artifact => artifact.ref.serverId !== serverId)) {
                throw new PluginError({ code: session ? 'session_target_unavailable' : 'design_content_unavailable',
                    message: 'Select Design references on this Home.' });
            }
            return context.services.actions.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
                runId,
                source: { kind: 'catalog', workflow: formatWorkflowDefinitionRefV1({
                    kind: 'plugin', contribution: { pluginId: context.plugin.id, localId: DESIGN_PANEL_WORKFLOW.id },
                }), pluginVersion: context.plugin.version },
                inputs: { brief, target, system: system ?? null, evidence: evidence ?? [], engines: engines.map(selectEngine),
                    judgeSelection: judgeEngine === undefined ? [] : [selectEngine(judgeEngine)],
                    ...(session ? { publication: designPanelPublication(runId, session) } : {}) },
                executionTarget: session ? { kind: 'session' } : { kind: 'detached_run' },
            }, {
                signal: context.signal,
                ...(session ? { sessionAddress: session } : {}),
            });
        }),
    description: 'Before starting a panel, use the Session’s Ask the user Action to ask one decision question and wait if the audience, desired feeling, or trade-off is still open and would change the design. Start directly for a clear request, including Styles of the same approach, or for a sent Explore badge.',
    sessionTarget: { field: 'sessionId', cardinality: 'one' } as const,
};

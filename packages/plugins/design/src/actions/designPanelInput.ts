import { z } from 'zod';
import { isRecord } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { isPluginActionApprovalRequestCreated, WorkflowRunGetResultV1Schema } from '@happier-dev/plugin-sdk/actions';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import {
    formatWorkflowDefinitionRefV1,
    WorkflowDirectRunAdmissionIdV1Schema,
} from '@happier-dev/plugin-sdk/automations';

import { designId } from '../artifacts/designMarkup.js';
import {
    DesignExplorationModeSchema,
    DesignPanelImproveEngineLabelsSchema,
    DesignPanelImproveInputSchema,
    DesignPanelPreviousSchema,
} from '../workflows/designPanelResults.js';
import { DESIGN_PANEL_IMPROVE_WORKFLOW, DESIGN_PANEL_WORKFLOW } from '../workflows/designPanel.js';
import { DesignViewportV1Schema } from '../artifacts/designWorkV1.js';
import { DesignPanelKeepSchema } from '../artifacts/designExplore.js';
import { DesignPanelVisitorTestSchema, readDesignPanelVisitorTest } from '../workflows/designPanelVisitorTest.js';

const positive = z.number().int().positive();
const pinnedArtifactRef = z.strictObject({ serverId: designId, artifactId: designId });
const pinnedArtifactRevision = z.strictObject({ headerVersion: positive, bodyVersion: positive });

export const DesignPanelTargetSchema = z.strictObject({
    ref: pinnedArtifactRef,
    revision: pinnedArtifactRevision,
    frames: z.array(z.strictObject({ frameId: designId, frameRevision: positive })).min(1),
});

const pinnedArtifact = {
    ref: pinnedArtifactRef,
    revision: ArtifactRevisionV1Schema,
};
// Accepted references can also carry their prompt text. A new Start takes only the pin.
const acceptedPinnedArtifact = z.object(pinnedArtifact);

export function readDesignPanelAcceptedSystem(system: unknown) {
    return acceptedPinnedArtifact.optional().parse(system ?? undefined);
}

export const designPanelEngineSelection = z.union([
    z.string().regex(/^agent:/u, 'Use the value of an execution.backends.enabled option.').describe('The value of an execution.backends.enabled option, such as agent:happier.agent.codex/codex.'),
    z.looseObject({}),
]);
/** Something new: the panel saves its first frame, so nobody has to make a Design before asking for one. */
export const designPanelNewTarget = z.strictObject({
    title: z.string().trim().min(1), width: DesignViewportV1Schema.shape.width, height: DesignViewportV1Schema.shape.height,
});
export const designPanelInputs = z.strictObject({
    brief: z.string().trim().min(1),
    mode: DesignExplorationModeSchema.optional(),
    target: z.union([designPanelNewTarget, DesignPanelTargetSchema]),
    system: z.strictObject(pinnedArtifact).optional(),
    evidence: z.array(z.strictObject(pinnedArtifact)).optional(),
    engines: z.array(designPanelEngineSelection).min(1),
    judgeEngine: designPanelEngineSelection.nullish(),
    keep: z.array(DesignPanelKeepSchema).optional(),
    visitorTest: DesignPanelVisitorTestSchema.describe('For designs that become versions of a page tried with visitors. Pass the Environment on this Session’s Home and the short key for the test. For a live page, include its exact pageAddress. When you choose reach yourself, say in reachReason how the designs go out and why: one short sentence in the person’s language.').optional(),
});
export const designPanelGenerationInput = z.strictObject({
    directions: z.array(z.string()).min(1).optional(),
    retryContext: z.string().optional(),
});
export const designPanelStartInput = designPanelInputs.partial().extend({
    generation: designPanelGenerationInput.optional(),
    runId: z.optional(WorkflowDirectRunAdmissionIdV1Schema),
    sessionId: z.optional(designId),
    improve: DesignPanelImproveInputSchema.optional(),
    engineLabels: DesignPanelImproveEngineLabelsSchema.optional(),
    designs: z.number().int().positive().describe('How many designs this Session’s own Agent and model draw: the number the person asked for, or 3 when left out. Use engines instead to name others.').optional(),
    previous: DesignPanelPreviousSchema.optional(),
    note: z.string().describe('For an Explore badge, copy the person’s exact accompanying message, including an empty message. Put generation instructions in brief.').optional(),
});

export function designPanelWorkflowReference(pluginId: string, workflow = DESIGN_PANEL_WORKFLOW) {
    return formatWorkflowDefinitionRefV1({ kind: 'plugin', contribution: { pluginId, localId: workflow.id } });
}

export function readDesignPanelRunResult(result: unknown, runId: string, sessionId: string, pluginId: string): z.output<typeof WorkflowRunGetResultV1Schema> {
    if (isPluginActionApprovalRequestCreated(result)) {
        throw new PluginError({ code: 'approval_required', message: 'Opening this Design panel requires approval.' });
    }
    const observation = WorkflowRunGetResultV1Schema.safeParse(result);
    if (!observation.success) {
        throw new PluginError({ code: 'design_content_unavailable', message: 'The Workflow result could not be read.' });
    }
    const { run, acceptedContext: { source } } = observation.data;
    if (run.id !== runId || run.origin.kind !== 'direct' || run.origin.originSessionId !== sessionId
        || source.kind !== 'catalog' || (source.ref !== designPanelWorkflowReference(pluginId)
          && source.ref !== designPanelWorkflowReference(pluginId, DESIGN_PANEL_IMPROVE_WORKFLOW))) {
        throw new PluginError({ code: 'session_target_unavailable', message: 'This Design panel does not belong to this Session.' });
    }
    return observation.data;
}

export function readDesignPanelAcceptedInput(accepted: unknown) {
    if (!isRecord(accepted) || !Array.isArray(accepted.judgeSelection)) {
        throw new PluginError({ code: 'design_content_unavailable', message: 'The original Design panel inputs are unavailable.' });
    }
    const { mode, target, engines, judgeSelection: [judgeEngine], previous } = accepted;
    const request = isRecord(accepted.request) ? accepted.request : undefined;
    const brief = request?.brief ?? accepted.brief;
    if (typeof brief !== 'string') {
        throw new PluginError({ code: 'design_content_unavailable', message: 'The original Design panel inputs are unavailable.' });
    }
    const note = typeof accepted.note === 'string' ? accepted.note : undefined;
    const keep = request?.references;
    const system = readDesignPanelAcceptedSystem(accepted.system);
    const evidence = acceptedPinnedArtifact.array().optional().parse(accepted.evidence);
    const visitorTest = readDesignPanelVisitorTest(accepted);
    return { brief, ...(note === undefined ? {} : { note }), ...(mode === undefined ? {} : { mode }), target, ...(system === undefined ? {} : { system }), ...(evidence === undefined ? {} : { evidence }), engines,
        judgeEngine: judgeEngine ?? null, ...(visitorTest ? { visitorTest } : {}), ...(previous === undefined ? {} : { previous }), ...(keep === undefined ? {} : { keep }) };
}

export function readDesignPanelGeneration(accepted: unknown): z.infer<typeof designPanelGenerationInput> {
    const request = isRecord(accepted) && isRecord(accepted.request) ? accepted.request : undefined;
    return designPanelGenerationInput.parse({
        ...(request?.directions === undefined ? {} : { directions: request.directions }),
        ...(request?.retryContext === undefined ? {} : { retryContext: request.retryContext }),
    });
}

export function designPanelRegenerationInput(accepted: unknown, sessionId: string) {
    const next = designPanelStartInput.parse({ ...readDesignPanelAcceptedInput(accepted), generation: readDesignPanelGeneration(accepted),
        runId: globalThis.crypto.randomUUID(), sessionId });
    return projectNativeJsonValueForTransport(next);
}

import { z } from 'zod';
import { isActionOutcomeUnknownErrorCodeV1, isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { DesignBuildFailedLookV1Schema, isPluginActionApprovalRequestCreated, type DesignBuildFailedLookV1 } from '@happier-dev/plugin-sdk/actions';
import { SessionInputHandoffResultV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/plugin-sdk';
import { ProtocolComposerAttachmentAuthorValueV1Schema } from '@happier-dev/plugin-sdk/protocol';
import type { ComposerAttachmentAuthorValueV1 } from '@happier-dev/plugin-sdk/ui';

import { DesignBuildManifestV1Schema, DesignBuildNumberAddressV1Schema, DesignBuildObservationV1Schema, type DesignBuildManifestV1 } from '../artifacts/designBuildManifestV1.js';
import { DesignPinnedFrameSchema } from '../artifacts/designExplore.js';
import { designId } from '../artifacts/designMarkup.js';
import { DESIGN_AUTOMATIC_BUILD_INTENT, DESIGN_MIX_ATTACHMENT_ID } from './designAttachmentIds.js';
import { normalizeDesignBuildDrawing } from '../artifacts/normalizeDesignBuildDrawing.js';
import { DESIGN_BUILD_MESSAGE, designBuildRetryInstruction } from './designBuildInstruction.js';

const coordinate = z.number().min(0).max(1);
const drawingFeedback = z.strictObject({
    kind: z.literal('drawing'), side: z.enum(['reference', 'built']),
    drawing: z.array(z.array(z.tuple([coordinate, coordinate]))).transform(
        (drawing): ReadonlyArray<ReadonlyArray<readonly [number, number]>> => drawing,
    ),
    text: z.string().refine(value => value.trim().length > 0),
});
const observationAddress = z.strictObject({ kind: z.literal('observation'), observationId: designId });
const observationFeedback = z.strictObject({ kind: z.literal('observation'), observation: DesignBuildObservationV1Schema });
const savedView = DesignBuildNumberAddressV1Schema.extend({ viewId: designId });
const anotherBuild = savedView.extend({ intent: z.literal('build_again'), nextSelection: DesignPinnedFrameSchema });
const tellAgent = savedView.extend({ intent: z.literal('tell_agent') });
const repair = savedView.extend({ intent: z.literal('repair') });
const retry = savedView.extend({ intent: z.literal('try_again'), viewIds: z.array(designId).optional() });

export const savedDesignBuildRequestSchema = z.discriminatedUnion('intent', [
    anotherBuild,
    tellAgent.extend({ feedback: drawingFeedback }),
    repair.extend({ feedback: z.union([observationAddress, drawingFeedback]).optional() }),
    retry.extend({ failedLookAt: z.int().nonnegative().optional(), feedback: z.union([observationAddress, drawingFeedback]).optional() }),
]);
export type SavedDesignBuildRequest = z.infer<typeof savedDesignBuildRequestSchema>;

type SavedDesignBuildFeedbackRequest = Exclude<SavedDesignBuildRequest, { intent: 'build_again' }>;

function hasDrawingFeedback(
    request: SavedDesignBuildFeedbackRequest,
): request is SavedDesignBuildFeedbackRequest & { feedback: z.infer<typeof drawingFeedback> } {
    return request.feedback?.kind === 'drawing';
}

export const savedDesignBuildAttachmentSchema = z.strictObject({
    intent: z.literal(DESIGN_AUTOMATIC_BUILD_INTENT),
    savedBuild: z.discriminatedUnion('intent', [
        anotherBuild,
        tellAgent.extend({ feedback: drawingFeedback }),
        repair.extend({ feedback: z.union([observationFeedback, drawingFeedback]).optional() }),
        retry.extend({ targets: DesignBuildFailedLookV1Schema.shape.targets,
            feedback: z.union([observationFeedback, drawingFeedback]).optional() }),
    ]),
    source: DesignBuildManifestV1Schema.shape.source,
});

type FailedTargets = NonNullable<DesignBuildFailedLookV1['targets']>;

export function savedDesignBuildProjection(request: SavedDesignBuildRequest) {
    return request.intent === 'try_again' && request.failedLookAt !== undefined ? 'failedLook' : 'manifest';
}

export function failedLookAppliesToView(failedLook: Pick<DesignBuildFailedLookV1, 'targets' | 'viewIds'>, viewId: string): boolean {
    if (failedLook.targets) return failedLook.targets.views.some(({ id }) => id === viewId);
    return failedLook.viewIds.length === 0 || failedLook.viewIds.includes(viewId);
}

export function failedLookViewIds(failedLook: DesignBuildFailedLookV1, views: readonly { id: string }[]) {
    if (failedLook.targets) return failedLook.targets.views.map(({ id }) => id);
    return views.filter(({ id }) => failedLookAppliesToView(failedLook, id)).map(({ id }) => id);
}

export function readSavedDesignBuildRetry(request: SavedDesignBuildRequest, manifest: DesignBuildManifestV1, failedLook?: DesignBuildFailedLookV1) {
    if (request.intent !== 'try_again' || request.failedLookAt === undefined) return undefined;
    const viewIds = failedLook && failedLookViewIds(failedLook, manifest.views);
    if (!failedLook || failedLook.at !== request.failedLookAt || !viewIds?.includes(request.viewId)) {
        throw new PluginError({ code: 'artifact_design_build_picture_not_found' });
    }
    return { sessionId: failedLook.sessionId, targets: failedLook.targets, viewIds };
}

function observationSummary(words: string): string {
    const line = words.trim().replace(/\s+/gu, ' ')
        .replace(/(\p{L})([\p{L}\p{M}]*)/u, (word, first: string, rest: string) =>
            !rest || /\p{Lu}/u.test(rest) ? word : first.toLowerCase() + rest);
    const characters = [...line];
    if (characters.length <= 200) return line;
    const prefix = characters.slice(0, 200).join('');
    const lastSpace = prefix.lastIndexOf(' ');
    return `${characters[200] === ' ' || lastSpace < 0 ? prefix : prefix.slice(0, lastSpace)}…`;
}

type SavedDesignBuild = z.infer<typeof savedDesignBuildAttachmentSchema>['savedBuild'];

/** Written out because the attachment's JSON value is recursive, which an emitted declaration can't infer. */
type PreparedSavedDesignBuildHandoff = {
    source: DesignBuildManifestV1['source'];
    savedBuild: SavedDesignBuild;
    message: {
        text: string;
        attachments: {
            attachmentLocalId: typeof DESIGN_MIX_ATTACHMENT_ID;
            value: ComposerAttachmentAuthorValueV1;
        }[];
    };
};

export function prepareSavedDesignBuildHandoff(
    request: SavedDesignBuildRequest, manifest: DesignBuildManifestV1,
    { onOlderBuild = false, targets }: { onOlderBuild?: boolean; targets?: FailedTargets } = {},
): PreparedSavedDesignBuildHandoff {
    const source = targets ? undefined : manifest.source;

    let text = DESIGN_BUILD_MESSAGE;
    let description: string | undefined;
    let savedBuild: SavedDesignBuild;
    const view = manifest.views.find(item => item.id === request.viewId);
    if (targets) {
        const { designArtifactRef, number, viewId } = request;
        savedBuild = { designArtifactRef, number, viewId, intent: 'try_again', targets };
        text = designBuildRetryInstruction(targets);
    } else if (!view) {
        throw new PluginError({ code: 'artifact_design_build_picture_not_found' });
    } else if (request.intent === 'build_again') {
        const { ref, revision } = request.nextSelection;
        if (ref.serverId !== manifest.design.serverId || ref.artifactId !== manifest.design.artifactId
            || (manifest.selection.kind === 'revision' && revision.bodyVersion <= manifest.selection.revision.bodyVersion)) {
            throw new PluginError({ code: 'design_build_selection_mismatch' });
        }
        text = `The design has changed. Build it again from version ${revision.bodyVersion}.`;
        savedBuild = request;
    } else {
        const { designArtifactRef, number, viewId } = request;
        const address = { designArtifactRef, number, viewId };
        const viewIds = request.intent === 'try_again' ? request.viewIds : undefined;
        if (viewIds) {
            const retained = new Set(manifest.views.map(item => item.id));
            if (viewIds.some(id => !retained.has(id))) {
                throw new PluginError({ code: 'artifact_design_build_picture_not_found' });
            }
        }
        if (hasDrawingFeedback(request)) {
            const mark = { ...request.feedback, drawing: normalizeDesignBuildDrawing(request.feedback.drawing) };
            if (!view[mark.side]) throw new PluginError({ code: 'artifact_design_build_picture_not_found' });
            text = mark.text;
            if (onOlderBuild) description = `On Built ${request.number}`;
            savedBuild = { ...address, intent: request.intent, ...(viewIds ? { viewIds } : {}), feedback: mark };
        } else if (request.feedback?.kind === 'observation') {
            const { observationId } = request.feedback;
            const observation = manifest.observations?.find(item => item.viewId === view.id && item.id === observationId);
            if (!observation) throw new PluginError({ code: 'design_build_observation_not_found' });
            if (request.intent === 'repair') {
                const summary = observationSummary(observation.text);
                text = `Repair this: ${summary}${/[.!?\u2026]$/u.test(summary) ? '' : '.'}`;
            }
            savedBuild = { ...address, intent: request.intent, feedback: { kind: 'observation', observation } };
        } else {
            savedBuild = { ...address, intent: request.intent, ...(viewIds ? { viewIds } : {}) };
        }
    }

    const value = { intent: DESIGN_AUTOMATIC_BUILD_INTENT, savedBuild, ...(source ? { source } : {}) } as const;
    const attachment = {
        value,
        key: computeCanonicalDomainSeparatedDigest('design.saved-build.attachment.v1', [JSON.stringify(value)]),
        presentation: { label: 'Design selection', icon: 'preview' as const, ...(description ? { description } : {}) },
    };
    const parsed = ProtocolComposerAttachmentAuthorValueV1Schema.safeParse(attachment);
    if (!parsed.success) throw new PluginError({ code: 'attachment_too_large' });
    return {
        source,
        savedBuild,
        message: { text, attachments: [{ attachmentLocalId: DESIGN_MIX_ATTACHMENT_ID, value: parsed.data }] },
    };
}

function interrupted(code: string): boolean {
    return code === 'aborted' || isActionOutcomeUnknownErrorCodeV1(code);
}

export function designBuildSendSettlement(result: unknown): 'sent' | 'refused' | 'pending' {
    if (isPluginActionApprovalRequestCreated(result)) return 'pending';
    const parsed = SessionInputHandoffResultV1Schema.safeParse(result);
    if (!parsed.success) return 'pending';
    const handoff = parsed.data;
    switch (handoff.kind) {
        case 'approvalPending': return 'pending';
        case 'failed': return interrupted(handoff.failure.errorCode) || handoff.failure.effectAttempted === true ? 'pending' : 'refused';
        case 'sendResult':
            if ('status' in handoff.result && handoff.result.status === 'outcomeUnknown') return 'pending';
            return 'status' in handoff.result && handoff.result.status === 'rejected' ? 'refused' : 'sent';
        case 'unavailable':
        case 'cancelled':
        case 'selectionRequired': return 'refused';
        default: return 'pending';
    }
}

export function designBuildSendWasDefinitelyRefused(error: unknown): boolean {
    return isPluginError(error) && !interrupted(error.code) && error.data.effectAttempted === false;
}

import { z } from 'zod';
import { defineComposerAttachment, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, parsePluginHostActionInvocation, SESSION_INPUT_HANDOFF_ACTION_ID_V1, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { CanvasEditProposeInputV1Schema } from '@happier-dev/plugin-sdk/actions';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { PluginSessionInputIdempotencyKeyV1Schema } from '@happier-dev/plugin-sdk/sessions';

import { DesignRepoBuildSelectionV1Schema } from '../artifacts/designBuildManifestV1.js';
import { encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { designId } from '../artifacts/designMarkup.js';
import { DesignBreakpointProjectionSchema, DesignTokenModesV1Schema } from '../artifacts/designSystemV1.js';
import { designPartName } from '../artifacts/designLayerNames.js';
import { collectDesignLayerSubtree, DesignFrameV1Schema, type DesignFrameV1, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { DesignExploreAttachmentValueSchema, designExploreDispatchContext, DesignPanelKeepSchema } from '../artifacts/designExplore.js';
import { designPanelVariantRevisionKey } from '../workflows/designPanelResults.js';
import { DESIGN_EXPLORE_RENDERER } from '../ui/designPage.js';
import { DESIGN_ACTION_IDS as ids, designActionName } from './designActionIds.js';
import { conflict, defineDesignAccountAction, designActionJsonSchema, designArtifactRef, designArtifactRevision,
    designRepoWorkRef, designRepoSaveBasis, designWorkMutation, openDesignWorkRevision, save, saveDesignPackageContent } from './designActions.js';
import { proposeCanvasEdit } from './designProposalActions.js';
import { designLivePageRoundAttachment, designLivePageRoundInstruction, designVisitorTestAttachment, designVisitorTestSelection, visitorTestImplementMessage } from './designVisitorTest.js';
import { DESIGN_AUTOMATIC_BUILD_INTENT, DESIGN_EXPLORE_INTENT, DESIGN_MIX_ATTACHMENT_ID } from './designAttachmentIds.js';
import { designBuildFollowupInstruction, designBuildRetryInstruction, DESIGN_BUILD_INSTRUCTION, RESTRICTED_DESIGN_BUILD_INSTRUCTION } from './designBuildInstruction.js';
import { sendSavedDesignBuildHandoff } from './sendSavedDesignBuildHandoff.js';
import { prepareSavedDesignBuildHandoff, savedDesignBuildAttachmentSchema, savedDesignBuildRequestSchema } from './savedDesignBuildHandoff.js';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import {
    designImplementMessage,
    displayedSelection,
    displayedSelectionLabels,
    intentNotes,
    mixInstruction as instruction,
    mixReference,
    prepareMix,
    prepareMixMedia,
    refuseMix as refuse,
    unavailableAsset,
    variantReference,
    type MixInput,
    type PinnedFrame,
} from './designMixDraft.js';
export { DESIGN_MIX_ATTACHMENT_ID } from './designAttachmentIds.js';
export { designImplementMessage, prepareMix, prepareMixMedia } from './designMixDraft.js';

const authoredVariants = z.array(variantReference.extend({ instruction }));
const buildViews = z.strictObject({
    modeIds: z.array(designId),
    viewports: z.array(z.strictObject({ id: designId, width: z.number().int().positive(), height: z.number().int().positive() })),
});
const draftBundle = z.object({
    destination: z.object({
        frame: DesignFrameV1Schema,
        tokens: DesignTokenModesV1Schema,
        assetIds: z.array(designId),
        viewports: buildViews.shape.viewports,
    }),
});
const mixAttachmentValue = mixReference.extend({
    repoSelection: DesignRepoBuildSelectionV1Schema.optional(),
    intent: z.enum(['mix', DESIGN_AUTOMATIC_BUILD_INTENT]).optional(),
    intentNotes,
    displayedSelection: displayedSelection.optional(),
    authoredInstructions: instruction,
    unsaved: z.literal(true).optional(),
    views: buildViews.optional(),
    bundle: z.json().optional(),
    bundleStatus: z.literal('attachment_limit').optional(),
});
const selectedLayers = {
    frameId: designId,
    expectedFrameRevision: z.number().int().positive(),
    nodeIds: z.array(designId).min(1),
    viewportId: z.optional(designId),
    modeId: z.optional(designId),
};
const attachmentValue = z.union([
    mixAttachmentValue,
    designVisitorTestAttachment,
    designLivePageRoundAttachment,
    savedDesignBuildAttachmentSchema,
    DesignExploreAttachmentValueSchema,
    z.strictObject({ ...selectedLayers, ref: designArtifactRef, expectedRevision: designArtifactRevision }),
    z.strictObject({ ...selectedLayers, ref: designRepoWorkRef, repoSaveBasis: designRepoSaveBasis,
        confirmUnsupportedMarkup: designWorkMutation.confirmUnsupportedMarkup }),
]);
const mixShape = { ...mixReference.shape, variants: authoredVariants, instruction };
const applyInput = z.strictObject({
    ...mixShape,
    variants: authoredVariants.min(1),
    proposal: z.strictObject({
        parentMessageRef: CanvasEditProposeInputV1Schema.shape.parentMessageRef,
        localId: CanvasEditProposeInputV1Schema.shape.localId,
    }).optional(),
});
const handoffTarget = {
    sessionId: designId,
    idempotencyKey: PluginSessionInputIdempotencyKeyV1Schema,
};
const handoffInput = z.union([z.strictObject({
    ...mixShape,
    intentNotes,
    repoSelection: DesignRepoBuildSelectionV1Schema.optional(),
    draftFrame: DesignFrameV1Schema.optional(),
    draftRound: z.number().int().positive().optional(),
    breakpointProjection: DesignBreakpointProjectionSchema.optional(),
    displayedSelection: displayedSelection.optional(),
    ...handoffTarget,
}), z.strictObject({ visitorTest: designVisitorTestSelection, ...handoffTarget }),
    z.strictObject({ savedBuild: savedDesignBuildRequestSchema, repairAt: z.int().nonnegative().optional(), ...handoffTarget })]);

export const DESIGN_MIX_ATTACHMENT = defineComposerAttachment({
    title: { key: 'plugins.design.text.designSelection', fallback: 'Design selection' },
    icon: 'preview',
    cardinality: 'one',
    display: { kind: 'badge' },
    preview: { kind: 'surface', renderer: { renderer: DESIGN_EXPLORE_RENDERER }, presentation: 'popover' },
    value: {
        parse: value => attachmentValue.parse(value), safeParse: value => attachmentValue.safeParse(value),
        jsonSchema: designActionJsonSchema(attachmentValue),
    },
    runtime: {
        async resolveForDispatch({ attachments }, invocation) {
            const buildInstruction = invocation.requesterAccountSignInUnavailable
                ? `${DESIGN_BUILD_INSTRUCTION}\n\n${RESTRICTED_DESIGN_BUILD_INSTRUCTION}`
                : DESIGN_BUILD_INSTRUCTION;
            return { attachments: attachments.map(({ instanceId, value }) => {
                const { context, instruction } = designAttachmentForDispatch(value, buildInstruction);
                return {
                    instanceId, status: 'ready' as const, context: JSON.stringify(context),
                    ...(instruction ? { instruction } : {}),
                };
            }) };
        },
    },
});

function designAttachmentForDispatch(value: z.infer<typeof attachmentValue>, buildInstruction: string) {
    if ('intent' in value && value.intent === DESIGN_EXPLORE_INTENT) return {
        context: designExploreDispatchContext(value),
        instruction: `Draw new designs side by side with ${designActionName(ids.panelStart)} in this Session. `
            + 'Pass sessionId, mode, previous and any keep from the reference, and the exact message as note, even if it is empty. '
            + 'Leave project files as they are.',
    };
    if ('intent' in value && value.intent === 'draw_another_page_round') return { context: value, instruction: designLivePageRoundInstruction };
    if ('savedBuild' in value) {
        const { savedBuild } = value;
        const followup = savedBuild.intent === 'try_again' && savedBuild.targets
            ? designBuildRetryInstruction(savedBuild.targets)
            : designBuildFollowupInstruction(savedBuild.intent === 'try_again' ? savedBuild.viewIds : undefined);
        return { context: value, instruction: `${followup}\n\n${buildInstruction}` };
    }
    if ('destination' in value && value.intent === DESIGN_AUTOMATIC_BUILD_INTENT) return {
        context: automaticBuildDispatchContext(value), instruction: buildInstruction,
    };
    return { context: value };
}

function automaticBuildDispatchContext(value: z.infer<typeof mixAttachmentValue>) {
    if (!value.unsaved) {
        return { ...value, selection: value.repoSelection ?? { kind: 'revision', revision: value.destination.revision } };
    }
    const { destination: { frame, tokens, assetIds, viewports } } = draftBundle.parse(value.bundle);
    const { frameId, frameRevision } = value.destination;
    const work: DesignWorkV1 = {
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: [frameId],
        nodes: { [frameId]: { kind: 'frame', title: frameId, children: [] } },
        frames: { [frameId]: { ...frame, frameRevision } },
        viewports: viewports.map(viewport => ({ ...viewport, name: viewport.id })),
        themeModes: tokens, assets: assetIds,
    };
    return { ...value, selection: { kind: 'mix', work } };
}

function createPinnedDesignFrameReader(context: PluginAccountActionContext, readAssets = false) {
    const reads = new Map<string, ReturnType<typeof openDesignWorkRevision>>();
    return async (address: PinnedFrame, prepareSnapshotRewrite = false) => {
        const { ref, revision, frameId, frameRevision } = address;
        const key = designPanelVariantRevisionKey({ ...ref, revision });
        let pending = reads.get(key);
        if (!pending) {
            pending = openDesignWorkRevision(context, ref, revision, prepareSnapshotRewrite
                ? { purpose: 'edit', prepareSnapshotRewrite: true } : readAssets ? undefined : { includeAssets: false });
            reads.set(key, pending);
        }
        const basis = await pending;
        const frame = Object.hasOwn(basis.work.frames, frameId) ? basis.work.frames[frameId] : undefined;
        if (frame?.frameRevision !== frameRevision) {
            conflict(revision, basis.artifact.revision, frame?.frameRevision);
        }
        return { ...basis, frame };
    };
}

export async function resolveDesignPanelKeep(context: PluginAccountActionContext,
    references: readonly z.infer<typeof DesignPanelKeepSchema>[]) {
    const read = createPinnedDesignFrameReader(context);
    const selected = await Promise.all(references.map(async reference => {
        const { artifact, frame } = await read(reference);
        const title = typeof artifact.header.title === 'string' ? artifact.header.title : 'Design';
        return reference.nodeIds.map(nodeId => {
            const subtree = collectDesignLayerSubtree(frame.layerTree, nodeId);
            const name = designPartName(frame, nodeId);
            return { line: { name, designName: title, text: `Keep ${name} from ${title} as inspiration.` }, content: subtree };
        });
    }));
    return { partLines: selected.flatMap(parts => parts.map(part => part.line)),
        content: selected.flatMap(parts => parts.map(part => part.content)) };
}

async function openMix(context: PluginAccountActionContext, input: MixInput, purpose: 'apply' | 'handoff') {
    const read = createPinnedDesignFrameReader(context);
    // Queue the destination first so a source at the same pin reuses its decoded Work.
    const [destination, ...sources] = await Promise.all([
        read(input.destination, purpose === 'apply'), ...input.variants.map(source => read(source)),
    ]);
    return { destination: destination!, sources };
}

function authoredInstructions(input: MixInput): string {
    return [input.instruction, ...input.variants.flatMap((variant, index) =>
        variant.instruction ? [`Variant ${index + 1}: ${variant.instruction}`] : [])].filter(Boolean).join('\n');
}

function proposalAnchor(frame: DesignFrameV1, input: MixInput): string {
    const target = input.variants[0]!.selections[0]!.target;
    const nodeId = target.kind === 'replace' ? target.nodeId : target.parentId ?? frame.layerTree.roots[0];
    if (nodeId === undefined) refuse('design_mix_proposal_target_unavailable', 'Select a destination layer with a Design discussion.');
    return nodeId;
}

/** Everything the session gets, read from what is sent. A field the request leaves out has no row. */
const implementFields = [
    { path: 'destination.ref', title: { key: 'plugins.design.text.design', fallback: 'Design' } }, { path: 'destination.revision.bodyVersion', title: { key: 'plugins.design.text.revision', fallback: 'Version' } },
    { path: 'displayedSelection', title: { key: 'plugins.design.text.designSelection', fallback: 'Design selection' }, valueLabels: displayedSelectionLabels },
    { path: 'sessionId', title: { key: 'bundledPlugins.shared.session', fallback: 'Session' } }, { path: 'instruction', title: { key: 'plugins.design.text.instruction', fallback: 'Instruction' } },
    { path: 'variants.[].ref', title: { key: 'plugins.design.text.withPartsFrom', fallback: 'With parts from' } }, { path: 'variants.[].instruction', title: { key: 'plugins.design.text.aboutThoseParts', fallback: 'About those parts' } },
    { path: 'intentNotes', title: { key: 'plugins.design.text.designNotes', fallback: 'Design notes' } },
];

export const designMixActions = {
    [ids.mixApply]: {
        ...defineDesignAccountAction(ids.mixApply, { key: 'plugins.design.actions.mix.apply', fallback: 'Apply Design mix' }, applyInput, true, async (input, context): Promise<JsonValue> => {
            const opened = await openMix(context, input, 'apply');
            const { destination } = opened;
            const prepared = prepareMix(input, opened);
            if (input.proposal) {
                if (prepared.media) unavailableAsset(prepared.media.firstMissingPart);
                const { ref, revision, frameId, frameRevision } = input.destination;
                const rationale = authoredInstructions(input);
                const result = await proposeCanvasEdit(CanvasEditProposeInputV1Schema.parse({
                    ...input.proposal, target: { v: 1, ref, baseRevision: revision, frameId,
                        frameRevision, nodeId: proposalAnchor(destination.frame, input),
                        ...(destination.frame.viewportId ? { viewportId: destination.frame.viewportId } : {}),
                        ...(destination.frame.modeId ? { modeId: destination.frame.modeId } : {}),
                    }, operations: prepared.operations, ...(rationale ? { rationale } : {}),
                }), context);
                return isPluginActionApprovalRequestCreated(result) ? result : { kind: 'proposed', result, mappings: prepared.mappings };
            }
            const basis = { ...destination, artifact: { ...destination.artifact, revision: input.destination.revision } };
            let saved;
            if (prepared.media) {
                const read = createPinnedDesignFrameReader(context, true);
                const existing = destination.media ? (await read(input.destination)).media : undefined;
                const media = await prepareMixMedia(prepared.work, prepared.media, existing,
                    async (source, assetId) => (await read(source)).media?.assets.get(assetId));
                saved = await saveDesignPackageContent(context, basis.artifact, encodeDesignPackageV1({
                    snapshot: JSON.stringify(media.snapshot), assets: [...media.assets.values()], fontFaces: media.fontFaces,
                }), undefined, input.destination.ref.serverId);
            } else {
                saved = await save(context, basis, prepared.work);
            }
            return { kind: 'applied', ...saved, frameRevision: prepared.frame.frameRevision, mappings: prepared.mappings };
        }, { invokingUi: true, changesAccount: { op: 'not', predicate: { op: 'truthy', path: 'proposal.parentMessageRef' } } }),
        confirmVerb: { key: 'plugins.design.text.apply', fallback: 'Apply' },
        confirmation: { title: { key: 'plugins.design.text.applyThesePartsQuestion', fallback: 'Apply these parts?' }, body: { key: 'plugins.design.text.theDesignGetsANewRevisionIn', fallback: 'The design gets a new version.' }, confirmLabel: { key: 'plugins.design.text.apply', fallback: 'Apply' } },
    },
    [ids.mixHandoff]: {
        ...defineDesignAccountAction(ids.mixHandoff, { key: 'plugins.design.actions.mix.handoff', fallback: 'Send Design mix to agent' }, handoffInput, true, async (input, context) => {
            const targets = context.sessionTargetsV1?.targets;
            const session = targets?.length === 1 ? targets[0] : undefined;
            const visitorTest = 'visitorTest' in input ? input.visitorTest : undefined;
            const serverId = 'savedBuild' in input ? input.savedBuild.designArtifactRef.serverId
                : 'visitorTest' in input ? input.visitorTest.environment.serverId : input.destination.ref.serverId;
            if (!session || session.serverId !== serverId || visitorTest?.versions.some(({ selection }) => selection.ref.serverId !== serverId)) {
                refuse('session_target_unavailable', 'Select a Session on the same Home as the selected Design.');
            }
            const send = async (message: Pick<ReturnType<typeof designImplementMessage>, 'text' | 'attachments'> | ReturnType<typeof visitorTestImplementMessage> | ReturnType<typeof prepareSavedDesignBuildHandoff>['message']) => {
                const request = parsePluginHostActionInvocation(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
                    v: 1, sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [session] } },
                    delivery: 'send', idempotencyKey: input.idempotencyKey, input: message,
                });
                const result = await context.services.actions.execute(request.actionId, request.input, { signal: context.signal });
                return projectNativeJsonValueForTransport(result);
            };
            if ('savedBuild' in input) return sendSavedDesignBuildHandoff(input, session.sessionId, context, send);
            if ('visitorTest' in input) {
                const read = createPinnedDesignFrameReader(context);
                await Promise.all(input.visitorTest.versions.map(({ selection }) => read(selection)));
                return send(visitorTestImplementMessage(input.visitorTest));
            }
            if (input.draftFrame ? input.variants.length || input.draftFrame.frameId !== input.destination.frameId : input.draftRound !== undefined) {
                refuse('design_invalid_edit', 'Send the selected draft on its original frame.');
            }
            if (input.repoSelection && (input.draftFrame || input.variants.length)) {
                refuse('design_invalid_edit', 'Send the saved repository frame for this revision.');
            }
            const opened = await openMix(context, input, 'handoff');
            const mix = input.variants.length ? prepareMix(input, opened) : undefined;
            if (mix?.media) unavailableAsset(mix.media.firstMissingPart);
            const composed = mix ?? opened.destination;
            const references = {
                destination: input.destination,
                variants: input.variants.map(({ instruction: _instruction, ...variant }) => variant),
                ...(input.intentNotes === undefined ? {} : { intentNotes: input.intentNotes }),
                ...(input.repoSelection ? { repoSelection: input.repoSelection } : {}),
            };
            const message = designImplementMessage(references, { ...composed, breakpointProjection: input.breakpointProjection },
                { selection: input.displayedSelection, instructions: authoredInstructions(input), draftRound: input.draftRound }, input.draftFrame);
            return send(message);
        }, { changesAccount: { op: 'and', all: [
            { op: 'truthy', path: 'savedBuild.feedback' },
            { op: 'not', predicate: { op: 'eq', path: 'savedBuild.intent', value: 'try_again' } },
        ] } }),
        confirmVerb: { key: 'plugins.design.built.buildThis', fallback: 'Build this' },
        confirmation: { title: { key: 'plugins.design.text.implementThisDesignQuestion', fallback: 'Build this design?' }, body: { key: 'plugins.design.text.thisSessionGetsTheDesignAndStarts', fallback: 'This session gets the design and starts building it.' }, confirmLabel: { key: 'plugins.design.built.buildThis', fallback: 'Build this' }, inputFields: implementFields,
            variant: { when: { op: 'truthy' as const, path: 'draftFrame' }, title: { key: 'plugins.design.text.implementThisUnsavedRoundQuestion', fallback: 'Build this unsaved round?' },
                body: { key: 'plugins.design.text.thisSessionGetsARoundThatIsnt', fallback: 'This session gets a round that isn’t saved in the design, and starts building it.' }, confirmLabel: { key: 'plugins.design.built.buildThis', fallback: 'Build this' }, inputFields: implementFields } },
        sessionTarget: { field: 'sessionId', cardinality: 'one' } as const,
    },
};

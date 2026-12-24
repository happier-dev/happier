import { z } from 'zod/v4';
import { defineComposerAttachment, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, parsePluginHostActionInvocation, SESSION_INPUT_HANDOFF_ACTION_ID_V1, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    DESIGN_LAYER_EDIT_BATCH_LIMIT_V1,
} from '@happier-dev/plugin-sdk/resources';
import { CanvasEditProposeInputV1Schema } from '@happier-dev/plugin-sdk/actions';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport, ProtocolComposerAttachmentAuthorValueV1Schema } from '@happier-dev/plugin-sdk/protocol';
import { PluginSessionInputIdempotencyKeyV1Schema } from '@happier-dev/plugin-sdk/sessions';

import { designId } from '../artifacts/designMarkup.js';
import { buildDesignHandoffBundle } from '../artifacts/designExport.js';
import { designPartName } from '../artifacts/designLayerNames.js';
import { collectDesignLayerSubtree, copyDesignLayerParameters, editDesignWorkLayers, remapDesignLayerCopy, DesignFrameV1Schema, type DesignLayerEditV1, type DesignFrameV1, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { DesignExploreAttachmentValueSchema, designExploreDispatchContext, DesignPanelKeepSchema, DesignPinnedFrameSchema as pinnedFrame } from '../artifacts/designExplore.js';
import { designPanelVariantRevisionKey } from '../workflows/designPanelResults.js';
import { DESIGN_EXPLORE_RENDERER } from '../ui/designPage.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { completed, conflict, defineDesignAccountAction, designAccountActionSurfaces, designActionJsonSchema, designArtifactRef, designArtifactRevision,
    designRepoWorkRef, designRepoSaveBasis, designWorkMutation, openDesignWorkRevision, save } from './designActions.js';
import { proposeCanvasEdit } from './designProposalActions.js';
import { DESIGN_MIX_ATTACHMENT_ID } from './designAttachmentIds.js';
export { DESIGN_MIX_ATTACHMENT_ID } from './designAttachmentIds.js';

const instruction = z.string().trim().min(1).optional();
const variantReference = pinnedFrame.extend({
    selections: z.array(z.strictObject({
        nodeId: designId,
        target: z.discriminatedUnion('kind', [
            z.strictObject({ kind: z.literal('insert'), parentId: z.nullable(designId), index: z.number().int().nonnegative() }),
            z.strictObject({ kind: z.literal('replace'), nodeId: designId }),
        ]),
    })).min(1),
});
const mixReference = z.strictObject({
    destination: pinnedFrame,
    variants: z.array(variantReference),
});
const authoredVariants = z.array(variantReference.extend({ instruction }));
const intentNote = z.string().trim().min(1).max(512).optional();
const intentNotes = z.strictObject({
    responsive: intentNote, interactions: intentNote, states: intentNote, notes: intentNote,
}).optional();
const mixAttachmentValue = mixReference.extend({
    intent: z.literal('mix').optional(),
    intentNotes,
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
const handoffInput = z.strictObject({
    ...mixShape,
    intentNotes,
    draftFrame: DesignFrameV1Schema.optional(),
    sessionId: designId,
    idempotencyKey: PluginSessionInputIdempotencyKeyV1Schema,
});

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
        async resolveForDispatch({ attachments }) {
            return { attachments: attachments.map(({ instanceId, value }) => ({
                instanceId, status: 'ready' as const,
                context: JSON.stringify('intent' in value && value.intent === 'explore'
                    ? designExploreDispatchContext(value) : value),
            })) };
        },
    },
});

type PinnedFrame = z.infer<typeof pinnedFrame>;
type MixSelection = z.infer<typeof variantReference>['selections'][number];
type MixInput = Readonly<{
    destination: PinnedFrame;
    variants: readonly Readonly<PinnedFrame & { selections: readonly MixSelection[]; instruction?: string }>[];
    instruction?: string;
}>;
type MixFrame = Readonly<{ work: DesignWorkV1; frame: DesignFrameV1 }>;

function refuse(code: string, message: string, details?: JsonValue): never {
    throw new PluginError({ code, message, ...(details === undefined ? {} : { details }) });
}

function createPinnedDesignFrameReader(context: PluginAccountActionContext) {
    const reads = new Map<string, ReturnType<typeof openDesignWorkRevision>>();
    return async (address: PinnedFrame, prepareSnapshotRewrite = false) => {
        const { ref, revision, frameId, frameRevision } = address;
        const key = designPanelVariantRevisionKey({ ...ref, revision });
        let pending = reads.get(key);
        if (!pending) {
            pending = openDesignWorkRevision(context, ref, revision, prepareSnapshotRewrite
                ? { prepareSnapshotRewrite: true } : { includeAssets: false });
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

export function prepareMix(input: MixInput, opened: { destination: MixFrame; sources: readonly MixFrame[] }) {
    const { destination, sources } = opened;
    const frame = destination.frame;
    const tree = frame.layerTree;
    const operations: Extract<DesignLayerEditV1, { op: 'insert_layers' | 'delete' }>[] = [];
    const mappings: { source: PinnedFrame; nodeId: string; insertedNodeId: string }[] = [];

    const childLists = new Map<string | null, string[]>([[null, [...tree.roots]]]);
    const parents = new Map(tree.roots.map(id => [id, null as string | null]));
    for (const [id, node] of Object.entries(tree.nodes)) {
        if (node.kind === 'element') {
            childLists.set(id, [...node.children]);
            for (const child of node.children) parents.set(child, id);
        }
    }

    // Repeat submissions produce the same proposal content and inserted identities for the exact selection.
    const stem = computeCanonicalDomainSeparatedDigest('design.mix.layers.v1', [
        JSON.stringify(input.destination), JSON.stringify(input.variants.map(({ instruction: _instruction, ...variant }) => variant)),
    ]);
    for (const [index, variant] of input.variants.entries()) {
        const source = sources[index]!;
        for (const { nodeId, target } of variant.selections) {
            const { ref, revision, frameId, frameRevision } = variant;
            const sourcePin = { ref, revision, frameId, frameRevision };
            const part = { source: sourcePin, nodeId };
            if (source.frame.stylesheet && source.frame.stylesheet !== frame.stylesheet) {
                refuse('design_mix_styles_unavailable', 'The selected frame has a stylesheet that cannot be carried into this destination.', part);
            }
            const subtree = collectDesignLayerSubtree(source.frame.layerTree, nodeId);
            // Asset ids are local to the opened Work package. A matching id in a
            // different Work cannot establish custody of the same bytes.
            if (source.work !== destination.work
                && Object.values(subtree.nodes).some(layer => layer.kind === 'element' && layer.assetId !== undefined)) {
                refuse('design_mix_asset_unavailable', 'The selected layer needs an asset that is unavailable in the destination.', part);
            }
            const { layerTree: copied, parameterCopies } = remapDesignLayerCopy(subtree, index => `mix-${stem}-${mappings.length}-${index}`);
            const copiedParameters = copyDesignLayerParameters(source.work.parameters, parameterCopies);
            if (source.work !== destination.work && copiedParameters.some(parameter =>
                parameter.kind === 'image' && parameter.defaultAssetId !== undefined)) {
                refuse('design_mix_asset_unavailable', 'The selected layer needs an asset that is unavailable in the destination.', part);
            }
            let parentId: string | null;
            let position: number;
            if (target.kind === 'replace') {
                const parent = parents.get(target.nodeId);
                if (parent === undefined) refuse('design_invalid_edit', 'The layer to replace is missing.');
                parentId = parent;
                position = childLists.get(parentId)!.indexOf(target.nodeId);
                if (position < 0) refuse('design_invalid_edit', 'The layer to replace is no longer at this position.');
                operations.push({ op: 'delete', nodeId: target.nodeId });
            } else {
                parentId = target.parentId;
                position = target.index;
            }
            const siblings = childLists.get(parentId);
            if (!siblings || position > siblings.length) {
                refuse('design_invalid_edit', 'The insertion position is outside the destination parent.');
            }
            const insertedNodeId = copied.roots[0]!;
            siblings.splice(position, target.kind === 'replace' ? 1 : 0, insertedNodeId);
            operations.push({ op: 'insert_layers', parentId, index: position, layerTree: copied, ...(copiedParameters.length ? { copiedParameters } : {}) });
            mappings.push({ ...part, insertedNodeId });
        }
    }
    if (operations.length > DESIGN_LAYER_EDIT_BATCH_LIMIT_V1) {
        refuse('design_invalid_edit', 'The Mix exceeds the Design layer edit batch limit.');
    }
    const next = editDesignWorkLayers(destination.work, frame.frameId, operations, input.destination.revision.bodyVersion + 1).work;
    return { work: next, frame: next.frames[frame.frameId]!, operations, mappings };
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
    { path: 'destination.ref', title: { key: 'plugins.design.text.design', fallback: 'Design' } }, { path: 'destination.revision.bodyVersion', title: { key: 'plugins.design.text.revision', fallback: 'Revision' } },
    { path: 'sessionId', title: { key: 'bundledPlugins.shared.session', fallback: 'Session' } }, { path: 'instruction', title: { key: 'plugins.design.text.instruction', fallback: 'Instruction' } },
    { path: 'variants.[].ref', title: { key: 'plugins.design.text.withPartsFrom', fallback: 'With parts from' } }, { path: 'variants.[].instruction', title: { key: 'plugins.design.text.aboutThoseParts', fallback: 'About those parts' } },
    { path: 'intentNotes', title: { key: 'plugins.design.text.designNotes', fallback: 'Design notes' } },
];

export const designMixActions = {
    [ids.mixApply]: {
        ...defineDesignAccountAction(ids.mixApply, { key: 'plugins.design.actions.mix.apply', fallback: 'Apply Design mix' }, applyInput, true, async (input, context): Promise<JsonValue> => {
            const { ref } = input.destination;
            const opening = openMix(context, input, 'apply');
            const readingAudience = Promise.allSettled([ref.serverId === context.accountScope?.serverId
                ? context.services.actions.execute('artifact.access.grants.list', { artifactId: ref.artifactId }, { signal: context.signal })
                : Promise.resolve(null)]);
            const opened = await opening;
            const { destination } = opened;
            const prepared = prepareMix(input, opened);
            const [grants] = await readingAudience;
            if (grants.status === 'rejected') throw grants.reason;
            const audience = completed(grants.value!);
            if (audience.grants.some(({ principal }) => principal.kind === 'team' || principal.kind === 'group')) {
                if (!input.proposal) refuse('design_mix_proposal_required', 'Give this shared Mix a proposal identity.');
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
            const saved = await save(context, basis, prepared.work);
            return { kind: 'applied', ...saved, frameRevision: prepared.frame.frameRevision, mappings: prepared.mappings };
        }, { invokingUi: true, confirmInUi: true, surfaces: [...designAccountActionSurfaces] }),
        confirmVerb: { key: 'plugins.design.text.apply', fallback: 'Apply' },
        confirmation: { title: { key: 'plugins.design.text.applyThesePartsQuestion', fallback: 'Apply these parts?' }, body: { key: 'plugins.design.text.theDesignGetsANewRevisionIn', fallback: 'The design gets a new revision. In a shared design it becomes a proposal instead.' }, confirmLabel: { key: 'plugins.design.text.apply', fallback: 'Apply' } },
    },
    [ids.mixHandoff]: {
        ...defineDesignAccountAction(ids.mixHandoff, { key: 'plugins.design.actions.mix.handoff', fallback: 'Send Design mix to agent' }, handoffInput, true, async (input, context) => {
            const targets = context.sessionTargetsV1?.targets;
            const session = targets?.length === 1 ? targets[0] : undefined;
            if (!session || session.serverId !== input.destination.ref.serverId) {
                refuse('session_target_unavailable', 'Select a Session on the same Home as the selected Design.');
            }
            if (input.draftFrame && (input.variants.length || input.draftFrame.frameId !== input.destination.frameId)) {
                refuse('design_invalid_edit', 'Send the selected draft on its original frame.');
            }
            const opened = await openMix(context, input, 'handoff');
            const composed = input.variants.length ? prepareMix(input, opened) : opened.destination;
            const references = {
                destination: input.destination,
                variants: input.variants.map(({ instruction: _instruction, ...variant }) => variant),
                ...(input.intentNotes === undefined ? {} : { intentNotes: input.intentNotes }),
            };
            const bundle = { destination: buildDesignHandoffBundle(composed.work, input.draftFrame ?? composed.frame) };
            const attachment = {
                value: { ...references, bundle },
                key: computeCanonicalDomainSeparatedDigest('design.mix.attachment.v1', [
                    JSON.stringify(references), ...(input.draftFrame ? [JSON.stringify(input.draftFrame)] : []),
                ]),
                presentation: { label: 'Design selection', icon: 'preview' },
            };
            const inline = ProtocolComposerAttachmentAuthorValueV1Schema.safeParse(attachment).success;
            if (!inline && input.draftFrame) {
                refuse('attachment_too_large', 'This draft is too large to attach.');
            }
            if (!inline && input.variants.length) {
                refuse('design_mix_apply_first', 'Apply this Mix before sending it to the agent.');
            }
            // An already-saved frame can be opened by its exact revision.
            const value = inline ? attachment : { ...attachment, value: { ...references, bundleStatus: 'attachment_limit' } };
            const { bodyVersion } = input.destination.revision;
            const version = input.draftFrame ? `This is an unsaved round, drawn from revision ${bodyVersion}.`
                : input.variants.length ? `This is revision ${bodyVersion} with parts from other designs mixed in.` : `This is revision ${bodyVersion}.`;
            const text = ['Build the attached design in this project’s code. The design is the reference, so leave it as it is.', version, authoredInstructions(input)].filter(Boolean).join('\n\n');
            const request = parsePluginHostActionInvocation(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
                v: 1, sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [session] } },
                delivery: 'send', idempotencyKey: input.idempotencyKey,
                input: { text, attachments: [{ attachmentLocalId: DESIGN_MIX_ATTACHMENT_ID, value }] },
            });
            const result = await context.services.actions.execute(request.actionId, request.input, { signal: context.signal });
            return projectNativeJsonValueForTransport(result);
        }, { confirmInUi: true, surfaces: [...designAccountActionSurfaces] }),
        confirmVerb: { key: 'plugins.design.text.implement', fallback: 'Implement' },
        confirmation: { title: { key: 'plugins.design.text.implementThisDesignQuestion', fallback: 'Implement this design?' }, body: { key: 'plugins.design.text.thisSessionGetsTheDesignAndStarts', fallback: 'This session gets the design and starts building it.' }, confirmLabel: { key: 'plugins.design.text.implement', fallback: 'Implement' }, inputFields: implementFields,
            variant: { when: { op: 'truthy' as const, path: 'draftFrame' }, title: { key: 'plugins.design.text.implementThisUnsavedRoundQuestion', fallback: 'Implement this unsaved round?' },
                body: { key: 'plugins.design.text.thisSessionGetsARoundThatIsnt', fallback: 'This session gets a round that isn’t saved in the design, and starts building it.' }, confirmLabel: { key: 'plugins.design.text.implement', fallback: 'Implement' }, inputFields: implementFields } },
        sessionTarget: { field: 'sessionId', cardinality: 'one' } as const,
    },
};

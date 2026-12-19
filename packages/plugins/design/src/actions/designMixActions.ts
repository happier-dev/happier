import { z } from 'zod/v4';
import { defineComposerAttachment, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { SessionInputHandoffInputV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import {
    CanvasArtifactRefV1Schema, DESIGN_LAYER_EDIT_BATCH_LIMIT_V1,
} from '@happier-dev/plugin-sdk/resources';
import { CanvasEditProposeInputV1Schema } from '@happier-dev/plugin-sdk/actions';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport, ProtocolComposerAttachmentAuthorValueV1Schema } from '@happier-dev/plugin-sdk/protocol';
import { PluginSessionInputIdempotencyKeyV1Schema } from '@happier-dev/plugin-sdk/sessions';

import { designId, type DesignLayerTreeV1 } from '../artifacts/designMarkup.js';
import { buildDesignHandoffBundle } from '../artifacts/designExport.js';
import { collectDesignLayerSubtree, copyDesignLayerParameters, editDesignWorkLayers, remapDesignLayerCopy, type DesignLayerEditV1, type DesignFrameV1 } from '../artifacts/designWorkV1.js';
import { designPanelVariantRevisionKey } from '../workflows/designPanelResults.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { completed, conflict, defineDesignAccountAction, designActionJsonSchema, designArtifactRef, designArtifactRevision,
    designRepoWorkRef, designRepoSaveBasis, designWorkMutation, openDesignWorkRevision, save } from './designActions.js';
import { proposeCanvasEdit } from './designProposalActions.js';
import { DESIGN_MIX_ATTACHMENT_ID } from './designAttachmentIds.js';
export { DESIGN_MIX_ATTACHMENT_ID } from './designAttachmentIds.js';

const pinnedFrame = z.strictObject({
    ref: CanvasArtifactRefV1Schema,
    revision: ArtifactRevisionV1Schema,
    frameId: designId,
    frameRevision: z.number().int().positive(),
});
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
const selectionAttachmentValue = z.union([
    mixAttachmentValue,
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
    sessionId: designId,
    idempotencyKey: PluginSessionInputIdempotencyKeyV1Schema,
});

export const DESIGN_MIX_ATTACHMENT = defineComposerAttachment({
    title: 'Design selection',
    icon: 'preview',
    cardinality: 'one',
    display: { kind: 'badge' },
    value: {
        parse: value => selectionAttachmentValue.parse(value), safeParse: value => selectionAttachmentValue.safeParse(value),
        jsonSchema: designActionJsonSchema(selectionAttachmentValue),
    },
    runtime: {
        async resolveForDispatch({ attachments }) {
            return { attachments: attachments.map(({ instanceId, value }) => ({
                instanceId, status: 'ready' as const, context: JSON.stringify(value),
            })) };
        },
    },
});

type MixInput = Pick<z.infer<typeof applyInput>, 'destination' | 'variants' | 'instruction'>;
type PinnedFrame = z.infer<typeof pinnedFrame>;

function refuse(code: string, message: string): never {
    throw new PluginError({ code, message });
}

async function openMix(context: PluginAccountActionContext, input: MixInput, purpose: 'apply' | 'handoff') {
    const reads = new Map<string, ReturnType<typeof openDesignWorkRevision>>();
    async function read(address: PinnedFrame) {
        const { ref, revision, frameId, frameRevision } = address;
        const key = designPanelVariantRevisionKey({ ...ref, revision });
        let pending = reads.get(key);
        if (!pending) {
            // The destination is queued first, so a source at the same pin reuses its admitted snapshot.
            pending = openDesignWorkRevision(context, ref, revision, purpose === 'apply' && address === input.destination
                ? { prepareSnapshotRewrite: true } : { includeAssets: false });
            reads.set(key, pending);
        }
        const basis = await pending;
        const frame = Object.hasOwn(basis.work.frames, frameId) ? basis.work.frames[frameId] : undefined;
        if (frame?.frameRevision !== frameRevision) {
            conflict(revision, basis.artifact.revision, frame?.frameRevision);
        }
        return { ...basis, frame };
    }
    const [destination, ...sources] = await Promise.all([input.destination, ...input.variants].map(read));
    return { destination: destination!, sources };
}

function prepareMix(input: MixInput, opened: Awaited<ReturnType<typeof openMix>>, purpose: 'apply' | 'handoff') {
    const { destination, sources } = opened;
    const frame = destination.frame;
    const tree = frame.layerTree;
    const operations: Extract<DesignLayerEditV1, { op: 'insert_layers' | 'delete' }>[] = [];
    const mappings: { source: PinnedFrame; nodeId: string; insertedNodeId: string }[] = [];
    const selectedTrees: DesignLayerTreeV1[][] = [];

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
        const selected: DesignLayerTreeV1[] = [];
        selectedTrees.push(selected);
        if (purpose === 'apply' && source.frame.stylesheet && source.frame.stylesheet !== frame.stylesheet) {
            refuse('design_mix_styles_unavailable', 'The selected frame has a stylesheet that cannot be carried into this destination.');
        }
        for (const { nodeId, target } of variant.selections) {
            const subtree = collectDesignLayerSubtree(source.frame.layerTree, nodeId);
            if (purpose === 'handoff') selected.push(subtree);
            // Asset ids are local to the opened Work package. A matching id in a
            // different Work cannot establish custody of the same bytes.
            if (purpose === 'apply' && source.work !== destination.work
                && Object.values(subtree.nodes).some(layer => layer.kind === 'element' && layer.assetId !== undefined)) {
                refuse('design_mix_asset_unavailable', 'The selected layer needs an asset that is unavailable in the destination.');
            }
            const { layerTree: copied, parameterCopies } = remapDesignLayerCopy(subtree, index => `mix-${stem}-${mappings.length}-${index}`);
            const copiedParameters = copyDesignLayerParameters(source.work.parameters, parameterCopies);
            if (purpose === 'apply' && source.work !== destination.work && copiedParameters.some(parameter =>
                parameter.kind === 'image' && parameter.defaultAssetId !== undefined)) {
                refuse('design_mix_asset_unavailable', 'The selected layer needs an asset that is unavailable in the destination.');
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
            const { ref, revision, frameId, frameRevision } = variant;
            mappings.push({ source: { ref, revision, frameId, frameRevision }, nodeId, insertedNodeId });
        }
    }
    if (operations.length > DESIGN_LAYER_EDIT_BATCH_LIMIT_V1) {
        refuse('design_invalid_edit', 'The Mix exceeds the Design layer edit batch limit.');
    }
    const next = editDesignWorkLayers(destination.work, frame.frameId, operations, input.destination.revision.bodyVersion + 1).work;
    return { work: next, frame: next.frames[frame.frameId]!, operations, mappings, selectedTrees };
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

export const designMixActions = {
    [ids.mixApply]: {
        ...defineDesignAccountAction(ids.mixApply, 'Apply Design mix', applyInput, true, async (input, context): Promise<JsonValue> => {
            const opened = await openMix(context, input, 'apply');
            const { destination } = opened;
            const prepared = prepareMix(input, opened, 'apply');
            const audience = completed(await context.services.actions.execute('artifact.access.grants.list', {
                artifactId: destination.artifact.artifactId,
            }, { signal: context.signal }));
            if (audience.grants.some(({ principal }) => principal.kind === 'team' || principal.kind === 'group')) {
                if (!input.proposal) refuse('design_mix_proposal_required', 'Select a Design discussion to propose this Mix.');
                const { ref, revision, frameId, frameRevision } = input.destination;
                const rationale = authoredInstructions(input);
                const result = await proposeCanvasEdit(CanvasEditProposeInputV1Schema.parse({
                    ...input.proposal, proposal: { v: 1, target: { v: 1, ref, baseRevision: revision, frameId,
                        frameRevision, nodeId: proposalAnchor(destination.frame, input),
                        ...(destination.frame.viewportId ? { viewportId: destination.frame.viewportId } : {}),
                        ...(destination.frame.modeId ? { modeId: destination.frame.modeId } : {}),
                    }, operations: prepared.operations, ...(rationale ? { rationale } : {}) },
                }), context);
                return isPluginActionApprovalRequestCreated(result) ? result : { kind: 'proposed', result, mappings: prepared.mappings };
            }
            const basis = { ...destination, artifact: { ...destination.artifact, revision: input.destination.revision } };
            const saved = await save(context, basis, prepared.work);
            return { kind: 'applied', ...saved, frameRevision: prepared.frame.frameRevision, mappings: prepared.mappings };
        }, { invokingUi: true, confirmInUi: true }),
        confirmVerb: 'Apply',
        confirmation: { title: 'Apply this Design mix?', body: 'Save the selected layers or propose them in a shared Team work.', confirmLabel: 'Apply' },
    },
    [ids.mixHandoff]: {
        ...defineDesignAccountAction(ids.mixHandoff, 'Send Design mix to agent', handoffInput, true, async (input, context) => {
            const targets = context.sessionTargetsV1?.targets;
            const session = targets?.length === 1 ? targets[0] : undefined;
            if (!session || session.serverId !== input.destination.ref.serverId) {
                refuse('session_target_unavailable', 'Select a Session on the same Home as the selected Design.');
            }
            const opened = await openMix(context, input, 'handoff');
            const selectedTrees = input.variants.length > 0 ? prepareMix(input, opened, 'handoff').selectedTrees : [];
            const references = {
                destination: input.destination,
                variants: input.variants.map(({ instruction: _instruction, ...variant }) => variant),
                ...(input.intentNotes === undefined ? {} : { intentNotes: input.intentNotes }),
            };
            const { destination, sources } = opened;
            const bundle = {
                destination: buildDesignHandoffBundle(destination.work, destination.frame),
                variants: selectedTrees.map((trees, index) => {
                    const source = sources[index]!;
                    return { selections: trees.map(layerTree => buildDesignHandoffBundle(source.work, { ...source.frame, layerTree })) };
                }),
            };
            const attachment = {
                value: { ...references, bundle },
                key: computeCanonicalDomainSeparatedDigest('design.mix.attachment.v1', [JSON.stringify(references)]),
                presentation: { label: 'Design selection', icon: 'preview' },
            };
            // The Session composer owns the attachment budget. Keep the exact pinned selection recoverable when it cannot inline.
            const inline = ProtocolComposerAttachmentAuthorValueV1Schema.safeParse(attachment).success;
            const value = inline ? attachment : { ...attachment, value: { ...references, bundleStatus: 'attachment_limit' } };
            const text = ['Implement the attached Design selection.', authoredInstructions(input)].filter(Boolean).join('\n\n');
            const request = SessionInputHandoffInputV1Schema.parse({
                v: 1, sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [session] } },
                delivery: 'send', idempotencyKey: input.idempotencyKey,
                input: { text, attachments: [{ attachmentLocalId: DESIGN_MIX_ATTACHMENT_ID, value }] },
            });
            const result = await context.services.actions.execute(SESSION_INPUT_HANDOFF_ACTION_ID_V1, request, {
                sessionAddress: session, signal: context.signal,
            });
            return projectNativeJsonValueForTransport(result);
        }, { personOnly: true }),
        confirmVerb: 'Implement',
        confirmation: { title: 'Send this Design selection?', body: 'Send the selected references and instructions to the coding agent.', confirmLabel: 'Implement' },
        sessionTarget: { field: 'sessionId', cardinality: 'one' } as const,
    },
};

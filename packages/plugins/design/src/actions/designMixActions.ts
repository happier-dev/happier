import { z } from 'zod/v4';
import { defineComposerAttachment, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, parsePluginHostActionInvocation, SESSION_INPUT_HANDOFF_ACTION_ID_V1, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { CanvasEditProposeInputV1Schema } from '@happier-dev/plugin-sdk/actions';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport, ProtocolComposerAttachmentAuthorValueV1Schema } from '@happier-dev/plugin-sdk/protocol';
import { PluginSessionInputIdempotencyKeyV1Schema } from '@happier-dev/plugin-sdk/sessions';

import { DesignRepoBuildSelectionV1Schema, type DesignRepoBuildSelectionV1 } from '../artifacts/designBuildManifestV1.js';
import { collectDesignFontFaces } from '../artifacts/designFontClosure.js';
import { designPackageAssetIdFromSha256, encodeDesignPackageV1, fontFaceIdentityKey, includeDesignWorkAssetIds, prepareDesignWorkMedia,
    type DesignPackageAssetV1, type DesignPackageFontFaceV1 } from '../artifacts/designPackageV1.js';
import { designId } from '../artifacts/designMarkup.js';
import { buildDesignHandoffBundle } from '../artifacts/designExport.js';
import { DesignBreakpointProjectionSchema, DesignTokenModesV1Schema, type DesignBreakpointProjection } from '../artifacts/designSystemV1.js';
import { designMixComponentKey, designPartName } from '../artifacts/designLayerNames.js';
import { collectDesignLayerCopy, collectDesignLayerSubtree, copyDesignLayerParameters, editDesignWorkLayers, remapDesignLayerCopy, DesignFrameV1Schema, type DesignLayerEditV1, type DesignFrameV1, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { DesignExploreAttachmentValueSchema, designExploreDispatchContext, DesignPanelKeepSchema, DesignPinnedFrameSchema as pinnedFrame } from '../artifacts/designExplore.js';
import { designPanelVariantRevisionKey } from '../workflows/designPanelResults.js';
import { DESIGN_EXPLORE_RENDERER } from '../ui/designPage.js';
import { designFrameViewports, designViewports } from '../ui/editor/designWorkProjection.js';
import { DESIGN_ACTION_IDS as ids, designActionName } from './designActionIds.js';
import { conflict, defineDesignAccountAction, designActionJsonSchema, designArtifactRef, designArtifactRevision,
    designRepoWorkRef, designRepoSaveBasis, designWorkMutation, openDesignWorkRevision, save, saveDesignPackageContent } from './designActions.js';
import { proposeCanvasEdit } from './designProposalActions.js';
import { designLivePageRoundAttachment, designLivePageRoundInstruction, designVisitorTestAttachment, designVisitorTestSelection, visitorTestImplementMessage } from './designVisitorTest.js';
import { DESIGN_AUTOMATIC_BUILD_INTENT, DESIGN_EXPLORE_INTENT, DESIGN_MIX_ATTACHMENT_ID } from './designAttachmentIds.js';
import { designBuildFollowupInstruction, DESIGN_BUILD_INSTRUCTION, DESIGN_BUILD_MESSAGE } from './designBuildInstruction.js';
import { MAX_COMPOSER_ATTACHMENT_DESCRIPTION_CODE_POINTS_V1 } from '@happier-dev/plugin-sdk/ui';
import { sendSavedDesignBuildHandoff } from './sendSavedDesignBuildHandoff.js';
import { prepareSavedDesignBuildHandoff, savedDesignBuildAttachmentSchema, savedDesignBuildRequestSchema } from './savedDesignBuildHandoff.js';
import { DEFAULT_DESIGN_RENDER_MODE } from '../render/resolveDesignRenderScene.js';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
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
type MixReferences = z.infer<typeof mixReference> & Readonly<{
    intentNotes?: z.infer<typeof intentNotes>;
    repoSelection?: DesignRepoBuildSelectionV1;
}>;
const authoredVariants = z.array(variantReference.extend({ instruction }));
const intentNote = z.string().trim().min(1).optional();
const intentNotes = z.strictObject({
    responsive: intentNote, interactions: intentNote, states: intentNote, notes: intentNote,
}).optional();
const displayedSelection = z.enum(['drawn', 'refined']);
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
const displayedSelectionLabels = {
    drawn: { key: 'plugins.design.ui.asDrawn', fallback: 'As drawn' },
    refined: { key: 'plugins.design.ui.yourRefinement', fallback: 'Your refinement' },
} as const;
const handoffTarget = {
    sessionId: designId,
    idempotencyKey: PluginSessionInputIdempotencyKeyV1Schema,
};
const handoffInput = z.union([z.strictObject({
    ...mixShape,
    intentNotes,
    repoSelection: DesignRepoBuildSelectionV1Schema.optional(),
    draftFrame: DesignFrameV1Schema.optional(),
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
        async resolveForDispatch({ attachments }) {
            return { attachments: attachments.map(({ instanceId, value }) => {
                const { context, instruction } = designAttachmentForDispatch(value);
                return {
                    instanceId, status: 'ready' as const, context: JSON.stringify(context),
                    ...(instruction ? { instruction } : {}),
                };
            }) };
        },
    },
});

function designAttachmentForDispatch(value: z.infer<typeof attachmentValue>) {
    if ('intent' in value && value.intent === DESIGN_EXPLORE_INTENT) return {
        context: designExploreDispatchContext(value),
        instruction: `Draw new designs side by side with ${designActionName(ids.panelStart)} in this Session. `
            + 'Pass sessionId, mode, previous and any keep from the reference, and the exact message as note, even if it is empty. '
            + 'Leave project files as they are.',
    };
    if ('intent' in value && value.intent === 'draw_another_page_round') return { context: value, instruction: designLivePageRoundInstruction };
    if ('savedBuild' in value) {
        const { savedBuild } = value;
        const viewIds = savedBuild.intent === 'try_again' ? savedBuild.viewIds : undefined;
        return {
            context: value,
            instruction: `${designBuildFollowupInstruction(viewIds)}\n\n${DESIGN_BUILD_INSTRUCTION}`,
        };
    }
    if ('destination' in value && value.intent === DESIGN_AUTOMATIC_BUILD_INTENT) return {
        context: automaticBuildDispatchContext(value), instruction: DESIGN_BUILD_INSTRUCTION,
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

type PinnedFrame = z.infer<typeof pinnedFrame>;
type MixSelection = z.infer<typeof variantReference>['selections'][number];
type MixInput = Readonly<{
    destination: PinnedFrame;
    variants: readonly Readonly<PinnedFrame & { selections: readonly MixSelection[]; instruction?: string }>[];
    instruction?: string;
}>;
type MixFrame = Readonly<{
    work: DesignWorkV1;
    frame: DesignFrameV1;
    sha256ByImageId?: ReadonlyMap<string, string>;
    mimeByAssetId?: ReadonlyMap<string, string>;
    fontFaces?: readonly DesignPackageFontFaceV1[];
}>;
type MixPart = Readonly<{ source: PinnedFrame; nodeId: string }>;

function refuse(code: string, message: string, details?: JsonValue): never {
    throw new PluginError({ code, message, ...(details === undefined ? {} : { details }) });
}

function unavailableAsset(part: MixPart): never {
    refuse('design_mix_asset_unavailable', 'The selected layer needs an asset that is unavailable in the destination.', part);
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

export function prepareMix(input: MixInput, opened: { destination: MixFrame; sources: readonly MixFrame[] }) {
    const { destination, sources } = opened;
    const frame = destination.frame;
    const tree = frame.layerTree;
    const operations: Extract<DesignLayerEditV1, { op: 'insert_layers' | 'delete' }>[] = [];
    const assetIds = new Set(destination.work.assets);
    const installedAssetCount = assetIds.size;
    const presentFaces = new Set(destination.fontFaces?.map(fontFaceIdentityKey));
    const modeTokens = destination.work.themeModes.map(mode => mode.tokens);
    const faces: DesignPackageFontFaceV1[] = [];
    const copies = new Map<string, { part: MixPart; sourceAssetId: string }>();
    let firstMissingPart: MixPart | undefined;
    function carryAsset(part: MixPart, sourceAssetId: string, assetId = sourceAssetId) {
        assetIds.add(assetId);
        if (!destination.mimeByAssetId?.has(assetId) && !copies.has(assetId)) {
            copies.set(assetId, { part, sourceAssetId });
            firstMissingPart ??= part;
        }
        return assetId;
    }

    let destinationImages: Map<string, string> | undefined;
    function destinationImageId(source: MixFrame, id: string, part: MixPart) {
        const digest = source.sha256ByImageId?.get(id);
        if (digest !== undefined) {
            if (!destinationImages) {
                destinationImages = new Map();
                for (const assetId of destination.work.assets) {
                    const localDigest = destination.sha256ByImageId?.get(assetId);
                    if (localDigest !== undefined) destinationImages.set(localDigest, assetId);
                }
            }
            const assetId = destinationImages.get(digest);
            if (assetId !== undefined) return assetId;
            const mime = source.mimeByAssetId?.get(id);
            if (mime !== undefined) {
                const carried = carryAsset(part, id, designPackageAssetIdFromSha256(mime, digest));
                destinationImages.set(digest, carried);
                return carried;
            }
        }
        unavailableAsset(part);
    }

    const childLists = new Map<string | null, string[]>([[null, [...tree.roots]]]);
    const parents = new Map(tree.roots.map(id => [id, null as string | null]));
    const insertedDependencies = new Set<string>();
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
    const selections = input.variants.flatMap(({ ref, revision, frameId, frameRevision, selections }, index) =>
        selections.map(({ nodeId, target }) => {
            const sourcePin = { ref, revision, frameId, frameRevision };
            const replacement: string | undefined = target.kind === 'replace' ? target.nodeId : undefined;
            return { part: { source: sourcePin, nodeId }, source: sources[index]!, target, replacement };
        })).map((selection, index) => ({ ...selection, index }));
    const mappings: { source: PinnedFrame; nodeId: string; insertedNodeId: string }[] = [];
    while (selections.length) {
        // Defer a pick only when another pick will replace an ancestor of its current target.
        const replacing = new Set(selections.map(selection => selection.replacement));
        const firstReady = selections.findIndex(({ target, replacement }) => {
            let parent = target.kind === 'insert' ? target.parentId : replacement === undefined ? undefined : parents.get(replacement);
            for (; parent != null; parent = parents.get(parent)) {
                if (replacing.has(parent)) return false;
            }
            return true;
        });
        const { part, source, target, replacement, index } = selections.splice(firstReady, 1)[0]!;
        if (source.frame.stylesheet && source.frame.stylesheet !== frame.stylesheet) {
            refuse('design_mix_styles_unavailable', 'The selected frame has a stylesheet that cannot be carried into this destination.', part);
        }
        const subtree = collectDesignLayerCopy(source.frame.layerTree, part.nodeId);
        for (const face of collectDesignFontFaces(source.fontFaces, [{ layerTree: subtree,
            styles: frame.styles, stylesheet: frame.stylesheet }], modeTokens)) {
            const key = fontFaceIdentityKey(face);
            if (presentFaces.has(key)) continue;
            presentFaces.add(key);
            faces.push(face);
            firstMissingPart ??= part;
            carryAsset(part, face.assetId);
        }
        const mapAssetId = source.work === destination.work ? undefined : (assetId: string) => destinationImageId(source, assetId, part);
        const { layerTree: copied, parameterCopies } = remapDesignLayerCopy(subtree, copyIndex => `mix-${stem}-${index}-${copyIndex}`, mapAssetId);
        const copiedParameters = copyDesignLayerParameters(source.work.parameters, parameterCopies).map(parameter => {
            if (mapAssetId && parameter.kind === 'image' && parameter.defaultAssetId !== undefined) {
                return { ...parameter, defaultAssetId: mapAssetId(parameter.defaultAssetId) };
            }
            if (parameter.kind !== 'mode' || destination.work.themeModes.some(mode => mode.id === parameter.defaultModeId)) return parameter;
            // The source's own mode stays behind; the field then follows the destination's modes.
            const { defaultModeId: _sourceMode, ...field } = parameter;
            return field;
        });
        const insertedNodeId = copied.roots[subtree.roots.indexOf(part.nodeId)]!;
        let parentId: string | null;
        let position: number;
        if (target.kind === 'replace') {
            if (replacement === undefined) refuse('design_invalid_edit', 'The selected layer is missing.', part);
            const parent = parents.get(replacement);
            if (parent === undefined) refuse('design_invalid_edit', 'The layer to replace is missing.', part);
            parentId = parent;
            position = childLists.get(parentId)!.indexOf(replacement);
            if (position < 0) refuse('design_invalid_edit', 'The layer to replace is no longer at this position.', part);
            const removed = new Set([replacement]);
            for (const id of removed) {
                for (const child of childLists.get(id) ?? []) removed.add(child);
                childLists.delete(id);
                parents.delete(id);
            }
            for (const pending of selections) {
                if (pending.replacement === undefined || pending.replacement === replacement || !removed.has(pending.replacement)) continue;
                const original = pending.target.kind === 'replace' ? tree.nodes[pending.target.nodeId] : undefined;
                const key = designMixComponentKey(original);
                const matches = key ? Object.keys(copied.nodes).filter(id =>
                    id !== insertedNodeId && designMixComponentKey(copied.nodes[id]) === key) : [];
                pending.replacement = matches.length === 1 ? matches[0] : undefined;
            }
            operations.push({ op: 'delete', nodeId: replacement });
        } else {
            parentId = target.parentId;
            const siblings = childLists.get(parentId);
            // The input counts each pick as one layer, even when it brings hidden definitions.
            const selectable = siblings?.filter(id => !insertedDependencies.has(id));
            if (!siblings || !selectable || target.index > selectable.length) {
                refuse('design_invalid_edit', 'The insertion position is outside the destination parent.', part);
            }
            const nextSibling = selectable[target.index];
            position = nextSibling === undefined ? siblings.length : siblings.indexOf(nextSibling);
        }
        childLists.get(parentId)!.splice(position, target.kind === 'replace' ? 1 : 0, ...copied.roots);
        for (const id of copied.roots) {
            parents.set(id, parentId);
            if (id !== insertedNodeId) insertedDependencies.add(id);
        }
        for (const [id, layer] of Object.entries(copied.nodes)) {
            if (layer.kind === 'element') {
                childLists.set(id, [...layer.children]);
                for (const child of layer.children) parents.set(child, id);
            }
        }
        operations.push({ op: 'insert_layers', parentId, index: position, layerTree: copied, ...(copiedParameters.length ? { copiedParameters } : {}) });
        mappings[index] = { ...part, insertedNodeId };
    }
    const work = assetIds.size === installedAssetCount ? destination.work : includeDesignWorkAssetIds(destination.work, assetIds);
    const next = editDesignWorkLayers(work, frame.frameId, operations, input.destination.revision.bodyVersion + 1).work;
    return { work: next, frame: next.frames[frame.frameId]!, operations, mappings,
        media: firstMissingPart ? { firstMissingPart, copies, faces } : undefined };
}

/** Resolve only the missing members. Preview and Apply assemble the same package media. */
export async function prepareMixMedia(work: DesignWorkV1, media: NonNullable<ReturnType<typeof prepareMix>['media']>,
    existing: Parameters<typeof prepareDesignWorkMedia>[1],
    readAsset: (source: PinnedFrame, assetId: string) => DesignPackageAssetV1 | undefined | Promise<DesignPackageAssetV1 | undefined>) {
    const assets = await Promise.all([...media.copies].map(async ([assetId, { part, sourceAssetId }]) => {
        const asset = await readAsset(part.source, sourceAssetId);
        if (!asset) unavailableAsset(part);
        return asset.assetId === assetId ? asset : { ...asset, assetId };
    }));
    return prepareDesignWorkMedia(work, existing, { assets, faces: media.faces });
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

/** What a Session gets to build a design: the request and the pinned design, with its content when that fits a message. */
export function designImplementMessage(references: MixReferences, composed: Readonly<{
    work: DesignWorkV1; frame: DesignFrameV1; breakpointProjection?: DesignBreakpointProjection;
}>,
    words: Readonly<{ selection?: z.infer<typeof displayedSelection>; instructions?: string }>, draftFrame?: DesignFrameV1) {
    const frame = draftFrame ?? composed.frame;
    const work = draftFrame ? { ...composed.work, frames: { ...composed.work.frames, [frame.frameId]: frame } } : composed.work;
    const viewports = designFrameViewports(work, frame.frameId, designViewports(work, composed.breakpointProjection))
        .map(({ id, width, height }) => ({ id, width, height }));
    const bundle = buildDesignHandoffBundle(work, frame);
    const selectedModes = frame.modeId === undefined ? bundle.tokens.map(mode => mode.id) : [frame.modeId];
    const modeIds = selectedModes.length === 0 ? [DEFAULT_DESIGN_RENDER_MODE] : selectedModes;
    const identity = {
        ...references, intent: DESIGN_AUTOMATIC_BUILD_INTENT,
        ...(words.selection === undefined ? {} : { displayedSelection: words.selection }),
        ...(words.instructions ? { authoredInstructions: words.instructions } : {}),
    };
    const selection = words.selection ? ` · ${displayedSelectionLabels[words.selection].fallback}` : '';
    const descriptionSuffix = ` · version ${references.destination.revision.bodyVersion}${selection}`;
    const title = Array.from(work.nodes[frame.frameId]?.title.trim() || frame.frameId);
    const maxTitleLength = MAX_COMPOSER_ATTACHMENT_DESCRIPTION_CODE_POINTS_V1 - descriptionSuffix.length;
    const page = title.length > maxTitleLength ? title.slice(0, maxTitleLength - 1).join('') + '…' : title.join('');
    const unsaved = draftFrame !== undefined || references.variants.length > 0;
    const attachment = {
        value: { ...identity, ...(unsaved ? { unsaved: true as const } : {}), bundle: { destination: { ...bundle, viewports, modeIds } } },
        key: computeCanonicalDomainSeparatedDigest('design.mix.attachment.v1', [
            JSON.stringify(identity), ...(draftFrame ? [JSON.stringify(draftFrame)] : []), JSON.stringify({ viewports, modeIds }),
        ]),
        presentation: { label: 'Design selection', description: page + descriptionSuffix, icon: 'preview' as const },
    };
    const inline = ProtocolComposerAttachmentAuthorValueV1Schema.safeParse(attachment).success;
    if (!inline && draftFrame) {
        refuse('attachment_too_large', 'This draft is too large to attach.');
    }
    if (!inline && unsaved) {
        refuse('design_mix_apply_first', 'Apply this Mix before sending it to the agent.');
    }
    // A saved frame can be opened by its pinned revision. Keep the chosen sizes and states in the fallback.
    const value = inline ? attachment : { ...attachment, value: { ...identity, views: { viewports, modeIds }, bundleStatus: 'attachment_limit' } };
    if (!inline && references.repoSelection && !ProtocolComposerAttachmentAuthorValueV1Schema.safeParse(value).success) {
        refuse('attachment_too_large', 'This repository selection is too large to attach.');
    }
    return {
        text: DESIGN_BUILD_MESSAGE,
        attachments: [{ attachmentLocalId: DESIGN_MIX_ATTACHMENT_ID, value }],
    };
}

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
            if (input.draftFrame && (input.variants.length || input.draftFrame.frameId !== input.destination.frameId)) {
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
                { selection: input.displayedSelection, instructions: authoredInstructions(input) }, input.draftFrame);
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

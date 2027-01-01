import { z } from 'zod';
import { computeCanonicalDomainSeparatedDigest, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { ProtocolComposerAttachmentAuthorValueV1Schema } from '@happier-dev/plugin-sdk/protocol';
import { MAX_COMPOSER_ATTACHMENT_DESCRIPTION_CODE_POINTS_V1 } from '@happier-dev/plugin-sdk/ui';

import type { DesignRepoBuildSelectionV1 } from '../artifacts/designBuildManifestV1.js';
import { buildDesignHandoffBundle } from '../artifacts/designExport.js';
import { DesignPinnedFrameSchema as pinnedFrame } from '../artifacts/designExplore.js';
import { collectDesignFontFaces } from '../artifacts/designFontClosure.js';
import { designMixComponentKey } from '../artifacts/designLayerNames.js';
import { designId } from '../artifacts/designMarkup.js';
import {
    designPackageAssetIdFromSha256,
    fontFaceIdentityKey,
    includeDesignWorkAssetIds,
    prepareDesignWorkMedia,
    type DesignPackageAssetV1,
    type DesignPackageFontFaceV1,
} from '../artifacts/designPackageV1.js';
import type { DesignBreakpointProjection } from '../artifacts/designSystemV1.js';
import {
    collectDesignLayerCopy,
    copyDesignLayerParameters,
    editDesignWorkLayers,
    remapDesignLayerCopy,
    type DesignFrameV1,
    type DesignLayerEditV1,
    type DesignWorkV1,
} from '../artifacts/designWorkV1.js';
import { DEFAULT_DESIGN_RENDER_MODE } from '../render/resolveDesignRenderScene.js';
import { designFrameViewports, designViewports } from '../ui/editor/designWorkProjection.js';
import { designRoundTitle } from '../ui/designText.js';
import { DESIGN_AUTOMATIC_BUILD_INTENT, DESIGN_MIX_ATTACHMENT_ID } from './designAttachmentIds.js';
import { DESIGN_BUILD_MESSAGE } from './designBuildInstruction.js';

export const mixInstruction = z.string().trim().min(1).optional();
export const variantReference = pinnedFrame.extend({
    selections: z.array(z.strictObject({
        nodeId: designId,
        target: z.discriminatedUnion('kind', [
            z.strictObject({ kind: z.literal('insert'), parentId: z.nullable(designId), index: z.number().int().nonnegative() }),
            z.strictObject({ kind: z.literal('replace'), nodeId: designId }),
        ]),
    })).min(1),
});
export const mixReference = z.strictObject({
    destination: pinnedFrame,
    variants: z.array(variantReference),
});
const intentNote = z.string().trim().min(1).optional();
export const intentNotes = z.strictObject({
    responsive: intentNote, interactions: intentNote, states: intentNote, notes: intentNote,
}).optional();
export const displayedSelection = z.enum(['drawn', 'refined']);
export const displayedSelectionLabels = {
    drawn: { key: 'plugins.design.ui.asDrawn', fallback: 'As drawn' },
    refined: { key: 'plugins.design.ui.yourRefinement', fallback: 'Your refinement' },
} as const;

export type MixReferences = z.infer<typeof mixReference> & Readonly<{
    intentNotes?: z.infer<typeof intentNotes>;
    repoSelection?: DesignRepoBuildSelectionV1;
}>;
export type PinnedFrame = z.infer<typeof pinnedFrame>;
export type MixSelection = z.infer<typeof variantReference>['selections'][number];
export type MixInput = Readonly<{
    destination: PinnedFrame;
    variants: readonly Readonly<PinnedFrame & { selections: readonly MixSelection[]; instruction?: string }>[];
    instruction?: string;
}>;
export type MixFrame = Readonly<{
    work: DesignWorkV1;
    frame: DesignFrameV1;
    sha256ByImageId?: ReadonlyMap<string, string>;
    mimeByAssetId?: ReadonlyMap<string, string>;
    fontFaces?: readonly DesignPackageFontFaceV1[];
}>;
export type MixPart = Readonly<{ source: PinnedFrame; nodeId: string }>;

export function refuseMix(code: string, message: string, details?: JsonValue): never {
    throw new PluginError({ code, message, ...(details === undefined ? {} : { details }) });
}

export function unavailableAsset(part: MixPart): never {
    refuseMix('design_mix_asset_unavailable', 'The selected layer needs an asset that is unavailable in the destination.', part);
}

export function prepareMix(input: MixInput, opened: { destination: MixFrame; sources: readonly MixFrame[] }) {
    const { destination, sources } = opened;
    const frame = destination.frame;
    const tree = frame.layerTree;
    const operations: Extract<DesignLayerEditV1, { op: 'insert_layers' | 'delete' }>[] = [];
    const operationParts: MixPart[] = [];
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

    const layerStyles = new Map<string, Readonly<Record<string, string>>>();
    const childLists = new Map<string | null, string[]>([[null, [...tree.roots]]]);
    const parents = new Map(tree.roots.map(id => [id, null as string | null]));
    const insertedDependencies = new Set<string>();
    for (const [id, node] of Object.entries(tree.nodes)) {
        if (node.kind === 'element') {
            layerStyles.set(id, node.styles);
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
            refuseMix('design_mix_styles_unavailable', 'The selected frame has a stylesheet that cannot be carried into this destination.', part);
        }
        const subtree = collectDesignLayerCopy(source.frame.layerTree, part.nodeId);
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
            if (replacement === undefined) refuseMix('design_invalid_edit', 'The selected layer is missing.', part);
            const parent = parents.get(replacement);
            if (parent === undefined) refuseMix('design_invalid_edit', 'The layer to replace is missing.', part);
            parentId = parent;
            position = childLists.get(parentId)!.indexOf(replacement);
            if (position < 0) refuseMix('design_invalid_edit', 'The layer to replace is no longer at this position.', part);
            const removed = new Set([replacement]);
            for (const id of removed) {
                for (const child of childLists.get(id) ?? []) removed.add(child);
                childLists.delete(id);
                layerStyles.delete(id);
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
            operationParts.push(part);
        } else {
            parentId = target.parentId;
            const siblings = childLists.get(parentId);
            // The input counts each pick as one layer, even when it brings hidden definitions.
            const selectable = siblings?.filter(id => !insertedDependencies.has(id));
            if (!siblings || !selectable || target.index > selectable.length) {
                refuseMix('design_invalid_edit', 'The insertion position is outside the destination parent.', part);
            }
            const nextSibling = selectable[target.index];
            position = nextSibling === undefined ? siblings.length : siblings.indexOf(nextSibling);
        }
        if (source.fontFaces?.length) {
            const ancestorStyles: Readonly<Record<string, string>>[] = [];
            for (let ancestor = parentId; ancestor !== null; ancestor = parents.get(ancestor) ?? null) {
                const styles = layerStyles.get(ancestor);
                if (styles) ancestorStyles.push(styles);
            }
            for (const face of collectDesignFontFaces(source.fontFaces, [{ layerTree: subtree,
                styles: frame.styles, stylesheet: frame.stylesheet, ancestorStyles }], modeTokens)) {
                const key = fontFaceIdentityKey(face);
                if (presentFaces.has(key)) continue;
                presentFaces.add(key);
                faces.push(face);
                firstMissingPart ??= part;
                carryAsset(part, face.assetId);
            }
        }
        childLists.get(parentId)!.splice(position, target.kind === 'replace' ? 1 : 0, ...copied.roots);
        for (const id of copied.roots) {
            parents.set(id, parentId);
            if (id !== insertedNodeId) insertedDependencies.add(id);
        }
        for (const [id, layer] of Object.entries(copied.nodes)) {
            if (layer.kind === 'element') {
                layerStyles.set(id, layer.styles);
                childLists.set(id, [...layer.children]);
                for (const child of layer.children) parents.set(child, id);
            }
        }
        operations.push({ op: 'insert_layers', parentId, index: position, layerTree: copied, ...(copiedParameters.length ? { copiedParameters } : {}) });
        operationParts.push(part);
        mappings[index] = { ...part, insertedNodeId };
    }
    const work = assetIds.size === installedAssetCount ? destination.work : includeDesignWorkAssetIds(destination.work, assetIds);
    try {
        const next = editDesignWorkLayers(work, frame.frameId, operations, input.destination.revision.bodyVersion + 1).work;
        return { work: next, frame: next.frames[frame.frameId]!, operations, mappings,
            media: firstMissingPart ? { firstMissingPart, copies, faces } : undefined };
    } catch (error) {
        if (isPluginError(error) && error.code === 'design_layer_locked') {
            const refused = z.object({ operationIndex: z.number().int().nonnegative(), nodeId: designId }).safeParse(error.details).data;
            const part = refused && operationParts[refused.operationIndex];
            if (part) refuseMix(error.code, error.message, { ...part, targetNodeId: refused.nodeId });
        }
        throw error;
    }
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

/** What a Session gets to build a design: the request and the pinned design, with its content when that fits a message. */
export function designImplementMessage(references: MixReferences, composed: Readonly<{
    work: DesignWorkV1; frame: DesignFrameV1; breakpointProjection?: DesignBreakpointProjection;
}>,
    words: Readonly<{ selection?: z.infer<typeof displayedSelection>; instructions?: string; draftRound?: number }>, draftFrame?: DesignFrameV1) {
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
    const draftRound = draftFrame && words.draftRound;
    const roundLabel = draftRound === undefined ? '' : ` · ${designRoundTitle(draftRound)}`;
    const descriptionSuffix = ` · version ${references.destination.revision.bodyVersion}${selection}${roundLabel}`;
    const title = Array.from(work.nodes[frame.frameId]?.title.trim() || frame.frameId);
    const maxTitleLength = MAX_COMPOSER_ATTACHMENT_DESCRIPTION_CODE_POINTS_V1 - descriptionSuffix.length;
    const page = title.length > maxTitleLength ? title.slice(0, maxTitleLength - 1).join('') + '…' : title.join('');
    const unsaved = draftFrame !== undefined || references.variants.length > 0;
    const attachment = {
        value: { ...identity, ...(unsaved ? { unsaved: true as const } : {}), bundle: { destination: { ...bundle, viewports, modeIds } } },
        key: computeCanonicalDomainSeparatedDigest('design.mix.attachment.v1', [
            JSON.stringify(identity), ...(draftFrame ? [JSON.stringify(draftFrame)] : []),
            ...(draftRound === undefined ? [] : [String(draftRound)]), JSON.stringify({ viewports, modeIds }),
        ]),
        presentation: { label: 'Design selection', description: page + descriptionSuffix, icon: 'preview' as const },
    };
    const inline = ProtocolComposerAttachmentAuthorValueV1Schema.safeParse(attachment).success;
    if (!inline && draftFrame) {
        refuseMix('attachment_too_large', 'This draft is too large to attach.');
    }
    if (!inline && unsaved) {
        refuseMix('design_mix_apply_first', 'Apply this Mix before sending it to the agent.');
    }
    // A saved frame can be opened by its pinned revision. Keep the chosen sizes and states in the fallback.
    const value = inline ? attachment : { ...attachment, value: { ...identity, views: { viewports, modeIds }, bundleStatus: 'attachment_limit' } };
    if (!inline && references.repoSelection && !ProtocolComposerAttachmentAuthorValueV1Schema.safeParse(value).success) {
        refuseMix('attachment_too_large', 'This repository selection is too large to attach.');
    }
    return {
        text: DESIGN_BUILD_MESSAGE,
        attachments: [{ attachmentLocalId: DESIGN_MIX_ATTACHMENT_ID, value }],
    };
}

import { z } from 'zod';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { designPlacementResetAssetIds, designBlockParameterKey, designBlockParameters, projectDesignBlockLayer, detachDesignBlockInstance, placeDesignBlock, prepareDesignBlockTokens, readDesignBlockProvenance, refreshDesignBlockInstance, releaseDesignBlockInstance, selectDesignBlockParameters } from '../artifacts/designBlocks.js';
import { collectDesignFontFaces } from '../artifacts/designFontClosure.js';
import { designId, DesignLayerTreeV1Schema, type DesignLayerTreeV1 } from '../artifacts/designMarkup.js';
import { projectDesignPlacementParameters, retainDesignPlacementFillDefaults } from '../artifacts/designParameters.js';
import { DesignParameterKeyV1Schema } from '../artifacts/designParameterSchema.js';
import { DESIGN_IMAGE_MIME_TYPES } from '../artifacts/designMediaImport.js';
import { createDesignPackageAssetV1, encodeDesignPackageV1, mergeDesignPackageMedia, prepareDesignWorkMedia, type DesignPackageAssetV1 } from '../artifacts/designPackageV1.js';
import { designBlockAssetIds, designLibraryCreationHeader, hasDesignBlockUpdate, nextDesignBlockRevision, replaceDesignSystem, DesignBlockV1Schema, DesignSystemV1Schema, type DesignBlockV1, type DesignSystemV1 } from '../artifacts/designSystemV1.js';
import { readDesignMediaAttribution } from '../artifacts/designUnsplashPhoto.js';
import { collectDesignLayerSubtree, designPlacementScopedKey, editDesignWorkLayers, remapDesignLayerCopy, type DesignLayerEditV1, type DesignParameterV1, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { openDesignSystemSnapshot } from '../artifacts/projectDesignPrompt.js';
import {
    completed, conflict, createDesignSnapshotArtifact, defineDesignAccountAction, designArtifactRef, designArtifactRevision,
    openDesignWorkRevision, readMutation, save, saveDesignPackageContent, type OpenArtifactWork,
} from './designActions.js';

import { DESIGN_BLOCK_ACTION_IDS as ids } from './designActionIds.js';
export { DESIGN_BLOCK_ACTION_IDS } from './designActionIds.js';

const ref = designArtifactRef;
const mutation = { ref, expectedRevision: designArtifactRevision };
const blockMutation = { ...mutation, blockId: designId };
const systemBodyVersion = designArtifactRevision.shape.bodyVersion.optional();
const workMutation = { ...mutation, systemRef: ref, frameId: designId, systemBodyVersion };
const placement = { parentId: z.optional(z.nullable(designId)), index: z.number().int().nonnegative().optional() };
const metadata = {
    title: DesignBlockV1Schema.shape.title,
    category: DesignBlockV1Schema.shape.category,
    description: DesignBlockV1Schema.shape.description,
};
const fromWork = z.strictObject({ ref, revision: designArtifactRevision.optional(), frameId: designId, nodeId: designId, editableParameterKeys: DesignParameterKeyV1Schema.array().optional() });
const putInput = z.union([
    z.strictObject({ ...blockMutation, ...metadata, parameters: DesignBlockV1Schema.shape.parameters, layerTree: DesignLayerTreeV1Schema }),
    z.strictObject({ ...blockMutation, ...metadata, fromWork }),
    z.strictObject({ blockId: designId, ...metadata, fromWork, createSystem: z.strictObject({ title: z.string().trim().min(1), forkFrom: ref.optional() }) }),
]);

type Ref = z.infer<typeof ref>;
type SystemBasis = Awaited<ReturnType<typeof openSystem>>;
type NewSystem = Readonly<{ title: string; from?: SystemBasis }>;
type PackageMedia = Parameters<typeof mergeDesignPackageMedia>[0];
type LibraryMediaAdditions = NonNullable<Parameters<typeof mergeDesignPackageMedia>[1]>;

function invalid(message: string): never {
    throw new PluginError({ code: 'design_invalid_edit', message });
}

async function openSystem(context: PluginAccountActionContext, target: Ref, includeAssets = true, bodyVersion?: number) {
    if (target.serverId !== context.accountScope?.serverId) {
        throw new PluginError({ code: 'design_content_unavailable', message: 'Select a Design System on this Home.' });
    }
    let bytes: Uint8Array | undefined;
    const { artifact } = completed(await context.services.actions.execute('artifact.get', {
        artifactId: target.artifactId, ...(bodyVersion === undefined ? {} : { revision: { bodyVersion } }),
    }, {
        signal: context.signal,
        artifactBinaryTransfer: { opened: (id, value) => { if (id === target.artifactId) bytes = value; } },
    }));
    if (!artifact || artifact.header.kind !== DESIGN_SYSTEM_ARTIFACT_KIND_V1) {
        throw new PluginError({ code: 'design_content_unavailable', message: 'The Design System could not be opened.' });
    }
    return { artifact, ...openDesignSystemSnapshot(artifact.body, bytes, { includeAssets }) };
}

async function openSystemMutation(context: PluginAccountActionContext, input: z.infer<z.ZodObject<typeof mutation>>) {
    const basis = await openSystem(context, input.ref);
    if (!pluginJsonValuesEqual(basis.artifact.revision, input.expectedRevision)) conflict(input.expectedRevision, basis.artifact.revision);
    return basis;
}

async function openBlockInsertion(context: PluginAccountActionContext, input: z.infer<z.ZodObject<typeof workMutation>>) {
    const basis = readMutation(context, input);
    const system = openSystem(context, input.systemRef, true, input.systemBodyVersion);
    // Both reads are authorized separately. Report the destination Work's refusal first if both fail.
    void system.catch(() => {});
    return { basis: await basis, system: await system };
}

function readBlock(basis: SystemBasis, blockId: string): DesignBlockV1 {
    const block = basis.system.blocks?.find(entry => entry.id === blockId);
    if (!block) invalid('The reusable Design block is missing.');
    return block;
}

function requireAsset(assets: ReadonlyMap<string, DesignPackageAssetV1> | undefined, id: string) {
    const asset = assets?.get(id);
    if (!asset) invalid('The selected block references an asset that is missing from its Design package.');
    return asset;
}

function saveSystem(context: PluginAccountActionContext, target: SystemBasis | NewSystem, blocks: DesignBlockV1[], added?: LibraryMediaAdditions) {
    const basis = 'artifact' in target ? target : target.from;
    const previous: DesignSystemV1 = basis?.system ?? { v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '',
        tokenModes: [], provenance: [], specimens: [], assets: [] };
    const { assets, fontFaces } = mergeDesignPackageMedia(basis?.media, added);
    const incoming = { ...previous, blocks,
        assets: [...new Set([...previous.assets, ...(added?.assets ?? []).map(asset => asset.assetId)])] };
    const system = DesignSystemV1Schema.safeParse('artifact' in target ? incoming : replaceDesignSystem(undefined, incoming, 1));
    if (!system.success) invalid('The block references images outside the Design System.');
    const snapshot = JSON.stringify(system.data);
    if ('title' in target) {
        const header = target.from ? { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: target.title } : designLibraryCreationHeader(target.title);
        return createDesignSnapshotArtifact(context, header,
            snapshot, assets.size > 0 ? { assets, fontFaces } : undefined);
    }
    if (target.media || assets.size > 0) {
        return saveDesignPackageContent(context, target.artifact, encodeDesignPackageV1({
            snapshot, assets: [...assets.values()], fontFaces,
        }));
    }
    return context.services.actions.execute('artifact.update', {
        artifactId: target.artifact.artifactId, expectedRevision: target.artifact.revision, header: target.artifact.header, body: snapshot,
    }, { signal: context.signal });
}

function workFrame(work: DesignWorkV1, frameId: string) {
    const frame = work.frames[frameId];
    if (!frame) invalid('The selected Design frame is missing.');
    return frame;
}

function placementParameterUsage(work: DesignWorkV1, frameId: string, nodeId: string) {
    const frame = work.frames[frameId];
    const oldSubtree = frame && Object.hasOwn(frame.layerTree.nodes, nodeId)
        ? collectDesignLayerSubtree(frame.layerTree, nodeId)
        : undefined;
    const oldSubtreeKeys = new Set<string>();
    if (oldSubtree) {
        for (const layer of Object.values(oldSubtree.nodes)) {
            if (layer.kind !== 'element') continue;
            const key = designBlockParameterKey(layer);
            if (key) oldSubtreeKeys.add(key);
        }
    }
    const suffix = designPlacementScopedKey('', nodeId);
    for (const field of work.parameters ?? []) {
        if (field.key.endsWith(suffix)) oldSubtreeKeys.add(field.key);
    }
    // Never remove a parameter key that is still referenced outside this placement.
    const referencedElsewhere = new Set<string>();
    for (const [id, candidateFrame] of Object.entries(work.frames)) {
        for (const [layerId, layer] of Object.entries(candidateFrame.layerTree.nodes)) {
            if (id === frameId && oldSubtree && Object.hasOwn(oldSubtree.nodes, layerId)) continue;
            if (layer.kind !== 'element') continue;
            const key = designBlockParameterKey(layer);
            if (key && oldSubtreeKeys.has(key)) referencedElsewhere.add(key);
        }
    }
    return { oldSubtreeKeys, referencedElsewhere };
}

function reconcilePlacementParameters(
    existing: readonly DesignParameterV1[],
    { oldSubtreeKeys, referencedElsewhere }: ReturnType<typeof placementParameterUsage>,
    nextPlacementFields: readonly DesignParameterV1[],
): DesignParameterV1[] | undefined {
    const nextByKey = new Map(nextPlacementFields.map(field => [field.key, field]));
    const placed = new Set<string>();
    const reconciled: DesignParameterV1[] = [];
    for (const field of existing) {
        const replacement = nextByKey.get(field.key);
        if (replacement) {
            reconciled.push(replacement);
            placed.add(field.key);
            continue;
        }
        if (oldSubtreeKeys.has(field.key) && !referencedElsewhere.has(field.key)) {
            continue;
        }
        reconciled.push(field);
    }
    for (const field of nextPlacementFields) {
        if (!placed.has(field.key)) reconciled.push(field);
    }
    if (pluginJsonValuesEqual(existing as unknown as JsonValue, reconciled as unknown as JsonValue)) {
        return undefined;
    }
    return reconciled;
}

function sameLibraryAsset(a: DesignPackageAssetV1, b: DesignPackageAssetV1) {
    return a.mime === b.mime && a.bytes.length === b.bytes.length && a.bytes.every((byte, index) => byte === b.bytes[index]);
}

/** Resolve package-local IDs against the recipient's bytes before placing or releasing any bindings. */
function transferLibraryMedia({ layerTree, parameters }: Pick<DesignBlockV1, 'layerTree' | 'parameters'>,
    source: PackageMedia, destination: PackageMedia, destinationIds?: readonly string[]) {
    const installed = new Set(destinationIds);
    const faces = collectDesignFontFaces(source?.fontFaces, [{ layerTree }]);
    const referenced = new Set([
        ...designBlockAssetIds(layerTree, parameters), ...designPlacementResetAssetIds(layerTree), ...faces.map(face => face.assetId),
    ]);
    const remaps = new Map<string, string>();
    const added = new Map<string, DesignPackageAssetV1>();
    for (const id of referenced) {
        let asset = requireAsset(source?.assets, id);
        let existing = added.get(id) ?? destination?.assets.get(id);
        if (existing && !sameLibraryAsset(existing, asset)) {
            asset = createDesignPackageAssetV1(asset.mime, asset.bytes);
            existing = added.get(asset.assetId) ?? destination?.assets.get(asset.assetId);
            if (existing && !sameLibraryAsset(existing, asset)) {
                invalid('The selected layer needs an asset that is unavailable in the destination.');
            }
            remaps.set(id, asset.assetId);
        }
        if (!existing || !installed.has(asset.assetId)) added.set(asset.assetId, asset);
    }
    const assetId = (id: string) => remaps.get(id) ?? id;
    return {
        layerTree: remaps.size ? remapDesignLayerCopy(layerTree, undefined, assetId).layerTree : layerTree,
        parameters: remaps.size ? parameters?.map(parameter => parameter.kind === 'image' && parameter.defaultAssetId
            ? { ...parameter, defaultAssetId: assetId(parameter.defaultAssetId) } : parameter) : parameters,
        added: { assets: [...added.values()], faces: faces.map(face => ({ ...face, assetId: assetId(face.assetId) })) },
    };
}

function libraryImageAttribution({ system }: SystemBasis, assetId: string) {
    let credit: Record<string, string> | undefined;
    for (const { layerTree } of [...(system.blocks ?? []), ...system.specimens]) {
        for (const layer of Object.values(layerTree.nodes)) {
            if (layer.kind !== 'element' || layer.tag !== 'img' || layer.assetId !== assetId) continue;
            const attribution = readDesignMediaAttribution(layer);
            if (Object.keys(attribution).length === 0) continue;
            if (credit && !pluginJsonValuesEqual(credit, attribution)) return {};
            credit = attribution;
        }
    }
    return credit ?? {};
}

function prepareEditedWork(existingMedia: PackageMedia, work: DesignWorkV1, added: LibraryMediaAdditions) {
    if (added.assets.length === 0 && added.faces.length === 0) return { work, media: existingMedia };
    const { snapshot, ...media } = prepareDesignWorkMedia(work, existingMedia, added);
    return { work: snapshot, media };
}

function saveEditedWork(context: PluginAccountActionContext, basis: OpenArtifactWork, work: DesignWorkV1, added: LibraryMediaAdditions) {
    const prepared = prepareEditedWork(basis.media, work, added);
    return save(context, basis, prepared.work, undefined, prepared.media === basis.media ? undefined : prepared.media);
}

const refreshPlacement = { frameId: designId, nodeId: designId, systemRef: ref.optional(), systemBodyVersion };
type RefreshPlacement = z.infer<z.ZodObject<typeof refreshPlacement>>;

async function refreshWorkBlocks(context: PluginAccountActionContext, basis: OpenArtifactWork,
    placements: readonly RefreshPlacement[], mode?: 'update' | 'reset' | 'detach' | 'swap', blockId?: string) {
    let { work } = basis;
    let media: PackageMedia = basis.media;
    const writeRevision = basis.artifact.revision.bodyVersion + 1;
    const systems = new Map<string, SystemBasis>();
    const inverses: { frameId: string; inverse: DesignLayerEditV1[] }[] = [];
    const droppedSlots = new Set<string>();
    let localChangesKept = 0;
    let detail: Omit<ReturnType<typeof refreshDesignBlockInstance>, 'operations' | 'parameters' | 'parameterCopies' | 'localChangesKept' | 'retainedLocalSlots'> | undefined;
    for (const { frameId, nodeId, systemRef, systemBodyVersion } of placements) {
        const frame = workFrame(work, frameId);
        const provenance = readDesignBlockProvenance(frame.layerTree.nodes[nodeId]);
        if (!provenance) invalid('Select a placed Design block.');
        let operations: DesignLayerEditV1[];
        let edits: ReturnType<typeof projectDesignPlacementParameters> = [];
        let added: LibraryMediaAdditions | undefined;
        let refreshedRootId = nodeId;
        let fieldCopies: Record<string, string> | undefined;
        if (mode === 'detach') {
            operations = [detachDesignBlockInstance(nodeId)];
        } else {
            if (!systemRef || (mode === 'swap' ? !blockId : provenance.systemId !== systemRef.artifactId)) {
                invalid('Select a library block for this placement.');
            }
            const key = JSON.stringify([systemRef.serverId, systemRef.artifactId, systemBodyVersion]);
            const source = systems.get(key) ?? await openSystem(context, systemRef, true, systemBodyVersion);
            systems.set(key, source);
            const block = readBlock(source, mode === 'swap' && blockId ? blockId : provenance.blockId);
            if (mode !== 'reset' && systemRef.artifactId === provenance.systemId
                && block.id === provenance.blockId && !hasDesignBlockUpdate(provenance.revision, block.revision)) continue;
            edits = mode === 'reset' ? [] : projectDesignPlacementParameters(work, frameId, nodeId).filter(field => field.edited);
            const usage = placementParameterUsage(work, frameId, nodeId);
            const transferred = transferLibraryMedia(block, source.media, media, work.assets);
            added = transferred.added;
            const prepared = prepareDesignBlockTokens(work, frame, block, source.system.tokenModes, writeRevision);
            work = prepared.work;
            const refreshed = refreshDesignBlockInstance(frame.layerTree, nodeId, {
                ...block, layerTree: transferred.layerTree, parameters: transferred.parameters,
            }, systemRef.artifactId, {
                preserveParameters: mode !== 'reset', previousParameters: work.parameters, separateParameters: usage.referencedElsewhere.size > 0,
                libraryTokens: prepared.libraryTokens,
            });
            const { operations: refreshOperations, parameters: placementParameters, parameterCopies, localChangesKept: kept,
                retainedLocalSlots, ...metadata } = refreshed;
            refreshedRootId = metadata.refreshedRootIds[0]!;
            fieldCopies = parameterCopies;
            localChangesKept += kept;
            const labels = new Map(edits.map(({ parameter }) => [parameter.key, parameter.label]));
            for (const name of metadata.droppedSlots) droppedSlots.add(labels.get(name) ?? name);
            detail = metadata;
            operations = refreshOperations;
            const replacement = refreshOperations.find(operation => operation.op === 'insert_layers');
            const fields = replacement && edits.length
                ? retainDesignPlacementFillDefaults(replacement.layerTree, placementParameters, edits, retainedLocalSlots, parameterCopies)
                : placementParameters;
            const parameters = reconcilePlacementParameters(work.parameters ?? [], usage, fields);
            if (parameters !== undefined) operations = [...operations, { op: 'set_parameters', parameters }];
        }
        const edited = editDesignWorkLayers(work, frameId, operations, writeRevision);
        work = edited.work;
        // Colors, numbers and choices live on their layer: name an edited one that the new version no longer carries.
        const fields = new Map(edits.length ? projectDesignPlacementParameters(work, frameId, refreshedRootId).map(field => [field.parameter.key, field]) : []);
        for (const { parameter, value } of edits) {
            if (parameter.kind !== 'color' && parameter.kind !== 'range' && parameter.kind !== 'enum') continue;
            const field = fields.get(fieldCopies?.[parameter.key] ?? parameter.key);
            if (!field?.edited && field?.value !== value) droppedSlots.add(parameter.label);
        }
        if (added) ({ work, media } = prepareEditedWork(media, work, added));
        inverses.push({ frameId, inverse: edited.inverse });
    }
    const frames = inverses.reverse().map(step => ({ ...step, frameRevision: workFrame(work, step.frameId).frameRevision }));
    context.signal.throwIfAborted();
    const saved = frames.length ? await save(context, basis, work, undefined, media === basis.media ? undefined : media)
        : { revision: basis.artifact.revision };
    return { saved, frames, localChangesKept, droppedSlots: [...droppedSlots].sort(), detail,
        themeModesChanged: work.themeModes !== basis.work.themeModes };
}

/** A placed part that would lie exactly over a layer beside it is moved right and down until both can be seen. */
function placeBesideLayers(frame: DesignLayerTreeV1, parentId: string | null | undefined, part: DesignLayerTreeV1) {
    const px = (value: string | undefined) => /^-?\d+(\.\d+)?px$/.test(value ?? '') ? Number.parseFloat(value!) : undefined;
    const spot = (tree: DesignLayerTreeV1, id: string) => {
        const layer = tree.nodes[id];
        const left = layer?.kind === 'element' ? px(layer.styles.left) : undefined;
        const top = layer?.kind === 'element' ? px(layer.styles.top) : undefined;
        return left === undefined || top === undefined ? undefined : { left, top };
    };
    const parent = parentId ? frame.nodes[parentId] : undefined;
    const taken = (parent?.kind === 'element' ? parent.children : frame.roots).flatMap(id => spot(frame, id) ?? []);
    for (const id of part.roots) {
        const at = spot(part, id);
        const layer = part.nodes[id];
        if (!at || layer?.kind !== 'element') continue;
        while (taken.some(other => other.left === at.left && other.top === at.top)) { at.left += 24; at.top += 24; }
        layer.styles.left = `${at.left}px`;
        layer.styles.top = `${at.top}px`;
    }
}

export const designBlockActions = {
    [ids.list]: defineDesignAccountAction(ids.list, { key: 'plugins.design.actions.system.blocks.list', fallback: 'List reusable Design blocks' }, z.strictObject({
        ref,
        includeLayerTrees: z.boolean().optional(),
    }), false, async (input, context) => {
        const { artifact, system } = await openSystem(context, input.ref, false);
        const blocks = system.blocks ?? [];
        if (input.includeLayerTrees === false) {
            return {
                revision: artifact.revision,
                blocks: blocks.map(({ id, title, revision, category, description, parameters }) => ({
                    id,
                    title,
                    revision,
                    ...(category === undefined ? {} : { category }),
                    ...(description === undefined ? {} : { description }),
                    ...(parameters === undefined ? {} : { parameters }),
                })),
            };
        }
        return { revision: artifact.revision, blocks };
    }, { invokingUi: true }),
    [ids.put]: defineDesignAccountAction(ids.put, { key: 'plugins.design.actions.system.blocks.put', fallback: 'Save reusable Design block' }, putInput, true, async (input, context) => {
        const target: SystemBasis | NewSystem = 'createSystem' in input
            ? { title: input.createSystem.title, ...(input.createSystem.forkFrom
                ? { from: await openSystem(context, input.createSystem.forkFrom) } : {}) }
            : await openSystemMutation(context, input);
        const basis = 'artifact' in target ? target : target.from;
        let tree: DesignLayerTreeV1;
        let added: LibraryMediaAdditions | undefined;
        let parameters = 'parameters' in input ? input.parameters : undefined;
        if ('fromWork' in input) {
            const source = await openDesignWorkRevision(context, input.fromWork.ref, input.fromWork.revision);
            const frame = workFrame(source.work, input.fromWork.frameId);
            tree = projectDesignBlockLayer(source.work, frame, input.fromWork.nodeId);
            if (input.fromWork.editableParameterKeys !== undefined) tree = selectDesignBlockParameters(tree, input.fromWork.editableParameterKeys);
            ({ tree, parameters } = releaseDesignBlockInstance(tree, designBlockParameters(tree, source.work.parameters)));
            ({ layerTree: tree, parameters, added } = transferLibraryMedia({ layerTree: tree, parameters },
                source.media, basis?.media, basis?.system.assets));
        } else {
            tree = input.layerTree;
            for (const id of designBlockAssetIds(tree, parameters)) requireAsset(basis?.media?.assets, id);
        }
        if (tree.roots.length === 0) invalid('A reusable Design block needs at least one layer.');
        const blocks = basis?.system.blocks ?? [];
        const prior = blocks.find(block => block.id === input.blockId);
        const block: DesignBlockV1 = { id: input.blockId, title: input.title,
            ...(input.category === undefined ? {} : { category: input.category }),
            ...(input.description === undefined ? {} : { description: input.description }),
            revision: 'artifact' in target ? nextDesignBlockRevision(target.artifact.revision.bodyVersion + 1, prior?.revision) : 1, layerTree: tree, ...(parameters?.length ? { parameters } : {}) };
        const saved = await saveSystem(context, target, prior ? blocks.map(entry => entry === prior ? block : entry) : [...blocks, block], added);
        return isPluginActionApprovalRequestCreated(saved) ? saved : { ...saved, block };
    }, { invokingUi: true }),
    [ids.delete]: defineDesignAccountAction(ids.delete, { key: 'plugins.design.actions.system.blocks.delete', fallback: 'Delete reusable Design block' }, z.strictObject(blockMutation), true,
        async (input, context) => {
            const basis = await openSystemMutation(context, input);
            const block = readBlock(basis, input.blockId);
            return saveSystem(context, basis, basis.system.blocks!.filter(entry => entry.id !== block.id));
        }, { invokingUi: true }),
    [ids.insert]: defineDesignAccountAction(ids.insert, { key: 'plugins.design.actions.work.insert-block', fallback: 'Insert reusable Design block' }, z.strictObject({
        ...workMutation, blockId: designId, ...placement,
    }), true, async (input, context) => {
        const { basis, system } = await openBlockInsertion(context, input);
        const block = readBlock(system, input.blockId);
        const frame = workFrame(basis.work, input.frameId);
        const revision = basis.artifact.revision.bodyVersion + 1;
        const prepared = prepareDesignBlockTokens(basis.work, frame, block, system.system.tokenModes, revision);
        const transferred = transferLibraryMedia(block, system.media, basis.media, basis.work.assets);
        const { layerTree, parameters } = placeDesignBlock({
            ...block, layerTree: transferred.layerTree, parameters: transferred.parameters,
        }, input.systemRef.artifactId, () => globalThis.crypto.randomUUID(), prepared.libraryTokens);
        placeBesideLayers(frame.layerTree, input.parentId, layerTree);
        const operations: DesignLayerEditV1[] = [
            { op: 'insert_layers', parentId: input.parentId ?? null, index: input.index, layerTree },
            ...(parameters.length > 0 ? [{ op: 'set_parameters' as const, parameters: [...(basis.work.parameters ?? []), ...parameters] }] : []),
        ];
        const edited = editDesignWorkLayers(prepared.work, input.frameId, operations, revision);
        const saved = await saveEditedWork(context, basis, edited.work, transferred.added);
        return { ...saved, insertedRootIds: layerTree.roots, inverse: edited.inverse, frameRevision: edited.work.frames[input.frameId]!.frameRevision,
            ...(prepared.work !== basis.work ? { themeModesChanged: true } : {}) };
    }, { invokingUi: true }),
    [ids.insertImage]: defineDesignAccountAction(ids.insertImage, { key: 'plugins.design.actions.work.insert-image', fallback: 'Insert an image from a Design System' }, z.strictObject({
        ...workMutation, ...placement, assetId: designId, alt: z.string(),
    }), true, async (input, context) => {
        const { basis, system } = await openBlockInsertion(context, input);
        const asset = requireAsset(system.media?.assets, input.assetId);
        if (!DESIGN_IMAGE_MIME_TYPES.some(mime => mime === asset.mime)) invalid('Select an image from the Design System.');
        const nodeId = globalThis.crypto.randomUUID();
        const layerTree: DesignLayerTreeV1 = { roots: [nodeId], nodes: { [nodeId]: {
            kind: 'element', namespace: 'html', tag: 'img', children: [],
            attributes: { alt: input.alt, ...libraryImageAttribution(system, asset.assetId) },
            styles: {}, assetId: asset.assetId,
        } } };
        const transferred = transferLibraryMedia({ layerTree }, system.media, basis.media, basis.work.assets);
        const operations: DesignLayerEditV1[] = [{ op: 'insert_layers', parentId: input.parentId ?? null, index: input.index, layerTree: transferred.layerTree }];
        const edited = editDesignWorkLayers(basis.work, input.frameId, operations, basis.artifact.revision.bodyVersion + 1);
        const saved = await saveEditedWork(context, basis, edited.work, transferred.added);
        return { ...saved, insertedRootIds: layerTree.roots, inverse: edited.inverse, frameRevision: edited.work.frames[input.frameId]!.frameRevision };
    }, { invokingUi: true }),
    [ids.refresh]: defineDesignAccountAction(ids.refresh, { key: 'plugins.design.actions.work.refresh-block', fallback: 'Refresh reusable Design block' }, z.union([
        z.strictObject({ ...mutation, ...refreshPlacement,
            mode: z.enum(['update', 'reset', 'detach', 'swap']).optional(), blockId: z.optional(designId) }),
        z.strictObject({ ...mutation, placements: z.array(z.strictObject(refreshPlacement)).min(1) }),
    ]), true, async (input, context): Promise<JsonValue> => {
        const basis = await readMutation(context, input);
        if ('placements' in input) {
            const { saved, frames, localChangesKept, droppedSlots, themeModesChanged } = await refreshWorkBlocks(context, basis, input.placements);
            return { ...saved, frames, localChangesKept, droppedSlots, ...(themeModesChanged ? { themeModesChanged } : {}) };
        }
        const { saved, frames, detail, localChangesKept, droppedSlots, themeModesChanged } = await refreshWorkBlocks(context, basis, [input], input.mode, input.blockId);
        const change = frames[0];
        return { ...saved, ...detail, ...(input.mode !== 'detach' ? { localChangesKept, droppedSlots } : {}), frameRevision: change?.frameRevision ?? workFrame(basis.work, input.frameId).frameRevision,
            ...(change ? { inverse: change.inverse } : {}), ...(themeModesChanged ? { themeModesChanged } : {}) };
    }, { invokingUi: true }),
} as const;

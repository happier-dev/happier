import { computeSha256HexDigest, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { encodeBase64, pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { createPortablePathCollisionRegistry, isPortableRelativePath } from '@happier-dev/plugin-sdk/protocol';
import type { z } from 'zod';
import { collectEditableDesignFrameAssetIds, collectEditableDesignSceneAssetIds, designBlockParameterKey, designPlacementResetAssetIds } from '../artifacts/designBlocks.js';
import { projectDesignFrameHandoff } from '../artifacts/designExport.js';
import { sameDesignInlineStyles, sameDesignLayerTree } from '../artifacts/designMarkup.js';

import {
    createDesignPackageAssetV1, includeDesignWorkAssetIds, type DesignPackageAssetV1, type DesignPackageFontFaceV1,
} from '../artifacts/designPackageV1.js';
import {
    computeRepoFrameRevision, createDesignRepoFrameEntries, decodeDesignRepoFrame, decodeDesignRepoManifest, decodeDesignRepoWork,
    encodeDesignRepoFrame, encodeDesignRepoManifest, type DesignRepoManifest,
} from '../artifacts/designRepoFormat.js';
import {
    designLayerEditRemovesToken, designLayerEditUsesMode, DesignWorkV1Schema,
    setDesignWorkPages, type DesignFrameV1, type DesignWorkV1,
} from '../artifacts/designWorkV1.js';
import { designWorkWithEffectiveTokens, editDesignWithLinkedTokens, projectDesignSceneTokenModes } from '../render/resolveDesignRenderScene.js';
import { readDeclaredDesignTokens } from '../sources/extractDesignEvidence.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { applyDesignFrameOperations, checksAfterEdit } from './designFrameEditing.js';
import type { DesignBreakpointProjection, DesignTokenModeV1 } from '../artifacts/designSystemV1.js';
import {
    DESIGN_REPO_DIRECTORY, DESIGN_REPO_MANIFEST, DESIGN_REPO_MEDIA_CHUNK_BYTES, DesignRepoRefSchema,
    type DesignRepoAssetChunkRequest, type DesignRepoAssetChunkResult, type DesignRepoAssetDemand,
    type DesignRepoFrameEditInputSchema, type DesignRepoListResult, type DesignRepoMarkupConfirmation, type DesignRepoPagesInputSchema, type DesignRepoRef, type DesignRepoSaveBasis, type DesignRepoSaveResult,
} from './designRepoContracts.js';

type AdmitCheckout = NonNullable<NonNullable<PluginInvocationContext['services']['worktreeEnvironment']>['admitCheckout']>;

/** IO already admitted for this invocation's requester and exact checkout. */
export type DesignRepoCheckout = NonNullable<Awaited<ReturnType<AdmitCheckout>>>;

type WriteExpectation = NonNullable<Parameters<NonNullable<DesignRepoCheckout['replaceFile']>>[0]['expectedOperandHashes']>;
type FrameEntry = DesignRepoManifest['frames'][string];
type CheckoutAddress = Pick<DesignRepoRef, 'workspaceId' | 'machineId'>;
type RepoMedia = Readonly<{ assets: readonly DesignPackageAssetV1[]; fontFaces?: readonly DesignPackageFontFaceV1[] }>;
type CopyInput = Readonly<{ ref: DesignRepoRef; title: string; work: DesignWorkV1; media?: RepoMedia }>;
type SaveInput = Omit<CopyInput, 'title'> & Readonly<{
    repoSaveBasis: DesignRepoSaveBasis; before: DesignWorkV1; title?: string; confirmUnsupportedMarkup?: DesignRepoMarkupConfirmation;
    linkedTokens?: true; preserveTokenBindings?: true; repoTokenModes?: readonly DesignTokenModeV1[];
}>;

function fail(code: string, message: string, details?: JsonValue): never {
    throw new PluginError({ code, message, ...(details === undefined ? {} : { details }) });
}

export async function admitDesignRepoCheckout(context: Pick<PluginInvocationContext, 'services'>,
    address: CheckoutAddress, access: 'read' | 'write') {
    const checkout = await context.services.worktreeEnvironment?.admitCheckout?.({
        workspaceId: address.workspaceId, machineId: address.machineId, access,
    });
    if (!checkout) return fail('source_unavailable', 'Open this Project on the Machine with this checkout.');
    return checkout;
}

function conflict(file: string): never {
    return fail('version_mismatch', 'The Design files changed. Open the latest version to continue.', { file });
}

function unobserved(file: string): never {
    return fail('design_invalid_edit', 'Read the repository Work to get its save basis.', { file });
}

function missing(file: string): never {
    return fail('design_repo_file_invalid', 'A Design file is missing. Refresh to open the current version.', { file });
}

function folderPath(ref: DesignRepoRef): string {
    return ref.path.slice(0, -DESIGN_REPO_MANIFEST.length);
}

function frameFiles(frame: FrameEntry): string[] {
    return frame.stylesheetFile ? [frame.file, frame.stylesheetFile] : [frame.file];
}

async function readManifest(checkout: DesignRepoCheckout, ref: DesignRepoRef, expectedHash?: string) {
    const [raw] = await checkout.readFiles([ref.path]);
    if (raw === undefined) {
        if (expectedHash !== undefined) conflict(DESIGN_REPO_MANIFEST);
        return missing(DESIGN_REPO_MANIFEST);
    }
    const manifestHash = computeSha256HexDigest(raw);
    if (expectedHash !== undefined && manifestHash !== expectedHash) conflict(DESIGN_REPO_MANIFEST);
    return { ...decodeDesignRepoManifest(raw), manifestHash };
}

async function readOperands(checkout: DesignRepoCheckout, ref: DesignRepoRef, paths: readonly string[]) {
    const folder = folderPath(ref);
    const raw = paths.length ? await checkout.readFiles(paths.map(path => folder + path)) : [];
    return new Map(paths.map((path, index) => [path, raw[index]] as const));
}

function collectManifestSceneAssetIds(manifest: DesignRepoManifest): ReadonlySet<string> {
    const assets = new Set(manifest.fontFaces.map(face => face.assetId));
    for (const frame of Object.values(manifest.frames)) {
        for (const assetId of frame.assetIds ?? []) assets.add(assetId);
    }
    for (const parameter of manifest.parameters ?? []) {
        if (parameter.kind === 'image' && parameter.defaultAssetId) assets.add(parameter.defaultAssetId);
    }
    return assets;
}

type RepoReadOptions = Readonly<{
    includeAssets?: DesignRepoAssetDemand; includeAssetMimes?: boolean; repoSaveBasis?: DesignRepoSaveBasis; verifyAllObserved?: boolean;
    requireSceneBasis?: boolean; linkedTokens?: boolean;
}>;
type ObservedManifest = Awaited<ReturnType<typeof readManifest>>;

export async function openDesignRepoWork(checkout: DesignRepoCheckout, ref: DesignRepoRef, options: RepoReadOptions = {}) {
    const manifest = await readManifest(checkout, ref, options.repoSaveBasis?.manifestHash);
    return (await openDesignRepoManifest(checkout, ref, manifest, options)).opened;
}

function repoAssetFiles(assets: DesignRepoManifest['assets']): NonNullable<DesignRepoSaveBasis['assetFiles']> {
    return Object.fromEntries(Object.entries(assets).map(([id, entry]) => [id, entry.file]));
}

function linkedSystemPaths(system: DesignRepoManifest['designSystemRef']): string[] {
    return system ? [system.designMdPath, ...(system.tokensCssPath ? [system.tokensCssPath] : [])] : [];
}

async function openDesignRepoManifest(checkout: DesignRepoCheckout, ref: DesignRepoRef,
    { value: manifest, manifestHash }: ObservedManifest, options: RepoReadOptions) {
    const { includeAssets = true, includeAssetMimes, repoSaveBasis: expected, verifyAllObserved = true, requireSceneBasis = false,
        linkedTokens = verifyAllObserved } = options;
    const verifyScene = includeAssets === 'scene' && expected && verifyAllObserved;
    const requireObservation = Boolean(expected && verifyAllObserved && requireSceneBasis && includeAssets !== false);
    const assets = Object.entries(manifest.assets);
    const observed = expected?.files ?? {};
    const recover = typeof includeAssets === 'object' ? new Set(includeAssets.recover) : undefined;
    const manifestSceneAssets = includeAssets === 'scene' ? collectManifestSceneAssetIds(manifest) : undefined;
    const framePaths = Object.values(manifest.frames).flatMap(frameFiles);
    const assetPaths = assets.filter(([id, { file }]) =>
        includeAssets === true || recover?.has(id)
        || (includeAssets === 'scene' && manifestSceneAssets?.has(id))
        || (includeAssets !== 'scene' && verifyAllObserved && Object.hasOwn(observed, file)),
    ).map(([, { file }]) => file);
    const operandPaths = [...framePaths, ...assetPaths];
    const system = linkedTokens ? manifest.designSystemRef : undefined;
    const systemPaths = linkedSystemPaths(system);
    const folder = folderPath(ref);
    const operands = [...operandPaths.map(path => folder + path), ...systemPaths];
    const bytes = operands.length ? await checkout.readFiles(operands) : [];
    const files = new Map<string, Uint8Array>();
    const hashes = new Map<string, string>();
    const addOperand = (file: string, value: Uint8Array | undefined, required = false) => {
        const observedHash = observed[file];
        if (value === undefined) {
            if (required || observedHash !== undefined) conflict(file);
            return missing(file);
        }
        const hash = computeSha256HexDigest(value);
        if ((required || (verifyScene && observedHash !== undefined)) && observedHash !== hash) {
            if (observedHash === undefined) unobserved(file);
            conflict(file);
        }
        files.set(file, value);
        hashes.set(file, hash);
    };
    framePaths.forEach((file, index) => addOperand(file, bytes[index], requireObservation));
    const systemFiles = system ? Object.fromEntries(systemPaths.map((file, index) => {
        const value = bytes[operandPaths.length + index];
        const hash = value ? computeSha256HexDigest(value) : null;
        if (expected && expected.systemFiles?.[file] !== hash) conflict(file);
        return [file, hash];
    })) : undefined;
    const decoder = system ? new TextDecoder() : undefined;
    const repoTokenModes = decoder ? readDeclaredDesignTokens({
        designMarkdown: decoder.decode(bytes[operandPaths.length]),
        tokensCss: decoder.decode(bytes[operandPaths.length + 1]),
    }).modes : undefined;
    const { work, diagnostics } = decodeDesignRepoWork(manifest, files);
    let mediaAssets = assets;
    const demanded = includeAssets === 'scene' || requireObservation ? collectEditableDesignSceneAssetIds(work, manifest.fontFaces) : undefined;
    if (includeAssets === 'scene') {
        mediaAssets = assets.filter(([id]) => demanded?.has(id));
        // Manifest hints let the first batch prefetch media. The decoded scene determines what must exist.
        const prefetched = new Map(assetPaths.map((file, index) => [file, bytes[framePaths.length + index]] as const));
        const additionalAssets: string[] = [];
        for (const [, { file }] of mediaAssets) {
            if (prefetched.has(file)) addOperand(file, prefetched.get(file), requireObservation);
            else additionalAssets.push(file);
        }
        if (additionalAssets.length) {
            for (const [file, value] of await readOperands(checkout, ref, additionalAssets)) addOperand(file, value, requireObservation);
        }
    } else {
        const requiredFiles = new Set(assets.filter(([id]) => requireObservation && demanded?.has(id)).map(([, { file }]) => file));
        assetPaths.forEach((file, index) => {
            const value = bytes[framePaths.length + index];
            if (recover && value === undefined) return;
            addOperand(file, value, requiredFiles.has(file));
        });
        if (recover) mediaAssets = assets.filter(([id, { file }]) => recover.has(id) && files.has(file));
    }
    if (verifyAllObserved && includeAssets !== 'scene') {
        for (const [file, hash] of Object.entries(observed)) {
            if (hashes.get(file) !== hash) conflict(file);
        }
    }
    const media = includeAssets && mediaAssets.length ? {
        assets: new Map(mediaAssets.map(([assetId, { file, mime }]) => [assetId, {
            assetId, mime, bytes: files.get(file)!, sha256: hashes.get(file)!,
        }])),
        fontFaces: recover ? manifest.fontFaces.filter(face => {
            const file = manifest.assets[face.assetId]?.file;
            return recover.has(face.assetId) && file !== undefined && files.has(file);
        }) : manifest.fontFaces,
    } : undefined;
    const opened = { ref, title: manifest.title, work, diagnostics, media, designSystemRef: manifest.designSystemRef,
        mediaTransferPaths: Object.fromEntries(mediaAssets.map(([id, entry]) => [id, folder + entry.file])),
        ...(includeAssetMimes ? { assetMimes: Object.fromEntries(assets.map(([id, { mime }]) => [id, mime])) } : {}),
        ...(repoTokenModes ? { repoTokenModes } : {}),
        repoSaveBasis: { manifestHash, files: Object.fromEntries(hashes), assetFiles: repoAssetFiles(manifest.assets),
            ...(systemFiles ? { systemFiles } : {}) } };
    return { opened, operands: { files, hashes } };
}

export async function readDesignRepoAssetChunk(
    context: Pick<PluginInvocationContext, 'services'>,
    request: DesignRepoAssetChunkRequest,
): Promise<DesignRepoAssetChunkResult> {
    const read = context.services.worktreeEnvironment?.readTransfer;
    if (!read) return fail('source_unavailable', 'This Machine does not support repository media transfer.');
    if (request.length > DESIGN_REPO_MEDIA_CHUNK_BYTES) {
        return fail('result_too_large', 'Requested repository media range exceeds the Action response limit.');
    }
    const range = await read({ id: request.transferId, path: request.path, offset: request.offset, length: request.length });
    if (!range) return missing(request.path);
    if (request.offset > range.sizeBytes) {
        return fail('design_invalid_edit', 'Requested media offset exceeds the asset size.');
    }
    return {
        assetId: request.assetId,
        mime: request.mime,
        offset: request.offset,
        sizeBytes: range.sizeBytes,
        // The transfer receiver verifies the advertised digest against the complete bytes.
        sha256: request.expectedHash,
        base64: encodeBase64(range.bytes),
    };
}

export async function listDesignRepoWorks(checkout: DesignRepoCheckout, address: CheckoutAddress): Promise<DesignRepoListResult['works']> {
    const dirs = await checkout.listDirectory(DESIGN_REPO_DIRECTORY);
    const refs = (dirs ?? []).flatMap(entry => {
        if (entry.kind !== 'directory') return [];
        const parsed = DesignRepoRefSchema.safeParse({
            ...address, kind: 'repo', path: `${DESIGN_REPO_DIRECTORY}/${entry.name}/${DESIGN_REPO_MANIFEST}`,
        });
        return parsed.success ? [parsed.data] : [];
    }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    if (!refs.length) return [];
    const manifests = await checkout.readFiles(refs.map(ref => ref.path));
    return refs.flatMap((ref, index): DesignRepoListResult['works'] => {
        const bytes = manifests[index];
        if (!bytes) return [];
        try {
            return [{ ref, title: decodeDesignRepoManifest(bytes).value.title }];
        } catch (error) {
            if (error instanceof PluginError && error.code === 'design_repo_file_invalid') return [{ ref, errorCode: error.code }];
            throw error;
        }
    });
}

function writer(checkout: DesignRepoCheckout) {
    const replaceFile = checkout.replaceFile?.bind(checkout);
    if (!replaceFile) return fail('source_unavailable', 'Open this Project on a Machine that can edit this checkout.');
    return async (path: string, bytes: Uint8Array, expectedHash: string | null, expectedOperandHashes?: WriteExpectation) => {
        const result = await replaceFile({ path, bytes, expectedHash, ...(expectedOperandHashes ? { expectedOperandHashes } : {}) });
        if (result.success) return result.hash;
        if (result.errorCode === 'hash_mismatch' || result.errorCode === 'expected_file_missing' || result.errorCode === 'expected_file_absent') {
            return conflict(path);
        }
        return fail(result.errorCode, result.error);
    };
}

function manifestFields(work: DesignWorkV1) {
    const { v, roots, nodes, viewports, breakpoints, themeModes, parameters } = work;
    return { v, roots, nodes, viewports, themeModes,
        ...(breakpoints === undefined ? {} : { breakpoints }), ...(parameters === undefined ? {} : { parameters }) };
}

function frameMapping(frame: DesignFrameV1) {
    return { id: frame.frameId,
        ...(frame.viewportId === undefined ? {} : { viewportId: frame.viewportId }),
        ...(frame.modeId === undefined ? {} : { modeId: frame.modeId }) };
}

function immutablePath(path: string) {
    // The logical identity remains in work.json. Indirection keeps prior scene references readable through publication.
    const slash = path.indexOf('/');
    return `${path.slice(0, slash)}/${globalThis.crypto.randomUUID()}${path.slice(path.lastIndexOf('.'))}`;
}

function assetPath(asset: DesignPackageAssetV1) {
    const subtype = asset.mime.slice(asset.mime.indexOf('/') + 1);
    const ext = subtype === 'svg+xml' ? 'svg' : subtype.split(/[.+]/u)[0];
    const preferred = `assets/${asset.assetId}.${ext}`;
    return !asset.assetId.includes('/') && isPortableRelativePath(preferred)
        ? preferred : `assets/${computeSha256HexDigest(asset.assetId)}.${ext}`;
}

function fontFaceIdentityKey(face: DesignPackageFontFaceV1): string {
    return JSON.stringify([face.assetId, face.family, face.style ?? null, face.weight ?? null, face.unicodeRange ?? null]);
}

function planAssets(work: DesignWorkV1, media: RepoMedia | undefined, previous?: DesignRepoManifest) {
    const paths = createPortablePathCollisionRegistry();
    for (const { file } of Object.values(previous?.assets ?? {})) paths.add(file, 'file');
    const pending = new Map<string, Uint8Array>();
    const incoming = new Map(media?.assets.map(asset => [asset.assetId, asset]));
    const assets = Object.fromEntries<DesignRepoManifest['assets'][string]>(work.assets.map(assetId => {
        const existing = previous?.assets[assetId];
        if (existing) return [assetId, existing] as const;
        const asset = incoming.get(assetId);
        if (!asset) return fail('design_invalid_snapshot', 'The Design Work is missing a referenced asset.', { assetId });
        // Use the existing package owner's media admission for copies and additions.
        createDesignPackageAssetV1(asset.mime, asset.bytes);
        let file = assetPath(asset);
        if (paths.add(file, 'file') !== null) file = immutablePath(file);
        pending.set(file, asset.bytes);
        return [assetId, { file, mime: asset.mime }] as const;
    }));
    const fontFaces = (previous?.fontFaces ?? []).filter(face => Object.hasOwn(assets, face.assetId));
    const seenFontFaces = new Set(fontFaces.map(fontFaceIdentityKey));
    for (const face of media?.fontFaces ?? []) {
        if (!Object.hasOwn(assets, face.assetId)) continue;
        const faceKey = fontFaceIdentityKey(face);
        if (!seenFontFaces.has(faceKey)) {
            seenFontFaces.add(faceKey);
            fontFaces.push(face);
        }
    }
    return { assets, fontFaces, pending };
}

type RepoWrite = ReturnType<typeof writer>;

async function stageFile(checkout: DesignRepoCheckout, write: RepoWrite, folder: string, path: string, bytes: Uint8Array) {
    try {
        return { path, hash: await write(folder + path, bytes, null) };
    } catch (error) {
        if (!(error instanceof PluginError) || error.code !== 'version_mismatch') throw error;
        // An interrupted earlier copy or import may have already written this immutable member.
        const [existing] = await checkout.readFiles([folder + path]);
        const hash = computeSha256HexDigest(bytes);
        if (existing && computeSha256HexDigest(existing) === hash) return { path, hash };
        const alternate = immutablePath(path);
        return { path: alternate, hash: await write(folder + alternate, bytes, null) };
    }
}

export async function copyDesignWorkToRepo(checkout: DesignRepoCheckout, input: CopyInput & Readonly<{
    sourceSystem?: { ref: DesignRepoManifest['designSystemRef']; files: DesignRepoSaveBasis['systemFiles'] };
}>) {
    const { ref, title, work, media, sourceSystem } = input;
    const write = writer(checkout);
    const discoveryPaths = sourceSystem ? [] : ['DESIGN.md', 'tokens.css'];
    const [existing, designMd, tokensCss] = await checkout.readFiles([ref.path, ...discoveryPaths]);
    if (existing !== undefined) fail('design_repo_folder_taken', 'This folder already has a design. Choose another name.');
    const folder = folderPath(ref);
    const frames = createDesignRepoFrameEntries(work.frames);
    const { assets, fontFaces, pending } = planAssets(work, media);
    const files: Record<string, string> = {};
    const frameRevisions: Record<string, number> = {};
    const stagingTasks: Array<Promise<void>> = [];
    for (const frame of Object.values(work.frames)) {
        const entry = frames[frame.frameId]!;
        const { html, css } = encodeDesignRepoFrame(frame);
        frameRevisions[frame.frameId] = computeRepoFrameRevision(html, css);
        stagingTasks.push(stageFile(checkout, write, folder, entry.file, html).then(stagedHtml => {
            entry.file = stagedHtml.path;
            files[stagedHtml.path] = stagedHtml.hash;
        }));
        if (css && entry.stylesheetFile) {
            stagingTasks.push(stageFile(checkout, write, folder, entry.stylesheetFile, css).then(stagedCss => {
                entry.stylesheetFile = stagedCss.path;
                files[stagedCss.path] = stagedCss.hash;
            }));
        }
    }
    for (const asset of Object.values(assets)) {
        stagingTasks.push(stageFile(checkout, write, folder, asset.file, pending.get(asset.file)!).then(staged => {
            asset.file = staged.path;
            files[staged.path] = staged.hash;
        }));
    }
    await Promise.all(stagingTasks);
    const designMdHash = designMd === undefined ? null : computeSha256HexDigest(designMd);
    const tokensCssHash = tokensCss === undefined ? null : computeSha256HexDigest(tokensCss);
    const designSystemRef = sourceSystem ? sourceSystem.ref : designMdHash === null ? undefined : {
        kind: 'repo' as const, designMdPath: 'DESIGN.md', ...(tokensCssHash === null ? {} : { tokensCssPath: 'tokens.css' }),
    };
    const systemFiles = sourceSystem ? sourceSystem.files : designMdHash === null ? undefined : {
        'DESIGN.md': designMdHash, ...(tokensCssHash === null ? {} : { 'tokens.css': tokensCssHash }),
    };
    const manifest = { ...manifestFields(work), title, frames, assets, fontFaces, ...(designSystemRef ? { designSystemRef } : {}) };
    const operands = {
        ...Object.fromEntries(Object.entries(files).map(([file, hash]) => [folder + file, hash])),
        ...(sourceSystem ? systemFiles : { 'DESIGN.md': designMdHash, 'tokens.css': tokensCssHash }),
    };
    const manifestHash = await write(ref.path, encodeDesignRepoManifest(manifest), null, operands);
    return { repoSaveBasis: { manifestHash, files, assetFiles: repoAssetFiles(assets), ...(systemFiles ? { systemFiles } : {}) }, frameRevisions,
        workspaceFileWrite: { workspaceId: ref.workspaceId, path: ref.path, hash: manifestHash } };
}

function changedFrameBytes(before: DesignFrameV1 | undefined, next: DesignFrameV1) {
    return {
        html: !before || !sameDesignInlineStyles(before.styles, next.styles)
            || !sameDesignLayerTree(before.layerTree, next.layerTree),
        css: (before?.stylesheet ?? '') !== next.stylesheet,
    };
}

function sameBytes(a: Uint8Array | undefined, b: Uint8Array) {
    return a?.byteLength === b.byteLength && a.every((byte, index) => byte === b[index]);
}

function changedAssetBindings(before: DesignFrameV1 | undefined, next: DesignFrameV1): ReadonlySet<string> {
    const changed = new Set<string>();
    const old = before?.layerTree.nodes ?? {};
    for (const [id, layer] of Object.entries(next.layerTree.nodes)) {
        const previous = old[id];
        const oldAsset = previous?.kind === 'element' ? previous.assetId : undefined;
        const newAsset = layer.kind === 'element' ? layer.assetId : undefined;
        if (oldAsset === newAsset) continue;
        if (oldAsset) changed.add(oldAsset);
        if (newAsset) changed.add(newAsset);
    }
    for (const [id, layer] of Object.entries(old)) {
        if (layer.kind === 'element' && layer.assetId && !Object.hasOwn(next.layerTree.nodes, id)) changed.add(layer.assetId);
    }
    const oldReset = new Set(before && designPlacementResetAssetIds(before.layerTree));
    const newReset = new Set(designPlacementResetAssetIds(next.layerTree));
    for (const id of oldReset) if (!newReset.has(id)) changed.add(id);
    for (const id of newReset) if (!oldReset.has(id)) changed.add(id);
    return changed;
}

function changedManifestAssetBindings(previous: DesignRepoManifest, work: DesignWorkV1,
    fontFaces: readonly DesignPackageFontFaceV1[]): ReadonlySet<string> {
    const changed = new Set<string>();
    const before = new Map(previous.parameters?.flatMap(parameter =>
        parameter.kind === 'image' ? [[parameter.key, parameter.defaultAssetId] as const] : []));
    for (const parameter of work.parameters ?? []) {
        if (parameter.kind !== 'image') continue;
        const old = before.get(parameter.key);
        before.delete(parameter.key);
        if (old === parameter.defaultAssetId) continue;
        if (old) changed.add(old);
        if (parameter.defaultAssetId) changed.add(parameter.defaultAssetId);
    }
    for (const old of before.values()) if (old) changed.add(old);
    if (!pluginJsonValuesEqual(previous.fontFaces, fontFaces)) {
        const previousKeys = new Set(previous.fontFaces.map(fontFaceIdentityKey));
        const nextKeys = new Set(fontFaces.map(fontFaceIdentityKey));
        for (const face of previous.fontFaces) {
            if (!nextKeys.has(fontFaceIdentityKey(face))) changed.add(face.assetId);
        }
        for (const face of fontFaces) {
            if (!previousKeys.has(fontFaceIdentityKey(face))) changed.add(face.assetId);
        }
    }
    return changed;
}

export async function addDesignRepoMedia(checkout: DesignRepoCheckout, ref: DesignRepoRef, repoSaveBasis: DesignRepoSaveBasis,
    acquire: () => Promise<RepoMedia>, options?: Pick<RepoReadOptions, 'verifyAllObserved'>) {
    const observed = await readManifest(checkout, ref, repoSaveBasis.manifestHash);
    const { opened: { work: before } } = await openDesignRepoManifest(checkout, ref, observed, {
        includeAssets: false,
        repoSaveBasis: options?.verifyAllObserved === false ? repoSaveBasis : { ...repoSaveBasis, files: {} },
        verifyAllObserved: options?.verifyAllObserved,
    });
    const media = await acquire();
    const assetIds = [...new Set(media.assets.map(asset => asset.assetId))];
    const { saved } = await writeDesignRepoWork(checkout, {
        ref, repoSaveBasis, before, work: includeDesignWorkAssetIds(before, assetIds), media,
    }, observed);
    // Duplicate intake may have no guarded write. Check the original basis before acknowledging its result.
    if (!saved.workspaceFileWrite) await readManifest(checkout, ref, repoSaveBasis.manifestHash);
    return { ...saved, assetIds };
}

export async function editDesignRepoFrame(checkout: DesignRepoCheckout, input: z.output<typeof DesignRepoFrameEditInputSchema>,
    readBreakpoints: (work: DesignWorkV1) => Promise<DesignBreakpointProjection>,
    image?: Readonly<{ assetId: string; acquire: () => Promise<DesignPackageAssetV1> }>) {
    const { ref, repoSaveBasis, confirmUnsupportedMarkup, edit } = input;
    const { frameId, expectedFrameRevision, operations, allowLocked } = edit;
    const manifest = await readManifest(checkout, ref, repoSaveBasis.manifestHash);
    const source = await openDesignRepoManifest(checkout, ref, manifest, {
        includeAssets: false, repoSaveBasis, verifyAllObserved: false,
        // A token edit needs the linked tokens; every other edit reads only its frames.
        linkedTokens: operations.some(designLayerEditUsesMode),
    });
    const { opened } = source;
    const before = opened.work;
    const frame = before.frames[frameId];
    if (frame?.frameRevision !== expectedFrameRevision) {
        fail('version_mismatch', 'The repository Design frame changed. Refresh to open the current version.',
            frame ? { frameRevision: frame.frameRevision } : undefined);
    }
    const next = editDesignWithLinkedTokens(before, opened.repoTokenModes,
        effective => applyDesignFrameOperations(effective, frameId, operations, 1, allowLocked, image?.assetId));
    const updated = DesignWorkV1Schema.safeParse(next.work);
    if (!updated.success) fail('design_invalid_edit', 'The updated work has invalid scene references.');
    const asset = image && await image.acquire();
    if (asset && !updated.data.assets.includes(asset.assetId)) {
        fail('design_invalid_edit', 'The updated work has invalid scene references.');
    }
    const { saved, uncheckedSceneMedia } = await writeDesignRepoWork(checkout, {
        ref, repoSaveBasis, before, work: updated.data, confirmUnsupportedMarkup,
        observeSceneAssets: true,
        ...(opened.repoTokenModes ? { linkedTokens: true } : {}),
        ...(operations.some(designLayerEditRemovesToken) ? { preserveTokenBindings: true } : {}),
        ...(asset ? { media: { assets: [asset] } } : {}),
    }, manifest, source);
    const frameRevision = saved.frameRevisions[frameId]!;
    updated.data.frames[frameId] = { ...updated.data.frames[frameId]!, frameRevision };
    // Keep the editor's observations in its receipt. Check can reuse the edit's
    // snapshot only when the edit observed or guarded the complete scene.
    const files = { ...saved.repoSaveBasis.files };
    for (const [id, entry] of Object.entries(manifest.value.frames)) {
        if (saved.frameRevisions[id] !== before.frames[id]?.frameRevision) continue;
        for (const file of frameFiles(entry)) files[file] = opened.repoSaveBasis.files[file]!;
    }
    const [designCheck] = uncheckedSceneMedia || (manifest.value.designSystemRef && !opened.repoSaveBasis.systemFiles)
        ? []
        : await checksAfterEdit({ ref, repoSaveBasis: { ...saved.repoSaveBasis, files } }, updated.data, [frameId],
            () => readBreakpoints(updated.data), opened.repoTokenModes);
    return { ...saved, frameRevision, result: { inverse: next.inverse },
        ...(designCheck ? { designCheck } : { designCheckRead: {
            action: DESIGN_ACTION_IDS.read, input: { ref, includeAssets: 'scene' as const, renderTarget: { frameId } },
        } }) };
}

export async function updateDesignRepoPages(checkout: DesignRepoCheckout, input: z.output<typeof DesignRepoPagesInputSchema>) {
    const { ref, repoSaveBasis, confirmUnsupportedMarkup, pages } = input;
    const manifest = await readManifest(checkout, ref, repoSaveBasis.manifestHash);
    const source = await openDesignRepoManifest(checkout, ref, manifest, {
        includeAssets: false, repoSaveBasis, verifyAllObserved: false,
    });
    const { opened, operands } = source;
    const before = opened.work;
    const updated = DesignWorkV1Schema.safeParse(setDesignWorkPages(before, pages));
    if (!updated.success) fail('design_invalid_edit', 'The updated work has invalid scene references.');
    const work = updated.data;
    const { saved } = await writeDesignRepoWork(checkout, { ref, repoSaveBasis, before, work, confirmUnsupportedMarkup, observeSceneAssets: true }, manifest, source);
    // This receipt includes the full Work, so it can also acknowledge the retained frames it read.
    const files = { ...saved.repoSaveBasis.files };
    for (const id of Object.keys(work.frames)) {
        const entry = manifest.value.frames[id]!;
        for (const file of frameFiles(entry)) files[file] = operands.hashes.get(file)!;
    }
    const diagnostics = opened.diagnostics.filter(({ file }) => Object.hasOwn(files, file));
    return { ...saved, repoSaveBasis: { ...saved.repoSaveBasis, files }, work, diagnostics };
}

export async function saveDesignRepoWork(checkout: DesignRepoCheckout, input: SaveInput): Promise<DesignRepoSaveResult> {
    const { saved } = await writeDesignRepoWork(checkout, { ...input, observeSceneAssets: true, confirmDisplacedMarkup: true });
    return saved;
}

function removedWorkTokenNames(previous: readonly DesignTokenModeV1[], next: readonly DesignTokenModeV1[]) {
    const tokensByMode = new Map(next.map(mode => [mode.id, mode.tokens]));
    return previous.flatMap(({ id, tokens }) => {
        const retained = tokensByMode.get(id) ?? next[0]?.tokens;
        const names = Object.keys(tokens).filter(name => !retained || !Object.hasOwn(retained, name));
        return names.length ? [{ id, names }] : [];
    });
}

async function writeDesignRepoWork(checkout: DesignRepoCheckout,
    input: SaveInput & { observeSceneAssets?: true; confirmDisplacedMarkup?: true },
    observed?: ObservedManifest, source?: Awaited<ReturnType<typeof openDesignRepoManifest>>):
    Promise<{ saved: DesignRepoSaveResult; uncheckedSceneMedia: boolean }> {
    const { ref, repoSaveBasis, before, work, media } = input;
    const write = writer(checkout);
    const folder = folderPath(ref);
    const manifestBasis = observed ?? await readManifest(checkout, ref, repoSaveBasis.manifestHash);
    const { value: previous, eol, manifestHash } = manifestBasis;
    const repoTokenModes = input.repoTokenModes ?? source?.opened.repoTokenModes;
    const removedNames = removedWorkTokenNames(
        projectDesignSceneTokenModes(previous, repoTokenModes),
        projectDesignSceneTokenModes(work, repoTokenModes),
    );
    // Restores can remove a token incidentally, so also check for surviving bindings there.
    const recoveryRemovals = input.preserveTokenBindings ? removedNames : [];
    const retainedParameters = new Set(work.parameters?.map(({ key }) => key));
    const removedParameters = new Set(previous.parameters?.map(({ key }) => key).filter(key => !retainedParameters.has(key)));
    let operands = source?.operands;
    const { assets, fontFaces, pending: addedAssets } = planAssets(work, media, previous);
    const files = { ...repoSaveBasis.files };
    const pathsToGuard: Record<string, string | null> = {};
    if (input.linkedTokens || recoveryRemovals.length) {
        for (const file of linkedSystemPaths(previous.designSystemRef)) {
            const hash = repoSaveBasis.systemFiles?.[file];
            if (hash === undefined) conflict(file);
            pathsToGuard[file] = hash;
        }
    }
    const guard = (file: string, hash = files[file]) => {
        if (hash === undefined) return conflict(file);
        files[file] = hash;
        pathsToGuard[folder + file] = hash;
    };
    const guardBindingFrames = () => {
        // Sibling edits can add bindings without changing the manifest. Guard the observed frame
        // versions through publication, including frames that this save leaves untouched.
        for (const file of Object.values(previous.frames).flatMap(frameFiles)) {
            if (operands && repoSaveBasis.files[file] !== operands.hashes.get(file)) conflict(file);
            guard(file);
        }
    };
    if (recoveryRemovals.length || removedParameters.size) {
        const read = source ?? await openDesignRepoManifest(checkout, ref, manifestBasis, {
            includeAssets: false, repoSaveBasis, verifyAllObserved: false, linkedTokens: recoveryRemovals.length > 0,
        });
        operands = read.operands;
        const effective = recoveryRemovals.length ? designWorkWithEffectiveTokens(work, read.opened.repoTokenModes) : work;
        const modes = new Map(effective.themeModes.map(mode => [mode.id, mode]));
        const removed = recoveryRemovals.flatMap(({ id, names }) => {
            const mode = modes.get(id) ?? effective.themeModes[0];
            const missing = names.filter(name => !mode || !Object.hasOwn(mode.tokens, name));
            return missing.length ? [{ mode, names: new Set(missing) }] : [];
        });
        if (removed.length || removedParameters.size) {
            guardBindingFrames();
            const frames = Object.values(effective.frames);
            const parameterStillBound = removedParameters.size > 0 && frames.some(frame =>
                Object.values(frame.layerTree.nodes).some(layer => {
                    const key = designBlockParameterKey(layer);
                    return key !== undefined && removedParameters.has(key);
                }));
            const tokenStillBound = removed.some(({ mode, names }) => {
                const tokenScope = { ...effective, themeModes: mode ? [mode] : [] };
                return frames.some(frame => projectDesignFrameHandoff(tokenScope, frame).tokenNames.some(name => names.has(name)));
            });
            if (parameterStillBound || tokenStillBound) fail('design_invalid_edit', 'The updated work has invalid scene references.');
        }
    } else if (removedNames.length) {
        guardBindingFrames();
    }
    const guardExistingAsset = (assetId: string, selectedBytes?: Uint8Array) => {
        const file = previous.assets[assetId]?.file;
        if (!file) return;
        const hash = files[file] ?? (selectedBytes && computeSha256HexDigest(selectedBytes));
        if (hash === undefined) unobserved(file);
        guard(file, hash);
    };
    for (const assetId of Object.keys(previous.assets)) {
        if (!Object.hasOwn(assets, assetId)) guardExistingAsset(assetId);
    }
    const mediaAssetsById = media?.assets.length
        ? new Map(media.assets.map(asset => [asset.assetId, asset] as const))
        : undefined;
    for (const assetId of changedManifestAssetBindings(previous, work, fontFaces)) {
        guardExistingAsset(assetId, mediaAssetsById?.get(assetId)?.bytes);
    }
    const change = Object.values(work.frames).map(next => {
        const entry = previous.frames[next.frameId];
        const old = before.frames[next.frameId];
        const { html, css } = changedFrameBytes(old, next);
        const meta = !old || !pluginJsonValuesEqual(frameMapping(next), frameMapping(old));
        if (entry && (html || css || meta)) for (const file of frameFiles(entry)) guard(file);
        const changedAssets = html ? changedAssetBindings(old, next) : undefined;
        if (changedAssets) {
            for (const assetId of changedAssets) {
                // A reselected image supplies the exact bytes for an existing member omitted by the scene read.
                guardExistingAsset(assetId, mediaAssetsById?.get(assetId)?.bytes);
            }
        }
        // A prefetch hint can lag an external HTML edit. Preserve it until this save changes the bindings.
        let assetIds = entry?.assetIds;
        if (!entry || changedAssets?.size) {
            const boundAssets = [...collectEditableDesignFrameAssetIds(next)].sort();
            assetIds = boundAssets.length ? boundAssets : undefined;
        }
        return { next, old, entry, html, css, meta, assetIds };
    });
    const removed = Object.values(previous.frames).filter(entry => !Object.hasOwn(work.frames, entry.id));
    for (const entry of removed) for (const file of frameFiles(entry)) guard(file);
    const displaced = input.confirmDisplacedMarkup ? removed : [];
    const raw = operands?.files ?? await readOperands(checkout, ref, [
        ...change.flatMap(({ entry, html, css }) => entry && (html || css) ? frameFiles(entry) : []),
        ...displaced.flatMap(frameFiles),
    ]);
    const decodeGuardedFrame = (entry: FrameEntry, preserveAuthoredText?: boolean) => {
        const guardedBytes = (file: string) => {
            const bytes = raw.get(file);
            const hash = operands?.hashes.get(file) ?? (bytes && computeSha256HexDigest(bytes));
            if (!bytes || pathsToGuard[folder + file] !== hash) conflict(file);
            return bytes;
        };
        return decodeDesignRepoFrame(entry, guardedBytes(entry.file),
            entry.stylesheetFile ? guardedBytes(entry.stylesheetFile) : undefined, preserveAuthoredText);
    };
    const requireMarkupConfirmation = (diagnostics: ReturnType<typeof decodeDesignRepoFrame>['diagnostics'], affectedFiles: readonly string[]) => {
        const confirmation = input.confirmUnsupportedMarkup;
        if (confirmation === true) return;
        const unconfirmed = diagnostics.filter(({ file }) =>
            affectedFiles.includes(file) && !(Array.isArray(confirmation) && confirmation.includes(file)));
        if (unconfirmed.length) {
            fail('design_repo_markup_confirmation_required', 'Confirm the stripped preview before editing this Design frame.', { diagnostics: unconfirmed });
        }
    };
    for (const entry of displaced) {
        requireMarkupConfirmation(decodeGuardedFrame(entry).diagnostics, frameFiles(entry));
    }
    const frames: DesignRepoManifest['frames'] = {};
    const frameRevisions: Record<string, number> = {};
    const writes: Array<{ frame: FrameEntry; field: 'file' | 'stylesheetFile'; bytes: Uint8Array; replace: boolean }> = [];
    for (const { next, old, entry, html, css, meta, assetIds } of change) {
        const oldHtml = entry ? raw.get(entry.file) : undefined;
        const oldCss = entry?.stylesheetFile ? raw.get(entry.stylesheetFile) : undefined;
        const frame: FrameEntry = {
            ...(entry && !meta ? entry : frameMapping(next)),
            file: entry?.file ?? immutablePath('frames/frame.html'),
            ...(entry?.stylesheetFile ? { stylesheetFile: entry.stylesheetFile } : {}),
            ...(assetIds ? { assetIds } : {}),
        };
        if (!assetIds) delete frame.assetIds;
        frames[next.frameId] = frame;
        frameRevisions[next.frameId] = old?.frameRevision ?? next.frameRevision;
        if (entry && !html && !css) continue;
        const decoded = entry ? decodeGuardedFrame(entry, html) : undefined;
        if (entry && decoded) {
            requireMarkupConfirmation(decoded.diagnostics, [
                ...(html ? [entry.file] : []),
                ...(css && entry.stylesheetFile ? [entry.stylesheetFile] : []),
            ]);
        }
        const encoded = encodeDesignRepoFrame(next, decoded?.eol ?? { html: eol, css: eol }, decoded?.layout);
        if (html && !sameBytes(oldHtml, encoded.html)) {
            writes.push({ frame, field: 'file', bytes: encoded.html, replace: entry !== undefined });
        }
        if (css) {
            if (!encoded.css) delete frame.stylesheetFile;
            else if (!sameBytes(oldCss, encoded.css)) {
                frame.stylesheetFile ??= immutablePath('frames/frame.css');
                writes.push({ frame, field: 'stylesheetFile', bytes: encoded.css, replace: entry?.stylesheetFile !== undefined });
            }
        }
        frameRevisions[next.frameId] = computeRepoFrameRevision(html ? encoded.html : oldHtml!, css ? encoded.css : oldCss);
    }
    const manifest = { ...manifestFields(work), title: input.title ?? previous.title, frames, assets, fontFaces,
        ...(previous.designSystemRef ? { designSystemRef: previous.designSystemRef } : {}) };
    const manifestChanged = !pluginJsonValuesEqual(manifest, previous);
    // Full Work receipts can introduce media through an externally edited frame. Observe only the
    // newly required members, keeping the caller's hashes for bytes it has already seen.
    const carriedSceneFiles: string[] = [];
    if (input.observeSceneAssets) {
        const unobserved = [...collectEditableDesignSceneAssetIds(work, fontFaces)].flatMap(id => {
            const file = previous.assets[id]?.file;
            if (!file) return [];
            if (!Object.hasOwn(files, file)) return [file];
            carriedSceneFiles.push(file);
            return [];
        });
        for (const [file, bytes] of await readOperands(checkout, ref, unobserved)) {
            if (bytes === undefined) missing(file);
            files[file] = computeSha256HexDigest(bytes);
        }
    }
    const stageAssets = () => Object.values(assets).flatMap(asset => {
        const bytes = addedAssets.get(asset.file);
        if (!bytes) return [];
        return [stageFile(checkout, write, folder, asset.file, bytes).then(staged => {
            asset.file = staged.path;
            pathsToGuard[folder + staged.path] = staged.hash;
            files[staged.path] = staged.hash;
        })];
    });
    // A single replacement keeps its Git path when there is no manifest change to publish with it.
    const single = writes.length === 1 && writes[0]?.replace && !manifestChanged && !addedAssets.size ? writes[0] : undefined;
    if (single) {
        const file = single.frame[single.field]!;
        const path = folder + file;
        const { [path]: expectedHash, ...operands } = pathsToGuard;
        const hash = await write(path, single.bytes, expectedHash!, { ...operands, [ref.path]: manifestHash });
        files[file] = hash;
        return { saved: { repoSaveBasis: { ...repoSaveBasis, files }, frameRevisions,
            workspaceFileWrite: { workspaceId: ref.workspaceId, path, hash } },
            uncheckedSceneMedia: carriedSceneFiles.some(file => !Object.hasOwn(pathsToGuard, folder + file)) };
    }
    if (!manifestChanged && writes.length === 0 && !addedAssets.size) {
        return { saved: { repoSaveBasis: { ...repoSaveBasis, files }, frameRevisions },
            uncheckedSceneMedia: carriedSceneFiles.length > 0 };
    }

    await Promise.all([
        ...writes.map(async member => {
            const staged = member.replace ? immutablePath(member.frame[member.field]!) : member.frame[member.field]!;
            const hash = await write(folder + staged, member.bytes, null);
            member.frame[member.field] = staged;
            pathsToGuard[folder + staged] = hash;
            files[staged] = hash;
        }),
        ...stageAssets(),
    ]);
    const savedHash = await write(ref.path, encodeDesignRepoManifest(manifest, eol), manifestHash, pathsToGuard);
    const retained = new Set([...Object.values(frames).flatMap(frameFiles), ...Object.values(assets).map(asset => asset.file)]);
    return { saved: { repoSaveBasis: { ...repoSaveBasis, manifestHash: savedHash, assetFiles: repoAssetFiles(assets),
        files: Object.fromEntries(Object.entries(files).filter(([file]) => retained.has(file))) },
        frameRevisions, workspaceFileWrite: { workspaceId: ref.workspaceId, path: ref.path, hash: savedHash } },
        uncheckedSceneMedia: carriedSceneFiles.some(file => !Object.hasOwn(pathsToGuard, folder + file)) };
}

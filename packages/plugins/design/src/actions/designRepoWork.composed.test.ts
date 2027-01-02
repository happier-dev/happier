import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { computeSha256HexDigest, type JsonValue } from '@happier-dev/plugin-sdk';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES, isExternalActionResultWithinResponseEnvelopeLimitV1, measureExternalActionResultResponseEnvelopeUtf8BytesV1, type ActionExecutionOptions, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { decodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';

import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '../../../../../apps/cli/src/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { openLocalWorktreeCheckout } from '../../../../../apps/cli/src/rpc/handlers/fileSystem/worktreeCheckout';
import { createWorktreeReadTransferHost } from '../../../../../apps/cli/src/transfers/worktreeReadTransfer';
import { TransferSessionStore } from '../../../../transfers/src/node/transferSessionStore.js';
import { configuration } from '../../../../../apps/cli/src/configuration';
import { isExternalActionRequestWithinLimit, prepareExternalActionResponseEnvelopeV1 } from '../../../../protocol/src/actions/externalActionApi';
import { createDesignPackageAssetV1, decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { designBlockParameterKey, placeDesignBlock } from '../artifacts/designBlocks.js';
import { applyDesignParameters, planDesignPlacementParameterReset } from '../artifacts/designParameters.js';
import { projectDesignTokensCss } from '../artifacts/designSystemV1.js';
import { decodeDesignRepoManifest, encodeDesignRepoManifest } from '../artifacts/designRepoFormat.js';
import { designRepoMarkup } from '../artifacts/designMarkup.js';
import { DesignWorkV1Schema, editDesignWorkLayers, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { designWorkDocument, prepareDesignRepoDraftCopy } from '../artifacts/designWorkCreation.js';
import { decodePublishedDesignContentV1 } from '../artifacts/publishedDesignContentV1.js';
import * as design from '../manifest.js';
import { editLinkedDesignLayers, resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { moveDesignLayer } from '../ui/editor/designLayerCommands.js';
import { extractDesignEvidence } from '../sources/extractDesignEvidence.js';
import { mergeCheckoutDraft, readRepoDesignEditor } from '../ui/repoDesignEditor.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { readDesignSettings } from './designActions.js';
import { readOpenedDesignBreakpoints } from './designWorkBreakpoints.js';
import { runDesignRenderAction, type DesignRenderEffects } from './designRenderActions.js';
import { DESIGN_REPO_MEDIA_CHUNK_BYTES, DesignRepoAssetChunkResultSchema, DesignRepoFrameEditResultSchema, DesignRepoListResultSchema, DesignRepoReadResultSchema, DesignRepoWorkReadResultSchema, encodeDesignRepoActionMedia, resolveDesignRepoActionMedia } from './designRepoContracts.js';
import { designHistoryOverlaps } from '../ui/editor/designLayerHistory.js';
import { copyDesignWorkToRepo, editDesignRepoFrame, listDesignRepoWorks, openDesignRepoWork, saveDesignRepoWork, type DesignRepoCheckout } from './designRepoWork.js';

const ref = { kind: 'repo', workspaceId: 'site', machineId: 'laptop', path: '.happier/designs/launch/work.json' } as const;
const folder = '.happier/designs/launch/';
const image = createDesignPackageAssetV1('image/png', new Uint8Array(512 * 1024).fill(28));
const work = DesignWorkV1Schema.parse({
    v: 1, kind: 'design_work.v1', roots: ['CON', 'Frame', 'frame'], breakpoints: [1200, 360],
    nodes: Object.fromEntries(['CON', 'Frame', 'frame'].map(id => [id, { kind: 'frame', title: id, children: [] }])),
    frames: Object.fromEntries(['CON', 'Frame', 'frame'].map(frameId => [frameId, {
        frameId, frameRevision: 42, styles: {}, stylesheet: '.photo { width: 48px; }\n',
        layerTree: { roots: ['title', 'image'], nodes: {
            title: { kind: 'text', text: 'Launch' },
            image: { kind: 'element', namespace: 'html', tag: 'img', attributes: {}, styles: {}, children: [], assetId: image.assetId },
        } },
    }])),
    viewports: [], themeModes: [], assets: [image.assetId],
});
const utf8 = new TextEncoder();
const decode = new TextDecoder();
let root: string;

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'happier-design-repo-'));
    execFileSync('git', ['init', '-q', root]);
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

async function checkout(rootPath = root, signal?: AbortSignal) {
    const admitted = await openLocalWorktreeCheckout({ rootPath, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
    if (!admitted) throw new Error('Temporary Git checkout could not be opened.');
    const reads: string[][] = [];
    const ranges: { path: string; size: number }[] = [];
    const writes: string[] = [];
    const listings: string[] = [];
    let beforeWrite: ((path: string) => Promise<void>) | undefined;
    const port: DesignRepoCheckout = {
        async readFiles(paths) {
            reads.push([...paths]);
            return admitted.readFiles(paths);
        },
        async readFileRange(input) {
            const result = await admitted.readFileRange(input);
            if (result) ranges.push({ path: input.path, size: result.bytes.byteLength });
            return result;
        },
        async replaceFile(input) {
            writes.push(input.path);
            await beforeWrite?.(input.path);
            return admitted.replaceFile(input);
        },
        async listDirectory(path) {
            listings.push(path);
            return admitted.listDirectory(path);
        },
    };
    const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
    const transfers = createWorktreeReadTransferHost(store);
    const context = { surface: 'agent', authority: 'account_automation', runtimeAccountId: 'installed-owner', serverId: 'home',
        machineAdmission: { actorAccountId: 'designer', custodianAccountId: 'installed-owner', machineId: 'laptop', installationId: 'installation', role: 'use', encryptionMode: 'plain' } } as const;
    const transferCounts = { opened: 0, closed: 0 };
    const transferClosures: Promise<void>[] = [];
    const admit = async () => {
        const admitted = await transfers.open({ context, signal: signal ?? new AbortController().signal,
            retainCleanup: cleanup => onTestFinished(() => cleanup.dispose()), open: async () => port });
        return { ...admitted!, openReadTransfer: async (input: { paths: readonly string[] }) => {
            const issued = await admitted!.openReadTransfer!(input);
            transferCounts.opened += 1;
            return issued;
        } };
    };
    onTestFinished(() => store.dispose());
    return { port, admit, transferCounts, transferClosures, reads, ranges, writes, listings,
        transfers: { readTransfer: (input: Parameters<typeof transfers.read>[1]) => transfers.read(context, input),
            closeTransfer: (input: Parameters<typeof transfers.close>[1]) => {
                const closing = transfers.close(context, input).then(() => { transferCounts.closed += 1; });
                transferClosures.push(closing);
                return closing;
            } },
        beforeWrite(effect: typeof beforeWrite) { beforeWrite = effect; } };
}

async function seed(port: DesignRepoCheckout, initial = work) {
    await copyDesignWorkToRepo(port, { ref, title: 'Launch', work: initial, media: { assets: [image] } });
    return decodeDesignRepoManifest(await readFile(join(root, ref.path))).value;
}

function edit(opened: DesignWorkV1, text: string, css?: string): DesignWorkV1 {
    const frame = opened.frames.Frame!;
    return { ...opened, frames: { ...opened.frames, Frame: {
        ...frame, frameRevision: frame.frameRevision + 1,
        stylesheet: css ?? frame.stylesheet, layerTree: { ...frame.layerTree, nodes: { ...frame.layerTree.nodes,
            title: { kind: 'text', text } } },
    } } };
}

it('opens a populated Work in two reads, then saves consecutive frame edits with stable revision and a single-file diff', async () => {
    const { port, reads, listings, writes } = await checkout();
    const manifest = await seed(port);
    const framePath = folder + manifest.frames.Frame!.file;
    expect(writes.at(-1)).toBe(ref.path);
    await copyDesignWorkToRepo(port, { ref: { ...ref, path: '.happier/designs/neighbor/work.json' },
        title: 'Neighbor', work, media: { assets: [image] } });
    const raw = decode.decode(await readFile(join(root, framePath)));
    await writeFile(join(root, framePath), raw.replaceAll('\n', '\r\n'));
    execFileSync('git', ['-C', root, 'add', '.happier']);
    reads.length = writes.length = 0;
    const opened = await openDesignRepoWork(port, ref, { includeAssets: false });
    const demanded = Object.values(manifest.frames).flatMap(entry => [folder + entry.file, folder + entry.stylesheetFile!]);
    expect(reads).toEqual([[ref.path], demanded]);
    expect(listings).toEqual([]);
    const sourceFrames = Object.fromEntries(Object.entries(work.frames).map(([id, frame]) => [id, {
        ...frame, frameRevision: opened.work.frames[id]?.frameRevision,
    }]));
    expect(opened.work).toEqual({ ...work, frames: sourceFrames });
    const first = edit(opened.work, 'Launch day');
    const ack = await saveDesignRepoWork(port, { ref, repoSaveBasis: opened.repoSaveBasis, before: opened.work, work: first });
    const second = edit(first, 'Launch today');
    const saved = await saveDesignRepoWork(port, { ref, repoSaveBasis: ack.repoSaveBasis, before: first, work: second });
    expect(writes).toEqual([framePath, framePath]);
    expect(execFileSync('git', ['-C', root, 'diff', '--name-only'], { encoding: 'utf8' }).trim()).toBe(framePath);
    const frameBytes = await readFile(join(root, framePath));
    expect(decode.decode(frameBytes)).toContain('Launch today\r\n');
    expect(decode.decode(frameBytes)).not.toMatch(/(?<!\r)\n/u);
    const reopened = await openDesignRepoWork(port, ref);
    expect(reopened.work.frames.Frame?.frameRevision).toBe(saved.frameRevisions.Frame);
    expect(reopened.repoSaveBasis.files[manifest.frames.Frame!.file]).toBe(computeSha256HexDigest(frameBytes));
    expect(reopened.media?.assets.get(image.assetId)?.bytes).toEqual(Buffer.from(image.bytes));
});

it.each([
    { inherited: false, peerPicture: false },
    { inherited: true, peerPicture: false },
    { inherited: false, peerPicture: true },
])('checks a saved UI frame edit (inherited viewport: $inherited, peer picture change: $peerPicture)', async ({ inherited, peerPicture }) => {
    const io = await checkout();
    const { breakpoints: _breakpoints, ...responsive } = work;
    const manifest = await seed(io.port, inherited ? responsive : work);
    const opened = await openDesignRepoWork(io.port, ref, { includeAssets: peerPicture ? 'scene' : false });
    const admissions = vi.fn(async () => io.admit());
    const storage = { account: { kv: { async get() { return { value: { breakpoints: [768] } }; } } } } as unknown as StorageService;
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { storage, worktreeEnvironment: { ...io.transfers, admitCheckout: admissions,
            readDotenv: async () => undefined, listDotenv: async () => undefined } } });
    const accountScope = { serverId: 'home', accountId: 'designer' };
    const actions: ActionsService = {
        async execute(id, input, options) {
            if (typeof id !== 'object') throw new Error(`Unexpected action ${id}`);
            expect(options?.machineId).toBe(ref.machineId);
            return daemon.invokeAction(id.localId, input, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
        },
    };
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
    try {
        const sibling = folder + manifest.frames.CON!.file;
        const beforePeer = await readFile(join(root, sibling), 'utf8');
        const originalSibling = Buffer.from(beforePeer.replace('Launch', 'Peer change'));
        expect(originalSibling.toString()).not.toBe(beforePeer);
        await writeFile(join(root, sibling), originalSibling);
        const picture = manifest.assets[image.assetId]!.file;
        const peerBytes = new Uint8Array(image.bytes.byteLength).fill(29);
        if (peerPicture) await writeFile(join(root, folder + picture), peerBytes);
        const input = { ref, repoSaveBasis: opened.repoSaveBasis, frameId: 'Frame',
            expectedFrameRevision: opened.work.frames.Frame!.frameRevision, mutationId: 'repo-text-change',
            operations: [{ op: 'set_text', nodeId: 'title', text: 'Ready to publish' }] };
        const invoke = () => account.invokeAction(DESIGN_ACTION_IDS.edit, input, { surface: 'ui', accountScope });
        io.reads.length = 0;
        const ack = await invoke();
        expect(ack).toMatchObject({ verdict: 'committed', mutationId: input.mutationId,
            result: { inverse: [expect.objectContaining({ op: 'set_text', nodeId: 'title' })] } });
        const readsForEdit = io.reads.flat();
        const admissionsForEdit = admissions.mock.calls.length;
        const saved = await openDesignRepoWork(io.port, ref, { includeAssets: false });
        expect(saved.work.frames.Frame?.layerTree.nodes.title).toEqual({ kind: 'text', text: 'Ready to publish' });
        expect(ack).toMatchObject({ frameRevision: saved.work.frames.Frame!.frameRevision });
        let checkInput: JsonValue;
        if (peerPicture) {
            expect(readsForEdit).not.toContain(folder + picture);
            expect(ack).not.toHaveProperty('designCheck');
            expect(ack).toHaveProperty(['repoSaveBasis', 'files', picture], opened.repoSaveBasis.files[picture]);
            const designCheckRead = DesignRepoFrameEditResultSchema.shape.designCheckRead.parse((ack as Record<string, JsonValue>).designCheckRead);
            expect(designCheckRead?.input).toEqual({ ref, includeAssets: 'scene', renderTarget: { frameId: 'Frame' } });
            const result = DesignRepoWorkReadResultSchema.parse(await account.invokeAction(
                designCheckRead!.action, designCheckRead!.input, { surface: 'ui', accountScope },
            ));
            expect(result.renderTarget?.repoSaveBasis.files[picture]).toBe(computeSha256HexDigest(peerBytes));
            checkInput = result.renderTarget!;
        } else {
            expect(ack).toMatchObject({ designCheck: { input: {
                ref, frameRevision: saved.work.frames.Frame!.frameRevision, viewportId: inherited ? 'bp-768' : 'bp-1200',
            } } });
            checkInput = DesignRepoFrameEditResultSchema.shape.designCheck.parse((ack as Record<string, JsonValue>).designCheck)!.input;
        }
        const signal = new AbortController().signal;
        const check = () => runDesignRenderAction(DESIGN_ACTION_IDS.lint, checkInput, {
            requesterAccountId: 'designer', signal,
            async reverse() { throw new Error('Repository scenes use the daemon renderer'); },
            async open() { throw new Error('Repository scenes use the checkout'); },
            openRepo: (repoRef, repoSaveBasis) => openDesignRepoWork(io.port, repoRef, {
                repoSaveBasis, includeAssets: 'scene', requireSceneBasis: true,
            }),
            readBreakpoints: basis => readOpenedDesignBreakpoints(basis, {
                readPreferences: () => readDesignSettings({ signal, services: { storage, actions } }),
                async readProjectBreakpoints() { throw new Error('The checkout has no Artifact project'); },
            }),
            async persist() { throw new Error('Checks do not persist a screenshot'); },
            async render([scene]) {
                expect(scene).toMatchObject({
                    viewport: { width: inherited ? 768 : 1200 }, html: expect.stringContaining('Ready to publish'),
                });
                return { ok: true, observations: [{ kind: 'lint/geometry', nodes: [] }] };
            },
        });
        await expect(check()).resolves.toMatchObject({ placement: 'daemon', frameId: 'Frame' });
        if (peerPicture) {
            await writeFile(join(root, folder + picture), image.bytes);
            await expect(check()).rejects.toMatchObject({ code: 'version_mismatch' });
        }
        expect(await readFile(join(root, sibling))).toEqual(originalSibling);
        io.writes.length = 0;
        await expect(invoke()).rejects.toMatchObject({ code: 'version_mismatch' });
        expect(io.writes).toEqual([]);
        expect({ admissions: admissionsForEdit, manifests: readsForEdit.filter(path => path === ref.path).length,
            editedFrames: readsForEdit.filter(path => path === folder + manifest.frames.Frame!.file).length })
            .toEqual({ admissions: 1, manifests: 1, editedFrames: 1 });
    } finally {
        await account.dispose();
        await daemon.dispose();
    }
});

it.each(['html', 'css'] as const)('returns a current checkout basis after adding a page beside an external %s edit', async member => {
    const io = await checkout();
    const manifest = await seed(io.port);
    const opened = await openDesignRepoWork(io.port, ref, { includeAssets: false });
    const file = member === 'html' ? manifest.frames.Frame!.file : manifest.frames.Frame!.stylesheetFile!;
    const path = join(root, folder, file);
    await writeFile(path, (await readFile(path, 'utf8')).replace(
        member === 'html' ? 'Launch' : '48px', member === 'html' ? 'External' : '72px'));
    const external = await readFile(path);

    const admissions = vi.fn(async (_input: { access: 'read' | 'write' }) => io.admit());
    const storage = { account: { kv: { async get() { return null; } } } } as unknown as StorageService;
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { storage, worktreeEnvironment: { ...io.transfers, admitCheckout: admissions,
            readDotenv: async () => undefined, listDotenv: async () => undefined } } });
    const accountScope = { serverId: 'home', accountId: 'designer' };
    const actions: ActionsService = {
        async execute(id, input, options) {
            if (typeof id !== 'object') throw new Error(`Unexpected action ${id}`);
            expect(options?.machineId).toBe(ref.machineId);
            return daemon.invokeAction(id.localId, input, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
        },
    };
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions } });
    onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
    const invoke = (id: typeof DESIGN_ACTION_IDS.pages | typeof DESIGN_ACTION_IDS.edit, input: JsonValue) =>
        account.invokeAction(id, input, { surface: 'ui', accountScope });

    const { Frame: _removed, ...remainingNodes } = opened.work.nodes;
    await expect(invoke(DESIGN_ACTION_IDS.pages, { ref, repoSaveBasis: opened.repoSaveBasis,
        roots: opened.work.roots.filter(id => id !== 'Frame'), nodes: remainingNodes }))
        .rejects.toMatchObject({ code: 'version_mismatch' });
    expect(await readFile(path)).toEqual(external);
    const refusedAdmissions = admissions.mock.calls.map(([input]) => input.access);
    admissions.mockClear();

    const added = await invoke(DESIGN_ACTION_IDS.pages, { ref, repoSaveBasis: opened.repoSaveBasis,
        roots: [...opened.work.roots, 'new-page'],
        nodes: { ...opened.work.nodes, 'new-page': { kind: 'screen', title: 'New Page', children: [] } } });
    expect(added).toMatchObject({ work: { roots: [...opened.work.roots, 'new-page'] },
        repoSaveBasis: { files: { [file]: computeSha256HexDigest(external) } } });
    const receipt = added as { work: DesignWorkV1; repoSaveBasis: typeof opened.repoSaveBasis };
    expect(admissions.mock.calls.map(([input]) => input.access)).toEqual(['write']);
    expect(refusedAdmissions).toEqual(['write']);
    await expect(invoke(DESIGN_ACTION_IDS.edit, { ref, repoSaveBasis: receipt.repoSaveBasis, frameId: 'Frame',
        expectedFrameRevision: receipt.work.frames.Frame!.frameRevision, mutationId: 'edit-after-page',
        operations: [{ op: 'set_text', nodeId: 'title', text: 'Ready to publish' }] }))
        .resolves.toMatchObject({ verdict: 'committed' });
    const saved = await openDesignRepoWork(io.port, ref);
    expect(saved.work.frames.Frame?.layerTree.nodes.title).toEqual({ kind: 'text', text: 'Ready to publish' });
    if (member === 'css') expect(await readFile(path)).toEqual(external);
    const removed = await invoke(DESIGN_ACTION_IDS.pages, { ref, repoSaveBasis: saved.repoSaveBasis,
        roots: saved.work.roots.filter(id => id !== 'Frame'), nodes: { ...remainingNodes, 'new-page': saved.work.nodes['new-page']! } }) as typeof receipt;
    expect(removed.work.frames).not.toHaveProperty('Frame');
    expect(removed.repoSaveBasis.files).not.toHaveProperty([manifest.frames.Frame!.file]);
    expect(removed.repoSaveBasis.files).not.toHaveProperty([manifest.frames.Frame!.stylesheetFile!]);
    await expect(openDesignRepoWork(io.port, ref, { repoSaveBasis: removed.repoSaveBasis })).resolves.toMatchObject({ work: removed.work });
});

it.each(['viewport', 'draft'] as const)('can edit the current frame returned after saving a checkout %s', async mutation => {
    const io = await checkout();
    const manifest = await seed(io.port);
    const opened = await openDesignRepoWork(io.port, ref, { includeAssets: false });
    const file = manifest.frames.CON!.file;
    const path = join(root, folder, file);
    await writeFile(path, (await readFile(path, 'utf8')).replace('Launch', 'External edit'));
    const external = await readFile(path);
    const fresh = await openDesignRepoWork(io.port, ref, { includeAssets: false });
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { worktreeEnvironment: { ...io.transfers, admitCheckout: io.admit,
            readDotenv: async () => undefined, listDotenv: async () => undefined } } });
    const accountScope = { serverId: 'home', accountId: 'designer' };
    const actions: ActionsService = {
        async execute(id, input) {
            if (typeof id !== 'object') throw new Error(`Unexpected action ${id}`);
            return daemon.invokeAction(id.localId, input, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
        },
    };
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions } });
    onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
    const context = { surface: 'ui', accountScope } as const;
    const basis = { ref, repoSaveBasis: opened.repoSaveBasis };
    const saved = await (mutation === 'viewport'
        ? account.invokeAction(DESIGN_ACTION_IDS.viewports, {
            ...basis, viewports: [...opened.work.viewports, { id: 'poster', name: 'Poster', width: 550, height: 700 }],
        }, context)
        : account.invokeAction(DESIGN_ACTION_IDS.restore, { ...basis, draft: edit(fresh.work, 'Recovered local draft') }, context));
    const receipt = saved as { work: DesignWorkV1; repoSaveBasis: typeof opened.repoSaveBasis };
    expect(receipt.work.frames.CON!.layerTree.nodes.title).toEqual({ kind: 'text', text: 'External edit' });
    expect.soft(receipt.repoSaveBasis.files[file]).toBe(computeSha256HexDigest(external));
    await expect(account.invokeAction(DESIGN_ACTION_IDS.edit, { ref, repoSaveBasis: receipt.repoSaveBasis, frameId: 'CON',
        expectedFrameRevision: receipt.work.frames.CON!.frameRevision, mutationId: 'edit-returned-frame',
        operations: [{ op: 'set_text', nodeId: 'title', text: 'Update external text' }],
    }, context)).resolves.toMatchObject({ verdict: 'committed' });
    expect(await readFile(path, 'utf8')).toContain('Update external text');
});

it('preserves the sibling checkout hash after a frame edit and refuses a stale draft restore', async () => {
    const io = await checkout();
    const manifest = await seed(io.port);
    const opened = await openDesignRepoWork(io.port, ref, { includeAssets: false });
    const siblingFile = manifest.frames.CON!.file;
    const sibling = join(root, folder, siblingFile);
    await writeFile(sibling, (await readFile(sibling, 'utf8')).replace('Launch', 'External edit'));
    const external = await readFile(sibling);

    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { worktreeEnvironment: { ...io.transfers, admitCheckout: io.admit,
            readDotenv: async () => undefined, listDotenv: async () => undefined } } });
    const accountScope = { serverId: 'home', accountId: 'designer' };
    const actions: ActionsService = {
        async execute(id, input) {
            if (typeof id !== 'object') throw new Error(`Unexpected action ${id}`);
            return daemon.invokeAction(id.localId, input, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
        },
    };
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions } });
    onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
    const context = { surface: 'ui', accountScope } as const;

    const receipt = await account.invokeAction(DESIGN_ACTION_IDS.edit, { ref, repoSaveBasis: opened.repoSaveBasis,
        frameId: 'Frame', expectedFrameRevision: opened.work.frames.Frame!.frameRevision, mutationId: 'edit-beside-peer',
        operations: [{ op: 'set_text', nodeId: 'title', text: 'Ready to publish' }] }, context);
    expect(receipt).toMatchObject({ verdict: 'committed' });
    const { repoSaveBasis } = receipt as { repoSaveBasis: typeof opened.repoSaveBasis };
    expect.soft(repoSaveBasis.files[siblingFile]).toBe(opened.repoSaveBasis.files[siblingFile]);
    await expect(account.invokeAction(DESIGN_ACTION_IDS.restore, { ref, repoSaveBasis, draft: opened.work }, context))
        .rejects.toMatchObject({ code: 'version_mismatch' });
    expect(await readFile(sibling)).toEqual(external);
});

it('reopens text moved into a container and refuses a move inside a repository picture', async () => {
    const io = await checkout();
    const frame = work.frames.Frame!;
    const withContainer: DesignWorkV1 = { ...work, frames: { ...work.frames, Frame: {
        ...frame, layerTree: { roots: [...frame.layerTree.roots, 'box'], nodes: { ...frame.layerTree.nodes,
            box: { kind: 'element', namespace: 'html', tag: 'div', attributes: {}, styles: {}, children: [] },
        } },
    } } };
    await copyDesignWorkToRepo(io.port, { ref, title: 'Launch', work: withContainer, media: { assets: [image] } });
    const reopen = () => openDesignRepoWork(io.port, ref, { includeAssets: false });
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { worktreeEnvironment: { ...io.transfers, admitCheckout: () => io.admit(),
            readDotenv: async () => undefined, listDotenv: async () => undefined } } });
    const accountScope = { serverId: 'home', accountId: 'designer' };
    const actions: ActionsService = {
        async execute(id, input) {
            if (typeof id !== 'object') throw new Error(`Unexpected action ${id}`);
            return daemon.invokeAction(id.localId, input, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
        },
    };
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions } });
    const save = (opened: Awaited<ReturnType<typeof reopen>>, mutationId: string, operation: NonNullable<ReturnType<typeof moveDesignLayer>>) =>
        account.invokeAction(DESIGN_ACTION_IDS.edit, { ref, repoSaveBasis: opened.repoSaveBasis, frameId: 'Frame',
            expectedFrameRevision: opened.work.frames.Frame!.frameRevision, mutationId, operations: [operation] },
        { surface: 'ui', accountScope });
    const plan = (opened: Awaited<ReturnType<typeof reopen>>, targetId: string) =>
        moveDesignLayer(opened.work.frames.Frame!.layerTree, { frameId: 'Frame', nodeId: 'title', targetId, placement: 'inside' });
    try {
        const first = await reopen();
        const intoBox = plan(first, 'box');
        expect(intoBox).toBeDefined();
        await save(first, 'inside-container', intoBox!);
        const afterBox = await reopen();
        expect(afterBox.work.frames.Frame!.layerTree.nodes.box).toMatchObject({ children: ['title'] });
        const intoPicture = plan(afterBox, 'image');
        if (intoPicture) {
            await save(afterBox, 'inside-picture', intoPicture);
        } else {
            await expect(save(afterBox, 'inside-picture', { op: 'move', nodeId: 'title', parentId: 'image' }))
                .rejects.toMatchObject({ code: 'design_invalid_edit' });
        }
        const reopened = (await reopen()).work.frames.Frame!.layerTree;
        expect(reopened.nodes.box).toMatchObject({ children: ['title'] });
        expect(reopened.nodes.title).toMatchObject({ kind: 'text', text: expect.stringMatching(/^Launch\s*$/u) });
        expect(reopened.nodes.image).toMatchObject({ children: [], assetId: image.assetId });
        expect(intoPicture).toBeUndefined();
    } finally {
        await account.dispose();
        await daemon.dispose();
    }
});

const rewrite = (value: DesignWorkV1, text: string, next: string) => {
    const { layerTree, frameRevision } = value.frames.Frame!;
    const nodeId = Object.keys(layerTree.nodes).find(id => {
        const node = layerTree.nodes[id]!;
        return node.kind === 'text' && node.text === text;
    })!;
    return editDesignWorkLayers(value, 'Frame', [{ op: 'set_text', nodeId, text: next }], frameRevision).work;
};

it.each([
    ['without layer IDs', '<p>AAA</p><p>BBB</p>', '<p>XXX</p><p>AAA</p><p>BBB</p>'],
    ['with layer IDs', '<p data-node-id="one">AAA</p>', '<p data-node-id="new">XXX</p><p data-node-id="one">AAA</p>'],
    ['with the same words in front', '<p data-node-id="one">AAA</p>', '<p data-node-id="new">AAA</p><p data-node-id="one">AAA</p>'],
    ['also edited', '<p>AAA</p><p>BBB</p>', '<p>XXX</p><p>AAA, changed</p><p>BBB</p>'],
    ['swapped with its neighbour', '<p>AAA</p><p>BBB</p>', '<p>BBB</p><p>AAA</p>'],
    ['swapped with a neighbour after a longer paragraph', '<p>Lead</p><p>AAA</p><p>BBB</p>', '<p>Longer lead</p><p>BBB</p><p>AAA</p>'],
    ['removed a neighbour after a longer paragraph', '<p>Lead</p><p>AAA</p><p>BBB</p>', '<p>Longer lead</p><p>AAA</p>'],
    ['inside a container', '<div><p>AAA</p></div>', '<div><p>XXX</p><p>AAA</p></div>'],
    ['whose paragraph was replaced', '<p data-node-id="one">AAA</p><p data-node-id="two">BBB</p>', '<p data-node-id="new">XXX</p><p data-node-id="two">BBB</p>'],
    ['whose paragraph was replaced by one with the same words', '<p data-node-id="one">AAA</p>', '<p data-node-id="new">AAA</p>'],
] as const)('refuses a recovered draft once a hand-written layer has moved on (%s)', async (_name, source, external) => {
    const { port } = await checkout();
    const framePath = join(root, folder, (await seed(port)).frames.Frame!.file);
    await writeFile(framePath, source);
    const { work: previous } = await openDesignRepoWork(port, ref);
    await writeFile(framePath, external);
    const { work: refreshed } = await openDesignRepoWork(port, ref);
    const refusal = expect.objectContaining({ code: 'design_invalid_edit' });
    expect(() => mergeCheckoutDraft(previous, rewrite(previous, 'AAA', 'LOCAL'), refreshed)).toThrow(refusal);
    // The next edit names a layer of the draft on the screen, also in a frame the draft left alone.
    expect(() => mergeCheckoutDraft(previous, previous, refreshed, 'Frame')).toThrow(refusal);
    expect(mergeCheckoutDraft(previous, previous, refreshed)).toEqual(refreshed);
});

it.each([
    ['added a paragraph after them', '<p>AAA</p><p>BBB</p><p>XXX</p>', ['LOCAL', 'BBB', 'XXX']],
    ['changed the other paragraph', '<p>AAA</p><p>CCC</p>', ['LOCAL', 'CCC']],
    ['changed both paragraphs and displaced the second', '<p>Longer checkout heading</p><p>CCC</p>', ['LOCAL', 'CCC']],
] as const)('saves a recovered draft of hand-written paragraphs when somebody else %s', async (_name, external, expected) => {
    const { port } = await checkout();
    const framePath = join(root, folder, (await seed(port)).frames.Frame!.file);
    await writeFile(framePath, '<p>AAA</p><p>BBB</p>');
    const opened = await openDesignRepoWork(port, ref);
    await writeFile(framePath, external);
    const refreshed = await openDesignRepoWork(port, ref);
    await saveDesignRepoWork(port, { ref, repoSaveBasis: refreshed.repoSaveBasis, before: refreshed.work,
        work: mergeCheckoutDraft(opened.work, rewrite(opened.work, 'AAA', 'LOCAL'), refreshed.work) });
    expect(decode.decode(await readFile(framePath)).match(/AAA|LOCAL|BBB|CCC|XXX/gu)).toEqual(expected);
});

it('opens hand-authored HTML without node IDs, saves an edit, and reopens without rewriting a sibling frame', async () => {
    const { port } = await checkout();
    const manifest = await seed(port);
    const framePath = join(root, folder, manifest.frames.Frame!.file);
    const siblingPath = join(root, folder, manifest.frames.frame!.file);
    const siblingBytes = Buffer.from('<p>Unchanged sibling &amp; source</p>\r\n');
    await writeFile(framePath, '<h1>Hand-authored heading</h1>\r\n');
    await writeFile(siblingPath, siblingBytes);

    const opened = await openDesignRepoWork(port, ref);
    expect(opened.diagnostics).toEqual([]);
    const frame = opened.work.frames.Frame!;
    const headingId = frame.layerTree.roots[0]!;
    const heading = frame.layerTree.nodes[headingId];
    expect(heading?.kind).toBe('element');
    if (heading?.kind !== 'element') throw new Error('Expected the authored heading.');
    const labelId = heading.children[0]!;
    expect(frame.layerTree.nodes[labelId]).toEqual({ kind: 'text', text: 'Hand-authored heading' });
    const edited = {
        ...opened.work,
        frames: { ...opened.work.frames, Frame: {
            ...frame, frameRevision: frame.frameRevision + 1,
            layerTree: { ...frame.layerTree, nodes: {
                ...frame.layerTree.nodes, [labelId]: { kind: 'text' as const, text: 'Saved heading' },
            } },
        } },
    };
    const saved = await saveDesignRepoWork(port, { ref, repoSaveBasis: opened.repoSaveBasis, before: opened.work, work: edited });
    const { port: reopenedCheckout } = await checkout();
    const reopened = await openDesignRepoWork(reopenedCheckout, ref);
    expect(reopened.diagnostics).toEqual([]);
    expect(reopened.work.frames.Frame).toEqual({ ...edited.frames.Frame, frameRevision: saved.frameRevisions.Frame });
    expect(await readFile(siblingPath)).toEqual(siblingBytes);
    expect(reopened.work.frames.frame).toEqual(opened.work.frames.frame);
});

it.each([
    ['LF', '\n', 2], ['LF', '\n', 3], ['CRLF', '\r\n', 2], ['CRLF', '\r\n', 3],
] as const)('opens ordinary nested layout without whitespace layers (%s %j, depth %i)', async (_, eol, depth) => {
    const { port } = await checkout();
    const manifest = await seed(port);
    const framePath = join(root, folder + manifest.frames.Frame!.file);
    const siblingPath = join(root, folder + manifest.frames.frame!.file);
    const siblingBytes = await readFile(siblingPath);
    const section = [
        '<section>',
        '  <h1>Title</h1>',
        '  <p>Text</p>',
        '  <div><p>One</p>',
        '  </div>',
        '</section>',
    ];
    const nested = depth === 2 ? section : ['<article>', ...section.map(line => '  ' + line), '</article>'];
    const source = ['<div data-design-repo-frame="">', ...nested.map(line => '  ' + line),
        '  <p><!--design-text:"title"-->hello</p>', '</div>', ''].join(eol);
    await writeFile(framePath, source);

    const opened = await openDesignRepoWork(port, ref);
    const contents = ({ work }: Awaited<ReturnType<typeof openDesignRepoWork>>) => {
        const { roots, nodes } = work.frames.Frame!.layerTree;
        const describe = (id: string): unknown => {
            const node = nodes[id]!;
            return node.kind === 'text' ? node.text : [node.tag, ...node.children.map(describe)];
        };
        return roots.map(describe);
    };
    const expected = ['section', ['h1', 'Title'], ['p', 'Text'], ['div', ['p', 'One']]];
    const content = depth === 2 ? expected : ['article', expected];
    expect(opened.diagnostics).toEqual([]);
    expect(contents(opened)).toEqual([content, ['p', 'hello']]);
    await expect(readFile(framePath, 'utf8')).resolves.toBe(source);

    await editDesignRepoFrame(port, { ref, repoSaveBasis: opened.repoSaveBasis, edit: {
        frameId: 'Frame', expectedFrameRevision: opened.work.frames.Frame!.frameRevision,
        operations: [{ op: 'set_text', nodeId: 'title', text: 'Changed only the title' }],
    } }, async () => ({ breakpoints: [1200, 360], personalBreakpoints: [] }));
    const reopened = await openDesignRepoWork(port, ref);
    expect(reopened.diagnostics).toEqual([]);
    expect(contents(reopened)).toEqual([content, ['p', 'Changed only the title']]);
    await expect(readFile(siblingPath)).resolves.toEqual(siblingBytes);
});

it.each([
    { tag: 'pre', attributes: '', gap: '&#10;  ', expected: '\n  ' },
    { tag: 'pre', attributes: '', gap: '<!--design-text:"gap"-->&#10;  ', expected: '\n  ' },
    { tag: 'pre', attributes: '', gap: '\r\n  ', expected: '\r\n  ' },
    { tag: 'div', attributes: ' style="white-space:pre"', gap: '\r\n  ', expected: '\r\n  ', literal: true },
    { tag: 'div', attributes: ' style="white-space:pre"', gap: '<!--design-text:"gap"-->\n  ', expected: '\n  ', literal: true },
    { tag: 'p', attributes: '', gap: '\n\t ', expected: '\n\t ', literal: true },
])('keeps an authored gap $gap in <$tag> after an unrelated edit', async ({ tag, attributes, gap, expected, literal }) => {
    const { port } = await checkout();
    const manifest = await seed(port);
    const framePath = join(root, folder + manifest.frames.Frame!.file);
    await writeFile(framePath, `<div data-design-repo-frame="">\r\n  <${tag}${attributes} data-node-id="code"><span>A</span>`
        + gap + `<span>B</span></${tag}>\r\n  <p><!--design-text:"title"-->hello</p>\r\n</div>\r\n`);

    const readCode = ({ work }: Awaited<ReturnType<typeof openDesignRepoWork>>) => {
        const { nodes } = work.frames.Frame!.layerTree;
        const text = (id: string): string => {
            const node = nodes[id]!;
            return node.kind === 'text' ? node.text : node.children.map(text).join('');
        };
        return text('code');
    };
    const opened = await openDesignRepoWork(port, ref);
    expect(opened.diagnostics).toEqual([]);
    expect.soft(readCode(opened)).toBe('A' + expected + 'B');
    await editDesignRepoFrame(port, { ref, repoSaveBasis: opened.repoSaveBasis, edit: {
        frameId: 'Frame', expectedFrameRevision: opened.work.frames.Frame!.frameRevision,
        operations: [{ op: 'set_text', nodeId: 'title', text: 'Changed only the title' }],
    } }, async () => ({ breakpoints: [1200, 360], personalBreakpoints: [] }));
    const saved = await readFile(framePath, 'utf8');
    expect(saved).toContain('Changed only the title');
    if (literal) expect.soft(saved).toMatch(new RegExp(`</span><!--design-text:"[^"]+"-->${expected}<span\\b`, 'u'));
    const reopened = await openDesignRepoWork(port, ref);
    expect(readCode(reopened)).toBe('A' + expected + 'B');
    expect(reopened.diagnostics).toEqual([]);
    expect(reopened.work.frames.Frame?.layerTree.roots).toEqual(['code', opened.work.frames.Frame!.layerTree.roots[1]]);
    expect(Object.keys(reopened.work.frames.Frame!.layerTree.nodes)).toHaveLength(8);
});

it.each(['pre', 'pre-wrap'])('opens a fresh checkout copy with frame white-space:%s without adding a root', async whiteSpace => {
    const { port } = await checkout();
    const frame = work.frames.Frame!;
    const layerTree = { roots: ['title'], nodes: { title: frame.layerTree.nodes.title! } };
    await seed(port, { ...work, frames: { ...work.frames, Frame: {
        ...frame, layerTree, styles: { 'white-space': whiteSpace },
    } } });
    const opened = await openDesignRepoWork(port, ref);
    expect(opened.diagnostics).toEqual([]);
    expect(opened.work.frames.Frame?.layerTree).toEqual(layerTree);
});

it.each([
    { mode: 'pre', style: ' style="white-space:pre"', after: '<!--design-text:"B"-->B', gap: '' },
    { mode: 'pre-wrap', style: ' style="white-space:pre-wrap"', after: '<span data-node-id="second"><!--design-text:"B"-->B</span>', gap: '' },
    { mode: 'stylesheet pre', className: ' class="code"', stylesheet: '.code { white-space: pre; }', after: '<!--design-text:"B"-->B', gap: '<!--design-text:"gap"-->' },
    { mode: 'stylesheet pre-wrap', className: ' class="code"', stylesheet: '.code { white-space: pre-wrap; }', after: '<span data-node-id="second"><!--design-text:"B"-->B</span>', gap: '<!--design-text:"gap"-->' },
])('keeps compact $mode text and layer identities across three unrelated checkout saves', async ({ className, style, stylesheet, after, gap }) => {
    const { port } = await checkout();
    const { file, stylesheetFile } = (await seed(port)).frames.Frame!;
    if (stylesheet) await writeFile(join(root, folder, stylesheetFile!), stylesheet);
    const framePath = join(root, folder, file);
    const code = `<div${className ?? ''} data-node-id="code"${style ?? ''}><span data-node-id="first"><!--design-text:"A"-->A</span>`;
    const end = `\n${after}</div><p data-node-id="body"><!--design-text:"title"-->`;
    const markup = (title: string, marker: string) => `<div data-design-repo-frame="">${code}${marker}${end}${title}</p></div>\n`;
    await writeFile(framePath, markup('hello', gap));

    let opened = await openDesignRepoWork(port, ref);
    const original = opened.work.frames.Frame!.layerTree;
    const nodes = original.nodes;
    const codeLayer = nodes.code!;
    if (codeLayer.kind !== 'element') throw new Error('Expected the code layer');
    const gapId = codeLayer.children[1]!;
    expect(nodes[gapId]).toEqual({ kind: 'text', text: '\n' });
    expect(opened.diagnostics).toEqual([]);
    for (const title of ['First change', 'Second change', 'Third change']) {
        await editDesignRepoFrame(port, { ref, repoSaveBasis: opened.repoSaveBasis, edit: {
            frameId: 'Frame', expectedFrameRevision: opened.work.frames.Frame!.frameRevision,
            operations: [{ op: 'set_text', nodeId: 'title', text: title }],
        } }, async () => ({ breakpoints: [1200, 360], personalBreakpoints: [] }));
        opened = await openDesignRepoWork(port, ref);
        expect.soft(opened.diagnostics).toEqual([]);
        expect.soft(opened.work.frames.Frame!.layerTree).toEqual({
            ...original, nodes: { ...nodes, title: { kind: 'text', text: title } },
        });
        expect.soft(await readFile(framePath, 'utf8')).toBe(markup(title, `<!--design-text:"${gapId.replaceAll('-', '\\u002d')}"-->`));
    }
});

it.each([
    {
        example: 'leading literal in pre-wrap', attributes: ' style="white-space:pre-wrap"',
        content: '\n<span>A</span>', expected: '\nA',
    },
    {
        example: 'lines of named and indented children in pre-wrap', attributes: ' style="white-space:pre-wrap"',
        explicitChildren: true,
        content: '\n    <span data-node-id="a">\n      <!--design-text:"A"-->A\n    </span>\n    <span data-node-id="b">\n      <!--design-text:"B"-->B\n    </span>\n  ',
        expected: '\n    \n      A\n    \n    \n      B\n    \n  ',
    },
    {
        example: 'trailing LF after an indented text marker in pre', attributes: ' style="white-space:pre"',
        content: '<span>A</span>\n  <!--design-text:"B"-->B\n', expected: 'A\n  B\n',
    },
    {
        example: 'literal breaks around a span in stylesheet pre', attributes: ' class="code"',
        stylesheet: '.code { white-space: pre; }', content: '\n<span>A</span>\n', expected: '\nA\n',
    },
    {
        example: 'literal gap between divs in stylesheet pre', attributes: ' class="code"',
        stylesheet: '.code { white-space: pre; }', content: '<div>A</div>\n  <div>B</div>', expected: 'A\n  B',
    },
    {
        example: 'separator between stylesheet inline divs', attributes: '',
        stylesheet: '.item { display: inline; }', content: '<div class="item">A</div>\n<div class="item">B</div>', expected: 'A\nB',
    },
    {
        example: 'literal indentation with explicit IDs inside a compact frame', attributes: ' class="code"',
        stylesheet: '.code { white-space: pre; }', compact: true, explicitChildren: true,
        content: '\n    <span data-node-id="a">A</span>\n    <span data-node-id="b">B</span>\n  ',
        expected: '\n    A\n    B\n  ',
    },
    {
        example: 'literal breaks after switching to an equivalent media rule', attributes: ' class="code"',
        initialStylesheet: '.code { white-space: pre; }',
        stylesheet: '@media all { .code { white-space: pre; } }', compact: true,
        content: '\n<span>A</span>\n', expected: '\nA\n',
    },
    {
        example: 'literal breaks after switching to an equivalent CSS variable fallback', attributes: ' class="code"',
        initialStylesheet: '.code { white-space: pre; }',
        stylesheet: '.code { white-space: var(--sc-space, pre); }', compact: true,
        content: '\n<span>A</span>\n', expected: '\nA\n',
    },
    {
        example: 'separator between conditionally inline divs', attributes: '',
        stylesheet: '@media (min-width: 1px) { .item { display: inline; } }', compact: true,
        content: '<div class="item">A</div>\n<div class="item">B</div>', expected: 'A\nB',
    },
    {
        example: 'literal indentation with explicit IDs inside a mixed-layout frame', attributes: ' class="code"',
        stylesheet: '.code { white-space: pre; }', mixedLayout: true, explicitChildren: true,
        content: '\n    <span data-node-id="a">A</span>\n    <span data-node-id="b">B</span>\n  ',
        expected: '\n    A\n    B\n  ',
    },
    {
        example: 'literal breaks with a comment before the white-space colon', attributes: ' class="code"',
        stylesheet: '.code { white-space /* preserve lines */ : pre; }', compact: true,
        content: '\n<span>A</span>\n', expected: '\nA\n',
    },
    {
        example: 'separator with a comment before the display colon', attributes: '',
        stylesheet: '.item{display/* inline */:inline;}', compact: true,
        content: '<div class="item">A</div>\n<div class="item">B</div>', expected: 'A\nB',
    },
])('keeps $example at first open and after two unrelated checkout edits', async ({
    attributes, stylesheet, initialStylesheet, content, expected, compact, mixedLayout, explicitChildren,
}) => {
    const { port, writes } = await checkout();
    const { file, stylesheetFile } = (await seed(port)).frames.Frame!;
    const path = join(root, folder, file);
    const cssPath = join(root, folder, stylesheetFile!);
    const firstStylesheet = initialStylesheet ?? stylesheet;
    if (firstStylesheet) await writeFile(cssPath, firstStylesheet);
    const source = (title: string) => compact || mixedLayout
        ? `<div data-design-repo-frame="">${mixedLayout ? '\n  ' : ''}<div${attributes} data-node-id="code">${content}</div><p data-node-id="body"><!--design-text:"title"-->${title}</p></div>\n`
        : `<div data-design-repo-frame="">\n  <div data-node-id="code"${attributes}>${content}</div>\n  <h1><!--design-text:"title"-->${title}</h1>\n</div>\n`;
    const withoutLayerIdentity = (html: string) => html.replace(/<!--design-text:"(?:\\.|[^"\\])*"-->| data-node-id="[^"]*"/gu, '');
    await writeFile(path, source('hello'));
    writes.length = 0;

    const codeText = ({ work }: Awaited<ReturnType<typeof openDesignRepoWork>>) => {
        const { nodes } = work.frames.Frame!.layerTree;
        const text = (id: string): string => {
            const node = nodes[id]!;
            return node.kind === 'text' ? node.text : node.children.map(text).join('');
        };
        return text('code');
    };
    const saveTitle = (basis: Awaited<ReturnType<typeof openDesignRepoWork>>, title: string) =>
        editDesignRepoFrame(port, { ref, repoSaveBasis: basis.repoSaveBasis, edit: {
            frameId: 'Frame', expectedFrameRevision: basis.work.frames.Frame!.frameRevision,
            operations: [{ op: 'set_text', nodeId: 'title', text: title }],
        } }, async () => ({ breakpoints: [1200, 360], personalBreakpoints: [] }));

    let opened = await openDesignRepoWork(port, ref);
    expect(opened.diagnostics).toEqual([]);
    if (initialStylesheet && stylesheet) {
        expect(codeText(opened)).toBe(expected);
        await editDesignRepoFrame(port, { ref, repoSaveBasis: opened.repoSaveBasis, edit: {
            frameId: 'Frame', expectedFrameRevision: opened.work.frames.Frame!.frameRevision,
            operations: [{ op: 'set_stylesheet', stylesheet }],
        } }, async () => ({ breakpoints: [1200, 360], personalBreakpoints: [] }));
        expect(writes).toEqual([folder + stylesheetFile]);
        expect(await readFile(path, 'utf8')).toBe(source('hello'));
        writes.length = 0;
        await expect(saveTitle(opened, 'Stale change')).rejects.toMatchObject({ code: 'version_mismatch' });
        expect(writes).toEqual([]);
        opened = await openDesignRepoWork(port, ref);
        expect(opened.diagnostics).toEqual([]);
    }
    expect.soft(codeText(opened)).toBe(expected);
    const original = opened.work.frames.Frame!.layerTree;
    if (explicitChildren) {
        expect.soft(original.nodes.code).toMatchObject({
            children: [expect.any(String), 'a', expect.any(String), 'b', expect.any(String)],
        });
    }
    let previousHtml: string | undefined;
    for (const title of ['First change', 'Second change']) {
        const receipt = await saveTitle(opened, title);
        opened = await openDesignRepoWork(port, ref);
        expect(opened.diagnostics).toEqual([]);
        expect(opened.work.frames.Frame!.frameRevision).toBe(receipt.frameRevisions.Frame);
        expect.soft(codeText(opened)).toBe(expected);
        const savedHtml = await readFile(path, 'utf8');
        if (compact) {
            expect.soft(opened.work.frames.Frame!.layerTree).toEqual({
                ...original, nodes: { ...original.nodes, title: { kind: 'text', text: title } },
            });
            expect.soft(withoutLayerIdentity(savedHtml)).toBe(withoutLayerIdentity(source(title)));
            if (previousHtml) expect.soft(savedHtml).toBe(previousHtml.replace('First change', title));
            previousHtml = savedHtml;
        } else {
            if (mixedLayout) expect.soft(withoutLayerIdentity(savedHtml)).toContain(withoutLayerIdentity(content));
            expect(savedHtml).toContain(title);
        }
    }
    expect(writes).toEqual([folder + file, folder + file]);
    if (stylesheet) await expect(readFile(cssPath, 'utf8')).resolves.toBe(stylesheet);
});

it('preserves generated frame layout during title edits after an unrelated white-space rule', async () => {
    const { port, writes } = await checkout();
    const frame = work.frames.Frame!;
    const layerTree = {
        roots: ['code', 'title'], nodes: {
            code: { kind: 'element', namespace: 'html', tag: 'div', attributes: { class: 'code' }, styles: {}, children: ['a', 'b'] },
            a: { kind: 'text', text: 'A' },
            b: { kind: 'text', text: 'B' },
            title: frame.layerTree.nodes.title!,
        },
    } satisfies typeof frame.layerTree;
    const { file, stylesheetFile } = (await seed(port, {
        ...work, frames: { ...work.frames, Frame: { ...frame, layerTree } },
    })).frames.Frame!;
    const path = join(root, folder, file);
    const cssPath = join(root, folder, stylesheetFile!);
    const html = await readFile(path, 'utf8');
    expect(html).toContain('\n    <!--design-text:"a"-->A\n    <!--design-text:"b"-->B\n  </div>');
    const stylesheet = '.nowhere { white-space: normal; }\n';
    await writeFile(cssPath, stylesheet);
    writes.length = 0;
    for (const title of ['First change', 'Second change']) {
        const opened = await openDesignRepoWork(port, ref);
        const previousTitle = opened.work.frames.Frame!.layerTree.nodes.title;
        expect(previousTitle?.kind).toBe('text');
        await editDesignRepoFrame(port, { ref, repoSaveBasis: opened.repoSaveBasis, edit: {
            frameId: 'Frame', expectedFrameRevision: opened.work.frames.Frame!.frameRevision,
            operations: [{ op: 'set_text', nodeId: 'title', text: title }],
        } }, async () => ({ breakpoints: [1200, 360], personalBreakpoints: [] }));
        const reread = await openDesignRepoWork(port, ref);
        expect(reread.diagnostics).toEqual([]);
        expect(reread.work.frames.Frame!.layerTree).toEqual({ ...layerTree, nodes: { ...layerTree.nodes, title: { kind: 'text', text: title } } });
        expect.soft(await readFile(path, 'utf8')).toBe(html.replace(/(<!--design-text:"title"-->).*/, `$1${title}`));
    }
    expect(writes).toEqual([folder + file, folder + file]);
    expect(await readFile(cssPath, 'utf8')).toBe(stylesheet);
});

it('keeps generated frame indentation out of the layer tree after a CSS-only change to pre', async () => {
    const { port, writes } = await checkout();
    const frame = work.frames.Frame!;
    const layerTree = {
        roots: ['code', 'title'], nodes: {
            code: { kind: 'element', namespace: 'html', tag: 'div', attributes: { class: 'code' }, styles: {}, children: ['a', 'b'] },
            a: { kind: 'text', text: 'A' },
            b: { kind: 'text', text: 'B' },
            title: frame.layerTree.nodes.title!,
        },
    } satisfies typeof frame.layerTree;
    const { file, stylesheetFile } = (await seed(port, {
        ...work, frames: { ...work.frames, Frame: { ...frame, layerTree } },
    })).frames.Frame!;
    const path = join(root, folder, file);
    const cssPath = join(root, folder, stylesheetFile!);
    const html = await readFile(path, 'utf8');
    expect(html).toContain('\n    <!--design-text:"a"-->A\n    <!--design-text:"b"-->B\n  </div>');
    expect((await openDesignRepoWork(port, ref)).work.frames.Frame!.layerTree).toEqual(layerTree);

    const stylesheet = '.code { white-space: pre; }\n';
    writes.length = 0;
    await writeFile(cssPath, stylesheet);
    const opened = await openDesignRepoWork(port, ref);
    expect(opened.diagnostics).toEqual([]);
    expect(opened.work.frames.Frame).toMatchObject({ stylesheet, layerTree });
    expect(writes).toEqual([]);
    await expect(readFile(path, 'utf8')).resolves.toBe(html);
});

it.each([false, true])('reports disagreeing picture bindings before replacing the file (src first: %s)', async srcFirst => {
    const { port } = await checkout();
    const second = createDesignPackageAssetV1('image/png', Uint8Array.of(42));
    await copyDesignWorkToRepo(port, { ref, title: 'Launch', work: { ...work, assets: [image.assetId, second.assetId] },
        media: { assets: [image, second] } });
    const manifest = decodeDesignRepoManifest(await readFile(join(root, ref.path))).value;
    const file = manifest.frames.Frame!.file;
    const framePath = join(root, folder + file);
    const explicit = `data-design-asset-id="${image.assetId}"`;
    const src = `src="${second.assetId}"`;
    const markup = (await readFile(framePath, 'utf8')).replace(explicit, srcFirst ? `${src} ${explicit}` : `${explicit} ${src}`);
    await writeFile(framePath, markup);

    const opened = await openDesignRepoWork(port, ref);
    expect(opened.diagnostics).toEqual([expect.objectContaining({ code: 'unsupported_markup', file, frameId: 'Frame' })]);
    expect(opened.work.frames.Frame?.layerTree.nodes.image).toMatchObject({ assetId: image.assetId });
    const input = { ref, repoSaveBasis: opened.repoSaveBasis, before: opened.work, work: edit(opened.work, 'New title') };
    await expect(saveDesignRepoWork(port, input)).rejects.toMatchObject({ code: 'design_repo_markup_confirmation_required' });
    expect(await readFile(framePath, 'utf8')).toBe(markup);
    await saveDesignRepoWork(port, { ...input, confirmUnsupportedMarkup: [file] });
    const reopened = await openDesignRepoWork(port, ref);
    expect(reopened.diagnostics).toEqual([]);
    expect(reopened.work.frames.Frame?.layerTree.nodes.image).toMatchObject({ assetId: image.assetId });
});

it('reads one demanded batch for Studio-authored files and one exact follow-up batch for an external asset reference', async () => {
    const { port, admit, transfers, reads, listings, writes } = await checkout();
    const externallyReferenced = createDesignPackageAssetV1('image/png', new Uint8Array([1]));
    const unused = createDesignPackageAssetV1('image/png', new Uint8Array([2]));
    await copyDesignWorkToRepo(port, { ref, title: 'Launch',
        work: { ...work, assets: [image.assetId, externallyReferenced.assetId, unused.assetId] },
        media: { assets: [image, externallyReferenced, unused] } });
    const manifestBytes = await readFile(join(root, ref.path));
    const manifest = decodeDesignRepoManifest(manifestBytes).value;
    const demanded = [
        ...Object.values(manifest.frames).flatMap(entry => [folder + entry.file, folder + entry.stylesheetFile!]),
        folder + manifest.assets[image.assetId]!.file,
    ];
    const framePath = join(root, folder + manifest.frames.Frame!.file);
    const externalAssetPath = folder + manifest.assets[externallyReferenced.assetId]!.file;
    const binding = designRepoMarkup.assetBindingAttribute;
    const source = decode.decode(await readFile(framePath));
    expect(source).toContain(`${binding}="${image.assetId}"`);

    const kit = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { worktreeEnvironment: { ...transfers, admitCheckout: () => admit(),
            readDotenv: async () => undefined, listDotenv: async () => undefined } } });
    try {
        const open = async () => DesignRepoReadResultSchema.parse(await kit.invokeAction(
            DESIGN_ACTION_IDS.repoRead, { ref, includeAssets: 'scene' }, { surface: 'plugin' },
        ));
        reads.length = writes.length = 0;
        const before = await open();
        expect(before.work.frames.Frame?.layerTree.nodes.image).toMatchObject({ assetId: image.assetId });
        expect(reads).toEqual([[ref.path], demanded]);

        await writeFile(framePath, source.replace(`${binding}="${image.assetId}"`, `${binding}="${externallyReferenced.assetId}"`));
        reads.length = 0;
        const after = await open();
        expect(after.work.frames.Frame?.layerTree.nodes.image).toMatchObject({ assetId: externallyReferenced.assetId });
        expect(after.repoSaveBasis.files[manifest.assets[externallyReferenced.assetId]!.file])
            .toBe(computeSha256HexDigest(externallyReferenced.bytes));
        expect(reads).toEqual([[ref.path], demanded, [externalAssetPath]]);

        const formerlyBoundAsset = manifest.assets[image.assetId]!.file;
        await rm(join(root, folder + formerlyBoundAsset));
        await expect(open()).rejects.toMatchObject({
            code: 'design_repo_file_invalid', details: { file: formerlyBoundAsset },
        });
        for (const entry of Object.values(manifest.frames)) {
            const path = join(root, folder + entry.file);
            const html = await readFile(path, 'utf8');
            await writeFile(path, html.replace(` ${binding}="${image.assetId}"`, ''));
        }
        reads.length = 0;
        const withoutOldAsset = await open();
        expect(withoutOldAsset.work.frames.Frame?.layerTree.nodes.image).toMatchObject({ assetId: externallyReferenced.assetId });
        expect(withoutOldAsset.repoSaveBasis.files).not.toHaveProperty([formerlyBoundAsset]);
        expect(withoutOldAsset.media?.assets.map(asset => asset.assetId)).toEqual([externallyReferenced.assetId]);
        expect(reads).toEqual([[ref.path], demanded, [externalAssetPath]]);
        expect(writes).toEqual([]);
        expect(listings).toEqual([]);
        expect(await readFile(join(root, ref.path))).toEqual(manifestBytes);

        await kit.invokeAction(DESIGN_ACTION_IDS.repoSave, {
            ref, repoSaveBasis: withoutOldAsset.repoSaveBasis, before: withoutOldAsset.work,
            work: edit(withoutOldAsset.work, 'Edited after Git'),
        }, { surface: 'plugin' });
        expect(writes).toEqual([folder + manifest.frames.Frame!.file]);
        expect(await readFile(join(root, ref.path))).toEqual(manifestBytes);
        const saved = await open();
        expect(saved.work.frames.Frame?.layerTree.nodes.title).toMatchObject({ text: 'Edited after Git' });
        expect(saved.work.frames.Frame?.layerTree.nodes.image).toMatchObject({ assetId: externallyReferenced.assetId });
    } finally {
        await kit.dispose();
    }
});

it('refuses a concurrent stylesheet edit during a single-file save with the manifest unchanged', async () => {
    const io = await checkout();
    const manifest = await seed(io.port);
    const opened = await openDesignRepoWork(io.port, ref);
    const html = join(root, folder + manifest.frames.Frame!.file);
    const css = join(root, folder + manifest.frames.Frame!.stylesheetFile!);
    const oldHtml = await readFile(html);
    const oldManifest = await readFile(join(root, ref.path));
    io.beforeWrite(async path => {
        if (path === folder + manifest.frames.Frame!.file) await writeFile(css, '.photo { width: 80px; }\n');
    });
    await expect(saveDesignRepoWork(io.port, { ref, repoSaveBasis: opened.repoSaveBasis,
        before: opened.work, work: edit(opened.work, 'Conflict') })).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(await readFile(html)).toEqual(oldHtml);
    expect(await readFile(join(root, ref.path))).toEqual(oldManifest);
});

it('leaves every old scene reference readable after a staged edit loses the final manifest compare and swap', async () => {
    const io = await checkout();
    const manifest = await seed(io.port);
    const opened = await openDesignRepoWork(io.port, ref);
    const previousHtml = await readFile(join(root, folder + manifest.frames.Frame!.file));
    io.writes.length = 0;
    io.beforeWrite(async path => {
        if (path !== ref.path) return;
        const remappedFile = 'frames/remapped.html';
        await writeFile(join(root, folder + remappedFile), previousHtml);
        const frames = { ...manifest.frames, Frame: { ...manifest.frames.Frame!, file: remappedFile } };
        await writeFile(join(root, path), encodeDesignRepoManifest({ ...manifest, title: 'Changed in Git', frames }));
    });
    await expect(saveDesignRepoWork(io.port, { ref, repoSaveBasis: opened.repoSaveBasis, before: opened.work,
        work: edit(opened.work, 'Mixed edit', '.photo { width: 200px; }\n') })).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(io.writes).toHaveLength(3);
    expect(io.writes.at(-1)).toBe(ref.path);
    expect(io.writes).not.toContain(folder + manifest.frames.Frame!.file);
    expect(await readFile(join(root, folder + manifest.frames.Frame!.file))).toEqual(previousHtml);
    const reopened = await openDesignRepoWork(io.port, ref);
    expect(reopened.title).toBe('Changed in Git');
    expect(reopened.work).toEqual(opened.work);
});

it.each(['DESIGN.md', 'tokens.css'] as const)('refuses first copy when %s appears while staging an asset', async appeared => {
    const io = await checkout();
    const system = '# System';
    const tokens = projectDesignTokensCss([
        { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': 'blue' } },
    ]);
    if (appeared === 'tokens.css') await writeFile(join(root, 'DESIGN.md'), system);
    else await writeFile(join(root, 'tokens.css'), tokens);
    io.beforeWrite(async path => {
        if (path.startsWith(folder + 'assets/')) {
            await writeFile(join(root, appeared), appeared === 'DESIGN.md' ? system : tokens);
        }
    });
    const copy = () => copyDesignWorkToRepo(io.port, { ref, title: 'Linked Work', work, media: { assets: [image] } });
    await expect(copy()).rejects.toMatchObject({ code: 'version_mismatch' });
    await expect(readFile(join(root, ref.path))).rejects.toMatchObject({ code: 'ENOENT' });

    io.beforeWrite(undefined);
    const saved = await copy();
    const opened = await openDesignRepoWork(io.port, ref);
    expect(opened.repoSaveBasis).toEqual(saved.repoSaveBasis);
    expect(opened.designSystemRef).toEqual({ kind: 'repo', designMdPath: 'DESIGN.md', tokensCssPath: 'tokens.css' });
    expect(opened.repoTokenModes?.[0]?.tokens['--sc-ink']).toBe('blue');
});

it('publishes combined HTML, CSS and image changes while retaining untouched files and returning the reopened revision', async () => {
    const io = await checkout();
    await writeFile(join(root, 'DESIGN.md'), '# System');
    await writeFile(join(root, 'tokens.css'), ':root { --ink: blue; }');
    const manifest = await seed(io.port);
    const opened = await openDesignRepoWork(io.port, ref);
    const untouched = manifest.frames.frame!;
    const added = createDesignPackageAssetV1('image/png', new Uint8Array([19, 20]));
    const edited = edit(opened.work, 'New artwork', '.photo { width: 91px; }\n');
    const next = Object.values(edited.frames.Frame!.layerTree.nodes).find(node => node.kind === 'element');
    if (!next || next.kind !== 'element') throw new Error('Expected the image fixture.');
    next.assetId = added.assetId;
    edited.assets = [...edited.assets, added.assetId];
    io.writes.length = 0;
    const ack = await saveDesignRepoWork(io.port, { ref, repoSaveBasis: opened.repoSaveBasis,
        before: opened.work, work: edited, media: { assets: [added] } });
    expect(io.writes).toHaveLength(4);
    expect(io.writes.at(-1)).toBe(ref.path);
    expect(io.writes).not.toContain(folder + untouched.file);
    expect(io.writes).not.toContain(folder + manifest.assets[image.assetId]!.file);
    const reopened = await openDesignRepoWork(io.port, ref);
    expect(reopened.repoSaveBasis).toEqual(ack.repoSaveBasis);
    expect(reopened.designSystemRef).toEqual({ kind: 'repo', designMdPath: 'DESIGN.md', tokensCssPath: 'tokens.css' });
    expect(reopened.work.frames.Frame?.frameRevision).toBe(ack.frameRevisions.Frame);
    expect(reopened.work.frames.Frame?.layerTree.nodes.image).toMatchObject({ assetId: added.assetId });
    expect(reopened.work.frames.frame).toEqual(opened.work.frames.frame);
});

it('keeps a layer-only edit in place and switches the manifest only after a new image and its binding are ready', async () => {
    const io = await checkout();
    const manifest = await seed(io.port);
    const opened = await openDesignRepoWork(io.port, ref);
    const file = manifest.frames.Frame!.file;
    const frame = opened.work.frames.Frame!;
    io.writes.length = 0;
    const withLayer = { ...opened.work, frames: { ...opened.work.frames, Frame: { ...frame, layerTree: { roots: [...frame.layerTree.roots, 'added'],
        nodes: { ...frame.layerTree.nodes, added: { kind: 'text' as const, text: 'Autumn sale' } } } } } };
    const first = await saveDesignRepoWork(io.port, { ref, repoSaveBasis: opened.repoSaveBasis, before: opened.work, work: withLayer });
    expect(io.writes).toEqual([folder + file]);

    const added = createDesignPackageAssetV1('image/png', new Uint8Array([19, 20]));
    const layered = await openDesignRepoWork(io.port, ref);
    expect(layered.work.frames.Frame!.layerTree.roots).toEqual([...frame.layerTree.roots, 'added']);
    const picture = structuredClone(layered.work);
    const node = picture.frames.Frame!.layerTree.nodes.image;
    if (node?.kind !== 'element') throw new Error('Expected the image fixture.');
    node.assetId = added.assetId;
    picture.assets.push(added.assetId);
    const manifestPath = join(root, ref.path);
    const framePath = join(root, folder + file);
    const oldManifest = await readFile(manifestPath);
    const oldHtml = await readFile(framePath);
    const externalHtml = decode.decode(oldHtml).replace('Autumn sale', 'Winter sale');
    expect(externalHtml).not.toBe(decode.decode(oldHtml));
    io.beforeWrite(async path => {
        if (path === folder + file || (path === ref.path && !io.writes.includes(folder + file)
            && io.writes.some(written => written.startsWith(folder + 'frames/')))) {
            await writeFile(framePath, externalHtml);
        }
    });
    const save = (before: typeof layered) => saveDesignRepoWork(io.port, {
        ref, repoSaveBasis: before.repoSaveBasis, before: before.work, work: picture, media: { assets: [added] },
    });
    expect(first.repoSaveBasis).toEqual(layered.repoSaveBasis);
    io.writes.length = 0;
    await expect(save(layered)).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(await readFile(manifestPath)).toEqual(oldManifest);
    const afterConflict = await openDesignRepoWork(io.port, ref);
    expect(afterConflict.work.assets).not.toContain(added.assetId);
    expect(afterConflict.work.frames.Frame!.layerTree.nodes.image).toMatchObject({ assetId: image.assetId });
    expect(afterConflict.work.frames.Frame!.layerTree.nodes.added).toMatchObject({ text: 'Winter sale' });

    io.beforeWrite(undefined);
    picture.frames.Frame!.layerTree.nodes.added = afterConflict.work.frames.Frame!.layerTree.nodes.added!;
    io.writes.length = 0;
    const saved = await save(afterConflict);
    expect(io.writes.at(-1)).toBe(ref.path);
    expect(io.writes).toHaveLength(3);
    expect(await readFile(framePath, 'utf8')).toBe(externalHtml);
    const reopened = await openDesignRepoWork(io.port, ref);
    expect(reopened.repoSaveBasis).toEqual(saved.repoSaveBasis);
    expect(reopened.work.frames.Frame!.layerTree.nodes.image).toMatchObject({ assetId: added.assetId });
    expect(reopened.media?.assets.get(added.assetId)?.bytes).toEqual(Buffer.from(added.bytes));
});

it('requires an observed asset hash before replacing its binding, without writing any files', async () => {
    const io = await checkout();
    const manifest = await seed(io.port);
    const manifestPath = join(root, ref.path);
    const before = await readFile(manifestPath);
    const opened = await openDesignRepoWork(io.port, ref, { includeAssets: false });
    const added = createDesignPackageAssetV1('image/png', new Uint8Array([19, 20]));
    const edited = edit(opened.work, 'New artwork');
    const layer = edited.frames.Frame!.layerTree.nodes.image;
    if (layer?.kind !== 'element') throw new Error('Expected the image fixture.');
    edited.frames.Frame!.layerTree.nodes.image = { ...layer, assetId: added.assetId };
    edited.assets = [...edited.assets, added.assetId];

    io.writes.length = 0;
    await expect(saveDesignRepoWork(io.port, { ref, repoSaveBasis: opened.repoSaveBasis, before: opened.work,
        work: edited, media: { assets: [added] } })).rejects.toMatchObject({
        code: 'design_invalid_edit', details: { file: manifest.assets[image.assetId]!.file },
    });
    expect(await readFile(manifestPath)).toEqual(before);
    expect(io.writes).toEqual([]);
});

it('rebinds a retained image from the selected bytes when the scene read omitted it', async () => {
    const io = await checkout();
    const retained = createDesignPackageAssetV1('image/gif', utf8.encode('GIF89a'));
    await copyDesignWorkToRepo(io.port, { ref, title: 'Launch', work: { ...work, assets: [...work.assets, retained.assetId] },
        media: { assets: [image, retained] } });
    const manifest = decodeDesignRepoManifest(await readFile(join(root, ref.path))).value;
    const opened = await openDesignRepoWork(io.port, ref, { includeAssets: 'scene' });
    const operand = manifest.assets[retained.assetId]!.file;
    const assetPath = join(root, folder + operand);
    expect(opened.media?.assets.has(retained.assetId)).toBe(false);
    const edited = editDesignWorkLayers(opened.work, 'Frame', [
        { op: 'set_asset', nodeId: 'image', assetId: retained.assetId },
    ], opened.work.frames.Frame!.frameRevision).work;
    const write = { ref, repoSaveBasis: opened.repoSaveBasis, before: opened.work, work: edited, media: { assets: [retained] } };
    const framePath = folder + manifest.frames.Frame!.file;
    const originalFrame = await readFile(join(root, framePath));
    await writeFile(assetPath, utf8.encode('GIF87a'));
    await expect(saveDesignRepoWork(io.port, write)).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(await readFile(join(root, framePath))).toEqual(originalFrame);
    await writeFile(assetPath, retained.bytes);
    io.writes.length = 0;
    const receipt = await saveDesignRepoWork(io.port, write);
    const updatedManifest = decodeDesignRepoManifest(await readFile(join(root, ref.path))).value;
    expect(receipt.repoSaveBasis.files[operand]).toBe(computeSha256HexDigest(retained.bytes));
    expect(io.writes).toEqual([folder + updatedManifest.frames.Frame!.file, ref.path]);
    expect(await readFile(join(root, framePath))).toEqual(originalFrame);
    expect(updatedManifest.frames.Frame?.assetIds).toEqual([retained.assetId]);
    io.reads.length = 0;
    const reopened = await openDesignRepoWork(io.port, ref, { includeAssets: 'scene' });
    expect(io.reads).toHaveLength(2);
    expect(reopened.work.frames.Frame?.layerTree.nodes.image).toMatchObject({ assetId: retained.assetId });
    expect(Array.from(reopened.media?.assets.get(retained.assetId)?.bytes ?? [])).toEqual(Array.from(retained.bytes));
});

it('round-trips projected Light, Dark and custom token selectors from repo tokens.css', async () => {
    const io = await checkout();
    await writeFile(join(root, 'DESIGN.md'), '# Design System\n');
    const modes = [
        { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': '#112233' } },
        { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-ink': '#ddeeff' } },
        { id: 'print dark', name: 'Print', kind: 'custom', tokens: { '--sc-ink': '#a1b2c3' } },
    ] as const;
    const tokensCss = projectDesignTokensCss(modes);
    const values = modes.map(({ id, kind, tokens }) => ({ id, kind, tokens }));
    const evidence = extractDesignEvidence({ source: 'repo', locator: 'tokens.css', revision: 'head', tokensCss });
    expect.soft(evidence.aspects.colors?.modes.map(({ id, kind, tokens }) => ({ id, kind, tokens }))).toEqual(values);
    await writeFile(join(root, 'tokens.css'), tokensCss);
    await copyDesignWorkToRepo(io.port, { ref, title: 'Launch', work, media: { assets: [image] } });
    const opened = await openDesignRepoWork(io.port, ref);
    expect(opened.repoTokenModes?.map(({ id, kind, tokens }) => ({ id, kind, tokens }))).toEqual(values);
});

it('publishes Make Token and Undo together with their HTML and leaves the previous scene open across interruption and conflict', async () => {
    const io = await checkout();
    const initial = DesignWorkV1Schema.parse({ ...work, roots: ['Frame'], nodes: { Frame: work.nodes.Frame }, assets: [],
        themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: {} }],
        frames: { Frame: { ...work.frames.Frame, modeId: 'light', layerTree: { roots: ['label'], nodes: {
            label: { kind: 'element', namespace: 'html', tag: 'h1', attributes: {}, styles: { width: '48px' }, children: ['title'] },
            title: { kind: 'text', text: 'Launch' },
        } } } },
    });
    await copyDesignWorkToRepo(io.port, { ref, title: 'Launch', work: initial });
    const original = await openDesignRepoWork(io.port, ref);
    const originalManifest = decodeDesignRepoManifest(await readFile(join(root, ref.path))).value;
    const make = editDesignWorkLayers(original.work, 'Frame', [
        { op: 'make_token', nodeId: 'label', modeId: 'light', token: '--sc-headline-width', value: '48px' },
    ], original.work.frames.Frame!.frameRevision);
    const pending = { ref, repoSaveBasis: original.repoSaveBasis, before: original.work, work: make.work };
    const cancel = new AbortController();
    const interrupted = await checkout(root, cancel.signal);
    interrupted.beforeWrite(async path => { if (path === ref.path) cancel.abort(); });
    await expect(saveDesignRepoWork(interrupted.port, pending)).rejects.toMatchObject({ name: 'AbortError' });
    expect(await openDesignRepoWork(io.port, ref)).toEqual(original);

    io.writes.length = 0;
    const ack = await saveDesignRepoWork(io.port, pending);
    const tokenized = await openDesignRepoWork(io.port, ref);
    const tokenManifest = decodeDesignRepoManifest(await readFile(join(root, ref.path))).value;
    expect(io.writes).toEqual([folder + tokenManifest.frames.Frame!.file, ref.path]);
    expect(tokenManifest.frames.Frame!.file).not.toBe(originalManifest.frames.Frame!.file);
    expect(tokenized.work.frames.Frame?.frameRevision).toBe(ack.frameRevisions.Frame);
    expect(tokenized.work.themeModes[0]?.tokens).toEqual({ '--sc-headline-width': '48px' });
    expect(tokenized.work.frames.Frame?.layerTree.nodes.label).toMatchObject({ styles: { width: 'var(--sc-headline-width)' } });

    const undo = editDesignWorkLayers(tokenized.work, 'Frame', make.inverse, tokenized.work.frames.Frame!.frameRevision);
    const cssPath = join(root, folder + tokenManifest.frames.Frame!.stylesheetFile!);
    const externalCss = 'h1 { margin: 0; }\n';
    io.beforeWrite(async path => { if (path === ref.path) await writeFile(cssPath, externalCss); });
    await expect(saveDesignRepoWork(io.port, { ref, repoSaveBasis: ack.repoSaveBasis, before: tokenized.work, work: undo.work }))
        .rejects.toMatchObject({ code: 'version_mismatch' });
    const refreshed = await openDesignRepoWork(io.port, ref);
    expect(refreshed.repoSaveBasis.manifestHash).toBe(ack.repoSaveBasis.manifestHash);
    expect(refreshed.work.themeModes[0]?.tokens).toEqual({ '--sc-headline-width': '48px' });
    expect(refreshed.work.frames.Frame?.layerTree.nodes.label).toMatchObject({ styles: { width: 'var(--sc-headline-width)' } });
    io.beforeWrite(undefined);
    const retry = editDesignWorkLayers(refreshed.work, 'Frame', make.inverse, refreshed.work.frames.Frame!.frameRevision);
    await saveDesignRepoWork(io.port, { ref, repoSaveBasis: refreshed.repoSaveBasis, before: refreshed.work, work: retry.work });
    const undone = await openDesignRepoWork(io.port, ref);
    expect(undone.work.themeModes[0]?.tokens).toEqual({});
    expect(undone.work.frames.Frame?.layerTree.nodes.label).toMatchObject({ styles: { width: '48px' } });
    expect(undone.work.frames.Frame?.stylesheet).toBe(externalCss);
});

it.each(['before replay', 'during publication', 'with a refreshed basis'] as const)(
    'preserves a sibling binding when Undo removes a shared token (%s)', async timing => {
    const io = await checkout();
    const token = '--sc-shared-width';
    const initial = {
        ...work,
        themeModes: [{ id: 'light', name: 'Light', kind: 'light' as const, tokens: {} }],
    };
    await seed(io.port, initial);
    const apply = (basis: Awaited<ReturnType<typeof openDesignRepoWork>>, frameId: string,
        operations: Parameters<typeof editDesignWorkLayers>[2]) =>
        editDesignRepoFrame(io.port, { ref, repoSaveBasis: basis.repoSaveBasis, edit: {
            frameId, expectedFrameRevision: basis.work.frames[frameId]!.frameRevision, operations: [...operations],
        } }, async () => ({ breakpoints: [1200, 360], personalBreakpoints: [] }));
    const first = await openDesignRepoWork(io.port, ref);
    const make = await apply(first, 'Frame', [
        { op: 'set_styles', nodeId: 'image', styles: { width: '48px' } },
        { op: 'make_token', nodeId: 'image', modeId: 'light', token, value: '48px' },
    ]);
    const afterMake = await openDesignRepoWork(io.port, ref);
    expect(afterMake.work.themeModes[0]!.tokens[token]).toBe('48px');
    const bindOnSibling = () => apply(afterMake, 'frame', [
        { op: 'set_styles', nodeId: 'image', styles: { width: `var(${token})` } },
    ]);
    if (timing === 'during publication') {
        io.beforeWrite(async path => {
            if (path === ref.path) await bindOnSibling();
        });
    } else await bindOnSibling();

    const refreshed = timing === 'with a refreshed basis';
    const basis = refreshed ? await openDesignRepoWork(io.port, ref) : afterMake;
    if (refreshed) {
        expect.soft(designHistoryOverlaps({ frameId: 'Frame', inverse: make.result.inverse }, afterMake.work, basis.work)).toBe(true);
        expect(designHistoryOverlaps({
            frameId: 'CON', inverse: [{ op: 'set_text', nodeId: 'title', text: 'Previous edit' }],
        }, afterMake.work, basis.work)).toBe(false);
    }
    await expect.soft(apply(basis, 'Frame', make.result.inverse)).rejects.toMatchObject({
        code: refreshed ? 'design_invalid_edit' : 'version_mismatch',
    });
    io.beforeWrite(undefined);
    const reopened = await openDesignRepoWork(io.port, ref);
    expect.soft(reopened.repoSaveBasis.manifestHash).toBe(afterMake.repoSaveBasis.manifestHash);
    expect.soft(reopened.work.frames.frame!.layerTree.nodes.image).toMatchObject({ styles: { width: `var(${token})` } });
    expect(reopened.work.themeModes[0]!.tokens[token]).toBe('48px');

    // Ordinary edits keep using their own frame basis despite a peer changing a sibling.
    await apply(afterMake, 'CON', [{ op: 'set_text', nodeId: 'title', text: 'Independent edit' }]);
    expect((await openDesignRepoWork(io.port, ref)).work.frames.CON!.layerTree.nodes.title)
        .toMatchObject({ text: 'Independent edit' });
    const unbindBasis = await openDesignRepoWork(io.port, ref);
    await apply(unbindBasis, 'frame', [{ op: 'set_styles', nodeId: 'image', styles: { width: null } }]);
    await apply(await openDesignRepoWork(io.port, ref), 'Frame', make.result.inverse);
    expect((await openDesignRepoWork(io.port, ref)).work.themeModes[0]!.tokens[token]).toBeUndefined();
});

const headingParameters = [{ key: 'heading', label: 'Heading', kind: 'text', defaultValue: 'Mine' }] as const;
const declareHeading = [
    { op: 'set_parameters', parameters: [...headingParameters] },
    { op: 'set_attributes', nodeId: 'label', attributes: { 'data-design-param': 'heading' } },
] satisfies Parameters<typeof editDesignWorkLayers>[2];

function workWithHeadings() {
    return DesignWorkV1Schema.parse({ ...work, frames: Object.fromEntries(Object.entries(work.frames).map(([id, frame]) => [
        id, { ...frame, layerTree: { roots: ['label', 'image'], nodes: {
            ...frame.layerTree.nodes,
            label: { kind: 'element', namespace: 'html', tag: 'h1', attributes: {}, styles: {}, children: ['title'] },
        } } },
    ])) });
}

function expectSiblingHeadingFills(opened: Awaited<ReturnType<typeof openDesignRepoWork>>) {
    const [generated] = applyDesignParameters(opened.work, undefined, { rows: [{ values: { heading: 'Next heading' } }], frameIds: ['frame'] });
    const [frame] = Object.values(generated!.work.frames);
    expect(Object.values(frame!.layerTree.nodes)).toContainEqual({ kind: 'text', text: 'Next heading' });
}

it.each(['before refresh', 'after refresh', 'during publication', 'draft save'] as const)(
    'preserves a sibling parameter binding when Undo removes its declaration (%s)', async timing => {
    const io = await checkout();
    const manifest = await seed(io.port, workWithHeadings());
    const apply = (basis: Awaited<ReturnType<typeof openDesignRepoWork>>, frameId: string,
        operations: Parameters<typeof editDesignWorkLayers>[2]) =>
        editDesignRepoFrame(io.port, { ref, repoSaveBasis: basis.repoSaveBasis, edit: {
            frameId, expectedFrameRevision: basis.work.frames[frameId]!.frameRevision, operations: [...operations],
        } }, async () => ({ breakpoints: [1200, 360], personalBreakpoints: [] }));

    const initial = await openDesignRepoWork(io.port, ref);
    const made = await apply(initial, 'Frame', declareHeading);
    const afterMake = await openDesignRepoWork(io.port, ref);
    const siblingPath = join(root, folder + manifest.frames.frame!.file);
    const boundByPeer = async () => {
        await apply(afterMake, 'frame', declareHeading);
        expect((await openDesignRepoWork(io.port, ref)).repoSaveBasis.manifestHash).toBe(afterMake.repoSaveBasis.manifestHash);
        return readFile(siblingPath);
    };
    let peerBytes: Buffer | undefined;
    if (timing === 'during publication') {
        io.beforeWrite(async path => {
            if (path === ref.path && !peerBytes) peerBytes = await boundByPeer();
        });
    } else {
        peerBytes = await boundByPeer();
        expectSiblingHeadingFills(await openDesignRepoWork(io.port, ref));
    }

    const fresh = timing === 'after refresh' || timing === 'draft save';
    const basis = fresh ? await openDesignRepoWork(io.port, ref) : afterMake;
    if (timing === 'draft save') {
        const undone = editDesignWorkLayers(afterMake.work, 'Frame', made.result.inverse, afterMake.work.frames.Frame!.frameRevision);
        await expect.soft(saveDesignRepoWork(io.port, { ref, repoSaveBasis: basis.repoSaveBasis, before: basis.work,
            work: mergeCheckoutDraft(afterMake.work, undone.work, basis.work) })).rejects.toMatchObject({ code: 'design_invalid_edit' });
    } else {
        await expect.soft(apply(basis, 'Frame', made.result.inverse)).rejects.toMatchObject({
            code: fresh ? 'design_invalid_edit' : 'version_mismatch',
        });
    }
    io.beforeWrite(undefined);
    const reopened = await openDesignRepoWork(io.port, ref);
    expect.soft(await readFile(siblingPath)).toEqual(peerBytes);
    expect.soft(reopened.repoSaveBasis.manifestHash).toBe(afterMake.repoSaveBasis.manifestHash);
    expect.soft(reopened.work.parameters).toEqual(headingParameters);
    expectSiblingHeadingFills(reopened);
    if (timing !== 'after refresh') return;

    await expect(apply(reopened, 'Frame', made.result.inverse)).rejects.toMatchObject({ code: 'design_invalid_edit' });
    const changed = await apply(afterMake, 'CON', [{ op: 'set_text', nodeId: 'title', text: 'Independent' }]);
    await apply(await openDesignRepoWork(io.port, ref), 'CON', changed.result.inverse);
    expect((await openDesignRepoWork(io.port, ref)).work.frames.CON!.layerTree.nodes.title).toMatchObject({ text: 'Launch' });

    await apply(await openDesignRepoWork(io.port, ref), 'frame',
        [{ op: 'set_attributes', nodeId: 'label', attributes: { 'data-design-param': null } }]);
    await apply(await openDesignRepoWork(io.port, ref), 'Frame', made.result.inverse);
    const undone = await openDesignRepoWork(io.port, ref);
    expect(undone.work.parameters ?? []).toEqual([]);
    expect(designBlockParameterKey(undone.work.frames.frame!.layerTree.nodes.label!)).toBeUndefined();
});

it.each(['literal edit', 'surviving binding'] as const)(
    'saves a recovered checkout draft only when token removal preserves the peer’s %s', async peerChange => {
    const io = await checkout();
    const token = '--sc-brand';
    const originalColor = '#bb2244';
    const peerColor = peerChange === 'surviving binding' ? `var(${token})` : '#dd3377';
    const initial = editDesignWorkLayers({
        ...work, themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: {} }],
    }, 'Frame', [{ op: 'set_styles', nodeId: 'image', styles: { color: originalColor } }], 42).work;
    await seed(io.port, initial);

    let online = true;
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { worktreeEnvironment: { ...io.transfers, admitCheckout: async () => online ? io.admit() : undefined,
            readDotenv: async () => undefined, listDotenv: async () => undefined } } });
    const requesterAccount = { accountId: 'designer' };
    const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { storage, actions: {
        async execute(id, input) {
            if (typeof id !== 'object') throw new Error(`Unexpected Action ${id}`);
            return daemon.invokeAction(id.localId, input, { surface: 'plugin', requesterAccount });
        },
    } } });
    onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
    const invoke = (id: string, input: JsonValue) => account.invokeAction(id, input,
        { surface: 'ui', accountScope: { serverId: 'home', ...requesterAccount } });
    const openStudio = () => readRepoDesignEditor(invoke, ref, new AbortController().signal);
    const apply = (basis: Awaited<ReturnType<typeof openStudio>>, frameId: string, mutationId: string,
        operations: Parameters<typeof editDesignWorkLayers>[2]) => invoke(DESIGN_ACTION_IDS.edit, {
        ref, repoSaveBasis: basis.repoSaveBasis, frameId, mutationId,
        expectedFrameRevision: basis.work.frames[frameId]!.frameRevision, operations: [...operations],
    });

    const first = await openStudio();
    const made = DesignRepoFrameEditResultSchema.pick({ result: true }).loose().parse(await apply(first, 'Frame', 'make-brand', [
        { op: 'make_token', nodeId: 'image', modeId: 'light', token, value: originalColor },
    ]));
    const afterMake = await openStudio();
    expect(afterMake.work.themeModes[0]!.tokens[token]).toBe(originalColor);

    online = false;
    await expect(openStudio()).rejects.toMatchObject({ code: 'source_unavailable' });
    const undone = editLinkedDesignLayers(afterMake.work, afterMake.repoTokenModes, 'Frame', made.result.inverse,
        afterMake.work.frames.Frame!.frameRevision).work;

    online = true;
    await apply(afterMake, 'frame', 'peer-color', [{ op: 'set_styles', nodeId: 'image', styles: { color: peerColor } }]);
    const refreshed = await openStudio();
    expect(refreshed.repoSaveBasis.manifestHash).toBe(afterMake.repoSaveBasis.manifestHash);
    const draft = mergeCheckoutDraft(afterMake.work, undone, refreshed.work);
    const restore = invoke(DESIGN_ACTION_IDS.restore, { ref, repoSaveBasis: refreshed.repoSaveBasis, draft });

    if (peerChange === 'surviving binding') {
        await expect.soft(restore).rejects.toMatchObject({ code: 'design_invalid_edit' });
        const reopened = await openStudio();
        expect.soft(reopened.repoSaveBasis).toEqual(refreshed.repoSaveBasis);
        expect.soft(reopened.work.themeModes[0]!.tokens[token]).toBe(originalColor);
        expect(reopened.work.frames.frame!.layerTree.nodes.image).toMatchObject({ styles: { color: peerColor } });
    } else {
        await expect(restore).resolves.toMatchObject({ work: { themeModes: [{ tokens: {} }] } });
        const reopened = await openStudio();
        expect(reopened.work.themeModes[0]!.tokens[token]).toBeUndefined();
        expect(reopened.work.frames.Frame!.layerTree.nodes.image).toMatchObject({ styles: { color: originalColor } });
        expect(reopened.work.frames.frame!.layerTree.nodes.image).toMatchObject({ styles: { color: peerColor } });
    }
});

it.each([
    { actionId: DESIGN_ACTION_IDS.setTokens, linked: 'none' },
    { actionId: DESIGN_ACTION_IDS.modes, linked: 'none' },
    { actionId: DESIGN_ACTION_IDS.modes, linked: 'removed' },
    { actionId: DESIGN_ACTION_IDS.modes, linked: 'retained' },
])('$actionId protects a sibling binding only when a token value disappears (linked mode: $linked)', async ({ actionId, linked }) => {
    const io = await checkout();
    const token = '--sc-shared-width';
    const tokenValue = '48px';
    const binding = { styles: { width: `var(${token})` } };
    const light = { id: 'light', name: 'Light', kind: 'light' as const };
    const dark = { id: 'dark', name: 'Dark', kind: 'dark' as const };
    const hasLinkedModes = linked !== 'none';
    const lightTokens: Record<string, string> = hasLinkedModes ? { '--sc-ink': 'blue' } : {};
    if (hasLinkedModes) {
        await writeFile(join(root, 'DESIGN.md'), '# System');
        await writeFile(join(root, 'tokens.css'), projectDesignTokensCss([
            { ...light, tokens: lightTokens }, { ...dark, tokens: { [token]: tokenValue } },
        ]));
    }
    const initial = editDesignWorkLayers({
        ...work, themeModes: hasLinkedModes ? [{ ...dark, tokens: {} }]
            : [{ ...light, tokens: { [token]: tokenValue, '--sc-unused-width': '24px' } }],
    }, 'frame', [{ op: 'set_styles', nodeId: 'image', styles: { width: '40px' } }], 42).work;
    await seed(io.port, initial);

    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { worktreeEnvironment: { ...io.transfers, admitCheckout: async () => io.admit(),
            readDotenv: async () => undefined, listDotenv: async () => undefined } } });
    const requesterAccount = { accountId: 'designer' };
    const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { storage, actions: {
        async execute(id, input) {
            if (typeof id !== 'object') throw new Error(`Unexpected Action ${id}`);
            return daemon.invokeAction(id.localId, input, { surface: 'plugin', requesterAccount });
        },
    } } });
    onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
    const invoke = (id: string, input: JsonValue) => account.invokeAction(id, input,
        { surface: 'ui', accountScope: { serverId: 'home', ...requesterAccount } });
    const openStudio = () => readRepoDesignEditor(invoke, ref, new AbortController().signal);
    type StudioWork = Awaited<ReturnType<typeof openStudio>>;
    const replaceTokens = ({ repoSaveBasis }: StudioWork, tokens: Record<string, string>) => invoke(actionId, {
        ref, repoSaveBasis, ...(actionId === DESIGN_ACTION_IDS.setTokens
            ? { modeId: light.id, tokens } : { themeModes: [{ ...light, tokens }] }),
    });
    const apply = (basis: StudioWork, frameId: string, mutationId: string,
        operations: Parameters<typeof editDesignWorkLayers>[2]) => invoke(DESIGN_ACTION_IDS.edit, {
        ref, repoSaveBasis: basis.repoSaveBasis, frameId, mutationId,
        expectedFrameRevision: basis.work.frames[frameId]!.frameRevision, operations: [...operations],
    });

    if (!hasLinkedModes) await replaceTokens(await openStudio(), { [token]: tokenValue });
    const readMode = (opened: StudioWork) => resolveDesignRenderScene(opened.work, opened.work.frames.frame!,
        opened.breakpointProjection, opened.repoTokenModes);
    const originalMode = hasLinkedModes ? dark : light;
    const originalTokens = { ...lightTokens, [token]: tokenValue };
    const observed = await openStudio();
    expect(readMode(observed)).toMatchObject({ ok: true, modeId: originalMode.id, tokens: originalTokens });
    expect(observed.work.frames.frame!.layerTree.nodes.image).toMatchObject({ styles: { width: '40px' } });
    io.beforeWrite(async path => {
        if (path !== ref.path) return;
        io.beforeWrite(undefined);
        await expect(apply(observed, 'frame', 'peer-binding', [
            { op: 'set_styles', nodeId: 'image', styles: binding.styles },
        ])).resolves.toMatchObject({ verdict: 'committed' });
    });
    if (linked === 'retained') {
        await expect(replaceTokens(observed, { [token]: tokenValue })).resolves.toMatchObject({
            work: { themeModes: [{ ...light, tokens: { [token]: tokenValue } }] },
        });
        const reopened = await openStudio();
        expect(readMode(reopened)).toMatchObject({ ok: true, modeId: light.id, tokens: originalTokens });
        expect(reopened.work.frames.frame!.layerTree.nodes.image).toMatchObject(binding);
        return;
    }
    await expect.soft(replaceTokens(observed, {})).rejects.toMatchObject({ code: 'version_mismatch' });

    const reopened = await openStudio();
    expect.soft(reopened.repoSaveBasis.manifestHash).toBe(observed.repoSaveBasis.manifestHash);
    expect.soft(readMode(reopened)).toMatchObject({ ok: true, modeId: originalMode.id, tokens: originalTokens });
    expect(reopened.work.frames.frame!.layerTree.nodes.image).toMatchObject(binding);
    const frozen = await invoke(DESIGN_ACTION_IDS.previewFreeze, { ref, repoSaveBasis: reopened.repoSaveBasis });
    if (!frozen || typeof frozen !== 'object' || !('contentBase64' in frozen) || typeof frozen.contentBase64 !== 'string') {
        throw new Error('Expected the frozen preview bytes');
    }
    expect.soft(decodePublishedDesignContentV1('designTemplate', decodeBase64(frozen.contentBase64))).toMatchObject({
        themeModes: [{ ...originalMode, tokens: originalTokens }],
        frames: { frame: { layerTree: { nodes: { image: binding } } } },
    });

    await expect.soft(apply(observed, 'CON', 'independent-edit', [
        { op: 'set_text', nodeId: 'title', text: 'Independent edit' },
    ])).resolves.toMatchObject({ verdict: 'committed' });
    const refreshed = await openStudio();
    expect.soft(refreshed.work.frames.CON!.layerTree.nodes.title).toMatchObject({ text: 'Independent edit' });
    // Whole-map replacement can intentionally remove a binding's value from a freshly observed Work.
    await replaceTokens(refreshed, {});
    const replaced = await openStudio();
    expect(readMode(replaced)).toMatchObject({ ok: true, modeId: light.id, tokens: lightTokens });
    expect(replaced.work.themeModes[0]!.tokens).toEqual({});
    expect(replaced.work.frames.frame!.layerTree.nodes.image).toMatchObject(binding);
});

it('reads mutation demand without fetching unrelated assets and classifies deleted observed files as conflicts', async () => {
    const io = await checkout();
    const manifest = await seed(io.port);
    const opened = await openDesignRepoWork(io.port, ref);
    const assetPath = folder + manifest.assets[image.assetId]!.file;
    await rm(join(root, assetPath));
    await expect(openDesignRepoWork(io.port, ref, { includeAssets: false, repoSaveBasis: opened.repoSaveBasis }))
        .rejects.toMatchObject({ code: 'version_mismatch' });
    const read = { includeAssets: false, repoSaveBasis: opened.repoSaveBasis, verifyAllObserved: false };
    io.reads.length = 0;
    await expect(openDesignRepoWork(io.port, ref, read)).resolves.toMatchObject({ work: opened.work });
    expect(io.reads.flat()).not.toContain(assetPath);
    await rm(join(root, folder + manifest.frames.Frame!.file));
    await expect(openDesignRepoWork(io.port, ref, read)).rejects.toMatchObject({ code: 'version_mismatch' });
    await rm(join(root, ref.path));
    await expect(openDesignRepoWork(io.port, ref, read)).rejects.toMatchObject({ code: 'version_mismatch' });
});

it('fetches scene media through the Studio read without opening unrelated asset bodies, and exports current linked tokens', async () => {
    const io = await checkout();
    const unused = createDesignPackageAssetV1('image/png', new Uint8Array(2 * 1024 * 1024).fill(17));
    await writeFile(join(root, 'DESIGN.md'), '# System');
    await writeFile(join(root, 'tokens.css'), ':root { --sc-ink: blue; }');
    await copyDesignWorkToRepo(io.port, { ref, title: 'Launch', work: { ...work, assets: [...work.assets, unused.assetId] },
        media: { assets: [image, unused] } });
    await copyDesignWorkToRepo(io.port, { ref: { ...ref, path: '.happier/designs/neighbor/work.json' },
        title: 'Neighbor', work, media: { assets: [image] } });
    const manifest = decodeDesignRepoManifest(await readFile(join(root, ref.path))).value;
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
        worktreeEnvironment: { readDotenv: async () => undefined, listDotenv: async () => undefined,
            ...io.transfers, admitCheckout: async () => io.admit() },
    } });
    const accountScope = { accountId: 'requester', serverId: 'home' };
    const actions = { async execute(target: string | { localId: string }, input: JsonValue) {
        if (typeof target === 'string') throw new Error(`Unexpected Action ${target}`);
        return daemon.invokeAction(target.localId, input, { surface: 'plugin', requesterAccount: { accountId: 'requester' } });
    } } as ActionsService;
    const storage = { account: { kv: { async get() { return null; } } } } as import('@happier-dev/plugin-sdk/storage').StorageService;
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
    try {
        const openStudio = () => readRepoDesignEditor((id, inputs) => account.invokeAction(id, inputs,
            { surface: 'ui', accountScope }), ref, new AbortController().signal);
        io.reads.length = 0;
        io.listings.length = 0;
        const opened = await openStudio();
        expect(io.transferCounts).toEqual({ opened: 0, closed: 0 });
        expect(io.ranges).toEqual([]);
        expect(io.reads).toHaveLength(2);
        expect(io.listings).toEqual([]);
        expect(Array.from(opened.media?.assets.keys() ?? [])).toEqual([image.assetId]);
        expect(io.reads.flat()).toContain(folder + manifest.assets[image.assetId]!.file);
        expect(io.reads.flat()).not.toContain(folder + manifest.assets[unused.assetId]!.file);
        expect(io.reads.flat().every(path => !path.includes('/neighbor/'))).toBe(true);
        expect(opened.repoTokenModes?.[0]?.tokens['--sc-ink']).toBe('blue');
        const code = { ref, frameId: 'Frame', format: 'html-css' } as const;
        const tokenExport = { ref, format: 'css-tokens' } as const;
        const context = { surface: 'cli', accountScope } as const;
        const repoSaveBasis = opened.repoSaveBasis;
        await expect(account.invokeAction(DESIGN_ACTION_IDS.exportCode, { ...code, repoSaveBasis }, context))
            .resolves.toMatchObject({ code: expect.stringMatching(/--sc-ink:\s*blue/u) });
        await expect(account.invokeAction(DESIGN_ACTION_IDS.exportTokens, { ...tokenExport, repoSaveBasis }, context))
            .resolves.toMatchObject({ code: expect.stringMatching(/--sc-ink:\s*blue/u) });

        await writeFile(join(root, 'tokens.css'), ':root { --sc-ink: green; }');
        await expect(account.invokeAction(DESIGN_ACTION_IDS.exportCode, { ...code, repoSaveBasis }, context))
            .rejects.toMatchObject({ code: 'version_mismatch' });
        await expect(account.invokeAction(DESIGN_ACTION_IDS.exportTokens, { ...tokenExport, repoSaveBasis }, context))
            .rejects.toMatchObject({ code: 'version_mismatch' });
        io.reads.length = 0;
        const exported = await account.invokeAction(DESIGN_ACTION_IDS.exportCode, { ref, frameId: 'Frame', format: 'html-css' }, { surface: 'cli', accountScope });
        expect(JSON.stringify(exported)).toMatch(/--sc-ink:\s*green/u);
        expect(io.reads.flat()).not.toContain(folder + manifest.assets[unused.assetId]!.file);
        expect(io.reads.flat().every(path => !path.includes('/neighbor/'))).toBe(true);
        const tokens = await account.invokeAction(DESIGN_ACTION_IDS.exportTokens, { ref, format: 'css-tokens' }, { surface: 'cli', accountScope });
        expect(JSON.stringify(tokens)).toMatch(/--sc-ink:\s*green/u);
        const refreshed = await openStudio();
        expect(refreshed.repoTokenModes?.[0]?.tokens['--sc-ink']).toBe('green');
    } finally { await account.dispose(); await daemon.dispose(); }
});

it.each(['image default', 'font face'] as const)('guards the existing media newly referenced by a manifest-only %s change', async kind => {
    const io = await checkout();
    const font = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50, 1));
    const unused = createDesignPackageAssetV1('image/png', new Uint8Array([31, 32]));
    await copyDesignWorkToRepo(io.port, { ref, title: 'Launch', work: { ...work, assets: [image.assetId, font.assetId, unused.assetId] },
        media: { assets: [image, font, unused] } });
    const original = await readFile(join(root, ref.path));
    const manifest = decodeDesignRepoManifest(original).value;
    const opened = await openDesignRepoWork(io.port, ref);
    const external = kind === 'image default' ? image : font;
    const operand = manifest.assets[external.assetId]!.file;
    const file = join(root, folder + operand);
    const input = { ref, repoSaveBasis: opened.repoSaveBasis, before: opened.work,
        work: kind === 'image default' ? { ...opened.work, parameters: [{ key: 'photo', label: 'Photo', kind: 'image' as const,
            defaultAssetId: image.assetId }] } : opened.work,
        ...(kind === 'font face' ? { media: { assets: [], fontFaces: [{ assetId: font.assetId, family: 'Inter' }] } } : {}),
    };
    await writeFile(file, new Uint8Array([40, 41]));
    await expect(saveDesignRepoWork(io.port, input)).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(await readFile(join(root, ref.path))).toEqual(original);
    await writeFile(file, external.bytes);
    io.reads.length = io.writes.length = 0;
    await expect(saveDesignRepoWork(io.port, input)).resolves.toMatchObject({ repoSaveBasis: { manifestHash: expect.any(String) } });
    expect(io.writes).toEqual([ref.path]);
    expect(io.reads.flat()).not.toContain(folder + manifest.assets[unused.assetId]!.file);
    expect(await readFile(join(root, ref.path))).not.toEqual(original);
});

it('keeps named checkout layers when a hand-written comment precedes the frame', async () => {
    const { port } = await checkout();
    const file = (await seed(port)).frames.Frame!.file;
    const path = join(root, folder, file);
    await writeFile(path, '<!-- work in progress -->\n' + await readFile(path, 'utf8'));

    const opened = await openDesignRepoWork(port, ref);
    expect(opened.work.frames.Frame?.layerTree).toEqual(work.frames.Frame!.layerTree);
    expect(opened.diagnostics).toContainEqual(expect.objectContaining({ code: 'unsupported_markup', file, line: 1 }));
});

it('preserves unconfirmed repo operands while saving clean edits and the explicitly confirmed frame', async () => {
    const io = await checkout();
    const manifest = await seed(io.port);
    const framePath = folder + manifest.frames.Frame!.file;
    const raw = await readFile(join(root, framePath));
    await writeFile(join(root, framePath), Buffer.concat([raw, utf8.encode('<script>untrusted()</script>\n')]));
    const otherFile = manifest.frames.frame!.file;
    const otherPath = join(root, folder + otherFile);
    const otherDirty = Buffer.concat([await readFile(otherPath), utf8.encode('<script>other()</script>\n')]);
    await writeFile(otherPath, otherDirty);
    io.reads.length = io.writes.length = 0;
    expect(await listDesignRepoWorks(io.port, { workspaceId: ref.workspaceId, machineId: ref.machineId })).toEqual([{ ref, title: 'Launch' }]);
    expect(io.reads).toEqual([[ref.path]]);
    const opened = await openDesignRepoWork(io.port, ref);
    expect(opened.diagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'unsupported_markup', file: manifest.frames.Frame!.file, line: decode.decode(raw).split('\n').length }),
        expect.objectContaining({ code: 'unsupported_markup', file: otherFile }),
    ]));
    const input = { ref, repoSaveBasis: opened.repoSaveBasis, before: opened.work, work: edit(opened.work, 'Confirmed') };
    await expect(saveDesignRepoWork(io.port, input)).rejects.toMatchObject({ code: 'design_repo_markup_confirmation_required' });
    await expect(saveDesignRepoWork(io.port, { ...input, confirmUnsupportedMarkup: [otherFile] }))
        .rejects.toMatchObject({ code: 'design_repo_markup_confirmation_required' });
    expect(io.writes).toEqual([]);
    const clean = opened.work.frames.CON!;
    const cleanEdited = { ...opened.work, frames: { ...opened.work.frames, CON: { ...clean,
        layerTree: { ...clean.layerTree, nodes: { ...clean.layerTree.nodes, title: { kind: 'text' as const, text: 'Still editable' } } },
    } } };
    const cleanSave = await saveDesignRepoWork(io.port, { ...input, work: cleanEdited });
    expect(decode.decode(await readFile(join(root, folder + manifest.frames.CON!.file)))).toContain('Still editable');
    await saveDesignRepoWork(io.port, { ...input, repoSaveBasis: cleanSave.repoSaveBasis, before: cleanEdited,
        work: edit(cleanEdited, 'Confirmed'), confirmUnsupportedMarkup: [manifest.frames.Frame!.file] });
    expect(decode.decode(await readFile(join(root, framePath)))).not.toContain('<script>');
    expect(await readFile(otherPath)).toEqual(otherDirty);
});

it.each([
    ['<p class="a" class="b">Hand</p>\n<p>Change me</p>', 1],
    ['<p>Hand</p>\n<p>Change me</p>\n<widget', 3],
    ['<div data-design-repo-frame="">\n<p class="a" class="b">Hand</p>\n<p>Change me</p>\n</div>', 2],
    ['<div data-design-repo-frame="">\n<section><p>Hand</p>\n</aside>\n<h1>Change me</h1>\n</div>', 3],
    ['<div data-design-repo-frame="">\n<section><p>Hand</p>\n<h1>Change me</h1>\n</div>', 4, 'Missing closing tag </section>.'],
    ['<div data-design-repo-frame="">\n<section><p>Hand</p>\n<h1 data-node-id="body">Change me</h1>\n', 4, 'Missing closing tag </section>.'],
    ['<h1>Change me</h1>\n<div><span>Hand\n', 3, 'Missing closing tag </span>.'],
] as const)('reports checkout markup that the parser drops before an edit: %s', async (markup, line, message?) => {
    const { port } = await checkout();
    const file = (await seed(port)).frames.Frame!.file;
    const path = join(root, folder, file);
    await writeFile(path, markup);
    const opened = await openDesignRepoWork(port, ref);
    const { frameRevision, layerTree } = opened.work.frames.Frame!;
    const nodeId = Object.entries(layerTree.nodes).find(([, node]) => node.kind === 'text' && node.text === 'Change me')![0];
    const input = { ref, repoSaveBasis: opened.repoSaveBasis, before: opened.work,
        work: editDesignWorkLayers(opened.work, 'Frame', [{ op: 'set_text', nodeId, text: 'Changed' }], frameRevision).work };
    expect(opened.diagnostics).toContainEqual(expect.objectContaining({
        code: 'unsupported_markup', file, line, ...(message === undefined ? {} : { message }),
    }));
    await expect(saveDesignRepoWork(port, input)).rejects.toMatchObject({ code: 'design_repo_markup_confirmation_required' });
    await expect(readFile(path, 'utf8')).resolves.toBe(markup);
    await saveDesignRepoWork(port, { ...input, confirmUnsupportedMarkup: [file] });
    await expect(readFile(path, 'utf8')).resolves.toContain('Changed');
});

it.each([
    '<div data-design-repo-frame=""><section><p>Hand</p></section><h1>Change me</h1><br><hr /></div>',
    '<p>Hand<p>Change me<br><hr>',
    '<p>Hand</p><p>Change me'
])('opens and saves supported checkout markup without confirmation: %s', async markup => {
    const { port } = await checkout();
    const path = join(root, folder, (await seed(port)).frames.Frame!.file);
    await writeFile(path, markup);
    const opened = await openDesignRepoWork(port, ref);
    expect(opened.diagnostics).toEqual([]);
    const { frameRevision, layerTree } = opened.work.frames.Frame!;
    const nodeId = Object.entries(layerTree.nodes).find(([, node]) => node.kind === 'text' && node.text === 'Change me')![0];
    await saveDesignRepoWork(port, { ref, repoSaveBasis: opened.repoSaveBasis, before: opened.work,
        work: editDesignWorkLayers(opened.work, 'Frame', [{ op: 'set_text', nodeId, text: 'Changed' }], frameRevision).work });
    await expect(readFile(path, 'utf8')).resolves.toContain('Changed');
});

it.each(['<div style="$">hello</div>', '<div data-design-repo-frame="" style="$">hello</div>'])(
    'keeps an inline style that wins, and asks before it drops one: %s', async markup => {
    const { port } = await checkout();
    const framePath = join(root, folder, (await seed(port)).frames.Frame!.file);
    const save = async (style: string, confirmUnsupportedMarkup?: true) => {
        await writeFile(framePath, markup.replace('$', style));
        const opened = await openDesignRepoWork(port, ref);
        const { frameRevision, layerTree } = opened.work.frames.Frame!;
        const nodeId = Object.keys(layerTree.nodes).find(id => layerTree.nodes[id]!.kind === 'text')!;
        await saveDesignRepoWork(port, { ref, repoSaveBasis: opened.repoSaveBasis, before: opened.work,
            work: editDesignWorkLayers(opened.work, 'Frame', [{ op: 'set_text', nodeId, text: 'bye' }], frameRevision).work,
            ...(confirmUnsupportedMarkup ? { confirmUnsupportedMarkup } : {}) });
        const saved = decode.decode(await readFile(framePath));
        expect(saved).toContain('bye');
        return saved;
    };
    expect(await save('color: red !important; color: red')).toContain('style="color:red !important"');
    expect(await save('color: red; color: red !important; font-family: \'Inter\'')).toContain('color:red !important');
    expect(await save('color: red; color: red')).toContain('style="color:red"');
    for (const style of ['display: block; display: flex', 'color: red; /* brand note */', 'color: /* brand */red',
        'color:red; color:brand-new-value !important', 'display:flex;display:-ms-flexbox!important',
        'color:brand-new-value !important; color:red', 'display:-ms-flexbox!important;display:flex',
        'color:red !important; color:blue; font-family: \'Inter\'',
        'color:blue; color:red !important; font-family: \'Inter\'',
        'color /* brand */: red', 'color: red ! /* brand */important',
        'margin-top: 4px; margin: 0; margin-top: 8px', 'font-family: serif; font-family: \'Inter\'']) {
        await expect.soft(save(style), style).rejects.toMatchObject({ code: 'design_repo_markup_confirmation_required' });
        expect.soft(decode.decode(await readFile(framePath)), style).toBe(markup.replace('$', style));
    }
    expect(await save('margin-top: 4px; margin: 0; margin-top: 8px', true)).toContain('style="margin:0;margin-top:8px"');
});

it('opens the exact admitted checkout through the daemon Action and preserves typed write refusal', async () => {
    const chosen = await checkout();
    const alternateRoot = join(root, 'alternate');
    await mkdir(alternateRoot);
    const alternate = await checkout(alternateRoot);
    await copyDesignWorkToRepo(chosen.port, { ref, title: 'Requester edition', work, media: { assets: [image] } });
    await copyDesignWorkToRepo(alternate.port, { ref, title: 'Other checkout', work, media: { assets: [image] } });
    const admissions: Array<{ workspaceId: string; machineId: string; access: 'read' | 'write' }> = [];
    const kit = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
        worktreeEnvironment: {
            readDotenv: async () => undefined, listDotenv: async () => undefined,
            async admitCheckout(request) {
                admissions.push(request);
                if (request.workspaceId !== ref.workspaceId || request.machineId !== ref.machineId) return undefined;
                if (request.access === 'write') throw new PluginError({ code: 'access_denied' });
                return chosen.port;
            },
        },
    } });
    const context = { surface: 'plugin', requesterAccount: { accountId: 'requester' }, agentCaller: true } as const;
    try {
        const opened = DesignRepoReadResultSchema.parse(await kit.invokeAction(DESIGN_ACTION_IDS.repoRead,
            { ref, includeAssets: false }, context));
        expect(opened.title).toBe('Requester edition');
        expect(chosen.transferCounts).toEqual({ opened: 0, closed: 0 });
        const address = { workspaceId: ref.workspaceId, machineId: ref.machineId };
        expect(DesignRepoListResultSchema.parse(await kit.invokeAction(DESIGN_ACTION_IDS.repoList, address, context))).toEqual({
            works: [{ ref, title: 'Requester edition' }],
        });
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.repoSave, { ref, before: opened.work,
            work: edit(opened.work, 'Refused'), repoSaveBasis: opened.repoSaveBasis }, context))
            .rejects.toMatchObject({ code: 'access_denied' });
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.repoRead, { ref: { ...ref, machineId: 'offline' } }, context))
            .rejects.toMatchObject({ code: 'source_unavailable' });
        expect(admissions).toEqual([
            { ...address, access: 'read' },
            { ...address, access: 'read' },
            { ...address, access: 'write' },
            { ...address, machineId: 'offline', access: 'read' },
        ]);
        expect((await openDesignRepoWork(alternate.port, ref)).title).toBe('Other checkout');
    } finally { await kit.dispose(); }
});

it('FC4: opens an available checkout and a Home Work while the selected checkout stays unavailable', async () => {
    const online = { ...ref, machineId: 'other-machine' };
    const io = await checkout();
    await copyDesignWorkToRepo(io.port, { ref: online, title: 'Other checkout', work, media: { assets: [image] } });
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
        worktreeEnvironment: {
            ...io.transfers,
            readDotenv: async () => undefined,
            listDotenv: async () => undefined,
            admitCheckout: async ({ machineId, workspaceId, access }) =>
                machineId === online.machineId && workspaceId === online.workspaceId && access === 'read' ? io.admit() : undefined,
        },
    } });
    const accountScope = { serverId: 'home', accountId: 'requester' };
    const machineReads: (string | undefined)[] = [];
    const actions = {
        async execute(id: string | { localId: string }, input: JsonValue, options?: ActionExecutionOptions) {
            if (typeof id === 'string') {
                if (id !== 'artifact.get') throw new Error(`Unexpected Home Action ${id}`);
                return { artifact: { artifactId: 'home-work', revision: { headerVersion: 1, bodyVersion: 1 },
                    header: { kind: work.kind, title: 'Home Work' }, body: JSON.stringify(work) } };
            }
            if (id.localId !== DESIGN_ACTION_IDS.repoRead) throw new Error(`Unexpected Machine Action ${id.localId}`);
            machineReads.push(options?.machineId);
            if (options?.machineId !== online.machineId) throw new PluginError({
                code: 'machine_offline', retryable: true,
                details: { requestId: 'offline-design-request', machineId: ref.machineId },
                failureCause: { phase: 'machine.rpc', errorClass: 'Error', errorCode: 'machine_offline', httpStatus: null },
            });
            return daemon.invokeAction(id.localId, input, {
                surface: 'plugin', requesterAccount: { accountId: accountScope.accountId },
            });
        },
    } as ActionsService;
    const storage = { account: { kv: { async get() { return null; } } } } as import('@happier-dev/plugin-sdk/storage').StorageService;
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
    try {
        const signal = new AbortController().signal;
        const invoke = (id: string, input: JsonValue) => account.invokeAction(id, input, { surface: 'ui', accountScope });
        await expect(readRepoDesignEditor(invoke, online, signal)).resolves.toMatchObject({ title: 'Other checkout' });
        io.reads.length = 0;
        await expect(readRepoDesignEditor(invoke, ref, signal)).rejects.toMatchObject({
            code: 'source_unavailable', retryable: true,
            details: { requestId: 'offline-design-request', machineId: ref.machineId },
            data: { failureCause: { phase: 'machine.rpc', errorCode: 'machine_offline' } },
        });
        await expect(invoke(DESIGN_ACTION_IDS.read, { ref: { serverId: accountScope.serverId, artifactId: 'home-work' },
            includeAssets: false })).resolves.toMatchObject({ header: { title: 'Home Work' } });
        expect(machineReads).toEqual([online.machineId, ref.machineId]);
        expect(io.transferCounts).toEqual({ opened: 0, closed: 0 });
        expect(io.reads).toEqual([]);
    } finally { await account.dispose(); await daemon.dispose(); }
});

it('saves a person\'s own edit in a checkout without asking about each one', () => {
    for (const id of [DESIGN_ACTION_IDS.repoSave, DESIGN_ACTION_IDS.repoCreate] as const) {
        expect(design.manifest.contributes?.actions?.find(action => action.id === id)).toMatchObject({ dangerLevel: 'writesLocal', confirmationWhen: { presentUserUi: false } });
    }
});

it.each([[undefined, [360, 1280]], [[390, 1024], [390, 1024]]] as const)(
    'copies the source Home base widths into the checkout when Work widths are %j', async (breakpoints, expected) => {
        const io = await checkout();
        const source = { serverId: 'source-home', artifactId: 'home-work' };
        const { breakpoints: _breakpoints, ...base } = work;
        const portable = DesignWorkV1Schema.parse({ ...base, roots: [], frames: {}, nodes: {}, assets: [], breakpoints });
        const kit = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
            worktreeEnvironment: { readDotenv: async () => undefined, listDotenv: async () => undefined,
                ...io.transfers, admitCheckout: async () => io.admit() },
            storage: { account: { kv: { async get() { return { value: { breakpoints: [700] } }; } } } } as StorageService,
            actions: { async execute(id: string, value: unknown, options?: ActionExecutionOptions) {
                if (id === 'artifact.get') {
                    expect(options?.artifactBinaryTransfer?.expectedHomeServerId).toBe(source.serverId);
                    return { artifact: { artifactId: source.artifactId, revision: { headerVersion: 1, bodyVersion: 1 },
                        header: { kind: portable.kind, title: 'Source' }, provenance: { projectSourceId: 'source-project' }, body: JSON.stringify(portable) } };
                }
                expect(id).toBe('projects.sources.read');
                expect(value).toEqual({ serverId: source.serverId, sourceId: 'source-project' });
                return { ok: true, source: { id: 'source-project', designBreakpoints: [360, 1280] } };
            } } as ActionsService,
        } });
        const context = { surface: 'plugin', requesterAccount: { accountId: 'requester' } } as const;
        try {
            await kit.invokeAction(DESIGN_ACTION_IDS.repoCreate, { ref, source: { kind: 'artifact', ...source } }, context);
            const opened = DesignRepoReadResultSchema.parse(await kit.invokeAction(DESIGN_ACTION_IDS.repoRead, { ref }, context));
            expect(opened.work.breakpoints).toEqual(expected);
        } finally { await kit.dispose(); }
    },
);

it('returns a checkout acknowledgement for the file that published a Work, with no receipt for a no-op', async () => {
    const io = await checkout();
    const kit = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
        worktreeEnvironment: { readDotenv: async () => undefined, listDotenv: async () => undefined,
            ...io.transfers, admitCheckout: async () => io.admit() },
    } });
    const context = { surface: 'plugin', requesterAccount: { accountId: 'requester' } } as const;
    try {
        const { assets: _assets, ...empty } = work;
        const source = { ...empty, assets: [], frames: {}, nodes: {}, roots: [] };
        const create = await kit.invokeAction(DESIGN_ACTION_IDS.repoCreate, { ref, title: 'Launch', work: source }, context);
        expect(create).toMatchObject({ workspaceFileWrite: { workspaceId: ref.workspaceId, path: ref.path,
            hash: computeSha256HexDigest(await readFile(join(root, ref.path))) } });
        const opened = DesignRepoReadResultSchema.parse(await kit.invokeAction(DESIGN_ACTION_IDS.repoRead, { ref }, context));
        const input = { ref, before: opened.work, work: opened.work, repoSaveBasis: opened.repoSaveBasis };
        const save = await kit.invokeAction(DESIGN_ACTION_IDS.repoSave, { ...input, title: 'Renamed' }, context);
        expect(save).toMatchObject({ workspaceFileWrite: { workspaceId: ref.workspaceId, path: ref.path,
            hash: computeSha256HexDigest(await readFile(join(root, ref.path))) } });
        const after = DesignRepoReadResultSchema.parse(await kit.invokeAction(DESIGN_ACTION_IDS.repoRead, { ref }, context));
        expect(await kit.invokeAction(DESIGN_ACTION_IDS.repoSave, { ...input, repoSaveBasis: after.repoSaveBasis }, context))
            .not.toHaveProperty('workspaceFileWrite');
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.repoSave, input, context)).rejects.toMatchObject({ code: 'version_mismatch' });
        expect(io.transferCounts).toEqual({ opened: 0, closed: 0 });
    } finally { await kit.dispose(); }
});

it('stages independent frame and asset writes concurrently before the atomic manifest publication', async () => {
    const io = await checkout();
    let inFlight = 0;
    let maxConcurrent = 0;
    io.beforeWrite(async path => {
        if (path === ref.path) return;
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        await new Promise(resolve => setTimeout(resolve, 15));
        inFlight -= 1;
    });
    await copyDesignWorkToRepo(io.port, { ref, title: 'Launch', work, media: { assets: [image] } });
    // 3 frames (HTML + CSS each) + 1 image asset = 7 independent staged files before work.json.
    expect(maxConcurrent).toBe(7);
    expect(io.writes.at(-1)).toBe(ref.path);

    const opened = await openDesignRepoWork(io.port, ref);
    const secondImage = createDesignPackageAssetV1('image/png', new Uint8Array(64).fill(99));
    const edited: DesignWorkV1 = {
        ...opened.work,
        assets: [...opened.work.assets, secondImage.assetId],
        frames: Object.fromEntries(Object.entries(opened.work.frames).map(([id, frame]) => [id, {
            ...frame,
            frameRevision: frame.frameRevision + 1,
            stylesheet: `${frame.stylesheet}/* updated */\n`,
            layerTree: {
                ...frame.layerTree,
                nodes: { ...frame.layerTree.nodes, title: { kind: 'text', text: `Updated ${id}` } },
            },
        }])),
    };
    inFlight = 0;
    maxConcurrent = 0;
    await saveDesignRepoWork(io.port, {
        ref,
        repoSaveBasis: opened.repoSaveBasis,
        before: opened.work,
        work: edited,
        media: { assets: [secondImage] },
    });
    // 3 frames (HTML + CSS each) + 1 new asset = 7 independent staged writes before work.json.
    expect(maxConcurrent).toBe(7);
});

it('lists valid and unreadable repository Works together through the public Action', async () => {
    const io = await checkout();
    const address = { workspaceId: ref.workspaceId, machineId: ref.machineId };
    let kit!: Awaited<ReturnType<typeof createPluginTestkit>>;
    kit = await createPluginTestkit({
        manifest: design.manifest,
        module: design,
        services: {
            worktreeEnvironment: {
                readDotenv: async () => undefined,
                listDotenv: async () => undefined,
                ...io.transfers, admitCheckout: async () => io.admit(),
            },
            actions: {
                execute: async (actionId, input) => {
                    if (typeof actionId === 'object' && actionId.localId === DESIGN_ACTION_IDS.repoList) {
                        return kit.invokeAction(DESIGN_ACTION_IDS.repoList, input, { surface: 'plugin' });
                    }
                    throw new Error(`unexpected action: ${JSON.stringify(actionId)}`);
                },
            },
        },
    });
    try {
        const empty = await kit.invokeAction(DESIGN_ACTION_IDS.listRepo, address, { surface: 'cli' });
        expect(DesignRepoListResultSchema.parse(empty)).toEqual({ works: [] });
        expect(Object.keys(empty as Record<string, unknown>)).toEqual(['works']);

        await copyDesignWorkToRepo(io.port, { ref, title: 'Catalog hero', work, media: { assets: [image] } });
        const invalidRef = { ...ref, path: ref.path.replace('/launch/', '/unreadable/') };
        await copyDesignWorkToRepo(io.port, { ref: invalidRef, title: 'Unreadable', work, media: { assets: [image] } });
        const invalidManifest = join(root, invalidRef.path);
        await writeFile(invalidManifest, JSON.stringify({
            ...JSON.parse(await readFile(invalidManifest, 'utf8')), unexpected: true,
        }));
        const populated = await kit.invokeAction(DESIGN_ACTION_IDS.listRepo, address, { surface: 'cli' });
        expect(populated).toEqual({
            works: [{ ref, title: 'Catalog hero' }, { ref: invalidRef, errorCode: 'design_repo_file_invalid' }],
        });
        expect(Object.keys(populated as Record<string, unknown>)).toEqual(['works']);
    } finally {
        await kit.dispose();
    }
});

it.each(['frame', 'layer'] as const)('saves an order-only %s style edit', async target => {
    const { port, writes } = await checkout();
    const file = (await seed(port)).frames.Frame!.file;
    await writeFile(join(root, folder, file), target === 'frame'
        ? '<div data-design-repo-frame="" style="margin:0;margin-top:8px">Hello</div>'
        : '<div data-node-id="box" style="margin:0;margin-top:8px">Hello</div>');
    const before = await openDesignRepoWork(port, ref);
    const apply = (basis: typeof before, operations: Parameters<typeof editDesignWorkLayers>[2]) =>
        editDesignRepoFrame(port, { ref, repoSaveBasis: basis.repoSaveBasis, edit: {
            frameId: 'Frame', expectedFrameRevision: basis.work.frames.Frame!.frameRevision, operations,
        } }, async () => ({ breakpoints: [1200, 360], personalBreakpoints: [] }));
    const style = (margin: string | null) => target === 'frame'
        ? { op: 'set_frame_styles' as const, styles: { margin } }
        : { op: 'set_styles' as const, nodeId: 'box', styles: { margin } };
    writes.length = 0;
    await apply(before, [style('0')]);
    expect(writes).toEqual([]);
    const changed = await apply(before, [style(null), style('0')]);
    expect(writes).toEqual([folder + file]);
    expect(changed.frameRevision).not.toBe(before.work.frames.Frame!.frameRevision);
    expect(await readFile(join(root, folder, file), 'utf8')).toContain('style="margin-top:8px;margin:0"');
});

it.each([
    { label: '20 MiB', size: 20 * 1024 * 1024, title: 'Large media', personalBreakpoints: [] },
    { label: 'metadata-heavy', size: 512 * 1024, personalBreakpoints: [],
        title: 'x'.repeat(Math.floor(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES / 2) - 250_000) },
    { label: 'breakpoint-sensitive', size: 512 * 1024, personalBreakpoints: Array.from({ length: 10_000 }, (_, i) => 10_000 + i),
        title: 'x'.repeat(Math.floor(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES / 2) - 370_000) },
])('transfers a $label repo media asset through the chunked carrier within the public Action envelope limit without reading undemanded assets', async ({ size, title, personalBreakpoints }) => {
    const io = await checkout();
    let checkoutAdmissions = 0;
    const largeBytes = new Uint8Array(size);
    for (let i = 0; i < largeBytes.length; i += 4096) largeBytes[i] = (i >>> 12) & 0xff;
    const largeImage = createDesignPackageAssetV1('image/png', largeBytes);
    const unused = createDesignPackageAssetV1('image/png', new Uint8Array(64 * 1024).fill(9));
    const largeWork = DesignWorkV1Schema.parse({
        ...work,
        assets: [largeImage.assetId, unused.assetId],
        frames: Object.fromEntries(Object.entries(work.frames).map(([id, frame]) => [id, {
            ...frame,
            layerTree: {
                ...frame.layerTree,
                nodes: {
                    ...frame.layerTree.nodes,
                    image: { kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: { alt: 'Hero' }, styles: {}, assetId: largeImage.assetId },
                },
            },
        }])),
    });
    await copyDesignWorkToRepo(io.port, { ref, title, work: largeWork, media: { assets: [largeImage, unused] } });
    const manifest = decodeDesignRepoManifest(await readFile(join(root, ref.path))).value;

    const daemon = await createPluginTestkit({
        manifest: design.manifest,
        module: design,
        services: { worktreeEnvironment: { readDotenv: async () => undefined, listDotenv: async () => undefined,
            admitCheckout: async () => { checkoutAdmissions += 1; return io.admit(); }, ...io.transfers } },
    });
    const publicResponses: JsonValue[] = [];
    const accountScope = { serverId: 'home', accountId: 'designer' };
    const actions: ActionsService = {
        async execute(id, input) {
            if (typeof id === 'object' && id.localId === DESIGN_ACTION_IDS.repoRead) {
                const res = await daemon.invokeAction(DESIGN_ACTION_IDS.repoRead, input, { surface: 'plugin' });
                expect(isExternalActionResultWithinResponseEnvelopeLimitV1(res)).toBe(true);
                return res;
            }
            throw new Error(`Unexpected action ${JSON.stringify(id)}`);
        },
    };
    const storage = { account: { kv: { async get() {
        return personalBreakpoints.length ? { value: { alwaysIncludePersonalBreakpoints: true, breakpoints: personalBreakpoints } } : null;
    } } } } as unknown as import('@happier-dev/plugin-sdk/storage').StorageService;
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
    try {
        io.reads.length = 0;
        const opened = await readRepoDesignEditor(async (id, inputs) => {
            const res = await account.invokeAction(id, inputs, { surface: 'ui', accountScope });
            expect(isExternalActionResultWithinResponseEnvelopeLimitV1(res)).toBe(true);
            if (publicResponses.length === 0) {
                const response = DesignRepoWorkReadResultSchema.parse(res);
                const { media } = response;
                const deferred = media?.assets.find(entry => entry.assetId === largeImage.assetId);
                const transferId = media?.transfer?.id;
                const path = media?.transfer?.paths[largeImage.assetId];
                if (!deferred || !('transfer' in deferred) || !transferId || !path) {
                    throw new Error('Expected admitted repository media transfer.');
                }
                if (personalBreakpoints.length) {
                    const breakpoints = work.breakpoints!;
                    const inline = { assets: [{ assetId: largeImage.assetId, mime: largeImage.mime, base64: Buffer.from(largeBytes).toString('base64') }] };
                    expect(response.breakpointProjection?.personalBreakpoints).toEqual(personalBreakpoints);
                    expect(isExternalActionResultWithinResponseEnvelopeLimitV1({ ...response, media: inline })).toBe(false);
                    expect(isExternalActionResultWithinResponseEnvelopeLimitV1({ ...response, media: inline, breakpoints,
                        breakpointProjection: { breakpoints, personalBreakpoints: [] } })).toBe(true);
                }
                const rangesBeforeRefusal = io.ranges.length;
                await expect(account.invokeAction(DESIGN_ACTION_IDS.read, { ref, assetChunk: {
                    assetId: deferred.assetId, transferId, path, mime: deferred.mime,
                    offset: deferred.transfer.sizeBytes - 1, length: deferred.transfer.chunkBytes + 1,
                    expectedHash: deferred.transfer.sha256,
                } }, { surface: 'ui', accountScope })).rejects.toMatchObject({ code: 'result_too_large' });
                expect(io.ranges).toHaveLength(rangesBeforeRefusal);
            }
            publicResponses.push(res);
            return res;
        }, ref, new AbortController().signal);
        // Initial read + chunk reads all stayed under the 24 MB envelope ceiling.
        expect(publicResponses.length).toBeGreaterThanOrEqual(2);
        const recovered = opened.media?.assets.get(largeImage.assetId)?.bytes;
        expect(recovered?.length).toBe(largeBytes.length);
        expect(Buffer.from(recovered!).equals(Buffer.from(largeBytes))).toBe(true);
        const largePath = folder + manifest.assets[largeImage.assetId]!.file;
        expect(io.reads.flat().filter(path => path === largePath)).toHaveLength(1);
        expect(io.ranges.filter(range => range.path === largePath).reduce((sum, range) => sum + range.size, 0)).toBe(largeBytes.length);
        // Undemanded asset was never read from disk.
        expect(io.reads.flat()).not.toContain(folder + manifest.assets[unused.assetId]!.file);
        // Chunk delivery consumes the originally admitted checkout and asset mapping.
        // Only byte-range reads scale with the number of chunks.
        expect({ checkoutAdmissions, manifestReads: io.reads.flat().filter(path => path === ref.path).length,
            assetRangeReads: io.ranges.filter(range => range.path === largePath).length }).toEqual({
            checkoutAdmissions: 1, manifestReads: 1,
            assetRangeReads: Math.ceil(largeBytes.length / DESIGN_REPO_MEDIA_CHUNK_BYTES),
        });
        await Promise.all(io.transferClosures);
        expect(io.transferCounts).toEqual({ opened: 1, closed: 1 });
    } finally {
        await account.dispose();
        await daemon.dispose();
    }
});

it('keeps the public response within its limit when transfer paths displace inline images', async () => {
    const io = await checkout();
    const prefix = createDesignPackageAssetV1('image/png', new Uint8Array(17 * 1024 * 1024).fill(31));
    const middle = Array.from({ length: 96 }, (_, index) =>
        createDesignPackageAssetV1('image/png', new Uint8Array(512).fill(index)));
    const tiny = createDesignPackageAssetV1('image/png', Uint8Array.of(42));
    const large = createDesignPackageAssetV1('image/png', new Uint8Array(2 * 1024 * 1024).fill(65));
    const assets = [prefix, ...middle, tiny, large];
    const seededWork = DesignWorkV1Schema.parse({ ...work, roots: [], nodes: {}, frames: {},
        assets: assets.map(asset => asset.assetId) });
    await copyDesignWorkToRepo(io.port, { ref, title: 'Launch', work: seededWork, media: { assets } });
    const manifestFile = join(root, ref.path);
    const manifest = decodeDesignRepoManifest(await readFile(manifestFile)).value;
    const { media, mediaTransferPaths, designSystemRef, ...base } = await openDesignRepoWork(io.port, ref, { includeAssets: true });
    const initialMedia = encodeDesignRepoActionMedia({ assets: assets.slice(0, -1), fontFaces: media?.fontFaces });
    // Leave room for one deferred row with the inline prefix nearly full. Opening the transfer
    // adds a path per asset and forces the final fit to recalculate the remaining choices.
    const padding = EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES
        - measureExternalActionResultResponseEnvelopeUtf8BytesV1({ ...base, media: initialMedia }) - 512;
    expect(padding).toBeGreaterThan(0);
    await writeFile(manifestFile, encodeDesignRepoManifest({ ...manifest, title: manifest.title + 'x'.repeat(padding) }));

    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
        worktreeEnvironment: { ...io.transfers, admitCheckout: async () => io.admit(),
            readDotenv: async () => undefined, listDotenv: async () => undefined },
    } });
    try {
        const invoke = async (input: JsonValue) => {
            const result = await daemon.invokeAction(DESIGN_ACTION_IDS.repoRead, input, { surface: 'plugin' });
            const prepared = prepareExternalActionResponseEnvelopeV1({ v: 1, actionId: DESIGN_ACTION_IDS.repoRead,
                requestId: 'repository-media', execution: { ok: true, result } });
            const { execution } = prepared.response;
            if (!execution.ok) throw new Error(execution.errorCode);
            expect(prepared.byteLength).toBeLessThanOrEqual(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
            return execution.result;
        };
        const { media: transported } = DesignRepoReadResultSchema.parse(await invoke({ ref, includeAssets: true }));
        expect(transported?.assets.find(asset => asset.assetId === large.assetId)).toHaveProperty('transfer');
        expect(transported?.assets.find(asset => asset.assetId === tiny.assetId)).toHaveProperty('base64');
        expect(transported?.assets.some(asset => 'transfer' in asset && asset.assetId !== large.assetId)).toBe(true);
        const resolved = await resolveDesignRepoActionMedia(transported!,
            async assetChunk => DesignRepoAssetChunkResultSchema.parse(await invoke({ ref, assetChunk })),
            async assetTransferClose => { await invoke({ ref, assetTransferClose }); });
        expect(resolved.assets.size).toBe(assets.length);
        for (const asset of assets) {
            const recovered = resolved.assets.get(asset.assetId);
            expect(recovered?.mime).toBe(asset.mime);
            expect(computeSha256HexDigest(recovered!.bytes)).toBe(computeSha256HexDigest(asset.bytes));
        }
    } finally { await daemon.dispose(); }
});

it('fills a repository template with an existing large image while its bytes stay in the checkout', async () => {
    const io = await checkout();
    const bytes = new Uint8Array(26 * 1024 * 1024).fill(41);
    const largeImage = createDesignPackageAssetV1('image/png', bytes);
    const frame = work.frames.Frame!;
    const template = DesignWorkV1Schema.parse({ ...work, roots: ['Frame'], nodes: { Frame: work.nodes.Frame },
        assets: [...work.assets, largeImage.assetId], parameters: [{ key: 'hero', kind: 'image', label: 'Hero' }],
        frames: { Frame: { ...frame, layerTree: { ...frame.layerTree, nodes: { ...frame.layerTree.nodes,
            image: { ...frame.layerTree.nodes.image, attributes: { 'data-design-param': 'hero' } },
        } } } },
    });
    await copyDesignWorkToRepo(io.port, { ref, title: 'Source', work: template, media: { assets: [image, largeImage] } });
    const manifestBytes = await readFile(join(root, ref.path));
    const manifest = decodeDesignRepoManifest(manifestBytes).value;
    const largePath = folder + manifest.assets[largeImage.assetId]!.file;
    const { repoSaveBasis } = await openDesignRepoWork(io.port, ref);
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { worktreeEnvironment: { ...io.transfers, admitCheckout: async () => io.admit(), readDotenv: async () => undefined, listDotenv: async () => undefined } } });
    const accountScope = { serverId: 'home', accountId: 'designer' };
    const overBudget: string[] = [];
    const actions: ActionsService = {
        async execute(id, input) {
            if (typeof id !== 'object' || (id.localId !== DESIGN_ACTION_IDS.repoRead && id.localId !== DESIGN_ACTION_IDS.repoSave)) {
                throw new Error(`Unexpected action ${JSON.stringify(id)}`);
            }
            if (!isExternalActionRequestWithinLimit({ v: 1, requestId: 'repo-fill', target: { kind: 'machine', machineId: ref.machineId }, input })) {
                overBudget.push(`${id.localId} request`);
            }
            const result = await daemon.invokeAction(id.localId, input, { surface: 'plugin', accountScope });
            if (!isExternalActionResultWithinResponseEnvelopeLimitV1(result)) overBudget.push(`${id.localId} response`);
            return result;
        },
    };
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions } });
    try {
        const fill = () => account.invokeAction(DESIGN_ACTION_IDS.templateApply, {
            ref, repoSaveBasis, title: 'Filled', rows: [{ values: { hero: { kind: 'asset', assetId: largeImage.assetId, alt: 'Launch' } } }],
        }, { surface: 'ui', accountScope });
        await writeFile(join(root, largePath), new Uint8Array([0]));
        await expect(fill()).rejects.toMatchObject({ code: 'version_mismatch' });
        expect(await readFile(join(root, ref.path))).toEqual(manifestBytes);
        await writeFile(join(root, largePath), bytes);

        io.reads.length = io.writes.length = 0;
        const filled = await fill();
        expect(overBudget).toEqual([]);
        expect(filled).toMatchObject({ works: [{ ref, title: 'Filled', frames: [{ sourceFrameId: 'Frame' }] }] });
        expect(io.ranges).toEqual([]);
        expect(io.reads.flat()).not.toContain(largePath);
        expect(io.writes).not.toContain(largePath);
        const reopened = await openDesignRepoWork(io.port, ref, { includeAssets: false });
        const [filledFrame] = Object.values(reopened.work.frames);
        expect(filledFrame?.layerTree.nodes.image).toMatchObject({ assetId: largeImage.assetId, attributes: { alt: 'Launch' } });
        expect(computeSha256HexDigest(await readFile(join(root, largePath)))).toBe(computeSha256HexDigest(bytes));
        await expect(fill()).rejects.toMatchObject({ code: 'version_mismatch' });
    } finally {
        await account.dispose();
        await daemon.dispose();
    }
});

it('fills a repository Work with a required inherited mode and keeps its tokens linked on reopen', async () => {
    const io = await checkout();
    const tokensPath = join(root, 'tokens.css');
    const linkedCss = (ink: string) => projectDesignTokensCss([
        { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': '#112233' } },
        { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-ink': ink } },
    ]);
    await writeFile(join(root, 'DESIGN.md'), '# Tokens\n');
    await writeFile(tokensPath, linkedCss('#ddeeff'));
    const manifest = await seed(io.port, { ...work,
        parameters: [{ key: 'appearance', kind: 'mode', label: 'Appearance', required: true }] });
    await writeFile(join(root, ref.path), encodeDesignRepoManifest({
        ...manifest, designSystemRef: { kind: 'repo', designMdPath: 'DESIGN.md', tokensCssPath: 'tokens.css' },
    }));

    const accountScope = { serverId: 'home', accountId: 'designer' };
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { worktreeEnvironment: { ...io.transfers, admitCheckout: io.admit, readDotenv: async () => undefined, listDotenv: async () => undefined } } });
    const actions: ActionsService = {
        async execute(id, input) {
            if (typeof id !== 'object' || (id.localId !== DESIGN_ACTION_IDS.repoRead && id.localId !== DESIGN_ACTION_IDS.repoSave)) {
                throw new Error(`Unexpected action ${JSON.stringify(id)}`);
            }
            return daemon.invokeAction(id.localId, input, { surface: 'plugin', accountScope });
        },
    };
    const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
    const invoke = (id: string, input: JsonValue) => account.invokeAction(id, input, { surface: 'ui', accountScope });
    try {
        const opened = DesignRepoWorkReadResultSchema.parse(await invoke(DESIGN_ACTION_IDS.read, { ref, includeAssets: 'scene' }));
        expect(opened.work.themeModes).toEqual([]);
        expect(opened.repoTokenModes?.map(mode => mode.id)).toEqual(['light', 'dark']);
        const fill = { ref, repoSaveBasis: opened.repoSaveBasis, title: 'Filled', frameIds: ['Frame'],
            rows: [{ values: { appearance: 'dark' } }] };
        await expect(invoke(DESIGN_ACTION_IDS.templateApply, fill)).resolves.toMatchObject({
            works: [{ ref, frames: [{ sourceFrameId: 'Frame', modeId: 'dark' }] }],
        });
        expect(decodeDesignRepoManifest(await readFile(join(root, ref.path))).value.themeModes).toEqual([
            { id: 'light', name: 'Light', kind: 'light', tokens: {} },
            { id: 'dark', name: 'Dark', kind: 'dark', tokens: {} },
        ]);

        await writeFile(tokensPath, linkedCss('#abcdef'));
        const reopened = DesignRepoWorkReadResultSchema.parse(await invoke(DESIGN_ACTION_IDS.read, { ref }));
        expect(Object.keys(reopened.work.frames)).toEqual(Object.keys(opened.work.frames));
        const filled = reopened.work.frames.Frame;
        expect(filled).toMatchObject({ modeId: 'dark' });
        expect(reopened.work.parameters).toMatchObject([{ key: 'appearance', defaultModeId: 'dark' }]);
        expect(resolveDesignRenderScene(reopened.work, filled!, reopened.breakpointProjection, reopened.repoTokenModes))
            .toMatchObject({ ok: true, modeId: 'dark', tokens: { '--sc-ink': '#abcdef' } });
        await expect(invoke(DESIGN_ACTION_IDS.templateApply, fill)).rejects.toMatchObject({ code: 'version_mismatch' });
    } finally {
        await account.dispose();
        await daemon.dispose();
    }
});

it('passes the public repository Work read target directly to Screenshot and Checks', async () => {
    const io = await checkout();
    const unused = createDesignPackageAssetV1('image/png', new Uint8Array([19, 20, 21]));
    await copyDesignWorkToRepo(io.port, { ref, title: 'Launch', work: { ...work, assets: [...work.assets, unused.assetId] },
        media: { assets: [image, unused] } });
    const manifest = decodeDesignRepoManifest(await readFile(join(root, ref.path))).value;
    const accountScope = { serverId: 'home', accountId: 'designer' };
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { worktreeEnvironment: { ...io.transfers, admitCheckout: io.admit, readDotenv: async () => undefined, listDotenv: async () => undefined } } });
    const actions: ActionsService = {
        async execute(id, input) {
            if (typeof id !== 'object' || id.localId !== DESIGN_ACTION_IDS.repoRead) throw new Error('Expected the checkout read Action');
            return daemon.invokeAction(id.localId, input, { surface: 'plugin', accountScope });
        },
    };
    const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
    try {
        const opened = await account.invokeAction(DESIGN_ACTION_IDS.read, { ref, renderTarget: { frameId: 'Frame' } }, { surface: 'ui', accountScope });
        expect(opened).toMatchObject({ renderTarget: { ref, frameId: 'Frame', frameRevision: expect.any(Number),
            viewportId: expect.any(String), modeId: expect.any(String), repoSaveBasis: { files: expect.any(Object) } } });
        expect(opened).not.toHaveProperty('media');
        const { renderTarget } = opened as { renderTarget: JsonValue };
        const effects: DesignRenderEffects = {
            requesterAccountId: 'designer', signal: new AbortController().signal,
            async reverse() { throw new Error('Repository scenes use the daemon renderer'); },
            async open() { throw new Error('Repository scenes use the checkout'); },
            openRepo: (repoRef, repoSaveBasis) => openDesignRepoWork(io.port, repoRef, {
                repoSaveBasis, includeAssets: 'scene', requireSceneBasis: true,
            }),
            async render([scene]) {
                if (scene && 'rasterExpression' in scene) {
                    expect(scene.rasterExpression).toContain('Launch');
                    return { ok: true, observations: [{ kind: 'screenshot', pngBase64: 'capture' }] };
                }
                expect(scene?.html).toContain('Launch');
                return { ok: true, observations: [{ kind: 'lint/geometry', nodes: [] }] };
            },
            async persist() {
                return { artifactRef: { serverId: 'home', artifactId: 'captured', revision: { headerVersion: 1, bodyVersion: 1 } },
                    digest: 'a'.repeat(64), byteSize: 67, mime: 'image/png' };
            },
        };
        await expect(runDesignRenderAction(DESIGN_ACTION_IDS.screenshot, renderTarget, effects)).resolves.toMatchObject({ placement: 'daemon', frameId: 'Frame' });
        await expect(runDesignRenderAction(DESIGN_ACTION_IDS.lint, renderTarget, effects)).resolves.toMatchObject({ placement: 'daemon', issues: expect.any(Array) });
        const invoke = (input: JsonValue) => account.invokeAction(DESIGN_ACTION_IDS.read, input, { surface: 'ui', accountScope });
        const target = { ref, renderTarget: { frameId: 'Frame' } };
        const light = await invoke({ ref, includeAssets: false }) as { repoSaveBasis: JsonValue };
        const { repoSaveBasis } = renderTarget as { repoSaveBasis: JsonValue };
        await expect(invoke({ ...target, includeAssets: true, repoSaveBasis })).resolves.toMatchObject({
            media: { assets: expect.arrayContaining([expect.objectContaining({ assetId: unused.assetId })]) },
        });
        await writeFile(join(root, folder + manifest.assets[image.assetId]!.file), new Uint8Array([54, 55, 56]));
        for (const includeAssets of [false, 'scene', true] as const) {
            await expect.soft(invoke({ ...target, includeAssets, repoSaveBasis: light.repoSaveBasis }))
                .rejects.toMatchObject({ code: 'design_invalid_edit' });
            await expect(invoke({ ...target, includeAssets, repoSaveBasis }))
                .rejects.toMatchObject({ code: 'version_mismatch' });
        }
    } finally {
        await account.dispose();
        await daemon.dispose();
    }
});

it.each(['can reset a placed picture after saving a checkout draft copy', 'refuses a checkout draft copy missing its Reset picture'] as const)('%s', async scenario => {
    const { port, admit, transfers, reads } = await checkout();
    const original = createDesignPackageAssetV1('image/png', new Uint8Array([19, 20, 21]));
    const placed = placeDesignBlock({
        id: 'hero', revision: 1, title: 'Hero',
        parameters: [{ key: 'photo', kind: 'image', label: 'Photo', required: false }],
        layerTree: { roots: ['photo'], nodes: {
            photo: { kind: 'element', namespace: 'html', tag: 'img', children: [],
                attributes: { 'data-design-param': 'photo' }, styles: {}, assetId: original.assetId },
        } },
    }, 'library', id => 'placed-' + id);
    const frame = work.frames.Frame!;
    const placedId = placed.layerTree.roots[0]!;
    const node = placed.layerTree.nodes[placedId]!;
    if (node.kind !== 'element') throw new Error('Expected the placed picture');
    const template: DesignWorkV1 = { ...work, assets: [original.assetId, image.assetId], parameters: placed.parameters,
        frames: { ...work.frames, Frame: { ...frame, layerTree: { ...placed.layerTree,
            nodes: { [placedId]: { ...node, assetId: image.assetId } },
        } } },
    };
    if (scenario === 'refuses a checkout draft copy missing its Reset picture') {
        const create = vi.fn(async () => ({ artifactId: 'draft-copy' }));
        const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
            actions: { async execute(id) {
                if (id !== 'artifact.create') throw new Error(`Unexpected Home Action ${JSON.stringify(id)}`);
                return create();
            } } as ActionsService,
        } });
        try {
            await expect(account.invokeAction(DESIGN_ACTION_IDS.copyToAccount, {
                ref, title: 'Recovered', draft: template, media: encodeDesignRepoActionMedia({ assets: [image] }),
            }, { surface: 'ui', accountScope: { serverId: 'home', accountId: 'designer' } }))
                .rejects.toMatchObject({ code: 'design_invalid_snapshot' });
            expect(create).not.toHaveBeenCalled();
        } finally {
            await account.dispose();
        }
        return;
    }
    const unused = createDesignPackageAssetV1('image/png', new Uint8Array([33, 34, 35]));
    await copyDesignWorkToRepo(port, { ref, title: 'Source', work: { ...template, assets: [...template.assets, unused.assetId] },
        media: { assets: [original, image, unused] } });
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { worktreeEnvironment: { admitCheckout: () => admit(), ...transfers, readDotenv: async () => undefined, listDotenv: async () => undefined } } });
    const readEditableScene = async (displayed: typeof image) => {
        // Another frame still uses the former picture after this placement changes.
        const demanded = [...new Set([displayed.assetId, image.assetId, original.assetId])].sort();
        const manifest = decodeDesignRepoManifest(await readFile(join(root, ref.path))).value;
        const expectedFiles = [
            ...Object.values(manifest.frames).flatMap(entry => [folder + entry.file, ...(entry.stylesheetFile ? [folder + entry.stylesheetFile] : [])]),
            ...demanded.map(id => folder + manifest.assets[id]!.file),
        ].sort();
        reads.length = 0;
        const scene = DesignRepoReadResultSchema.parse(await daemon.invokeAction(
            DESIGN_ACTION_IDS.repoRead, { ref, includeAssets: 'scene' }, { surface: 'plugin' },
        ));
        expect.soft(reads.map(batch => batch.slice().sort())).toEqual([[ref.path], expectedFiles]);
        expect(scene.media?.assets.map(asset => asset.assetId).sort()).toEqual(demanded);
        return scene;
    };
    try {
        const initial = await readEditableScene(image);
        const replacement = createDesignPackageAssetV1('image/png', new Uint8Array([45, 46, 47]));
        const currentFrame = initial.work.frames.Frame!;
        const withAsset = { ...initial.work, assets: [...initial.work.assets, replacement.assetId] };
        const revised = editDesignWorkLayers(withAsset, 'Frame', [{ op: 'set_asset', nodeId: placedId, assetId: replacement.assetId }],
            currentFrame.frameRevision + 1).work;
        await daemon.invokeAction(DESIGN_ACTION_IDS.repoSave, { ref, before: initial.work, work: revised,
            repoSaveBasis: initial.repoSaveBasis, media: encodeDesignRepoActionMedia({ assets: [replacement] }) }, { surface: 'plugin' });
        await readEditableScene(replacement);
    } finally {
        await daemon.dispose();
    }
    const opened = await openDesignRepoWork(port, ref, { includeAssets: 'scene' });
    const copy = prepareDesignRepoDraftCopy({ title: 'Rescued', draft: opened.work, media: opened.media });
    const saved = decodeDesignPackageV1(encodeDesignPackageV1({
        snapshot: designWorkDocument(copy).snapshot, assets: [...(copy.media?.assets.values() ?? [])],
    }));
    const reopened = DesignWorkV1Schema.parse(JSON.parse(saved.snapshot));
    const reset = planDesignPlacementParameterReset(reopened, 'Frame', placedId, placed.parameters[0]!.key);
    const restored = editDesignWorkLayers(reopened, 'Frame', reset.operations, reopened.frames.Frame!.frameRevision + 1).work;
    expect(restored.frames.Frame!.layerTree.nodes[placedId]).toMatchObject({ assetId: original.assetId });
    expect(saved.assets.get(original.assetId)?.bytes).toEqual(original.bytes);
});

it('saves a large recovered draft through the public Action and Artifact binary upload', async () => {
    const { port, admit, transfers } = await checkout();
    const bytes = new Uint8Array(26 * 1024 * 1024).fill(41);
    const asset = createDesignPackageAssetV1('image/png', bytes);
    const draft = {
        ...work, assets: [asset.assetId],
        frames: Object.fromEntries(Object.entries(work.frames).map(([id, frame]) => [id, {
            ...frame, layerTree: { ...frame.layerTree, nodes: {
                ...frame.layerTree.nodes, image: { ...frame.layerTree.nodes.image, assetId: asset.assetId },
            } },
        }])),
    };
    const draftWork = DesignWorkV1Schema.parse(draft);
    await copyDesignWorkToRepo(port, { ref, title: 'Source', work: draftWork, media: { assets: [asset] } });
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { worktreeEnvironment: { admitCheckout: () => admit(), ...transfers, readDotenv: async () => undefined, listDotenv: async () => undefined } } });
    let uploaded: Uint8Array | undefined;
    const actions = {
        async execute(id: string | { localId: string }, input: JsonValue, options?: ActionExecutionOptions) {
            if (typeof id === 'object' && id.localId === DESIGN_ACTION_IDS.repoRead) {
                return daemon.invokeAction(DESIGN_ACTION_IDS.repoRead, input, { surface: 'plugin' });
            }
            if (id === 'artifact.create' && input && typeof input === 'object' && 'uploadHandle' in input
                && typeof input.uploadHandle === 'string' && 'artifactId' in input && typeof input.artifactId === 'string') {
                uploaded = options?.artifactBinaryTransfer?.consume?.({ artifactId: input.artifactId, uploadHandle: input.uploadHandle })?.bytes;
                return { artifactId: input.artifactId };
            }
            throw new Error(`Unexpected action ${JSON.stringify(id)}`);
        },
    } as ActionsService;
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions } });
    try {
        const digest = computeSha256HexDigest(bytes);
        const manifest = decodeDesignRepoManifest(await readFile(join(root, ref.path))).value;
        const path = folder + manifest.assets[asset.assetId]!.file;
        const transfer = await (await admit()).openReadTransfer({ paths: [path] });
        const input = { ref, title: 'Recovered', draft: draftWork, media: { assets: [{ assetId: asset.assetId, mime: asset.mime,
            transfer: { kind: 'repo_asset_chunks', sizeBytes: bytes.length, sha256: digest, chunkBytes: DESIGN_REPO_MEDIA_CHUNK_BYTES },
        }], transfer: { id: transfer.id, paths: { [asset.assetId]: path } } } } as const;
        expect(isExternalActionRequestWithinLimit({ v: 1, requestId: 'draft-copy', target: { kind: 'account' }, input })).toBe(true);
        await expect(account.invokeAction(DESIGN_ACTION_IDS.copyToAccount, input, { surface: 'ui',
            accountScope: { serverId: 'home', accountId: 'designer' } })).resolves.toMatchObject({ ref: { serverId: 'home' } });
        expect(uploaded).toBeDefined();
        const saved = decodeDesignPackageV1(uploaded!);
        expect(computeSha256HexDigest(saved.assets.get(asset.assetId)!.bytes)).toBe(digest);
        expect(JSON.parse(saved.snapshot).assets).toEqual([asset.assetId]);
    } finally {
        await account.dispose();
        await daemon.dispose();
    }
});

it('copies a large Artifact into the admitted checkout without carrying asset bytes in the Action relay', async () => {
    const { port } = await checkout();
    const bytes = new Uint8Array(26 * 1024 * 1024).fill(41);
    const asset = createDesignPackageAssetV1('image/png', bytes);
    const artifactRef = { serverId: 'home', artifactId: 'source' };
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const workWithLargeAsset = DesignWorkV1Schema.parse({ ...work, assets: [...work.assets, asset.assetId] });
    const body = encodeDesignPackageV1({ snapshot: JSON.stringify(workWithLargeAsset), assets: [image, asset] });
    const artifactActions = { async execute(id: string, value: JsonValue, options?: ActionExecutionOptions) {
        if (id !== 'artifact.get') throw new Error(`Unexpected action ${JSON.stringify(id)}`);
        expect(value).toMatchObject({ artifactId: artifactRef.artifactId });
        expect(options?.artifactBinaryTransfer?.expectedHomeServerId).toBe('home');
        options?.artifactBinaryTransfer?.opened?.(artifactRef.artifactId, body);
        return { artifact: { artifactId: artifactRef.artifactId, revision,
            header: { kind: work.kind, title: 'Source' }, body: { mime: DESIGN_PACKAGE_MIME_V1 } } };
    } } as ActionsService;
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design,
        services: { actions: artifactActions, worktreeEnvironment: {
            admitCheckout: async input => {
                expect(input).toEqual({ workspaceId: ref.workspaceId, machineId: ref.machineId, access: 'write' });
                return port;
            }, readDotenv: async () => undefined, listDotenv: async () => undefined,
        } } });
    const actions: ActionsService = {
        async execute(id, input) {
            if (typeof id !== 'object') throw new Error('Artifact content must be opened on the admitted Machine');
            const target = { kind: 'machine', machineId: ref.machineId } as const;
            expect(isExternalActionRequestWithinLimit({ v: 1, requestId: 'repo-copy', target, input })).toBe(true);
            return daemon.invokeAction(id.localId, input, { surface: 'plugin', requesterAccount: { accountId: 'designer' } });
        },
    };
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions } });
    try {
        await expect(account.invokeAction(DESIGN_ACTION_IDS.copyToRepo, { ref: artifactRef, target: ref }, { surface: 'cli',
            accountScope: { serverId: 'home', accountId: 'designer' } })).resolves.toMatchObject({ ref });
        const manifest = decodeDesignRepoManifest(await readFile(join(root, ref.path))).value;
        const written = await readFile(join(root, folder, manifest.assets[asset.assetId]!.file));
        expect(computeSha256HexDigest(written)).toBe(computeSha256HexDigest(bytes));
    } finally {
        await account.dispose();
        await daemon.dispose();
    }
});

it.each(['before a layer edit', 'at a layer edit publication', 'at a token save publication', 'before saving a restored draft'] as const)(
    'refuses a linked system change %s while leaving the checkout Work unchanged',
    async timing => {
        const io = await checkout();
        await writeFile(join(root, 'DESIGN.md'), '# System');
        const css = join(root, 'tokens.css');
        const tokenCss = (color: string) => projectDesignTokensCss([
            { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': color } },
        ]);
        await writeFile(css, tokenCss('blue'));
        await copyDesignWorkToRepo(io.port, { ref, title: 'Linked modes', work: { ...work, themeModes: [] }, media: { assets: [image] } });
        const manifest = { ...decodeDesignRepoManifest(await readFile(join(root, ref.path))).value,
            designSystemRef: { kind: 'repo', designMdPath: 'DESIGN.md', tokensCssPath: 'tokens.css' } as const };
        await writeFile(join(root, ref.path), encodeDesignRepoManifest(manifest));
        const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
            worktreeEnvironment: { readDotenv: async () => undefined, listDotenv: async () => undefined,
                ...io.transfers, admitCheckout: async () => io.admit() },
        } });
        const storage = { account: { kv: { async get() { return null; } } } } as import('@happier-dev/plugin-sdk/storage').StorageService;
        const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { storage, actions: {
            async execute(target, input) {
                if (typeof target === 'object' && (target.localId === DESIGN_ACTION_IDS.repoRead || target.localId === DESIGN_ACTION_IDS.repoSave)) {
                    return daemon.invokeAction(target.localId, input, { surface: 'plugin' });
                }
                throw new Error('Unexpected Action');
            },
        } } });
        try {
            const invoke = (id: string, input: JsonValue) => account.invokeAction(id, input, {
                surface: 'cli', accountScope: { serverId: 'home', accountId: 'designer' },
            });
            const opened = DesignRepoWorkReadResultSchema.parse(await invoke(DESIGN_ACTION_IDS.read, { ref }));
            const manifestPath = join(root, ref.path);
            const framePath = join(root, folder + manifest.frames.Frame!.file);
            const oldManifest = await readFile(manifestPath);
            const oldFrame = await readFile(framePath);
            const outsideEdit = () => timing === 'at a token save publication'
                ? writeFile(join(root, 'DESIGN.md'), '# Updated by the other person')
                : writeFile(css, tokenCss('green'));
            if (timing === 'before a layer edit' || timing === 'before saving a restored draft') await outsideEdit();
            else io.beforeWrite(async path => { if (path === ref.path) await outsideEdit(); });

            const basis = { ref, repoSaveBasis: opened.repoSaveBasis };
            const save = timing === 'before saving a restored draft'
                ? invoke(DESIGN_ACTION_IDS.restore, { ...basis, draft: { ...opened.work,
                    themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': 'red' } }],
                } })
                : timing === 'at a token save publication'
                ? invoke(DESIGN_ACTION_IDS.setTokens, { ...basis, modeId: 'light', tokens: { '--sc-new': '48px' } })
                : invoke(DESIGN_ACTION_IDS.edit, { ...basis, mutationId: 'new-token', frameId: 'Frame',
                    expectedFrameRevision: opened.work.frames.Frame!.frameRevision, operations: [
                        { op: 'set_styles', nodeId: 'image', styles: { width: '48px' } },
                        { op: 'make_token', nodeId: 'image', modeId: 'light', token: '--sc-new', value: '48px' },
                    ] });
            await expect(save).rejects.toMatchObject({ code: 'version_mismatch' });
            expect(await readFile(manifestPath)).toEqual(oldManifest);
            expect(await readFile(framePath)).toEqual(oldFrame);
            const reopened = DesignRepoWorkReadResultSchema.parse(await invoke(DESIGN_ACTION_IDS.read, { ref }));
            expect(reopened.work).toEqual(opened.work);
            if (timing === 'before saving a restored draft') {
                await expect(invoke(DESIGN_ACTION_IDS.restore, { ...basis, draft: edit(opened.work, 'Edited headline') }))
                    .resolves.toMatchObject({ work: { frames: { Frame: { layerTree: { nodes: { title: { text: 'Edited headline' } } } } } } });
                expect(await readFile(framePath, 'utf8')).toContain('Edited headline');
                expect(await readFile(css, 'utf8')).toBe(tokenCss('green'));
            }
        } finally {
            await account.dispose();
            await daemon.dispose();
        }
    },
);

it('unifies linked repo CSS Light/Dark theme modes across tokens/read, resolveDesignRenderScene, and tokens/set when local themeModes are empty', async () => {
    const io = await checkout();
    await writeFile(join(root, 'DESIGN.md'), '# Tokens\n');
    await writeFile(join(root, 'tokens.css'), projectDesignTokensCss([
        { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': '#112233' } },
        { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-ink': '#ddeeff' } },
    ]));
    await copyDesignWorkToRepo(io.port, { ref, title: 'Linked modes', work: { ...work, themeModes: [] }, media: { assets: [image] } });
    const manifest = decodeDesignRepoManifest(await readFile(join(root, ref.path))).value;
    await writeFile(join(root, ref.path), encodeDesignRepoManifest({
        ...manifest,
        designSystemRef: { kind: 'repo', designMdPath: 'DESIGN.md', tokensCssPath: 'tokens.css' },
    }));

    const daemon = await createPluginTestkit({
        manifest: design.manifest,
        module: design,
        services: { worktreeEnvironment: { readDotenv: async () => undefined, listDotenv: async () => undefined, ...io.transfers, admitCheckout: async () => io.admit() } },
    });
    const accountScope = { serverId: 'home', accountId: 'designer' };
    const actions: ActionsService = {
        async execute(id, input) {
            if (typeof id === 'object' && (id.localId === DESIGN_ACTION_IDS.repoRead || id.localId === DESIGN_ACTION_IDS.repoSave)) {
                return daemon.invokeAction(id.localId, input, { surface: 'plugin' });
            }
            if (id === 'artifact.get') return { artifact: { artifactId: 'template', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 },
                header: { kind: 'design_work.v1', title: 'Template' }, body: JSON.stringify(template) } };
            throw new Error(`Unexpected action ${JSON.stringify(id)}`);
        },
    };
    const template = DesignWorkV1Schema.parse({ ...work, roots: ['Frame'], nodes: { Frame: work.nodes.Frame }, assets: [],
        themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': '#ff0000', '--sc-card': '#eeeeee' } }],
        frames: { Frame: { ...work.frames.Frame, layerTree: { roots: ['card'], nodes: { card: { kind: 'element', namespace: 'html', tag: 'div',
            attributes: {}, styles: { color: 'var(--sc-ink)', background: 'var(--sc-card)' }, children: [] } } } } } });
    const storage = { account: { kv: { async get() { return null; } } } } as import('@happier-dev/plugin-sdk/storage').StorageService;
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
    try {
        const readTokens = await account.invokeAction(DESIGN_ACTION_IDS.tokens, { ref }, { surface: 'cli', accountScope }) as {
            modes: Array<{ id: string; tokens: Record<string, string> }>;
        };
        expect(readTokens.modes.map(m => m.id)).toEqual(['light', 'dark']);

        const opened = await readRepoDesignEditor((id, inputs) => account.invokeAction(id, inputs,
            { surface: 'ui', accountScope }), ref, new AbortController().signal);
        const frame = opened.work.frames.Frame!;
        const darkScene = resolveDesignRenderScene(opened.work, {
            frameId: 'Frame', frameRevision: frame.frameRevision, modeId: 'dark',
        }, opened.breakpointProjection, opened.repoTokenModes);
        expect(darkScene.ok).toBe(true);
        if (darkScene.ok) {
            expect(darkScene.tokens?.['--sc-ink']).toBe('#ddeeff');
        }

        // The first token in a linked Design adds its own modes empty, so Light and Dark still inherit.
        await account.invokeAction(DESIGN_ACTION_IDS.edit, {
            ref, repoSaveBasis: opened.repoSaveBasis, mutationId: 'first-token', frameId: 'Frame',
            expectedFrameRevision: frame.frameRevision, operations: [
                { op: 'set_styles', nodeId: 'image', styles: { width: '48px' } },
                { op: 'make_token', nodeId: 'image', modeId: 'dark', token: '--sc-photo-width', value: '48px' },
            ],
        }, { surface: 'cli', accountScope });
        expect(decodeDesignRepoManifest(await readFile(join(root, ref.path))).value.themeModes.map(mode => [mode.id, mode.tokens]))
            .toEqual([['light', {}], ['dark', { '--sc-photo-width': '48px' }]]);
        const afterFirst = await account.invokeAction(DESIGN_ACTION_IDS.read, { ref }, { surface: 'cli', accountScope }) as {
            repoSaveBasis: typeof opened.repoSaveBasis; work: DesignWorkV1 };
        // A linked name stays taken, and an inserted template adds only the names this Design lacks.
        await expect(account.invokeAction(DESIGN_ACTION_IDS.edit, {
            ref, repoSaveBasis: afterFirst.repoSaveBasis, mutationId: 'taken', frameId: 'Frame',
            expectedFrameRevision: afterFirst.work.frames.Frame!.frameRevision, operations: [
                { op: 'set_styles', nodeId: 'image', styles: { color: '#123123' } },
                { op: 'make_token', nodeId: 'image', modeId: 'dark', token: '--sc-ink', value: '#123123' },
            ],
        }, { surface: 'cli', accountScope })).rejects.toMatchObject({ code: 'design_invalid_edit' });
        await account.invokeAction(DESIGN_ACTION_IDS.frame, { ref, repoSaveBasis: afterFirst.repoSaveBasis,
            fromWork: { ref: { serverId: 'home', artifactId: 'template' } } }, { surface: 'cli', accountScope });
        expect(decodeDesignRepoManifest(await readFile(join(root, ref.path))).value.themeModes.map(mode => [mode.id, mode.tokens]))
            .toEqual([['light', { '--sc-card': '#eeeeee' }], ['dark', { '--sc-photo-width': '48px', '--sc-card': '#eeeeee' }]]);
        const inserted = await account.invokeAction(DESIGN_ACTION_IDS.read, { ref }, { surface: 'cli', accountScope }) as typeof afterFirst;

        await account.invokeAction(DESIGN_ACTION_IDS.setTokens, {
            ref,
            repoSaveBasis: inserted.repoSaveBasis,
            modeId: 'dark',
            tokens: { '--sc-ink': '#ffffff' },
        }, { surface: 'cli', accountScope });

        const reopened = await readRepoDesignEditor((id, inputs) => account.invokeAction(id, inputs,
            { surface: 'ui', accountScope }), ref, new AbortController().signal);
        const updatedDark = resolveDesignRenderScene(reopened.work, {
            frameId: 'Frame', frameRevision: reopened.work.frames.Frame!.frameRevision, modeId: 'dark',
        }, reopened.breakpointProjection, reopened.repoTokenModes);
        expect(updatedDark.ok).toBe(true);
        if (updatedDark.ok) {
            expect(updatedDark.tokens?.['--sc-ink']).toBe('#ffffff');
        }

        // The linked system changes later. Only the token set above stays the Design's own.
        await writeFile(join(root, 'tokens.css'), projectDesignTokensCss([
            { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': '#445566', '--sc-line': '#aaaaaa' } },
            { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-ink': '#000000', '--sc-line': '#bbbbbb' } },
        ]));
        const later = await account.invokeAction(DESIGN_ACTION_IDS.tokens, { ref }, { surface: 'cli', accountScope }) as typeof readTokens;
        expect(later.modes.map(mode => [mode.id, mode.tokens])).toEqual([
            ['light', { '--sc-ink': '#445566', '--sc-line': '#aaaaaa', '--sc-card': '#eeeeee' }],
            ['dark', { '--sc-ink': '#ffffff', '--sc-line': '#bbbbbb' }],
        ]);
    } finally {
        await account.dispose();
        await daemon.dispose();
    }
});


it.each(['Studio success', 'Studio failure', 'Account export'] as const)('settles %s at its media close boundary', async mode => {
    const io = await checkout();
    const largeImage = createDesignPackageAssetV1('image/png', new Uint8Array(20 * 1024 * 1024).fill(28));
    const withLargeImage = DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(work).replaceAll(image.assetId, largeImage.assetId)));
    await copyDesignWorkToRepo(io.port, { ref, title: 'Launch', work: withLargeImage, media: { assets: [largeImage] } });
    const closeStarted = Promise.withResolvers<void>();
    const releaseClose = Promise.withResolvers<void>();
    const closeFinished = Promise.withResolvers<void>();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
        worktreeEnvironment: { readDotenv: async () => undefined, listDotenv: async () => undefined,
            ...io.transfers, admitCheckout: async () => io.admit() },
    } });
    const accountScope = { accountId: 'requester', serverId: 'home' };
    // Hold the Action transport's close response, preserving the real Action and transfer owners.
    const actions = { async execute(target: string | { localId: string }, input: JsonValue) {
        if (typeof target === 'string') throw new Error('Unexpected Action');
        const closing = input !== null && typeof input === 'object' && !Array.isArray(input)
            && typeof input.assetTransferClose === 'string';
        if (closing) { closeStarted.resolve(); await releaseClose.promise; }
        try {
            if (closing && mode === 'Studio failure') throw new Error('Transport close failed');
            return await daemon.invokeAction(target.localId, input,
                { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } });
        } finally { if (closing) closeFinished.resolve(); }
    } } as ActionsService;
    const storage = { account: { kv: { async get() { return null; } } } } as import('@happier-dev/plugin-sdk/storage').StorageService;
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
    let completed = false;
    const result = mode === 'Account export'
        ? account.invokeAction(DESIGN_ACTION_IDS.exportCode, { ref, frameId: 'Frame', format: 'html-css' }, { surface: 'cli', accountScope })
        : readRepoDesignEditor((id, inputs) => account.invokeAction(id, inputs,
            { surface: 'ui', accountScope }), ref, new AbortController().signal);
    const completedResult = result.then(value => { completed = true; return value; });
    try {
        await closeStarted.promise;
        // Observe the next event-loop turn with the network response still held, without a time budget.
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(completed).toBe(mode !== 'Account export');
    } finally {
        releaseClose.resolve();
        await closeFinished.promise;
        const opened = await completedResult;
        await new Promise<void>(resolve => setImmediate(resolve));
        if (mode === 'Studio failure') expect(warning).toHaveBeenCalledWith('Repository media transfer cleanup failed');
        if (mode !== 'Account export') expect(opened).toMatchObject({ title: 'Launch' });
        warning.mockRestore();
        await account.dispose();
        await daemon.dispose();
    }
});

it('refuses an empty asset transfer close without reading the repository', async () => {
    const io = await checkout();
    await seed(io.port);
    io.reads.length = 0;
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
        worktreeEnvironment: { readDotenv: async () => undefined, listDotenv: async () => undefined,
            ...io.transfers, admitCheckout: async () => io.admit() },
    } });
    try {
        await expect(daemon.invokeAction(DESIGN_ACTION_IDS.repoRead, { ref, assetTransferClose: '' },
            { surface: 'plugin', requesterAccount: { accountId: 'requester' } })).rejects.toBeInstanceOf(PluginError);
        expect(io.reads).toEqual([]);
        expect(io.transferCounts).toEqual({ opened: 0, closed: 0 });
    } finally { await daemon.dispose(); }
});

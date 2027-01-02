import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { computeSha256HexDigest, definePlugin, type JsonValue } from '@happier-dev/plugin-sdk';
import { decodeBase64, encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { PROJECT_SOURCE_READ_ACTION_ID_V1, type ActionsService, type ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1 } from '@happier-dev/plugin-sdk/resources';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';

import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '../../../../../apps/cli/src/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { openLocalWorktreeCheckout } from '../../../../../apps/cli/src/rpc/handlers/fileSystem/worktreeCheckout';
import { createArtifactPublicLinkActionsV1 } from '../../../../protocol/src/actions/executor/artifactPublicLinkActions.js';
import { createActionExecuteFailureError } from '../../../../protocol/src/actions/actionExecutionResult.js';
import { readDesignPreviewFrozenV1 } from '../../../../protocol/src/artifacts/artifactKindV1.js';
import { StorePublishedAsV1Schema, type StorePublishedAsV1 } from '../../../../protocol/src/registries/registryCopyLineageSchemasV1.js';
import { refreshFrozenCloudDesign, sealFrozenCloudDesign } from '../../../../protocol/src/sharing/cloudDesignPreviewRefresh.js';
import { CloudDesignPreviewPublicationV1Schema, type CloudDesignPreviewPublicationV1 } from '../../../../protocol/src/sharing/storedContentPublicShareV1.js';
import { createWorktreeReadTransferHost } from '../../../../../apps/cli/src/transfers/worktreeReadTransfer';
import { TransferSessionStore } from '../../../../transfers/src/node/transferSessionStore.js';
import { configuration } from '../../../../../apps/cli/src/configuration';
import { createDesignPackageAssetV1, decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { decodeDesignRepoManifest } from '../artifacts/designRepoFormat.js';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { stampDesignBlockProvenance } from '../artifacts/designBlocks.js';
import { freezePublishedDesignSystemV1 } from '../artifacts/publishedDesignContentV1.js';
import { projectDesignLibraryPlacements } from '../ui/editor/designLibraryPlacements.js';
import { listDesignArtifacts } from '../ui/designArtifactReads.js';
import { DEFAULT_DESIGN_BREAKPOINTS } from '../artifacts/designSystemV1.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import * as design from '../manifest.js';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './designActionIds.js';
import { designAccountStorageAccess, designActions } from './designActions.js';
import { designExportActions } from './designExportActions.js';
import { designPreviewActions } from './designPreviewActions.js';
import { designPreviewSources } from './designPreviewSources.js';
import { readRepoDesignEditor } from '../ui/repoDesignEditor.js';
import { DesignRepoPagesResultSchema, DesignRepoWorkReadResultSchema, encodeDesignRepoActionMedia } from './designRepoContracts.js';

const plugin = definePlugin({ id: DESIGN_PLUGIN_ID, version: '0.0.0',
    hostAccess: { required: [designAccountStorageAccess] }, actions: { ...designActions, ...designPreviewActions, ...designExportActions },
    accountCollections: { [designPreviewSources.id]: designPreviewSources },
});

const accountScope = { serverId: 'home', accountId: 'requester' };
const ref = { serverId: accountScope.serverId, artifactId: 'draft' };
const expectedRevision = { headerVersion: 2, bodyVersion: 4 };
const previewRevision = { headerVersion: 1, bodyVersion: 1 };
const repoRef = { kind: 'repo' as const, workspaceId: 'private-checkout', machineId: 'private-machine',
    path: '.happier/designs/private-work/work.json' };
const repoSaveBasis = { manifestHash: 'a'.repeat(64), files: {} };
const sourceHeader = { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Checkout' };
const previewListing = { indexUrl: 'https://preview.example.test/', listingId: 'published-preview' };
const workListing = { indexUrl: 'https://work.example.test/', listingId: 'published-work' };
const sourceFiling = { projectKey: 'private-project', projectSourceId: 'private-source' };
const image = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));
const unusedImage = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 72));
const font = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50, 1));
const unusedFont = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50, 2));
const fontFaces = [{ family: 'Review Sans', assetId: font.assetId }, { family: 'Sans', assetId: unusedFont.assetId }];

type RepoTransport = (id: string, value: JsonValue) => Promise<JsonValue>;
async function setup({ packaged = false, denied = false, access = 'owner', repo = false, repoTransport, refreshCloud, onArtifactRead, readStoreVersion, sourcePublishedAs }: {
    packaged?: boolean; denied?: boolean; access?: string; repo?: boolean; repoTransport?: RepoTransport;
    refreshCloud?: (input: JsonValue) => Promise<JsonValue>;
    onArtifactRead?: (artifactId: string) => Promise<void> | undefined;
    readStoreVersion?: (version: string) => string;
    sourcePublishedAs?: StorePublishedAsV1;
} = {}) {
    const snapshot = JSON.stringify(DesignWorkV1Schema.parse({
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'], nodes: { frame: { kind: 'frame', title: 'Review', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, stylesheet: '', styles: { 'font-family': 'var(--sc-review-font)' },
            layerTree: packaged ? { roots: ['image'], nodes: { image: {
                kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: { alt: 'Product' }, styles: {}, assetId: image.assetId,
            } } } : { roots: [], nodes: {} } } },
        viewports: [], themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: {
            '--sc-review-font': 'var(--sc-body-font)', '--sc-body-font': 'Review Sans, sans-serif', '--sc-unused-font': 'Sans',
        } }],
        designSystem: { serverId: 'private-home', artifactId: 'private-system', bodyVersion: 1 },
        assets: packaged ? [image.assetId, unusedImage.assetId, font.assetId, unusedFont.assetId] : [],
    }));
    const bytes = packaged ? encodeDesignPackageV1({ snapshot, assets: [image, unusedImage, font, unusedFont], fontFaces }) : undefined;
    let workRevision = expectedRevision;
    let workTitle = 'Review';
    let workHeader: typeof sourceHeader & { reviewQuestion?: string; publishedAs?: StorePublishedAsV1 } = {
        ...sourceHeader, ...(sourcePublishedAs ? { publishedAs: sourcePublishedAs } : {}),
    };
    const associations = new Map<string, import('@happier-dev/plugin-sdk').JsonValue>();
    const created = new Map<string, { header: Record<string, unknown>; body: string | Uint8Array; revision: typeof previewRevision; provenance?: { projectKey: string; projectSourceId?: string } }>();
    // Artifact persistence and binary transfer are the system boundary. The manifest and account Action are real.
    let remoteState = repoSaveBasis;
    let currentFrameRevision = 1;
    let offline = false;
    let artifactListCalls = 0;
    let artifactHeadersRead = 0;
    let collectionGetCalls = 0;
    let collectionQueryCalls = 0;
    const actions = {
        async execute(id: string | { localId: string }, value: JsonValue, options?: ActionExecutionOptions) {
            if (typeof id !== 'string') {
                if (!repo) throw new Error('Unexpected contributed Action');
                expect(options).toMatchObject({ machineId: repoRef.machineId, machineAvailability: 'current' });
                if (offline) throw new PluginError({ code: 'source_unavailable' });
                expect(value).toMatchObject({ ref: repoRef });
                if (repoTransport) return repoTransport(id.localId, value);
                if (id.localId === DESIGN_ACTION_IDS.repoSave) {
                    if (JSON.stringify(value).includes(repoSaveBasis.manifestHash)) throw new PluginError({ code: 'version_mismatch' });
                    currentFrameRevision += 100;
                    return { repoSaveBasis: remoteState, frameRevisions: { frame: currentFrameRevision },
                        ...('edit' in Object(value) ? { frameRevision: currentFrameRevision, result: { inverse: [] } } : {}) };
                }
                if (id.localId !== DESIGN_ACTION_IDS.repoRead) throw new Error('Unexpected contributed Action');
                const { designSystem: _designSystem, ...scene } = DesignWorkV1Schema.parse(JSON.parse(snapshot));
                const opened = { ref: repoRef, title: workTitle, diagnostics: [], repoSaveBasis: remoteState,
                    work: { ...scene, frames: { frame: { ...scene.frames.frame!, frameRevision: currentFrameRevision } } } };
                if (value !== null && typeof value === 'object' && 'workReadPreferences' in value) {
                    return { ...opened, header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: workTitle },
                        breakpoints: [...DEFAULT_DESIGN_BREAKPOINTS] };
                }
                return opened;
            }
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source: { designBreakpoints: [1200, 360] } };
            // The nested host Action crosses the Cloud transport boundary.
            if (id === 'artifact.public_link.update' && refreshCloud) return refreshCloud(value);
            if (id === 'artifact.list') {
                artifactListCalls += 1;
                const request = ArtifactActionInputSchemasV1['artifact.list'].parse(value);
                const items = [...created.entries()].map(([artifactId, item], index) => ({
                    artifactId, header: item.header, headerVersion: item.revision.headerVersion,
                    ownerAccountId: accountScope.accountId, access: 'owner', publicAudience: 'none',
                    seq: index + 1, createdAt: index + 1, updatedAt: index + 1,
                }));
                const selectedIds = request.artifactIds && new Set(request.artifactIds);
                const visible = selectedIds
                    ? items.filter(item => selectedIds.has(item.artifactId))
                    : items.filter(item => item.header.kind === request.kind);
                const page = request.artifactIds ? visible : request.cursor ? visible.slice(1) : visible.slice(0, 1);
                artifactHeadersRead += page.length;
                return ArtifactActionOutputSchemasV1['artifact.list'].parse({
                    items: page, ...(!request.artifactIds && !request.cursor ? { nextCursor: 'next' } : {}),
                });
            }
            if (id === 'registries.items.read') {
                const { kind, version } = value as { kind: string; version: string };
                expect(value).toEqual({ kind, sourceId: 'community', itemId: 'review', version });
                expect(['4', '5']).toContain(version);
                const contentBase64 = readStoreVersion?.(version) ?? (() => {
                    const preview = [...created.values()].find(item => item.header.kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1);
                    if (!preview || typeof preview.body === 'string') throw new Error('Missing published package');
                    const before = decodeDesignPackageV1(preview.body);
                    const body = version === '4' ? preview.body : encodeDesignPackageV1({ ...before, assets: [...before.assets.values()],
                        snapshot: JSON.stringify({ ...JSON.parse(before.snapshot), nodes: { frame: { kind: 'frame', title: 'Version five', children: [] } } }),
                    });
                    return encodeBase64(body);
                })();
                return { item: { summary: { sourceId: 'community', itemId: 'review', kind,
                    title: 'Review', version }, payload: { kind, version, contentBase64, ...(kind === 'designSystem' ? { state: 'published' } : {}) },
                    fetchedAt: 1 } };
            }
            if (id === 'artifact.get') {
                const { artifactId } = ArtifactActionInputSchemasV1[id].parse(value);
                const pending = onArtifactRead?.(artifactId);
                if (pending) await pending;
                const preview = created.get(artifactId);
                if (preview) {
                    if (typeof preview.body !== 'string') options?.artifactBinaryTransfer?.opened?.(artifactId, preview.body);
                    return { artifact: { ...preview, artifactId, access: 'owner',
                        body: typeof preview.body === 'string' ? preview.body : { mime: DESIGN_PACKAGE_MIME_V1 } } };
                }
                if (artifactId !== ref.artifactId || denied) throw new PluginError({ code: 'artifact_not_found' });
                const nextSnapshot = JSON.stringify({ ...JSON.parse(snapshot), nodes: { frame: { kind: 'frame', title: workTitle, children: [] } } });
                if (bytes) options?.artifactBinaryTransfer?.opened?.(artifactId, encodeDesignPackageV1({
                    snapshot: nextSnapshot, assets: [image, unusedImage, font, unusedFont], fontFaces,
                }));
                return { artifact: { artifactId, access, header: workHeader, provenance: sourceFiling, revision: workRevision,
                    body: bytes ? { mime: DESIGN_PACKAGE_MIME_V1 } : nextSnapshot } };
            }
            if (id === 'artifact.create' || id === 'artifact.update') {
                const input = id === 'artifact.create'
                    ? ArtifactActionInputSchemasV1['artifact.create'].parse(value) : ArtifactActionInputSchemasV1['artifact.update'].parse(value);
                const artifactId = input.artifactId ?? 'preview';
                const current = created.get(artifactId);
                const expected = 'expectedRevision' in input ? input.expectedRevision : undefined;
                if (id === 'artifact.update') expect(expected).toEqual(current?.revision);
                const transfer = 'uploadHandle' in input
                    ? options?.artifactBinaryTransfer?.consume?.({ artifactId, uploadHandle: input.uploadHandle, expectedRevision: expected })
                    : undefined;
                const body = 'body' in input ? input.body : transfer?.bytes;
                if (body === undefined || (transfer && transfer.mime !== DESIGN_PACKAGE_MIME_V1)) throw new Error('Artifact content unavailable');
                const revision = current ? { headerVersion: current.revision.headerVersion + 1, bodyVersion: current.revision.bodyVersion + 1 } : previewRevision;
                // A save that names no Project keeps the one the document has.
                const { projectKey, projectSourceId } = input.filing === undefined ? current?.provenance ?? {} : input.filing ?? {};
                created.set(artifactId, { header: input.header, body, revision,
                    ...(projectKey ? { provenance: { projectKey, ...(projectSourceId ? { projectSourceId } : {}) } } : {}) });
                return { artifactId, revision };
            }
            throw new Error(`Unexpected Artifact Action ${id}`);
        },
    } as ActionsService;
    const storage = { account: { kv: { async get() { return null; } }, collection: () => ({
        async get(id: string) {
            collectionGetCalls += 1;
            return associations.has(id) ? { revision: 1, value: associations.get(id) } : null;
        },
        async query(request: { order: 'asc' | 'desc'; limit?: number; cursor?: string }) {
            collectionQueryCalls += 1;
            const entries = [...associations.values()].map(value => ({ revision: 1, value }));
            if (request.order === 'desc') entries.reverse();
            const offset = request.cursor ? Number(request.cursor) : 0;
            const limit = request.limit ?? entries.length;
            const slice = entries.slice(offset, offset + limit);
            const nextOffset = offset + slice.length;
            return { rows: slice, ...(nextOffset < entries.length ? { nextCursor: String(nextOffset) } : {}) };
        },
        async put(value: { id: string; workArtifactId: string }) { associations.set(value.id, value); return { revision: 1 }; },
    }) } } as unknown as import('@happier-dev/plugin-sdk/storage').StorageService;
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { actions, storage } });
    return { kit, actions, created, associations, snapshot,
        counts: () => ({ artifactListCalls, artifactHeadersRead, collectionGetCalls, collectionQueryCalls }),
        setSourceQuestion(reviewQuestion: string) { workHeader = { ...workHeader, reviewQuestion }; },
        recordPreviewListing(artifactId: string) {
            // Publish records the listing with a header-only update.
            const copy = created.get(artifactId)!;
            const listed = { ...copy, header: { ...copy.header, publishedAs: previewListing },
                revision: { ...copy.revision, headerVersion: copy.revision.headerVersion + 1 } };
            created.set(artifactId, listed);
            return listed;
        },
        resetCounts() { artifactListCalls = 0; artifactHeadersRead = 0; collectionGetCalls = 0; collectionQueryCalls = 0; },
        goOffline() { offline = true; }, allowRepoSave() {
        remoteState = { manifestHash: 'b'.repeat(64), files: {} };
    }, nextVersion() {
        workTitle = 'Latest review';
        workRevision = { ...expectedRevision, bodyVersion: expectedRevision.bodyVersion + 1 };
    } };
}

it('opens an existing Work and lists its preview when their Artifact headers carry review details', async () => {
    const { kit, created, associations, snapshot } = await setup();
    try {
        const reviewQuestion = 'Which of these photos would you print?';
        const workHeader = { ...sourceHeader, reviewQuestion };
        const previewId = 'photo-review';
        const previewHeader = { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, title: 'Private photo review',
            reviewQuestion, sharerName: 'Nora Photographer' };
        created.set(ref.artifactId, { header: workHeader, body: snapshot, revision: expectedRevision });
        created.set(previewId, { header: previewHeader, body: snapshot, revision: previewRevision });
        associations.set(previewId, { id: previewId, workArtifactId: ref.artifactId });
        const caller = { accountScope, surface: 'ui' } as const;

        await expect(kit.invokeAction(DESIGN_ACTION_IDS.read, { ref }, caller)).resolves.toMatchObject({
            artifactId: ref.artifactId, header: workHeader, revision: expectedRevision, work: { roots: ['frame'] },
        });
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewList, { ref }, caller)).resolves.toEqual({
            previews: [{ artifactId: previewId, frozenAt: 2 }],
        });
    } finally { await kit.dispose(); }
});

it('keeps the photo delivery on an untouched refresh and switches to embedded on the same preview', async () => {
    const { kit, created } = await setup({ packaged: true });
    const caller = { accountScope, surface: 'ui' } as const;
    const publish = (input: JsonValue) => kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, input, caller);
    await publish({ ref, expectedRevision });
    const [existingId, embedded] = [...created.entries()][0]!;
    expect(embedded.header).toHaveProperty('unsplashPhotoDelivery', 'embedded');

    const existingPreviewRef = { serverId: accountScope.serverId, artifactId: existingId };
    await publish({ existingPreviewRef, unsplashPhotoDelivery: 'linked_unsplash' });
    expect(created.get(existingId)?.header).toHaveProperty('unsplashPhotoDelivery', 'linked_unsplash');
    expect(created.size).toBe(1);
    expect(decodeDesignPackageV1(created.get(existingId)!.body as Uint8Array).assets.has(image.assetId)).toBe(true);

    await expect(publish({ existingPreviewRef })).resolves.toMatchObject({ ref: existingPreviewRef });
    expect(created.get(existingId)?.header).toHaveProperty('unsplashPhotoDelivery', 'linked_unsplash');

    await expect(publish({ existingPreviewRef, unsplashPhotoDelivery: 'embedded' })).resolves.toMatchObject({ ref: existingPreviewRef });
    expect(created.get(existingId)?.header).toHaveProperty('unsplashPhotoDelivery', 'embedded');
    expect(created.size).toBe(1);
});

it('freezes the next Work version for a different Account to adopt while keeping the link snapshot', async () => {
    const { kit, created, associations, nextVersion, setSourceQuestion } = await setup({ packaged: true });
    setSourceQuestion('A question kept with the Design');
    const caller = { accountScope, surface: 'ui' } as const;
    await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller);
    const [existingId, before] = [...created.entries()][0]!;
    if (typeof before.body === 'string') throw new Error('Expected the packaged link preview');
    const originalLinkBytes = before.body.slice();

    const first = await kit.invokeAction(DESIGN_ACTION_IDS.previewFreeze, { ref }, caller);
    expect(first).toEqual({ name: 'Checkout', version: '4', contentBase64: encodeBase64(originalLinkBytes) });
    expect(first).toHaveProperty('contentBase64', encodeBase64(originalLinkBytes));
    nextVersion();
    const latest = await kit.invokeAction(DESIGN_ACTION_IDS.previewFreeze, { ref }, caller);
    expect(latest).toHaveProperty('version', '5');
    if (!latest || typeof latest !== 'object' || !('contentBase64' in latest) || typeof latest.contentBase64 !== 'string') {
        throw new Error('Expected the frozen Store bytes');
    }
    const { contentBase64 } = latest;
    expect([...created.keys()]).toEqual([existingId]);
    expect([...associations.keys()]).toEqual([existingId]);
    expect(created.get(existingId)?.body).toEqual(originalLinkBytes);

    const reader = await setup({ denied: true, readStoreVersion: version => {
        expect(version).toBe('5');
        return contentBase64;
    } });
    const source = { sourceId: 'community', itemId: 'review', version: '5' };
    const readerCaller = { accountScope: { serverId: accountScope.serverId, accountId: 'new-reader' }, surface: 'ui' } as const;
    const copy = await reader.kit.invokeAction(DESIGN_ACTION_IDS.storeAdopt, { kind: 'designTemplate', source }, readerCaller);
    const artifact = [...reader.created.values()][0]!;
    if (!copy || typeof copy !== 'object' || !('artifactId' in copy) || typeof copy.artifactId !== 'string') {
        throw new Error('Expected the adopted Design');
    }
    await expect(reader.kit.invokeAction(DESIGN_ACTION_IDS.read, {
        ref: { serverId: accountScope.serverId, artifactId: copy.artifactId },
    }, readerCaller)).resolves.toMatchObject({ work: { nodes: { frame: { title: 'Latest review' } } } });
    expect(artifact.header).toMatchObject({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, storeLineage: { source } });
    expect(artifact.header).not.toHaveProperty('reviewQuestion');
    expect(artifact.header).not.toHaveProperty('sharerName');
    expect(artifact.body).toEqual(decodeBase64(contentBase64));
    if (typeof artifact.body === 'string') throw new Error('Expected the adopted package');
    expect(JSON.parse(decodeDesignPackageV1(artifact.body).snapshot)).toMatchObject({
        nodes: { frame: { title: 'Latest review' } },
    });
});

it('does not carry the source question when another Account duplicates a Design', async () => {
    const { kit, created, setSourceQuestion } = await setup({ access: 'view' });
    setSourceQuestion('A question kept with the Design');
    try {
        await kit.invokeAction(DESIGN_ACTION_IDS.duplicate, { ref, destination: 'personal', title: 'My copy' },
            { accountScope, surface: 'ui' });
        const [copy] = created.values();
        expect(copy?.header).toEqual({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'My copy' });
    } finally { await kit.dispose(); }
});

it('freezes a checkout Work at its save basis without creating a Home preview', async () => {
    const { kit, created, associations } = await setup({ repo: true });
    const caller = { accountScope, surface: 'ui' } as const;
    await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewFreeze, { ref: repoRef, repoSaveBasis }, caller))
        .resolves.toMatchObject({ name: 'Review', version: '1', contentBase64: expect.any(String) });
    expect(created.size).toBe(0);
    expect(associations.size).toBe(0);
});

it('adopts an exact published Design package as editable Work with private lineage', async () => {
    const { kit, created } = await setup({ packaged: true });
    const caller = { accountScope, surface: 'ui' } as const;
    await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller);
    const source = { sourceId: 'community', itemId: 'review', version: '4' };
    const result = await kit.invokeAction(DESIGN_ACTION_IDS.storeAdopt, { kind: 'designTemplate', source }, caller);
    const copy = [...created.values()].find(item => item.header.kind === DESIGN_WORK_ARTIFACT_KIND_V1);
    expect(result).toHaveProperty('artifactId');
    expect(copy?.header).toMatchObject({ title: 'Review', storeLineage: { source } });
    expect(copy?.body).toBeInstanceOf(Uint8Array);
    expect(decodeDesignPackageV1(copy!.body as Uint8Array).assets.has(image.assetId)).toBe(true);
});

it('replaces a Store copy at its reviewed revision and leaves it intact after a stale retry', async () => {
    const { kit, created } = await setup({ packaged: true });
    const caller = { accountScope, surface: 'ui' } as const;
    await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller);
    const source = { sourceId: 'community', itemId: 'review', version: '4' };
    const copy = await kit.invokeAction(DESIGN_ACTION_IDS.storeAdopt, { kind: 'designTemplate', source }, caller);
    if (!copy || typeof copy !== 'object' || !('artifactId' in copy) || typeof copy.artifactId !== 'string') {
        throw new Error('Expected the adopted Design');
    }
    const { artifactId } = copy;
    const before = created.get(artifactId)!;
    const updated = { ...source, version: '5' };
    const replacement = { ref: { serverId: accountScope.serverId, artifactId }, expectedRevision: before.revision,
        store: { kind: 'designTemplate', source: updated } };
    await kit.invokeAction(DESIGN_ACTION_IDS.restore, replacement, caller);
    const saved = created.get(artifactId)!;
    expect(saved.header).toMatchObject({ title: 'Review', storeLineage: { source: updated } });
    expect(JSON.parse(decodeDesignPackageV1(saved.body as Uint8Array).snapshot)).toMatchObject({ nodes: { frame: { title: 'Version five' } } });
    expect(saved.revision.bodyVersion).toBe(before.revision.bodyVersion + 1);
    expect(created.size).toBe(2);
    await expect(kit.invokeAction(DESIGN_ACTION_IDS.restore, replacement, caller)).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(created.get(artifactId)).toBe(saved);
});

it.each(['retained', 'reintroduced'] as const)('offers a refresh when Store replacement changes a %s block', async placement => {
    const block = {
        id: 'hero', title: 'Hero', revision: 2,
        layerTree: { roots: ['hero'], nodes: { hero: {
            kind: 'element' as const, namespace: 'html' as const, tag: 'section', children: [],
            attributes: { title: 'Publisher' }, styles: {},
        } } },
    };
    const unchanged = { ...block, id: 'footer', title: 'Footer', revision: 1 };
    const system = {
        v: 1 as const, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', tokenModes: [],
        provenance: [], specimens: [], assets: [], blocks: [block, unchanged],
    };
    const { kit, created, snapshot } = await setup({
        readStoreVersion: () => encodeBase64(freezePublishedDesignSystemV1(system, undefined)),
    });
    onTestFinished(() => kit.dispose());
    const caller = { accountScope, surface: 'ui' } as const;
    const source = { sourceId: 'community', itemId: 'review', version: '4' };
    const { artifactId } = await kit.invokeAction(DESIGN_ACTION_IDS.storeAdopt, { kind: 'designSystem', source }, caller) as { artifactId: string };
    const adopted = created.get(artifactId)!;
    const adoptedBody = typeof adopted.body === 'string' ? adopted.body : decodeDesignPackageV1(adopted.body).snapshot;
    expect.soft(JSON.parse(adoptedBody).blocks[0].revision).toBe(1);
    const localTree = { ...block.layerTree, nodes: { hero: {
        ...block.layerTree.nodes.hero, attributes: { title: 'Local' },
    } } };
    const revision = placement === 'retained' ? adopted.revision : { ...adopted.revision, bodyVersion: 3 };
    created.set(artifactId, { ...adopted, revision, body: JSON.stringify({ ...system,
        blocks: [...(placement === 'retained' ? [{ ...block, layerTree: localTree }] : []), { ...unchanged, revision: 3 }],
    }) });
    const work = DesignWorkV1Schema.parse(JSON.parse(snapshot));
    const localPlacement = stampDesignBlockProvenance(localTree, { systemId: artifactId, blockId: block.id, revision: 2 });
    const placed = { ...work, frames: { frame: { ...work.frames.frame!, layerTree: localPlacement } } };
    await kit.invokeAction(DESIGN_ACTION_IDS.restore, {
        ref: { serverId: accountScope.serverId, artifactId }, expectedRevision: revision,
        store: { kind: 'designSystem', source: { ...source, version: '5' } },
    }, caller);
    const saved = created.get(artifactId)!;
    const savedSystem = JSON.parse(saved.body as string) as typeof system;
    const libraries = new Map([[artifactId, { bodyVersion: saved.revision.bodyVersion, blocks: savedSystem.blocks }]]);
    expect(projectDesignLibraryPlacements(placed, libraries).behind).toMatchObject([{ blockId: 'hero', latest: placement === 'retained' ? 3 : 4 }]);
    expect(savedSystem.blocks[0]?.layerTree).toEqual(block.layerTree);
    expect(savedSystem.blocks[1]?.revision).toBe(3);
});

it('preserves repo conflicts and routes an edit from its own admitted read', async () => {
    const { kit, allowRepoSave, goOffline } = await setup({ repo: true, denied: true });
    const invoke = (id: string, input: import('@happier-dev/plugin-sdk').JsonValue) =>
        kit.invokeAction(id, input, { accountScope, surface: 'agent' });
    const edit = { ref: repoRef, mutationId: 'edit-1', frameId: 'frame', expectedFrameRevision: 1,
        operations: [{ op: 'set_frame_styles', styles: { width: '320px' } }] };
    try {
        await expect(invoke(DESIGN_ACTION_IDS.read, { ref: repoRef })).resolves.toMatchObject({ ref: repoRef, repoSaveBasis });
        await expect(invoke(DESIGN_ACTION_IDS.edit, { ...edit, repoSaveBasis })).rejects.toMatchObject({ code: 'version_mismatch' });
        allowRepoSave();
        const read = await invoke(DESIGN_ACTION_IDS.read, { ref: repoRef }) as { repoSaveBasis: typeof repoSaveBasis };
        await expect(invoke(DESIGN_ACTION_IDS.edit, { ...edit, repoSaveBasis: read.repoSaveBasis })).resolves.toMatchObject({
            repoSaveBasis: read.repoSaveBasis, frameRevision: 101, result: { inverse: expect.any(Array) },
        });
        goOffline();
        await expect(invoke(DESIGN_ACTION_IDS.read, { ref: repoRef })).rejects.toMatchObject({ code: 'source_unavailable' });
    } finally { await kit.dispose(); }
});

it('publishes the admitted checkout into the requester’s Preview and keeps its provenance private', async () => {
    const { kit, created, associations } = await setup({ repo: true, denied: true });
    try {
        const result = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref: repoRef, repoSaveBasis, sharerName: 'Nora' }, { accountScope, surface: 'ui' });
        const [[previewId, opened]] = [...created.entries()];
        expect(result).toMatchObject({ ref: { serverId: accountScope.serverId, artifactId: previewId },
            frozen: { at: opened.header.frozenAt } });
        expect(associations.get(previewId)).toEqual({ id: previewId, repo: repoRef });
        expect(opened.header).toEqual({ kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, title: 'Review', sharerName: 'Nora',
            unsplashPhotoDelivery: 'embedded', frozenAt: expect.any(Number) });
        for (const value of [repoRef.path, repoRef.workspaceId, repoRef.machineId]) {
            expect(JSON.stringify(opened)).not.toContain(value);
        }
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, {
            existingPreviewRef: { serverId: accountScope.serverId, artifactId: previewId },
        }, { accountScope, surface: 'ui' })).resolves.toEqual(result);
    } finally { await kit.dispose(); }
});

it('preserves the caller’s draft as an independent Account copy when the checkout disappears', async () => {
    const { kit, created, goOffline } = await setup({ repo: true, denied: true });
    const context = { accountScope, surface: 'ui' } as const;
    try {
        const opened = await kit.invokeAction(DESIGN_ACTION_IDS.read, { ref: repoRef }, context) as { work: unknown };
        const draft = DesignWorkV1Schema.parse(opened.work);
        draft.nodes.frame!.title = 'Unsaved headline';
        goOffline();
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.copyToAccount, { ref: repoRef }, context))
            .rejects.toMatchObject({ code: 'source_unavailable' });
        const copied = await kit.invokeAction(DESIGN_ACTION_IDS.copyToAccount, { ref: repoRef, draft, title: 'Recovered copy' }, context);
        const [[artifactId, artifact]] = [...created.entries()];
        expect(copied).toMatchObject({ ref: { serverId: accountScope.serverId, artifactId } });
        expect(artifact.header).toEqual({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Recovered copy' });
        expect(JSON.parse(String(artifact.body))).toMatchObject({ roots: ['frame'], nodes: { frame: { title: 'Unsaved headline' } } });
    } finally { await kit.dispose(); }
});

it('recovers available draft media after checkout loss and refuses a missing bound asset', async () => {
    const { kit, created, goOffline } = await setup({ repo: true, packaged: true, denied: true });
    const context = { accountScope, surface: 'ui' } as const;
    try {
        const opened = DesignRepoWorkReadResultSchema.parse(await kit.invokeAction(DESIGN_ACTION_IDS.read, { ref: repoRef }, context));
        const draft = opened.work;
        goOffline();
        const input = { ref: repoRef, draft, title: 'Recovered copy' };
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.copyToAccount, { ...input,
            media: encodeDesignRepoActionMedia({ assets: [font, unusedFont], fontFaces }),
        }, context)).rejects.toMatchObject({ code: 'design_invalid_snapshot' });
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.copyToAccount, { ...input,
            media: encodeDesignRepoActionMedia({ assets: [image, unusedFont], fontFaces }),
        }, context)).rejects.toMatchObject({ code: 'design_invalid_snapshot' });
        expect(created.size).toBe(0);
        await kit.invokeAction(DESIGN_ACTION_IDS.copyToAccount, { ...input,
            media: encodeDesignRepoActionMedia({ assets: [image, font, unusedFont], fontFaces }),
        }, context);
        const [saved] = [...created.values()];
        if (!saved || typeof saved.body === 'string') throw new Error('Expected the recovered Design package');
        const contents = decodeDesignPackageV1(saved.body);
        expect(Array.from(contents.assets.keys())).toEqual([image.assetId, font.assetId, unusedFont.assetId]);
        expect(JSON.parse(contents.snapshot).assets).toEqual([image.assetId, font.assetId, unusedFont.assetId]);
        expect(contents.fontFaces).toEqual(fontFaces);
    } finally { await kit.dispose(); }
});

it('materializes linked repoTokenModes into frozen previews, Home copies, and offline recovery copies', async () => {
    const repoTokenModes = [
        { id: 'light', name: 'Light', kind: 'light' as const, tokens: { '--sc-ink': '#123456', '--sc-repo-font': 'Review Sans, sans-serif' } },
        { id: 'dark', name: 'Dark', kind: 'dark' as const, tokens: { '--sc-ink': '#abcdef' } },
    ];
    const repoWork = DesignWorkV1Schema.parse({
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'], nodes: { frame: { kind: 'frame', title: 'Repo Tokens', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, stylesheet: '', styles: { color: 'var(--sc-ink)', 'font-family': 'var(--sc-repo-font)' },
            layerTree: { roots: ['image'], nodes: { image: {
                kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: { alt: 'Product' }, styles: {}, assetId: image.assetId,
            } } } } },
        viewports: [], themeModes: [],
        assets: [image.assetId, font.assetId, unusedFont.assetId],
    });
    const { kit, created, goOffline } = await setup({
        repo: true, denied: true,
        repoTransport: async (localId) => {
            if (localId !== DESIGN_ACTION_IDS.repoRead) throw new Error(`Unexpected repo action ${localId}`);
            return {
                ref: repoRef, title: 'Repo Tokens', diagnostics: [], repoSaveBasis, repoTokenModes, work: repoWork,
                media: encodeDesignRepoActionMedia({ assets: [image, font, unusedFont], fontFaces }),
            };
        },
    });
    const context = { accountScope, surface: 'ui' } as const;
    try {
        // 1. Frozen preview materializes repoTokenModes and retains font referenced via var(--sc-repo-font)
        const published = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref: repoRef, repoSaveBasis }, context) as { ref: { artifactId: string } };
        const previewArtifact = created.get(published.ref.artifactId);
        if (!previewArtifact || typeof previewArtifact.body === 'string') throw new Error('Expected packaged preview');
        const previewPkg = decodeDesignPackageV1(previewArtifact.body);
        const previewScene = JSON.parse(previewPkg.snapshot);
        expect(previewScene.themeModes).toEqual([
            { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': '#123456', '--sc-repo-font': 'Review Sans, sans-serif' } },
            { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-ink': '#abcdef', '--sc-repo-font': 'Review Sans, sans-serif' } },
        ]);
        expect(previewPkg.assets.has(font.assetId)).toBe(true);
        expect(previewPkg.assets.has(unusedFont.assetId)).toBe(false);
        expect(previewPkg.snapshot).not.toContain(repoRef.path);

        // 2. Normal copyToAccount materializes repoTokenModes
        const copied = await kit.invokeAction(DESIGN_ACTION_IDS.copyToAccount, { ref: repoRef }, context) as { ref: { artifactId: string } };
        const copyArtifact = created.get(copied.ref.artifactId);
        if (!copyArtifact || typeof copyArtifact.body === 'string') throw new Error('Expected packaged Home copy');
        const copyScene = JSON.parse(decodeDesignPackageV1(copyArtifact.body).snapshot);
        expect(copyScene.themeModes).toEqual([
            { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': '#123456', '--sc-repo-font': 'Review Sans, sans-serif' } },
            { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-ink': '#abcdef', '--sc-repo-font': 'Review Sans, sans-serif' } },
        ]);

        // 3. Offline recovery draft copy materializes repoTokenModes without checkout access
        goOffline();
        const recovered = await kit.invokeAction(DESIGN_ACTION_IDS.copyToAccount, {
            ref: repoRef, title: 'Recovered Tokens', draft: repoWork, repoTokenModes,
            media: encodeDesignRepoActionMedia({ assets: [image, font, unusedFont], fontFaces }),
        }, context) as { ref: { artifactId: string } };
        const recoveredArtifact = created.get(recovered.ref.artifactId);
        if (!recoveredArtifact || typeof recoveredArtifact.body === 'string') throw new Error('Expected packaged recovery copy');
        const recoveredScene = JSON.parse(decodeDesignPackageV1(recoveredArtifact.body).snapshot);
        expect(recoveredScene.themeModes).toEqual([
            { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': '#123456', '--sc-repo-font': 'Review Sans, sans-serif' } },
            { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-ink': '#abcdef', '--sc-repo-font': 'Review Sans, sans-serif' } },
        ]);
    } finally { await kit.dispose(); }
});

it('round-trips an independent Account Work with its media and saves an agent edit from its own checkout read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-design-copy-'));
    const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
    const transfers = createWorktreeReadTransferHost(store);
    const admissionContext = { surface: 'agent', authority: 'account_automation', serverId: accountScope.serverId,
        machineAdmission: { actorAccountId: accountScope.accountId, custodianAccountId: 'installed-owner', machineId: repoRef.machineId,
            installationId: 'installation', role: 'use', encryptionMode: 'plain' } } as const;
    const readPaths: string[] = [];
    try {
        let daemon: Awaited<ReturnType<typeof createPluginTestkit>> | undefined;
        const { kit, actions, created, snapshot } = await setup({ packaged: true, repo: true,
            repoTransport: (id, value) => daemon!.invokeAction(id, value, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } }),
        });
        try {
            daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
                actions,
                worktreeEnvironment: {
                    readDotenv: async () => undefined, listDotenv: async () => undefined,
                    readTransfer: input => transfers.read(admissionContext, input),
                    closeTransfer: input => transfers.close(admissionContext, input),
                    async admitCheckout({ workspaceId, machineId }) {
                        if (workspaceId === repoRef.workspaceId && machineId === repoRef.machineId) {
                            return transfers.open({ context: admissionContext, signal: new AbortController().signal,
                                retainCleanup: cleanup => onTestFinished(() => cleanup.dispose()),
                                async open(signal) {
                                    const disk = await openLocalWorktreeCheckout({
                                        rootPath: root, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY, signal,
                                    });
                                    return disk && {
                                        ...disk,
                                        readFiles(paths: readonly string[]) {
                                            readPaths.push(...paths);
                                            return disk.readFiles(paths);
                                        },
                                    };
                                },
                            });
                        }
                        throw new Error('Copy request targeted another checkout');
                    },
                },
            } });
            const context = { accountScope, surface: 'cli' } as const;
            await expect(kit.invokeAction(DESIGN_ACTION_IDS.copyToRepo, { ref, target: repoRef }, context))
                .resolves.toMatchObject({ ref: repoRef, repoSaveBasis: { manifestHash: expect.any(String) } });
            await expect(kit.invokeAction(DESIGN_ACTION_IDS.copyToRepo, { ref, target: repoRef }, context))
                .rejects.toMatchObject({ code: 'design_repo_folder_taken', message: 'This folder already has a design. Choose another name.' });
            const result = await kit.invokeAction(DESIGN_ACTION_IDS.copyToAccount, { ref: repoRef }, context);
            const [[artifactId, artifact]] = [...created.entries()];
            expect(result).toMatchObject({ ref: { artifactId, serverId: accountScope.serverId } });
            expect(artifact.header).toEqual({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: sourceHeader.title });
            const content = decodeDesignPackageV1(artifact.body as Uint8Array);
            const original = DesignWorkV1Schema.parse(JSON.parse(snapshot));
            const restored = DesignWorkV1Schema.parse(JSON.parse(content.snapshot));
            expect(restored).toMatchObject({ roots: original.roots, nodes: original.nodes,
                frames: { frame: { layerTree: original.frames.frame!.layerTree, styles: original.frames.frame!.styles } } });
            expect(restored.designSystem).toBeUndefined();
            expect(content.assets.get(image.assetId)?.bytes).toEqual(image.bytes);
            expect(content.fontFaces).toEqual(fontFaces);

            const agent = { accountScope, surface: 'agent', agentCaller: true } as const;
            const read = async () => DesignRepoWorkReadResultSchema.parse(await kit.invokeAction(
                DESIGN_ACTION_IDS.read, { ref: repoRef }, agent));
            const opened = await read();
            const width = '320px';
            const saved = await kit.invokeAction(DESIGN_ACTION_IDS.edit, {
                ref: repoRef, mutationId: 'agent-width', frameId: 'frame',
                expectedFrameRevision: opened.work.frames.frame!.frameRevision, repoSaveBasis: opened.repoSaveBasis,
                operations: [{ op: 'set_frame_styles', styles: { width } }],
            }, agent);
            const reopened = await read();
            expect(saved).toMatchObject({ repoSaveBasis: reopened.repoSaveBasis, frameRevision: reopened.work.frames.frame!.frameRevision });
            expect(reopened.repoSaveBasis.manifestHash).toBe(opened.repoSaveBasis.manifestHash);
            expect(reopened.work.frames.frame!.styles.width).toBe(width);

            const workPath = join(root, repoRef.path);
            const { value: repoManifest } = decodeDesignRepoManifest(await readFile(workPath));
            const mediaPath = (assetId: string) => join(dirname(workPath), repoManifest.assets[assetId]!.file);
            const repoFolder = repoRef.path.slice(0, repoRef.path.lastIndexOf('/') + 1);
            const visibleMedia = repoFolder + repoManifest.assets[image.assetId]!.file;
            const unusedMedia = repoFolder + repoManifest.assets[unusedImage.assetId]!.file;
            const scene = DesignRepoWorkReadResultSchema.parse(await kit.invokeAction(
                DESIGN_ACTION_IDS.read, { ref: repoRef, includeAssets: 'scene' }, context));
            const beforePublish = created.size;
            const publishBasis = { ref: repoRef, repoSaveBasis: scene.repoSaveBasis };
            // The default public read deliberately returns a basis without media bytes.
            expect(reopened.repoSaveBasis.files).not.toHaveProperty(repoManifest.assets[image.assetId]!.file);
            readPaths.length = 0;
            const published = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, {
                ref: repoRef, repoSaveBasis: reopened.repoSaveBasis,
            }, context);
            expect({
                bound: readPaths.filter(path => path === visibleMedia).length,
                unbound: readPaths.filter(path => path === unusedMedia).length,
            }, 'PUBLISH_VISIBLE_REPO_SCENE').toEqual({ bound: 1, unbound: 0 });
            const { ref: existingPreviewRef } = published as { ref: { serverId: string; artifactId: string } };
            expect(created.size).toBe(beforePublish + 1);
            const frozen = decodeDesignPackageV1(created.get(existingPreviewRef.artifactId)!.body as Uint8Array);
            expect([...frozen.assets.keys()]).toEqual([image.assetId, font.assetId]);

            await rm(mediaPath(unusedImage.assetId));
            readPaths.length = 0;
            await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { existingPreviewRef, unsplashPhotoDelivery: 'linked_unsplash' }, context);
            expect(readPaths.filter(path => path === unusedMedia)).toEqual([]);
            const beforeRefusal = created.get(existingPreviewRef.artifactId);
            expect(beforeRefusal?.header).toHaveProperty('unsplashPhotoDelivery', 'linked_unsplash');
            await writeFile(mediaPath(image.assetId), Uint8Array.of(137, 80, 78, 73));
            await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ...publishBasis, existingPreviewRef }, context))
                .rejects.toMatchObject({ code: 'version_mismatch', details: { file: repoManifest.assets[image.assetId]!.file } });
            expect(created.get(existingPreviewRef.artifactId)).toBe(beforeRefusal);
            expect(created.size).toBe(beforePublish + 1);

            await writeFile(mediaPath(image.assetId), image.bytes);
            await writeFile(mediaPath(unusedImage.assetId), unusedImage.bytes);
            const readDraft = async () => DesignRepoWorkReadResultSchema.parse(await kit.invokeAction(
                DESIGN_ACTION_IDS.read, { ref: repoRef, includeAssets: true }, agent));
            const restore = async (basis: Awaited<ReturnType<typeof readDraft>>, draft: typeof basis.work,
                confirmUnsupportedMarkup?: string[]) => kit.invokeAction(DESIGN_ACTION_IDS.restore, {
                ref: repoRef, repoSaveBasis: basis.repoSaveBasis, draft,
                ...(confirmUnsupportedMarkup ? { confirmUnsupportedMarkup } : {}),
            }, agent);
            const current = await readDraft();
            const withDetails = (work: typeof current.work) => ({
                ...work, roots: [...work.roots, 'Details'],
                nodes: { ...work.nodes, Details: { ...work.nodes.frame!, title: 'Details' } },
                frames: { ...work.frames, Details: { ...work.frames.frame!, frameId: 'Details', layerTree: { roots: [], nodes: {} } } },
            });
            await restore(current, withDetails(current.work));
            const { value: twoFrames } = decodeDesignRepoManifest(await readFile(workPath));
            const heroFile = twoFrames.frames.frame!.file;
            const detailsFile = twoFrames.frames.Details!.file;
            const framePath = (file: string) => join(dirname(workPath), file);
            for (const [file, comment] of [[heroFile, 'Hero note'], [detailsFile, 'Details note']] as const) {
                await writeFile(framePath(file), (await readFile(framePath(file), 'utf8')) + `<!-- ${comment} -->`);
            }
            const diagnosed = await readDraft();
            expect(diagnosed.diagnostics.map(({ file }) => file)).toEqual(expect.arrayContaining([heroFile, detailsFile]));
            const { frame: heroNode, ...nodes } = diagnosed.work.nodes;
            const { frame: hero, ...frames } = diagnosed.work.frames;
            const draft = { ...diagnosed.work, roots: ['NewHero', 'Details'],
                nodes: { ...nodes, NewHero: heroNode! }, frames: { ...frames, NewHero: { ...hero!, frameId: 'NewHero' } } };
            const refusal = { code: 'design_repo_markup_confirmation_required',
                details: { diagnostics: [expect.objectContaining({ file: heroFile })] } };
            await expect(restore(diagnosed, draft)).rejects.toMatchObject(refusal);
            let active = await readDraft();
            expect(active.repoSaveBasis.manifestHash).toBe(diagnosed.repoSaveBasis.manifestHash);
            expect(active.work.roots).toEqual(['frame', 'Details']);
            await expect(restore(active, draft, [detailsFile])).rejects.toMatchObject(refusal);
            active = await readDraft();
            expect(active.repoSaveBasis.manifestHash).toBe(diagnosed.repoSaveBasis.manifestHash);
            expect(active.work.roots).toEqual(['frame', 'Details']);

            await restore(active, draft, [heroFile]);
            const renamed = await readDraft();
            expect(renamed.work.roots).toEqual(['NewHero', 'Details']);
            expect(renamed.work.frames.NewHero!.layerTree).toEqual(hero!.layerTree);
            expect(renamed.diagnostics.map(({ file }) => file)).toEqual([detailsFile]);
            expect(await readFile(framePath(heroFile), 'utf8')).toContain('<!-- Hero note -->');

            // A new copy leaves the diagnosed Details operand active.
            await restore(renamed, { ...renamed.work, roots: ['NewHero', 'Details', 'Copy'],
                nodes: { ...renamed.work.nodes, Copy: renamed.work.nodes.Details! },
                frames: { ...renamed.work.frames, Copy: { ...renamed.work.frames.Details!, frameId: 'Copy' } } });
            const copied = await readDraft();
            expect(copied.work.roots).toEqual(['NewHero', 'Details', 'Copy']);
            expect(copied.diagnostics.map(({ file }) => file)).toEqual([detailsFile]);

            // An explicit deletion goes through the pages Action.
            await kit.invokeAction(DESIGN_ACTION_IDS.pages, {
                ref: repoRef, repoSaveBasis: copied.repoSaveBasis, roots: ['NewHero', 'Copy'],
                nodes: { NewHero: copied.work.nodes.NewHero!, Copy: copied.work.nodes.Copy! },
            }, agent);
            expect((await readDraft()).work.roots).toEqual(['NewHero', 'Copy']);
        } finally {
            try { await daemon?.dispose(); } finally { await kit.dispose(); }
        }
    } finally { await store.dispose(); await rm(root, { force: true, recursive: true }); }
});

it.each(['page', 'viewport'] as const)('exports, publishes, and prepares Build from the checkout picture seen after adding a %s', async mutation => {
    const root = await mkdtemp(join(tmpdir(), 'happier-design-observed-picture-'));
    const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
    const transfers = createWorktreeReadTransferHost(store);
    const signal = new AbortController().signal;
    const admission = { surface: 'agent', authority: 'account_automation', serverId: accountScope.serverId,
        machineAdmission: { actorAccountId: accountScope.accountId, custodianAccountId: 'installed-owner', machineId: repoRef.machineId,
            installationId: 'installation', role: 'use', encryptionMode: 'plain' } } as const;
    let daemon: Awaited<ReturnType<typeof createPluginTestkit>>;
    const { kit, created, actions } = await setup({ packaged: true, repo: true,
        repoTransport: (id, value) => daemon.invokeAction(id, value, { surface: 'plugin', requesterAccount: { accountId: accountScope.accountId } }),
    });
    daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
        actions,
        worktreeEnvironment: {
            readDotenv: async () => undefined, listDotenv: async () => undefined,
            readTransfer: input => transfers.read(admission, input),
            closeTransfer: input => transfers.close(admission, input),
            admitCheckout: () => transfers.open({ context: admission, signal, retainCleanup: cleanup => onTestFinished(() => cleanup.dispose()),
                open: signal => openLocalWorktreeCheckout({ rootPath: root, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY, signal }) }),
        },
    } });
    try {
        const invoke = (action: string, value: JsonValue) => kit.invokeAction(action, value, { accountScope, surface: 'ui' });
        await invoke(DESIGN_ACTION_IDS.copyToRepo, { ref, target: repoRef });
        const opened = await readRepoDesignEditor(invoke, repoRef, signal);
        const workPath = join(root, repoRef.path);
        const { value: manifest } = decodeDesignRepoManifest(await readFile(workPath));
        const picture = manifest.assets[unusedImage.assetId]!.file;
        const framePath = join(dirname(workPath), manifest.frames.frame!.file);
        expect(opened.media?.assets.get(image.assetId)?.bytes).toEqual(image.bytes);
        expect(opened.repoSaveBasis.files[picture]).toBeUndefined();
        const raw = await readFile(framePath, 'utf8');
        await writeFile(framePath, raw.replace(image.assetId, unusedImage.assetId));

        const source = { ref: repoRef, repoSaveBasis: opened.repoSaveBasis };
        const receipt = DesignRepoPagesResultSchema.parse(mutation === 'page'
            ? await invoke(DESIGN_ACTION_IDS.pages, { ...source, roots: ['frame', 'page'],
                nodes: { ...opened.work.nodes, page: { kind: 'screen', title: 'New page', children: [] } } })
            : await invoke(DESIGN_ACTION_IDS.viewports, { ...source,
                viewports: [...opened.work.viewports, { id: 'poster', name: 'Poster', width: 550, height: 700 }] }));
        expect(receipt.work.frames.frame!.layerTree.nodes.image).toMatchObject({ assetId: unusedImage.assetId });
        const exportCode = () => invoke(DESIGN_ACTION_IDS.exportCode, {
            ref: repoRef, repoSaveBasis: receipt.repoSaveBasis, frameId: 'frame', format: 'html-css',
        });
        await expect(exportCode()).resolves.toMatchObject({ code: expect.stringContaining(encodeBase64(unusedImage.bytes)) });
        expect(receipt.repoSaveBasis.files[picture]).toBe(computeSha256HexDigest(unusedImage.bytes));
        const preview = await invoke(DESIGN_ACTION_IDS.previewPublish, { ref: repoRef, repoSaveBasis: receipt.repoSaveBasis }) as { ref: { artifactId: string } };
        expect(decodeDesignPackageV1(created.get(preview.ref.artifactId)!.body as Uint8Array).assets.get(unusedImage.assetId)?.bytes)
            .toEqual(unusedImage.bytes);
        const readSelected = () => invoke(DESIGN_ACTION_IDS.read, { ref: repoRef, repoSaveBasis: receipt.repoSaveBasis });
        await expect(readSelected()).resolves.toMatchObject({
            repoSaveBasis: {
                manifestHash: receipt.repoSaveBasis.manifestHash,
                files: { [picture]: receipt.repoSaveBasis.files[picture] },
            },
            work: { frames: { frame: { frameRevision: receipt.work.frames.frame!.frameRevision,
                layerTree: { nodes: { image: { assetId: unusedImage.assetId } } } } } },
        });
        const prepareRepoBuild = (repoSaveBasis: typeof receipt.repoSaveBasis) =>
            invoke(DESIGN_ACTION_IDS.builtPrepareRepo, { ref: repoRef, repoSaveBasis });
        const built = await prepareRepoBuild(receipt.repoSaveBasis) as {
            ref: { serverId: string; artifactId: string };
            revision: { headerVersion: number; bodyVersion: number };
        };
        expect(built.ref.serverId).toBe(accountScope.serverId);
        const firstCopy = created.get(built.ref.artifactId)!;
        expect(decodeDesignPackageV1(firstCopy.body as Uint8Array).assets.get(unusedImage.assetId)?.bytes)
            .toEqual(unusedImage.bytes);
        created.set('ordinary-design', { ...firstCopy, header: sourceHeader });
        const workList = await invoke(DESIGN_ACTION_IDS.list, {});
        expect.soft(workList).toMatchObject({ items: [], nextCursor: 'next' });
        await expect.soft(invoke(DESIGN_ACTION_IDS.list, { cursor: 'next' })).resolves.toMatchObject({
            items: [expect.objectContaining({ artifactId: 'ordinary-design' })],
        });
        const listForDesignSurfaces = (cursor?: string) => listDesignArtifacts(
            (id, input, options) => {
                if (id !== 'artifact.list') throw new Error(id);
                return actions.execute(id, ArtifactActionInputSchemasV1[id].parse(input), options);
            }, DESIGN_WORK_ARTIFACT_KIND_V1, { cursor }, { signal },
        );
        await expect.soft(listForDesignSurfaces()).resolves.toMatchObject({ items: [], nextCursor: 'next' });
        await expect.soft(listForDesignSurfaces('next')).resolves.toMatchObject({
            items: [expect.objectContaining({ artifactId: 'ordinary-design' })],
        });
        await expect(prepareRepoBuild(receipt.repoSaveBasis)).resolves.toMatchObject({ ref: built.ref, revision: built.revision });

        await writeFile(join(dirname(workPath), picture), image.bytes);
        await expect(prepareRepoBuild(receipt.repoSaveBasis)).rejects.toMatchObject({ code: 'version_mismatch', details: { file: picture } });
        await expect(readSelected()).rejects.toMatchObject({ code: 'version_mismatch', details: { file: picture } });
        expect(created.get(built.ref.artifactId)).toBe(firstCopy);
        await expect(exportCode()).rejects.toMatchObject({ code: 'version_mismatch', details: { file: picture } });
        await expect(invoke(DESIGN_ACTION_IDS.previewPublish, { ref: repoRef, repoSaveBasis: receipt.repoSaveBasis }))
            .rejects.toMatchObject({ code: 'version_mismatch', details: { file: picture } });

        await writeFile(join(dirname(workPath), picture), unusedImage.bytes);
        const saved = await invoke(DESIGN_ACTION_IDS.edit, {
            ref: repoRef, mutationId: 'build-second-revision', frameId: 'frame',
            expectedFrameRevision: receipt.work.frames.frame!.frameRevision, repoSaveBasis: receipt.repoSaveBasis,
            operations: [{ op: 'set_frame_styles', styles: { width: '321px' } }],
        });
        expect(saved).toMatchObject({ frameRevision: expect.any(Number) });
        const organizedHeader = { presentation: { note: 'keep' } }, provenance = { projectKey: 'existing-project', projectSourceId: 'existing-source' };
        created.set(built.ref.artifactId, { ...firstCopy, provenance, header: { ...firstCopy.header, ...organizedHeader } });
        const reopened = await readRepoDesignEditor(invoke, repoRef, signal);
        const nextBuilt = await prepareRepoBuild(reopened.repoSaveBasis) as typeof built;
        expect(nextBuilt.ref).toEqual(built.ref);
        expect(nextBuilt.revision.bodyVersion).toBeGreaterThan(built.revision.bodyVersion);
        const secondCopy = created.get(built.ref.artifactId)!;
        expect(JSON.parse(decodeDesignPackageV1(secondCopy.body as Uint8Array).snapshot)).toMatchObject({
            frames: { frame: { styles: { width: '321px' } } },
        });
        expect.soft(secondCopy).toMatchObject({ header: organizedHeader, provenance });

        const agentEdit = (input: JsonValue) => kit.invokeAction(DESIGN_ACTION_IDS.edit, {
            ref: nextBuilt.ref, expectedRevision: created.get(built.ref.artifactId)!.revision, ...Object(input),
        }, { accountScope, surface: 'agent' });
        const operations = [{ op: 'set_frame_styles', styles: { width: '600px' } }];
        const refusal = { code: 'design_invalid_edit', message: expect.stringContaining(repoRef.path), details: { ref: repoRef } };
        await expect.soft(agentEdit({
            mutationId: 'agent-single', frameId: 'frame', expectedFrameRevision: reopened.work.frames.frame!.frameRevision, operations,
        })).rejects.toMatchObject(refusal);
        await expect.soft(agentEdit({ mutationId: 'agent-batch', edits: [{ frameId: 'frame', operations }] })).rejects.toMatchObject(refusal);
        await expect.soft(kit.invokeAction(DESIGN_ACTION_IDS.update, {
            ref: nextBuilt.ref, expectedRevision: created.get(built.ref.artifactId)!.revision, projectKey: 'another-project',
        }, { accountScope, surface: 'agent' })).rejects.toMatchObject(refusal);
        await expect.soft(prepareRepoBuild(reopened.repoSaveBasis)).resolves.toMatchObject({ ref: nextBuilt.ref, revision: nextBuilt.revision });
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.read, {
            ref: nextBuilt.ref, revision: nextBuilt.revision,
        }, { accountScope, surface: 'agent' })).resolves.toMatchObject({
            work: { frames: { frame: { styles: { width: '321px' } } } },
        });
        expect(JSON.parse(decodeDesignPackageV1(firstCopy.body as Uint8Array).snapshot).frames.frame.styles.width)
            .not.toBe('321px');

        const agent = { accountScope, surface: 'agent', agentCaller: true } as const;
        const read = async () => DesignRepoWorkReadResultSchema.parse(await kit.invokeAction(
            DESIGN_ACTION_IDS.read, { ref: repoRef }, agent));
        const observed = await read();
        expect(observed.repoSaveBasis.files).not.toHaveProperty(picture);
        const prepare = (basis: typeof observed.repoSaveBasis) => kit.invokeAction(
            DESIGN_ACTION_IDS.builtPrepareRepo, { ref: repoRef, repoSaveBasis: basis }, agent);
        const removePhoto = (basis: typeof observed) => kit.invokeAction(DESIGN_ACTION_IDS.edit, {
            ref: repoRef, repoSaveBasis: basis.repoSaveBasis, frameId: 'frame', mutationId: 'remove-photo',
            expectedFrameRevision: basis.work.frames.frame!.frameRevision,
            operations: [{ op: 'delete', nodeId: 'image' }],
        }, agent);
        await expect.soft(prepare(observed.repoSaveBasis)).rejects.toMatchObject({
            code: 'design_invalid_edit', details: { file: expect.stringMatching(/^assets\//u) },
        });
        await expect.soft(removePhoto(observed)).rejects.toMatchObject({
            code: 'design_invalid_edit', details: { file: picture },
        });
        expect((await read()).work.frames.frame!.layerTree.nodes.image).toBeDefined();

        const assetsObserved = DesignRepoWorkReadResultSchema.parse(await kit.invokeAction(
            DESIGN_ACTION_IDS.read, { ref: repoRef, includeAssets: 'scene' }, agent));
        await expect(prepare(assetsObserved.repoSaveBasis)).resolves.toHaveProperty('ref');
        await writeFile(join(dirname(workPath), picture), Uint8Array.of(137, 80, 78, 73));
        const changed = { code: 'version_mismatch', details: { file: picture } };
        await expect(prepare(assetsObserved.repoSaveBasis)).rejects.toMatchObject(changed);
        await expect(removePhoto(assetsObserved)).rejects.toMatchObject({ code: 'version_mismatch' });
        await writeFile(join(dirname(workPath), picture), unusedImage.bytes);
        await expect(removePhoto(assetsObserved)).resolves.toHaveProperty('frameRevision');
        expect((await read()).work.frames.frame!.layerTree.nodes.image).toBeUndefined();
    } finally {
        await kit.dispose();
        await daemon.dispose();
        await store.dispose();
        await rm(root, { force: true, recursive: true });
    }
});

it.each([false, true])('publishes the selected Work as a distinct Preview with packaged media %s', async packaged => {
    const { kit, created } = await setup({ packaged });
    try {
        const result = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, { accountScope, surface: 'ui' });
        const [[previewId, opened]] = [...created.entries()];
        expect(previewId).not.toBe(ref.artifactId);
        expect(result).toEqual({ ref: { serverId: ref.serverId, artifactId: previewId }, revision: previewRevision,
            frozen: { at: opened.header.frozenAt, version: expectedRevision.bodyVersion } });
        expect(opened.header).toEqual({ kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, title: sourceHeader.title, unsplashPhotoDelivery: 'embedded',
            sourceVersion: expectedRevision.bodyVersion, frozenAt: expect.any(Number) });
        const bundle = opened.body instanceof Uint8Array ? decodeDesignPackageV1(opened.body) : undefined;
        const frozen = JSON.parse(typeof opened.body === 'string' ? opened.body : bundle!.snapshot);
        expect(frozen).not.toHaveProperty('designSystem');
        expect(frozen.viewports.map((viewport: { width: number }) => viewport.width)).toEqual([1200, 360]);
        expect(frozen.assets).toEqual(packaged ? [image.assetId, font.assetId] : []);
        if (packaged) {
            expect([...bundle!.assets.keys()]).toEqual([image.assetId, font.assetId]);
            expect(bundle!.fontFaces).toEqual([fontFaces[0]]);
        }
    } finally { await kit.dispose(); }
});

it.each([false, true])('republishes the associated Work into the same Preview with packaged media %s', async packaged => {
    const { kit, created, nextVersion } = await setup({ packaged });
    const invoke = (input: import('@happier-dev/plugin-sdk').JsonValue) =>
        kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, input, { accountScope, surface: 'ui' });
    try {
        const published = await invoke({ ref, expectedRevision });
        const existingPreviewRef = (published as { ref: typeof ref }).ref;
        const [{ header: originalHeader }] = created.values();
        await expect(invoke({ existingPreviewRef })).resolves.toEqual(published);
        nextVersion();
        const result = await invoke({ existingPreviewRef });
        expect(created.size).toBe(1);
        const updated = created.get(existingPreviewRef.artifactId)!;
        expect(result).toEqual({ ref: existingPreviewRef, revision: { headerVersion: 2, bodyVersion: 2 },
            frozen: { at: updated.header.frozenAt, version: expectedRevision.bodyVersion + 1 } });
        // The refresh freezes the Work's latest version; nothing else in the header moves.
        expect(updated.header).toEqual({ ...originalHeader, sourceVersion: (originalHeader as { sourceVersion: number }).sourceVersion + 1,
            frozenAt: expect.any(Number) });
        expect(JSON.parse(typeof updated.body === 'string' ? updated.body : decodeDesignPackageV1(updated.body).snapshot))
            .toMatchObject({ nodes: { frame: { title: 'Latest review' } } });
        await expect(invoke({ existingPreviewRef: { ...ref, artifactId: 'unassociated' } }))
            .rejects.toMatchObject({ code: 'design_preview_source_unavailable' });
    } finally { await kit.dispose(); }
});

it.each([{ headerVersion: 1, bodyVersion: 4 }, { headerVersion: 2, bodyVersion: 3 }])(
    'refuses a stale Work revision before creating a Preview', async stale => {
        const { kit, created } = await setup();
        try {
            await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision: stale }, { accountScope, surface: 'ui' }))
                .rejects.toMatchObject({ code: 'version_mismatch' });
            expect(created.size).toBe(0);
        } finally { await kit.dispose(); }
    },
);

it('preserves the Artifact authority refusal for a requester without access to the Work', async () => {
    const { kit, created } = await setup({ denied: true });
    try {
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, { accountScope, surface: 'ui' }))
            .rejects.toMatchObject({ code: 'artifact_not_found' });
        expect(created.size).toBe(0);
    } finally { await kit.dispose(); }
});

it('refuses to publish a public-ready copy using a Team grant', async () => {
    const { kit, created } = await setup({ access: 'admin' });
    try {
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, { accountScope, surface: 'ui' }))
            .rejects.toMatchObject({ code: 'forbidden' });
        expect(created.size).toBe(0);
    } finally { await kit.dispose(); }
});

it('lists the frozen previews published from this Work, newest first', async () => {
    const { kit, created, associations } = await setup();
    const caller = { accountScope, surface: 'ui' } as const;
    try {
        const first = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller) as { ref: { artifactId: string } };
        created.set('other-preview', { header: { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, title: 'Other' }, body: '{}', revision: previewRevision });
        associations.set('other-preview', { id: 'other-preview', workArtifactId: 'another-work' });
        const second = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller) as { ref: { artifactId: string } };
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewList, { ref }, caller)).resolves.toEqual({
            previews: [{ artifactId: second.ref.artifactId, frozenAt: 3 }, { artifactId: first.ref.artifactId, frozenAt: 1 }],
        });
    } finally { await kit.dispose(); }
});

it('stamps the copy with the Work version it froze until a refresh moves it to the latest', async () => {
    const { kit, created, nextVersion } = await setup();
    const caller = { accountScope, surface: 'ui' } as const;
    try {
        const published = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller) as { ref: typeof ref };
        const copy = () => created.get(published.ref.artifactId)!.header as Record<string, unknown>;
        expect(copy()).toMatchObject({ sourceVersion: expectedRevision.bodyVersion, frozenAt: expect.any(Number) });

        // The Work moves on; the copy keeps what it froze.
        nextVersion();
        await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { existingPreviewRef: published.ref }, caller);
        expect(created.size).toBe(1);
        expect(copy()).toMatchObject({ sourceVersion: expectedRevision.bodyVersion + 1, frozenAt: expect.any(Number) });
    } finally { await kit.dispose(); }
});

it.each([['inline', false], ['binary', true]] as const)('keeps the listed %s Preview and its stamp when the Work is unchanged', async (_format, packaged) => {
    const { kit, created, recordPreviewListing } = await setup({ packaged });
    const caller = { accountScope, surface: 'ui' } as const;
    try {
        const published = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller) as { ref: typeof ref };
        const { artifactId } = published.ref;
        const listed = recordPreviewListing(artifactId);

        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { existingPreviewRef: published.ref }, caller)).resolves.toEqual({
            ...published, revision: listed.revision,
        });
        expect(created.get(artifactId)).toBe(listed);
        expect(created.get(artifactId)?.header).toHaveProperty('publishedAs', previewListing);
    } finally { await kit.dispose(); }
});

it.each([['inline', false], ['binary', true]] as const)('reopens the original Store listing after the listed %s Preview changes', async (_format, packaged) => {
    const { kit, actions, created, nextVersion, recordPreviewListing } = await setup({ packaged, sourcePublishedAs: workListing });
    const caller = { accountScope, surface: 'ui' } as const;
    try {
        const published = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller) as { ref: typeof ref };
        const { artifactId } = published.ref;
        const listed = recordPreviewListing(artifactId);
        nextVersion();

        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { existingPreviewRef: published.ref }, caller)).resolves.toMatchObject({
            ref: published.ref, revision: { headerVersion: listed.revision.headerVersion + 1, bodyVersion: listed.revision.bodyVersion + 1 },
            frozen: { version: expectedRevision.bodyVersion + 1 },
        });
        const updated = created.get(artifactId)!;
        expect(JSON.parse(typeof updated.body === 'string' ? updated.body : decodeDesignPackageV1(updated.body).snapshot))
            .toMatchObject({ nodes: { frame: { title: 'Latest review' } } });

        // Publish reopens the saved Preview and uses this schema to read its listing address.
        const reopened = z.object({ artifact: z.object({ header: z.record(z.string(), z.unknown()) }) })
            .parse(await actions.execute('artifact.get', { artifactId }));
        expect(StorePublishedAsV1Schema.safeParse(reopened.artifact.header.publishedAs).data).toEqual(previewListing);
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewFreeze, { ref }, caller))
            .resolves.toHaveProperty('publishedAs', workListing);
    } finally { await kit.dispose(); }
});

it('leaves a new Preview and its refreshed copy unlisted when the source Work has a Store listing', async () => {
    const { kit, created, nextVersion } = await setup({ sourcePublishedAs: workListing });
    const caller = { accountScope, surface: 'ui' } as const;
    try {
        const published = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller) as { ref: typeof ref };
        const { artifactId } = published.ref;
        expect(created.get(artifactId)?.header).not.toHaveProperty('publishedAs');
        nextVersion();
        await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { existingPreviewRef: published.ref }, caller);
        expect(created.get(artifactId)?.header).not.toHaveProperty('publishedAs');
    } finally { await kit.dispose(); }
});

it('stamps a copy frozen before copies carried their facts, then keeps that stamp on identical refreshes', async () => {
    const { kit, created } = await setup();
    const caller = { accountScope, surface: 'ui' } as const;
    try {
        const published = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller) as { ref: typeof ref };
        const id = published.ref.artifactId;
        // The copy as an earlier publish wrote it: no stamp.
        const { frozenAt: _stamp, sourceVersion: _version, ...unstamped } = created.get(id)!.header as Record<string, unknown>;
        created.set(id, { ...created.get(id)!, header: unstamped });

        const stamped = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { existingPreviewRef: published.ref }, caller);
        const stamp = (created.get(id)!.header as Record<string, unknown>).frozenAt;
        expect(stamp).toEqual(expect.any(Number));
        expect(created.get(id)!.header).toMatchObject({ sourceVersion: expectedRevision.bodyVersion });

        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { existingPreviewRef: published.ref }, caller)).resolves.toEqual(stamped);
        expect((created.get(id)!.header as Record<string, unknown>).frozenAt).toBe(stamp);
    } finally { await kit.dispose(); }
});

it('gives readers from before the question a copy, a list and link facts they accept', async () => {
    const { kit, created, setSourceQuestion } = await setup({ packaged: true });
    const caller = { accountScope, surface: 'ui' } as const;
    // What an App or a Design page released before the question reads from a list of previews.
    const earlierList = z.object({ previews: z.array(z.object({ artifactId: z.string().min(1), frozenAt: z.number().int().nonnegative() })) });
    try {
        setSourceQuestion('Which photo would you take again?');
        const published = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision, sharerName: 'Nora' }, caller) as { ref: typeof ref };
        const { artifactId } = published.ref;
        const copy = created.get(artifactId)!;
        expect(copy.header).toMatchObject({ reviewQuestion: 'Which photo would you take again?', sharerName: 'Nora' });

        const listed = await kit.invokeAction(DESIGN_ACTION_IDS.previewList, { ref }, caller);
        expect(listed).toMatchObject({ previews: [{ artifactId, question: { text: 'Which photo would you take again?', at: copy.header.frozenAt } }] });
        expect(earlierList.parse(listed)).toEqual({ previews: [{ artifactId, frozenAt: expect.any(Number) }] });

        // The link Action's answer is strict on both sides, so an unknown field there would refuse the whole answer.
        const links = createArtifactPublicLinkActionsV1({
            read: async () => ({ artifactId, access: 'owner', header: copy.header, encryptionMode: 'plain', dataKey: null, revision: copy.revision }),
            randomBytes: length => new Uint8Array(length), request: async () => ({ publicShares: [] }),
        });
        await expect(links({ actionId: 'artifact.public_link.list', input: { artifactId } })).resolves.toEqual({
            publicShares: [], unsplashPhotoDelivery: 'embedded',
            frozen: { at: copy.header.frozenAt, version: expectedRevision.bodyVersion },
        });
        const refreshed = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { existingPreviewRef: published.ref }, caller) as Record<string, unknown>;
        expect(refreshed.frozen).toEqual({ at: copy.header.frozenAt, version: expectedRevision.bodyVersion });
    } finally { await kit.dispose(); }
});

it('refreshes the saved question without losing the publisher name when the scene did not change', async () => {
    const { kit, created, setSourceQuestion } = await setup({ packaged: true });
    const caller = { accountScope, surface: 'ui' } as const;
    try {
        setSourceQuestion('Which photo would you take again?');
        const published = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision, sharerName: 'Nora' }, caller) as { ref: typeof ref };
        const copy = () => created.get(published.ref.artifactId)!;
        expect(copy().header).toMatchObject({ reviewQuestion: 'Which photo would you take again?', sharerName: 'Nora' });
        const before = copy();
        setSourceQuestion('Which photo should go first?');
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { existingPreviewRef: published.ref }, caller))
            .resolves.toMatchObject({ reviewQuestion: 'Which photo should go first?' });
        expect(copy().header).toMatchObject({ reviewQuestion: 'Which photo should go first?', sharerName: 'Nora' });
        expect(copy().body).toEqual(before.body);
        setSourceQuestion('');
        await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { existingPreviewRef: published.ref }, caller);
        expect(copy().header).not.toHaveProperty('reviewQuestion');
        expect(copy().header).toHaveProperty('sharerName', 'Nora');
    } finally { await kit.dispose(); }
});

it('reads only the selected Work’s Preview headers even when the Account inventory grows', async () => {
    const { kit, created, associations, counts, resetCounts } = await setup();
    const caller = { accountScope, surface: 'ui' } as const;
    try {
        const first = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller) as { ref: { artifactId: string } };
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewList, { ref }, caller)).resolves.toEqual({
            previews: [{ artifactId: first.ref.artifactId, frozenAt: 1 }],
        });
        expect(counts().artifactHeadersRead).toBe(1);

        for (let i = 0; i < 2048; i += 1) {
            const id = `other-preview-${i}`;
            created.set(id, { header: { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, title: 'Unrelated' }, body: '{}', revision: previewRevision });
            associations.set(id, { id, workArtifactId: `other-work-${i}` });
        }
        associations.set('missing-preview', { id: 'missing-preview', workArtifactId: ref.artifactId });
        created.set('wrong-kind', { header: sourceHeader, body: '{}', revision: previewRevision });
        associations.set('wrong-kind', { id: 'wrong-kind', workArtifactId: ref.artifactId });
        const second = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller) as { ref: { artifactId: string } };
        resetCounts();
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewList, { ref }, caller)).resolves.toEqual({
            previews: [{ artifactId: second.ref.artifactId, frozenAt: 2051 }, { artifactId: first.ref.artifactId, frozenAt: 1 }],
        });
        expect(counts().artifactHeadersRead).toBe(3);
        expect(counts().artifactListCalls).toBe(1);
        expect(counts().collectionGetCalls).toBe(0);

        resetCounts();
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewList, {
            ref: { serverId: ref.serverId, artifactId: 'work-with-no-previews' },
        }, caller)).resolves.toEqual({ previews: [] });
        expect(counts().collectionGetCalls).toBe(0);
        expect(counts().artifactListCalls).toBe(0);
    } finally { await kit.dispose(); }
});

it('keeps readable Previews when another selected Artifact header has no kind', async () => {
    const { kit, created, associations } = await setup();
    const caller = { accountScope, surface: 'ui' } as const;
    try {
        const preview = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller) as { ref: typeof ref };
        created.set('legacy-artifact', { header: { title: 'Legacy Artifact' }, body: '{}', revision: previewRevision });
        associations.set('legacy-artifact', { id: 'legacy-artifact', workArtifactId: ref.artifactId });

        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewList, { ref }, caller)).resolves.toEqual({
            previews: [{ artifactId: preview.ref.artifactId, frozenAt: 1 }],
        });
    } finally { await kit.dispose(); }
});

it('keeps a Cloud publication bound to its destination Account alongside existing Home previews', async () => {
    const previewReadStarted = Promise.withResolvers<void>();
    const releasePreview = Promise.withResolvers<void>();
    const reads: string[] = [];
    let heldPreview: string | undefined;
    const { kit, created, associations, nextVersion, setSourceQuestion } = await setup({ packaged: true,
        refreshCloud: async () => ({ publicShare: { id: 'captured-share' },
            publishedVersion: { kind: 'cloud', bodyVersion: 9 }, frozen: { at: 4, version: 2 } }),
        onArtifactRead(artifactId) {
            reads.push(artifactId);
            if (artifactId === heldPreview) {
                previewReadStarted.resolve();
                return releasePreview.promise;
            }
            return undefined;
        },
    });
    const caller = { accountScope, surface: 'ui' } as const;
    const cloudDestination = { endpoint: 'https://cloud.example.test', serverIdentityId: 'srv_4luMRDbZRe1sLam081BDhxUa5LuzbXf3', accountId: 'cloud-account' };
    try {
        const home = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision }, caller) as { ref: typeof ref };
        setSourceQuestion('Which Cloud photo would you frame?');
        const cloud = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision, cloudDestination, sharerName: 'Nora' }, caller) as { ref: typeof ref };
        expect(cloud.ref.artifactId).not.toBe(home.ref.artifactId);
        expect(associations.get(cloud.ref.artifactId)).toMatchObject({ workArtifactId: ref.artifactId, cloudDestination });
        const beforeCloud = created.get(cloud.ref.artifactId);
        expect(beforeCloud?.header).toMatchObject({ reviewQuestion: 'Which Cloud photo would you frame?', sharerName: 'Nora' });
        const beforeHome = created.get(home.ref.artifactId);

        const basis = { existingPreviewRef: cloud.ref };
        nextVersion();
        setSourceQuestion('Which Cloud photo would you retake?');
        reads.length = 0;
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, basis, caller)).rejects.toMatchObject({ code: 'design_preview_source_unavailable' });
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, {
            ...basis, cloudDestination: { ...cloudDestination, accountId: 'different-account' },
        }, caller)).rejects.toMatchObject({ code: 'design_preview_source_unavailable' });
        expect(created.get(cloud.ref.artifactId)).toEqual(beforeCloud);
        expect(reads).toEqual([]);

        heldPreview = cloud.ref.artifactId;
        const refresh = kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ...basis, cloudDestination, cloudShareId: 'captured-share' }, caller);
        const finished = expect(refresh).resolves.toEqual({
            ref: cloud.ref, revision: { headerVersion: 2, bodyVersion: 2 },
            publishedVersion: { kind: 'cloud', bodyVersion: 9 }, frozen: { at: 4, version: 2 },
            reviewQuestion: 'Which Cloud photo would you retake?',
        });
        await Promise.race([previewReadStarted.promise, finished]);
        const readsWhilePreviewWasHeld = [...reads];
        releasePreview.resolve();
        await finished;
        expect(readsWhilePreviewWasHeld.sort()).toEqual([cloud.ref.artifactId, ref.artifactId].sort());
        expect(reads).toHaveLength(2);
        const updated = created.get(cloud.ref.artifactId)!;
        expect(updated.header).toMatchObject({ reviewQuestion: 'Which Cloud photo would you retake?', sharerName: 'Nora' });
        expect(JSON.parse(typeof updated.body === 'string' ? updated.body : decodeDesignPackageV1(updated.body).snapshot))
            .toMatchObject({ nodes: { frame: { title: 'Latest review' } } });
        expect(created.get(home.ref.artifactId)).toEqual(beforeHome);
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewList, { ref }, caller)).resolves.toEqual({
            previews: [{ artifactId: home.ref.artifactId, frozenAt: 1 }],
            cloudPreviews: [{ artifactId: cloud.ref.artifactId, cloudDestination,
                question: { text: 'Which Cloud photo would you retake?', at: updated.header.frozenAt } }],
        });
    } finally {
        releasePreview.resolve();
        await kit.dispose();
    }
});

it('keeps a Preview’s Store listing on Home and out of its Cloud copy', async () => {
    const cloudDestination = { endpoint: 'https://cloud.example.test', serverIdentityId: 'srv_4luMRDbZRe1sLam081BDhxUa5LuzbXf3', accountId: 'cloud-account' };
    const cloudShareId = 'captured-share';
    let captured: CloudDesignPreviewPublicationV1 | undefined;
    let cloudWrites = 0;
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
    const decode = (value: string): unknown => JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
    const codec: ReturnType<Parameters<typeof refreshFrozenCloudDesign>[0]['createCodec']> = {
        decryptHeaderRaw: async value => z.record(z.string(), z.unknown()).parse(decode(value)),
        decryptBody: async value => z.object({ body: z.string() }).parse(decode(value)),
        encryptHeader: async value => encode(value),
        encryptBody: async value => encode(value),
        sealBinary: async () => { throw new Error('Unexpected binary Preview'); },
    };
    const { kit, created, recordPreviewListing } = await setup({ async refreshCloud(input): Promise<JsonValue> {
        const request = ArtifactActionInputSchemasV1['artifact.public_link.update'].parse(input);
        expect(request).toMatchObject({ shareId: cloudShareId, cloudDestination, refreshContent: true });
        const home = created.get(request.artifactId)!;
        if (typeof home.body !== 'string') throw new Error('Expected the inline Preview');
        const refreshed = await refreshFrozenCloudDesign({
            artifactId: request.artifactId, shareId: request.shareId, source: { header: home.header, body: home.body },
            read: async () => captured ?? null,
            openDataKey: async () => new Uint8Array(32),
            createCodec: () => codec,
            randomBlobId: () => { throw new Error('Unexpected binary Preview'); },
            failure: code => new Error(code),
            update: async (_target, changes) => {
                if (!captured || !changes.header || !changes.body) throw new Error('Missing Cloud revision');
                cloudWrites += 1;
                captured = { ...captured, header: changes.header.content, body: changes.body.content,
                    headerVersion: changes.header.expectedVersion + 1, bodyVersion: changes.body.expectedVersion + 1 };
                return captured;
            },
        });
        const header = z.record(z.string(), z.unknown()).parse(decode(refreshed.header!));
        return { publicShare: { id: refreshed.publicShare.id }, publishedVersion: { kind: 'cloud', bodyVersion: refreshed.bodyVersion },
            frozen: readDesignPreviewFrozenV1(header)! };
    } });
    const caller = { accountScope, surface: 'ui' } as const;
    try {
        const published = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision, cloudDestination }, caller) as { ref: typeof ref };
        const { artifactId } = published.ref;
        const listed = recordPreviewListing(artifactId);
        if (typeof listed.body !== 'string') throw new Error('Expected the inline Preview');
        const first = await sealFrozenCloudDesign({ header: listed.header, body: listed.body }, codec,
            () => { throw new Error('Unexpected binary Preview'); }, code => new Error(code));
        const { publishedAs: listing, ...publicHeader } = listed.header;
        expect(listing).toBeDefined();
        expect(decode(first.header)).toEqual(publicHeader);
        captured = CloudDesignPreviewPublicationV1Schema.parse({
            publicShare: {
                id: cloudShareId, subject: { kind: 'artifact', id: artifactId }, useCount: 0,
                expiresAt: null, maxUses: null, isConsentRequired: false, keyDerivation: 'fragment_v1', createdAt: 1, updatedAt: 1,
            },
            viewerOrigin: cloudDestination.endpoint, header: first.header, body: first.body,
            headerVersion: 8, bodyVersion: 9, dataEncryptionKey: 'AA==', sealedDiscussionKey: null, discussionDataEncryptionKey: null,
        });

        const refreshed = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, {
            existingPreviewRef: published.ref, cloudDestination, cloudShareId,
        }, caller);
        expect(cloudWrites).toBe(0);
        expect(created.get(artifactId)).toBe(listed);
        expect(refreshed).toMatchObject({
            ref: published.ref, revision: listed.revision, publishedVersion: { kind: 'cloud', bodyVersion: 9 },
            frozen: { at: readDesignPreviewFrozenV1(listed.header)!.at, version: expectedRevision.bodyVersion },
        });

        // A Cloud copy that already carries the listing loses it once, then stays as it is.
        captured = { ...captured, header: encode(listed.header) };
        for (let time = 0; time < 2; time += 1) {
            await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, {
                existingPreviewRef: published.ref, cloudDestination, cloudShareId,
            }, caller);
            expect(cloudWrites).toBe(1);
            expect(decode(captured.header!)).toEqual(publicHeader);
            expect(created.get(artifactId)).toBe(listed);
        }
    } finally { await kit.dispose(); }
});

it.each(['plugin', 'executor'] as const)('preserves the %s refusal when retrying the captured Cloud refresh after a Home save', async failureType => {
    const code = 'cloud_link_destination_unreachable';
    const refusal = failureType === 'plugin' ? new PluginError({ code }) : createActionExecuteFailureError({
        ok: false, errorCode: code, error: 'Cloud link destination is unavailable',
        failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: 'target_unavailable', httpStatus: null },
    });
    expect(refusal.code).toBe(code);
    const requests: JsonValue[] = [];
    let unavailable = false;
    const { kit, nextVersion, created } = await setup({ refreshCloud: async input => {
        requests.push(input);
        if (unavailable) throw refusal;
        return { publicShare: { id: 'captured-share' },
            publishedVersion: { kind: 'cloud', bodyVersion: 9 }, frozen: { at: 4, version: 2 } };
    } });
    const caller = { accountScope, surface: 'ui' } as const;
    const cloudDestination = { endpoint: 'https://cloud.example.test', serverIdentityId: 'srv_4luMRDbZRe1sLam081BDhxUa5LuzbXf3', accountId: 'cloud-account' };
    try {
        const published = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision, cloudDestination }, caller) as { ref: typeof ref };
        const input = { existingPreviewRef: published.ref, cloudDestination, cloudShareId: 'captured-share' };
        await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, input, caller);
        expect(requests).toEqual([{ artifactId: published.ref.artifactId, shareId: 'captured-share', cloudDestination, refreshContent: true }]);
        nextVersion();
        unavailable = true;
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, input, caller)).rejects.toMatchObject({
            code: 'cloud_link_destination_unreachable', data: { effectAttempted: true,
                ...(failureType === 'executor' ? { failureCause: { errorCode: 'target_unavailable' } } : {}),
            },
            details: { home: { ref: published.ref, revision: { headerVersion: 2, bodyVersion: 2 } } },
        });
        const committedHome = created.get(published.ref.artifactId);
        unavailable = false;
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, input, caller)).resolves.toMatchObject({
            revision: { headerVersion: 2, bodyVersion: 2 },
            publishedVersion: { kind: 'cloud', bodyVersion: 9 }, frozen: { at: 4, version: 2 },
        });
        expect(created.get(published.ref.artifactId)).toEqual(committedHome);
        expect(requests).toHaveLength(3);
    } finally { await kit.dispose(); }
});

it('lists a checkout Work’s frozen previews by exact Machine, checkout and manifest', async () => {
    const { kit, created, associations } = await setup({ repo: true, packaged: true });
    const caller = { accountScope, surface: 'ui' } as const;
    try {
        const published = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref: repoRef, repoSaveBasis }, caller) as { ref: { artifactId: string } };
        const other = { ...repoRef, machineId: 'other-machine' };
        created.set('other-preview', { header: { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, title: 'Other' }, body: '{}', revision: previewRevision });
        associations.set('other-preview', { id: 'other-preview', repo: other });

        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewList, { ref: repoRef }, caller)).resolves.toEqual({
            previews: [{ artifactId: published.ref.artifactId, frozenAt: 1 }],
        });
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.previewList, { ref: other }, caller)).resolves.toEqual({
            previews: [{ artifactId: 'other-preview', frozenAt: 2 }],
        });
    } finally { await kit.dispose(); }
});

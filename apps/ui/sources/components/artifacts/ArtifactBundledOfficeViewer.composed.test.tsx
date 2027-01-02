import * as React from 'react';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { renderWithAppProviders } from '@/dev/testkit/render/renderWithAppProviders';
import { act } from 'react-test-renderer';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createArtifactReadBatchHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { Socket } from 'socket.io-client';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import { installBundledPluginUiArtifactsForTests, installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { loadVitestPackageForNodeRequire } from '@/dev/vitestRnShim';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { lightTheme } = await import('@/theme');
    // App restore also loads Workflow styles that still read the old theme key.
    return createUnistylesMock({ theme: { radius: lightTheme.borderRadius } });
});

const machineRequests = vi.hoisted(() => vi.fn(async () => { throw new Error('All Machines are offline'); }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(machineRequests);
});

const navigation = vi.hoisted(() => ({ params: {} as Record<string, string> }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: () => navigation.params }).module;
});

// The file save dialog is a device boundary.
const saved = vi.hoisted(() => [] as Uint8Array[]);
vi.mock('@/sync/runtime/files/saveFileBytes', () => ({
    saveFileBytes: async ({ bytes }: { bytes: Uint8Array }) => { saved.push(bytes); return 'saved'; },
}));

const account = createProviderSettingsAccountHarness();
const formats = ['docx', 'xlsx', 'pptx'] as const;

beforeAll(async () => {
    // The page loads this host on demand; loading its code isn't part of opening a file.
    await import('@/components/plugins/surfaces/PluginSurfaceHost');
    const { manifest: source } = await import('../../../../../packages/plugins/document-previews/src/manifest');
    const { ui, openableContentViewers } = source.contributes;
    const { views: pages, renderers } = ui ?? {};
    if (!pages || !renderers || !openableContentViewers) throw new Error('The plugin offers no Office pages');
    const views = formats.flatMap(format => pages
        .filter(view => view.id === `${format}-app-file` && view.target.kind === 'app')
        .map(({ fallbackRenderers: _fallbacks, ...view }) => ({ ...view, renderer: format })));
    const manifest = PluginPortableReleaseManifestV1Schema.parse({ ...source, contributes: { ...source.contributes,
        ui: { ...ui, views, renderers: renderers.filter(renderer => views.some(view => view.renderer === renderer.id)) },
        openableContentViewers: openableContentViewers.filter(viewer => views.some(view => view.id === viewer.destination)),
    } });
    const repoRoot = resolve(import.meta.dirname, '../../../../..');
    const pluginRoot = join(repoRoot, 'packages/plugins/document-previews');
    const { buildUniversalPluginUiArtifacts } = await import('../../../../../packages/plugin-sdk/src/ui/build/buildUniversalUiArtifacts');
    const { sourcePluginUiBuildOptions } = await import('../../../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs');
    const scratch = await mkdtemp(join(tmpdir(), 'happier-kept-office-viewer-'));
    const restores: (() => void)[] = [];
    try {
        const manifestPath = join(scratch, 'plugin.json');
        await writeFile(manifestPath, JSON.stringify(manifest));
        const built = await buildUniversalPluginUiArtifacts(pluginRoot, manifestPath, {
            ...(await sourcePluginUiBuildOptions({ repoRoot })), outputDir: join(scratch, 'artifacts'),
        });
        const graphs = built.manifest.entries.filter(entry => entry.tier === 'reactNative')
            .filter(entry => views.some(view => view.renderer === entry.artifactId));
        expect(graphs.map(graph => graph.artifactId).sort()).toEqual([...formats].sort());
        const modules = new Set(graphs.flatMap(graph => graph.executable.hostModules ?? []));
        for (const specifier of modules) {
            if (specifier.startsWith('@happier-dev/')) restores.push(await loadVitestPackageForNodeRequire(specifier));
        }
        const { Asset } = await import('expo-asset');
        const { File } = await import('expo-file-system');
        let assetId = 122426;
        const artifacts = await Promise.all(graphs.map(async graph => {
            const files = await Promise.all(graph.files.map(async entry => {
                const asset = assetId++;
                const uri = `file:///kept-office-${asset}.bundle`;
                const file = new File(uri);
                file.writeSync(await readFile(join(built.artifactsRoot, entry.relativePath)));
                restores.push(() => file.delete());
                return { relativePath: entry.relativePath, asset, uri };
            }));
            return { pluginId: manifest.id, artifactId: graph.artifactId, tier: graph.tier, digest: graph.digest,
                releaseVersion: manifest.version, artifactGraph: graph, files };
        }));
        const files = artifacts.flatMap(artifact => artifact.files);
        const fromModule = Asset.fromModule;
        const packageBoundary = vi.spyOn(Asset, 'fromModule').mockImplementation(asset => {
            const file = files.find(item => item.asset === asset);
            if (!file) return fromModule(asset);
            const result = Asset.fromURI(file.uri);
            result.localUri = file.uri;
            result.downloaded = true;
            return result;
        });
        restores.push(() => packageBoundary.mockRestore());
        restores.push(installBundledPluginUiDeclarationsForTests([{ pluginId: manifest.id,
            pluginVersion: manifest.version, packageName: '@happier-dev/plugins-document-previews',
            displayName: 'Document previews', normalizedManifest: manifest, artifactGraphs: graphs,
            entriesById: projectPluginPortableUiDeclarationsV1(manifest, graphs),
        }]));
        restores.push(installBundledPluginUiArtifactsForTests(artifacts));
    } catch (error) {
        for (const restore of restores.reverse()) restore();
        throw error;
    } finally { await rm(scratch, { recursive: true, force: true }); }
    return () => { for (const restore of restores.reverse()) restore(); };
}, 90_000);

it.each(['plain', 'e2ee'] as const)('opens a retained Word file with every Machine offline in a %s Account', async mode => {
    const { ensureBundledPluginUiDeclarationsLoaded, replacePluginAccountAvailabilityProjection } =
        await import('@/sync/domains/plugins/availability/projection');
    await ensureBundledPluginUiDeclarationsLoaded();
    const features = createRootLayoutFeaturesResponse({ features: { plugins: {
        enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } },
    } } });
    await account.restore({ features, machines: [],
        ...(mode === 'e2ee' ? { e2eeSecret: new Uint8Array(32).fill(42) } : {}) });
    onTestFinished(() => account.reset());
    machineRequests.mockClear();
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    replacePluginAccountAvailabilityProjection({ scope,
        snapshot: { availabilityCursor: 99, materializations: [], snapshots: [], intentReads: [], inventoryComplete: true } });
    const { AppShellPluginUiProjectionProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');

    const { ArtifactEncryption } = await import('@/sync/encryption/artifactEncryption');
    const { hashArtifactBinaryContent, openArtifactBinaryContent, sealArtifactBinaryContent } = await import('@/sync/domains/artifacts/artifactBinaryContent');
    const bytes = new Uint8Array(Buffer.from('UEsDBBQAAAAIAACznV3FCVYfVwAAAHYAAAARAAAAd29yZC9kb2N1bWVudC54bWxFzUsOgCAMBNCrEC7AvkHugpaoCZ+mQqq3N8WFmzeLSWa8ALZtlFS7uUuuF8hiB1eQxmiDF1gbPpqksNJDy5jYcOrxrAkNRY47Rzq801blKU2/Bfc/hRdQSwECFAMUAAAACAAAs51dxQlWH1cAAAB2AAAAEQAAAAAAAAAAAAAAgAEAAAAAd29yZC9kb2N1bWVudC54bWxQSwUGAAAAAAEAAQA/AAAAhgAAAAAA', 'base64'));
    const encryption = mode === 'e2ee' ? new ArtifactEncryption(new Uint8Array(32).fill(42)) : null;
    const content = await sealArtifactBinaryContent(bytes, mode, encryption);
    const reference = { blobId: '4a294370-7575-4e56-9220-ea2c06025f32', sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes),
        mime: mode === 'plain' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'text/plain' };
    const readBytes = vi.fn(async (id, selected) => {
        expect(id).toBe('kept-result');
        expect(selected).toEqual(reference);
        return await openArtifactBinaryContent({ reference: selected, content, mode, encryption });
    });
    const { ArtifactBinaryBody } = await import('./ArtifactBinaryBody');
    const screen = await renderWithAppProviders(<AppShellPluginUiProjectionProvider><ArtifactBinaryBody artifactId="kept-result" bodyVersion={2}
        name={mode === 'plain' ? 'Quarterly report' : 'Quarterly report.docx'}
        reference={reference} readBytes={readBytes} scope={scope} /></AppShellPluginUiProjectionProvider>);
    try {
        await vi.waitFor(() => expect(screen.tree.root.findAllByProps({ testID: 'document-preview-page' }).length,
            JSON.stringify(screen.tree.toJSON())).toBeGreaterThan(0));
        const { PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces/PluginSurfaceHost');
        expect(screen.tree.root.findByType(PluginSurfacePlacementHost).props.launchInput).toMatchObject({
            ref: { kind: 'artifact', handle: expect.stringMatching(/^artifact_/) },
            source: { kind: 'artifact', artifactId: 'kept-result', revision: '2' },
        });
        expect(screen.tree.root.findAllByProps({ testID: 'artifact:download' }).length).toBeGreaterThan(0);
        expect(readBytes).toHaveBeenCalledTimes(1);
        expect(machineRequests).not.toHaveBeenCalled();
    } finally { await screen.unmount(); }
}, 30_000);

// Two persisted editions: the original contains two equal paragraphs; the current one changes the second.
const storedWordEditions = [
    'UEsDBBQAAAAIAKq9nV0ovKs3hQAAAOUAAAARAAAAd29yZC9kb2N1bWVudC54bWylj0EKAyEMRa8ic4DJ0EUXMnXZE/QCVtNRmBiJFju3rxZKD9DNC+H9EP7atGf3JExVvWhPRbfLFGrNGqC4gGTLzBlTdw8WsrWvskFj8VnYYSkxbbTDaVnOQDamyaxN39kfY+YBGajmFlARYu15FYvipK4SvT3mFYYelA/zP5fwfQ6/YuYNUEsBAhQDFAAAAAgAqr2dXSi8qzeFAAAA5QAAABEAAAAAAAAAAAAAAIABAAAAAHdvcmQvZG9jdW1lbnQueG1sUEsFBgAAAAABAAEAPwAAALQAAAAAAA==',
    'UEsDBBQAAAAIAKq9nV2D+otAkAAAAOkAAAARAAAAd29yZC9kb2N1bWVudC54bWx9j0EOwjAMBL8S9QF1xYFDVHrkBf1AaEwbqY4jxyX09zRIiBNcZmXtruTti/U8bYRRzZPWmG25NItqsgB5WpBcbjlhPLw7Czk9TpmhsPgkPGHOIc60wqnrzkAuxGboi72x36umCqnQYVzQEKIeeROy4WiuErzb2x6qXSlvpn9N4gd6o2zGDfOPNnwegO+44QVQSwECFAMUAAAACACqvZ1dg/qLQJAAAADpAAAAEQAAAAAAAAAAAAAAgAEAAAAAd29yZC9kb2N1bWVudC54bWxQSwUGAAAAAAEAAQA/AAAAvwAAAAAA',
] as const;

const officeFixtures = {
    docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        editions: storedWordEditions.map(encoded => Buffer.from(encoded, 'base64')) },
    xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        files: ['fixtures/office/workbook-review-before.xlsx', 'fixtures/office/workbook-review-after.xlsx'] },
    pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        files: ['office/fixtures/several-paragraphs.pptx', 'office/fixtures/a.pptx'] },
};

it.each(formats.flatMap(format => (['plain', 'e2ee'] as const).map(mode => ({ format, mode }))))(
    'reads and downloads exact current and earlier $format editions with the source Machine offline in a $mode Account',
    async ({ format, mode }) => {
    const { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
    const { encodeBase64 } = await import('@/encryption/base64');
    const { Encryption } = await import('@/sync/encryption/encryption');
    const { ArtifactEncryption } = await import('@/sync/encryption/artifactEncryption');
    const { hashArtifactBinaryContent, sealArtifactBinaryContent } = await import('@/sync/domains/artifacts/artifactBinaryContent');
    const secret = mode === 'e2ee' ? new Uint8Array(32).fill(42) : undefined;
    const dataKey = new Uint8Array(32).fill(72);
    const codec = secret ? new ArtifactEncryption(dataKey) : null;
    const dataEncryptionKey = secret
        ? encodeBase64(await (await Encryption.create(secret)).encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }))
        : ARTIFACT_PLAIN_DATA_KEY_MARKER;
    const artifactId = `returned-${format}`;
    const originalMachineId = 'original-computer';
    // A person can name a result as they like; the file's own type still says Office.
    const title = mode === 'plain' ? 'Kept result' : `Kept result.${format}`;
    const fixture = officeFixtures[format];
    const editions = 'files' in fixture ? await Promise.all(fixture.files.map(file =>
        readFile(resolve(import.meta.dirname, '../../../../../packages/plugins/document-previews/test', file)))) : fixture.editions;
    const { sealArtifactPrivateRevisionMetadata } = await import('@/sync/domains/artifacts/accountArtifactEnvelope');
    const provenanceKey = secret ? new Uint8Array(32).fill(91) : null;
    const provenanceDataEncryptionKey = secret && provenanceKey
        ? encodeBase64(await (await Encryption.create(secret)).encryptEncryptionKey(provenanceKey, { suite: 'legacy', purpose: 'artifact' }))
        : null;
    const ownerAccountId = 'account-a';
    const path = `/v1/artifacts/${artifactId}`;
    const [older, current] = await Promise.all(editions.map(async (edition, index) => {
        const bytes = new Uint8Array(edition);
        const bodyVersion = index + 2;
        const blobId = `4a294370-7575-4e56-9220-ea2c06025f3${bodyVersion}`;
        const reference = { blobId, sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes),
            mime: fixture.mime };
        const provenance = await sealArtifactPrivateRevisionMetadata({ mode, artifactId, bodyVersion, dataKey: provenanceKey, contentDataKey: dataKey,
            provenance: { savedBy: { kind: 'person', accountId: ownerAccountId },
                source: { machineId: originalMachineId, rootPath: '/work', path: `/work/${title}`, sha: reference.sha256 } } });
        const stored = codec ? await codec.encryptBody({ body: reference }) : encodePlainArtifactStoredContent({ body: reference });
        const content = await sealArtifactBinaryContent(bytes, mode, codec);
        return { bodyVersion, bytes, blobId, stored, content, provenance };
    }));
    if (!older || !current) throw new Error('Expected two kept editions');
    const header = { kind: 'artifact.legacy', title };
    const artifact: Artifact = {
        id: artifactId, ownerAccountId, access: 'owner', publicAudience: 'none', encryptionMode: mode,
        header: codec ? await codec.encryptHeader(header) : encodePlainArtifactStoredContent(header),
        body: current.stored, headerVersion: 3, bodyVersion: current.bodyVersion, dataEncryptionKey,
        seq: 3, createdAt: 1, updatedAt: 3_000, provenance: current.provenance, provenanceDataEncryptionKey,
    };
    const excludedArtifacts: Artifact[] = [];
    if (format === 'xlsx' && mode === 'plain') {
        const macrosId = 'returned-macros';
        excludedArtifacts.push({ ...artifact, id: macrosId, header: encodePlainArtifactStoredContent({ ...header, title: 'Prices.xlsx' }),
            body: encodePlainArtifactStoredContent({ body: { blobId: current.blobId, sizeBytes: current.bytes.length,
                sha256: hashArtifactBinaryContent(current.bytes), mime: 'application/vnd.ms-excel.sheet.macroEnabled.12' } }),
            provenance: await sealArtifactPrivateRevisionMetadata({ mode, artifactId: macrosId, bodyVersion: current.bodyVersion, dataKey: null,
                provenance: { savedBy: { kind: 'person', accountId: ownerAccountId }, source: { machineId: originalMachineId,
                    rootPath: '/work', path: '/work/Prices.xlsx', sha: hashArtifactBinaryContent(current.bytes) } } }),
        });
    }
    if (format === 'docx' && mode === 'plain') {
        const notesId = 'returned-notes';
        const notesTitle = 'Kept notes.txt';
        const readOnlyId = 'returned-read-only';
        const fromOfflineComputer = (id: string, name: string) => sealArtifactPrivateRevisionMetadata({
            mode, artifactId: id, bodyVersion: current.bodyVersion, dataKey: null,
            provenance: { savedBy: { kind: 'person', accountId: ownerAccountId },
                source: { machineId: originalMachineId, rootPath: '/work', path: `/work/${name}`, sha: hashArtifactBinaryContent(current.bytes) } },
        });
        excludedArtifacts.push(
            { ...artifact, id: readOnlyId, access: 'view', ownerAccountId: 'other-account',
                provenance: await fromOfflineComputer(readOnlyId, title) },
            { ...artifact, id: notesId, header: encodePlainArtifactStoredContent({ ...header, title: notesTitle }),
                body: encodePlainArtifactStoredContent({ body: 'Retained plain text' }),
                provenance: await fromOfflineComputer(notesId, notesTitle) },
        );
    }
    const features = createRootLayoutFeaturesResponse({ features: { plugins: {
        enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } },
    } } });
    const sourceMachine = (online: boolean) => createMachineFixture({
        id: originalMachineId, presenceProtocolVersion: 1, active: online, activeAt: online ? Date.now() : 0,
    });
    const writeRequests = vi.fn(() => ({ status: 500, body: { error: 'Unexpected Artifact write' } }));
    await account.restore({ features, machines: [sourceMachine(false)],
        e2eeSecret: secret, httpAnswers: {
        'POST /v1/artifacts': { select: writeRequests },
        'POST /v1/artifacts/content/upload': { select: writeRequests },
        [`GET ${path}`]: { body: artifact },
        ...Object.fromEntries(excludedArtifacts.map(row => [`GET /v1/artifacts/${row.id}`, { body: row }])),
        ...Object.fromEntries(excludedArtifacts.map(row =>
            [`GET /v1/artifacts/${row.id}/blobs/${current.blobId}`, { body: { blobId: current.blobId, content: current.content } }])),
        'POST /v1/artifacts/read': {
            select: async input => ({ body: await createArtifactReadBatchHttpResponse(input, id => id === artifactId
                ? { artifactId, ok: true, artifact, recipientCensus: mode === 'plain' ? null : {
                    artifactId, ownerAccountId, access: 'owner', encryptionMode: mode,
                    dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, recipients: [],
                    provenanceDataEncryptionKey, callerProvenanceDataEncryptionKey: provenanceDataEncryptionKey,
                } }
                : excludedArtifacts.find(row => row.id === id)
                    ? { artifactId: id, ok: true, artifact: excludedArtifacts.find(row => row.id === id)!, recipientCensus: null }
                    : { artifactId: id, ok: false, status: 404 }).json() }),
        },
        [`GET ${path}/revisions/${older.bodyVersion}`]: { body: {
            bodyVersion: older.bodyVersion, body: older.stored, sizeBytes: older.bytes.length, createdAt: 2_000,
            provenance: older.provenance,
        } },
        ...Object.fromEntries([older, current].map(({ blobId, content }) => [`GET ${path}/blobs/${blobId}`, { body: { blobId, content } }])),
    } });
    onTestFinished(() => account.reset());
    saved.length = 0;
    machineRequests.mockClear();
    const { ensureBundledPluginUiDeclarationsLoaded, replacePluginAccountAvailabilityProjection } =
        await import('@/sync/domains/plugins/availability/projection');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    await ensureBundledPluginUiDeclarationsLoaded();
    replacePluginAccountAvailabilityProjection({ scope,
        snapshot: { availabilityCursor: 99, materializations: [], snapshots: [], intentReads: [], inventoryComplete: true } });
    const { AppShellPluginUiProjectionProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');

    const { ArtifactDetailScreen } = await import('@/app/(app)/artifacts/[id]');
    const { ModalProvider } = await import('@/modal/ModalProvider');
    const { PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces/PluginSurfaceHost');
    for (const row of excludedArtifacts) {
        navigation.params = { id: row.id };
        const screen = await renderScreen(<AppShellPluginUiProjectionProvider><ModalProvider><ArtifactDetailScreen /></ModalProvider></AppShellPluginUiProjectionProvider>);
        try {
            await waitForHomeGovernance(() => {
                if (row.id !== 'returned-notes') expect(screen.findByTestId('document-preview-page')).not.toBeNull();
                else expect(screen.getTextContent()).toContain('Retained plain text');
            });
            expect(screen.findByTestId('office-computer-off')).toBeNull();
        } finally { await screen.unmount(); }
    }
    const place = {
        docx: { format: 'docx', paragraph: 1, text: '' },
        xlsx: { format: 'xlsx', sheet: 'Prices', range: 'B6' },
        pptx: { format: 'pptx', slide: 0 },
    }[format];
    const editedPlace = { place, sha256: hashArtifactBinaryContent(older.bytes) };
    for (const edition of [older, current]) {
        navigation.params = { id: artifactId, ...(edition === older ? { bodyVersion: String(older.bodyVersion) } : {}),
            filePosition: JSON.stringify({ pluginId: 'happier.document-previews', position: editedPlace }) };
        const screen = await renderScreen(<AppShellPluginUiProjectionProvider><ModalProvider><ArtifactDetailScreen /></ModalProvider></AppShellPluginUiProjectionProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-preview-page'),
                screen.getTextContent()).not.toBeNull());
            const { binding, launchInput } = screen.findByType(PluginSurfacePlacementHost).props;
            expect(launchInput).toMatchObject({
                source: { kind: 'artifact', artifactId, revision: String(edition.bodyVersion) },
            });
            // At the version the edit made its place is the edit's own; any other version says that it was changed since.
            expect(launchInput).toHaveProperty('fileViewerPosition', editedPlace);
            expect(screen.findByTestId('document-preview-changed-since-edit') !== null).toBe(edition === current);
            expect(await binding?.openableContent?.stat()).toMatchObject({
                status: 'ready', revision: `artifact:${edition.bodyVersion}:${hashArtifactBinaryContent(edition.bytes)}`,
            });
            await screen.pressByTestIdAsync('artifact:download');
            await waitForHomeGovernance(() => expect(saved.at(-1)).toEqual(edition.bytes));
            const away = 'office-computer-off';
            const choose = 'office-choose-computer';
            if (edition === older) {
                expect(screen.findByTestId('artifact:earlierVersion')).not.toBeNull();
                expect(screen.findByTestId(away)).toBeNull();
            } else {
                await waitForHomeGovernance(() => expect(screen.findByTestId(away)).not.toBeNull());
                // Somebody can still type in a kept file, so the line names only what waits for the computer.
                expect(screen.getTextContent()).toContain('An agent can change this file once it’s on.');
                expect(screen.getTextContent()).not.toContain('You can read, share and download.');
                expect(screen.findByTestId(choose)).toBeNull();
                if (format === 'docx' && mode === 'plain') {
                    const laptop = createMachineFixture({ id: 'laptop', presenceProtocolVersion: 1, activeAt: Date.now() });
                    await act(async () => { await publishMachineInventoryForTest(scope, [sourceMachine(false), laptop]); });
                    await waitForHomeGovernance(() => expect(screen.findByTestId(choose)).not.toBeNull());
                    const { router } = await import('expo-router');
                    const push = vi.mocked(router.push);
                    push.mockClear();
                    // The page beside a kept file says what is pointed at in the version it shows.
                    const pointed = { attachmentLocalId: 'office-selection', value: { key: 'second-paragraph', presentation: { label: 'Paragraph 2' },
                        value: { address: { v: 1, source: { kind: 'artifact', artifactId, revision: String(edition.bodyVersion) },
                            sha256: hashArtifactBinaryContent(edition.bytes), place, label: 'Paragraph 2' }, outline: [], cells: [] } } };
                    const { binding: shown } = screen.findByType(PluginSurfacePlacementHost).props;
                    shown!.fileHead!.bind(() => true, () => true).handlers.setHead({ version: 1, requestId: 'pointed', method: 'setHead',
                        payload: { head: { mode: 'view', selection: pointed } } } as Parameters<NonNullable<ReturnType<NonNullable<NonNullable<typeof shown>['fileHead']>['bind']>['handlers']['setHead']>>[0]);
                    await screen.pressByTestIdAsync(choose);
                    const use = 'office-computer-choice-use';
                    await waitForHomeGovernance(() => expect(screen.findByTestId(use)?.props.disabled).toBe(false));
                    await screen.pressByTestIdAsync(use);
                    await waitForHomeGovernance(() => expect(screen.findByTestId(use)).toBeNull());
                    const href = push.mock.lastCall?.[0];
                    expect(href).toMatchObject({ pathname: '/new', params: { machineId: 'laptop', draftServerId: scope.serverId } });
                    if (typeof href !== 'object' || typeof href.params?.draftId !== 'string') throw new Error('Missing draft route');
                    const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
                    const { buildComposerEntityReferenceSelection } = await import('@/sync/domains/input/composerReferenceSelection');
                    const reference = buildComposerEntityReferenceSelection('artifact', artifactId, title);
                    const draft = readNewSessionDraftFromRepository({ scope, draftId: href.params.draftId });
                    expect(draft?.input.trimEnd()).toBe(reference.token);
                    expect(draft?.composerAttachmentSeeds).toEqual([expect.objectContaining({ pluginId: 'happier.document-previews', ...pointed })]);
                    expect(writeRequests).not.toHaveBeenCalled();
                    await act(async () => { await publishMachineInventoryForTest(scope, [sourceMachine(true), laptop]); });
                    await waitForHomeGovernance(() => expect(screen.findByTestId(away)).toBeNull());
                }
            }
        } finally { await screen.unmount(); }
    }
    expect(saved).toEqual([older.bytes, current.bytes]);
    expect(machineRequests).not.toHaveBeenCalled();
}, 30_000);

/** A deck of four versions on its own page; the test says what the Home answers and when. */
async function openFollowedDeck(mode: 'plain' | 'e2ee', shared = false) {
    const { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
    const { encodeBase64 } = await import('@/encryption/base64');
    const { Encryption } = await import('@/sync/encryption/encryption');
    const { ArtifactEncryption } = await import('@/sync/encryption/artifactEncryption');
    const { hashArtifactBinaryContent, sealArtifactBinaryContent } = await import('@/sync/domains/artifacts/artifactBinaryContent');
    const artifactId = 'followed-deck';
    const fixture = officeFixtures.pptx;
    const secret = mode === 'e2ee' ? new Uint8Array(32).fill(42) : undefined;
    const dataKey = new Uint8Array(32).fill(72);
    const codec = secret ? new ArtifactEncryption(dataKey) : null;
    const dataEncryptionKey = secret
        ? encodeBase64(await (await Encryption.create(secret)).encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }))
        : ARTIFACT_PLAIN_DATA_KEY_MARKER;
    const header = { kind: 'artifact.legacy', title: 'Followed.pptx' };
    const files = await Promise.all([...fixture.files, ...fixture.files].map(async file =>
        new Uint8Array(await readFile(resolve(import.meta.dirname, '../../../../../packages/plugins/document-previews/test', file)))));
    const editions = await Promise.all(files.map(async (bytes, index) => {
        const bodyVersion = index + 2;
        const reference = { blobId: `4a294370-7575-4e56-9220-ea2c06025f4${bodyVersion}`, sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes), mime: fixture.mime };
        const row: Artifact = { id: artifactId, ownerAccountId: shared ? 'account-b' : 'account-a', access: shared ? 'view' : 'owner', publicAudience: 'none', encryptionMode: mode,
            header: codec ? await codec.encryptHeader(header) : encodePlainArtifactStoredContent(header),
            body: codec ? await codec.encryptBody({ body: reference }) : encodePlainArtifactStoredContent({ body: reference }),
            headerVersion: bodyVersion, bodyVersion, dataEncryptionKey, seq: bodyVersion, createdAt: 1, updatedAt: bodyVersion };
        return { row, reference, content: await sealArtifactBinaryContent(bytes, mode, codec), revision: `artifact:${bodyVersion}:${reference.sha256}` };
    }));
    const home: { stored: Artifact | null; reading?: Promise<void>; refusal?: { status: number; body: object }; changes: object[] } = { stored: editions[0]!.row, changes: [] };
    let socket: Socket | undefined;
    const path = `/v1/artifacts/${artifactId}`;
    const features = createRootLayoutFeaturesResponse({ features: { plugins: {
        enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } },
    } } });
    await account.restore({ features, machines: [], e2eeSecret: secret, captureSocket: port => { socket = port; }, httpAnswers: {
        'GET /v2/cursor': { select: () => ({ body: { cursor: home.changes.length, changesFloor: 0 } }) },
        'GET /v2/changes': { select: (_input, request) => {
            const after = Number(new URL(request.url).searchParams.get('after') ?? 0);
            return { body: { changes: home.changes.slice(after), nextCursor: home.changes.length } };
        } },
        [`GET ${path}`]: { select: async () => {
            await home.reading;
            return home.refusal ?? (home.stored ? { body: home.stored } : { status: 404, body: { error: 'Artifact not found' } });
        } },
        'POST /v1/artifacts/read': { select: async input => {
            await home.reading;
            const { stored } = home;
            return home.refusal ?? { body: await createArtifactReadBatchHttpResponse(input, id => id === artifactId && stored
                ? { artifactId, ok: true, artifact: stored, recipientCensus: mode === 'plain' ? null : {
                    artifactId, ownerAccountId: 'account-a', access: 'owner', encryptionMode: mode, dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey,
                    recipients: [], provenanceDataEncryptionKey: null, callerProvenanceDataEncryptionKey: null,
                } } : { artifactId: id, ok: false, error: 'artifact_not_found', status: 404, retryable: false }).json() };
        } },
        ...Object.fromEntries(editions.map(({ reference, content }) => [`GET ${path}/blobs/${reference.blobId}`, { select: () => home.stored
            ? { body: { blobId: reference.blobId, content } } : { status: 404, body: { error: 'Artifact not found' } } }])),
    } });
    onTestFinished(() => account.reset());
    const { ensureBundledPluginUiDeclarationsLoaded, replacePluginAccountAvailabilityProjection } =
        await import('@/sync/domains/plugins/availability/projection');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    await ensureBundledPluginUiDeclarationsLoaded();
    replacePluginAccountAvailabilityProjection({ scope,
        snapshot: { availabilityCursor: 99, materializations: [], snapshots: [], intentReads: [], inventoryComplete: true } });
    const { AppShellPluginUiProjectionProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const { ArtifactDetailScreen } = await import('@/app/(app)/artifacts/[id]');
    const { ModalProvider } = await import('@/modal/ModalProvider');
    const { PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces/PluginSurfaceHost');
    const { storage } = await import('@/sync/domains/state/storage');
    navigation.params = { id: artifactId };
    const screen = await renderScreen(<AppShellPluginUiProjectionProvider><ModalProvider><ArtifactDetailScreen /></ModalProvider></AppShellPluginUiProjectionProvider>);
    onTestFinished(() => screen.unmount());
    await waitForHomeGovernance(() => expect(screen.findByTestId('document-preview-page'), screen.getTextContent()).not.toBeNull());
    return {
        screen, home, editions,
        pages: () => screen.findAllByType(PluginSurfacePlacementHost),
        page: () => screen.findByType(PluginSurfacePlacementHost).props,
        async arrives(edition: typeof editions[number], access: 'owner' | 'view' = 'owner') {
            home.stored = { ...edition.row, access };
            const known = storage.getState().artifacts[artifactId];
            if (!known?.isDecrypted) throw new Error('The opened file is in the inventory');
            // A newer version is announced before its content is read.
            await act(async () => { storage.getState().updateArtifact({ ...known, access, headerVersion: edition.row.headerVersion,
                bodyVersion: edition.row.bodyVersion, seq: edition.row.seq, updatedAt: edition.row.updatedAt, body: undefined }); });
        },
        /** The Home's own notice after a share is removed: a wake without content, then the change in the feed. */
        async shareRemoved() {
            home.changes.push({ cursor: home.changes.length + 1, kind: 'artifact', entityId: artifactId, changedAt: 1, hint: null });
            if (!socket?.listenersAny().length) throw new Error('The App listens to its Home');
            await act(async () => { await Promise.all(socket!.listenersAny().map(listener => listener('update', { id: 'share-removed', seq: home.changes.length,
                createdAt: 1, body: { t: 'account-change', changeKinds: ['artifact'], entityIds: [artifactId] } }))); });
        },
        async takenAway() {
            home.stored = null;
            await act(async () => { storage.getState().deleteArtifact(artifactId); });
        },
    };
}

it.each(['plain', 'e2ee'] as const)('keeps the page of a kept file through later versions in a %s Account, and ends it when the file is taken away', async mode => {
    const { screen, home, editions, page, pages, arrives, takenAway } = await openFollowedDeck(mode);
    const opened = page();
    const content = opened.binding!.openableContent!;
    await expect(content.stat()).resolves.toMatchObject({ revision: editions[0]!.revision });

    // The hosted page is the boundary here: it watches the file it was given.
    let told = 0;
    const stop = content.watch!(() => { told += 1; });
    const answer = createDeferred<void>();
    home.reading = answer.promise;
    await arrives(editions[1]!);
    expect(pages(), 'the page stands while the next version is read').toHaveLength(1);
    await act(async () => { answer.resolve(); });
    await waitForHomeGovernance(() => expect(told).toBe(1));
    expect(page().binding).toBe(opened.binding);
    expect(page().launchInput).toBe(opened.launchInput);
    await expect(content.stat()).resolves.toMatchObject({ status: 'ready', revision: editions[1]!.revision });

    // A page that doesn't watch is replaced by one on the newest version, as before.
    stop();
    await arrives(editions[2]!);
    await waitForHomeGovernance(() => expect(page().binding).not.toBe(opened.binding));
    await expect(page().binding!.openableContent!.stat()).resolves.toMatchObject({ revision: editions[2]!.revision });
    await expect(content.stat()).resolves.toEqual({ status: 'cancelled' });

    // Taken away while its next version is being read: that version is never shown and the page ends.
    const last = page().binding!.openableContent!;
    let toldLast = 0;
    last.watch!(() => { toldLast += 1; });
    const late = createDeferred<void>();
    home.reading = late.promise;
    await arrives(editions[3]!);
    expect(pages()).toHaveLength(1);
    await takenAway();
    expect(pages()).toHaveLength(0);
    await act(async () => { late.resolve(); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:notFound'), screen.getTextContent()).not.toBeNull());
    expect(pages()).toHaveLength(0);
    expect(toldLast).toBe(0);
    await expect(last.stat()).resolves.toEqual({ status: 'cancelled' });
}, 30_000);

it.each([
    { status: 500, error: 'Failed to get artifact', stays: true },
    { status: 503, error: 'artifact_content_unavailable', stays: true },
    { status: 503, error: 'database_transaction_timeout', transactionOutcome: 'rolled_back', stays: true },
    { status: 401, error: 'Unauthorized', stays: false },
    { status: 403, error: 'artifact_access_forbidden', stays: false },
    { status: 403, error: 'team_authentication_required', stays: false },
    { status: 403, error: 'team_authentication_unavailable', stays: false },
    { status: 404, error: 'Artifact not found', stays: false },
    { status: 409, error: 'artifact_content_unavailable', stays: false },
])('leaves the drawn version of a kept file there only when nobody was refused the next one ($status $error)', async ({ stays, status, ...body }) => {
    const { screen, home, editions, page, pages, arrives } = await openFollowedDeck('plain');
    const { t } = await import('@/text');
    const { binding } = page();
    const content = binding!.openableContent!;
    content.watch!(() => {});
    home.refusal = { status, body: { ...body, statusCode: status } };
    await arrives(editions[1]!);
    if (!stays) {
        await waitForHomeGovernance(() => expect(pages()).toHaveLength(0));
        await expect(content.stat()).resolves.toEqual({ status: 'cancelled' });
        return;
    }
    await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:bodyFailed')).not.toBeNull());
    expect(pages()).toHaveLength(1);
    expect(page().binding).toBe(binding);
    expect(screen.getTextContent()).toContain(t('artifacts.browser.newerNotShown'));
    await expect(content.stat()).resolves.toMatchObject({ status: 'ready', revision: editions[0]!.revision });
    home.refusal = undefined;
    await screen.pressByTestIdAsync('artifact:bodyFailed-action');
    await waitForHomeGovernance(() => expect(screen.findByTestId('artifact:bodyFailed')).toBeNull());
    expect(page().binding).toBe(binding);
    await expect(content.stat()).resolves.toMatchObject({ status: 'ready', revision: editions[1]!.revision });
}, 30_000);

it('ends the page of a shared file when its share is removed between a later version and that version’s file', async () => {
    const { screen, home, editions, page, pages, arrives, shareRemoved } = await openFollowedDeck('plain', true);
    const content = page().binding!.openableContent!;
    let told = 0;
    content.watch!(() => { told += 1; });
    await arrives(editions[1]!, 'view');
    await waitForHomeGovernance(() => expect(told).toBe(1));
    home.stored = null;
    await expect(content.stat()).resolves.toMatchObject({ status: 'unavailable' });
    expect(pages()).toHaveLength(1);
    await shareRemoved();
    await waitForHomeGovernance(() => expect(pages(), screen.getTextContent()).toHaveLength(0));
    await expect(content.stat()).resolves.toEqual({ status: 'cancelled' });
}, 30_000);

it('gives an editor who becomes a reader a page without Save, and Save again once they may edit', async () => {
    const { editions, page, arrives } = await openFollowedDeck('plain');
    const shown = () => page().binding!.openableContent!;
    expect(shown().save).toBeDefined();
    shown().watch!(() => {});
    for (const [index, access] of [[1, 'view'], [2, 'owner']] as const) {
        await arrives(editions[index]!, access);
        await waitForHomeGovernance(async () => {
            expect(shown().save !== undefined).toBe(access === 'owner');
            await expect(shown().stat()).resolves.toMatchObject({ status: 'ready', revision: editions[index]!.revision });
        });
        shown().watch!(() => {});
    }
}, 30_000);

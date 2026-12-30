import * as React from 'react';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { renderWithAppProviders } from '@/dev/testkit/render/renderWithAppProviders';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createArtifactReadBatchHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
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

beforeAll(async () => {
    // The page loads this host on demand; loading its code isn't part of opening a file.
    await import('@/components/plugins/surfaces/PluginSurfaceHost');
    const { manifest: source } = await import('@happier-dev/plugins-document-previews/manifest');
    const { ui, openableContentViewers } = source.contributes;
    const views = ui.views.filter(view => view.id === 'docx-app-file' && view.target.kind === 'app')
        .map(view => ({ ...view, renderer: 'docx' }));
    const manifest = PluginPortableReleaseManifestV1Schema.parse({ ...source, contributes: { ...source.contributes,
        ui: { ...ui, views, renderers: ui.renderers.filter(renderer => renderer.id === 'docx') },
        openableContentViewers: openableContentViewers.filter(viewer => views.some(view => view.id === viewer.destination)),
    } });
    const repoRoot = resolve(import.meta.dirname, '../../../../..');
    const pluginRoot = join(repoRoot, 'packages/plugins/document-previews');
    const { buildUniversalPluginUiArtifacts } = await import('../../../../../packages/plugin-sdk/src/ui/build/buildUniversalUiArtifacts');
    const { sourcePluginUiBuildOptions } = await import('../../../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs');
    const scratch = await mkdtemp(join(tmpdir(), 'happier-kept-word-viewer-'));
    const restores: (() => void)[] = [];
    try {
        const manifestPath = join(scratch, 'plugin.json');
        await writeFile(manifestPath, JSON.stringify(manifest));
        const built = await buildUniversalPluginUiArtifacts(pluginRoot, manifestPath, {
            ...(await sourcePluginUiBuildOptions({ repoRoot })), outputDir: join(scratch, 'artifacts'),
        });
        const graph = built.manifest.entries.find(entry => entry.artifactId === 'docx' && entry.tier === 'reactNative');
        if (!graph || graph.tier !== 'reactNative') throw new Error('Expected the bundled Word renderer');
        for (const specifier of graph.executable.hostModules ?? []) {
            if (specifier.startsWith('@happier-dev/')) restores.push(await loadVitestPackageForNodeRequire(specifier));
        }
        const { Asset } = await import('expo-asset');
        const { File } = await import('expo-file-system');
        const files = await Promise.all(graph.files.map(async (entry, index) => {
            const asset = 122426 + index;
            const uri = `file:///kept-word-${asset}.bundle`;
            const file = new File(uri);
            file.writeSync(await readFile(join(built.artifactsRoot, entry.relativePath)));
            restores.push(() => file.delete());
            return { relativePath: entry.relativePath, asset, uri };
        }));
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
            displayName: 'Document previews', normalizedManifest: manifest, artifactGraphs: [graph],
            entriesById: projectPluginPortableUiDeclarationsV1(manifest, [graph]),
        }]));
        restores.push(installBundledPluginUiArtifactsForTests([{ pluginId: manifest.id, artifactId: graph.artifactId,
            tier: graph.tier, digest: graph.digest, releaseVersion: manifest.version, artifactGraph: graph, files }]));
    } catch (error) {
        for (const restore of restores.reverse()) restore();
        throw error;
    } finally { await rm(scratch, { recursive: true, force: true }); }
    return () => { for (const restore of restores.reverse()) restore(); };
}, 30_000);

it.each(['plain', 'e2ee'] as const)('opens a retained Word file with every Machine offline in a %s Account', async mode => {
    const { ensureBundledPluginUiDeclarationsLoaded, replacePluginAccountAvailabilityProjection, readPluginAccountAvailability } =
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
    const accountLifetime = captureActiveServerAccountScopeLifetime()!;
    const { scope } = accountLifetime;
    replacePluginAccountAvailabilityProjection({ scope,
        snapshot: { availabilityCursor: 99, materializations: [], snapshots: [], intentReads: [], inventoryComplete: true } });
    const projection = readPluginAccountAvailability(scope).readAccountUiProjection();
    if (!projection) throw new Error('The Account has no App declarations');
    const { createInstalledPluginUiReactNativeRuntimeProjectionSource } = await import('@/components/plugins/reactNative/projectionInvalidation');
    const runtime = createInstalledPluginUiReactNativeRuntimeProjectionSource();
    runtime.update({ projection, accountLifetime, isCurrent: accountLifetime.isCurrent });
    onTestFinished(() => runtime.dispose());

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
    const screen = await renderWithAppProviders(<ArtifactBinaryBody artifactId="kept-result" bodyVersion={2}
        name={mode === 'plain' ? 'Quarterly report' : 'Quarterly report.docx'}
        reference={reference} readBytes={readBytes} scope={scope} />);
    try {
        await vi.waitFor(() => expect(screen.tree.root.findAllByProps({ testID: 'document-preview-page' }).length,
            JSON.stringify(screen.tree.toJSON())).toBeGreaterThan(0));
        const { PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces/PluginSurfaceHost');
        expect(screen.tree.root.findByType(PluginSurfacePlacementHost).props.launchInput).toEqual({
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

it.each(['plain', 'e2ee'] as const)('opens and downloads exact current and older Word editions from the %s Artifact page', async mode => {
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
    const artifactId = 'returned-word';
    const ownerAccountId = 'account-a';
    const path = `/v1/artifacts/${artifactId}`;
    const [older, current] = await Promise.all(storedWordEditions.map(async (encoded, index) => {
        const bytes = new Uint8Array(Buffer.from(encoded, 'base64'));
        const bodyVersion = index + 2;
        const blobId = `4a294370-7575-4e56-9220-ea2c06025f3${bodyVersion}`;
        const reference = { blobId, sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes),
            mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
        const stored = codec ? await codec.encryptBody({ body: reference }) : encodePlainArtifactStoredContent({ body: reference });
        const content = await sealArtifactBinaryContent(bytes, mode, codec);
        return { bodyVersion, bytes, blobId, stored, content };
    }));
    if (!older || !current) throw new Error('Expected two kept editions of the Word file');
    const header = { kind: 'artifact.legacy', title: 'Meeting letter.docx' };
    const artifact: Artifact = {
        id: artifactId, ownerAccountId, access: 'owner', publicAudience: 'none', encryptionMode: mode,
        header: codec ? await codec.encryptHeader(header) : encodePlainArtifactStoredContent(header),
        body: current.stored, headerVersion: 3, bodyVersion: current.bodyVersion, dataEncryptionKey,
        seq: 3, createdAt: 1, updatedAt: 3_000,
    };
    const features = createRootLayoutFeaturesResponse({ features: { plugins: {
        enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } },
    } } });
    await account.restore({ features, machines: [], e2eeSecret: secret, httpAnswers: {
        [`GET ${path}`]: { body: artifact },
        'POST /v1/artifacts/read': {
            select: async input => ({ body: await createArtifactReadBatchHttpResponse(input, id => id === artifactId
                ? { artifactId, ok: true, artifact, recipientCensus: mode === 'plain' ? null : {
                    artifactId, ownerAccountId, access: 'owner', encryptionMode: mode,
                    dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, recipients: [],
                } }
                : { artifactId: id, ok: false, status: 404 }).json() }),
        },
        [`GET ${path}/revisions/${older.bodyVersion}`]: { body: {
            bodyVersion: older.bodyVersion, body: older.stored, sizeBytes: older.bytes.length, createdAt: 2_000,
        } },
        ...Object.fromEntries([older, current].map(({ blobId, content }) => [`GET ${path}/blobs/${blobId}`, { body: { blobId, content } }])),
    } });
    onTestFinished(() => account.reset());
    saved.length = 0;
    machineRequests.mockClear();
    const { ensureBundledPluginUiDeclarationsLoaded, replacePluginAccountAvailabilityProjection, readPluginAccountAvailability } =
        await import('@/sync/domains/plugins/availability/projection');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const accountLifetime = captureActiveServerAccountScopeLifetime()!;
    const { scope } = accountLifetime;
    await ensureBundledPluginUiDeclarationsLoaded();
    replacePluginAccountAvailabilityProjection({ scope,
        snapshot: { availabilityCursor: 99, materializations: [], snapshots: [], intentReads: [], inventoryComplete: true } });
    const projection = readPluginAccountAvailability(scope).readAccountUiProjection();
    if (!projection) throw new Error('The Account has no App declarations');
    const { createInstalledPluginUiReactNativeRuntimeProjectionSource } = await import('@/components/plugins/reactNative/projectionInvalidation');
    const runtime = createInstalledPluginUiReactNativeRuntimeProjectionSource();
    runtime.update({ projection, accountLifetime, isCurrent: accountLifetime.isCurrent });
    onTestFinished(() => runtime.dispose());

    const { ArtifactDetailScreen } = await import('@/app/(app)/artifacts/[id]');
    const { PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces/PluginSurfaceHost');
    for (const edition of [current, older]) {
        navigation.params = { id: artifactId, ...(edition === older ? { bodyVersion: String(older.bodyVersion) } : {}) };
        const screen = await renderScreen(<ArtifactDetailScreen />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-preview-page'),
                screen.getTextContent()).not.toBeNull());
            expect(screen.findByType(PluginSurfacePlacementHost).props.launchInput).toMatchObject({
                source: { kind: 'artifact', artifactId, revision: String(edition.bodyVersion) },
            });
            await screen.pressByTestIdAsync('artifact:download');
            await waitForHomeGovernance(() => expect(saved.at(-1)).toEqual(edition.bytes));
        } finally { await screen.unmount(); }
    }
    expect(saved).toEqual([current.bytes, older.bytes]);
    expect(machineRequests).not.toHaveBeenCalled();
}, 30_000);

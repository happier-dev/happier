import { afterAll, afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { loadVitestPackageForNodeRequire } from '@/dev/vitestRnShim';
import { createHydratedPlainMachineFixture, createMachineFixture, createPlainMachineReadHttpResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { pluginArtifactTransferDaemonState } from '@/dev/testkit/harness/pluginArtifactTransferBoundary';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { PluginContributesV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } from '@/sync/domains/plugins/ui/projectionUnion';
import { createPluginAccountAvailabilityReaderStore } from '@/sync/domains/plugins/availability/reader';
import { BUNDLED_PLUGIN_UI_APP_ARTIFACTS } from '@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { reconcileProjectedPluginUiClientExecutables } from './clientExecutableActivation';
import { createPluginUiExecutableModuleHost } from './executableModuleHost';
import { getPluginUiClientExecutableComposition } from './clientExecutableContributions';
import { resolveProjectedPluginUiClientExecutables } from './clientExecutableProjection';
import { createPluginUiCommonJsLoaderBackend } from './commonJsLoaderBackend';
import { encodeBase64 } from '@/encryption/base64';
import { log } from '@/log';
import { PluginReleaseFactsV1Schema, PluginMachineMaterializationV1Schema } from '@happier-dev/protocol/plugins/availability';
import { DaemonPluginUiArtifactBytesReadRequestSchema, DaemonPluginUiArtifactBytesReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

const assetIo = vi.hoisted(() => ({ read: vi.fn<(id: number) => Promise<Uint8Array>>() }));
const accountByteHome = vi.hoisted(() => ({ homeId: 'srv_account_byte_supplier', accountId: 'account-byte-owner' }));
const rpcIo = vi.hoisted(() => ({ request: vi.fn<(input: Readonly<{
    machineId: string; serverId?: string | null; method: string; payload: unknown;
}>) => Promise<unknown>>(async () => ({ ok: false, code: 'artifact_unavailable', diagnostics: [] })) }));

vi.mock('socket.io-client', async importOriginal => {
    const { createSocketIoClientBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    return createSocketIoClientBoundary(importOriginal);
});

// Each target co-declares a drop target, which consumers read synchronously,
// so these targets keep eager complete-set preparation (Action-only targets load on first use).
function executableBytes(id: number): Uint8Array {
    return new TextEncoder().encode(`exports.activate = api => { api.actions.register('${id === 3 ? 'peer' : 'run'}', async () => 'acme.concurrent-${id}');
        api.dropTargets.register('${id === 3 ? 'peer-drop' : 'drop'}', { resolve: () => ({ status: 'refused', reason: { code: 'fixture', message: 'fixture' } }) }); };`);
}

// Only packaged inventory and asset IO are replaced. Projection, Availability,
// verification, cache materialization and complete-set registration stay real.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', async () => {
    const { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1,
        PluginUiArtifactsManifestEntryV2Schema } = await import('@happier-dev/protocol/plugins/ui');
    return { BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [], BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [1, 2, 3].map(id => {
        const bytes = executableBytes(id);
        const artifactId = id === 3 ? 'peer' : 'action';
        const entry = `react-native/${artifactId}/entry.cjs.bundle`;
        const digest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: entry, bytes }]);
        const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId, tier: 'reactNative', entry,
            files: [{ relativePath: entry, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength }],
            digest, builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
        return { pluginId: `acme.concurrent-${id === 3 ? 1 : id}`, artifactId, tier: 'reactNative', digest, releaseVersion: '1.0.0',
            artifactGraph, files: [{ relativePath: entry, asset: id }] };
    }) };
});
vi.mock('expo-asset', () => ({ Asset: { fromModule: (id: number) => ({
    localUri: `file:///fixture/${id}`, downloadAsync: async () => undefined,
}) } }));
vi.mock('expo-file-system', () => ({ File: class {
    exists = true;
    constructor(private uri: string) {}
    bytes = () => assetIo.read(Number(this.uri.split('/').at(-1)));
} }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    const { createPluginArtifactTransferBoundary } = await import('@/dev/testkit/harness/pluginArtifactTransferBoundary');
    const artifacts = createPluginArtifactTransferBoundary(input => rpcIo.request(input), accountByteHome);
    return createServerScopedMachineRpcBoundaryMock(input => {
        if (artifacts.handles(input.method)) return artifacts.request(input);
        throw new Error(`Unexpected executable Artifact RPC: ${input.method}`);
    });
});

// The desktop's native HTTP host runs Account Actions in the App instead of on a computer.
vi.mock('@/utils/platform/tauri/transferFetch', () => ({
    resolveTauriRuntimeFetch: async () => (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
}));

// Compile the maintained external author fixture once during collection. Its
// bytes are not part of the packaged app inventory or any preseeded cache.
const authoredAccountArtifact = await (async () => {
    const { resolve, join } = await import('node:path');
    const { readFile } = await import('node:fs/promises');
    const { compileUniversalPluginUiCommonJs } = await import('../../../../../../packages/plugin-sdk/src/ui/build/universalCommonJsCompiler');
    const { readWorkspacePackages, packageNameOfSpecifier, resolveWorkspaceSource } = await import('../../../../../../packages/cli-common/sourceRuntimeEntries.mjs');
    const { manifest } = await import('../../../../../../packages/plugin-sdk/fixtures/account-actions/src/index');
    const { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1,
        PluginUiArtifactsManifestEntryV2Schema } = await import('@happier-dev/protocol/plugins/ui');
    const root = resolve(process.cwd(), '../..');
    const projectRoot = join(root, 'packages/plugin-sdk/fixtures/account-actions');
    const packageJson: { exports: Record<string, string> } = JSON.parse(await readFile(join(projectRoot, 'package.json'), 'utf8'));
    const packages = await readWorkspacePackages(root);
    const compiled = await compileUniversalPluginUiCommonJs({ projectRoot,
        entryPath: resolve(projectRoot, packageJson.exports['./happier-plugin-ui/account-runtime']!),
        artifactId: 'account-runtime', requestedExports: ['activateAccount'], exportConditions: ['happier-source'],
        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
    });
    const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: compiled.artifactId, tier: 'reactNative',
        entry: compiled.relativePath, digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: compiled.relativePath, bytes: compiled.bytes }]),
        files: [{ relativePath: compiled.relativePath, digest: computePluginUiArtifactSha256DigestV1(compiled.bytes), byteSize: compiled.bytes.length }],
        builtWith: { bundler: 'esbuild', version: compiled.esbuildVersion }, executable: { exports: compiled.exports }, hostUiApiRange: '^1.0.0' });
    return { manifest, graph, bytes: compiled.bytes, externalSpecifiers: compiled.externalSpecifiers };
})();

const disposeAccountArtifactBridges: (() => void)[] = [];
beforeAll(async () => {
    for (const specifier of authoredAccountArtifact.externalSpecifiers) {
        disposeAccountArtifactBridges.push(await loadVitestPackageForNodeRequire(specifier));
    }
});
afterAll(() => {
    for (const dispose of disposeAccountArtifactBridges) dispose();
});

const concurrentScope = { serverId: 'concurrent-home', accountId: 'concurrent-account' };
beforeEach(async () => {
    // The supplying computer is this Account's own.
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().applyMachines([createHydratedPlainMachineFixture({ id: 'byte-supplier', accountId: concurrentScope.accountId })],
        true, { sourceServerId: concurrentScope.serverId });
});

function fixture(includePeer = false) {
    let current = true;
    const listeners = new Set<() => void>();
    const lifetime: ActiveServerAccountScopeLifetime = {
        scope: concurrentScope,
        isCurrent: () => current,
        onRetire: listener => { listeners.add(listener); return { dispose: () => { listeners.delete(listener); } }; },
    };
    const store = createPluginAccountAvailabilityReaderStore();
    store.replace({ scope: lifetime.scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    let installedPackagesById: PluginUiProjectionModel['installedPackagesById'] = {};
    let actionsById: PluginUiProjectionModel['actionsById'] = {};
    let reactNativeBundlesById: PluginUiProjectionModel['reactNativeBundlesById'] = {};
    let dropTargetsById: PluginUiProjectionModel['dropTargetsById'] = {};
    for (const artifact of BUNDLED_PLUGIN_UI_APP_ARTIFACTS) {
        if (artifact.artifactId === 'peer' && !includePeer) continue;
        const actionId = artifact.artifactId === 'peer' ? 'peer' : 'run';
        const dropId = artifact.artifactId === 'peer' ? 'peer-drop' : 'drop';
        const origin = { machineId: 'byte-supplier', serverId: lifetime.scope.serverId,
            interactionEnabled: true, phase: 'current' as const, executionOrigin: null };
        const action = PluginContributesV2Schema.parse({ actions: [{ id: actionId, title: 'Run', scopes: ['session'],
            surfaces: ['ui'], placementBindings: ['detailsPanel'], dangerLevel: 'safe',
            execution: { target: 'client', client: { artifactId: artifact.artifactId, exportName: 'activate' }, platforms: ['web'] },
        }] }).actions[0]!;
        installedPackagesById = { ...installedPackagesById, [artifact.pluginId]: {
            id: artifact.pluginId, displayName: artifact.pluginId, version: '1.0.0', enabled: true,
            source: { kind: 'bundled', locator: artifact.pluginId },
        } };
        actionsById = { ...actionsById, [`${artifact.pluginId}/${actionId}`]: {
            ...action, pluginId: artifact.pluginId, occurrenceId: `${artifact.pluginId}:current`, available: true,
            [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: origin,
        } };
        const drop = PluginContributesV2Schema.parse({ dropTargets: [{ id: dropId, title: 'Drop', acceptedKinds: ['session'],
            actions: [{ kind: 'host', actionId: 'session.open' }],
            client: { artifactId: artifact.artifactId, exportName: 'activate' }, platforms: ['web'] }] }).dropTargets[0]!;
        dropTargetsById = { ...dropTargetsById, [`${artifact.pluginId}/${dropId}`]: { id: `${artifact.pluginId}/${dropId}`,
            pluginId: artifact.pluginId, pluginVersion: '1.0.0', occurrenceId: `${artifact.pluginId}:current`, definition: drop,
            [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: origin } };
        for (const contributionId of [actionId, `dropTargets/${dropId}`]) {
            reactNativeBundlesById = { ...reactNativeBundlesById, [`reactNativeBundle:${artifact.pluginId}:${contributionId}`]: {
                id: `reactNativeBundle:${artifact.pluginId}:${contributionId}`, pluginId: artifact.pluginId, contributionKind: 'reactNativeBundle',
                contributionId, generatedOwnerKind: 'clientContribution', artifactGraph: artifact.artifactGraph,
                executionOrigin: null, artifactSelectionOwner: 'daemonProjection',
                runtime: { decision: { state: 'load' }, loadPolicy: { source: 'installedArtifact' }, cacheIdentity: { artifactDigest: artifact.digest } },
                [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: origin,
            } };
        }
    }
    const model: PluginUiProjectionModel = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1,
        installedPackagesById, actionsById, dropTargetsById, reactNativeBundlesById };
    const host = createPluginUiExecutableModuleHost();
    const input = { actionProjection: { projection: model }, platform: 'web' as const, executableHost: host,
        reader: store.bind(lifetime.scope), accountLifetime: lifetime, loaderBackend: createPluginUiCommonJsLoaderBackend() };
    const composition = getPluginUiClientExecutableComposition(host);
    const targets = resolveProjectedPluginUiClientExecutables(input);
    return { input, availability: store, get loaded() { return targets.filter(target => composition.read({ family: 'actions',
        pluginId: target.pluginId, localId: target.cacheIdentity.artifactId === 'peer' ? 'peer' : 'run', occurrenceId: target.occurrenceId,
        target: target.target, executionOrigin: target.executionOrigin })).map(target => target.pluginId); }, composition, listeners,
        retire: () => { current = false; for (const listener of [...listeners]) listener(); } };
}

afterEach(() => {
    assetIo.read.mockReset();
    rpcIo.request.mockReset().mockImplementation(async () => ({ ok: false, code: 'artifact_unavailable', diagnostics: [] }));
});

async function answerByteHome(url: RequestInfo | URL, init?: RequestInit): Promise<Response | null> {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/features' || path === '/v1/features/authenticated') {
        return Response.json(createRootLayoutFeaturesResponse({ features: {
            machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: false }, serverRouted: { enabled: false } } },
        } }));
    }
    if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
    if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
    return createPlainAccountEncryptionCurrentnessHttpResponse(path)
        ?? createPlainMachineReadHttpResponseFixture(path, init, accountByteHome.accountId, { daemonState: pluginArtifactTransferDaemonState });
}

/** One restored Home whose Account installed the authored fixture, with its computer supplying the bytes. */
async function serveAuthoredAccount() {
    const { manifest, graph, bytes } = authoredAccountArtifact;
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://account-byte-home.test',
        accountId: accountByteHome.accountId, serverIdentityId: accountByteHome.homeId,
        configureSocket: configureConnectedServerSocketBoundary,
        request: answerByteHome });
    onTestFinished(() => connection.dispose());
    const scope = { serverId: connection.serverId, accountId: accountByteHome.accountId };
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().applyMachines([createMachineFixture({ id: 'installed-byte-supplier', activeAt: Date.now(),
        daemonState: pluginArtifactTransferDaemonState })], false, { sourceServerId: scope.serverId });
    let current = true;
    const cancellations = new Set<() => void>();
    const lifetime: ActiveServerAccountScopeLifetime = { scope, isCurrent: () => current,
        onRetire: cancel => { cancellations.add(cancel); return { dispose: () => { cancellations.delete(cancel); } }; } };
    const contributionIds = [...manifest.contributes.actions.map(action => action.id), 'resources/personal-context'];
    const slots = contributionIds.flatMap(contributionId => (['web', 'ios', 'android'] as const).map(platform => ({
        contributionId, artifactId: graph.artifactId, tier: 'reactNative' as const, platform,
        artifactDigest: graph.digest, hostUiApiRange: graph.hostUiApiRange, artifactGraph: graph,
    })));
    const release = PluginReleaseFactsV1Schema.parse({ ref: { pluginId: manifest.id, version: manifest.version },
        archiveDigestSha256: `sha256:${'f'.repeat(64)}`, normalizedManifest: manifest,
        collectionContracts: [], uiSlots: slots, packageAssetArchive: { archiveDigestSha256: `sha256:${'e'.repeat(64)}`, resources: [] } });
    const materialization = PluginMachineMaterializationV1Schema.parse({ serverIdentityId: accountByteHome.homeId,
        machineId: 'installed-byte-supplier', materializationId: 'external-installation', pluginId: manifest.id,
        version: manifest.version, sourceClass: 'versionedArchive', portableRelease: true,
        archiveDigestSha256: release.archiveDigestSha256, uiArtifacts: slots.map(({ artifactGraph: _graph, ...slot }) => slot),
        enabled: true, trustState: 'trusted', observedAt: 1 });
    const store = createPluginAccountAvailabilityReaderStore();
    const snapshot = { availabilityCursor: 1,
        materializations: [materialization], snapshots: [{ serverIdentityId: materialization.serverIdentityId,
            machineId: materialization.machineId, materializations: [materialization] }],
        intentReads: [{ pluginId: manifest.id, response: { availabilityCursor: 1, hostingCapability: { enabled: false },
            intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true, offlineUiHosting: 'disabled',
                writableCollections: [], revision: 'selected-1' }, release, uiArtifacts: [], packageAssets: [] } }],
    } satisfies Parameters<typeof store.replace>[0]['snapshot'];
    store.replace({ scope, snapshot });
    const byteResponse = DaemonPluginUiArtifactBytesReadResponseSchema.parse({ ok: true, artifactFamily: 'reactNative',
        cacheIdentity: { artifactDigest: graph.digest }, artifact: { artifactKind: 'reactNativeBundle',
            digest: graph.digest, format: 'plainJs', byteSize: bytes.length },
        files: graph.files.map(file => ({ ...file, bytesBase64: encodeBase64(bytes) })) });
    rpcIo.request.mockImplementation(async input => {
        expect(input.machineId).toBe(materialization.machineId);
        expect(input.serverId).toBe(scope.serverId);
        const request = DaemonPluginUiArtifactBytesReadRequestSchema.parse(input.payload);
        expect(request).toMatchObject({ machineId: materialization.machineId, artifactFamily: 'reactNative',
            cacheIdentity: { artifactDigest: graph.digest } });
        return byteResponse;
    });
    return { connection, scope, lifetime, snapshot, reader: store.bind(scope), cancellations,
        retire: () => { current = false; for (const cancel of [...cancellations]) cancel(); } };
}

it('admits unused Account callbacks without acquiring bytes and acquires once on the first Resource read', async () => {
    const { manifest } = authoredAccountArtifact;
    const { reader, lifetime, cancellations, retire } = await serveAuthoredAccount();
    const projection = reader.readAccountUiProjection();
    if (!projection) throw new Error('Expected selected Account declarations');
    const targets = resolveProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: 'web' });
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ authority: { kind: 'account' }, executionOrigin: null });
    const host = createPluginUiExecutableModuleHost();
    const composition = getPluginUiClientExecutableComposition(host);
    try {
        const attempts = await reconcileProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: 'web',
            accountLifetime: lifetime, reader, executableHost: host, loaderBackend: createPluginUiCommonJsLoaderBackend() });
        expect(rpcIo.request).not.toHaveBeenCalled();
        expect(attempts).toMatchObject([{ result: { ok: true } }]);
        for (const action of manifest.contributes.actions) {
            expect(composition.read({ family: 'actions', pluginId: manifest.id, localId: action.id,
                occurrenceId: targets[0]!.occurrenceId, executionOrigin: null, target: targets[0]!.target }))
                .toMatchObject({ authority: { kind: 'account' } });
        }
        expect(rpcIo.request).not.toHaveBeenCalled();
        const resource = composition.read({ family: 'resources', pluginId: manifest.id, localId: 'personal-context',
            occurrenceId: targets[0]!.occurrenceId, executionOrigin: null, target: targets[0]!.target });
        expect(resource?.registration.family).toBe('resources');
        if (resource?.registration.family !== 'resources') throw new Error('Missing Resource registration');
        const runtime = resource.registration.value as import('@happier-dev/plugin-sdk/resources').PluginDynamicResourceRuntime;
        const context = { kind: 'global' } as const;
        const options: import('@happier-dev/plugin-sdk/resources').PluginDynamicResourceInvocationOptionsV1 = {
            signal: new AbortController().signal, context,
            resources: { describe() { throw new Error('Unused'); }, read: async () => { throw new Error('Unused'); },
                watch: async () => { throw new Error('Unused'); } },
            readAction: async () => { throw new Error('Unused'); }, observeAction: async () => { throw new Error('Unused'); },
        };
        expect(await runtime.read(options)).toBe(JSON.stringify(context));
        expect(rpcIo.request).toHaveBeenCalledTimes(1);
        const observation = await runtime.observe(() => {}, options);
        expect(await runtime.read(options)).toBe(JSON.stringify(context));
        expect(rpcIo.request).toHaveBeenCalledTimes(1);
        await observation.dispose();
    } finally {
        retire();
        await composition.unload();
        expect(cancellations.size).toBe(0);
    }
});

it('publishes a healthy target while unrelated bytes are parked, then withdraws it before a late result', async () => {
    const state = fixture();
    const releases = new Map<number, () => void>();
    assetIo.read.mockImplementation(async id => {
        await new Promise<void>(resolve => { releases.set(id, resolve); });
        return executableBytes(id);
    });
    const pending = reconcileProjectedPluginUiClientExecutables({ ...state.input, retainCommittedActivation: true });
    try {
        await vi.waitFor(() => expect([...releases.keys()]).toEqual([1, 2]));
        const target = resolveProjectedPluginUiClientExecutables(state.input).find(target => target.pluginId === 'acme.concurrent-2')!;
        const ready = new Promise<void>((resolve, reject) => {
            // Wait on publication under the case's existing deadline. The real
            // SDK can initialize cold when this case runs in isolation.
            const stop = state.composition.subscribe(() => {
                const address = { family: 'actions' as const, pluginId: target.pluginId, localId: 'run',
                    occurrenceId: target.occurrenceId, target: target.target, executionOrigin: target.executionOrigin };
                const refusal = state.composition.readRefusal(address);
                if (!state.composition.read(address) && !refusal) return;
                stop();
                if (refusal) reject(new Error(refusal.code));
                else resolve();
            });
            onTestFinished(() => {
                stop();
                reject(new Error('Target did not publish before the test finished'));
            });
        });
        releases.get(2)!();
        await ready;
        expect(state.loaded).toEqual(['acme.concurrent-2']);
        const registration = state.composition.read({ family: 'actions', pluginId: target.pluginId, localId: 'run',
            occurrenceId: target.occurrenceId, target: target.target, executionOrigin: target.executionOrigin });
        expect(registration).not.toBeNull();
        const handler = registration!.registration.value;
        if (typeof handler !== 'function') throw new Error('Missing real Action handler');
        expect(await Reflect.apply(handler, undefined, [{}])).toBe(target.pluginId);
        await reconcileProjectedPluginUiClientExecutables({ ...state.input,
            actionProjection: { projection: EMPTY_PLUGIN_UI_PROJECTION } });
        expect(state.composition.read({ family: 'actions', pluginId: target.pluginId, localId: 'run',
            occurrenceId: target.occurrenceId, target: target.target, executionOrigin: target.executionOrigin })).toBeNull();
        releases.get(1)!();
        await pending;
        expect(state.loaded).toEqual([]);
    } finally {
        state.retire();
        for (const release of releases.values()) release();
        await pending;
        await state.composition.unload();
        expect(state.listeners.size).toBe(0);
    }
});

it.each(['superseded', 'account-retired'] as const)('releases all cold preparations when %s', async retirement => {
    const state = fixture();
    const releases = new Map<number, () => void>();
    let current = true;
    assetIo.read.mockImplementation(async id => {
        await new Promise<void>(resolve => { releases.set(id, resolve); });
        return executableBytes(id);
    });
    const pending = reconcileProjectedPluginUiClientExecutables({ ...state.input, isCurrent: () => current });
    try {
        await vi.waitFor(() => expect(releases.size).toBe(2));
        releases.get(1)!();
        await vi.waitFor(() => expect(state.loaded).toEqual(['acme.concurrent-1']));
        if (retirement === 'superseded') current = false;
        else state.retire();
        releases.get(2)!();
        expect(await pending).toEqual([]);
        expect(state.loaded).toEqual([]);
    } finally {
        state.retire();
        for (const release of releases.values()) release();
        await pending;
        await state.composition.unload();
        expect(state.listeners.size).toBe(0);
    }
});

it('attributes a byte refusal only to its target while a healthy peer commits', async () => {
    const state = fixture();
    const admittedArtifacts: string[] = [];
    const backend = state.input.loaderBackend;
    // Observe the installed executable boundary without replacing verification or evaluation.
    // The loader is the only script Blob producer, so rejected bytes must never reach it.
    const loaderBackend = { ...backend, loadInstalledBundle: async (input: Parameters<NonNullable<typeof backend.loadInstalledBundle>>[0]) => {
        admittedArtifacts.push(input.identity.pluginId);
        return backend.loadInstalledBundle!(input);
    } };
    assetIo.read.mockImplementation(async id => id === 2 ? new TextEncoder().encode('corrupt') : executableBytes(id));
    try {
        expect(await reconcileProjectedPluginUiClientExecutables({ ...state.input, loaderBackend })).toMatchObject([
            { activation: { pluginId: 'acme.concurrent-1' }, result: { ok: true } },
            { activation: { pluginId: 'acme.concurrent-2' }, result: {
                ok: false, code: 'artifact_source_integrity_invalid', layer: 'artifact', phase: 'preparation', retryable: false,
            } },
        ]);
        expect(state.loaded).toEqual(['acme.concurrent-1']);
        expect(admittedArtifacts).toEqual(['acme.concurrent-1']);
    } finally {
        state.retire();
        await state.composition.unload();
        expect(state.listeners.size).toBe(0);
    }
});

it('propagates a genuine host publication fault instead of converting it into a contributor refusal', async () => {
    const state = fixture();
    assetIo.read.mockResolvedValue(new TextEncoder().encode('corrupt'));
    const fault = new Error('host publication failed');
    const unsubscribe = state.composition.subscribe(() => {
        unsubscribe();
        throw fault;
    });
    try {
        await expect(reconcileProjectedPluginUiClientExecutables(state.input)).rejects.toBe(fault);
        expect(state.loaded).toEqual([]);
    } finally {
        unsubscribe();
        state.retire();
        await state.composition.unload();
        expect(state.listeners.size).toBe(0);
    }
});

it('does not acquire or register unneeded visual bodies', async () => {
    const state = fixture();
    try {
        const model = { ...state.input.actionProjection.projection, actionsById: {}, dropTargetsById: {} };
        expect(await reconcileProjectedPluginUiClientExecutables({ ...state.input, actionProjection: { projection: model } })).toEqual([]);
        expect(assetIo.read).not.toHaveBeenCalled();
        expect(rpcIo.request).not.toHaveBeenCalled();
        expect(state.loaded).toEqual([]);
    } finally {
        state.retire();
        await state.composition.unload();
    }
});

it('keeps retained predecessor registrations when a successor is superseded', async () => {
    const state = fixture();
    assetIo.read.mockImplementation(async id => executableBytes(id));
    await reconcileProjectedPluginUiClientExecutables({ ...state.input, retainCommittedActivation: true });
    const diagnosticsBeforeRefresh = log.getCount();
    let current = true;
    const pending = reconcileProjectedPluginUiClientExecutables({ ...state.input, retainCommittedActivation: true, isCurrent: () => current });
    current = false;
    expect(await pending).toEqual([]);
    expect(state.loaded).toEqual(['acme.concurrent-1', 'acme.concurrent-2']);
    // AppShell supersedes a request when projection facts change, even if the
    // complete-set owner still retains these exact targets. That is no revoke.
    expect(log.getLogs().slice(diagnosticsBeforeRefresh)
        .filter(message => message.includes('"kind":"artifact_preparation_refused"'))).toEqual([]);
    for (const artifact of BUNDLED_PLUGIN_UI_APP_ARTIFACTS.filter(artifact => artifact.artifactId !== 'peer')) {
        expect(state.composition.read({ family: 'actions', pluginId: artifact.pluginId,
            occurrenceId: `${artifact.pluginId}:current`, localId: 'run',
            target: { artifactId: artifact.artifactId, exportName: 'activate', platform: 'web' },
            executionOrigin: null,
        })).not.toBeNull();
    }
    state.retire();
    await state.composition.unload();
    expect(state.listeners.size).toBe(0);
});


it('keeps a current sibling executable when an older target lease revokes and re-adopts that target', async () => {
    const state = fixture(true);
    assetIo.read.mockImplementation(async id => executableBytes(id));
    let predecessorCurrent = true;
    const full = state.input.actionProjection.projection;
    const withoutPeer = { ...full,
        actionsById: Object.fromEntries(Object.entries(full.actionsById).filter(([id]) => !id.endsWith('/peer'))),
        dropTargetsById: Object.fromEntries(Object.entries(full.dropTargetsById).filter(([id]) => !id.endsWith('/peer-drop'))),
    };
    try {
        await reconcileProjectedPluginUiClientExecutables({ ...state.input,
            actionProjection: { projection: withoutPeer }, isCurrent: () => predecessorCurrent });
        await reconcileProjectedPluginUiClientExecutables(state.input);
        const targets = resolveProjectedPluginUiClientExecutables(state.input);
        const selected = (artifactId: string) => targets.find(target => target.pluginId === 'acme.concurrent-1'
            && target.cacheIdentity.artifactId === artifactId)!;
        const address = (artifactId: string, localId: string) => {
            const target = selected(artifactId);
            return { family: 'actions' as const, pluginId: target.pluginId, localId,
                occurrenceId: target.occurrenceId, target: target.target, executionOrigin: target.executionOrigin };
        };
        expect(state.composition.read(address('action', 'run'))).not.toBeNull();
        expect(state.composition.read(address('peer', 'peer'))).not.toBeNull();
        predecessorCurrent = false;
        state.availability.replace({ scope: state.input.accountLifetime.scope, snapshot: {
            availabilityCursor: 2, intentReads: [], materializations: [], snapshots: [],
        } });
        expect(state.composition.read(address('action', 'run'))).toBeNull();
        const peer = state.composition.read(address('peer', 'peer'));
        expect(peer).not.toBeNull();
        expect(state.composition.readRefusal(address('action', 'run'))).toMatchObject({
            code: 'artifact_lease_revoked', layer: 'artifact', phase: 'activation',
        });
        const handler = peer!.registration.value;
        if (typeof handler !== 'function') throw new Error('Missing peer Action');
        expect(await Reflect.apply(handler, undefined, [{}])).toBe('acme.concurrent-3');
        await reconcileProjectedPluginUiClientExecutables(state.input);
        expect(state.composition.read(address('action', 'run'))).not.toBeNull();
    } finally {
        state.retire();
        await state.composition.unload();
        expect(state.listeners.size).toBe(0);
    }
});

// Last: from its declaration on, the shared byte cache accepts declared Artifacts only.
it("runs an Account Action of one Home while another Home is focused, until that Account's lifetime ends", async () => {
    const { manifest } = authoredAccountArtifact;
    const { scope, lifetime, snapshot, retire } = await serveAuthoredAccount();
    const { readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } =
        await import('@/sync/domains/plugins/availability/projection');
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { dispatchPluginSurfaceAction } = await import('@/components/plugins/surfaces/pluginSurfaceActionDispatch');
    const { createPluginUiProjectedActionResolver } = await import('@/sync/domains/plugins/ui/projection');
    // AppShell serves the focused Account; this one is only addressed by a page beside it.
    const focused = await restoreServerAccountForTest({ serverUrl: 'https://focused-home.test',
        accountId: 'focused-account', serverIdentityId: 'srv_focused_home', activation: 'switch',
        additionalRequestOrigins: ['https://account-byte-home.test'], configureSocket: configureConnectedServerSocketBoundary,
        request: answerByteHome });
    onTestFinished(() => focused.dispose());
    expect(getActiveServerAccountScope()?.accountId).toBe('focused-account');
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().applyMachines([createMachineFixture({ id: 'installed-byte-supplier', activeAt: Date.now(),
        daemonState: pluginArtifactTransferDaemonState })], false, { sourceServerId: scope.serverId });
    replacePluginAccountAvailabilityProjection({ scope, snapshot });
    // The focused Home's own plugins are the only ones AppShell declares to the byte cache.
    const { createInstalledPluginUiReactNativeRuntimeProjectionSource } = await import('./projectionInvalidation');
    const appShellSource = createInstalledPluginUiReactNativeRuntimeProjectionSource();
    onTestFinished(() => appShellSource.dispose());
    appShellSource.update({ projection: EMPTY_PLUGIN_UI_PROJECTION, accountLifetime: null, isCurrent: () => true });
    const projection = readPluginAccountAvailability(scope).readAccountUiProjection();
    if (!projection) throw new Error('Expected selected Account declarations');
    const run = () => dispatchPluginSurfaceAction({
        action: { pluginId: manifest.id, localId: 'echo' }, input: { key: 'beside' }, clientAction: {},
        invocationSurface: 'ui', originSurface: 'ui', actionAccountLifetime: lifetime, pluginUiProjection: projection,
        resolveContributedAction: createPluginUiProjectedActionResolver(projection.actionsById),
    });
    expect(await run()).toEqual({ ok: true, result: { key: 'beside', surface: 'ui' } });
    expect(await run()).toEqual({ ok: true, result: { key: 'beside', surface: 'ui' } });
    expect(rpcIo.request).toHaveBeenCalledTimes(1);
    retire();
    expect(await run()).toMatchObject({ ok: false });
});

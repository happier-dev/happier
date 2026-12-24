import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { PluginContributesV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { DaemonPluginUiArtifactBytesReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginMachineMaterializationV1Schema, PluginReleaseFactsV1Schema } from '@happier-dev/protocol/plugins/availability';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1, PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { createPlainAccountEncryptionCurrentnessHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { pluginArtifactTransferDaemonState } from '@/dev/testkit/harness/pluginArtifactTransferBoundary';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';
import { createPluginAccountAvailabilityReaderStore } from '@/sync/domains/plugins/availability/reader';
import { createPluginUiReactNativeInstalledArtifactLoad } from '@/sync/domains/plugins/ui/artifactAdoption';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } from '@/sync/domains/plugins/ui/projectionUnion';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { reconcileProjectedPluginUiClientExecutables } from './clientExecutableActivation';
import { createPluginUiCommonJsLoaderBackend } from './commonJsLoaderBackend';
import { createPluginUiExecutableModuleHost } from './executableModuleHost';

const home = vi.hoisted(() => ({ homeId: 'srv_plugin_code_supplier', accountId: 'alice' }));
const daemon = vi.hoisted(() => ({ read: vi.fn<(input: Readonly<{ machineId: string }>) => Promise<unknown>>() }));

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// The computers' byte replies are the boundary. Selection, transfer, verification and evaluation stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    const { createPluginArtifactTransferBoundary } = await import('@/dev/testkit/harness/pluginArtifactTransferBoundary');
    const artifacts = createPluginArtifactTransferBoundary(input => daemon.read(input), home);
    return createServerScopedMachineRpcBoundaryMock(input => {
        if (artifacts.handles(input.method)) return artifacts.request(input);
        throw new Error(`Unexpected Machine RPC: ${input.method}`);
    });
});

const OWN = 'alice-laptop';
const SHARED = 'bob-computer';
const PLUGIN = 'com.acme.widget';
const evaluated = globalThis as typeof globalThis & { pluginCodeRuns?: string[] };
let bundleCount = 0;

/** Every case ships new bytes, so no earlier evaluation can answer for it. */
function nativeBundle() {
    const mark = `bundle-${++bundleCount}`;
    const bytes = new TextEncoder().encode(`globalThis.pluginCodeRuns.push('${mark}');
        exports.renderSurface = () => null;
        exports.activate = api => { api.actions.register('run', async () => '${mark}');
            api.dropTargets.register('drop', { resolve: () => ({ status: 'refused', reason: { code: 'fixture', message: 'fixture' } }) }); };`);
    const entry = 'react-native/widget/entry.cjs.bundle';
    const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'widget', tier: 'reactNative', entry,
        files: [{ relativePath: entry, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength }],
        digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: entry, bytes }]),
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['activate', 'renderSurface'] }, hostUiApiRange: '^1.0.0' });
    daemon.read.mockResolvedValue(DaemonPluginUiArtifactBytesReadResponseSchema.parse({ ok: true, artifactFamily: 'reactNative',
        cacheIdentity: { artifactDigest: graph.digest },
        artifact: { artifactKind: 'reactNativeBundle', digest: graph.digest, format: 'plainJs', byteSize: bytes.byteLength },
        files: graph.files.map(file => ({ ...file, bytesBase64: encodeBase64(bytes) })) }));
    return { mark, graph };
}

/** Alice's App: her own laptop and a computer that Bob shares with her. */
async function openApp(machineList: 'known' | 'loading' = 'known') {
    const daemonState = pluginArtifactTransferDaemonState;
    const own = createHydratedPlainMachineFixture({ id: OWN, accountId: home.accountId, machine: { activeAt: Date.now(), daemonState } });
    const shared = createHydratedPlainMachineFixture({ id: SHARED, accountId: 'bob', machine: { activeAt: Date.now(), daemonState } });
    const row = (id: string) => id === OWN ? createPlainMachineRowFixture({ id, accountId: home.accountId, machine: own })
        : id === SHARED ? createPlainSharedMachineRowFixture({ id, custodianAccountId: 'bob', machine: shared }) : null;
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://plugin-code-supplier.test',
        accountId: home.accountId, serverIdentityId: home.homeId, configureSocket: configureConnectedServerSocketBoundary,
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({ features: {
                machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: false }, serverRouted: { enabled: false } } } } }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/machines/read-batch' && typeof init?.body === 'string') return createMachineReadBatchResponseFixture(init.body, row);
            const exact = /^\/v1\/machines\/([^/]+)$/.exec(path);
            if (exact) return Response.json({ machine: row(decodeURIComponent(exact[1]!)) });
            const currentness = createPlainAccountEncryptionCurrentnessHttpResponse(path);
            if (currentness) return currentness;
            throw new Error(`Unexpected Home request: ${path}`);
        } });
    onTestFinished(() => connection.dispose());
    const scope = { serverId: connection.serverId, accountId: home.accountId };
    const { storage } = await import('@/sync/domains/state/storage');
    const showMachines = () => storage.getState().applyMachines([own, { ...shared, access: row(SHARED)!.access }], false, { sourceServerId: scope.serverId });
    if (machineList === 'known') showMachines();
    else storage.setState({ machines: {}, machineListByServerId: {}, machineListStatusByServerId: { [scope.serverId]: 'loading' } });
    const lifetime: ActiveServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
    const failMachineList = () => storage.getState().markMachineListUnavailable(scope.serverId);
    return { scope, lifetime, showMachines, failMachineList };
}

type Selection = 'this computer\'s own copy' | 'the version installed there' | 'the Account\'s version';

/** The three ways the App selects native bytes: a computer's projection, its installed release, or the Account's release. */
function selectCode(scope: ActiveServerAccountScopeLifetime['scope'], machineId: string, selection: Selection,
    alsoInstalledOn: readonly string[] = []) {
    const { mark, graph } = nativeBundle();
    const slots = (['widget', 'run', 'dropTargets/drop'] as const).map(contributionId => ({ contributionId, artifactId: graph.artifactId,
        tier: 'reactNative' as const, platform: 'web' as const, artifactDigest: graph.digest, hostUiApiRange: graph.hostUiApiRange }));
    const archiveDigestSha256 = `sha256:${'a'.repeat(64)}`;
    const release = PluginReleaseFactsV1Schema.parse({ ref: { pluginId: PLUGIN, version: '1.0.0' }, archiveDigestSha256,
        normalizedManifest: { schemaVersion: 2, id: PLUGIN, version: '1.0.0', displayName: 'Widget', engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 }, contributes: {} },
        collectionContracts: [], uiSlots: slots, packageAssetArchive: { archiveDigestSha256: `sha256:${'d'.repeat(64)}`, resources: [] } });
    const materialization = PluginMachineMaterializationV1Schema.parse({ serverIdentityId: home.homeId, machineId,
        materializationId: 'widget-installation', pluginId: PLUGIN, version: '1.0.0', sourceClass: 'versionedArchive', portableRelease: true,
        archiveDigestSha256, uiArtifacts: slots, enabled: true, trustState: 'trusted', observedAt: 1 });
    const installed = [materialization, ...alsoInstalledOn.map(id => ({ ...materialization, machineId: id }))];
    const inventory = { materializations: installed,
        snapshots: installed.map(row => ({ serverIdentityId: home.homeId, machineId: row.machineId, materializations: [row] })) };
    const intentRead = (response: object) => ({ pluginId: PLUGIN, response: { availabilityCursor: 1, hostingCapability: { enabled: false as const },
        intent: null, release: null, uiArtifacts: [], packageAssets: [], ...response } });
    const store = createPluginAccountAvailabilityReaderStore();
    store.replace({ scope, snapshot: selection === 'this computer\'s own copy'
        ? { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] }
        : selection === 'the version installed there'
            ? { availabilityCursor: 1, ...inventory, releases: [release], intentReads: [intentRead({}) as never] }
            : { availabilityCursor: 1, ...inventory, intentReads: [intentRead({ release, intent: { pluginId: PLUGIN, desiredVersion: '1.0.0',
                enabled: true, offlineUiHosting: 'disabled', writableCollections: [], revision: 'selected-1' } }) as never] } });
    const executionOrigin = selection === 'this computer\'s own copy' ? null : { serverIdentityId: home.homeId,
        materializationRef: { machineId, materializationId: 'widget-installation', pluginId: PLUGIN } };
    return { mark, graph, reader: store.bind(scope), executionOrigin, daemonSelected: selection === 'this computer\'s own copy' };
}

/** The load every native page, panel, widget and form hands to its renderer. */
async function openPage(app: Awaited<ReturnType<typeof openApp>>, machineId: string, code: ReturnType<typeof selectCode>) {
    const route = { machineId, serverId: app.scope.serverId };
    return createPluginUiReactNativeInstalledArtifactLoad({ artifactGraph: code.graph, reader: code.reader, accountLifetime: app.lifetime,
        identity: { pluginId: PLUGIN, contributionId: 'widget', artifactId: code.graph.artifactId, artifactDigest: code.graph.digest, platform: 'web' },
        daemon: route, executionOrigin: code.executionOrigin, isCurrent: () => true, moduleReference: { exportName: 'renderSurface' },
        ...(code.daemonSelected ? { daemonProjectionSelection: { occurrenceId: 'widget:current', contributionId: 'widget',
            releaseVersion: '1.0.0', transport: route, isCurrent: () => true } } : {}),
        backend: createPluginUiCommonJsLoaderBackend(),
    })().then(() => 'opened', (error: { code?: string }) => error.code ?? String(error));
}

/** What a computer's projection registers for its plugin's Actions and drop targets, which run without any page. */
async function startExecutable(app: Awaited<ReturnType<typeof openApp>>, machineId: string, code: ReturnType<typeof selectCode>) {
    const contributes = PluginContributesV2Schema.parse({
        actions: [{ id: 'run', title: 'Run', scopes: ['session'], surfaces: ['ui'], placementBindings: ['detailsPanel'], dangerLevel: 'safe',
            execution: { target: 'client', client: { artifactId: 'widget', exportName: 'activate' }, platforms: ['web'] } }],
        dropTargets: [{ id: 'drop', title: 'Drop', acceptedKinds: ['session'], actions: [{ kind: 'host', actionId: 'session.open' }],
            client: { artifactId: 'widget', exportName: 'activate' }, platforms: ['web'] }],
    });
    const occurrenceId = 'widget:current';
    const origin = { [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: { machineId, serverId: app.scope.serverId, interactionEnabled: true,
        phase: 'current' as const, executionOrigin: code.executionOrigin } };
    const bundle = (contributionId: string) => ({ id: `reactNativeBundle:${PLUGIN}:${contributionId}`, pluginId: PLUGIN,
        contributionKind: 'reactNativeBundle', contributionId, generatedOwnerKind: 'clientContribution', artifactGraph: code.graph,
        executionOrigin: code.executionOrigin, artifactSelectionOwner: code.daemonSelected ? 'daemonProjection' : 'accountRelease',
        runtime: { decision: { state: 'load' }, loadPolicy: { source: 'installedArtifact' }, cacheIdentity: { artifactDigest: code.graph.digest } }, ...origin });
    const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1,
        installedPackagesById: { [PLUGIN]: { id: PLUGIN, displayName: 'Widget', version: '1.0.0', enabled: true, source: { kind: 'path', locator: '/widget' } } },
        actionsById: { [`${PLUGIN}/run`]: { ...contributes.actions[0]!, pluginId: PLUGIN, occurrenceId, available: true, ...origin } },
        dropTargetsById: { [`${PLUGIN}/drop`]: { id: `${PLUGIN}/drop`, pluginId: PLUGIN, pluginVersion: '1.0.0', occurrenceId,
            definition: contributes.dropTargets[0]!, ...origin } },
        reactNativeBundlesById: Object.fromEntries(['run', 'dropTargets/drop'].map(id => [bundle(id).id, bundle(id)])),
    } as PluginUiProjectionModel;
    const attempts = await reconcileProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: 'web', reader: code.reader,
        accountLifetime: app.lifetime, executableHost: createPluginUiExecutableModuleHost(), loaderBackend: createPluginUiCommonJsLoaderBackend() });
    return attempts.map(({ result }) => result.ok ? 'started' : result.code);
}

beforeEach(() => { evaluated.pluginCodeRuns = []; daemon.read.mockReset(); });

describe('native plugin code that a computer supplies', () => {
    const chosenByComputer: Selection[] = ['this computer\'s own copy', 'the version installed there'];

    it.each(chosenByComputer)('runs in the App from the person\'s own computer (%s)', async selection => {
        const app = await openApp();
        const page = selectCode(app.scope, OWN, selection);
        expect(await openPage(app, OWN, page)).toBe('opened');
        const executable = selectCode(app.scope, OWN, selection);
        expect(await startExecutable(app, OWN, executable)).toEqual(['started']);
        expect(evaluated.pluginCodeRuns).toEqual([page.mark, executable.mark]);
    }, 60_000);

    it.each(chosenByComputer)('stays on another person\'s computer (%s)', async selection => {
        const app = await openApp();
        const page = await openPage(app, SHARED, selectCode(app.scope, SHARED, selection));
        const executable = await startExecutable(app, SHARED, selectCode(app.scope, SHARED, selection));
        expect({ page, executable, ran: evaluated.pluginCodeRuns, fetched: daemon.read.mock.calls.length })
            .toEqual({ page: 'plugin_code_from_other_computer', executable: ['plugin_code_from_other_computer'], ran: [], fetched: 0 });
    }, 60_000);

    it('runs the version the person\'s Account installed, whichever computer hands over its bytes', async () => {
        const app = await openApp();
        const page = selectCode(app.scope, SHARED, 'the Account\'s version');
        expect(await openPage(app, SHARED, page)).toBe('opened');
        expect(evaluated.pluginCodeRuns).toEqual([page.mark]);
    }, 60_000);

    it('runs what the person has on their own computer too, whichever computer the page names', async () => {
        const app = await openApp();
        const page = selectCode(app.scope, SHARED, 'the version installed there', [OWN]);
        expect(await openPage(app, SHARED, page)).toBe('opened');
        expect(evaluated.pluginCodeRuns).toEqual([page.mark]);
    }, 60_000);

    it.each([[OWN, 'opened', 1], [SHARED, 'plugin_code_from_other_computer', 0]] as const)(
        'waits for the computer list before it decides (%s)', async (machineId, outcome, runs) => {
            const app = await openApp('loading');
            const opening = openPage(app, machineId, selectCode(app.scope, machineId, 'this computer\'s own copy'));
            // A Home that could not answer yet says nothing about whose computer this is.
            app.failMachineList();
            await expect(Promise.race([opening, new Promise(resolve => setTimeout(() => resolve('waiting'), 50))])).resolves.toBe('waiting');
            expect(daemon.read).not.toHaveBeenCalled();
            app.showMachines();
            expect(await opening).toBe(outcome);
            expect(evaluated.pluginCodeRuns).toHaveLength(runs);
        }, 60_000);
});

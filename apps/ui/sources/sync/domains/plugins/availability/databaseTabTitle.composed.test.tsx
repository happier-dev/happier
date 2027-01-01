import { machineMetadataKeysFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { DATABASE_CONNECTION_RESOURCE_ID_V1, DatabaseDescribeInputV1Schema, type DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import { databaseActionLocalIdV1, DatabaseDemandSnapshotV1Schema, DATABASE_RELATIONS_LIST_ACTION_ID_V1, DATABASE_ROWS_READ_ACTION_ID_V1, DATABASE_SCHEMAS_LIST_ACTION_ID_V1,
    DATABASE_STRUCTURE_READ_ACTION_ID_V1, DATABASE_TARGETS_CONNECT_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { DATABASE_DESCRIBE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import { PluginUiExecuteActionRequestV1Schema, type PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui/hostApiRequests';
import { PluginAvailabilityActionHttpPathsV1, PluginMachineMaterializationV1Schema } from '@happier-dev/protocol/plugins/availability';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1 } from '@happier-dev/protocol/changes';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { answerExternalActionAccountForHome, servedMachineActionRelayInstallationPublicKey, servedMachineActionRelayInstallationRecipient } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { installHostResourceWatchSocket } from '@/components/projects/deployments/resourceWatchSocket.testFixture';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { waitForNetworkResponseForTests } from '@/dev/testkit/mocks/runtimeFetch';
import { renderWithAppProviders, runWithReactScheduler } from '@/dev/testkit/render/renderWithAppProviders';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture, createMachineMetadataFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { deliverServerSocketUpdate } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { pluginArtifactTransferDaemonState } from '@/dev/testkit/harness/pluginArtifactTransferBoundary';
import { loadVitestPackageForNodeRequire } from '@/dev/vitestRnShim';
import { installSessionDetailsPanelNonRnModuleMocks } from '@/components/sessions/panes/sessionDetailsPanelNonRnModuleMocks';

installSessionDetailsPanelNonRnModuleMocks();

const PLUGIN_ID = 'happier.database';
const MACHINE_ID = 'database-machine';
const INSTALLATION_ID = 'database-installation';
const SERVER_IDENTITY = 'srv_database_tabs';
/** The account harness's signed-in Account. */
const ACCOUNT_ID = 'account-a';
const PAIRING_ACCOUNT_ID = 'database-pairing-account';

const packaged = vi.hoisted(() => ({
    files: [] as Uint8Array[],
    useProjectionSocket: false,
    hostModules: new Set<string>(),
    machineRpc: vi.fn<(request: Readonly<{ method: string; payload: unknown }>) => unknown>(),
}));
const route = vi.hoisted(() => ({ pathname: '/', desktop: false }));

// The native view stub has no FlatList item rendering. Let it paint the cells
// requested by the real mounted Collection, including the actual row controls.
vi.mock('react-native', async importOriginal => {
    const { createCapturingFlatListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    const native = await importOriginal<typeof import('react-native')>();
    return { ...native, ...createCapturingFlatListMock({ renderItems: true }).module,
        useWindowDimensions: () => route.desktop ? { width: 1440, height: 900, scale: 1, fontScale: 1 } : native.useWindowDimensions(),
    };
});

// The app package's bundle is the physical boundary. The Workbench inside it is compiled from its own source, and
// declaration admission, page routing, the plugin host and both tab strips stay real.
vi.mock('./generatedBundledPluginUiArtifacts', async () => {
    const { resolve: resolvePath, join } = await import('node:path');
    const { compileUniversalPluginUiCommonJs } = await import('../../../../../../../packages/plugin-sdk/src/ui/build/universalCommonJsCompiler');
    const runtime = await import('../../../../../../../packages/cli-common/sourceRuntimeEntries.mjs');
    const manifestSource = '../../../../../../../packages/plugins/database-workbench/src/manifest';
    const { PLUGIN_MANIFEST } = await vi.importActual<Readonly<{ PLUGIN_MANIFEST: unknown }>>(manifestSource);
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1, PluginUiArtifactsManifestEntryV2Schema } =
        await import('@happier-dev/protocol/plugins/ui');
    const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
    const root = resolvePath(process.cwd(), '../..');
    const packages = await runtime.readWorkspacePackages(root);
    const projectRoot = join(root, 'packages/plugins/database-workbench');
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
    const graphs = [];
    for (const [artifactId, entry] of [['database-workbench-native', 'WorkbenchPage.tsx'], ['database-rail-native', 'DatabaseRailTab.tsx'], ['database-panel-native', 'DatabasesPanel.tsx']] as const) {
        const compiled = await compileUniversalPluginUiCommonJs({ projectRoot, entryPath: join(projectRoot, 'src/ui/surface', entry), artifactId,
            requestedExports: ['renderSurface'], exportConditions: ['happier-source'],
            resolveSourceImport: (specifier: string) => packages.has(runtime.packageNameOfSpecifier(specifier))
                ? runtime.resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined });
        for (const [, specifier] of new TextDecoder().decode(compiled.bytes).matchAll(/require\(["']([^"']+)["']\)/gu)) packaged.hostModules.add(specifier!);
        const relativePath = `react-native/${artifactId}/entry.cjs.bundle`;
        packaged.files.push(compiled.bytes);
        graphs.push(PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId, tier: 'reactNative', entry: relativePath,
            digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes: compiled.bytes }]),
            files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(compiled.bytes), byteSize: compiled.bytes.byteLength }],
            builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' }));
    }
    const artifacts = new Set(graphs.map(graph => graph.artifactId));
    const ui = manifest.contributes.ui;
    const renderers = ui.renderers.filter(renderer => renderer.kind !== 'reactNative' || artifacts.has(renderer.artifact));
    const shipped = PluginPortableReleaseManifestV1Schema.parse({ ...manifest, contributes: { ...manifest.contributes, ui: { ...ui, renderers,
        views: ui.views.filter(view => renderers.some(renderer => renderer.id === view.renderer)) } } });
    const declaration = { pluginId: shipped.id, pluginVersion: shipped.version, displayName: 'Database Workbench',
        packageName: '@happier-dev/plugins-database-workbench', normalizedManifest: shipped, artifactGraphs: graphs,
        entriesById: projectPluginPortableUiDeclarationsV1(shipped, graphs), declaredExecution: { daemonActions: true, contributionPoints: false } };
    return {
        BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [{ ...declaration, normalizedManifest: undefined, presentationManifest: shipped, loadDeclaration: async () => declaration }],
        BUNDLED_PLUGIN_UI_APP_ARTIFACTS: graphs.map((graph, index) => ({ pluginId: shipped.id, releaseVersion: shipped.version, artifactId: graph.artifactId,
            tier: graph.tier, digest: graph.digest, artifactGraph: graph, files: [{ relativePath: graph.entry, asset: index + 1 }] })),
        BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
    };
});
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: number) => ({ localUri: `file:///test-app/${asset}.bundle`, downloadAsync: async () => undefined }) } }));
vi.mock('expo-file-system', () => ({ File: class {
    exists = true;
    constructor(private readonly uri: string) {}
    bytes = async () => packaged.files[Number(/(\d+)\.bundle$/u.exec(this.uri)![1]) - 1]!;
} }));
// Expo is the platform URL boundary; the workspace hosts every route below it.
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: () => route.pathname,
    params: () => ({}), segments: () => route.pathname.split('/').filter(Boolean) }).module);
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async importOriginal => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    const { createPluginArtifactTransferBoundary, isPluginArtifactTransferRpc } = await import('@/dev/testkit/harness/pluginArtifactTransferBoundary');
    let artifacts: ReturnType<typeof createPluginArtifactTransferBoundary> | undefined;
    const boundary = createServerScopedMachineRpcBoundaryMock(async input => {
        if (!isPluginArtifactTransferRpc(input.method)) return packaged.machineRpc(input);
        artifacts ??= createPluginArtifactTransferBoundary(request => packaged.machineRpc(request), {
            homeId: SERVER_IDENTITY,
            accountId: ACCOUNT_ID,
        });
        return artifacts.request(input);
    });
    const machineRpc: typeof boundary.machineRpcWithServerScope = async <R, A>(input: Parameters<typeof boundary.machineRpcWithServerScope<R, A>>[0]) => {
        if (packaged.useProjectionSocket && (input.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
            || input.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE)) {
            const actual = await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>();
            return actual.machineRpcWithServerScope<R, A>(input);
        }
        return boundary.machineRpcWithServerScope<R, A>(input);
    };
    return { machineRpcWithServerScope: machineRpc };
});

const account = createProviderSettingsAccountHarness();
const { AppShellPluginUiProjectionProvider, useAppShellPluginUiPageProjection, useProjectedPluginLocalizedTextResolver } =
    await import('@/components/appShell/plugins/AppShellPluginUiProjection');
// The page loads its host and renderer on demand; load them once here so each case waits only for the page.
await Promise.all([import('@/components/plugins/surfaces/PluginSurfaceHost'), import('@/components/plugins/reactNative/PluginReactNativeSurface')]);
const { PluginAppPageScreen } = await import('@/components/appShell/plugins/PluginAppPageScreen');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { CurrentUiContextProvider } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
const { WorkspaceGroupTabs } = await import('@/components/appShell/workspace/titleBar/WorkspaceGroupTabs');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { t } = await import('@/text');
const { DocumentTabStrip } = await import('@/components/ui/navigation/DocumentTabStrip');
const { resolveCompactAppDestinations, hrefForDestinationRef } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
const { selectPluginPagePlacements, usePluginPages } = await import('@/components/plugins/pages/pluginPages');
const { buildPluginAppPageRoutePath } = await import('@/components/plugins/pages/pluginPageRoute');
const { encodeWorkbenchRootSubPath } = await import('../../../../../../../packages/plugins/database-workbench/src/ui/surface/subPath');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { replacePluginAccountAvailabilityProjection } = await import('./projection');
const { BUNDLED_PLUGIN_UI_APP_DECLARATIONS } = await import('./generatedBundledPluginUiArtifacts');
type Workspace = import('@/components/appShell/workspace/WorkspaceNavigationContext').WorkspaceNavigationContextValue;

beforeAll(async () => {
    const bridges = await Promise.all([...packaged.hostModules]
        .filter(specifier => /^@happier-dev\/(?:plugin-sdk|plugin-ui|protocol)(?:\/|$)/u.test(specifier))
        .map(loadVitestPackageForNodeRequire));
    return () => { for (const dispose of bridges) dispose(); };
});
let resourceSocket: ReturnType<typeof installHostResourceWatchSocket> | undefined;
afterEach(async () => {
    resourceSocket?.mockRestore();
    resourceSocket = undefined;
    packaged.useProjectionSocket = false;
    route.desktop = false;
    packaged.machineRpc.mockReset();
    await account.reset();
});

function database(label: string): DatabaseDescriptorV1 {
    const descriptor = createDatabaseDescriptorV1Fixture();
    if (descriptor.target.kind !== 'worktree') throw new Error('Expected a worktree database');
    return { ...descriptor, label, origin: { label: 'web' }, access: { canRead: true, canWrite: false },
        placement: { ...descriptor.placement, serverId: SERVER_IDENTITY, machineId: MACHINE_ID, installationId: INSTALLATION_ID },
        target: { ...descriptor.target, accountId: ACCOUNT_ID, installationId: INSTALLATION_ID,
            workspace: { ...descriptor.target.workspace, serverId: SERVER_IDENTITY, machineId: MACHINE_ID },
            source: { kind: 'service', serviceId: label, variable: 'DATABASE_URL' } } } as DatabaseDescriptorV1;
}

const complete = { complete: true };
const postgresInvoices = { schema: 'public', name: 'invoices' };
const columns = [{ name: 'id', nativeType: 'int8', semanticType: 'integer', nullable: false }, { name: 'number', nativeType: 'text', semanticType: 'text', nullable: false }];
/** The database's own answers: the one fact these cases make up. */
function answerAction(localId: string, input: unknown, databases: readonly DatabaseDescriptorV1[]): unknown {
    const is = (id: string) => localId === databaseActionLocalIdV1(id as never);
    const sqlite = databases.find(entry => entry.engine === 'sqlite');
    const invoices = sqlite ? { schema: 'main', name: 'invoices' } : postgresInvoices;
    if (is(DATABASE_DESCRIBE_ACTION_ID_V1) && sqlite) {
        const { target } = DatabaseDescribeInputV1Schema.parse(input);
        if (target.kind !== 'worktree' || target.source.kind !== 'sqlite_file' || target.source.path !== sqlite.label) {
            throw new Error('Expected the chosen SQLite file inside the Project checkout');
        }
        return { ok: true, operation: 'describe', descriptor: { ...sqlite, target } };
    }
    if (is(DATABASE_TARGETS_CONNECT_ACTION_ID_V1)) return databases[0];
    if (is(DATABASE_TARGETS_LIST_ACTION_ID_V1)) return { targets: databases.filter(entry => entry !== sqlite), completeness: complete };
    if (is(DATABASE_SCHEMAS_LIST_ACTION_ID_V1)) return { ok: true, operation: 'schemas.list', schemas: [{ name: invoices.schema }], completeness: complete };
    if (is(DATABASE_RELATIONS_LIST_ACTION_ID_V1)) return { ok: true, operation: 'relations.list', completeness: complete, relations: [{ relation: invoices, kind: 'table', estimatedRows: '2' }] };
    if (is(DATABASE_STRUCTURE_READ_ACTION_ID_V1)) return { ok: true, operation: 'relation.structure', structure: { relation: invoices, kind: 'table',
        columns: columns.map(column => ({ ...column, generated: false })), primaryKey: ['id'], foreignKeys: [], incomingForeignKeys: [], capabilities: [],
        indexes: [{ name: 'invoices_number_key', unique: true, primary: false, columns: [{ kind: 'column', column: 'number' }] }] } };
    if (is(DATABASE_ROWS_READ_ACTION_ID_V1)) return { ok: true, operation: 'rows.read', result: { columns, estimate: '2', completeness: complete, rows: [
        { identity: { key: [{ column: 'id', value: { type: 'integer', value: '1' } }] },
            cells: [{ type: 'integer', value: '1' }, { type: 'text', value: 'INV-1' }] },
        { identity: { key: [{ column: 'id', value: { type: 'integer', value: '2' } }] },
            cells: [{ type: 'integer', value: '2' }, { type: 'text', value: 'INV-2' }] }] } };
    return undefined;
}

/** One daemon that knows these databases; `hold` keeps one unanswered, as a page still loading sees it. */
async function serveDatabases(databases: readonly DatabaseDescriptorV1[], bundledInstallation = false, activationRefused = false) {
    const { PluginProjectionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { encodeBase64 } = await import('@/encryption/base64');
    const { createHash } = await import('node:crypto');
    const sourceCustody = bundledInstallation
        ? { kind: 'bundled_first_party' as const, packagedRuntime: { kind: 'cli_version_root' as const, versionRootId: 'database-daemon-build' } }
        : { kind: 'development' as const, registeredRootId: 'database-source-root' };
    const executionOrigin = { serverIdentityId: SERVER_IDENTITY, sourceRef: { machineId: MACHINE_ID, pluginId: PLUGIN_ID, sourceCustody } };
    const declaration = await (BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0] as unknown as { loadDeclaration(): Promise<{ entriesById: Record<string, object>; pluginVersion: string;
        normalizedManifest: { contributes: { actions: readonly { id: string; title: unknown; scopes: unknown; surfaces: unknown; dangerLevel: unknown; confirmation?: unknown; execution?: { target?: string } }[] } } }> }).loadDeclaration();
    const wire = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById: { [PLUGIN_ID]: { id: PLUGIN_ID, displayName: 'Database Workbench', version: declaration.pluginVersion, enabled: true,
            source: sourceCustody.kind === 'bundled_first_party' ? { kind: 'bundled', locator: PLUGIN_ID } : { kind: 'localPath', locator: sourceCustody.registeredRootId },
            occurrenceId: 'database-install', executionOrigin, sourceCustody,
            declaresContributionPoints: false } },
        resourcesById: { [`${PLUGIN_ID}/${DATABASE_CONNECTION_RESOURCE_ID_V1}`]: { id: DATABASE_CONNECTION_RESOURCE_ID_V1, pluginId: PLUGIN_ID,
            occurrenceId: 'database-install', executionOrigin, resourceKind: 'config', scope: 'surface', execution: { target: 'daemon' }, contentType: 'application/json' } },
        actionsById: Object.fromEntries(declaration.normalizedManifest.contributes.actions.filter(action => action.execution?.target !== 'client').map(action => [`${PLUGIN_ID}/${action.id}`, {
            id: action.id, pluginId: PLUGIN_ID, occurrenceId: 'database-install', title: action.title, scopes: action.scopes, surfaces: action.surfaces, placementBindings: [],
            dangerLevel: action.dangerLevel, ...(action.confirmation ? { confirmation: action.confirmation } : {}), execution: { target: 'daemon' }, available: true, executionOrigin,
            authorization: { generation: { targetGeneration: 'database-install', desiredGeneration: 'database-install', appliedGeneration: 'database-install' },
                resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] } }])),
        familiesById: { pluginUi: { family: 'pluginUi', entriesById: Object.fromEntries(Object.entries(declaration.entriesById)
            .map(([id, entry]) => [id, { ...entry, occurrenceId: 'database-install', executionOrigin,
                ...(id.startsWith('surfacePlacement:') ? { runtime: { resourceCapability: { readable: true, dynamic: true } } } : {}) }])) } },
        ...(activationRefused ? { actionsById: {}, diagnostics: [{
            version: 1, id: 'database-activation-diagnostic', data: { code: 'plugin_activation_failed', severity: 'error' },
            plugin: { id: PLUGIN_ID, version: declaration.pluginVersion, source: 'bundled' }, stage: 'activation',
            host: 'daemon', platform: 'linux', occurredAtMs: 1, resolution: { state: 'current' },
        }] } : {}),
    });
    const held = new Map<string, { ready: Promise<void>; release(): void }>();
    const seen: string[] = [];
    function pageFor(resource: PluginUiHostReadReferenceV1) {
        if (resource.hostRead !== 'database.connection' || formatQualifiedPluginActionId(resource.input.action) !== DATABASE_DESCRIBE_ACTION_ID_V1) {
            throw new Error('Expected the mounted Database connection read');
        }
        const { target } = DatabaseDescribeInputV1Schema.parse(resource.input.input);
        if (target.kind !== 'worktree' || (target.source.kind !== 'service' && target.source.kind !== 'sqlite_file')) {
            throw new Error('Expected a worktree database');
        }
        const label = target.source.kind === 'service' ? target.source.serviceId : target.source.path;
        const stored = databases.find(entry => entry.label === label);
        if (!stored) throw new Error(`Unknown database ${label}`);
        const descriptor = target.source.kind === 'sqlite_file' ? { ...stored, target } : stored;
        const text = JSON.stringify(DatabaseDemandSnapshotV1Schema.parse({ descriptor, ownWriteRevision: 0, relationRevisions: [] }));
        return { label: descriptor.label, page: { contentType: 'application/json',
            digest: `sha256:${createHash('sha256').update(text).digest('hex')}`,
            bytesBase64: encodeBase64(new TextEncoder().encode(text)) } } as const;
    }
    await answerExternalActionAccountForHome(account.home, account.serverId, {
        machineId: MACHINE_ID, installationId: INSTALLATION_ID, actionId: ACTION_INVOKE_ACTION_ID_V1, tokenEpoch: 0,
        requesterInvocation: 'optional',
        async execute(input, context) {
            const continuation = context.envelope.resourceContinuation;
            if (continuation) {
                if (continuation.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ || !context.invocation) {
                    throw new Error('Expected a signed mounted Database Resource read');
                }
                const { resource } = continuation.params;
                const { label, page } = pageFor(resource);
                seen.push(`signed Resource read: ${label}`);
                const pending = held.get(label);
                if (pending) await waitForNetworkResponseForTests(pending.ready, context.signal);
                return { ok: true, resource, ...page };
            }
            const selected = ActionInvokeInputSchema.parse(context.invocation?.selectedActionInput?.input ?? input);
            if (selected.action.pluginId !== PLUGIN_ID) throw new Error('Expected a Database Action');
            const result = answerAction(selected.action.localId, selected.input, databases);
            seen.push(`signed ${formatQualifiedPluginActionId(selected.action)}`);
            if (result === undefined) throw new Error(`Unexpected Database Action ${selected.action.localId}`);
            return result;
        },
    });
    if (!bundledInstallation || databases.some(entry => entry.engine === 'sqlite')) resourceSocket = installHostResourceWatchSocket(resource => {
        const { label, page } = pageFor(resource);
        const pending = held.get(label);
        return { actionId: ACTION_INVOKE_ACTION_ID_V1, digest: () => page.digest, holdOpen: Boolean(pending),
            // The daemon sends the admitted Database snapshot before its digest-only open frame.
            ...(!pending ? { baseline: () => [page] } : {}),
            onOpen() { seen.push(`signed Resource follow: ${label}`); } };
    });
    packaged.machineRpc.mockImplementation(request => {
        seen.push(request.method);
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection: wire };
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) return { ok: true, inputSchema: {} };
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            const { qualifiedActionId, input } = request.payload as { qualifiedActionId: string; input: unknown };
            const result = answerAction(qualifiedActionId.slice(PLUGIN_ID.length + 1), input, databases);
            seen.push(`${qualifiedActionId}${result === undefined ? ' (unanswered)' : ''}`);
            return result === undefined ? new Promise(() => {}) : { ok: true, result };
        }
        if (route.desktop) return { ok: false, success: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
        throw new Error(`The daemon fixture does not answer ${request.method}`);
    });
    return { wire, hold(label: string) {
        let release!: () => void;
        const ready = new Promise<void>(resolve => { release = resolve; });
        held.set(label, { ready, release });
    }, release(label: string) { held.get(label)?.release(); held.delete(label); }, seen };
}

async function signIn(otherMachineOffline = false) {
    const installationMlDsa65PublicKey = await servedMachineActionRelayInstallationPublicKey();
    await account.restore({ currentAccount: true, machines: [createMachineFixture({ id: MACHINE_ID, installationId: INSTALLATION_ID,
        installationMlDsa65PublicKey, active: true, activeAt: Date.now(), daemonState: pluginArtifactTransferDaemonState }),
        ...(otherMachineOffline ? [createMachineFixture({ id: 'database-other-machine', installationId: 'other-installation',
            active: false, activeAt: 1 })] : [])],
        features: createRootLayoutFeaturesResponse({ features: {
            plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } } },
            machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: false }, serverRouted: { enabled: false } } },
        } }), serverIdentityId: SERVER_IDENTITY });
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    return scope;
}

async function signInBeforePairing() {
    const bundled = BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0]!;
    const materialization = PluginMachineMaterializationV1Schema.parse({
        pluginId: PLUGIN_ID, version: bundled.pluginVersion, machineId: MACHINE_ID, serverIdentityId: SERVER_IDENTITY,
        materializationId: 'database-install', sourceClass: 'bundledFirstParty', portableRelease: false,
        enabled: true, trustState: 'trusted', observedAt: Date.now(), uiArtifacts: [],
    });
    const installationMlDsa65PublicKey = await servedMachineActionRelayInstallationPublicKey();
    const { decodeBase64, encodeBase64 } = await import('@/encryption/base64');
    const installationKey = decodeBase64(installationMlDsa65PublicKey, 'base64url');
    const machine = createMachineFixture({ id: MACHINE_ID, installationId: INSTALLATION_ID, installationMlDsa65PublicKey,
        metadata: createMachineMetadataFixture(machineMetadataKeysFixture(installationKey)),
        active: true, activeAt: Date.now(), daemonState: pluginArtifactTransferDaemonState });
    const secret = new Uint8Array(32).fill(93);
    let paired = false;
    const hint = { pluginDomain: 'availability' as const, pluginId: PLUGIN_ID };
    const change = { cursor: 1, kind: 'pluginDomain' as const, entityId: buildPluginDomainAccountChangeEntityId(hint), hint, changedAt: Date.now() };
    await account.restore({ accountId: PAIRING_ACCOUNT_ID, currentAccount: true, e2eeSecret: secret,
        features: createRootLayoutFeaturesResponse({ features: {
            plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } } },
            machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: false }, serverRouted: { enabled: false } } },
        } }), serverIdentityId: SERVER_IDENTITY,
        httpAnswers: {
            [`POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`]: {
                select: () => {
                    const cursor = paired ? 2 : 1;
                    return { body: { availabilityCursor: cursor, inventoryComplete: true, releases: [],
                        snapshots: paired ? [{ serverIdentityId: SERVER_IDENTITY, machineId: MACHINE_ID, materializations: [materialization] }] : [] } };
                },
            },
            [`POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`]: {
                select: () => ({ body: { availabilityCursor: paired ? 2 : 1, pluginIds: [PLUGIN_ID], failedPluginIds: [],
                    intentReads: [{ pluginId: PLUGIN_ID, response: { availabilityCursor: paired ? 2 : 1,
                        hostingCapability: { enabled: false }, intent: null, release: null, uiArtifacts: [], packageAssets: [] } }] } }),
            },
            '/v1/machines': { body: [] },
            '/v2/changes': { select: (_input, request) => ({ body: {
                changes: paired && Number(new URL(request.url).searchParams.get('after')) < change.cursor ? [change] : [],
                nextCursor: paired ? change.cursor : 0,
            } }) },
        },
    });
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    return { scope, async pair(socket: import('socket.io-client').Socket, failFirstProjection = true) {
        const { Encryption } = await import('@/sync/encryption/encryption');
        const writer = await Encryption.create(secret);
        const key = writer.getContentPrivateKey();
        const dataEncryptionKey = encodeBase64(await writer.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }));
        await writer.initializeMachines(new Map([[MACHINE_ID, key]]));
        const cipher = writer.getMachineEncryption(MACHINE_ID)!;
        let described = false;
        const emitWithAck = socket.emitWithAck.bind(socket);
        const timeout = vi.spyOn(socket, 'timeout').mockReturnValue(socket);
        const ack = vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return emitWithAck(event, payload);
            const rpc = payload as SocketRpcRequestPayload;
            expect(rpc.method.startsWith(`${MACHINE_ID}:`)).toBe(true);
            const method = rpc.method.slice(MACHINE_ID.length + 1);
            const content = { mode: 'e2ee' as const, cipher };
            const request = await socketRpcCodec.decodeRequestParams(content, rpc.params, rpc.method);
            const first = failFirstProjection && !described && method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE;
            if (first) described = true;
            const result = await packaged.machineRpc({ method, payload: request.params });
            if (first) return { ok: false, error: 'Machine relay unavailable', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE };
            return { ok: true, result: await socketRpcCodec.encodeResponse(content, result, request.callId, rpc.responseContentVersion) };
        });
        const now = Date.now();
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { sealMachineInstallationKeySelfBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
        const { installationXWingPublicKey } = servedMachineActionRelayInstallationRecipient(INSTALLATION_ID);
        const installationKeySelfBindingV1 = sealMachineInstallationKeySelfBindingV1({
            contentRoot: deriveAccountContentRootV2(secret),
            randomBytes: length => new Uint8Array(length).fill(93),
            target: { homeId: SERVER_IDENTITY, accountId: PAIRING_ACCOUNT_ID, machineId: MACHINE_ID, installationId: INSTALLATION_ID,
                installationMlDsa65PublicKey: installationKey, installationXWingPublicKey: decodeBase64(installationXWingPublicKey, 'base64url') },
        });
        const plain = createPlainMachineRowFixture({ id: MACHINE_ID, accountId: PAIRING_ACCOUNT_ID, machine });
        const row = { ...plain, storageMode: 'e2ee' as const, dataEncryptionKey, installationXWingPublicKey, installationKeySelfBindingV1,
            metadata: await cipher.encryptMetadata(machine.metadata!),
            daemonState: await cipher.encryptDaemonState(machine.daemonState!),
            keyBasis: { dataEncryptionKey, metadataVersion: machine.metadataVersion, daemonStateVersion: machine.daemonStateVersion },
            access: { ...plain.access, resourceMode: 'e2ee' as const },
            active: false, activeAt: now, updatedAt: now, createdAt: now, presenceProtocolVersion: 1 as const,
        };
        let latest = row;
        account.home.answer(scope.serverId, '/v1/machines', { select: () => ({ body: [latest] }) });
        account.home.answer(scope.serverId, 'POST /v1/machines/read-batch', { select: async input =>
            ({ body: await createMachineReadBatchResponseFixture(input, id => id === MACHINE_ID ? latest : null).json() }) });
        deliverServerSocketUpdate(socket, { id: 'database-machine-registered', seq: 2, createdAt: now,
            body: { ...row, t: 'new-machine', machineId: MACHINE_ID } });
        function announceActivity(active: boolean) {
            latest = { ...row, active, activeAt: Date.now() };
            const activity = { type: 'machine-activity', id: MACHINE_ID,
                active, activeAt: latest.activeAt, ...(active ? { reconnected: true } : {}) };
            for (const listener of socket.listeners('ephemeral')) listener(activity);
            for (const listener of socket.listenersAny()) listener('ephemeral', activity);
        }
        function announceOnline(reportMaterialization = true) {
            announceActivity(true);
            if (!reportMaterialization) return;
            paired = true;
            deliverServerSocketUpdate(socket, { id: 'database-materialization-reported', seq: change.cursor, createdAt: Date.now(),
                body: { t: 'account-change', changeKinds: ['pluginDomain'], entityIds: [change.entityId],
                    rows: { v: 1, after: 0, page: { changes: [change], nextCursor: change.cursor } } } });
        }
        return { announceOnline, announceOffline: () => announceActivity(false),
            restoreSocket: () => { ack.mockRestore(); timeout.mockRestore(); } };
    } };
}

const hrefFor = (serverId: string, descriptor: DatabaseDescriptorV1, place = '') => buildPluginAppPageRoutePath({ pluginId: PLUGIN_ID, localId: 'database-workbench',
    subPath: encodeWorkbenchRootSubPath(descriptor.target, { engine: descriptor.engine, label: descriptor.label, origin: 'web' }) + place, view: null,
    machine: { serverId, machineId: MACHINE_ID, installationId: INSTALLATION_ID } });

function WorkspaceSceneTab({ tab, focused, navigation, pathname, children }: React.PropsWithChildren<Readonly<{
    tab: Workspace['state']['tabs'][string];
    focused: boolean;
    navigation: Workspace;
    pathname: string;
}>>) {
    const [visited, setVisited] = React.useState(false);
    React.useEffect(() => { if (focused) setVisited(true); }, [focused]);
    if (!focused && !visited) return null;
    const { subPath } = tab.target.params;
    return <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={pathname} focused={focused}
        visible={focused} phone={false} navigation={navigation.navigationForTab(tab.id)}>
        {children ?? <PluginAppPageScreen pluginId={PLUGIN_ID} localId="database-workbench" subPath={Array.isArray(subPath) ? subPath.join('/') : subPath ?? ''} />}
    </DestinationInstanceHost>;
}

function WorkspaceScene({ Project, Machine }: { Project?: React.ComponentType; Machine?: React.ComponentType }) {
    const projection = useAppShellPluginUiPageProjection();
    const localize = useProjectedPluginLocalizedTextResolver();
    const placements = React.useMemo(() => selectPluginPagePlacements(projection.pluginUiProjection, { container: 'appPage', targetKind: 'app' }), [projection.pluginUiProjection]);
    const pages = usePluginPages({ target: { kind: 'app' }, placements, localize });
    const catalog = React.useMemo(() => resolveCompactAppDestinations({ pages, builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } }), [pages]);
    return <WorkspaceProvider enabled catalog={catalog}>{navigation => {
        const group = navigation.state.groups[navigation.state.focusedGroupId]!;
        return <>
            {React.createElement('WorkspaceOwner', { navigation, pages })}
            <WorkspaceGroupTabs workspace={navigation} group={group} catalog={catalog} focused placement="bar" />
            {group.tabIds.map(id => {
                const tab = navigation.state.tabs[id]!;
                const child = tab.target.kind === 'project' && Project ? <Project />
                    : tab.target.kind === 'machines' && tab.target.params.id && Machine ? <Machine /> : null;
                if (!child && !tab.target.kind.startsWith('plugin:')) return null;
                const pathname = child ? hrefForDestinationRef(catalog, tab.target)?.split(/[?#]/, 1)[0] ?? ''
                    : `/${tab.id}/${String(tab.target.params.subPath)}`;
                return <WorkspaceSceneTab key={id} tab={tab} pathname={pathname} focused={id === group.activeTabId}
                    navigation={navigation}>{child}</WorkspaceSceneTab>;
            })}
        </>;
    }}</WorkspaceProvider>;
}

function TitleFixtureShell({ children }: React.PropsWithChildren) {
    return <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
        <AppShellPluginUiProjectionProvider>{children}</AppShellPluginUiProjectionProvider>
    </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>;
}

type Rendered = Awaited<ReturnType<typeof renderWithAppProviders>>;
async function measureBrowse(screen: Rendered, settle: (check: () => void) => Promise<void>) {
    const stage = () => screen.tree.root.findAllByProps({ testID: 'database-data:stage' }).find(node => typeof node.props.onLayout === 'function');
    await settle(() => expect(stage()).toBeDefined());
    await act(async () => { stage()!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 900 } } }); });
}

const inspect = (screen: Rendered) => ({
    text: () => screen.tree.root.findAll(node => typeof node.props.children === 'string').map(node => node.props.children as string).join('\n'),
    row: (name: string) => screen.tree.root.findAll(node => typeof node.props.onPress === 'function' && String(node.props.accessibilityLabel ?? '').startsWith(name)).at(-1),
    failures: () => [...new Set(screen.tree.root.findAll(node => node.props.error instanceof Error).map(node => {
        const error = node.props.error as Error & { code?: string };
        return `${error.code ?? error.name}: ${error.message}`;
    }))],
});

async function openWorkspace(desktop?: { Project: React.ComponentType; Machine: React.ComponentType }) {
    const screen = await renderWithAppProviders(<TitleFixtureShell><WorkspaceScene {...desktop} /></TitleFixtureShell>);
    const owner = () => screen.tree.root.findByType('WorkspaceOwner' as never).props as { navigation: Workspace; pages: readonly unknown[] };
    const titles = () => screen.tree.root.findAllByType(DocumentTabStrip).flatMap(strip => strip.props.tabs
        .map((tab: { titleSource?: { getSnapshot(): string | null }; title: string }) => tab.titleSource?.getSnapshot() ?? tab.title));
    const settle = async (check: () => void) => waitForHomeGovernance(async () => { await flushHookEffects(); check(); });
    await settle(() => expect(owner().pages.length).toBeGreaterThan(0));
    const open = async (href: string) => {
        await act(async () => { owner().navigation.openHref(href, { mode: 'newTab' }); });
        const state = owner().navigation.state;
        return state.groups[state.focusedGroupId]!.activeTabId;
    };
    const report = (seen: readonly string[]) => JSON.stringify({ seen: [...new Set(seen)], titles: titles(),
        publishers: screen.tree.root.findAll(node => node.props.pageChrome != null).slice(0, 6).map(node => Object.keys(node.props.pageChrome)),
        failures: [...new Set(screen.tree.root.findAll(node => node.props.error instanceof Error).map(node => {
            const error = node.props.error as Error & { code?: string };
            return `${error.code ?? error.name}: ${error.message}`;
        }))],
        ids: [...new Set(screen.tree.root.findAll(node => typeof node.props.testID === 'string').map(node => node.props.testID as string))].slice(0, 60),
        chain: (() => { const names: string[] = []; const walk = (node: import('react-test-renderer').ReactTestInstance) => { const type = node.type as { displayName?: string; name?: string };
            if (typeof node.type !== 'string') names.push(type.displayName ?? type.name ?? '?'); for (const child of node.children) if (typeof child !== 'string') walk(child); };
            const host = screen.tree.root.findAllByProps({ testID: 'plugin-app-page-host' })[0]; if (host) walk(host); return names.slice(0, 60); })(),
        text: [...new Set(screen.tree.root.findAll(node => typeof node.props.children === 'string').map(node => node.props.children as string))].slice(0, 60) });
    /** The page's own label, in the language shown now. */
    const label = () => (owner().pages[0] as { label: string }).label;
    return { screen, owner, titles, settle, open, report, label, ...inspect(screen) };
}

describe('the tab of a Database page', () => {
    it('retargets the one Workbench tab and says the database it shows', async () => {
        const billing = database('billing_dev');
        const analytics = database('analytics');
        const scope = await signIn();
        const daemon = await serveDatabases([billing, analytics]);
        const workspace = await openWorkspace();
        try {
            const id = await workspace.open(hrefFor(scope.serverId, billing));
            await workspace.settle(() => expect(workspace.titles(), workspace.report(daemon.seen)).toContain('billing_dev'));
            expect(await workspace.open(hrefFor(scope.serverId, analytics))).toBe(id);
            await workspace.settle(() => expect(workspace.titles()).toEqual(['Home', 'analytics']));
            expect(daemon.seen).toEqual(expect.arrayContaining(['signed Resource follow: billing_dev', 'signed Resource follow: analytics']));
        } finally { await workspace.screen.unmount(); }
    });

    it('says "Database" while the page has no name, and never the database it replaced', async () => {
        const billing = database('billing_dev');
        const analytics = database('analytics');
        const scope = await signIn();
        const daemon = await serveDatabases([billing, analytics]);
        daemon.hold('analytics');
        const workspace = await openWorkspace();
        try {
            // The plugin's own catalogue names no database.
            await workspace.open(buildPluginAppPageRoutePath({ pluginId: PLUGIN_ID, localId: 'database-workbench', subPath: '', view: null, machine: null }));
            await workspace.settle(() => expect(workspace.titles().at(-1)).toBe('Database'));
            const id = await workspace.open(hrefFor(scope.serverId, billing));
            await workspace.settle(() => expect(workspace.titles().at(-1)).toBe('billing_dev'));
            await act(async () => { workspace.owner().navigation.navigationForTab(id).replace(hrefFor(scope.serverId, analytics)); });
            await flushHookEffects();
            expect(workspace.titles().at(-1)).toBe('Database');
            daemon.release('analytics');
        } finally { await workspace.screen.unmount(); }
    });

    it('returns to "Database" when the database is forgotten in place, and keeps a stated name through a language change', async () => {
        const billing = database('billing_dev');
        const scope = await signIn();
        await serveDatabases([billing]);
        const workspace = await openWorkspace();
        const { commitPreferredLanguage } = await import('@/text/preferredLanguage');
        try {
            await workspace.open(hrefFor(scope.serverId, billing));
            await workspace.settle(() => expect(workspace.titles().at(-1)).toBe('billing_dev'));
            await act(async () => { commitPreferredLanguage('fr'); });
            await flushHookEffects();
            expect(workspace.titles().at(-1)).toBe('billing_dev');
            // The callback "Forget database" settles with: the page stays at its address and says the database is gone.
            const page = workspace.screen.tree.root.findAll(node => typeof node.props.onForgot === 'function')[0]!;
            await act(async () => { page.props.onForgot(); });
            await workspace.settle(() => expect(workspace.titles().at(-1)).toBe(workspace.label()));
        } finally { await act(async () => { commitPreferredLanguage(null); }); await workspace.screen.unmount(); }
    });

    it('keeps the database on the tab while a row is open beside its table', async () => {
        const billing = database('billing_dev');
        const scope = await signIn();
        const daemon = await serveDatabases([billing]);
        const workspace = await openWorkspace();
        try {
            await workspace.open(hrefFor(scope.serverId, billing, '/data/public/invoices'));
            await measureBrowse(workspace.screen, workspace.settle);
            await workspace.settle(() => expect(workspace.row('INV-1'), workspace.report(daemon.seen)).toBeDefined());
            expect(workspace.titles().at(-1)).toBe('billing_dev');
            expect(workspace.text()).not.toContain('int8 · key');
            await act(async () => { workspace.row('INV-1')!.props.onPress(); });
            await workspace.settle(() => expect(workspace.text()).toContain('int8 · key'));
            expect(workspace.titles().at(-1)).toBe('billing_dev');
        } finally { await workspace.screen.unmount(); }
    });

    it('restores the one Workbench tab and reads the last database name after a reload', async () => {
        const { getPersistenceStorage, publishPersistenceStorageCleared } = await import('@/sync/domains/state/persistenceStorage');
        const { parseWorkspaceLayout, workspaceLayoutScopeKey } = await import('@/components/appShell/workspace/workspacePersistence');
        const { workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
        const billing = database('billing_dev');
        const analytics = database('analytics');
        const scope = await signIn();
        const daemon = await serveDatabases([billing, analytics]);
        const before = await openWorkspace();
        let tabId: string;
        let target: Workspace['state']['tabs'][string]['target'];
        try {
            await before.open(hrefFor(scope.serverId, billing));
            await before.settle(() => expect(before.titles().at(-1)).toBe('billing_dev'));
            tabId = await before.open(hrefFor(scope.serverId, analytics));
            await before.settle(() => expect(before.titles()).toEqual(['Home', 'analytics']));
            target = before.owner().navigation.state.tabs[tabId]!.target;
            const key = workspaceLayoutScopeKey({ ...scope, windowId: 'main' });
            const saved = workspaceLayoutsState.readStrict(key, parseWorkspaceLayout);
            expect(saved).toMatchObject({ tabs: { [tabId]: { target } } });
        } finally { await before.screen.unmount(); }

        // Reload the written device layout; no transient title can be reused by the new renderer.
        const device = getPersistenceStorage();
        const layout = device.getAllKeys().filter(key => key.startsWith('ui-state:workspace-layout'))
            .map(key => [key, device.getString(key)!] as const);
        for (const [key] of layout) device.delete(key);
        publishPersistenceStorageCleared();
        for (const [key, raw] of layout) device.set(key, raw);
        const follows = () => daemon.seen.filter(entry => entry === 'signed Resource follow: analytics').length;
        const previousFollows = follows();
        const after = await openWorkspace();
        try {
            const navigation = after.owner().navigation;
            const group = Object.values(navigation.state.groups).find(group => group.tabIds.includes(tabId));
            expect(navigation.state.tabs[tabId]?.target).toEqual(target);
            expect(group).toBeDefined();
            await act(async () => { navigation.activateTab(group!.id, tabId); });
            await after.settle(() => {
                expect(after.titles()).toEqual(['Home', 'analytics']);
                expect(follows()).toBeGreaterThan(previousFollows);
            });
        } finally { await after.screen.unmount(); }
    });

    it('speaks the shown name on the tab and its close button', async () => {
        const billing = database('billing_dev');
        const scope = await signIn();
        await serveDatabases([billing]);
        const workspace = await openWorkspace();
        try {
            await workspace.open(hrefFor(scope.serverId, billing));
            await workspace.settle(() => expect(workspace.titles().at(-1)).toBe('billing_dev'));
            const spoken = workspace.screen.tree.root.findAll(node => typeof node.type === 'string' && typeof node.props.accessibilityLabel === 'string')
                .map(node => node.props.accessibilityLabel as string).filter(label => label.includes('billing_dev'));
            expect(spoken).toEqual(expect.arrayContaining([t('session.detailsPanel.openTabA11y', { title: 'billing_dev' }), `${t('session.detailsPanel.closeTabA11y')}: billing_dev`]));
        } finally { await workspace.screen.unmount(); }
    });
});

/** The Session's details tabs over the real plugin host, each opened with the launch the Database rail sends. */
async function openDetails(tabs: readonly Readonly<{ key: string; localId: string; launch: unknown }>[], container: 'detailsTab' | 'page' = 'detailsTab') {
    const { DetailsTabGroupPanel } = await import('@/components/appShell/panes/details/workspace/DetailsTabGroupPanel');
    const { PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces/PluginSurfaceHost');
    const { useSessionDetailsPanelPluginRuntime } = await import('@/components/sessions/panes/useSessionDetailsPanelPluginRuntime');
    const { Stack } = await import('@/components/appShell/workspace/destinationRoute');
    const { createSessionFixture } = await import('@/dev/testkit');
    const { storage } = await import('@/sync/domains/state/storage');
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    const session = createSessionFixture({ id: 'database-session', serverId: scope.serverId, ownerAccountId: scope.accountId, metadata: { machineId: MACHINE_ID, path: '/project', host: 'devbox' } });
    await act(async () => { storage.setState(state => ({ sessions: { ...state.sessions, [session.id]: session } })); });
    function Surface(props: Readonly<{ tab: (typeof tabs)[number] }>) {
        const runtime = useSessionDetailsPanelPluginRuntime({ sessionId: session.id, routeServerId: scope.serverId, platform: 'web' });
        const placement = runtime.pluginUiProjection?.surfacePlacementsById[`surfacePlacement:${PLUGIN_ID}:${props.tab.localId}`];
        return placement ? <PluginSurfacePlacementHost placement={placement} pluginUiProjection={runtime.pluginUiProjection} machineId={runtime.machineId} serverId={runtime.serverId}
            sessionId={session.id} platform={runtime.platform} projectionInteractionEnabled={runtime.phase === 'current' && runtime.interactionEnabled}
            launchInput={props.tab.launch as never} /> : null;
    }
    const states = tabs.map(tab => ({ key: tab.key, kind: 'plugin', title: 'Database', isPinned: true, isPreview: false, resource: { kind: 'plugin' } }));
    const pane = { setActiveDetailsTab: vi.fn(), pinDetailsTab: vi.fn(), unpinDetailsTab: vi.fn(), closeDetailsTab: vi.fn() };
    const screen = await renderWithAppProviders(<TitleFixtureShell>
        {container === 'detailsTab' ? <DetailsTabGroupPanel pane={pane as never} testIds={{ tab: (key: string) => `details-${key}` }}
            group={{ id: 'group:1', tabKeys: states.map(tab => tab.key), activeTabKey: states[0]!.key, tabs: states, isFocused: true } as never}
            renderTabContent={(tab: { key: string }) => <Surface tab={tabs.find(entry => entry.key === tab.key)!} />} />
            : <HostingPage><Stack.Screen options={{ title: 'Build machine' }} /><Surface tab={tabs[0]!} /></HostingPage>}
    </TitleFixtureShell>);
    const titles = () => screen.tree.root.findAllByType(DocumentTabStrip).flatMap(strip => strip.props.tabs.map((tab: { title: string }) => tab.title));
    const settle = async (check: () => void) => waitForHomeGovernance(async () => { await flushHookEffects(); check(); });
    return { screen, titles, settle, ...inspect(screen) };
}

/** A page with its own name (a Machine's) that draws the plugin inside it. */
function HostingPage(props: Readonly<{ children: React.ReactNode }>) {
    const [catalog] = React.useState(() => resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } }));
    return <WorkspaceProvider enabled catalog={catalog}>{navigation => {
        const group = navigation.state.groups[navigation.state.focusedGroupId]!;
        const tab = navigation.state.tabs[group.activeTabId]!;
        return <>
            {React.createElement('HostingTitle', { title: navigation.readDestinationTitles?.()[tab.id]?.title ?? null })}
            <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname="/machine" focused visible phone={false} navigation={navigation.navigationForTab(tab.id)}>{props.children}</DestinationInstanceHost>
        </>;
    }}</WorkspaceProvider>;
}

const launchFor = (descriptor: DatabaseDescriptorV1, place?: string) => {
    if (descriptor.target.kind !== 'worktree') throw new Error('Expected a worktree database');
    const { accountId, installationId, projectKey, workspace } = descriptor.target;
    return { scope: { kind: 'worktree', accountId, installationId, projectKey, workspace }, descriptor, ...(place === undefined ? {} : { place }) };
};

describe('a details tab of the Database rail', () => {
    it('says the table it shows while a row opens and closes; Console and Findings keep the label', async () => {
        const billing = database('billing_dev');
        await signIn();
        const daemon = await serveDatabases([billing]);
        const details = await openDetails([
            { key: 'table', localId: 'database-session-details', launch: launchFor(billing, 'data/public/invoices') },
            { key: 'console', localId: 'database-session-details', launch: launchFor(billing, 'console') },
            { key: 'findings', localId: 'insights-session-details', launch: launchFor(billing) },
        ]);
        try {
            await measureBrowse(details.screen, details.settle);
            await details.settle(() => expect(details.row('INV-1'), JSON.stringify([daemon.seen, details.titles(), details.failures(), details.text()]).slice(0, 4000)).toBeDefined());
            expect(details.titles()).toEqual(['invoices', 'Database', 'Database']);
            await act(async () => { details.row('INV-1')!.props.onPress(); });
            await details.settle(() => expect(details.text()).toContain('invoices · id 1'));
            expect(details.titles()[0]).toBe('invoices');
            // React Test Renderer mounts the row body without a navigation header outlet.
            // Close through the open row's published header callback.
            const root = details.screen.tree.root;
            const header = root.findAll(node => node.props.title === 'INV-1' && typeof node.props.onClose === 'function').at(-1);
            const inline = root.findAll(node => typeof node.props.inlineHeader?.onClose === 'function').at(-1);
            const close = header?.props.onClose ?? inline?.props.inlineHeader.onClose;
            expect(close, 'the opened row publishes a close callback').toBeTypeOf('function');
            await act(async () => { close(); });
            await details.settle(() => expect(details.text()).not.toContain('invoices · id 1'));
            expect(details.titles()[0]).toBe('invoices');
        } finally { await details.screen.unmount(); }
    });

    it('never renames a page that draws the plugin inside it', async () => {
        const billing = database('billing_dev');
        await signIn();
        const daemon = await serveDatabases([billing]);
        const host = await openDetails([{ key: 'table', localId: 'database-session-details', launch: launchFor(billing, 'data/public/invoices') }], 'page');
        try {
            await measureBrowse(host.screen, host.settle);
            await host.settle(() => expect(host.row('INV-1'), JSON.stringify([daemon.seen, host.failures(), host.text()]).slice(0, 4000)).toBeDefined());
            expect(host.screen.tree.root.findByType('HostingTitle' as never).props.title).toBe('Build machine');
        } finally { await host.screen.unmount(); }
    });
});

async function signInBeforeSharing() {
    const installKey = await servedMachineActionRelayInstallationPublicKey();
    const machine = createPlainSharedMachineRowFixture({ id: MACHINE_ID, custodianAccountId: 'database-test-custodian',
        machine: createMachineFixture({ id: MACHINE_ID, installationId: INSTALLATION_ID, installationMlDsa65PublicKey: installKey,
            active: true, activeAt: Date.now(), daemonState: pluginArtifactTransferDaemonState }) });
    const { createPackageAssetArchiveV1, PluginReleaseFactsV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const bundled = BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0]!;
    const packageAssets = createPackageAssetArchiveV1({
        manifest: bundled.presentationManifest,
        files: Object.values(bundled.presentationManifest.contributes.resources)
            .flatMap(resource => resource.kind === 'asset' ? [{ path: resource.path, bytes: new TextEncoder().encode('{}') }] : []),
    })!;
    const { archiveDigestSha256 } = packageAssets.descriptor;
    const release = PluginReleaseFactsV1Schema.parse({
        ref: { pluginId: PLUGIN_ID, version: bundled.pluginVersion }, archiveDigestSha256,
        normalizedManifest: bundled.presentationManifest, collectionContracts: [], uiSlots: [],
        packageAssetArchive: packageAssets.descriptor,
    });
    const materialization = PluginMachineMaterializationV1Schema.parse({
        pluginId: PLUGIN_ID, version: BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0]!.pluginVersion,
        machineId: MACHINE_ID, serverIdentityId: SERVER_IDENTITY, materializationId: 'database-install',
        sourceClass: 'versionedArchive', portableRelease: true, archiveDigestSha256, enabled: true, trustState: 'trusted',
        observedAt: Date.now(), uiArtifacts: [],
    });
    let shared = false;
    const change = { cursor: 1, kind: MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1, entityId: MACHINE_ID, changedAt: Date.now() };
    await account.restore({ currentAccount: true, e2eeSecret: new Uint8Array(32).fill(27), serverIdentityId: SERVER_IDENTITY,
        features: createRootLayoutFeaturesResponse({ features: {
            plugins: { enabled: true, ui: { enabled: true, reactNativeBundles: { enabled: true } } },
            machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: false }, serverRouted: { enabled: false } } },
        } }),
        httpAnswers: {
            [`POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`]: {
                select: () => ({ body: { availabilityCursor: shared ? 2 : 1, inventoryComplete: true, releases: shared ? [release] : [],
                    snapshots: shared ? [{ serverIdentityId: SERVER_IDENTITY, machineId: MACHINE_ID, materializations: [materialization] }] : [] } }),
            },
            [`POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`]: {
                select: () => ({ body: { availabilityCursor: shared ? 2 : 1, pluginIds: [PLUGIN_ID], failedPluginIds: [],
                    intentReads: [{ pluginId: PLUGIN_ID, response: { availabilityCursor: shared ? 2 : 1,
                        hostingCapability: { enabled: false }, intent: null, release: null, uiArtifacts: [], packageAssets: [] } }] } }),
            },
            '/v2/changes': { select: (_input, request) => ({ body: {
                changes: shared && Number(new URL(request.url).searchParams.get('after')) < change.cursor ? [change] : [],
                nextCursor: shared ? change.cursor : 0,
            } }) },
            '/v1/machines': { select: () => ({ body: shared ? [machine] : [] }) },
            'POST /v1/machines/read-batch': { select: async input =>
                ({ body: await createMachineReadBatchResponseFixture(input, id => shared && id === MACHINE_ID ? machine : null).json() }) },
        },
    });
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    return (socket: import('socket.io-client').Socket) => {
        shared = true;
        deliverServerSocketUpdate(socket, { id: 'database-machine-share-ready', seq: 1, createdAt: change.changedAt,
            body: { t: 'account-change', changeKinds: [change.kind], entityIds: [change.entityId],
                rows: { v: 1, after: 0, page: { changes: [change], nextCursor: change.cursor } } } });
    };
}

describe('the Project checkout database connection', () => {
    it.each([
        { windowState: 'a fresh window', retainedMachine: false },
        { windowState: 'a window with a retained Machine tab', retainedMachine: true },
    ])('opens a checkout SQLite file from the desktop Project in $windowState', async ({ retainedMachine }) => {
        route.desktop = true;
        const scope = await signIn();
        const daemon = await serveDatabases([{ ...database('walk-c.sqlite'), engine: 'sqlite' }], true);
        const { ProjectDestinationBody } = await import('@/components/projects/detail/ProjectDestinationBody');
        const { MachinePageScreen } = await import('@/components/machines/page/MachinePageScreen');
        const { SessionCockpitChromeRegistryProvider } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { storage } = await import('@/sync/domains/state/storage');
        const checkout = { id: 'database-checkout', serverId: scope.serverId, machineId: MACHINE_ID,
            rootPath: '/project', projectKey: 'database-checkout', createdAtMs: 1 };
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [checkout] });
        const workspace = await openWorkspace({
            Project: () => <SessionCockpitChromeRegistryProvider><ProjectDestinationBody /></SessionCockpitChromeRegistryProvider>,
            Machine: MachinePageScreen,
        });
        const { screen, settle } = workspace;
        const report = () => JSON.stringify({
            workspace: JSON.parse(workspace.report(daemon.seen)),
            refusals: screen.tree.root.findAll(node => node.props.failure?.errorCode)
                .map(node => ({ code: node.props.failure.errorCode, cause: node.props.failure.failureCause })),
        });
        const press = (testID: string) => screen.tree.root.findAllByProps({ testID })
            .find(node => typeof node.props.onPress === 'function');
        try {
            if (retainedMachine) {
                await workspace.open(`/machines/${MACHINE_ID}?serverId=${encodeURIComponent(scope.serverId)}`);
                await settle(() => expect(screen.tree.root.findAllByProps({ testID: 'machine-page-tabs' }), report()).not.toHaveLength(0));
            }
            await workspace.open(`/projects/${checkout.id}/services?serverId=${encodeURIComponent(scope.serverId)}`);
            await settle(() => {
                expect(press('database.panel.connect'), report()).toBeDefined();
                expect(daemon.seen, report()).toContain(`${PLUGIN_ID}/${databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1)}`);
                expect(screen.tree.root.findAllByProps({ testID: 'database-find-looked.header' }), report()).not.toHaveLength(0);
            });
            await act(async () => { press('database.panel.connect')!.props.onPress(); });
            await settle(() => expect(press('database-connect-source:file'), report()).toBeDefined());
            await act(async () => { press('database-connect-source:file')!.props.onPress(); });
            const path = () => screen.tree.root.findAll(node => typeof node.props.onChangeText === 'function'
                && node.props.placeholder === 'Path relative to the checkout').at(-1);
            await settle(() => expect(path(), report()).toBeDefined());
            await act(async () => { path()!.props.onChangeText('walk-c.sqlite'); });
            const open = () => screen.tree.root.findAll(node => typeof node.props.onPress === 'function'
                && !node.props.disabled && (node.props.title === 'Open SQLite file' || node.props.accessibilityLabel === 'Open SQLite file')).at(-1);
            await settle(() => expect(open(), report()).toBeDefined());
            await act(async () => { open()!.props.onPress(); });
            await settle(() => expect(workspace.titles(), report()).toContain('walk-c.sqlite'));
            await settle(() => expect(workspace.row('invoices'), report()).toBeDefined());
            await act(async () => { workspace.row('invoices')!.props.onPress(); });
            await measureBrowse(screen, settle);
            await settle(() => {
                expect(workspace.row('INV-1'), report()).toBeDefined();
                expect(workspace.row('INV-2'), report()).toBeDefined();
            });
        } finally { await screen.unmount(); }
    });

    it.each([
        { fleet: 'one computer', otherMachineOffline: false, activationRefused: false },
        { fleet: 'another offline computer', otherMachineOffline: true, activationRefused: false },
        { fleet: 'another offline computer and a checkout activation refusal', otherMachineOffline: true, activationRefused: true },
    ])('settles opening a checkout SQLite file with $fleet', async ({ otherMachineOffline, activationRefused }) => {
        const scope = await signIn(otherMachineOffline);
        const daemon = await serveDatabases([], true, activationRefused);
        const { ProjectRightPanelServicesView } = await import('@/components/projects/detail/services/ProjectRightPanelServicesView');
        const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { buildLocalServiceInventoryState } = await import('@/dev/testkit');
        const { storage } = await import('@/sync/domains/state/storage');
        const checkout = { id: 'database-checkout', serverId: scope.serverId, machineId: MACHINE_ID,
            rootPath: '/project', projectKey: 'database-checkout' };
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [{ ...checkout, createdAtMs: 1 }] });
        const screen = await renderWithAppProviders(<TitleFixtureShell>
            <ProjectRightPanelServicesView machineId={checkout.machineId} serverId={checkout.serverId}
                workspaceRoot={checkout.rootPath} workspaceRefId={checkout.id}
                inventoryState={buildLocalServiceInventoryState({ rows: [] })} launcherState={null} publicPreviewState={null} />
        </TitleFixtureShell>);
        const press = (testID: string) => screen.tree.root.findAllByProps({ testID })
            .find(node => typeof node.props.onPress === 'function');
        const settle = async (check: () => void) => waitForHomeGovernance(async () => { await flushHookEffects(); check(); });
        const diagnostics = () => JSON.stringify({ seen: daemon.seen, text: inspect(screen).text(), failures: inspect(screen).failures() });
        try {
            await settle(() => expect(press('database.panel.connect'), diagnostics()).toBeDefined());
            await act(async () => { press('database.panel.connect')!.props.onPress(); });
            await settle(() => expect(press('database-connect-source:file'), diagnostics()).toBeDefined());
            await act(async () => { press('database-connect-source:file')!.props.onPress(); });
            const path = () => screen.tree.root.findAll(node => typeof node.props.onChangeText === 'function'
                && node.props.placeholder === 'Path relative to the checkout').at(-1);
            await settle(() => expect(path(), diagnostics()).toBeDefined());
            await act(async () => { path()!.props.onChangeText('example.sqlite'); });
            const open = () => screen.tree.root.findAll(node => typeof node.props.onPress === 'function'
                && !node.props.disabled && (node.props.title === 'Open SQLite file' || node.props.accessibilityLabel === 'Open SQLite file')).at(-1);
            await settle(() => expect(open(), diagnostics()).toBeDefined());
            await act(async () => { open()!.props.onPress(); });
            if (activationRefused) {
                await settle(() => {
                    const failures = screen.tree.root.findAll(node => node.props.failure?.errorCode)
                        .map(node => node.props.failure);
                    expect(failures, diagnostics()).toContainEqual(expect.objectContaining({
                        errorCode: 'plugin_activation_failed', effectAttempted: false,
                    }));
                });
                expect(daemon.seen).not.toContain('signed ' + DATABASE_DESCRIBE_ACTION_ID_V1);
            } else {
                await settle(() => expect(daemon.seen, diagnostics()).toContain('signed ' + DATABASE_DESCRIBE_ACTION_ID_V1));
            }
        } finally { await screen.unmount(); }
    });
});

describe('the first Connect on a newly available computer', () => {
    it.each([
        'share', 'pairing', 'pairing with catalogue still arriving', 'cancellation during pairing',
        'computer going offline during pairing', 'no computer', 'share after selection',
    ] as const)(
        'settles the first Connect with %s on a page opened without a computer', async arrival => {
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        const { storage } = await import('@/sync/domains/state/storage');
        const { buildDeferredDaemonProjectionSections } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const { SavedSecretReferenceChoice } = await import('@/components/ui/forms/valueRefs/SavedSecretPickerModal');
        const originModule = await import('@/components/plugins/surfaces/pluginSurfaceExecutionOrigin');
        const dispatchModule = await import('@/components/plugins/surfaces/pluginSurfaceActionDispatch');
        const cancel = arrival === 'cancellation during pairing';
        const offline = arrival === 'computer going offline during pairing';
        const delayedCatalogue = arrival === 'pairing with catalogue still arriving' || cancel || offline;
        const pairsMachine = arrival === 'pairing' || delayedCatalogue;
        const share = pairsMachine ? undefined : await signInBeforeSharing();
        const pair = pairsMachine ? (await signInBeforePairing()).pair : undefined;
        packaged.useProjectionSocket = pairsMachine;
        const { isMachineOnline } = await import('@/sync/domains/machines/reachability/machinePresence');
        const { subscribeMachineActivity } = await import('@/sync/domains/machines/machineActivity');
        const label = `${arrival}_database`;
        const daemon = await serveDatabases([database(label)], true);
        const releasePageProjection = createDeferred<void>();
        const releaseActions = createDeferred<void>();
        const releaseCatalogue = createDeferred<void>();
        const snapshot = buildDeferredDaemonProjectionSections({
            protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection: daemon.wire,
        });
        const pageDigest = snapshot.manifest.sections.resourcesById;
        const actionDigest = snapshot.manifest.sections.actionsById;
        const catalogueDigest = snapshot.manifest.sections.installedPackagesById;
        const answer = packaged.machineRpc.getMockImplementation()!;
        packaged.machineRpc.mockImplementation(request => {
            if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return answer(request);
            const { sectionRead } = request.payload as { sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } };
            if (!sectionRead) return snapshot.manifest;
            const pending = sectionRead.digest === pageDigest ? releasePageProjection.promise
                : sectionRead.digest === actionDigest ? releaseActions.promise
                : delayedCatalogue && sectionRead.digest === catalogueDigest ? releaseCatalogue.promise : Promise.resolve();
            const include = sectionRead.includeDigests?.filter(digest => digest !== pageDigest && digest !== actionDigest
                && (!delayedCatalogue || digest !== catalogueDigest));
            return pending.then(() => snapshot.read(sectionRead.digest, sectionRead.offset, include));
        });
        const readOrigin = originModule.usePluginSurfaceExecutionOrigin;
        let selection: { machineId?: string; loading: boolean; state: string } | undefined;
        const originSpy = vi.spyOn(originModule, 'usePluginSurfaceExecutionOrigin').mockImplementation(params => {
            const origin = readOrigin(params);
            if (params.pluginId === PLUGIN_ID && params.enabled && params.entry) {
                selection = { machineId: origin.selection.projectionTarget?.machineId, loading: origin.loading, state: origin.selection.state.kind };
            }
            return origin;
        });
        const dispatch = dispatchModule.dispatchPluginSurfaceAction;
        const outcomes: Awaited<ReturnType<typeof dispatch>>[] = [];
        const connect = databaseActionLocalIdV1(DATABASE_TARGETS_CONNECT_ACTION_ID_V1);
        const dispatchSpy = vi.spyOn(dispatchModule, 'dispatchPluginSurfaceAction').mockImplementation(async input => {
            const outcome = await dispatch(input);
            if (input.action.pluginId === PLUGIN_ID && input.action.localId === connect && (!input.admissionOnly || !outcome.ok)) {
                outcomes.push(outcome);
            }
            return outcome;
        });
        const confirmation = holdNativeConfirmation();
        let workspace: Awaited<ReturnType<typeof openWorkspace>> | undefined;
        let restoreSocket: (() => void) | undefined;
        try {
            workspace = await openWorkspace();
            await workspace.open(buildPluginAppPageRoutePath({ pluginId: PLUGIN_ID, localId: 'database-workbench', subPath: '', view: null, machine: null }));
            const screen = workspace.screen;
            const press = (testID: string) => screen.tree.root.findAllByProps({ testID }).find(node => typeof node.props.onPress === 'function');
            await workspace.settle(() => expect(press('database.catalogue.connect'), workspace!.report(daemon.seen)).toBeDefined());
            expect(storage.getState().machines[MACHINE_ID]).toBeUndefined();
            await act(async () => { press('database.catalogue.connect')!.props.onPress(); });
            // The picker has already settled the person's choice. The address itself never enters the control.
            await act(async () => {
                screen.tree.root.findByType(SavedSecretReferenceChoice).props.onSelect({
                    ref: formatSharedSavedSecretRefV1('database-test-secret'), resourceRevision: 1,
                });
            });
            const connectButton = () => screen.tree.root.findAll(node => typeof node.props.onPress === 'function'
                && !node.props.disabled && (node.props.title === 'Connect' || node.props.accessibilityLabel === 'Connect')).at(-1);
            await workspace.settle(() => expect(connectButton(), workspace!.report(daemon.seen)).toBeDefined());
            const pressConnect = connectButton()!.props.onPress;
            if (arrival === 'no computer') {
                await act(async () => { pressConnect(); });
                await workspace.settle(() => {
                    const failures = screen.tree.root.findAll(node => node.props.failure?.errorCode)
                        .map(node => node.props.failure);
                    expect(failures).toContainEqual(expect.objectContaining({ errorCode: 'plugin_action_machine_required',
                        message: t('settingsPlugins.targetSelection.noMachine'), effectAttempted: false }));
                });
                expect(outcomes).toEqual([]);
                expect(confirmation.presented).toEqual([]);
                return;
            }
            const socket: import('socket.io-client').Socket = Reflect.get(apiSocket, 'socket');
            expect(socket.connected).toBe(true);
            const pairing = await pair?.(socket, false);
            restoreSocket = pairing?.restoreSocket;
            if (pairing) await workspace.settle(() => expect(storage.getState().machines[MACHINE_ID]?.daemonState)
                .toEqual(pluginArtifactTransferDaemonState));
            let selectionAtPress: typeof selection;
            let pressed = false;
            const pressBeforeSelection = () => {
                if (pressed) return;
                pressed = true;
                selectionAtPress = selection;
                pressConnect();
            };
            const machine = () => storage.getState().machines[MACHINE_ID];
            const unsubscribe = pairing ? subscribeMachineActivity(machine()!, () => {
                if (isMachineOnline(machine()!) === true) pressBeforeSelection();
            }) : storage.subscribe(state => {
                if (arrival === 'share' && state.machines[MACHINE_ID]) pressBeforeSelection();
            });
            try {
                await act(async () => {
                    if (pairing) pairing.announceOnline(!delayedCatalogue);
                    else share!(socket);
                });
                if (arrival === 'share after selection') {
                    await workspace.settle(() => expect(selection).toMatchObject({ machineId: MACHINE_ID, state: 'selected', loading: true }));
                    await act(async () => { pressConnect(); });
                } else {
                    await workspace.settle(() => expect(pressed).toBe(true));
                    expect(selectionAtPress?.machineId).toBeUndefined();
                }
            } finally { unsubscribe?.(); }
            if (delayedCatalogue) {
                const busyConnect = () => screen.tree.root.findAll(node => node.props.title === 'Connect' && node.props.loading === true);
                await workspace.settle(() => expect(busyConnect(), workspace!.report(daemon.seen)).not.toHaveLength(0));
                expect(screen.tree.root.findAll(node => node.props.failure?.errorCode === 'plugin_action_machine_required')).toEqual([]);
                const signedConnects = () => daemon.seen.filter(entry => entry === `signed ${DATABASE_TARGETS_CONNECT_ACTION_ID_V1}`);
                expect(signedConnects()).toHaveLength(0);
                if (cancel) {
                    const cancelButton = screen.tree.root.findAll(node => typeof node.props.onPress === 'function'
                        && (node.props.title === 'Cancel' || node.props.accessibilityLabel === 'Cancel')).at(-1);
                    expect(cancelButton).toBeDefined();
                    await act(async () => { cancelButton!.props.onPress(); });
                }
                if (offline) {
                    await act(async () => { pairing!.announceOffline(); });
                    await workspace.settle(() => expect(busyConnect(), workspace!.report(daemon.seen)).toHaveLength(0));
                }
                await act(async () => { pairing!.announceOnline(); releaseCatalogue.resolve(); });
                if (cancel || offline) {
                    await act(async () => { releaseActions.resolve(); releasePageProjection.resolve(); });
                    await workspace.settle(() => expect(selection?.machineId).toBe(MACHINE_ID));
                    expect(signedConnects()).toHaveLength(0);
                    expect(outcomes).toEqual([]);
                    return;
                }
            }
            await act(async () => { releaseActions.resolve(); });
            await workspace.settle(() => expect(confirmation.presented.length + outcomes.length, workspace!.report(daemon.seen)).toBeGreaterThan(0));
            if (confirmation.presented.length) await act(async () => { confirmation.settle(true); });
            await workspace.settle(() => expect(outcomes).toEqual([expect.objectContaining({ ok: true, result: expect.objectContaining({ label }) })]));
            expect(daemon.seen.filter(entry => entry === `signed ${DATABASE_TARGETS_CONNECT_ACTION_ID_V1}`)).toHaveLength(1);
            await act(async () => { releasePageProjection.resolve(); });
            await workspace.settle(() => expect(selection?.machineId).toBe(MACHINE_ID));
        } finally {
            confirmation.settle(false);
            releaseCatalogue.resolve();
            releaseActions.resolve();
            releasePageProjection.resolve();
            await workspace?.screen.unmount();
            restoreSocket?.();
            dispatchSpy.mockRestore();
            originSpy.mockRestore();
        }
    });
});

describe('the first global Database Connections read', () => {
    it('recovers the first catalogue read when the newly paired Machine reconnects before a failed projection reply', async () => {
        packaged.useProjectionSocket = true;
        const { pair, scope } = await signInBeforePairing();
        const daemon = await serveDatabases([], true);
        const firstProjectionRequest = createDeferred<void>();
        const releaseProjection = createDeferred<void>();
        const describeMethod = RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE;
        const answer = packaged.machineRpc.getMockImplementation()!;
        let released = false;
        let projectionRequests = 0;
        packaged.machineRpc.mockImplementation(request => {
            if (request.method !== describeMethod) return answer(request);
            projectionRequests++;
            if (released) return answer(request);
            firstProjectionRequest.resolve();
            return releaseProjection.promise.then(() => answer(request));
        });

        const originModule = await import('@/components/plugins/surfaces/pluginSurfaceExecutionOrigin');
        const readOrigin = originModule.usePluginSurfaceExecutionOrigin;
        const hostApiModule = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
        const createHostApi = hostApiModule.createPluginSurfaceHostApi;
        let administration: { state: string; loading: boolean; surfaceLoading: boolean } | undefined;
        const originSpy = vi.spyOn(originModule, 'usePluginSurfaceExecutionOrigin').mockImplementation(params => {
            const origin = readOrigin(params);
            if (params.pluginId === PLUGIN_ID && params.enabled && params.entry) {
                administration = { state: origin.selection.state.kind, loading: origin.selection.loading, surfaceLoading: origin.loading };
            }
            return origin;
        });
        const catalogue = (request: PluginUiHostApiRequestEnvelopeV1) => {
            if (request.method !== 'executeAction') return;
            const parsed = PluginUiExecuteActionRequestV1Schema.safeParse(request.payload);
            return parsed.success && parsed.data.action === databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1)
                ? parsed.data : undefined;
        };
        const actions: unknown[] = [];
        const pending: unknown[] = [];
        const settlements: unknown[] = [];
        const hostApiSpy = vi.spyOn(hostApiModule, 'createPluginSurfaceHostApi').mockImplementation(input => {
            const api = createHostApi({ ...input,
                refuseRequest(request) {
                    const action = catalogue(request);
                    if (action) actions.push({ action, administration });
                    return input.refuseRequest?.(request);
                },
                isConnectionPending(error, request, options) {
                    const decision = input.isConnectionPending?.(error, request, options) === true;
                    if (catalogue(request)) pending.push({ decision, error, administration });
                    return decision;
                },
            });
            const observedApi = Object.create(api) as typeof api;
            Object.defineProperty(observedApi, 'handleRequest', { value: (...args: Parameters<typeof api.handleRequest>) => {
                const result = api.handleRequest(...args);
                if (!catalogue(args[0])) return result;
                return Promise.resolve(result).then(value => {
                    settlements.push(hostApiModule.readPluginSurfaceHostApiErrorPayload(value) ?? value);
                    return value;
                });
            } });
            return observedApi;
        });

        let workspace: Awaited<ReturnType<typeof openWorkspace>> | undefined;
        let restoreSocket: (() => void) | undefined;
        try {
            workspace = await openWorkspace();
            const [{ storage }, { isMachineOnline }, { apiSocket }, { readPluginAccountAvailability }] = await Promise.all([
                import('@/sync/domains/state/storage'),
                import('@/sync/domains/machines/reachability/machinePresence'),
                import('@/sync/api/session/apiSocket'),
                import('./projection'),
            ]);
            expect(storage.getState().machines[MACHINE_ID]).toBeUndefined();
            const homeSocket: import('socket.io-client').Socket = Reflect.get(apiSocket, 'socket');
            expect(homeSocket.connected).toBe(true);
            const pairing = await pair(homeSocket);
            restoreSocket = pairing.restoreSocket;
            const machine = () => storage.getState().machines[MACHINE_ID];
            await workspace.settle(() => expect(machine()?.daemonState).toEqual(pluginArtifactTransferDaemonState));
            await act(async () => { pairing.announceOnline(); });
            await workspace.settle(() => expect(machine() && isMachineOnline(machine()!)).toBe(true));
            await workspace.open(buildPluginAppPageRoutePath({ pluginId: PLUGIN_ID, localId: 'database-workbench', subPath: '', view: null, machine: null }));
            await runWithReactScheduler(() => firstProjectionRequest.promise);
            await flushHookEffects();
            expect(settlements).toEqual([]);
            released = true;
            // Home's ready announcement can overtake the held ACK for the previous read.
            await act(async () => { pairing.announceOnline(false); });
            await act(async () => { releaseProjection.resolve(); });
            await workspace.settle(() => expect(readPluginAccountAvailability(scope).readMaterializations(PLUGIN_ID))
                .toMatchObject({ kind: 'available', materializations: [expect.objectContaining({ machineId: MACHINE_ID })] }));
            const trace = () => JSON.stringify({ actions, pending, settlements, projectionRequests, administration, seen: daemon.seen });
            await workspace.settle(() => expect(settlements, trace()).toContainEqual({ targets: [], completeness: complete }));
            expect(actions[0]).toMatchObject({ action: { input: { scope: { kind: 'catalog' } } } });
            expect(projectionRequests).toBeGreaterThan(1);
            expect(administration?.state).toBe('selected');
            expect(settlements).not.toContainEqual(expect.objectContaining({ diagnostics: ['plugin_surface_action_projection_unavailable'] }));
        } finally {
            releaseProjection.resolve();
            await workspace?.screen.unmount();
            restoreSocket?.();
            hostApiSpy.mockRestore();
            originSpy.mockRestore();
        }
    });
});

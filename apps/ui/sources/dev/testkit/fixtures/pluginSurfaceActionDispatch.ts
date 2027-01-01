// Shared Home, transport, and action fixtures for the composed surface-dispatch suites.

import {
    afterAll,
    afterEach,
    beforeEach,
    onTestFinished,
    vi,
    type Mock,
} from 'vitest';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPluginUiHostApiClient } from '@happier-dev/plugin-sdk/ui/client';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { PluginProjectionInstalledPackageV2Schema, PluginProjectedActionV2Schema, type PluginProjectedActionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginActionContributionV2Schema, PluginJsonSchemaV2Schema, type PluginActionContributionV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { PluginConnectedAccountDescriptorContributionV2Schema, PluginResourceContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { type PluginSourceCustodyV1 } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import {
    type ActionSessionTargetDeclarationV1} from '@happier-dev/protocol/actions/sessionTargetV1';
import {
    type PluginContributionIdentityV1} from '@happier-dev/protocol/plugins/contribution-identity';
import { getPluginMachineExecutionOriginRef,
    type PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type { PluginAccountApi, PluginClientApi } from '@happier-dev/plugin-sdk';
import type { PluginClientActionHandler, PluginAccountActionHandler } from '@happier-dev/plugin-sdk/actions';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    PluginUiArtifactsManifestEntryV2Schema,
    PluginHostedWebBridgeEnvelopeV1Schema,
    PluginUiJsonValueV1Schema,
    PluginUiTargetedContributionsV1Schema,
    PluginUiHostApiRequestEnvelopeV1,
    PluginUiJsonValueV1,
    PluginUiSurfaceContextV1,
    type PluginUiArtifactsManifestEntryV2,
} from '@happier-dev/protocol/plugins/ui';
import type {
    PluginReactNativeExecutableExport,
    PluginReactNativeLoaderBackend,
} from '@/components/plugins/reactNative/loader';
import type { PluginUiClientExecutableActivation, PluginUiClientExecutableComposition } from '@/components/plugins/reactNative/clientExecutableContributions';
import type { PluginUiAccountExecutableOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';
import type { PluginUiActionProjection, PluginUiProjectionModel, PluginUiResourceProjection } from '@/sync/domains/plugins/ui/projection';
import type { PluginReactNativeBundleCacheIdentity } from '@/sync/domains/plugins/ui/reactNativeRuntime';
import type { DispatchPluginSurfaceActionInput } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { externalAuthoringPlugin } from '../../../../../../packages/plugin-ui/fixtures/external-authoring/src/index';
import { manifest as authoredAccountManifest, activateAccount as activateAuthoredAccount } from '../../../../../../packages/plugin-sdk/fixtures/account-actions/src/accountRuntime';

// Configure responses only at the physical daemon boundary, after real scoped
// Home/Account and per-caller read admission have run.
const daemonRpc = vi.hoisted(() => vi.fn());

// O-OPS browser placement is covered by the public Account composition suite;
// these local execution/admission cases retain the desktop native HTTP host.
const accountBrowserRelay = vi.hoisted(() => ({ enabled: false }));

// The Studio mounts into a real browser document here, where the App's test alias for `react-native` can't render.
// Its shared value field is React Native Web in the product and plays no part in these saves.
vi.mock('@happier-dev/plugin-ui/components', async importOriginal => ({
    ...await importOriginal<typeof import('@happier-dev/plugin-ui/components')>(), HappierValueField: () => null,
}));

vi.mock('@/utils/platform/tauri/transferFetch', () => ({
    resolveTauriRuntimeFetch: async () => accountBrowserRelay.enabled ? null
        : (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
}));

// The OS picker is the only substituted media owner; capability admission and
// transfer routing below still run through the real Home/Account network path.
const openerMediaPicker = vi.hoisted(() => ({ getDocumentAsync: vi.fn(async () => ({ canceled: true, assets: null })) }));

vi.mock('expo-document-picker', () => openerMediaPicker);

const newSessionNavigation = vi.hoisted(() => vi.fn());

const nestedActionConfirmation = vi.hoisted(() => ({
    onShow: null as null | ((confirm: () => void, cancel: () => void, dialog: string) => void),
}));

vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/sessionOpsNetworkBoundary'))
    .createSessionOpsSocketIoClientBoundary(importOriginal));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: newSessionNavigation } }).module;
});

// Install transport before runtime fixtures: pluginSurfaceContext reaches the
// Account encryption reader, which otherwise retains the real Socket.IO import.
const network = await installSessionOpsNetworkBoundary();

const { createActionExecutorBoundaryFixture } = await import('@/dev/testkit/fixtures/actionExecutorBoundary');

const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');

const { createPluginHostedWebHostApiBridgeHandler } = await import('@/components/plugins/hostApi/hostedWebAdapter');

const { machinePluginStructuredMessageActionExecute, resetMachineProjectionReadsForTests } = await import('@/sync/ops/machineContributionRegistryProjection');

const { clearDaemonMergedProjectionCacheForTests, loadDaemonMergedProjectionCacheEntry, readObservedDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');

const { getMachineContributionRegistryProjectionRevision } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');

const { resolveReasonCopy } = await import('@/sync/domains/surfaces/copy');

const { createCanonicalPluginReactNativeHostApiAdapter } = await import('@/components/plugins/reactNative/hostApi');

const { createPluginReactNativeBundleCache } = await import('@/components/plugins/reactNative/bundleCache');

const { getInstalledPluginUiClientExecutableComposition, resolvePluginUiClientActionRegistration } = await import('@/components/plugins/reactNative/clientExecutableContributions');

const { resolveProjectedPluginUiClientExecutables } = await import('@/components/plugins/reactNative/clientExecutableProjection');

const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');

const { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } = await import('@/sync/domains/plugins/ui/projectionUnion');

const { createAppPageActionHostApi: createPluginSurfaceActionHostApiImpl, dispatchAppPageAction: dispatchPluginSurfaceActionImpl } = await import('@/dev/testkit/harness/appPluginPage');

const { createBoundPluginSurfaceController, useBoundPluginSurfaceController } = await import('@/components/plugins/surfaces/boundPluginSurfaceController');

const { createPluginActionInputSelectionFactsPublication } = await import('@/components/plugins/surfaces/pluginActionInputSelectionFacts');

const { bindMountedPluginUiActivity, createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');

const { dispatchPluginResolvedSemanticCommand } = await import('@/components/plugins/surfaces/dispatchPluginResolvedSemanticCommand');

const { getStorage } = await import('@/sync/domains/state/storageStore');

const { answerDiscussionThreadForTests, createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');

const { canMergePluginAccountAvailabilityRows, readPluginAccountAvailability, replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');

const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');

const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');

const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');

const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');

const { executeCurrentUiContextContributedAction, registerCurrentUiContextActionPort } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');

const { listServerProfiles, resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');

const rpcHomes = new Map<string, Awaited<ReturnType<typeof network.addHome>>>();

/**
 * Action schemas are not in the projection; the daemon answers them per Action.
 * Fixtures declare them here and the machine-RPC boundary serves them.
 */
const clientActionSchemasByQualifiedId = new Map<string, Readonly<{ inputSchema: object; outputSchema?: object }>>();

function answerActionSchemasRead(request: unknown): unknown {
    const { method, payload } = request as Readonly<{
        method?: string;
        payload?: Readonly<{ qualifiedActionId?: string }>;
    }>;
    if (method !== RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) return undefined;
    const schemas = clientActionSchemasByQualifiedId.get(payload?.qualifiedActionId ?? '');
    return schemas
        ? { ok: true, ...schemas }
        : { ok: false, code: 'plugin_action_schemas_unavailable' };
}

beforeEach(async () => {
    network.resetRequests();
    resetMachineProjectionReadsForTests();
    clearDaemonMergedProjectionCacheForTests();
    daemonRpc.mockReset();
    daemonRpc.mockImplementation(async (request: unknown) => answerActionSchemasRead(request));
    await Promise.all(['server-client-action', 'server-wire', 'server-default', 'schema-home', 'server-composed', 'server-rn', 'server-1'].map(async name => {
        const home = await network.addHome(`https://${name}`, 'test-account',
            name === 'server-client-action' ? { serverIdentityId: 'srv_client_action' } : {});
        rpcHomes.set(name, home);
    }));
    await setActiveServer({ serverId: rpcHomes.get('server-client-action')!.id });
    network.setHttpResponder(async (url, init) => createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init));
    network.setRpcResponder(async request => daemonRpc({
        machineId: request.targetId,
        serverId: listServerProfiles().find(home => home.serverUrl === request.serverUrl)?.id,
        method: request.method,
        payload: request.payload,
        timeoutMs: request.timeoutMs,
    }));
});

afterEach(async () => {
    await serverScopedRpcSocketPool.stopAll();
    resetScopedMachineTransportCacheForTests();
});

afterAll(async () => { await network.dispose(); });

// Semantic routing keeps the real transient-interaction owner; only its
// platform dialog boundary is substituted in this non-rendering suite.
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: {
        // Native modal presentation is the boundary; the real transient Interaction owner settles the decision.
        show: vi.fn((config: { props: { onConfirm?(): void; onCancel?(): void; onAnswer?(confirmed: boolean): void } }) => {
            const confirm = config.props.onConfirm ?? (() => config.props.onAnswer?.(true));
            const cancel = config.props.onCancel ?? (() => config.props.onAnswer?.(false));
            if (nestedActionConfirmation.onShow) nestedActionConfirmation.onShow(confirm, cancel, JSON.stringify(config));
            else queueMicrotask(cancel);
            return 'nested-action-confirmation';
        }) as never,
    } }).module;
});

const CALLER_PLUGIN_ID = 'happier.inspector';

const TARGET_SOURCE_CUSTODY = { kind: 'development', registeredRootId: 'inspector-root' } as const;

const CONTRIBUTOR_SOURCE_CUSTODY = { kind: 'development', registeredRootId: 'reviewer-root' } as const;

function mountedCallerBinding(input: Readonly<{
    pluginId?: string;
    contributionLocalId?: string;
    occurrenceId?: string;
    machineId?: string;
    materializationId?: string;
}> = {}) {
    const pluginId = input.pluginId ?? CALLER_PLUGIN_ID;
    const contributionLocalId = input.contributionLocalId ?? 'inspector-app';
    const machineId = input.machineId ?? 'machine-1';
    return {
        pluginId,
        contributionLocalId,
        occurrenceId: input.occurrenceId ?? `${pluginId}:current`,
        materializationRef: {
            pluginId,
            machineId,
            materializationId: input.materializationId ?? 'materialization-inspector-current',
        },
    } as const;
}

const CLIENT_ACTION_TARGET = Object.freeze({
    artifactId: 'client-action-bundle',
    exportName: 'execute',
    platform: 'web' as const,
});

const CLIENT_ACTION_ORIGIN = Object.freeze({
    serverIdentityId: 'srv_client_action',
    materializationRef: Object.freeze({
        pluginId: CALLER_PLUGIN_ID,
        machineId: 'machine-client-action',
        materializationId: 'materialization-client-action',
    }),
}) satisfies PluginMachineExecutionOriginV1;

const CLIENT_ACTION_GENERATION = 9;

function clientAccountLifetime(serverId = 'server-client-action', accountId = 'test-account') {
    let current = true;
    const listeners = new Set<() => void>();
    const lifetime = {
        scope: { serverId, accountId },
        isCurrent: () => current,
        onRetire(listener: () => void) {
            listeners.add(listener);
            return { dispose: () => { listeners.delete(listener); } };
        },
        retire() {
            current = false;
            for (const listener of listeners) listener();
            listeners.clear();
        },
    } satisfies ActiveServerAccountScopeLifetime & { retire(): void };
    onTestFinished(lifetime.retire);
    return lifetime;
}

const CLIENT_ACTION_ARTIFACT_GRAPH = PluginUiArtifactsManifestEntryV2Schema.parse({
    artifactId: CLIENT_ACTION_TARGET.artifactId,
    tier: 'reactNative',
    entry: 'react-native/client-action-bundle/entry.cjs.bundle',
    files: [{
        relativePath: 'react-native/client-action-bundle/entry.cjs.bundle',
        digest: 'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
        byteSize: 10,
    }],
    digest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    builtWith: { bundler: 'esbuild', version: '0.27.2' },
    executable: { exports: [CLIENT_ACTION_TARGET.exportName] },
    hostUiApiRange: '^1.0.0',
});

const CLIENT_ACTION_HOST_ORIGIN = Object.freeze({
    machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
    serverId: 'server-client-action',
    interactionEnabled: true,
    phase: 'current' as const,
    executionOrigin: CLIENT_ACTION_ORIGIN,
});

function clientActionExecutionOrigin(pluginId: string): PluginMachineExecutionOriginV1 {
    return pluginId === CALLER_PLUGIN_ID
        ? CLIENT_ACTION_ORIGIN
        : Object.freeze({
            ...CLIENT_ACTION_ORIGIN,
            materializationRef: Object.freeze({
                ...CLIENT_ACTION_ORIGIN.materializationRef,
                pluginId,
                materializationId: `materialization-${pluginId}`,
            }),
        });
}

function clientActionIdentity(
    localId: string,
    pluginId = CALLER_PLUGIN_ID,
    artifactGraph = CLIENT_ACTION_ARTIFACT_GRAPH,
): PluginReactNativeBundleCacheIdentity {
    return Object.freeze({
        pluginId,
        contributionId: localId,
        artifactId: artifactGraph.artifactId,
        artifactDigest: artifactGraph.digest,
        hostAppVersion: '2.0.0',
        hostUiApiVersion: '1.0.0',
        reactVersion: '19.0.0',
        reactNativeVersion: '0.83.4',
        platform: CLIENT_ACTION_TARGET.platform,
        channel: 'internal',
        nativeCapabilitiesDigest: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        projectionGeneration: CLIENT_ACTION_GENERATION,
    });
}

const CLIENT_ACTION_AUTHORIZATION = Object.freeze({
    generation: Object.freeze({
        targetGeneration: String(CLIENT_ACTION_GENERATION),
        desiredGeneration: String(CLIENT_ACTION_GENERATION),
        appliedGeneration: String(CLIENT_ACTION_GENERATION),
    }),
    resourceSelections: [],
    scopedGrants: [],
    serviceAvailability: [],
    operatingSystemAuthorization: [],
});

function createClientTargetAction(input: Readonly<{
    identity: PluginContributionIdentityV1;
    personOnly?: true;
    approvalScope?: PluginProjectedActionV2['approvalScope'];
    dangerLevel?: PluginProjectedActionV2['dangerLevel'];
    confirmationWhen?: PluginProjectedActionV2['confirmationWhen'];
    confirmation?: PluginProjectedActionV2['confirmation'];
    surfaces?: PluginProjectedActionV2['surfaces'];
    accountPlacement?: boolean;
    accountClient?: boolean;
    invokingUi?: true;
    sessionTarget?: ActionSessionTargetDeclarationV1;
}>): PluginProjectedActionV2 {
    const dangerLevel = input.dangerLevel ?? 'safe';
    const executionOrigin = clientActionExecutionOrigin(input.identity.pluginId);
    return PluginProjectedActionV2Schema.parse({
        id: input.identity.localId,
        pluginId: input.identity.pluginId,
        occurrenceId: `occurrence-${input.identity.pluginId}`,
        title: input.identity.localId,
        scopes: ['global'],
        ...(input.approvalScope ? { approvalScope: input.approvalScope } : {}),
        surfaces: input.surfaces ?? ['ui'],
        placementBindings: ['detailsPanel'],
        execution: input.accountPlacement && !input.accountClient ? { target: 'account', ...(input.invokingUi ? { invokingUi: true } : {}), account: {
            artifactId: CLIENT_ACTION_TARGET.artifactId, exportName: CLIENT_ACTION_TARGET.exportName,
        } } : {
            target: 'client',
            client: {
                artifactId: CLIENT_ACTION_TARGET.artifactId,
                                exportName: CLIENT_ACTION_TARGET.exportName,
            },
            platforms: [CLIENT_ACTION_TARGET.platform],
        },
        ...(input.accountPlacement ? {} : { executionOrigin }),
        dangerLevel,
        ...(input.personOnly ? { personOnly: input.personOnly } : {}),
        ...(input.sessionTarget ? { sessionTarget: input.sessionTarget } : {}),
        ...(input.confirmationWhen ? { confirmationWhen: input.confirmationWhen } : {}),
        ...(dangerLevel === 'safe'
            ? {}
            : {
                confirmation: input.confirmation ?? {
                    title: 'Confirm client action',
                    body: 'This action changes remote state.',
                },
            }),
        available: true,
        authorization: CLIENT_ACTION_AUTHORIZATION,
    });
}

function publishClientActionAvailabilityFixture(
    scope: ActiveServerAccountScopeLifetime['scope'],
    manifest: Extract<ReturnType<typeof ingestPluginManifestV2>, { ok: true }>['manifest'],
    enabled = true,
    uiSlots: import('@happier-dev/protocol/plugins/availability').PluginReleaseFactsV1['uiSlots'] = [],
    collectionContracts: import('@happier-dev/protocol/plugins/availability').PluginReleaseFactsV1['collectionContracts'] = [],
): void {
    const pluginIds = canMergePluginAccountAvailabilityRows(scope) ? [manifest.id] : undefined;
    replacePluginAccountAvailabilityProjection({ scope, pluginIds, snapshot: {
        availabilityCursor: 1, snapshots: [], materializations: [], intentReads: [{ pluginId: manifest.id, response: {
            availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
            intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled, offlineUiHosting: 'disabled',
                writableCollections: [...collectionContracts], revision: 'one' },
            release: { ref: { pluginId: manifest.id, version: manifest.version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                normalizedManifest: manifest, collectionContracts, uiSlots,
                packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
        } }],
    } });
}

type ClientActionActivationFixture = Readonly<{
    activation: PluginUiClientExecutableActivation;
    activate: Mock<PluginReactNativeExecutableExport>;
    projection: PluginUiProjectionModel & Readonly<{
        actionsById: Readonly<Record<string, PluginUiActionProjection & { hostAccountOrigin?: PluginUiAccountExecutableOrigin }>>;
    }>;
    action: PluginProjectedActionV2;
    daemonAction: PluginProjectedActionV2;
    composition: PluginUiClientExecutableComposition;
}>;

function createClientActionActivation(input: Readonly<{
    pluginId?: string;
    personOnly?: true;
    pluginVersion?: string;
    accountAvailabilityStartsCold?: true;
    approvalScope?: PluginProjectedActionV2['approvalScope'];
    localId?: string;
    dangerLevel?: PluginProjectedActionV2['dangerLevel'];
    confirmationWhen?: PluginProjectedActionV2['confirmationWhen'];
    confirmation?: PluginProjectedActionV2['confirmation'];
    surfaces?: PluginProjectedActionV2['surfaces'];
    inputSchema?: object;
    inputHints?: PluginProjectedActionV2['inputHints'];
    sessionTarget?: ActionSessionTargetDeclarationV1;
    outputSchema?: object;
    handler?: PluginClientActionHandler;
    activate?: (api: PluginClientApi) => void;
    accountHandler?: PluginAccountActionHandler;
    accountActivate?: (api: import('@happier-dev/plugin-sdk').PluginAccountApi) => unknown;
    readOnly?: import('@happier-dev/protocol/plugins/actions/v2').PluginActionContributionV2['readOnly'];
    observeRead?: import('@happier-dev/plugin-sdk/actions').PluginActionReadObserver<PluginUiJsonValueV1, import('@happier-dev/plugin-sdk/actions').PluginAccountActionContext>;
    accountLifetime?: ActiveServerAccountScopeLifetime;
    occurrenceId?: string;
    artifactGraph?: PluginUiArtifactsManifestEntryV2;
    accountPlacement?: boolean;
    accountClient?: boolean;
    invokingUi?: true;
    accountActionDeclaration?: import('@happier-dev/protocol/plugins/actions/v2').PluginActionContributionV2;
    omitProjectedAccountDeclaration?: boolean;
    accountSourceCustody?: Extract<PluginSourceCustodyV1, { kind: 'account_release' | 'bundled_first_party' }>;
    machineSourceCustody?: PluginSourceCustodyV1;
    machineExecutionOrigin?: PluginMachineExecutionOriginV1;
    authoredAccount?: boolean;
    accountManifest?: typeof authoredAccountManifest;
    accountAvailability?: { when: { fact: 'session.exists'; operator: 'equals'; value: boolean } };
    authorization?: Partial<NonNullable<PluginProjectedActionV2['authorization']>>;
}>): ClientActionActivationFixture {
    const pluginId = input.authoredAccount ? authoredAccountManifest.id : input.pluginId ?? CALLER_PLUGIN_ID;
    const pluginVersion = input.pluginVersion ?? input.accountManifest?.version ?? (input.authoredAccount ? authoredAccountManifest.version : '1.2.3');
    const localId = input.localId ?? 'refresh-index';
    const executionOrigin = input.machineExecutionOrigin ?? clientActionExecutionOrigin(pluginId);
    const hostOrigin = Object.freeze({
        ...CLIENT_ACTION_HOST_ORIGIN,
        machineId: getPluginMachineExecutionOriginRef(executionOrigin).machineId,
        executionOrigin,
    });
    const baseAction = createClientTargetAction({
        identity: { pluginId, localId },
        personOnly: input.personOnly,
        approvalScope: input.approvalScope,
        dangerLevel: input.dangerLevel,
        surfaces: input.surfaces,
        accountPlacement: input.accountPlacement,
        accountClient: input.accountClient,
        invokingUi: input.invokingUi,
        sessionTarget: input.sessionTarget,
        confirmationWhen: input.confirmationWhen,
        confirmation: input.confirmation,
    });
    const accountManifest = input.accountManifest ?? (input.authoredAccount ? authoredAccountManifest : undefined);
    // The test supplies its artifact graph separately. Parse the individual
    // contributions the projection reads without requiring a second graph in the manifest.
    const accountActions = accountManifest?.contributes?.actions?.map(row => PluginActionContributionV2Schema.parse(row)) ?? [];
    const authoredDeclaration = input.accountActionDeclaration
        ?? accountActions.find(row => row.id === localId);
    if (input.authoredAccount && !authoredDeclaration) throw new Error('Authored Account Action missing');
    const action = authoredDeclaration ? PluginProjectedActionV2Schema.parse({ ...baseAction,
        title: authoredDeclaration.title, scopes: authoredDeclaration.scopes, surfaces: authoredDeclaration.surfaces,
        execution: authoredDeclaration.execution, placementBindings: authoredDeclaration.placementBindings,
        dangerLevel: authoredDeclaration.dangerLevel, confirmation: authoredDeclaration.confirmation,
    }) : baseAction;
    if (action.execution.target === 'client' && input.accountLifetime && !input.accountAvailabilityStartsCold) {
        const scope = input.accountLifetime.scope;
        // These executable fixtures bypass the HTTP census. Provide its settled
        // input when the test has not installed an Account intent of its own.
        if (readPluginAccountAvailability(scope).readCurrentAccountIntent(pluginId) == null) {
            const normalized = ingestPluginManifestV2({
                schemaVersion: 2, id: pluginId, version: pluginVersion, displayName: 'Client Action fixture',
                runtime: { apiVersion: 1 }, contributes: {},
            });
            if (!normalized.ok) throw new Error('Client Action fixture manifest did not ingest');
            publishClientActionAvailabilityFixture(scope, normalized.manifest);
        }
    }
    clientActionSchemasByQualifiedId.set(`${pluginId}/${localId}`, {
        inputSchema: input.inputSchema ?? {},
        ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}),
    });
    const artifactGraph = input.artifactGraph ?? (input.authoredAccount && authoredDeclaration?.execution.target === 'account' ? PluginUiArtifactsManifestEntryV2Schema.parse({
        ...CLIENT_ACTION_ARTIFACT_GRAPH, artifactId: 'account-runtime', executable: { exports: [authoredDeclaration.execution.account.exportName] },
        entry: 'react-native/account-runtime/entry.cjs.bundle',
        files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: 'react-native/account-runtime/entry.cjs.bundle' })),
    }) : CLIENT_ACTION_ARTIFACT_GRAPH);
    const identity = clientActionIdentity(localId, pluginId, artifactGraph);
    const accountOrigin: PluginUiAccountExecutableOrigin | undefined = input.accountPlacement ? { serverId: input.accountLifetime?.scope.serverId ?? 'server-client-action',
        accountId: input.accountLifetime?.scope.accountId ?? 'test-account',
        custodyId: input.occurrenceId ?? `occurrence-${pluginId}`,
        sourceCustody: input.accountSourceCustody ?? { kind: 'account_release', pluginId, version: pluginVersion, archiveDigestSha256: `sha256:${'a'.repeat(64)}` },
    } : undefined;
    const accountDeclaration: PluginActionContributionV2 | undefined = accountManifest ? authoredDeclaration : input.accountPlacement ? {
        id: action.id, title: action.title, scopes: action.scopes, surfaces: action.surfaces,
        ...(action.personOnly ? { personOnly: action.personOnly } : {}),
        ...(action.approvalScope ? { approvalScope: action.approvalScope } : {}),
        execution: action.execution, dangerLevel: action.dangerLevel, placementBindings: action.placementBindings,
        ...(action.confirmation ? { confirmation: action.confirmation } : {}),
        inputSchema: PluginJsonSchemaV2Schema.parse(input.inputSchema ?? {}),
        ...(action.confirmationWhen ? { confirmationWhen: action.confirmationWhen } : {}),
        ...(input.accountAvailability ? { availability: input.accountAvailability } : {}),
        ...(input.readOnly === undefined ? {} : { readOnly: input.readOnly }),
        ...(input.outputSchema ? { resultSchema: PluginJsonSchemaV2Schema.parse(input.outputSchema) } : {}),
    } : undefined;
    const projectedAction = Object.freeze({
        ...action,
        ...(input.readOnly === undefined ? {} : { readOnly: input.readOnly }),
        ...(input.inputHints ? { inputHints: input.inputHints } : {}),
        occurrenceId: input.occurrenceId ?? `occurrence-${pluginId}`,
        authorization: {
            ...CLIENT_ACTION_AUTHORIZATION,
            ...input.authorization,
            generation: {
                targetGeneration: input.occurrenceId ?? `occurrence-${pluginId}`,
                desiredGeneration: input.occurrenceId ?? `occurrence-${pluginId}`,
                appliedGeneration: input.occurrenceId ?? `occurrence-${pluginId}`,
            },
        },
        ...(accountOrigin ? { hostAccountOrigin: accountOrigin,
            accountActionDeclaration: input.omitProjectedAccountDeclaration ? undefined
                : input.accountActionDeclaration ?? accountDeclaration }
            : { executionOrigin, [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: hostOrigin }),
    });
    const bundleId = `reactNativeBundle:${pluginId}:${localId}`;
    const projectedActions = accountManifest ? Object.fromEntries(accountActions
        .filter(declaration => declaration.execution.target === 'account'
            && declaration.execution.account.artifactId === artifactGraph.artifactId)
        .map(declaration => [
        `${pluginId}/${declaration.id}`, Object.freeze({ ...projectedAction, id: declaration.id,
            title: declaration.title, scopes: declaration.scopes, surfaces: declaration.surfaces,
            execution: declaration.execution, placementBindings: declaration.placementBindings,
            dangerLevel: declaration.dangerLevel, confirmation: declaration.confirmation,
            readOnly: declaration.readOnly, sessionTarget: declaration.sessionTarget,
            confirmationWhen: declaration.confirmationWhen,
            accountActionDeclaration: declaration }),
    ])) : { [`${pluginId}/${localId}`]: projectedAction };
    const projectedResources = Object.fromEntries((accountManifest?.contributes?.resources ?? []).flatMap<[string, PluginUiResourceProjection]>(row => {
        const declaration = PluginResourceContributionV2Schema.parse(row);
        if (declaration.source !== 'dynamic' || declaration.execution?.target !== 'account'
            || declaration.execution.account.artifactId !== artifactGraph.artifactId) return [];
        return [[`${pluginId}/${declaration.id}`, {
            id: declaration.id, pluginId, occurrenceId: projectedAction.occurrenceId,
            source: declaration.source, scope: declaration.scope, resourceKind: declaration.kind,
            contentType: declaration.contentType, execution: declaration.execution, hostAccountOrigin: accountOrigin,
        }]];
    }));
    const projectedConnectedAccounts = accountOrigin ? Object.fromEntries(
        (accountManifest?.contributes?.connectedAccountDescriptors ?? [])
            .map(row => PluginConnectedAccountDescriptorContributionV2Schema.parse(row))
            .filter(definition => definition.authentication.account?.artifactId === artifactGraph.artifactId)
            .map(definition => [`${pluginId}/${definition.id}`, {
                id: definition.id, pluginId, occurrenceId: projectedAction.occurrenceId, definition,
                hostAccountOrigin: accountOrigin,
            }]),
    ) : {};
    const projection = Object.freeze({
        ...EMPTY_PLUGIN_UI_PROJECTION,
        generation: CLIENT_ACTION_GENERATION,
        installedPackagesById: Object.freeze({
            [pluginId]: PluginProjectionInstalledPackageV2Schema.parse({
                id: pluginId,
                displayName: 'Happier Inspector',
                version: pluginVersion,
                enabled: true,
                source: { kind: 'localPath', locator: pluginId },
                ...(input.machineSourceCustody ? { occurrenceId: projectedAction.occurrenceId, executionOrigin,
                    sourceCustody: input.machineSourceCustody } : {}),
            }),
        }),
        actionsById: Object.freeze(projectedActions),
        resourcesById: Object.freeze(projectedResources),
        connectedAccountDescriptorsById: Object.freeze(projectedConnectedAccounts),
        reactNativeBundlesById: Object.freeze(Object.fromEntries([
            ...Object.values(projectedActions).map(projected => projected.id),
            ...Object.values(projectedResources).map(resource => `resources/${resource.id}`),
            ...Object.values(projectedConnectedAccounts).map(descriptor => `connectedAccountDescriptors/${descriptor.id}`),
        ].map(contributionId => {
            const id = accountManifest ? `reactNativeBundle:${pluginId}:${contributionId}` : bundleId;
            return [id, Object.freeze({
                id,
                pluginId,
                occurrenceId: projectedAction.occurrenceId,
                contributionKind: 'reactNativeBundle' as const,
                contributionId,
                generatedOwnerKind: 'clientContribution' as const,
                artifactGraph,
                runtime: Object.freeze({
                    decision: Object.freeze({ state: 'load' }),
                    loadPolicy: Object.freeze({ source: 'installedArtifact' }),
                    cacheIdentity: Object.freeze({ artifactDigest: artifactGraph.digest }),
                }),
                ...(accountOrigin ? { hostAccountOrigin: accountOrigin }
                    : { [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: hostOrigin }),
            })];
        }))),
    }) satisfies PluginUiProjectionModel;
    const resolved = resolveProjectedPluginUiClientExecutables({
        actionProjection: Object.freeze({ projection }),
        platform: CLIENT_ACTION_TARGET.platform,
    });
    const resolvedAction = resolved[0];
    if (!resolvedAction || resolved.length !== 1) {
        throw new Error('client Action fixture did not resolve through the production projection');
    }
    const cache = createPluginReactNativeBundleCache();
    cache.putInstalledArtifact({
        identity: resolvedAction.cacheIdentity,
        bytes: new Uint8Array([47, 47, 32, 99, 108, 105, 101, 110, 116]),
        format: 'plainJs',
    });
    const accountHandler = input.accountHandler;
    // The registration transaction is real, including the selected activation realm.
    const register = accountHandler
        ? (api: PluginAccountApi) => api.actions.register(localId, accountHandler,
            input.observeRead ? { observeRead: input.observeRead } : undefined)
        : (api: PluginClientApi) => api.actions.register(localId, input.handler ?? (() => { throw new Error('Handler fixture missing'); }));
    const activate = vi.fn<PluginReactNativeExecutableExport>(
        input.accountActivate ?? input.activate ?? (input.authoredAccount ? activateAuthoredAccount : register),
    );
    const backend: PluginReactNativeLoaderBackend = Object.freeze({
        backendId: 'commonJs',
        available: true,
        loadInstalledBundle: vi.fn(async () => activate),
    });
    const activation = Object.freeze({
        pluginId: resolvedAction.pluginId,
        ...(resolvedAction.pluginVersion === undefined ? {} : { pluginVersion: resolvedAction.pluginVersion }),
        hostUiApiRange: resolvedAction.hostUiApiRange,
        contributes: resolvedAction.contributes,
        target: resolvedAction.target,
        executionOrigin: resolvedAction.executionOrigin,
        cache,
        identity: resolvedAction.cacheIdentity,
        moduleReference: resolvedAction.moduleReference,
        backend,
        authority: resolvedAction.authority,
        accountLifetime: input.accountLifetime,
        occurrenceId: projectedAction.occurrenceId,
        isCurrent: () => true,
    });
    return Object.freeze({
        activation,
        activate,
        projection,
        action: projectedAction,
        daemonAction: PluginProjectedActionV2Schema.parse({ ...action, occurrenceId: projectedAction.occurrenceId,
            authorization: projectedAction.authorization }),
        composition: getInstalledPluginUiClientExecutableComposition(),
    });
}

function resolveExactClientAction(action: PluginProjectedActionV2) {
    return (identity: PluginContributionIdentityV1): PluginProjectedActionV2 | null => (
        identity.pluginId === action.pluginId && identity.localId === action.id
            ? action
            : null
    );
}

function resolveDaemonTargetAction(
    identity: PluginContributionIdentityV1,
): PluginProjectedActionV2 {
    return {
        id: identity.localId,
        pluginId: identity.pluginId,
        occurrenceId: `occurrence-${identity.pluginId}`,
        title: identity.localId,
        scopes: ['session'],
        surfaces: ['ui'],
        execution: { target: 'daemon' },
        dangerLevel: 'safe',
        available: true,
    };
}

async function publishManageMachine(
    scope: ActiveServerAccountScopeLifetime['scope'],
    machineId: string = CLIENT_ACTION_ORIGIN.materializationRef.machineId,
    machine?: Parameters<typeof import('@/dev/testkit/fixtures/machineFixtures').createHydratedPlainMachineFixture>[0]['machine'],
    otherMachines: readonly ReturnType<typeof import('@/dev/testkit/fixtures/machineFixtures').createHydratedPlainMachineFixture>[] = [],
) {
    const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { profileScope, machineRecordsByServerId, machineDisplayById, machinePresenceById, machinePresenceByServerId,
        machines, machineListByServerId, machineListStatusByServerId } = getStorage().getState();
    onTestFinished(() => getStorage().setState({ profileScope, machineRecordsByServerId, machineDisplayById,
        machinePresenceById, machinePresenceByServerId, machines, machineListByServerId, machineListStatusByServerId }));
    await publishMachineInventoryForTest(scope, [
        ...otherMachines, createHydratedPlainMachineFixture({ id: machineId, accountId: scope.accountId, machine }),
    ]);
}

/** Test-only raw projection producer for pre-existing daemon-arm cases. */
function dispatchPluginSurfaceAction(input: DispatchPluginSurfaceActionInput) {
    return dispatchPluginSurfaceActionImpl({
        ...input,
        resolveContributedAction: input.resolveContributedAction ?? resolveDaemonTargetAction,
    });
}

/** Keeps existing host-API cases on the same raw V2 descriptor path. */
function createPluginSurfaceActionHostApi(
    input: Parameters<typeof createPluginSurfaceActionHostApiImpl>[0],
) {
    return createPluginSurfaceActionHostApiImpl({
        ...input,
        resolveContributedAction: input.resolveContributedAction ?? resolveDaemonTargetAction,
    });
}

/**
 * A first-party ActionSpec that really carries `surfaces.plugin`. Read from the
 * canonical runtime companion so this suite cannot drift from the master key:
 * if `surfaces.plugin` were reverted, every branch-1 case fails loudly instead of
 * silently reclassifying as a contributed action.
 */
const HOST_ACTION_ID = 'plugins.reload';

function surfaceContext(pluginId = CALLER_PLUGIN_ID): PluginUiSurfaceContextV1 {
    return {
        pluginId,
        contributionId: 'inspector-app',
        surfaceId: `surfacePlacement:${pluginId}:inspector-app`,
        placement: 'appSurface',
        platform: 'web',
        channel: 'internal',
        resourceScope: [],
        diagnostics: [],
    };
}

function executeActionRequest(payload: PluginUiJsonValueV1): PluginUiHostApiRequestEnvelopeV1 {
    return {
        version: 1,
        requestId: 'request-1',
        surface: surfaceContext(),
        method: 'executeAction',
        payload,
    };
}

function resolveConfirmedDaemonTargetAction(
    identity: PluginContributionIdentityV1,
): PluginProjectedActionV2 {
    return PluginProjectedActionV2Schema.parse({
        ...resolveDaemonTargetAction(identity),
        scopes: ['global'],
        dangerLevel: 'writesRemote',
        confirmation: {
            title: 'Publish the release?',
            body: 'This changes remote state.',
        },
    });
}

/**
 * Composed public-client <-> host seam (plan §7 layer 3, UI-D23).
 *
 * Every owner-level test above proves one side. This block wires the REAL public
 * SDK client (`@happier-dev/plugin-sdk/ui/client`) to the REAL hosted-web host
 * adapter to the REAL mounted host API. The only substituted pieces are the
 * iframe/postMessage hop — a genuine realm boundary — and the two terminal
 * executors, which are spied so the test can observe exactly what reaches them.
 * No envelope is hand-constructed.
 */
const COMPOSED_HOST_ORIGIN = 'https://host.happier.test';

const COMPOSED_IDENTITY = {
    instanceId: 'inspector-instance-9',
    mountNonce: 'composed-bridge-nonce',
} as const;

const COMPOSED_BRIDGE_NONCE = 'composed-bridge-nonce';

const COMPOSED_SURFACE = surfaceContext();

const COMPOSED_TARGETED_OPERATION = {
    point: { pointId: 'connection', protocol: { id: 'connection', version: 1 } },
    contributor: {
        pluginId: 'acme.reviewer',
        contributionId: 'github-connection',
        occurrenceId: 'contributor-generation-composed',
        sourceCustody: CONTRIBUTOR_SOURCE_CUSTODY,
    },
    role: 'setup',
    action: { pluginId: 'acme.reviewer', localId: 'prepare-v1' },
} as const;

// Keep this as a JSON tree, rather than reusing the operation object's nested
// records. The hosted wire deliberately rejects shared object references so a
// descriptor is always serializable across the frame boundary.
const COMPOSED_TARGETED_CONTRIBUTIONS = PluginUiTargetedContributionsV1Schema.parse({
    target: {
        pluginId: CALLER_PLUGIN_ID,
        occurrenceId: 'target-generation-composed',
        sourceCustody: TARGET_SOURCE_CUSTODY,
    },
    points: [{
        pointId: 'connection',
        protocols: [{
            protocol: { id: 'connection', version: 1 },
            contributions: [{
                contributor: {
                    pluginId: 'acme.reviewer',
                    contributionId: 'github-connection',
                    occurrenceId: 'contributor-generation-composed',
                    sourceCustody: CONTRIBUTOR_SOURCE_CUSTODY,
                },
                protocol: { id: 'connection', version: 1 },
                operations: [{
                    point: {
                        pointId: 'connection',
                        protocol: { id: 'connection', version: 1 },
                    },
                    contributor: {
                        pluginId: 'acme.reviewer',
                        contributionId: 'github-connection',
                        occurrenceId: 'contributor-generation-composed',
                        sourceCustody: CONTRIBUTOR_SOURCE_CUSTODY,
                    },
                    role: 'setup',
                    action: { pluginId: 'acme.reviewer', localId: 'prepare-v1' },
                }],
                // The projection contract always carries both role families,
                // even when this composed Action-only fixture has no Surface.
                surfaces: [],
            }],
        }],
    }],
});

function composedRealmHref(): string {
    const url = new URL('https://preview.happier.test/plugin-surface');
    url.searchParams.set('happierInstanceId', COMPOSED_IDENTITY.instanceId);
    url.searchParams.set('happierBridgeNonce', COMPOSED_BRIDGE_NONCE);
    url.searchParams.set('happierHostOrigin', COMPOSED_HOST_ORIGIN);
    return url.toString();
}

type ComposedSettlement =
    | Readonly<{ settled: 'fulfilled'; result: unknown }>
    | Readonly<{ settled: 'rejected'; code: string; message?: string; diagnostics: readonly string[] }>;

async function settleComposed(pending: Promise<unknown>): Promise<ComposedSettlement> {
    return pending.then(
        (result): ComposedSettlement => ({ settled: 'fulfilled', result }),
        (error: unknown): ComposedSettlement => {
            const data = error as Readonly<{
                code?: unknown;
                message?: string;
                diagnostics?: readonly Readonly<{ code?: unknown }>[];
            }>;
            return {
                settled: 'rejected',
                code: typeof data.code === 'string' ? data.code : 'unknown',
                message: data.message,
                diagnostics: (data.diagnostics ?? [])
                    .map((diagnostic) => diagnostic.code)
                    .filter((code): code is string => typeof code === 'string'),
            };
        },
    );
}

/** Reuse the real physical carrier owners; only the browser realm hop is synthetic. */
async function physicalHostApiCarrier(transport: 'hosted-web' | 'react-native',
    host: ReturnType<typeof createPluginSurfaceActionHostApi>, isCurrent: () => boolean, mode: 'plain' | 'e2ee',
    requestSurface: PluginUiSurfaceContextV1 = { ...COMPOSED_SURFACE, pluginId: externalAuthoringPlugin.manifest.id,
        contributionId: 'external-authoring-semantic' }, active = false,
    mountedSurface?: ReturnType<typeof createPluginSurfaceContextFixture>) {
    const pluginId = requestSurface.pluginId;
    const surface = mountedSurface ?? createPluginSurfaceContextFixture({ accountEncryptionMode: mode, target: { kind: 'app' },
        mount: { kind: 'destination', destination: { pluginId, localId: requestSurface.contributionId }, container: 'appPage' },
        targetedContributions: { target: { pluginId, occurrenceId: 'external-doc-occurrence', sourceCustody: TARGET_SOURCE_CUSTODY }, points: [] } });
    if (transport === 'react-native') {
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface,
            handleRequest: bindMountedPluginUiActivity(host.handleRequest, () => active && isCurrent()),
            installedMethods: host.installedMethods, isCurrent });
        return { api: adapter.api, publishResourceSubscriptionEvent: adapter.publishResourceSubscriptionEvent,
            retire: () => { adapter.dispose(); }, dispose: () => { adapter.dispose(); } };
    }
    const previousWindow = Reflect.get(globalThis, 'window');
    const listeners = new Set<(event: unknown) => void>();
    let bridge: ReturnType<typeof createPluginHostedWebHostApiBridgeHandler>;
    const deliver = (data: unknown) => queueMicrotask(() => {
        for (const listener of listeners) listener({ data, origin: COMPOSED_HOST_ORIGIN, source: parent });
    });
    const parent = { postMessage(message: unknown, origin: string) {
        if (origin !== COMPOSED_HOST_ORIGIN) return;
        const envelope = PluginHostedWebBridgeEnvelopeV1Schema.parse(message);
        void Promise.resolve(bridge(envelope)).then(deliver);
    } };
    bridge = createPluginHostedWebHostApiBridgeHandler({ surface: requestSurface, identity: COMPOSED_IDENTITY,
        requestIdPrefix: 'external-doc-hosted', handleRequest: host.handleRequest, isCurrent,
        canonicalHostApi: { identity: COMPOSED_IDENTITY, surface: PluginUiJsonValueV1Schema.parse(surface),
            methods: host.installedMethods, activity: { active } }, postToFrame: deliver,
        bootstrap: { frameOrigin: new URL(composedRealmHref()).origin } });
    // A real frame has its own realm. The SDK retains its bootstrap on that realm,
    // so reusing globalThis here would acquire another test frame's retired client.
    Reflect.set(globalThis, 'window', { parent, location: { href: composedRealmHref() },
        addEventListener: (_kind: string, listener: (event: unknown) => void) => { listeners.add(listener); },
        removeEventListener: (_kind: string, listener: (event: unknown) => void) => { listeners.delete(listener); } });
    const dispose = async () => {
        bridge.dispose();
        await new Promise<void>(resolve => queueMicrotask(resolve));
        if (previousWindow === undefined) Reflect.deleteProperty(globalThis, 'window');
        else Reflect.set(globalThis, 'window', previousWindow);
    };
    try {
        const api = await createPluginUiHostApiClient();
        return { api, publishResourceSubscriptionEvent: bridge.publishResourceSubscriptionEvent,
            retire: () => { bridge.dispose(); }, dispose };
    } catch (error) {
        await dispose();
        throw error;
    }
}

export {
    CALLER_PLUGIN_ID,
    CLIENT_ACTION_ARTIFACT_GRAPH,
    CLIENT_ACTION_GENERATION,
    CLIENT_ACTION_HOST_ORIGIN,
    CLIENT_ACTION_ORIGIN,
    CLIENT_ACTION_TARGET,
    COMPOSED_HOST_ORIGIN,
    COMPOSED_IDENTITY,
    COMPOSED_SURFACE,
    COMPOSED_TARGETED_CONTRIBUTIONS,
    COMPOSED_TARGETED_OPERATION,
    CONTRIBUTOR_SOURCE_CUSTODY,
    EMPTY_PLUGIN_UI_PROJECTION,
    HOST_ACTION_ID,
    PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY,
    TARGET_SOURCE_CUSTODY,
    accountBrowserRelay,
    answerActionSchemasRead,
    answerDiscussionThreadForTests,
    clearPluginAccountAvailabilityProjection,
    clientAccountLifetime,
    clientActionExecutionOrigin,
    clientActionSchemasByQualifiedId,
    composedRealmHref,
    createAccountTokenForTests,
    createActionExecutorBoundaryFixture,
    createBoundPluginSurfaceController,
    createCanonicalPluginReactNativeHostApiAdapter,
    createClientActionActivation,
    createClientTargetAction,
    createCurrentUiContextVoiceToolPort,
    createHomeGovernanceHarness,
    createPluginActionInputSelectionFactsPublication,
    createPluginHostedWebHostApiBridgeHandler,
    createPluginReactNativeBundleCache,
    createPluginSurfaceActionHostApi,
    createPluginSurfaceActionHostApiImpl,
    createPluginSurfaceContextFixture,
    createPluginSurfaceHostApi,
    daemonRpc,
    dispatchPluginResolvedSemanticCommand,
    dispatchPluginSurfaceAction,
    dispatchPluginSurfaceActionImpl,
    executeActionRequest,
    executeCurrentUiContextContributedAction,
    getInstalledPluginUiClientExecutableComposition,
    getMachineContributionRegistryProjectionRevision,
    getStorage,
    installHomeGovernanceBoundaries,
    loadDaemonMergedProjectionCacheEntry,
    machinePluginStructuredMessageActionExecute,
    mountedCallerBinding,
    nestedActionConfirmation,
    network,
    newSessionNavigation,
    openerMediaPicker,
    physicalHostApiCarrier,
    publishClientActionAvailabilityFixture,
    publishManageMachine,
    readObservedDaemonMergedProjectionCacheEntry,
    readPluginAccountAvailability,
    registerCurrentUiContextActionPort,
    replacePluginAccountAvailabilityProjection,
    resolveConfirmedDaemonTargetAction,
    resolveDaemonTargetAction,
    resolveExactClientAction,
    resolvePluginUiClientActionRegistration,
    resolveProjectedPluginUiClientExecutables,
    resolveReasonCopy,
    resolveServerProfileScopeIdForIdentifier,
    rpcHomes,
    setActiveServer,
    settleComposed,
    surfaceContext,
    useBoundPluginSurfaceController,
};

export type {
    ComposedSettlement,
};

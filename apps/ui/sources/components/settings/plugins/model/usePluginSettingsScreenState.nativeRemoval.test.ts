import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ActionExecuteFailureSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { PluginDevelopmentStatusV1Schema } from '@happier-dev/protocol/capabilities';
import { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeRequestSchema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { CapabilitiesInvokeRequest } from '@/sync/api/capabilities/capabilitiesProtocol';
import type { IModal } from '@/modal';

import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createManagedResourceDependencyFixture } from '@/dev/testkit/fixtures/managedResourceDependencyFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { PluginAccountAvailabilityIntentReadResponseV1Schema } from '@happier-dev/protocol/plugins/availability';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentSetActionInputV1Schema, type PluginAvailabilityIntentSetActionInputV1, type PluginAvailabilityIntentSetActionOutputV1 } from '@happier-dev/protocol/plugins/availability';
import { createRegistryNpmPackageFixture, createRegistryPluginCatalogFixture } from '@/dev/testkit/fixtures/registryPluginCatalog';
import { COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1, DEFAULT_CURATED_MARKETPLACE_SOURCE_URL } from '@happier-dev/protocol/marketplace';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';

import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createPluginInstallationReviewFixture } from '@happier-dev/protocol/testing/pluginInstallationReviewFixture';

const boundary = vi.hoisted(() => ({
    rpc: vi.fn<(request: Readonly<{ machineId: string; serverId?: string | null; method: string; payload: unknown }>) => Promise<unknown>>(),
    confirm: vi.fn<IModal['confirm']>(),
    alert: vi.fn<IModal['alert']>(),
    push: vi.fn(),
}));
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
// The Machine picker is a windowed list. This renderer has no layout, so the recycler boundary renders every row.
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// This is the machine network boundary; capability parsing, selection, caches and the hook stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: boundary.rpc,
}));
installApprovalCommonModuleMocks({
    reactNative: async () => {
        const [{ createReactNativeWebMock }, { createCapturingFlatListMock }] = await Promise.all([
            import('@/dev/testkit/mocks/reactNative'), import('@/dev/testkit/mocks/virtualizedList'),
        ]);
        // Host strings do not invoke RN's virtualized cell renderers. Preserve
        // the platform boundary while rendering the real Collection row props.
        return createReactNativeWebMock({ ...createCapturingFlatListMock().module, SectionList: renderNativeSectionList });
    },
    router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        pathname: '/settings/plugins', router: { push: boundary.push },
    }).module,
    // Keep translation parameters visible so the test can see which reason reached the user.
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
    modal: async () =>
        (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true, settleTransientConfirmations: false, spies: {
            confirm: boundary.confirm, alert: boundary.alert,
        } }).module,
});

// Account and Machine fixtures load the runtime. Install the native,
// navigation, modal, and translation boundaries before importing them.
const [
    { createAccountTokenForTests, waitForHomeGovernance },
    { installDisconnectedServerSocketBoundary, restoreServerAccountForTest },
    { loadSyncSingletonForTests },
    { replacePluginAccountAvailabilityProjection },
    { createArtifactStoreBoundary },
    { createPlainAccountEncryptionCurrentnessFixture },
    { createPromptLibraryCatalogBoundary },
    { bindMachineAdministrationTargetPreferencesFixture, readMachineAdministrationTargetPreferencesFixture, replaceMachineAdministrationTargetPreferencesFixture },
] = await Promise.all([
    import('@/dev/testkit/harness/homeGovernanceHarness'),
    import('@/dev/testkit/harness/serverAccountConnectionHarness'),
    import('@/dev/testkit/harness/syncSingletonLoader'),
    import('@/sync/domains/plugins/availability/projection'),
    import('@/dev/testkit/harness/artifactStoreBoundary'),
    import('@/dev/testkit/fixtures/accountEncryptionCurrentness'),
    import('@/dev/testkit/harness/promptLibraryCatalogBoundary'),
    import('@/dev/testkit/fixtures/machineAdministrationFixture'),
]);

type NativeSection = Readonly<{ key: string; data: readonly unknown[] }>;
function renderNativeSectionList(props: Readonly<{
    sections: readonly NativeSection[];
    renderItem?: (info: Readonly<{ item: unknown; index: number; section: NativeSection }>) => React.ReactNode;
    renderSectionHeader?: (info: Readonly<{ section: NativeSection }>) => React.ReactNode;
    ListFooterComponent?: React.ReactNode;
}>) {
    return React.createElement('SectionList', props, props.sections.map(section => React.createElement(React.Fragment,
        { key: section.key }, props.renderSectionHeader?.({ section }), section.data.map((item, index) =>
            React.createElement(React.Fragment, { key: index }, props.renderItem?.({ item, index, section }))))), props.ListFooterComponent);
}
installDisconnectedServerSocketBoundary();
// Install native/modal boundary options before collecting the app-shell/runtime graph.
const { renderSettingsView } = await import('@/dev/testkit/harness/settingsViewHarness');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { HappierUiEnvironmentProvider, projectHappierUiEnvironment } = await import('@happier-dev/plugin-ui/environment');
const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');
const addPresentation = projectHappierUiEnvironment(createPluginSurfaceContextFixture());

function CatalogPresentation({ children }: React.PropsWithChildren) {
    return React.createElement(HappierUiEnvironmentProvider, { environment: addPresentation }, children);
}
beforeAll(loadSyncSingletonForTests);
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
let scenario = 0;
afterEach(async () => { standardCleanup(); await connection?.dispose(); connection = null; vi.restoreAllMocks(); });

async function renderRemovalOwner(
    method: 'disable' | 'uninstall',
    changes: readonly unknown[],
    options: Readonly<{ initiallyEnabled?: boolean; readbackEnabled?: boolean; development?: boolean;
        developmentRoot?: string; actionFailure?: boolean;
        beforeActionResponse?: (signal: AbortSignal | null | undefined) => Promise<void>;
        gitActionResult?: (actionId: 'plugins.git.preview' | 'plugins.install') => Promise<ActionExecuteResult>;
        actionError?: string; catalog?: boolean; browse?: boolean; management?: boolean; focused?: boolean; installOutcomeUnknown?: boolean; declineInstall?: boolean; noTarget?: boolean;
        deferredInstall?: boolean; installErrorsByMachine?: Readonly<Record<string, string>>;
        installRegistryRequirement?: Readonly<{ registryOrigin: string; packageName: string; registryProfileId: string | null }>;
        communityPackages?: readonly ReturnType<typeof createRegistryNpmPackageFixture>[];
        /** A second online Machine beside the selected one. */
        secondMachine?: boolean; bundled?: boolean; bundledAccountEnabled?: boolean;
    }> = {},
) {
    const twoMachines = options.noTarget || options.secondMachine;
    const usesNativeInstall = options.catalog || options.deferredInstall;
    boundary.rpc.mockReset();
    boundary.confirm.mockReset().mockResolvedValue(true);
    boundary.alert.mockReset();
    boundary.push.mockReset();
    const { Modal } = await import('@/modal');
    // Each scenario owns a fresh native presentation surface as well as its Home.
    Modal.hideAll();
    // Each scenario supplies a different daemon census. Give it its own Home so the real
    // capability cache cannot answer with the preceding scenario's still-fresh snapshot.
    const serverIdentityId = `srv_plugin_removal_${++scenario}`;
    const selectedTarget = { serverIdentityId, machineId: 'controller-1' };
    const developmentActionsSettings = normalizeActionsSettingsV1({ v: 1, actions: {}, approvalWaivedSurfaces: {
        // These cases isolate retained-resource consent from the ordinary
        // uninstall Action prompt, which is covered by the policy suites.
        'plugins.uninstall': ['ui'],
        ...(options.declineInstall || options.deferredInstall ? {} : { 'plugins.install': ['ui' as const] }),
        'plugins.dev.submit': ['ui'], 'plugins.dev.unregister': ['ui'], 'plugins.dev.test': ['ui'], 'plugins.pack': ['ui'],
    } });
    let serverContent: unknown = { t: 'plain', v: {
        actionsSettingsV1: developmentActionsSettings,
    } };
    let serverVersion = 1;
    const pluginId = 'example.compute';
    const sourceRootPath = options.developmentRoot ?? '/plugins/example.compute';
    const installed = {
        pluginId, title: 'Example compute', description: null, version: '1.0.0', enabled: options.initiallyEnabled ?? true,
        source: { kind: options.bundled ? 'bundled' : 'localPath', locator: sourceRootPath, trustPolicy: 'trusted' },
        ...(options.bundled ? { accountEnabled: options.bundledAccountEnabled ?? false, machineEnabled: true,
            enabled: options.bundledAccountEnabled ?? false } : {}),
        install: { mode: 'managed', manifestVersion: '2' },
        compatibility: { status: 'compatible', diagnostics: [] }, diagnostics: [],
    };
    const catalog = createRegistryPluginCatalogFixture({ sourceUrl: `https://plugin-removal-${scenario}.test/catalog.json`,
        entries: [{ pluginId, title: 'Example compute', version: '1.2.3' }] });
    const catalogRows = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources', value: {
        v: 2, disabledSourceIds: [], sources: [{ id: catalog.source.id, title: 'Catalog',
            format: 'happier-catalog', kinds: ['plugin', 'agent'], url: catalog.source.sourceUrl, enabled: true, addedAt: 1 }],
    } }], settingsVersion: 1 });
    const requests: Array<Readonly<{ machineId: string; serverId?: string | null; payload: CapabilitiesInvokeRequest }>> = [];
    const censusReads: Array<Readonly<{ machineId: string; installed: readonly Readonly<{ pluginId: string; version: string }>[] }>> = [];
    const actionRequests: Array<Readonly<{ actionId: string; envelope: ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse> }>> = [];
    let catalogInstalled = false;
    let nativeInstallCommits = 0;
    const nativeExecutions: unknown[] = [];
    // The Home keeps the Account's own choice about the plugin.
    let availabilityCursor = 1;
    let accountIntent: PluginAvailabilityIntentSetActionOutputV1['intent'] | null = null;
    const intentWrites: PluginAvailabilityIntentSetActionInputV1[] = [];
    const accountIntentRead = () => PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor,
        hostingCapability: { enabled: false }, release: null, uiArtifacts: [], packageAssets: [], intent: accountIntent });
    const nativeInvocations: Array<ExternalActionRequesterInvocationV1 | undefined> = [];
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-owner', encryptionMode: 'plain' });
    // This is the receiving daemon behind the HTTP boundary. Policy, approval
    // creation/CAS, decision and mounted observation all use their real owners.
    const nativeApprovalProofs: unknown[] = [];
    const nativeExecutor = createActionExecutor(createActionExecutorBoundaryFixture({
        readActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }),
        buildApprovalPreview: async ({ defaultPreview, input }) => ({ ...defaultPreview, pluginInstall: {
            permissionsDisclosure: 'daemonEvaluated',
            pendingReview: { kind: 'reviewRequired', reviewKind: 'installation', pendingChangeId: `candidate-${scenario}-${
                input && typeof input === 'object' && 'machineId' in input ? String(input.machineId) : 'controller-1'}`,
                reason: options.catalog ? 'firstInstall' : 'authorityExpansion',
                currentVersion: options.catalog ? null : '1.0.0',
                authorityExpansion: options.catalog ? [] : ['requiredHostAccess'],
                review: createPluginInstallationReviewFixture({ pluginId, version: '1.2.3',
                    requiredHostAccess: [{ id: 'account-storage', capability: 'storage.account', reason: 'Plugin data',
                        authorizationClass: 'cooperativeDisclosure', normalizedScope: { enabled: true } }],
                }),
            },
        } }),
        approvalsCreate: async ({ request }) => {
            const [{ captureActionAccountContext }, { createApprovalArtifact }] = await Promise.all([
                import('@/sync/ops/actions/actionAccountContext'), import('@/sync/ops/actions/approvalArtifactWriter'),
            ]);
            const account = await captureActionAccountContext(serverIdentityId);
            try {
                return await createApprovalArtifact({ request, accountId: account.accountId,
                    read: artifactId => account.readArtifact(artifactId, { fresh: true, ownerOnly: true }),
                    create: async (artifactId, header, body, idScope) =>
                        (await account.createArtifactDocument({ artifactId, header, body, idScope })).artifact });
            } finally { account.dispose(); }
        },
        approvalsGet: async ({ artifactId }) => {
            const body = artifacts.readPlainBody(artifactId);
            return body ? ApprovalRequestV2Schema.parse(JSON.parse(body)) : null;
        },
        approvalsUpdate: async ({ artifactId, request, expectedStatus }) => {
            const [{ captureActionAccountContext }, { writeApprovalRequestArtifact }] = await Promise.all([
                import('@/sync/ops/actions/actionAccountContext'), import('@/sync/ops/actions/approvalArtifactWriter'),
            ]);
            const account = await captureActionAccountContext(serverIdentityId);
            try {
                return await writeApprovalRequestArtifact({ artifactId, request, expectedStatus,
                    read: artifactId => account.readArtifact(artifactId, { fresh: true, ownerOnly: true }),
                    write: (basis, header, body) => account.updateArtifact(artifactId, header, body, basis) });
            } finally { account.dispose(); }
        },
        isApprovalExecutionOriginCurrent: async ({ origin }) => {
            const [{ captureActionAccountContext }, { isApprovalExecutionOriginCurrentForAccountContext }] = await Promise.all([
                import('@/sync/ops/actions/actionAccountContext'), import('@/sync/ops/actions/defaultActionExecutor'),
            ]);
            const account = await captureActionAccountContext(serverIdentityId);
            try { return isApprovalExecutionOriginCurrentForAccountContext({ origin,
                accountServerId: account.serverId, accountId: account.accountId }); }
            finally { account.dispose(); }
        },
        // Plugin application runs in the other process, beyond this UI test.
        pluginsDevLoopAction: async ({ context }) => {
            nativeApprovalProofs.push(context.presentUserApproval);
            catalogInstalled = true;
            nativeInstallCommits += 1;
            return options.installOutcomeUnknown
                ? { ok: false, kind: 'plugins_install', outcome: 'failed', change: { kind: 'outcomeUnknown', pluginId } }
                : { ok: true, kind: 'plugins_install', outcome: 'applied', change: committed };
        },
    }));
    const developmentStatus = PluginDevelopmentStatusV1Schema.parse({
        roots: [{ kind: 'explicit', rootPath: sourceRootPath, trusted: true, persisted: true }],
        plugins: [{ pluginId, sourceRootPath, phase: 'active' }],
    });
    const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const nativeInstallBoundaries = usesNativeInstall ? await Promise.all(
        (twoMachines ? ['controller-1', 'controller-2'] : ['controller-1']).map(machineId => createExternalActionAccountHttpBoundary({
            serverUrl: `https://plugin-removal-${scenario}.test`, serverIdentityId, accountId: 'account-owner',
            machineId, installationId: machineId === 'controller-1' ? 'installation-1' : 'installation-2',
            actionId: 'plugins.install', tokenEpoch: 0, requesterInvocation: 'optional',
            failure: result => {
                const failure = ActionExecuteFailureSchema.safeParse(result);
                return failure.success ? failure.data : null;
            },
            execute: async (input, context) => {
                actionRequests.push({ actionId: 'plugins.install', envelope: ExternalActionRequestEnvelopeV1Schema.parse(context.envelope) });
                await options.beforeActionResponse?.(context.signal);
                if (options.installRegistryRequirement && catalogRows.revision('registry-sources') === 1) {
                    return ActionExecuteFailureSchema.parse({
                        ok: false, errorCode: 'plugin_registry_profile_required', error: 'plugin_registry_profile_required',
                        details: options.installRegistryRequirement,
                    });
                }
                const installError = options.installErrorsByMachine?.[machineId] ?? options.actionError;
                if (installError) return { ok: false, errorCode: installError, error: installError };
                if (options.declineInstall && actionRequests.length === 1) {
                    return { ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' };
                }
                nativeInvocations.push(context.invocation);
                const execution = await nativeExecutor.execute('plugins.install', input, {
                    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                    serverId: serverIdentityId, serverIdentityId, runtimeAccountId: 'account-owner',
                    actionRequestId: context.requestId, externalActionTarget: context.target,
                    ...(context.invocation?.presentUserConfirmation
                        ? { presentUserConfirmation: context.invocation.presentUserConfirmation } : {}),
                });
                nativeExecutions.push(execution);
                return execution.ok ? execution.result : execution;
            },
        })),
    ) : [];
    let machineCensus = {
        ...createPlainMachineRowFixture({ id: 'controller-1', accountId: 'account-owner' }),
        ...nativeInstallBoundaries[0]?.machine,
        installationId: 'installation-1', runnerContentKeyBinding: null, presenceProtocolVersion: 1 as const,
    };
    const secondMachineCensus = {
        ...machineCensus, ...nativeInstallBoundaries[1]?.machine,
        id: 'controller-2', installationId: 'installation-2',
    };
    boundary.rpc.mockImplementation(async request => {
        if (request.method === RPC_METHODS.CAPABILITIES_DETECT) {
            const installedPlugins = options.catalog
                ? catalogInstalled ? [{ ...installed, version: '1.2.3' }] : [] : [{
                ...installed, enabled: requests.length + actionRequests.length > 0 ? options.readbackEnabled ?? installed.enabled : installed.enabled,
            }];
            censusReads.push({ machineId: request.machineId, installed: installedPlugins });
            return { protocolVersion: 1, results: { 'tool.plugins': { ok: true, checkedAt: 1, data: {
                installedPlugins, ...(options.development ? { developmentActions: { create: true }, developmentStatus } : {}),
            } } } };
        }
        if (request.method === RPC_METHODS.DAEMON_NPM_REGISTRY_PROFILES_GET && options.installRegistryRequirement) {
            return { status: 'success', snapshot: { protocolVersion: 1, revision: 1, pausedSources: [], profiles: [{
                profileId: 'registry_test', displayName: 'Test registry', origin: options.installRegistryRequirement.registryOrigin,
                scopes: [], useAsDefault: false, allowPrivateNetwork: false, hasCredentials: true,
                authenticationState: 'configured', availability: 'available', lastSuccessfulCheckAtMs: null, updatedAtMs: 1,
            }] } };
        }
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
            protocolVersion: 1,
            projection: { v: 2, generation: 1, installedPackagesById: {}, agentsById: {}, actionsById: {}, 
                resourcesById: {}, settingsById: {}, familiesById: {}, diagnostics: [] },
        };
        if (request.method === RPC_METHODS.CAPABILITIES_INVOKE) {
            const payload = request.payload as CapabilitiesInvokeRequest;
            requests.push({ machineId: request.machineId, serverId: request.serverId, payload });
            const change = changes[requests.length - 1];
            return { ok: true, result: { action: method, pluginId,
                ...(change === undefined ? { entry: { ...installed, enabled: false }, change: null } : { change }) } };
        }
        throw new Error(`Unexpected RPC: ${request.method}`);
    });
    connection = await restoreServerAccountForTest({
        serverUrl: `https://plugin-removal-${scenario}.test`, serverIdentityId, accountId: 'account-owner',
        additionalRequestOrigins: [new URL(DEFAULT_CURATED_MARKETPLACE_SOURCE_URL).origin, 'https://registry.npmjs.org'],
        credentials: { token: createAccountTokenForTests('account-owner', { currentAccount: true }) },
        request: async (rawUrl, init) => {
            const path = new URL(String(rawUrl)).pathname;
            if (path === '/health') return Response.json({});
            if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: 'account-owner' }));
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId } },
            }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: serverVersion }));
            if (path === '/v2/account/settings') {
                if (init?.method === 'POST') {
                    const write = AccountSettingsV2UpdateRequestSchema.parse(JSON.parse(String(init.body)));
                    expect(write.expectedVersion).toBe(serverVersion);
                    serverContent = write.content;
                    return Response.json({ success: true, version: ++serverVersion });
                }
                return Response.json({ content: serverContent, version: serverVersion });
            }
            if (options.deferredInstall) {
                const artifactResponse = artifacts.handle(`${path}${new URL(String(rawUrl)).search}`, init);
                if (artifactResponse) return await artifactResponse;
            }
            if (path === '/v1/artifacts') return Response.json([]);
            if (options.catalog && path.startsWith('/v1/account/entity-rows/prompt-library')) return catalogRows.handle(path, init);
            if (options.catalog && String(rawUrl) === catalog.source.sourceUrl) return Response.json(catalog);
            if (String(rawUrl) === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL) return Response.json(createRegistryPluginCatalogFixture({
                sourceUrl: DEFAULT_CURATED_MARKETPLACE_SOURCE_URL, kind: 'curated', entries: [],
            }));
            if (String(rawUrl).startsWith('https://registry.npmjs.org/-/v1/search')) {
                const packages = options.communityPackages ?? [];
                return Response.json({ total: packages.length, objects: packages.map(item => ({
                    package: { name: item.name, version: item.version, publisher: { username: 'test' } },
                })) });
            }
            if (new URL(String(rawUrl)).origin === 'https://registry.npmjs.org') {
                const item = options.communityPackages?.find(pkg => pkg.name === decodeURIComponent(path.slice(1)));
                if (item) return Response.json({ name: item.name, versions: { [item.version]: item }, 'dist-tags': { latest: item.version } });
            }
            if (path === '/v1/machines') return Response.json(twoMachines ? [machineCensus, secondMachineCensus] : [machineCensus]);
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
                id => id === machineCensus.id ? machineCensus
                    : twoMachines && id === 'controller-2' ? secondMachineCensus : null);
            if (usesNativeInstall) {
                const raw = init?.body ? JSON.parse(String(init.body)) : undefined;
                const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(raw);
                const envelope = ExternalActionRequestEnvelopeV1Schema.safeParse(authorized.success ? authorized.data.envelope : raw);
                const target = envelope.success ? envelope.data.target : null;
                const native = target?.kind === 'machine'
                    ? nativeInstallBoundaries.find(item => item.machine.id === target.machineId)
                    : nativeInstallBoundaries.find(item => path === `/v1/machines/${item.machine.id}`);
                const response = await native?.handle(new URL(String(rawUrl)), init);
                if (response) return response;
            }
            if (accountIntent && path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
                return Response.json({ availabilityCursor, pluginIds: [pluginId], failedPluginIds: [], nextCursor: null,
                    intentReads: [{ pluginId, response: accountIntentRead() }] });
            }
            if (accountIntent && path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.set']) {
                const edit = PluginAvailabilityIntentSetActionInputV1Schema.parse(JSON.parse(String(init?.body)));
                if (edit.expectedRevision !== accountIntent.revision) return Response.json({ error: 'plugin_intent_revision_conflict' }, { status: 409 });
                intentWrites.push(edit);
                const { expectedRevision: _expected, managedResourceDispositions: _dispositions, projectScope: _projects, ...next } = edit;
                accountIntent = { ...next, revision: String(++availabilityCursor) };
                return Response.json({ intent: accountIntent });
            }
            if (path.startsWith('/v1/actions/')) {
                const actionId = path.slice('/v1/actions/'.length);
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(String(init?.body)));
                actionRequests.push({ actionId, envelope });
                await options.beforeActionResponse?.(init?.signal);
                if (options.gitActionResult && (actionId === 'plugins.git.preview' || actionId === 'plugins.install')) {
                    return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId,
                        requestId: envelope.requestId, execution: await options.gitActionResult(actionId) }));
                }
                if (options.deferredInstall && (actionId === 'plugins.install' || actionId === 'approval.request.create')) {
                    const execution = await nativeExecutor.execute(actionId, envelope.input,
                    { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                        serverId: serverIdentityId, serverIdentityId, runtimeAccountId: 'account-owner',
                        actionRequestId: envelope.requestId, externalActionTarget: envelope.target });
                    nativeExecutions.push(execution);
                    return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId,
                        requestId: envelope.requestId, execution }));
                }
                const lifecycleChange = actionId === `plugins.${method}` ? changes[actionRequests.filter(request => request.actionId === actionId).length - 1] : undefined;
                return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: envelope.requestId,
                    execution: options.actionError ? { ok: false, errorCode: options.actionError, error: options.actionError }
                    : { ok: true, result: { ok: options.actionFailure !== true, kind: actionId.replaceAll('.', '_'),
                        ...(actionId === `plugins.${method}` ? { action: method, pluginId, change: lifecycleChange ?? committed } : {}),
                        ...(options.actionFailure ? { diagnostics: [{ code: 'plugin_author_test_failed', message: 'Plugin tests failed' }] } : {}),
                        ...(actionId === 'plugins.dev.submit' || actionId === 'plugins.dev.unregister' ? { status: developmentStatus } : {}) } },
                }));
            }
            return Response.json({ error: 'not_found' }, { status: 404 });
        },
    });
    // Finish the restored Home's initial settings response before installing
    // scenario facts, as in the canonical Settings boundary harness.
    const { sync } = await import('@/sync/sync');
    const settingsQueue = Reflect.get(sync, 'settingsSync') as import('@/utils/sessions/sync').InvalidateSync;
    await settingsQueue.awaitQueue();
    const { storage } = await import('@/sync/domains/state/storage');
    // Content and credential bindings share the portable Home identity. home.id is
    // only this device's profile lookup alias and would retire scoped registry reads.
    const scope = { serverId: connection.home.serverIdentityId!, accountId: 'account-owner' };
    storage.getState().activateProfileScope(scope);
    await storage.getState().activateSettingsScope(scope);
    storage.getState().applySettings({ ...storage.getState().settings,
        actionsSettingsV1: developmentActionsSettings,
    }, serverVersion);
    bindMachineAdministrationTargetPreferencesFixture(scope).replace(options.noTarget ? {} : { 'plugins.home': selectedTarget });
    const machine = createMachineFixture({ id: 'controller-1', installationId: 'installation-1', activeAt: Date.now(),
        presenceProtocolVersion: 1 });
    storage.getState().applyMachines(twoMachines ? [machine, { ...machine, id: 'controller-2', installationId: 'installation-2' }] : [machine], true, { sourceServerId: scope.serverId });
    storage.setState({ isDataReady: true,
        machineListStatusByServerId: { [scope.serverId]: 'idle' },
    });
    const publishAccountEnabled = (enabled: boolean) => {
        accountIntent = { pluginId, enabled, desiredVersion: null, offlineUiHosting: 'disabled',
            writableCollections: [], revision: String(++availabilityCursor) };
        replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor,
            materializations: [], snapshots: [], intentReads: [{ pluginId, response: accountIntentRead() }] } });
    };
    if (options.bundled) publishAccountEnabled(options.bundledAccountEnabled ?? false);
    const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    clearDaemonMergedProjectionCacheForTests();
    const { usePluginSettingsScreenState } = await import('./usePluginSettingsScreenState');
    const hook = await renderHook(({ focused }: { focused: boolean }) => usePluginSettingsScreenState({ enabled: focused,
        ...(options.browse ? { initialView: 'discover', management: options.management ?? true } : {}) }),
        { initialProps: { focused: options.focused ?? true } });
    if (options.focused !== false && !options.noTarget && options.management !== false) await vi.waitFor(() => expect(hook.getCurrent().daemonOperationsAvailable).toBe(true));
    if (options.development) await vi.waitFor(() => expect(hook.getCurrent().developmentPlugins.map(plugin => plugin.sourceRootPath)).toEqual([sourceRootPath]));
    const publishMachine = (changes: Partial<typeof machine>) => {
        const next = { ...machine, seq: machine.seq + 1, updatedAt: Date.now(), ...changes };
        machineCensus = { ...machineCensus, seq: next.seq, updatedAt: next.updatedAt, active: next.active, activeAt: next.activeAt,
            installationId: next.installationId ?? machineCensus.installationId,
            daemonStateVersion: next.daemonStateVersion,
            replacedByMachineId: next.replacedByMachineId ?? null,
        };
        // One replace publishes the Home's whole Machine list.
        storage.getState().applyMachines(twoMachines ? [next, { ...machine, id: 'controller-2', installationId: 'installation-2' }] : [next],
            true, { sourceServerId: scope.serverId });
        if (changes.active !== undefined) storage.getState().applyMachineActivityUpdates(
            [{ id: next.id, active: next.active, activeAt: next.updatedAt }], { sourceServerId: scope.serverId },
        );
    };
    const decideInstall = async (artifactId: string, decision: 'approve' | 'reject' | 'cancel',
        authority: 'present_user' | 'account_automation' = 'present_user') => {
        const result = await nativeExecutor.execute('approval.request.decide', { artifactId, decision }, {
            surface: authority === 'present_user' ? 'ui' : 'agent', authority,
            actionCaller: authority === 'present_user' ? { kind: 'host' } : { kind: 'session', sessionId: 'requesting-agent', starterDepth: 0, turnDepth: 0 },
            serverId: scope.serverId, serverIdentityId, runtimeAccountId: 'account-owner',
        });
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        publishHomeAccountChange(scope.serverId, [artifactId], { changeKinds: ['artifact'] });
        return result;
    };
    return { hook, requests, actionRequests, intentWrites, storage, scope, machine, publishMachine, publishAccountEnabled, catalog, catalogRows, censusReads, artifacts, decideInstall, nativeExecutions, nativeInvocations,
        nativeApprovalProofs, nativeInstallCommitCount: () => nativeInstallCommits };
}

async function renderMountedPluginListing(sourceId: string) {
    const { ModalProvider } = await import('@/modal');
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { PluginSettingsHomeScreen } = await import('../PluginSettingsHomeScreen');
    return renderSettingsView(React.createElement(DestinationInstanceHost, {
        tabId: 'store', ref: { kind: 'plugins', params: { view: 'browse', source: sourceId,
            plugin: 'example.compute', itemId: 'example.compute', version: '1.2.3' } },
        pathname: '/plugins', focused: true, visible: true,
        navigation: { push: boundary.push, pushRetainingCurrent: boundary.push, replace: boundary.push,
            back: () => {}, setParams: () => {} },
        children: React.createElement(ModalProvider, null,
            React.createElement(AppPaneProvider, null, React.createElement(PluginSettingsHomeScreen))),
    }), { wrapper: CatalogPresentation });
}

describe('Plugin install/update originating approval state', () => {
    it.each(['update', 'uninstall'] as const)('returns the typed %s settlement after the existing controller finishes', async method => {
        const { hook, actionRequests } = await renderRemovalOwner('uninstall', [], { actionError: 'machine_unavailable' });
        let result: unknown;
        await act(async () => { result = await hook.getCurrent().runInstalledPluginAction(method, 'example.compute'); });
        await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
        expect(result).toMatchObject({ scope: 'installed', pluginId: 'example.compute', outcome: 'failed', errorCode: 'machine_unavailable' });
        expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false);
    });

    it('keeps Browse search editable alongside catalog installs without a contribution projection', async () => {
        const { censusReads } = await renderRemovalOwner('disable', [], {
            catalog: true, browse: true, management: false,
        });
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { PluginSettingsHomeScreen } = await import('../PluginSettingsHomeScreen');
        const screen = await renderSettingsView(React.createElement(DestinationInstanceHost, {
            tabId: 'store', ref: { kind: 'plugins', params: { view: 'browse' } }, pathname: '/plugins', focused: true, visible: true,
            navigation: { push: boundary.push, pushRetainingCurrent: boundary.push, replace: boundary.push,
                back: () => {}, setParams: () => {} },
            children: React.createElement(AppPaneProvider, null, React.createElement(PluginSettingsHomeScreen)),
        }));
        await vi.waitFor(() => expect(screen.findByTestId('settings.plugins.marketplace.search')).not.toBeNull());
        expect(screen.findByTestId('settings.plugins.marketplace.search')?.props.editable).not.toBe(false);
        await act(async () => {
            screen.findByTestId('settings.plugins.marketplace.search')?.props.onChangeText('Example compute');
        });
        expect(screen.findByTestId('settings.plugins.marketplace.search')?.props.value).toBe('Example compute');
        expect(censusReads).toHaveLength(0);
    });

    it('admits an exact listing opened from passive Browse without demanding installed contribution details', async () => {
        const { hook, catalog, actionRequests, censusReads } = await renderRemovalOwner('disable', [], {
            catalog: true, browse: true, management: false,
        });
        await act(async () => hook.getCurrent().openDiscoverListing({
            sourceId: catalog.source.id, pluginId: 'example.compute', itemId: 'example.compute', version: '1.2.3',
        }));
        await vi.waitFor(() => expect(hook.getCurrent().discoverEntries.some(entry => entry.sourceId === catalog.source.id)).toBe(true));
        expect(hook.getCurrent().canRunDiscoverActions).toBe(true);
        expect(censusReads).toHaveLength(0);
        await act(async () => {
            await hook.getCurrent().runCatalogAction({ method: 'install', pluginId: 'example.compute', sourceId: catalog.source.id });
        });
        await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
        expect(actionRequests[0]).toMatchObject({ actionId: 'plugins.install', envelope: {
            target: { kind: 'machine', machineId: 'controller-1' },
            input: { source: { kind: 'marketplace', sourceId: catalog.source.id, pluginId: 'example.compute', version: '1.2.3' } },
        } });
        await vi.waitFor(() => expect(hook.getCurrent().installedPluginById.get('example.compute')?.version).toBe('1.2.3'));
        expect(censusReads).toHaveLength(1);
        expect(boundary.rpc.mock.calls.some(([request]) =>
            request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)).toBe(false);
    });

    it('installs the pinned Browse release once and settles the same mounted row from Machine inventory', async () => {
        const { storage, catalog, actionRequests, censusReads } = await renderRemovalOwner('disable', [], {
            catalog: true, browse: true, management: false,
        });
        storage.setState({ localSettings: { ...storage.getState().localSettings,
            pluginsCollectionViewV1: { installed: 'list', discover: 'list' } } });
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { PluginSettingsHomeScreen } = await import('../PluginSettingsHomeScreen');
        const screen = await renderSettingsView(React.createElement(DestinationInstanceHost, {
            tabId: 'store', ref: { kind: 'plugins', params: { view: 'browse', source: catalog.source.id } },
            pathname: '/plugins', focused: true, visible: true,
            navigation: { push: boundary.push, pushRetainingCurrent: boundary.push, replace: boundary.push,
                back: () => {}, setParams: () => {} },
            children: React.createElement(AppPaneProvider, null, React.createElement(PluginSettingsHomeScreen)),
        }));
        const plus = `settings.plugins.marketplace.action.install.${catalog.source.id}.example.compute`;
        await waitForControl(screen, plus);
        await vi.waitFor(() => expect(screen.findByTestId(plus)?.props.disabled).toBe(false));
        expect(censusReads).toHaveLength(0);
        await screen.pressByTestIdAsync(plus);
        await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
        expect(screen.findByTestId(`${plus}.confirm`)).toBeNull();
        expect(actionRequests[0]).toMatchObject({ actionId: 'plugins.install', envelope: {
            target: { kind: 'machine', machineId: 'controller-1' },
            input: { source: { kind: 'marketplace', sourceId: catalog.source.id, pluginId: 'example.compute', version: '1.2.3' } },
        } });
        await waitForControl(screen, `settings.plugins.marketplace.installedStatus.${catalog.source.id}.example.compute`);
        expect(screen.findByTestId(plus)).toBeNull();
        expect(censusReads).toEqual([{ machineId: 'controller-1', installed: [expect.objectContaining({
            pluginId: 'example.compute', version: '1.2.3',
        })] }]);
    });

    it('keeps install feedback on the chosen npm package when two Browse cards declare the same plugin', async () => {
        const pluginId = 'example.compute';
        const sourceId = COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1;
        const first = createRegistryNpmPackageFixture({ packageName: '@test/first', pluginId, title: 'First package', version: '1.0.0' });
        const second = createRegistryNpmPackageFixture({ packageName: '@test/second', pluginId, title: 'Second package', version: '2.0.0' });
        let releaseResponse!: () => void;
        const response = new Promise<void>(resolve => { releaseResponse = resolve; });
        const { hook, actionRequests } = await renderRemovalOwner('disable', [], {
            catalog: true, browse: true, management: false, communityPackages: [first, second],
            beforeActionResponse: async () => { await response; }, actionError: 'plugin_change_invalid_response',
        });
        const { DiscoverListingsSection } = await import('../PluginMarketplaceSections');
        const open = vi.fn();
        await act(async () => hook.getCurrent().setSelectedDiscoverSourceId(sourceId));
        await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries.filter(entry => entry.sourceId === sourceId)).toHaveLength(2));
        const entries = hook.getCurrent().discoverEntries.filter(entry => entry.sourceId === sourceId);
        const renderBrowse = () => React.createElement(DiscoverListingsSection, {
            entries, presentation: 'list', loading: false, loadingMore: false, canLoadMore: false,
            installedPluginById: new Map(), canRunActions: true, isPluginActionInFlight: hook.getCurrent().isPluginActionInFlight,
            settlement: hook.getCurrent().routineOperationSettlement,
            installFromBrowse: hook.getCurrent().installFromBrowse, onLoadMore: () => {},
            onNavigateToPlugin: () => {}, onOpenListing: open,
        });
        const screen = await renderSettingsView(renderBrowse());
        const { measureMountedCollections } = await import('@/dev/testkit');
        await measureMountedCollections(screen);
        expect(screen.getTextContent()).toContain('First package');
        expect(screen.getTextContent()).toContain('Second package');
        const openedRow = screen.findAll(node => node.props.testID === `settings.plugins.marketplace.entry.${sourceId}.${pluginId}`
            && typeof node.props.onPress === 'function' && String(node.props.accessibilityLabel).includes('Second package'))[0];
        expect(openedRow).toBeDefined();
        await act(async () => openedRow!.props.onPress());
        expect(open).toHaveBeenCalledWith(expect.objectContaining({ itemId: second.name, version: second.version }));
        const install = (title: string) => screen.findAll(node => node.props.accessibilityState !== undefined
            && typeof node.props.onPress === 'function'
            && String(node.props.accessibilityLabel).includes(title)
            && String(node.props.testID).startsWith('settings.plugins.marketplace.action.install.'))[0]!;
        try {
            await act(async () => { install('Second package').props.onPress(); });
            await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
            expect(actionRequests[0]?.envelope.input).toMatchObject({
                source: { sourceId, pluginId, version: second.version, packageName: second.name },
            });
            await act(async () => { screen.update(renderBrowse()); });
            expect(install('Second package').props.accessibilityState.busy).toBe(true);
            expect(install('First package').props.accessibilityState.busy).toBe(false);
        } finally {
            await act(async () => { releaseResponse(); });
            await vi.waitFor(() => expect(hook.getCurrent().routineOperationSettlement).toMatchObject({
                outcome: 'failed', listing: { sourceId, pluginId, itemId: second.name, version: second.version },
            }));
        }
        await act(async () => { screen.update(renderBrowse()); });
        expect(install('Second package').props.accessibilityState.busy).toBe(false);
        const { t } = await import('@/text');
        const reason = t('settingsPlugins.surfaces.cardInstallFailed');
        expect(screen.getTextContent().split(reason)).toHaveLength(2);
    });

    it('installs on the Machine named by the listing page without changing the saved preference', async () => {
        const { catalog, actionRequests, scope } = await renderRemovalOwner('disable', [], {
            catalog: true, secondMachine: true,
        });
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { PluginListingScreen } = await import('../listing/PluginListingScreen');
        const { buildPluginListingRoute } = await import('./pluginsSurfaceRoutes');
        const listing = { sourceId: catalog.source.id, pluginId: 'example.compute', itemId: 'example.compute', version: '1.2.3' };
        const machine = { serverId: scope.serverId, machineId: 'controller-2' };
        const route = buildPluginListingRoute('app', listing);
        const screen = await renderSettingsView(React.createElement(DestinationInstanceHost, {
            tabId: 'store', ref: { kind: 'plugins', params: { ...route.params, machine: JSON.stringify(machine) } },
            pathname: '/plugins/listing', focused: true, visible: true,
            navigation: { push: boundary.push, pushRetainingCurrent: boundary.push, replace: boundary.push,
                back: () => {}, setParams: () => {} },
            children: React.createElement(AppPaneProvider, null, React.createElement(PluginListingScreen, listing)),
        }));
        await waitForControl(screen, 'settings.plugins.listing.install');
        await vi.waitFor(() => expect(screen.findByTestId('settings.plugins.listing.install')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('settings.plugins.listing.install');
        await vi.waitFor(() => expect(actionRequests[0]?.envelope.target).toEqual({ kind: 'machine', machineId: 'controller-2' }));
        expect(readMachineAdministrationTargetPreferencesFixture(scope)['plugins.home']?.machineId).toBe('controller-1');
    });

    it('projects Browse install progress only for the selected source while retaining the plugin guard', async () => {
        let releaseResponse!: () => void;
        const response = new Promise<void>(resolve => { releaseResponse = resolve; });
        const { hook, catalog, actionRequests } = await renderRemovalOwner('disable', [], {
            catalog: true, browse: true, beforeActionResponse: async () => { await response; },
        });
        const pluginId = 'example.compute';
        const sourceId = catalog.source.id;
        await act(async () => { hook.getCurrent().openDiscoverListing({ sourceId, pluginId, itemId: pluginId, version: '1.2.3' }); });
        await vi.waitFor(() => expect(hook.getCurrent().discoverEntries.some(entry => entry.sourceId === sourceId)).toBe(true));
        const entry = hook.getCurrent().discoverEntries.find(entry => entry.sourceId === sourceId)!;
        try {
            await act(async () => { hook.getCurrent().installFromBrowse({ pluginId, sourceId }); });
            await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
            const isPending = hook.getCurrent().isPluginActionInFlight;
            expect(isPending(pluginId)).toBe(true);
            expect(isPending(entry)).toBe(true);
            expect(isPending({ ...entry, sourceId: 'alternate-source' })).toBe(false);
        } finally {
            await act(async () => { releaseResponse(); });
            await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight(pluginId)).toBe(false));
        }
    });

    it('loads profiles on the requesting Machine and resumes Quick Install from cold Browse', async () => {
        const requirement = { registryOrigin: 'https://registry.example.test',
            packageName: 'example-compute', registryProfileId: null };
        const { hook, catalog, catalogRows, actionRequests, nativeInstallCommitCount } = await renderRemovalOwner('disable', [], {
            catalog: true, browse: true, management: false, installRegistryRequirement: requirement,
        });
        const { ModalProvider } = await import('@/modal');
        const screen = await renderSettingsView(React.createElement(ModalProvider));
        await act(async () => hook.getCurrent().setSelectedDiscoverSourceId(catalog.source.id));
        await waitForHomeGovernance(() => expect(hook.getCurrent().canRunDiscoverActions
            && hook.getCurrent().discoverEntries.some(entry => entry.sourceId === catalog.source.id)).toBe(true));
        expect(hook.getCurrent().daemonAdministrationAvailable).toBe(false);
        await act(async () => {
            hook.getCurrent().installFromBrowse({ pluginId: 'example.compute', sourceId: catalog.source.id });
        });
        await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
        await vi.waitFor(() => expect(screen.findByTestId('settings.plugins.registrySelection.body')).not.toBeNull());
        expect(boundary.alert).not.toHaveBeenCalled();
        expect(nativeInstallCommitCount()).toBe(0);
        await waitForControl(screen, 'settings.plugins.registries.profile.registry_test');
        expect(boundary.rpc.mock.calls.map(([request]) => request)).toContainEqual(expect.objectContaining({
            machineId: 'controller-1', method: RPC_METHODS.DAEMON_NPM_REGISTRY_PROFILES_GET,
        }));
        const bindingId = `settings.plugins.registries.marketplaceBinding.${catalog.source.id}`;
        const binding = () => screen.findAll(node => node.props.testID === bindingId && typeof node.props.onSelect === 'function')[0];
        await waitForHomeGovernance(() => expect(binding()?.props.items).toContainEqual(
            expect.objectContaining({ id: 'registry_test' }),
        ));
        await act(async () => binding()!.props.onSelect('registry_test'));
        await waitForHomeGovernance(() => expect(catalogRows.read('registry-sources').value).toMatchObject({
            sources: [expect.objectContaining({ id: catalog.source.id, npmRegistryProfileId: 'registry_test' })],
        }));
        const continueId = 'settings.plugins.registrySelection.continue';
        await waitForHomeGovernance(() => expect(screen.findByTestId(continueId)?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync(continueId);
        await vi.waitFor(() => expect(nativeInstallCommitCount()).toBe(1));
        expect(actionRequests).toHaveLength(2);
        expect(actionRequests[1]?.envelope.target).toEqual(actionRequests[0]?.envelope.target);
        expect(actionRequests[1]?.envelope.input).toEqual(actionRequests[0]?.envelope.input);
    });

    it('binds a bulk Install press to the original Machines after the selection changes', async () => {
        const { hook, catalog, artifacts, nativeInstallCommitCount, actionRequests, scope, nativeInvocations } =
            await renderRemovalOwner('disable', [], { catalog: true, browse: true, noTarget: true, deferredInstall: true });
        await act(async () => hook.getCurrent().openDiscoverListing({ sourceId: catalog.source.id, pluginId: 'example.compute',
            itemId: 'example.compute', version: '1.2.3' }));
        await vi.waitFor(() => expect(hook.getCurrent().discoverEntries.some(entry => entry.id === 'example.compute')).toBe(true));
        const expectedTargets = ['controller-1', 'controller-2'].map(machineId => ({ serverIdentityId: scope.serverId, machineId }));
        const targets = expectedTargets.map(target => ({ ...target }));
        await act(async () => {
            const pending = hook.getCurrent().runCatalogInstallOnMachines({ pluginId: 'example.compute', sourceId: catalog.source.id }, targets);
            targets[0]!.machineId = 'different-machine';
            await pending;
        });
        expect(hook.getCurrent().pluginInstallReview).toMatchObject({ pluginId: 'example.compute', rows: expectedTargets.map(target =>
            ({ kind: 'settled', target, result: { ok: true } })) });
        const expectedMachineTargets = expectedTargets.map(target => ({ kind: 'machine', machineId: target.machineId }));
        expect(nativeInvocations.map(invocation => invocation?.presentUserConfirmation?.target))
            .toEqual(expect.arrayContaining(expectedMachineTargets));
        expect(actionRequests.map(request => request.envelope.target)).toEqual(expect.arrayContaining(expectedMachineTargets));
        expect(actionRequests).toHaveLength(2);
        expect(nativeInstallCommitCount()).toBe(2);
        expect(artifacts.list()).toHaveLength(0);
    });

    it('does not dispatch a retained batch install callback after its catalog Account retires', async () => {
        const { hook, catalog, storage, actionRequests, scope } =
            await renderRemovalOwner('disable', [], { catalog: true, browse: true, noTarget: true, deferredInstall: true });
        await act(async () => hook.getCurrent().openDiscoverListing({ sourceId: catalog.source.id, pluginId: 'example.compute',
            itemId: 'example.compute', version: '1.2.3' }));
        await vi.waitFor(() => expect(hook.getCurrent().discoverEntries.some(entry => entry.id === 'example.compute')).toBe(true));
        const retainedRun = hook.getCurrent().runCatalogInstallOnMachines;
        await act(async () => storage.getState().activateProfileScope({ ...scope, accountId: 'another-account' }));
        await act(async () => retainedRun({ pluginId: 'example.compute', sourceId: catalog.source.id },
            [{ serverIdentityId: scope.serverId, machineId: 'controller-1' }]));
        expect(actionRequests.filter(request => request.actionId === 'plugins.install')).toHaveLength(0);
        expect(hook.getCurrent().pluginInstallReview).toBeNull();
    });

    it.each(['approve', 'reject', 'cancel'] as const)('holds a scope-widening update until the $decision decision', async decision => {
        const { hook, artifacts, nativeInstallCommitCount, actionRequests, nativeExecutions, nativeInvocations } =
            await renderRemovalOwner('disable', [], { deferredInstall: true });
        const { Modal } = await import('@/modal');
        // Dispatch now returns settlement; the approval must be decided before awaiting completion.
        await act(async () => { void hook.getCurrent().runInstalledPluginAction('update', 'example.compute'); });
        await vi.waitFor(() => expect(vi.mocked(Modal.show).mock.calls.filter(([config]) =>
            config.chrome?.testID === 'actions.confirmation-review.modal')).toHaveLength(1));
        const review = vi.mocked(Modal.show).mock.calls.find(([config]) =>
            config.chrome?.testID === 'actions.confirmation-review.modal')![0];
        const props = review.props;
        if (typeof props?.onAnswer !== 'function') throw new Error('Expected the carried review decision');
        const answer = props.onAnswer;
        expect(nativeExecutions[0]).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
        expect(props.actionArgs).toEqual(actionRequests[0]!.envelope.input);
        expect(props.preview).toMatchObject({ pluginInstall: { pendingReview: {
            reason: 'authorityExpansion',
            authorityExpansion: ['requiredHostAccess'],
            review: { requiredHostAccess: [{ capability: 'storage.account', normalizedScope: { enabled: true } }] },
        } } });
        expect(artifacts.list()).toHaveLength(0);
        expect(actionRequests.some(request => request.actionId === 'approval.request.create')).toBe(false);
        expect(nativeInvocations[0]?.presentUserConfirmation).toBeUndefined();
        expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(true);
        expect(nativeInstallCommitCount()).toBe(0);
        await act(async () => {
            if (decision === 'cancel') review.onRequestClose?.();
            else answer(decision === 'approve');
        });
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(hook.getCurrent().pluginActionApproval.approvalId).toBeNull();
        expect(hook.getCurrent().routineOperationSettlement).toMatchObject({ scope: 'installed',
            message: decision === 'approve' ? 'common.done' : 'settingsPlugins.updateCanceled' });
        expect(nativeInstallCommitCount()).toBe(decision === 'approve' ? 1 : 0);
        expect(artifacts.list()).toHaveLength(0);
        expect(actionRequests.filter(request => request.actionId === 'plugins.install')).toHaveLength(decision === 'approve' ? 2 : 1);
        // A review that ends without a yes answers the Machine that holds its prepared change, before the plugin is free again.
        const { pendingChangeId } = (props.preview as { pluginInstall: { pendingReview: { pendingChangeId: string } } }).pluginInstall.pendingReview;
        expect(actionRequests.filter(request => request.actionId === 'plugins.change.decline').map(request => request.envelope))
            .toMatchObject(decision === 'approve' ? [] : [{ target: { kind: 'machine', machineId: 'controller-1' },
                input: { pendingChangeId, machineId: 'controller-1' } }]);
        if (decision === 'approve') {
            const refusal = ActionExecuteFailureSchema.parse(nativeExecutions[0]);
            if (!refusal.details || typeof refusal.details !== 'object' || !('reviewDigest' in refusal.details)) {
                throw new Error('Expected the receiving Machine review digest');
            }
            expect(nativeInvocations[1]?.presentUserConfirmation).toMatchObject({ actionId: 'plugins.install',
                reviewDigest: refusal.details.reviewDigest, target: { kind: 'machine', machineId: 'controller-1' } });
        }
    });

    it('installs directly from the listing and carries consent for that exact Machine and release', async () => {
        const { catalog, artifacts, actionRequests, nativeInstallCommitCount, nativeInvocations, nativeApprovalProofs } =
            await renderRemovalOwner('disable', [], { catalog: true, deferredInstall: true });
        const { Modal } = await import('@/modal');
        const screen = await renderMountedPluginListing(catalog.source.id);
        await vi.waitFor(() => expect(screen.findByTestId('settings.plugins.listing.install')?.props.disabled).toBe(false));
        await act(async () => { screen.pressByTestId('settings.plugins.listing.install'); });
        await vi.waitFor(() => {
            expect(vi.mocked(Modal.show).mock.calls.filter(([config]) =>
                config.chrome?.testID === 'actions.confirmation-review.modal')).toHaveLength(0);
            expect(nativeInstallCommitCount()).toBe(1);
        });
        expect(actionRequests[0]?.envelope.input).toMatchObject({ machineId: 'controller-1', source: {
            kind: 'marketplace', sourceId: catalog.source.id, pluginId: 'example.compute',
            packageName: 'example-compute', version: '1.2.3',
        } });
        await waitForControl(screen, 'settings.plugins.listing.manage');
        expect(nativeInvocations[0]?.presentUserConfirmation).toMatchObject({
            actionId: 'plugins.install', target: { kind: 'machine', machineId: 'controller-1' },
        });
        expect(nativeApprovalProofs).toEqual([expect.objectContaining({
            actionId: 'plugins.install', decidingAccountId: 'account-owner',
            inputDigest: nativeInvocations[0]?.presentUserConfirmation?.inputDigest,
        })]);
        expect(actionRequests.filter(request => request.actionId === 'plugins.install')).toHaveLength(1);
        expect(artifacts.list()).toHaveLength(0);
        expect(boundary.push).not.toHaveBeenCalled();
    });

    it('uses the chooser’s Install press and shows a Machine refusal beside the successful install', async () => {
        const owner = await renderRemovalOwner('disable', [], { catalog: true, deferredInstall: true, secondMachine: true,
            installErrorsByMachine: { 'controller-2': 'plugin_change_daemon_unavailable' } });
        const { Modal } = await import('@/modal');
        const screen = await renderMountedPluginListing(owner.catalog.source.id);
        await vi.waitFor(() => {
            const install = screen.findByTestId('settings.plugins.listing.installOnMachines');
            expect(install).not.toBeNull();
            expect(install?.props.disabled).not.toBe(true);
        });
        await act(async () => { screen.pressByTestId('settings.plugins.listing.installOnMachines'); });
        await waitForControl(screen, 'settings.plugins.installOnMachines.target.controller-2');
        await act(async () => { screen.findByTestId('settings.plugins.installOnMachines.target.controller-2.switch')!
            .props.onValueChange(true); });
        expect(owner.nativeInstallCommitCount()).toBe(0);
        await act(async () => { screen.pressByTestId('settings.plugins.installOnMachines.submit'); });
        await waitForControl(screen, 'settings.plugins.installOnMachines.outcome.controller-1');
        await waitForControl(screen, 'settings.plugins.installOnMachines.outcome.controller-2');
        await waitForControl(screen, 'settings.plugins.installOnMachines.close');
        expect(screen.findByTestId('settings.plugins.installOnMachines.install')).toBeNull();
        expect(vi.mocked(Modal.show).mock.calls.filter(([config]) =>
            config.chrome?.testID === 'actions.confirmation-review.modal')).toHaveLength(0);
        expect(owner.artifacts.list()).toHaveLength(0);
        expect(owner.nativeInstallCommitCount()).toBe(1);
        expect(owner.actionRequests.filter(request => request.actionId === 'plugins.install')).toHaveLength(2);
    });

    it('opens the Machine chooser from the listing while two Machines are online and none is chosen', async () => {
        // Install on Machines picks its Machines in its own sheet, so it must not wait for one chosen Machine.
        const owner = await renderRemovalOwner('disable', [], { catalog: true, deferredInstall: true, noTarget: true });
        const screen = await renderMountedPluginListing(owner.catalog.source.id);
        // Both listing installs render once the catalog entry is read and both Machines are online, whatever their state.
        await waitForControl(screen, 'settings.plugins.listing.install');
        await waitForControl(screen, 'settings.plugins.listing.installOnMachines');
        await flushHookEffects();
        expect(screen.findByTestId('settings.plugins.listing.installOnMachines')?.props.disabled).not.toBe(true);
        await act(async () => { screen.pressByTestId('settings.plugins.listing.installOnMachines'); });
        await waitForControl(screen, 'settings.plugins.installOnMachines.target.controller-1');
        await waitForControl(screen, 'settings.plugins.installOnMachines.target.controller-2');
        expect(owner.actionRequests.filter(request => request.actionId === 'plugins.install')).toHaveLength(0);
    });

    it('reads a row whose Home this device cannot name to one sign-in as unavailable, with nothing to confirm', async () => {
        // The review set keeps the portable identity when no single profile here names that Home (missing, or
        // several sign-ins on it); the row's review must then read as unavailable and never count toward the press.
        await renderRemovalOwner('disable', [], { catalog: true });
        const { ModalProvider } = await import('@/modal');
        const { PluginInstallOnMachinesSheet } = await import('../listing/PluginInstallOnMachines');
        const target = { serverIdentityId: 'srv_not_on_this_device', machineId: 'studio-mac' };
        const label = { machine: 'Studio Mac', server: 'Other Home' };
        function Host() {
            const [review, setReview] = React.useState<import('./usePluginInstallReviewSet').PluginInstallReviewSet | null>(null);
            return React.createElement(PluginInstallOnMachinesSheet, { name: 'Example compute', initialTarget: target,
                candidates: [{ target, displayName: label.machine, serverLabel: label.server, availability: 'online', observation: 'live', observedAt: 1 }],
                review, onClosed: () => {}, onClose: () => {},
                run: async () => { setReview({ pluginId: 'example.compute', rows: [{ kind: 'approval', target, targetLabel: label,
                    artifactId: 'approval-other-home', serverId: target.serverIdentityId }] }); } });
        }
        const screen = await renderSettingsView(React.createElement(ModalProvider, null, React.createElement(Host)));
        await waitForControl(screen, 'settings.plugins.installOnMachines.submit');
        await act(async () => { screen.pressByTestId('settings.plugins.installOnMachines.submit'); });
        await waitForControl(screen, 'settings.plugins.installOnMachines.machine.studio-mac');
        await vi.waitFor(() => expect(textWithin(screen.findByTestId('settings.plugins.installOnMachines.machine.studio-mac')))
            .toContain('actionConfirmations.homeUnavailable'));
        // Nothing here waits on this person: no Install control is offered, only Close.
        expect(screen.findByTestId('settings.plugins.installOnMachines.install')).toBeNull();
        await waitForControl(screen, 'settings.plugins.installOnMachines.close');
        expect(boundary.rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED
            || request.method === RPC_METHODS.APPROVAL_REQUEST_DECIDE)).toEqual([]);
    });

});

function textWithin(node: import('react-test-renderer').ReactTestInstance | null | undefined): string {
    if (!node) return '';
    return node.children.map(child => typeof child === 'string' ? child : textWithin(child)).join(' ');
}

describe('My plugins presented demand and shared Add continuation', () => {
    it('loads the Installed inventory without downloading contribution bodies', async () => {
        await renderRemovalOwner('disable', [], { focused: false });
        const pluginId = 'example.compute';
        const projection = buildDeferredDaemonProjectionSections({
            protocolVersion: 1, projectionDigest: 'a'.repeat(64),
            projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
                installedPackagesById: { [pluginId]: {
                    id: pluginId, displayName: 'Example compute', enabled: true,
                    source: { kind: 'local', locator: '/plugins/example.compute' },
                } },
                actionsById: { [pluginId + '/run']: {
                    id: 'run', pluginId, occurrenceId: 'ex:1', title: 'Run example',
                    scopes: ['global'], surfaces: ['ui'], execution: { target: 'daemon' },
                    dangerLevel: 'safe', available: true,
                } },
            }),
        });
        const rpc = boundary.rpc.getMockImplementation()!;
        const bodies = new Set<string>();
        boundary.rpc.mockImplementation(async request => {
            if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return rpc(request);
            const describe = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(request.payload);
            if (!('sectionRead' in describe) || !describe.sectionRead) return projection.manifest;
            const { sectionRead } = describe;
            bodies.add(sectionRead.digest);
            for (const digest of sectionRead.includeDigests ?? []) bodies.add(digest);
            return projection.read(sectionRead.digest, sectionRead.offset, sectionRead.includeDigests);
        });
        const { PluginSettingsHomeScreen } = await import('../PluginSettingsHomeScreen');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const renderPlugins = (selected?: string) => React.createElement(DestinationInstanceHost, {
            tabId: 'store', ref: { kind: 'plugins', params: selected ? { plugin: selected } : {} },
            pathname: '/plugins', focused: true, visible: true,
            navigation: { push: boundary.push, pushRetainingCurrent: boundary.push, replace: boundary.push,
                back: () => {}, setParams: () => {} },
            children: React.createElement(AppPaneProvider, null, React.createElement(PluginSettingsHomeScreen)),
        });
        const screen = await renderSettingsView(renderPlugins(), { wrapper: CatalogPresentation });
        await waitForControl(screen, 'settings.plugins.page');
        await vi.waitFor(() => expect(bodies.has(projection.manifest.sections.installedPackagesById!)).toBe(true));
        await act(async () => {});
        const actionDigests = Object.entries(projection.manifest.sections)
            .filter(([section]) => section.startsWith('actionsById'))
            .map(([, digest]) => digest);
        expect(actionDigests.length).toBeGreaterThan(0);
        expect(actionDigests.filter(digest => bodies.has(digest))).toHaveLength(0);

        await screen.update(renderPlugins(pluginId));
        await vi.waitFor(() => expect(actionDigests.every(digest => bodies.has(digest))).toBe(true));
    });

    it('keeps no selected Machine distinct from disconnected through the real settings hook', async () => {
        const { hook, scope } = await renderRemovalOwner('disable', [], { noTarget: true });
        await vi.waitFor(() => expect(hook.getCurrent().administrationTargetSelection.state.kind).toBe('unselected'));
        expect(hook.getCurrent().readOnlySnapshotNotice).toMatchObject({ reason: 'noTarget' });
        expect(boundary.rpc.mock.calls).toHaveLength(0);
        await act(async () => {
            replaceMachineAdministrationTargetPreferencesFixture(scope, {
                'plugins.home': { serverIdentityId: scope.serverId, machineId: 'controller-1' },
            });
        });
        await vi.waitFor(() => expect(hook.getCurrent().daemonOperationsAvailable).toBe(true));
        expect(hook.getCurrent().readOnlySnapshotNotice).toBeNull();
    });

    it('renders the Store column without native management acquisition for its badge', async () => {
        const { requests } = await renderRemovalOwner('disable', [], { focused: false });
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { PluginsNavigationColumn } = await import('../PluginsNavigationColumn');
        const screen = await renderSettingsView(React.createElement(DestinationInstanceHost, {
            tabId: 'store', ref: { kind: 'plugins', params: {} }, pathname: '/plugins', focused: true, visible: true,
            navigation: { push: boundary.push, pushRetainingCurrent: boundary.push, replace: boundary.push,
                back: () => {}, setParams: () => {} },
            children: React.createElement(PluginsNavigationColumn),
        }));
        expect(screen.findByTestId('plugins-column')).not.toBeNull();
        await act(async () => { await Promise.resolve(); });
        expect(requests).toEqual([]);
        expect(boundary.rpc.mock.calls).toEqual([]);
    });
    it('keeps an admitted mutation alive on blur and reports an honest unknown without replay', async () => {
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        let issuedSignal: AbortSignal | null | undefined;
        const { hook, actionRequests } = await renderRemovalOwner('disable', [{ kind: 'outcomeUnknown', pluginId: 'example.compute' }], {
            readbackEnabled: false, beforeActionResponse: async signal => { issuedSignal = signal; await pending; },
        });
        try {
            await act(async () => { hook.getCurrent().runInstalledPluginAction('disable', 'example.compute'); });
            await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
            await hook.rerender({ focused: false });
            expect(issuedSignal?.aborted).toBe(false);
        } finally { release(); }
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(hook.getCurrent().routineOperationSettlement).toMatchObject({ outcome: 'unknown', errorCode: 'outcomeUnknown' });
        expect(boundary.alert).toHaveBeenCalledWith('settingsPlugins.pluginChangeOutcomeUnknownTitle',
            expect.stringContaining('settingsPlugins.pluginChangeOutcomeUnknownBody'));
        await hook.rerender({ focused: true });
        await vi.waitFor(() => expect(hook.getCurrent().installedPlugins[0]?.enabled).toBe(false));
        expect(actionRequests).toHaveLength(1);
    });

    it('hands an Agent plugin payload to the same exact listing continuation without installing from the Agent picker', async () => {
        const { actionRequests, catalog, scope, machine } = await renderRemovalOwner('disable', [], { catalog: true });
        const { AgentAddModal } = await import('../../agents/add/agentAddModalConfig');
        const screen = await renderSettingsView(React.createElement(AgentAddModal, { onClose: () => {}, onAddedStay: () => {},
            params: { sourceId: catalog.source.id, onOpenDefinition: () => {}, onOpenAgent: () => {} } }),
        { wrapper: CatalogPresentation });
        await measureAddCollection(screen, 'agents.add');
        await waitForControl(screen, 'agents.add.row.example.compute');
        await act(async () => { screen.pressByTestId('agents.add.row.example.compute'); });
        await waitForControl(screen, 'agents.add:primary');
        await waitForHomeGovernance(() => expect(screen.findByTestId('agents.add:primary')?.props.disabled).toBe(false));
        await act(async () => { screen.pressByTestId('agents.add:primary'); });
        await waitForHomeGovernance(() => expect(boundary.push).toHaveBeenCalledWith(expect.objectContaining({ params: {
            sourceId: catalog.source.id, pluginId: 'example.compute', itemId: 'example.compute', version: '1.2.3',
            machine: JSON.stringify({ serverId: scope.serverId, machineId: machine.id }),
        } })));
        expect(actionRequests).toEqual([]);
    });

    it('withdraws capability, projection and source acquisition while hidden, retaining the exact selection', async () => {
        const { hook } = await renderRemovalOwner('disable', [], { focused: false });
        expect(hook.getCurrent().executionMachineId).toBe('controller-1');
        await act(async () => {});
        expect(boundary.rpc.mock.calls).toHaveLength(0);
        await hook.rerender({ focused: true });
        await vi.waitFor(() => expect(hook.getCurrent().daemonOperationsAvailable).toBe(true));
        expect(boundary.rpc.mock.calls.every(([request]) => request.machineId === 'controller-1')).toBe(true);
        const held = hook.getCurrent().installedPlugins;
        await hook.rerender({ focused: false });
        boundary.rpc.mockClear();
        await act(async () => { hook.getCurrent().refreshPluginTruth(); });
        expect(boundary.rpc.mock.calls).toHaveLength(0);
        expect(hook.getCurrent().installedPlugins).toBe(held);
    });

    it.each(['committed', 'unknown', 'declined'] as const)('My plugins Add preserves the selected native pin through daemon consent (%s)', async outcome => {
        const { actionRequests, catalog, requests, censusReads, nativeInstallCommitCount } = await renderRemovalOwner('disable', [], {
            catalog: true, installOutcomeUnknown: outcome === 'unknown', declineInstall: outcome === 'declined',
        });
        const { ModalProvider } = await import('@/modal');
        const { PluginSettingsHomeScreen } = await import('../PluginSettingsHomeScreen');
        const screen = await renderSettingsView(React.createElement(ModalProvider, null,
            React.createElement(AppPaneProvider, null, React.createElement(PluginSettingsHomeScreen))),
        { wrapper: CatalogPresentation });
        const add = 'settings.plugins.marketplace.installed.empty.add';
        await waitForControl(screen, add);
        await screen.pressByTestIdAsync(add);
        await waitForControl(screen, 'plugins.add:collection');
        await waitForHomeGovernance(() => {
            const sourceSelect = screen.findAll(node => node.props.filter?.testID === 'plugins.add.registries.select')[0];
            const picker = sourceSelect?.props.filter.renderPopoverContent({ close() {}, maxHeight: 400 });
            expect(picker?.props.rootStep.sections[0].options.map((option: { id: string }) => option.id)).toContain(catalog.source.id);
        });
        const sourceSelect = screen.findAll(node => node.props.filter?.testID === 'plugins.add.registries.select')[0]!;
        await act(async () => sourceSelect.props.filter.renderPopoverContent({ close() {}, maxHeight: 400 }).props.onSelect(catalog.source.id));
        await measureAddCollection(screen, 'plugins.add');
        await waitForControl(screen, `plugins.add.row.${catalog.source.id}.example.compute`);
        await act(async () => { screen.pressByTestId(`plugins.add.row.${catalog.source.id}.example.compute`); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('plugins.add:primary')).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.findByTestId('plugins.add:primary')?.props.disabled).toBe(false));
        await act(async () => { screen.pressByTestId('plugins.add:primary'); });
        await waitForHomeGovernance(() => expect(boundary.push).toHaveBeenCalledWith(expect.objectContaining({ params: {
            sourceId: catalog.source.id, pluginId: 'example.compute', itemId: 'example.compute', version: '1.2.3',
        } })));
        const { PluginListingScreen } = await import('../listing/PluginListingScreen');
        await screen.update(React.createElement(AppPaneProvider, null, React.createElement(PluginListingScreen, {
            sourceId: catalog.source.id, pluginId: 'example.compute', itemId: 'example.compute', version: '1.2.3',
        })));
        await waitForHomeGovernance(() => expect(screen.findByTestId('settings.plugins.listing.install')?.props.disabled).toBe(false));
        await act(async () => { screen.pressByTestId('settings.plugins.listing.install'); });
        await waitForHomeGovernance(() => expect(actionRequests).toHaveLength(1));
        if (outcome === 'declined') {
            await waitForHomeGovernance(() => expect(screen.findByTestId('settings.plugins.listing.install')?.props.disabled).toBe(false));
            expect(screen.findByTestId('settings.plugins.listing.manage')).toBeNull();
            expect(boundary.alert).not.toHaveBeenCalled();
            expect(boundary.confirm).not.toHaveBeenCalled();
            expect(requests).toEqual([]);
            expect(censusReads.every(read => read.installed.length === 0)).toBe(true);
            expect(nativeInstallCommitCount()).toBe(0);
            const readsAfterDecline = censusReads.length;
            await act(async () => {});
            expect(actionRequests).toHaveLength(1);
            expect(censusReads).toHaveLength(readsAfterDecline);
            // Only a new deliberate Install intent may request another change.
            await act(async () => { screen.pressByTestId('settings.plugins.listing.install'); });
            await waitForHomeGovernance(() => expect(actionRequests).toHaveLength(2));
        }
        expect(actionRequests[0]).toMatchObject({ actionId: 'plugins.install', envelope: {
            target: { kind: 'machine', machineId: 'controller-1' }, input: { machineId: 'controller-1',
                source: { kind: 'marketplace', sourceId: catalog.source.id, pluginId: 'example.compute',
                    packageName: 'example-compute', version: '1.2.3' } },
        } });
        await waitForControl(screen, 'settings.plugins.listing.manage');
        expect(censusReads.every(read => read.machineId === 'controller-1')).toBe(true);
        expect(censusReads.at(-1)?.installed).toContainEqual(expect.objectContaining({ pluginId: 'example.compute', version: '1.2.3' }));
        expect(nativeInstallCommitCount()).toBe(1);
        expect(actionRequests).toHaveLength(outcome === 'declined' ? 2 : 1);
        if (outcome === 'declined') expect(actionRequests[1]?.envelope.input).toEqual(actionRequests[0]?.envelope.input);
        expect(requests).toEqual([]);
    });
});

async function waitForControl(screen: Awaited<ReturnType<typeof renderSettingsView>>, testID: string) {
    await waitForHomeGovernance(() => expect(screen.findByTestId(testID), `Missing control: ${testID}`).not.toBeNull());
}

async function measureAddCollection(screen: Awaited<ReturnType<typeof renderSettingsView>>, testID: string) {
    const stage = screen.findAll(node => node.props.testID === `${testID}:collection:stage`
        && typeof node.props.onLayout === 'function')[0];
    expect(stage, `Missing measured stage: ${testID}`).toBeDefined();
    await act(async () => stage!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1080, height: 600 } } }));
}

describe('development Settings through the real UI Action wiring', () => {
    it('updates an installed plugin from the current inventory while its contribution projection still loads', async () => {
        const { hook, actionRequests } = await renderRemovalOwner('disable', []);
        const originalRpc = boundary.rpc.getMockImplementation()!;
        let releaseProjection!: () => void;
        const projection = new Promise<void>(resolve => { releaseProjection = resolve; });
        boundary.rpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) await projection;
            return originalRpc(request);
        });
        try {
            await act(async () => { hook.getCurrent().refreshPluginTruth(); });
            await vi.waitFor(() => expect(hook.getCurrent().daemonOperationsAvailable).toBe(false));
            expect(hook.getCurrent().canRefreshInstalledPlugins).toBe(true);
            await act(async () => { await hook.getCurrent().runInstalledPluginAction('update', 'example.compute'); });
            expect(actionRequests).toMatchObject([{ actionId: 'plugins.install',
                envelope: { input: { source: { kind: 'installed', pluginId: 'example.compute' } } } }]);
        } finally { releaseProjection(); }
    });

    it('withholds installed changes, with the notice that says why, when contribution details fail to load', async () => {
        const { hook, actionRequests } = await renderRemovalOwner('disable', []);
        const originalRpc = boundary.rpc.getMockImplementation()!;
        boundary.rpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) throw new Error('projection failed');
            return originalRpc(request);
        });
        await act(async () => { hook.getCurrent().refreshPluginTruth(); });
        await vi.waitFor(() => expect(hook.getCurrent().readOnlySnapshotNotice?.reason).toBe('projectionUnavailable'));
        expect(hook.getCurrent().canRefreshInstalledPlugins).toBe(false);
        await act(async () => { await hook.getCurrent().runInstalledPluginAction('update', 'example.compute'); });
        expect(actionRequests).toEqual([]);
    });

    it('presents a failed install preparation instead of silently re-enabling the action', async () => {
        const { hook, actionRequests } = await renderRemovalOwner('disable', [], { actionError: 'approval_context_unavailable' });
        await act(async () => { hook.getCurrent().runCatalogAction({ method: 'update', pluginId: 'example.compute' }); });
        await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(boundary.alert).toHaveBeenCalledWith('common.error', 'approval_context_unavailable');
        expect(hook.getCurrent().routineOperationSettlement).toMatchObject({ outcome: 'failed', errorCode: 'approval_context_unavailable' });
    });

    it.each(['daemon generation', 'installation', 'reconnect'] as const)('settles an admitted exact install once across %s', async change => {
        let releaseResponse!: () => void;
        const response = new Promise<void>(resolve => { releaseResponse = resolve; });
        let actionSignal: AbortSignal | null | undefined;
        const { hook, actionRequests, publishMachine, catalog, nativeInstallCommitCount } = await renderRemovalOwner('disable', [], {
            catalog: true, browse: true,
            beforeActionResponse: async signal => { actionSignal = signal; await response; },
        });
        await act(async () => hook.getCurrent().openDiscoverListing({
            sourceId: catalog.source.id, pluginId: 'example.compute', itemId: 'example.compute', version: '1.2.3',
        }));
        await vi.waitFor(() => expect(hook.getCurrent().discoverEntries.some(entry => entry.sourceId === catalog.source.id)).toBe(true));
        try {
            await act(async () => { hook.getCurrent().runCatalogAction({ method: 'install', pluginId: 'example.compute', sourceId: catalog.source.id }); });
            await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
            if (change === 'reconnect') {
                await act(async () => { publishMachine({ active: false }); });
                await vi.waitFor(() => expect(hook.getCurrent().daemonOperationsAvailable).toBe(false));
                expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(true);
                await act(async () => { publishMachine({ active: true }); });
            } else await act(async () => { publishMachine(change === 'installation'
                ? { installationId: 'installation-next' } : { daemonStateVersion: 2 }); });
            expect(actionSignal?.aborted).toBe(false);
            expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(true);
            expect(boundary.alert).not.toHaveBeenCalled();
            expect(hook.getCurrent().routineOperationSettlement).toBeNull();
        } finally { releaseResponse(); }
        await vi.waitFor(() => expect(hook.getCurrent().routineOperationSettlement?.message).toBe('common.done'));
        expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false);
        expect(actionRequests).toHaveLength(1);
        expect(nativeInstallCommitCount()).toBe(1);
        await vi.waitFor(() => expect(hook.getCurrent().installedPlugins[0]?.version).toBe('1.2.3'));
        expect(actionRequests[0]?.envelope.input).toMatchObject({ machineId: 'controller-1',
            source: { sourceId: catalog.source.id, pluginId: 'example.compute', version: '1.2.3' } });
    });

    it.each(['account', 'unmount'] as const)('withdraws admitted install feedback on %s retirement', async retirement => {
        let releaseResponse!: () => void;
        const response = new Promise<void>(resolve => { releaseResponse = resolve; });
        const { hook, actionRequests, storage, scope } = await renderRemovalOwner('disable', [], {
            beforeActionResponse: async () => { await response; },
        });
        try {
            await act(async () => { hook.getCurrent().runCatalogAction({ method: 'update', pluginId: 'example.compute' }); });
            await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
            if (retirement === 'unmount') await hook.unmount();
            else await act(async () => { storage.getState().activateProfileScope({ ...scope, accountId: 'account-next' }); });
        } finally { await act(async () => { releaseResponse(); }); }
        expect(boundary.alert).not.toHaveBeenCalled();
        expect(hook.getCurrent().routineOperationSettlement).toBeNull();
        expect(actionRequests).toHaveLength(1);
    });

    it('keeps an issued install pending across a projection refresh on the same daemon', async () => {
        let releaseResponse!: () => void;
        const response = new Promise<void>(resolve => { releaseResponse = resolve; });
        let actionSignal: AbortSignal | null | undefined;
        const { hook, actionRequests } = await renderRemovalOwner('disable', [], {
            beforeActionResponse: async signal => { actionSignal = signal; await response; },
        });
        try {
            await act(async () => { hook.getCurrent().runCatalogAction({ method: 'update', pluginId: 'example.compute' }); });
            await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
            expect(actionSignal?.aborted).toBe(false);
            const originalRpc = boundary.rpc.getMockImplementation()!;
            let releaseProjection!: () => void;
            const projection = new Promise<void>(resolve => { releaseProjection = resolve; });
            boundary.rpc.mockImplementation(async request => {
                if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) await projection;
                return originalRpc(request);
            });
            try {
                await act(async () => { hook.getCurrent().refreshPluginTruth(); });
                await vi.waitFor(() => expect(hook.getCurrent().daemonOperationsAvailable).toBe(false));
                expect(actionSignal?.aborted).toBe(false);
                expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(true);
            } finally { releaseProjection(); }
        } finally { releaseResponse(); }
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(actionRequests).toHaveLength(1);
    });

    it.each(['approval_rejected', 'machine_unavailable'])('retains the installed revision and trust when native update returns %s', async actionError => {
        const { hook, actionRequests } = await renderRemovalOwner('disable', [], { actionError });
        const before = structuredClone(hook.getCurrent().installedPlugins);
        expect(before).toMatchObject([{ pluginId: 'example.compute', version: '1.0.0',
            source: { kind: 'localPath', trustPolicy: 'trusted' } }]);
        await act(async () => { hook.getCurrent().runCatalogAction({ method: 'update', pluginId: 'example.compute' }); });
        await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(hook.getCurrent().installedPlugins).toEqual(before);
        if (actionError === 'approval_rejected') {
            expect(hook.getCurrent().routineOperationSettlement).toMatchObject({ outcome: 'withdrawn' });
        } else {
            expect(boundary.alert).toHaveBeenCalledWith('common.error', 'machine_unavailable');
        }
    });

    it('updates the selected installed channel without reconstructing its distribution in the UI', async () => {
        const { hook, requests, actionRequests } = await renderRemovalOwner('disable', []);
        await act(async () => { hook.getCurrent().runCatalogAction({ method: 'update', pluginId: 'example.compute' }); });
        await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
        expect(actionRequests[0]).toMatchObject({ actionId: 'plugins.install', envelope: {
            target: { kind: 'machine', machineId: 'controller-1' },
            input: { machineId: 'controller-1', source: { kind: 'installed', pluginId: 'example.compute' } },
        } });
        expect(requests).toEqual([]);
    });
    it('presents the daemon development install review and applies nothing when canceled', async () => {
        const sourceRootPath = '/plugins/example.compute';
        const { hook, nativeInstallCommitCount, actionRequests } = await renderRemovalOwner('disable', [], {
            development: true, developmentRoot: sourceRootPath, deferredInstall: true,
        });
        const { Modal } = await import('@/modal');
        await act(async () => { hook.getCurrent().runDevelopmentSourceInstall(sourceRootPath); });
        await vi.waitFor(() => expect(vi.mocked(Modal.show).mock.calls).toHaveLength(1));
        const review = vi.mocked(Modal.show).mock.calls[0]![0].props as {
            actionArgs: unknown; preview: unknown; onAnswer(confirmed: boolean): void;
        };
        expect(review.actionArgs).toEqual({ machineId: 'controller-1', path: sourceRootPath, dev: true });
        expect(review.preview).toMatchObject({ pluginInstall: { pendingReview: { review: {
            requiredHostAccess: [{ capability: 'storage.account', normalizedScope: { enabled: true } }],
        } } } });
        expect(nativeInstallCommitCount()).toBe(0);
        expect(hook.getCurrent().isPluginActionInFlight(sourceRootPath)).toBe(true);
        expect(boundary.alert).not.toHaveBeenCalled();
        await act(async () => { review.onAnswer(false); });
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight(sourceRootPath)).toBe(false));
        expect(nativeInstallCommitCount()).toBe(0);
        expect(actionRequests.filter(request => request.actionId === 'plugins.install')).toHaveLength(1);
        expect(hook.getCurrent().routineOperationSettlement).toBeNull();
        expect(boundary.alert).not.toHaveBeenCalled();
    });

    it.each(['/plugins/example.compute', '/plugins/example.compute.mjs'])('submits, tests, packs, and unregisters %s only on the selected machine through Actions', async (sourceRootPath) => {
        const { hook, requests, actionRequests } = await renderRemovalOwner('disable', [], {
            development: true, developmentRoot: sourceRootPath,
        });
        await act(async () => { hook.getCurrent().runDevelopmentSourceInstall(sourceRootPath); });
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight(sourceRootPath)).toBe(false));
        for (const action of ['test', 'pack', 'unregister'] as const) {
            // A development source is addressed by its root, so a source that never loaded stays actionable.
            await act(async () => { hook.getCurrent().runDevelopmentAction(action, sourceRootPath); });
            await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight(sourceRootPath)).toBe(false));
        }
        expect(actionRequests.map(({ actionId, envelope }) => ({ actionId, target: envelope.target, input: envelope.input }))).toEqual([
            { actionId: 'plugins.install', target: { kind: 'machine', machineId: 'controller-1' }, input: { machineId: 'controller-1', path: sourceRootPath, dev: true } },
            { actionId: 'plugins.dev.test', target: { kind: 'machine', machineId: 'controller-1' }, input: { projectRoot: sourceRootPath } },
            { actionId: 'plugins.pack', target: { kind: 'machine', machineId: 'controller-1' }, input: { locator: sourceRootPath } },
            { actionId: 'plugins.dev.unregister', target: { kind: 'machine', machineId: 'controller-1' }, input: { projectRoot: sourceRootPath } },
        ]);
        expect(requests).toEqual([]);
        await vi.waitFor(() => expect(hook.getCurrent().routineOperationSettlement?.message).toBe('common.done'));
    });

    it('settles a failed development Action without publishing success', async () => {
        const { hook, actionRequests, requests } = await renderRemovalOwner('disable', [], {
            development: true, actionFailure: true,
        });
        await vi.waitFor(() => expect(hook.getCurrent().developmentPlugins).toHaveLength(1));
        // The row acts on the source root reported by this scenario's daemon census.
        const sourceRootPath = hook.getCurrent().developmentPlugins[0]!.sourceRootPath;
        await act(async () => { hook.getCurrent().runDevelopmentAction('test', sourceRootPath); });
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight(sourceRootPath)).toBe(false));
        expect(actionRequests.map(request => request.actionId)).toEqual(['plugins.dev.test']);
        expect(requests).toEqual([]);
        expect(hook.getCurrent().routineOperationSettlement).toBeNull();
        expect(boundary.alert).toHaveBeenCalledWith('common.error', 'Plugin tests failed');
    });
});

const committed = { kind: 'committed', pluginId: 'example.compute', desiredGeneration: null, appliedGeneration: null, pendingSurfaces: [] };

describe('local plugin removal at the actual settings hook and machine RPC boundary', () => {
    it('updates the first Account switch change from Account push while the Machine catalog retains its initial snapshot', async () => {
        const { hook, publishAccountEnabled, intentWrites, requests } = await renderRemovalOwner('disable', [committed], {
            bundled: true, bundledAccountEnabled: true,
        });
        expect(hook.getCurrent().installedPlugins[0]).toMatchObject({ accountEnabled: true, machineEnabled: true });
        const initialCatalogReads = requests.length;
        await act(async () => { publishAccountEnabled(false); });
        await vi.waitFor(() => expect(hook.getCurrent().installedPlugins[0])
            .toMatchObject({ accountEnabled: false, machineEnabled: true }));
        expect(requests).toHaveLength(initialCatalogReads);
        await act(async () => { hook.getCurrent().runInstalledPluginAction('enable', 'example.compute', 'account'); });
        await vi.waitFor(() => expect(intentWrites).toMatchObject([{ pluginId: 'example.compute', enabled: true }]));
    });

    // This Home can't list its computers' plugins (404): the Account's own switch doesn't depend on that list.
    it('turns a plugin on for the Account at its Home, without asking the computer', async () => {
        const { hook, requests, actionRequests, intentWrites } = await renderRemovalOwner('disable', [committed], { bundled: true });
        await act(async () => { hook.getCurrent().runInstalledPluginAction('enable', 'example.compute', 'account'); });
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(boundary.alert.mock.calls).toEqual([]);
        expect(intentWrites).toMatchObject([{ pluginId: 'example.compute', enabled: true, desiredVersion: null, offlineUiHosting: 'disabled' }]);
        expect(actionRequests).toEqual([]);
        expect(requests).toEqual([]);
        expect(boundary.confirm).not.toHaveBeenCalled();
    });

    it.each(['account', 'machine'] as const)('dispatches bundled %s disablement through its semantic Action', async scope => {
        const { hook, requests, actionRequests } = await renderRemovalOwner('disable', [committed], { bundled: true, bundledAccountEnabled: true });
        const action = 'disable';
        await act(async () => { hook.getCurrent().runInstalledPluginAction(action, 'example.compute', scope); });
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(actionRequests.map(request => ({ actionId: request.actionId, input: request.envelope.input }))).toEqual([
            { actionId: `plugins.${action}`, input: { pluginId: 'example.compute', machineId: 'controller-1', scope } },
        ]);
        expect(requests).toEqual([]);
        expect(boundary.confirm).not.toHaveBeenCalled();
    });

    it('dispatches disable through the semantic Action with no default confirmation', async () => {
        const { hook, requests, actionRequests } = await renderRemovalOwner('disable', [committed]);
        await act(async () => { hook.getCurrent().runInstalledPluginAction('disable', 'example.compute'); });
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(actionRequests.map(request => ({ actionId: request.actionId, target: request.envelope.target, input: request.envelope.input }))).toEqual([
            { actionId: 'plugins.disable', target: { kind: 'machine', machineId: 'controller-1' }, input: { pluginId: 'example.compute', machineId: 'controller-1' } },
        ]);
        expect(requests).toEqual([]);
        expect(boundary.confirm).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(hook.getCurrent().routineOperationSettlement?.message).toBe('common.done'));
    });

    it.each(['disable', 'uninstall'] as const)('reviews exact native responsibility and a renewed census before %s can commit', async method => {
        const first = createManagedResourceDependencyFixture();
        const renewed = createManagedResourceDependencyFixture(8);
        const { hook, requests, actionRequests } = await renderRemovalOwner(method, [
            { kind: 'managedResourcesReviewRequired', pluginId: 'example.compute', resources: [first] },
            { kind: 'managedResourcesReviewRequired', pluginId: 'example.compute', resources: [renewed] }, committed,
        ]);
        await act(async () => { hook.getCurrent().runCatalogAction({ method, pluginId: 'example.compute' }); });
        await vi.waitFor(() => expect(actionRequests.length, JSON.stringify({ alerts: boundary.alert.mock.calls })).toBeGreaterThan(0));
        await vi.waitFor(() => expect(boundary.confirm).toHaveBeenCalledTimes(2));
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(boundary.confirm, JSON.stringify({ requests, alerts: boundary.alert.mock.calls })).toHaveBeenCalledTimes(2);
        expect(boundary.confirm.mock.calls[0]?.[2]?.messageParagraphs?.map(paragraph => paragraph.text).join('\n')).toContain('native-1');
        const disposition = (resource: typeof first) => ({
            managedId: resource.managedId, expectedIntentRevision: resource.intentRevision,
            expectedAllocation: resource.allocation, expectedResource: resource.resource,
            expectedNativeOperationRef: resource.nativeOperationRef, expectedRecovery: resource.recovery, responsibility: 'manual',
        });
        expect(actionRequests.map(request => ({ actionId: request.actionId, input: request.envelope.input }))).toEqual([
            { actionId: `plugins.${method}`, input: { machineId: 'controller-1', pluginId: 'example.compute' } },
            { actionId: `plugins.${method}`, input: { machineId: 'controller-1', pluginId: 'example.compute', managedResourceDispositions: [disposition(first)] } },
            { actionId: `plugins.${method}`, input: { machineId: 'controller-1', pluginId: 'example.compute', managedResourceDispositions: [disposition(renewed)] } },
        ]);
        expect(actionRequests.every(request => request.envelope.target?.kind === 'machine' && request.envelope.target.machineId === 'controller-1')).toBe(true);
        expect(requests).toEqual([]);
        await vi.waitFor(() => expect(hook.getCurrent().routineOperationSettlement?.message).toBe('common.done'));
    });

    it.each(['cancel', 'account'] as const)('does not retry or report success after consent retires (%s)', async retirement => {
        const { hook, requests, actionRequests, storage, scope } = await renderRemovalOwner('disable', [
            { kind: 'managedResourcesReviewRequired', pluginId: 'example.compute', resources: [createManagedResourceDependencyFixture()] }, committed,
        ]);
        boundary.confirm.mockImplementation(async () => {
            if (retirement === 'account') storage.getState().activateProfileScope({ ...scope, accountId: 'account-next' });
            return retirement !== 'cancel';
        });
        await act(async () => { hook.getCurrent().runCatalogAction({ method: 'disable', pluginId: 'example.compute' }); });
        await vi.waitFor(() => expect(actionRequests.length, JSON.stringify({ alerts: boundary.alert.mock.calls })).toBeGreaterThan(0));
        await vi.waitFor(() => expect(boundary.confirm).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(boundary.confirm, JSON.stringify({ requests, alerts: boundary.alert.mock.calls })).toHaveBeenCalledTimes(1);
        expect(actionRequests).toHaveLength(1);
        expect(requests).toEqual([]);
        expect(hook.getCurrent().routineOperationSettlement).toBeNull();
    });

    it.each([
        { kind: 'dataRemovalPartial', pluginId: 'example.compute', completed: ['uninstall'], pending: ['secrets'], causeCode: 'unavailable' },
        { kind: 'failed', code: 'invalid_disposition' },
        { kind: 'outcomeUnknown', pluginId: 'example.compute' },
        { kind: 'managedResourcesReviewRequired', pluginId: 'wrong-plugin', resources: [createManagedResourceDependencyFixture()] },
        { kind: 'managedResourcesReviewRequired', pluginId: 'example.compute', resources: [createManagedResourceDependencyFixture()], unknownRecovery: true },
        { kind: 'managedResourcesReviewRequired', pluginId: 'example.compute', resources: [{ ...createManagedResourceDependencyFixture(), intentRevision: 'unreadable' }] },
    ])('does not report disable success for an uncommitted or mismatched daemon result ($kind)', async change => {
        const { hook, requests, actionRequests } = await renderRemovalOwner('disable', [change]);
        await act(async () => { hook.getCurrent().runCatalogAction({ method: 'disable', pluginId: 'example.compute' }); });
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(actionRequests).toHaveLength(1);
        expect(requests).toEqual([]);
        expect(boundary.confirm).not.toHaveBeenCalled();
        expect(hook.getCurrent().routineOperationSettlement?.message).not.toBe('common.done');
    });

    it.each([
        { detail: 'named field', change: { kind: 'failed', code: 'PLUGIN_SETTINGS_DEFAULT_INVALID',
            message: 'Plugin example.compute Settings group "general" field "enabled" declares a default that is not a boolean.' },
            expected: 'Plugin example.compute Settings group "general" field "enabled" declares a default that is not a boolean.' },
        { detail: 'generic refusal', change: { kind: 'failed', code: 'plugin_change_failed' },
            expected: 'settingsPlugins.marketplaceChangeDecisionFailed' },
    ])('tells the author why a change was refused without inventing a daemon reason ($detail)', async ({ change, expected }) => {
        const { hook } = await renderRemovalOwner('disable', [change]);
        await act(async () => { hook.getCurrent().runCatalogAction({ method: 'disable', pluginId: 'example.compute' }); });
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(boundary.alert).toHaveBeenCalledWith('common.error', expect.stringContaining(expected));
        expect(hook.getCurrent().routineOperationSettlement?.message).not.toBe('common.done');
    });

    it('refreshes unknown disable inventory without promoting readback to a confirmed outcome or replaying', async () => {
        const { hook, requests, actionRequests } = await renderRemovalOwner('disable', [
            { kind: 'outcomeUnknown', pluginId: 'example.compute' },
        ], { readbackEnabled: false });
        await act(async () => { hook.getCurrent().runCatalogAction({ method: 'disable', pluginId: 'example.compute' }); });
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(actionRequests).toHaveLength(1);
        expect(requests).toEqual([]);
        expect(boundary.confirm).not.toHaveBeenCalled();
        expect(boundary.alert).toHaveBeenCalledWith('settingsPlugins.pluginChangeOutcomeUnknownTitle',
            expect.stringContaining('settingsPlugins.pluginChangeOutcomeUnknownBody'));
        expect(hook.getCurrent().routineOperationSettlement).toMatchObject({ outcome: 'unknown', errorCode: 'outcomeUnknown' });
        await vi.waitFor(() => expect(hook.getCurrent().installedPlugins.find(entry => entry.pluginId === 'example.compute')?.enabled).toBe(false));
    });

    it('preserves the daemon confirmed disabled no-op without a native responsibility review', async () => {
        const { hook, requests, actionRequests } = await renderRemovalOwner('disable', [undefined], { initiallyEnabled: false });
        await act(async () => { hook.getCurrent().runCatalogAction({ method: 'disable', pluginId: 'example.compute' }); });
        await vi.waitFor(() => expect(hook.getCurrent().isPluginActionInFlight('example.compute')).toBe(false));
        expect(actionRequests).toHaveLength(1);
        expect(requests).toEqual([]);
        expect(boundary.confirm).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(hook.getCurrent().routineOperationSettlement?.message).toBe('common.done'));
    });
});

it('keeps the Git source in Settings through a refused install and closes after the retry queues its approval', async () => {
    const locator = 'https://github.com/acme/example-compute';
    let rejectInstall!: () => void;
    const firstInstall = new Promise<ActionExecuteResult>(resolve => {
        rejectInstall = () => resolve({ ok: false, errorCode: 'machine_unreachable', error: 'Machine is offline' });
    });
    let installAttempts = 0;
    const { actionRequests } = await renderRemovalOwner('disable', [], { gitActionResult: async actionId => {
        if (actionId === 'plugins.git.preview') return { ok: true, result: {
            ok: true, source: { locator }, resolvedCommit: 'a'.repeat(40),
            release: { kind: 'stableRelease', tag: 'v1.2.3' },
            summary: { sourceId: 'git-preview', kind: 'plugin', itemId: 'example.compute', title: 'Example compute' },
        } };
        return ++installAttempts === 1 ? firstInstall : { ok: true, result: {
            kind: 'approval_request_created', actionId: 'plugins.install', artifactId: 'git-install-approval',
        } };
    } });
    const { ModalProvider } = await import('@/modal');
    const { PluginSettingsHomeScreen } = await import('../PluginSettingsHomeScreen');
    const screen = await renderSettingsView(React.createElement(ModalProvider, null,
        React.createElement(AppPaneProvider, null, React.createElement(PluginSettingsHomeScreen))),
    { wrapper: CatalogPresentation });
    try {
        await screen.pressByTestIdAsync('settings.plugins.add');
        await waitForControl(screen, 'plugins.add:collection');
        const gitTab = screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.endsWith(':mode:git'))[0]!;
        await screen.pressByTestIdAsync(gitTab.props.testID);
        await waitForControl(screen, 'plugins.add.git.url');
        await act(async () => { screen.changeTextByTestId('plugins.add.git.url', locator); });
        await screen.pressByTestIdAsync('plugins.add.git.preview');
        await vi.waitFor(() => expect(screen.findByTestId('plugins.add.git.review')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('plugins.add.git.review');
        await vi.waitFor(() => expect(installAttempts).toBe(1));
        expect(screen.findByTestId('plugins.add.git.url')?.props.value).toBe(locator);
        await act(async () => { rejectInstall(); });
        await vi.waitFor(() => expect(boundary.alert).toHaveBeenCalledWith('common.error', 'errors.daemonUnavailableBody'));
        expect(screen.findByTestId('plugins.add.git.url')?.props.value).toBe(locator);
        await screen.pressByTestIdAsync('plugins.add.git.review');
        await vi.waitFor(() => expect(screen.findByTestId('plugins.add.git.url')).toBeNull());
        expect(actionRequests.filter(request => request.actionId === 'plugins.install').map(request => request.envelope.input))
            .toEqual(Array(2).fill({ machineId: 'controller-1', source: { kind: 'git', locator } }));
    } finally {
        rejectInstall();
        await screen.unmount();
    }
});

it.each(['before Preview', 'after Preview', 'to a replacement after Preview'] as const)('recovers mounted Add from Git when the Machine changes %s', async (change) => {
    const locator = 'https://github.com/acme/example-compute';
    const replaced = change === 'to a replacement after Preview';
    const expectedTarget = replaced ? 'controller-2' : 'controller-1';
    const { hook, actionRequests, publishMachine } = await renderRemovalOwner('disable', [], {
        secondMachine: replaced,
        gitActionResult: async (actionId) => actionId === 'plugins.git.preview' ? { ok: true, result: {
            ok: true, source: { locator }, resolvedCommit: 'a'.repeat(40),
            release: { kind: 'stableRelease', tag: 'v1.2.3' },
            summary: { sourceId: 'git-preview', kind: 'plugin', itemId: 'example.compute', title: 'Example compute' },
        } } : { ok: true, result: {
            kind: 'approval_request_created', actionId: 'plugins.install', artifactId: 'git-install-approval',
        } },
    });
    const { ModalProvider } = await import('@/modal');
    const { PluginSettingsHomeScreen } = await import('../PluginSettingsHomeScreen');
    const screen = await renderSettingsView(React.createElement(ModalProvider, null,
        React.createElement(AppPaneProvider, null, React.createElement(PluginSettingsHomeScreen))),
    { wrapper: CatalogPresentation });
    const gitRequests = () => actionRequests.filter(({ actionId }) => actionId === 'plugins.git.preview' || actionId === 'plugins.install');
    try {
        await screen.pressByTestIdAsync('settings.plugins.add');
        await waitForControl(screen, 'plugins.add:collection');
        const gitTab = screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.endsWith(':mode:git'))[0]!;
        await screen.pressByTestIdAsync(gitTab.props.testID);
        await waitForControl(screen, 'plugins.add.git.url');
        await act(async () => { screen.changeTextByTestId('plugins.add.git.url', locator); });
        if (change !== 'before Preview') {
            await screen.pressByTestIdAsync('plugins.add.git.preview');
            await vi.waitFor(() => expect(screen.findByTestId('plugins.add.git.review')?.props.disabled).toBe(false));
        }

        await act(async () => { publishMachine({ active: false, ...(replaced ? { replacedByMachineId: expectedTarget } : {}) }); });
        await vi.waitFor(() => expect(hook.getCurrent().executionMachineId).toBeNull());
        if (change === 'before Preview') {
            await screen.pressByTestIdAsync('plugins.add.git.preview');
            await waitForControl(screen, 'plugins.add.git.previewFailed-action');
        }
        if (replaced) {
            await vi.waitFor(() => expect(hook.getCurrent().administrationTargetSelection.state.kind).toBe('replaced'));
        } else {
            await act(async () => { publishMachine({ active: true, daemonStateVersion: 2 }); });
            await vi.waitFor(() => expect(hook.getCurrent().executionMachineId).toBe('controller-1'));
        }

        if (change !== 'before Preview') {
            await screen.pressByTestIdAsync('plugins.add.git.review');
        }
        const earlierPreviews = change === 'before Preview' ? 0 : 1;
        expect(gitRequests().map(({ actionId }) => actionId)).toEqual(Array(earlierPreviews).fill('plugins.git.preview'));
        expect(screen.findByTestId('plugins.add.git.url')?.props.value).toBe(locator);
        if (replaced) {
            await waitForControl(screen, 'plugins.add.git.previewFailed');
            expect(screen.findByTestId('plugins.add.git.machine.chip'), 'replacement picker in the retained Git draft').not.toBeNull();
            await screen.pressByTestIdAsync('plugins.add.git.machine.chip');
            await waitForControl(screen, 'plugins.add.git.machine.picker-option:controller-2');
            await screen.pressByTestIdAsync('plugins.add.git.machine.picker-option:controller-2');
            await vi.waitFor(() => expect(hook.getCurrent().executionMachineId).toBe(expectedTarget));
            expect(screen.findByTestId('plugins.add.git.url')?.props.value).toBe(locator);
        }
        expect(screen.findByTestId('plugins.add.git.previewFailed-action')).not.toBeNull();
        await screen.pressByTestIdAsync('plugins.add.git.previewFailed-action');
        await vi.waitFor(() => expect(gitRequests().map(({ envelope }) => envelope.input)).toEqual([
            ...Array(earlierPreviews).fill({ machineId: 'controller-1', source: { locator } }),
            { machineId: expectedTarget, source: { locator } },
        ]));
        await vi.waitFor(() => expect(screen.findByTestId('plugins.add.git.review')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('plugins.add.git.review');
        await vi.waitFor(() => expect(screen.findByTestId('plugins.add.git.url')).toBeNull());
        expect(gitRequests().at(-1)).toMatchObject({ actionId: 'plugins.install', envelope: {
            input: { machineId: expectedTarget, source: { kind: 'git', locator } },
        } });
    } finally { await screen.unmount(); }
});

it.each(['unselected', 'offline'] as const)('chooses a Machine and retries the same Git draft when the target is %s', async target => {
    const source = { locator: 'https://github.com/acme/example-compute', subdirectory: 'plugins/compute' };
    const { hook, publishMachine, actionRequests } = await renderRemovalOwner('disable', [], {
        noTarget: target === 'unselected',
        secondMachine: true,
        gitActionResult: async () => ({ ok: true, result: {
            ok: true, source, resolvedCommit: 'a'.repeat(40),
            release: { kind: 'stableRelease', tag: 'v1.2.3' },
            summary: { sourceId: 'git-preview', kind: 'plugin', itemId: 'example.compute', title: 'Example compute' },
        } }),
    });
    const { ModalProvider } = await import('@/modal');
    const { PluginSettingsHomeScreen } = await import('../PluginSettingsHomeScreen');
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const screen = await renderSettingsView(React.createElement(ModalProvider, null,
        React.createElement(AppPaneProvider, null, React.createElement(PluginSettingsHomeScreen))),
    { wrapper: CatalogPresentation });
    const expectDraft = () => {
        expect(screen.findByTestId('plugins.add.git.url')?.props.value).toBe(source.locator);
        expect(screen.findByTestId('plugins.add.git.subdirectory')?.props.value).toBe(source.subdirectory);
    };
    const failure = () => screen.findAllByType(SurfaceStateCard).find(card => card.props.testID === 'plugins.add.git.previewFailed');
    try {
        await screen.pressByTestIdAsync('settings.plugins.add');
        await waitForControl(screen, 'plugins.add:collection');
        const gitTab = screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.endsWith(':mode:git'))[0]!;
        await screen.pressByTestIdAsync(gitTab.props.testID);
        await waitForControl(screen, 'plugins.add.git.url');
        await act(async () => {
            screen.changeTextByTestId('plugins.add.git.url', source.locator);
            screen.changeTextByTestId('plugins.add.git.subdirectory', source.subdirectory);
            if (target === 'offline') publishMachine({ active: false });
        });
        await vi.waitFor(() => expect(hook.getCurrent().executionMachineId).toBeNull());
        await screen.pressByTestIdAsync('plugins.add.git.preview');
        await waitForControl(screen, 'plugins.add.git.previewFailed');
        const failureTitle = failure()?.props.title;
        expect(failureTitle).toBeTruthy();
        expect(actionRequests.filter(request => request.actionId === 'plugins.git.preview')).toEqual([]);

        expect(screen.findByTestId('plugins.add.git.machine.chip')).not.toBeNull();
        await screen.pressByTestIdAsync('plugins.add.git.machine.chip');
        await waitForControl(screen, 'plugins.add.git.machine.picker-option:controller-2');
        await screen.pressByTestIdAsync('plugins.add.git.machine.picker-option:controller-2');
        await vi.waitFor(() => expect(hook.getCurrent().executionMachineId).toBe('controller-2'));
        expectDraft();
        expect(failure()?.props.title).toBe(failureTitle);
        await screen.pressByTestIdAsync('plugins.add.git.previewFailed-action');
        await vi.waitFor(() => expect(screen.findByTestId('plugins.add.git.review')?.props.disabled).toBe(false));
        expectDraft();
        expect(actionRequests.filter(request => request.actionId === 'plugins.git.preview').map(request => request.envelope.input))
            .toEqual([{ machineId: 'controller-2', source }]);
    } finally { await screen.unmount(); }
});

describe('Add from Git preview refusal through the Machine Action boundary', () => {
    async function openPreview(options: Parameters<typeof renderRemovalOwner>[2]) {
        const { hook, actionRequests } = await renderRemovalOwner('disable', [], options);
        const { PluginAddModal } = await import('../add/openPluginAddModal');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        // The dialog consumes the real settings owner's preview, whose Action answer comes from the network boundary.
        const screen = await renderSettingsView(React.createElement(CorePluginUiPresentationScope, null,
            React.createElement(PluginAddModal, { onClose: () => {}, params: {
                onPreviewGit: source => hook.getCurrent().previewGitSource(source),
            } })), { wrapper: CatalogPresentation });
        const gitTab = screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.endsWith(':mode:git'))[0];
        await screen.pressByTestIdAsync(gitTab!.props.testID);
        await vi.waitFor(() => expect(screen.findByTestId('plugins.add.git.url')).not.toBeNull());
        await act(async () => { screen.changeTextByTestId('plugins.add.git.url', 'https://github.com/acme/not-a-plugin'); });
        await screen.pressByTestIdAsync('plugins.add.git.preview');
        await vi.waitFor(() => expect(screen.findByTestId('plugins.add.git.previewFailed')).not.toBeNull());
        return { screen, actionRequests };
    }
    async function previewInDialog(actionError: string) {
        const { screen, actionRequests } = await openPreview({ actionError });
        expect(actionRequests.map(request => request.actionId)).toEqual(['plugins.git.preview']);
        return screen;
    }

    it('says why Preview cannot run with no Machine to read on, through the registry owner, and keeps Retry', async () => {
        const { screen, actionRequests } = await openPreview({ noTarget: true });
        const failure = screen.findAll(node => node.props.testID === 'plugins.add.git.previewFailed' && node.props.kind !== undefined)[0];
        // A missing Machine is the registry owner's needs_machine state, never a bare "Unavailable".
        expect(failure?.props.title).toBe('promptLibrary.registriesStatus.needsMachine');
        expect(failure?.props.action).toMatchObject({ label: 'common.retry' });
        expect(actionRequests).toEqual([]);
        await screen.unmount();
    });

    it('says an address that is not a readable plugin needs fixing, with no Retry that cannot succeed', async () => {
        const screen = await previewInDialog('invalid_source');
        const failure = screen.findAll(node => node.props.testID === 'plugins.add.git.previewFailed' && node.props.kind !== undefined)[0];
        expect(failure?.props.title).toBe('settingsPlugins.gitInstall.notAPlugin');
        expect(failure?.props.action).toBeUndefined();
        // The address stays in place to fix.
        expect(screen.findByTestId('plugins.add.git.url')?.props.value).toBe('https://github.com/acme/not-a-plugin');
        await screen.unmount();
    });

    it('offers Retry only where the registry owner says the same address can succeed later', async () => {
        const failureOf = (screen: Awaited<ReturnType<typeof previewInDialog>>) => screen.findAll(node =>
            node.props.testID === 'plugins.add.git.previewFailed' && node.props.kind !== undefined)[0];
        // A source that waits (a limit) can clear: Retry.
        const limited = await previewInDialog('rate_limited');
        expect(failureOf(limited)?.props.action).toMatchObject({ label: 'common.retry' });
        expect(failureOf(limited)?.props.title).not.toBe('rate_limited');
        await limited.unmount();
        // Unreachable, or a newer format this Happier cannot read: plain words, no Retry; Preview stays beside the field.
        for (const code of ['unreachable', 'newer_format']) {
            const screen = await previewInDialog(code);
            expect(failureOf(screen)?.props.action).toBeUndefined();
            await screen.unmount();
        }
        const unreachable = await previewInDialog('unreachable');
        expect(failureOf(unreachable)?.props.title).toBe('settingsPlugins.gitInstall.unreachable');
        await unreachable.unmount();
    });
});

describe("a plugin's page opened from another computer than the saved one", () => {
    const uninstalled = { kind: 'uninstalled', pluginId: 'example.compute' };
    /** The address names controller-1; the saved Plugins computer is controller-2. Both have the plugin. */
    async function openRoutedPage(method: 'disable' | 'uninstall' = 'disable') {
        const owner = await renderRemovalOwner(method, [uninstalled], { secondMachine: true, focused: false });
        const saved = { serverIdentityId: owner.scope.serverId, machineId: 'controller-2' };
        await act(async () => { replaceMachineAdministrationTargetPreferencesFixture(owner.scope, { 'plugins.home': saved }); });
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { PluginDetailRoute } = await import('../detail/PluginDetailRoute');
        const { ModalProvider } = await import('@/modal');
        const setParams = vi.fn();
        const render = () => renderSettingsView(React.createElement(DestinationInstanceHost, {
            tabId: 'plugin', ref: { kind: 'plugins', params: { pluginId: 'example.compute',
                machine: JSON.stringify({ serverId: owner.scope.serverId, machineId: 'controller-1' }) } },
            pathname: '/settings/plugins/example.compute', focused: true, visible: true,
            navigation: { push: boundary.push, pushRetainingCurrent: boundary.push, replace: boundary.push, back: () => {}, setParams },
            children: React.createElement(ModalProvider, null, React.createElement(AppPaneProvider, null, React.createElement(PluginDetailRoute))),
        }), { wrapper: CatalogPresentation });
        const readSaved = () => readMachineAdministrationTargetPreferencesFixture(owner.scope)['plugins.home'];
        return { ...owner, render, saved, readSaved, setParams };
    }
    const chipSelection = (screen: Awaited<ReturnType<typeof renderSettingsView>>) => screen.findAll(node =>
        node.props.testIDPrefix === 'settings.plugins.detail.administration.target' && node.props.selection)[0]?.props.selection;
    const pressMenuAction = async (screen: Awaited<ReturnType<typeof renderSettingsView>>, action: string) => {
        const testID = `settings.plugins.detail.example.compute.action.${action}`;
        const find = () => screen.findAll(node => node.props.testID === 'settings.plugins.detail.example.compute.menu' && Array.isArray(node.props.actions))
            .flatMap(node => node.props.actions).find((entry: { testID?: string }) => entry.testID === testID)
            ?? screen.findAll(node => node.props.testID === testID && typeof node.props.onPress === 'function')
                .map(node => ({ disabled: node.props.disabled, onSelect: node.props.onPress }))[0];
        await vi.waitFor(() => expect(find()).toMatchObject({ onSelect: expect.any(Function) }));
        await vi.waitFor(() => expect(find()?.disabled).not.toBe(true));
        await act(async () => { await find().onSelect(); });
    };

    it.each(['update', 'uninstall'] as const)('sends %s to the computer in the address, also after a reload, and keeps the saved one', async action => {
        const { render, saved, readSaved, actionRequests } = await openRoutedPage(action === 'uninstall' ? 'uninstall' : 'disable');
        const first = await render();
        await vi.waitFor(() => expect(chipSelection(first)?.selectedTarget?.machineId).toBe('controller-1'));
        await first.unmount();
        const screen = await render();
        await pressMenuAction(screen, action);
        await vi.waitFor(() => expect(actionRequests).toHaveLength(1));
        expect(actionRequests[0]).toMatchObject({ actionId: action === 'update' ? 'plugins.install' : 'plugins.uninstall',
            envelope: { target: { kind: 'machine', machineId: 'controller-1' } } });
        expect(readSaved()).toEqual(saved);
    });

    it('names an offline computer instead of acting on the saved one', async () => {
        const { render, publishMachine, saved, readSaved, actionRequests } = await openRoutedPage();
        await act(async () => { publishMachine({ active: false, activeAt: 1 }); });
        const screen = await render();
        await vi.waitFor(() => expect(chipSelection(screen)?.state).toMatchObject({ kind: 'offline', target: { machineId: 'controller-1' } }));
        expect(screen.findByTestId('settings.plugins.detail.example.compute.action.uninstall')).toBeNull();
        expect(boundary.rpc.mock.calls.filter(([request]) => request.machineId === 'controller-2')).toEqual([]);
        expect(actionRequests).toEqual([]);
        expect(readSaved()).toEqual(saved);
    });

    it('follows a computer chosen on the page by hand', async () => {
        const { render, saved, setParams } = await openRoutedPage();
        const screen = await render();
        await vi.waitFor(() => expect(chipSelection(screen)?.selectedTarget?.machineId).toBe('controller-1'));
        const { useMachineAdministrationTargetSelection } = await import('@/sync/domains/machines/administration/useTargetSelection');
        const source = chipSelection(screen).choicesSource;
        // The chip's opened picker reads its choices through this source.
        const picker = await renderHook(() => useMachineAdministrationTargetSelection(source.selectionKey, { rows: 'choices',
            initialTarget: source.initialTarget, onTargetCommitted: source.onTargetCommitted }));
        await act(async () => { await picker.getCurrent().selectTarget(saved); });
        await vi.waitFor(() => expect(chipSelection(screen)?.selectedTarget?.machineId).toBe('controller-2'));
        // A reload keeps the hand choice: the address no longer names the first computer.
        expect(setParams).toHaveBeenCalledWith({ machine: undefined });
    });
});

import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// The static storage graph reaches the Socket.IO transport; register its external boundary before any import.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// The navigation SDK owns focus events; both compositions below are visible Session hosts.
vi.mock('expo-router/build/react-navigation/native/index', async () => (
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock()
));
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ActionIdSchema, RuntimeActionIdV1Schema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveLocalServiceDomainActionRpcBinding, parseLocalServiceDomainActionRpcRequest } from '@happier-dev/protocol/actions/specs/localServices';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { WORKSPACE_EXECUTION_CONFIG_ROUTE_V1, WorkspaceExecutionConfigReadResponseV1Schema } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1';
import { DaemonLocalServicePreviewSnapshotResponseV1Schema } from '@happier-dev/protocol/local/services/preview/v1';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import type { LocalServiceLauncherSnapshot } from '@/sync/domains/local/services/launch';

import { createSessionFixture, createMachineFixture, createDeferred, flushHookEffects, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createExternalActionAccountHttpBoundary, servedMachineActionRelayInstallationPublicKey } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { storage } from '@/sync/domains/state/storageStore';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { installSessionDetailsPanelCommonModuleMocks } from './sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness } from './sessionPaneRuntimeTestHarness';

const viewport = vi.hoisted(() => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }));
installSessionDetailsPanelCommonModuleMocks({ reactNative: async () => (
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        useWindowDimensions: () => viewport,
    })
) });
// Cold Sync transformation belongs to collection, not the Account restore hook's deadline.
await loadSyncSingletonForTests();
const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
const { useRegisterSessionPaneDriver } = await import('./useRegisterSessionPaneDriver');
function RegisteredSessionDetails(props: React.ComponentProps<typeof SessionDetailsPanel>) {
    useRegisterSessionPaneDriver(props.sessionId, props.routeServerId, undefined, { scopeId: props.scopeId });
    return <SessionDetailsPanel {...props} />;
}
const { WorkspaceDetailsPanel } = await import('@/components/projects/panes/WorkspaceDetailsPanel');
const { SessionCockpitSurfaceScreenTestHost: SessionCockpitSurfaceScreen } = await import('@/dev/testkit/fixtures/SessionCockpitSurfaceScreenTestHost');
const { resolveSessionCockpitMobileCatalog } = await import('@/components/workspaceCockpit/session/sessionCockpitMobileCatalog');
const { resetLocalServiceInventoryStoreForTests } = await import('@/sync/domains/local/services/inventory/sharedStore');
const { resetLocalServiceLauncherStoreForTests } = await import('@/sync/domains/local/services/launch/sharedStore');
const { getLocalServicePreviewState, resetLocalServicePreviewStoreForTests } = await import('@/sync/domains/local/services/preview/sharedStore');
const serviceMethods: string[] = [];
const serviceRequests: Array<{ method: string; input: unknown }> = [];
let inventoryRead = createDeferred<void>();
let reopenService = false;
let accessUnavailable = false;
let firstStart = false;
let nativeRunning = false;
let offlineMachine: ReturnType<typeof createMachineFixture> | null = null;
let startReply = createDeferred<void>();
const firstStartTargetId = 'project-service:first-web';
const firstStartSnapshot = (): LocalServiceLauncherSnapshot => ({ v: 1 as const, machineId: 'machine-a', sessionId: 'session-a',
    updatedAt: nativeRunning ? 4_000 : 3_000, targets: [{
        id: firstStartTargetId, source: 'managed_service' as const, machineId: 'machine-a', sessionId: 'session-a',
        title: 'Declared web', confidence: 'high' as const, state: 'available' as const,
        workspace: { serverId: runtime.serverId, machineId: 'machine-a', workspaceId: 'checkout-a', rootPath: '/repo' },
        declaration: { workspaceRefId: 'checkout-a', selection: { kind: 'manifest' as const, name: 'web' } },
        actions: nativeRunning ? ['open_preview' as const] : ['start' as const],
        ...(nativeRunning ? { sourceClass: { kind: 'managed_service' as const, managedServiceId: 'first-web' },
            serviceState: 'running' as const, browserTarget: serviceTarget } : {}),
    }] });
const serviceTarget = { kind: 'localServicePreview', targetId: 'preview-reopen', machineId: 'machine-a', sessionId: 'session-a',
    display: { title: 'Reopen service', addressLabel: 'localhost:5173' } } as const;
const serviceResource = { previewId: serviceTarget.targetId, machineId: 'machine-a', sessionId: 'session-a',
    owner: { kind: 'session', id: 'session-a' }, browserTarget: serviceTarget,
    target: { scheme: 'http', host: '127.0.0.1', port: 5173 }, initialPath: { pathname: '/', search: '' },
    display: serviceTarget.display, originMode: 'host' } as const;
const servicePreview = { previewId: serviceTarget.targetId, resource: serviceResource,
    accessUrl: 'https://service.preview.test/', expiresAt: null, diagnostics: [] };
const currentServicePreview = () => accessUnavailable ? { ...servicePreview, accessUrl: null,
    accessUnavailableReasonCode: 'preview_private_route_unavailable' as const } : servicePreview;
const previewSnapshot = () => ({ v: 1, machineId: 'machine-a', generatedAt: 3_000, refreshState: 'idle',
    resources: [serviceResource], previews: [currentServicePreview()], diagnostics: [] });
// The Home Action transport seals requester context to the installed Machine, then the
// receiving boundary forwards the opened native input to this suite's daemon boundary.
const installationMlDsa65PublicKey = await servedMachineActionRelayInstallationPublicKey();
const actionBoundaries = new Map<string, Promise<Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>>>>();
async function replyToMachineRpc(method: string, _input: unknown, machineId: string): Promise<unknown> {
    if (method.includes('localServices.')) serviceMethods.push(method);
    if (method.includes('localServices.')) serviceRequests.push({ method, input: _input });
    if (firstStart && method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START) {
        await startReply.promise;
        return { protocolVersion: 1, machineId, targetId: firstStartTargetId, status: 'succeeded', snapshot: firstStartSnapshot() };
    }
    if (firstStart && method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) return {
        protocolVersion: 1, snapshot: firstStartSnapshot(),
    };
    if (reopenService && method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE) return {
        protocolVersion: 1, status: 'existing', preview: currentServicePreview(), snapshot: previewSnapshot(),
    };
    if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT) return DaemonLocalServicePreviewSnapshotResponseV1Schema.parse({
        protocolVersion: 1, snapshot: reopenService ? previewSnapshot()
            : { v: 1, machineId, generatedAt: 3_000, refreshState: 'idle', resources: [], previews: [], diagnostics: [] },
    });
    if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) return new Promise(() => {});
    if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) return {
        protocolVersion: 1, snapshot: { v: 1, machineId, sessionId: 'session-a', updatedAt: 3_000, targets: reopenService ? [{
            id: 'inventory:reopen-service', source: 'inventory_entry', sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'reopen-service' },
            machineId, sessionId: 'session-a', title: 'Reopen service', confidence: 'high', state: 'available', actions: [], browserTarget: serviceTarget,
        }] : [] },
    };
    if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT
        || method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_REFRESH) {
        await inventoryRead.promise;
        return {
        protocolVersion: 1, snapshot: { v: 1, machineId, generatedAt: 3_000, refreshState: 'idle', entries: [], diagnostics: [] },
        };
    }
    throw new RpcError('Unsupported fixture RPC', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
}
const runtime = installSessionPaneRuntimeTestHarness({ sessionId: 'session-a',
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    features: () => createRootLayoutFeaturesResponse({ features: {
        browser: { enabled: true, viewTargets: { enabled: true } },
        localServices: { enabled: true, inventory: { enabled: true }, managed: { enabled: true },
            launcher: { enabled: true }, actions: { enabled: true, terminate: { enabled: false } }, preview: { enabled: true } },
    } }),
    request: async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`) {
            return Response.json(WorkspaceExecutionConfigReadResponseV1Schema.parse({ status: 'absent' }));
        }
        if (reopenService && path === '/v1/local-services/preview/preview-reopen/access') {
            if (accessUnavailable) return Response.json({ error: 'preview_transport_unavailable',
                reasonCode: 'preview_private_route_unavailable' }, { status: 503 });
            const { LocalServicePreviewServerAccessV1Schema } = await import('@happier-dev/protocol/local/services/preview/nativeDirect');
            return Response.json(LocalServicePreviewServerAccessV1Schema.parse({ v: 1, kind: 'server_preview',
                previewId: serviceTarget.targetId, machineId: serviceTarget.machineId, accessUrl: servicePreview.accessUrl,
                expiresAt: Date.now() + 60_000 }));
        }
        if (reopenService && path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'browser.workspace.open': ['ui'] } },
        } } });
        const actionPath = /^\/v1\/actions\/([^/]+)(?:\/execution-authorization)?$/.exec(path);
        if (actionPath) {
            const actionId = ActionIdSchema.parse(actionPath[1]);
            let boundary = actionBoundaries.get(actionId);
            if (!boundary) {
                boundary = createExternalActionAccountHttpBoundary({ serverUrl: new URL(String(input)).origin,
                    serverIdentityId: runtime.serverIdentityId, accountId: 'account-a', machineId: 'machine-a',
                    actionId, tokenEpoch: 0,
                    execute: async actionInput => {
                        const runtimeId = RuntimeActionIdV1Schema.parse(actionId);
                        const binding = resolveLocalServiceDomainActionRpcBinding(runtimeId);
                        const parsed = parseLocalServiceDomainActionRpcRequest(runtimeId, actionInput);
                        const method = getActionSpec(actionId).bindings?.rpcMethod;
                        if (!method) throw new Error('Expected a native Machine Action');
                        const result = await replyToMachineRpc(method, parsed?.success ? parsed.data : actionInput, 'machine-a');
                        return binding && 'snapshotResponseSchema' in binding ? binding.snapshotResponseSchema.parse(result).snapshot : result;
                    },
                });
                actionBoundaries.set(actionId, boundary);
            }
            return (await boundary).handle(new URL(String(input)), init);
        }
        const readMachine = (id: string) => ({ ...createPlainMachineRowFixture({ id, accountId: 'account-a',
            ...(offlineMachine ? { machine: offlineMachine } : {}) }), installationMlDsa65PublicKey });
        if (path === '/v1/machines') return Response.json([readMachine('machine-a')]);
        if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body, readMachine);
        const exactMachine = /^\/v1\/machines\/([^/]+)$/.exec(path);
        return exactMachine ? Response.json({ machine: readMachine(decodeURIComponent(exactMachine[1]!)) }) : null;
    },
    rpc: replyToMachineRpc,
});
beforeEach(() => {
    Object.assign(viewport, { width: 1440, height: 1000 });
    reopenService = false;
    accessUnavailable = false;
    firstStart = false;
    nativeRunning = false;
    offlineMachine = null;
    startReply = createDeferred<void>();
    actionBoundaries.clear();
    serviceMethods.length = 0;
    serviceRequests.length = 0;
    inventoryRead = createDeferred<void>();
    resetLocalServiceLauncherStoreForTests();
    resetLocalServiceInventoryStoreForTests();
    resetLocalServicePreviewStoreForTests();
});

describe('SessionDetailsPanel local service launcher handoff', () => {
    it.each(['exact', 'reported-session-id', 'pane-already-open', 'phone390', 'direct', 'direct-foreign', 'direct-no-caller', 'direct-unauthenticated',
        'foreign-session', 'unknown-scope', 'offscreen', 'stopped', 'reject'] as const)(
        'handles a cold Agent Browser open through the App (%s)', async addressing => {
        if (addressing === 'phone390') Object.assign(viewport, { width: 390, height: 844 });
        reopenService = true;
        inventoryRead.resolve();
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { useAppPaneContext } = await import('@/components/appShell/panes/AppPaneProvider');
        const { createAgentApprovalRequest } = await import('@/dev/testkit/harness/approvalInbox');
        const { captureActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { approvalArtifactBodyMatchesHeaderV1 } = await import('@happier-dev/protocol/approvals/approvalArtifactHeaderV1');
        const { useApprovalDecisionHandler } = await import('@/components/tools/shell/approvals/useApprovalDecisionHandler');
        const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
        const { readRegisteredBrowserRuntimeWorkspaceOpeningAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');
        const { AppPaneScopeHost } = await import('@/components/appShell/panes/AppPaneScopeHost');
        const { SessionRightSidebarProvider } = await import('./SessionRightPanel');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { SessionCockpitChromeRegistryProvider } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const { SessionCockpitPanePresentationBoundary, SessionCockpitSceneNavigationBoundary } = await import('@/components/workspaceCockpit/session/SessionCockpitTabNavigator');
        const { createSessionBrowserPaneScopeId, createSessionPaneScopeId } = await import('./sessionPaneScopeId');
        type MobileSurface = import('@/components/workspaceCockpit/session/sessionCockpitState').SessionMobileSurface;
        let pane!: ReturnType<typeof useAppPaneScope>;
        let browserPane!: ReturnType<typeof useAppPaneScope>;
        let scopeId = '';
        let detailsOpenedFrom: string | null = null;
        function MountedSession() {
            scopeId = useRegisterSessionPaneDriver('session-a', runtime.serverId);
            pane = useAppPaneScope(scopeId);
            // The column Details opened from, which the columns host lays it out by (`AppPaneScopeHost` reads it).
            detailsOpenedFrom = useAppPaneContext(value => value.state.scopes[scopeId]?.details.openedFrom ?? null);
            return <AppPaneScopeHost scopeId={scopeId} main={<>{'Session chat'}</>}
                wrapScopeContent={content => <SessionRightSidebarProvider sessionId="session-a" scopeId={scopeId}>{content}</SessionRightSidebarProvider>} />;
        }
        let otherScopeId = '';
        function OtherSession() {
            otherScopeId = useRegisterSessionPaneDriver('session-b', runtime.serverId);
            return null;
        }
        function PhoneSession() {
            scopeId = createSessionPaneScopeId('session-a', runtime.serverId);
            pane = useAppPaneScope(scopeId);
            browserPane = useAppPaneScope(createSessionBrowserPaneScopeId(scopeId));
            const [surface, navigate] = React.useState<MobileSurface>('chat');
            const catalog = resolveSessionCockpitMobileCatalog({ terminalTabAvailable: false, browserFeatureEnabled: true });
            // Navigation is the platform boundary; the real presenter selects its Browser scene.
            const sceneNavigate = vi.fn();
            sceneNavigate.mockImplementation(navigate);
            return <SessionCockpitSceneNavigationBoundary cockpit navigation={{ navigate: sceneNavigate, canGoBack: () => false, goBack: () => navigate('chat') }} commitSurface={() => {}}>
                <SessionCockpitPanePresentationBoundary cockpit scopeId={scopeId} sessionId="session-a" serverId={runtime.serverId}
                catalog={catalog} navigate={navigate} commitSurface={() => {}}>
                <SessionCockpitSurfaceScreen catalog={catalog} sessionId="session-a" scopeId={scopeId}
                    surface={surface} experience="cockpit" routeServerId={runtime.serverId} />
            </SessionCockpitPanePresentationBoundary></SessionCockpitSceneNavigationBoundary>;
        }
        const machine = createHydratedPlainMachineFixture({ id: 'machine-a', accountId: 'account-a',
            machine: { active: true, activeAt: Date.now() } });
        publishMachineActivity(machine, machine, []);
        storage.getState().applyMachines([machine], false, { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
        storage.getState().applySessions(['session-a', 'session-b'].map(id => createSessionFixture({ id, serverId: runtime.serverId,
            active: true, metadata: { path: '/repo', host: 'test', machineId: 'machine-a' } })));
        const sessionMetadata = storage.getState().sessions['session-a']?.metadata;
        const screen = await renderScreen(<runtime.Wrapper><SessionCockpitChromeRegistryProvider>
            <PluginSurfaceFocusEligibilityProvider active={addressing !== 'offscreen'}>
                {addressing === 'phone390' ? <PhoneSession /> : <MountedSession />}
            </PluginSurfaceFocusEligibilityProvider>
            <OtherSession />
        </SessionCockpitChromeRegistryProvider></runtime.Wrapper>);
        const context = await captureActionAccountContext(runtime.serverId);
        try {
            await expect.poll(() => readRegisteredBrowserRuntimeWorkspaceOpeningAdapter(runtime.accountScope!, scopeId)).not.toBeNull();
            expect(pane.scopeState?.right.isOpen ?? false).toBe(false);
            if (addressing === 'pane-already-open') await act(async () => pane.openRight({ tabId: 'browser' }));
            const requestedScope = addressing === 'exact' ? scopeId
                : addressing === 'foreign-session' || addressing === 'direct-foreign' ? 'session-b'
                : addressing === 'unknown-scope' ? 'unknown-workspace' : 'session-a';
            expect(readRegisteredBrowserRuntimeWorkspaceOpeningAdapter(runtime.accountScope!, requestedScope) !== null).toBe(addressing === 'exact');
            if (addressing.startsWith('direct')) {
                const exactScope = addressing === 'direct-foreign' ? otherScopeId : scopeId;
                const owner = readRegisteredBrowserRuntimeWorkspaceOpeningAdapter(runtime.accountScope!, exactScope);
                expect(owner?.sessionAddress?.isAvailable()).toBe(true);
                const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
                const { sessionUiActionClientRpcMethod } = await import('@happier-dev/protocol/actions/clientDispatchV1');
                const { createActionExecutorBoundaryFixture } = await import('@/dev/testkit/fixtures/actionExecutorBoundary');
                const { loadBrowserDaemonRuntimeForTests } = await import('@/dev/testkit/harness/browserDaemonRuntime');
                const { createUiClientActionReverseHandler } = await import('@/sync/ops/actions/clientActionReverseDispatch');
                const { createClientActionReverseDispatcher } = await loadBrowserDaemonRuntimeForTests();
                const binding = { serverId: runtime.serverId, accountId: 'account-a', machineId: 'machine-a', sessionScoped: true,
                    isCurrent: () => true, canExecute: (sessionId?: string) => sessionId === 'session-a' };
                const receive = createUiClientActionReverseHandler(binding);
                const approvalsCreate = vi.fn(async () => { throw new Error('Already allowed at the Session host'); });
                const executor = createActionExecutor(createActionExecutorBoundaryFixture({
                    clientActionExecute: createClientActionReverseDispatcher(() => ({
                        hasConnectedClientRpcHandler: method => method === sessionUiActionClientRpcMethod(),
                        callConnectedClientRpc: async (method, payload, options) => {
                            expect(method).toBe(sessionUiActionClientRpcMethod());
                            options?.onIssued?.();
                            return { ok: true, result: await receive(payload, addressing === 'direct-unauthenticated'
                                ? undefined : { signal: new AbortController().signal }) };
                        },
                    })),
                    approvalsCreate,
                    readSessionApprovalConsents: async () => ({ sessionId: 'session-a',
                        rows: [{ actionId: 'browser.navigate', audience: 'agent', mode: 'allowed' }] }),
                }));
                const actionsSettings = ActionsSettingsV1Schema.parse(addressing === 'direct' ? { v: 1 }
                    : { v: 1, approvalWaivedSurfaces: { 'browser.workspace.open': ['agent'] } });
                await act(async () => {
                    const result = await executor.execute('browser.workspace.open', { scopeId: requestedScope,
                        commandId: 'direct-agent-open', engineOverride: 'embedded',
                        target: { kind: 'externalUrl', targetId: 'service-page', url: 'http://localhost:5173/a?x=1#part' },
                    }, { serverId: runtime.serverId, runtimeAccountId: 'account-a',
                        defaultSessionId: 'session-a', defaultSessionMachineId: 'machine-a',
                        surface: 'agent', authority: 'account_automation', actionRequestId: 'direct-agent-open', actionsSettings,
                        ...(addressing === 'direct-no-caller' ? {} : {
                            actionCaller: { kind: 'session', sessionId: 'session-a', starterDepth: 0, turnDepth: 0 } as const,
                        }) });
                    expect(approvalsCreate).not.toHaveBeenCalled();
                    if (addressing === 'direct') {
                        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'dispatched', outcome: 'workspaceTab' } });
                    } else {
                        expect(result).toMatchObject({ ok: false, errorCode: addressing === 'direct-unauthenticated'
                            ? 'target_unavailable' : 'runtime_action_disabled' });
                    }
                });
                expect(pane.scopeState?.details.tabs ?? []).toHaveLength(addressing === 'direct' ? 1 : 0);
                return;
            }
            const artifactId = await createAgentApprovalRequest({ serverId: runtime.serverId,
                actionId: 'browser.workspace.open', actionRequestId: 'cold-agent-open',
                defaultSessionId: 'session-a', defaultSessionMachineId: 'machine-a',
                actionCaller: { kind: 'session', sessionId: 'session-a', starterDepth: 0, turnDepth: 0 },
                actionInput: { scopeId: requestedScope, commandId: 'cold-agent-open', engineOverride: 'embedded',
                    target: { kind: 'externalUrl', targetId: 'public-page', url: 'http://localhost:5173/' } } });
            const artifact = await context.fetchArtifact(artifactId);
            if (!artifact || typeof artifact.body !== 'string') throw new Error('Expected pending approval');
            const parsed = approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body);
            if (parsed?.family !== 'built_in') throw new Error('Expected built-in approval');
            expect(parsed.request.actionArgs).toMatchObject({ scopeId: requestedScope });
            if (addressing === 'stopped') {
                const session = storage.getState().sessions['session-a'];
                if (!session) throw new Error('Expected asking Session');
                await act(async () => storage.getState().applySessions([{ ...session, active: false }]));
            }
            const hook = await renderHook(() => useApprovalDecisionHandler(artifact, parsed.request, 'session-a', runtime.serverId));
            try {
                const refused = ['foreign-session', 'unknown-scope', 'offscreen', 'stopped'].includes(addressing);
                await act(async () => refused
                    ? await expect(hook.getCurrent()('approve')).rejects.toMatchObject({ code: 'runtime_action_disabled' })
                    : await expect(hook.getCurrent()(addressing === 'reject' ? 'reject' : 'approve')).resolves.toBe(true));
                const opened = !refused && addressing !== 'reject';
                const targetPane = addressing === 'phone390' ? browserPane : pane;
                expect(targetPane.scopeState?.details.tabs ?? []).toHaveLength(opened ? 1 : 0);
                if (opened && addressing !== 'exact') {
                    if (addressing !== 'phone390') {
                        // W23-47: one presentation, where the person's own Browser launch lands (the rail's dock owner):
                        // Details opened from the main column, docked beside the chat. The side column keeps what it
                        // showed and is never also switched to the Browser (two pictures of one page at 1440).
                        expect(detailsOpenedFrom).toBe('main');
                        expect(pane.scopeState?.right.isOpen ?? false).toBe(addressing === 'pane-already-open');
                    } else {
                        expect(screen.findAllByTestId('session-browser-screen').length).toBeGreaterThan(0);
                    }
                    const opens = serviceMethods.filter(method => method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE).length;
                    await act(async () => { await expect(hook.getCurrent()('approve')).resolves.toBe(true); });
                    expect(serviceMethods.filter(method => method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE)).toHaveLength(opens);
                    expect(targetPane.scopeState?.details.tabs).toHaveLength(1);
                } else if (!opened) {
                    expect(pane.scopeState?.right.isOpen ?? false).toBe(false);
                    expect(serviceMethods.filter(method => method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE)).toHaveLength(0);
                }
                if (!opened) expect(storage.getState().sessions['session-a']?.metadata).toEqual(sessionMetadata);
                const settled = await context.fetchArtifact(artifactId);
                const settledBody = settled && typeof settled.body === 'string'
                    ? approvalArtifactBodyMatchesHeaderV1(settled.header ?? {}, settled.body) : null;
                // A settled request keeps a compact receipt, not its arguments (ddbce367980).
                expect(settledBody).toMatchObject({ family: 'built_in', request: { actionArgs: null } });
            } finally { await hook.unmount(); }
        } finally { context.dispose(); await screen.unmount(); }
    });

    it.each(['route', 'pane'] as const)('retains the offline Session Machine binding in the %s runtime owner', async owner => {
        const { useSessionPluginRuntime } = await import('../plugins/useSessionPluginRuntime');
        const { useOptionalPaneDriverReader } = await import('@/components/appShell/panes/AppPaneProvider');
        let runtimeMachineId: string | null = null;
        let readDriver!: NonNullable<ReturnType<typeof useOptionalPaneDriverReader>>;
        let scopeId = '';
        function RouteOwner() {
            runtimeMachineId = useSessionPluginRuntime({ address: { sessionId: 'session-a', serverId: runtime.serverId } }).machineId;
            return null;
        }
        function PaneOwner() {
            scopeId = useRegisterSessionPaneDriver('session-a', runtime.serverId);
            readDriver = useOptionalPaneDriverReader()!;
            return null;
        }
        const machine = createMachineFixture({ id: 'machine-a', active: true, activeAt: Date.now(), presenceProtocolVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Studio', host: 'studio' } });
        offlineMachine = machine;
        storage.getState().applyMachines([machine], false, { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
        storage.getState().applySessions([createSessionFixture({ id: 'session-a', serverId: runtime.serverId,
            metadata: { path: '/repo', host: 'studio', machineId: machine.id } })]);
        const screen = await renderScreen(<runtime.Wrapper>{owner === 'route' ? <RouteOwner /> : <PaneOwner />}</runtime.Wrapper>);
        const readMachineId = () => owner === 'route' ? runtimeMachineId : readDriver(scopeId)?.surfaceScope?.machineId;
        try {
            await expect.poll(readMachineId).toBe(machine.id);
            offlineMachine = { ...machine, active: false, activeAt: Date.now(), updatedAt: Date.now() };
            await act(async () => storage.getState().applyMachines([offlineMachine!], false,
                { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' }));
            await flushHookEffects();
            const { isMachineOnline } = await import('@/sync/domains/machines/reachability/machinePresence');
            expect(isMachineOnline(storage.getState().machines[machine.id]!)).toBe(false);
            expect(readMachineId()).toBe(machine.id);
        } finally { await screen.unmount(); }
    });

    it.each(['pane', 'chat'] as const)('opens an addressed Browser Action from cold %s before Details or Browser mounts', async host => {
        if (host === 'chat') Object.assign(viewport, { width: 390, height: 844 });
        reopenService = true;
        inventoryRead.resolve();
        const { AppPaneScopeHost } = await import('@/components/appShell/panes/AppPaneScopeHost');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { useRegisterSessionPaneDriver } = await import('./useRegisterSessionPaneDriver');
        const { SessionRightSidebarProvider } = await import('./SessionRightPanel');
        const { createSessionPaneScopeId } = await import('./sessionPaneScopeId');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { readRegisteredBrowserRuntimeWorkspaceOpeningAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');
        const { View } = await import('react-native');
        let pane!: ReturnType<typeof useAppPaneScope>;
        let scopeId = '';
        function SessionPane() {
            scopeId = useRegisterSessionPaneDriver('session-a', runtime.serverId);
            pane = useAppPaneScope(scopeId);
            return <AppPaneScopeHost scopeId={scopeId} main={<View testID="cold-session-chat" />}
                wrapScopeContent={content => <SessionRightSidebarProvider sessionId="session-a" scopeId={scopeId}>{content}</SessionRightSidebarProvider>} />;
        }
        function ChatSurface() {
            scopeId = createSessionPaneScopeId('session-a', runtime.serverId);
            pane = useAppPaneScope(scopeId);
            return <SessionCockpitSurfaceScreen catalog={resolveSessionCockpitMobileCatalog({ terminalTabAvailable: false })}
                sessionId="session-a" scopeId={scopeId} surface="chat" experience="classic" routeServerId={runtime.serverId} />;
        }
        const machine = createHydratedPlainMachineFixture({ id: 'machine-a', accountId: 'account-a',
            machine: { active: true, activeAt: Date.now(),
                daemonState: { localServices: { v: 1, state: 'ready', runningCount: 0 } } } });
        publishMachineActivity(machine, machine, []);
        storage.getState().applyMachines([machine],
            false, { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
        storage.getState().applySessions([createSessionFixture({ id: 'session-a', serverId: runtime.serverId,
            metadata: { path: '/repo', host: 'test', machineId: 'machine-a' } })]);
        const screen = await renderScreen(<runtime.Wrapper>{host === 'pane' ? <SessionPane /> : <ChatSurface />}</runtime.Wrapper>);
        try {
            expect(pane.scopeState?.details.tabs ?? []).toHaveLength(0);
            expect(screen.findAllByType(SessionDetailsPanel)).toHaveLength(0);
            expect(screen.findAllByTestId('browser-view-details-surface-address')).toHaveLength(0);
            if (host === 'pane') expect(serviceMethods).toEqual([]);
            await expect.poll(() => readRegisteredBrowserRuntimeWorkspaceOpeningAdapter(runtime.accountScope!, scopeId)).not.toBeNull();
            const producer = readRegisteredBrowserRuntimeWorkspaceOpeningAdapter(runtime.accountScope!, scopeId);
            let result: unknown;
            await act(async () => {
                result = await createFrontDoorActionExecute()('browser.workspace.open', {
                    scopeId, commandId: 'cold-session-browser-open',
                    engineOverride: 'embedded',
                    target: { kind: 'externalUrl', targetId: 'cold-localhost', url: 'http://localhost:5173/' },
                }, { surface: 'ui', authority: 'present_user', serverId: runtime.serverId, expectedAccountId: 'account-a' });
            });
            const refusalCode = typeof result === 'object' && result !== null && 'errorCode' in result
                && typeof result.errorCode === 'string' ? result.errorCode : undefined;
            expect(result, refusalCode).toMatchObject({ ok: true, result: { status: 'dispatched', outcome: 'workspaceTab' } });
            await expect.poll(() => pane.scopeState?.details.tabs.map(tab => tab.kind)).toEqual(['browser-view']);
            expect(pane.scopeState?.details.tabs[0]).toMatchObject({
                resource: { engineOverride: 'embedded', target: { kind: 'localServicePreview', targetId: serviceTarget.targetId } },
            });
            expect(readRegisteredBrowserRuntimeWorkspaceOpeningAdapter(runtime.accountScope!, scopeId)).toBe(producer);
        } finally { await screen.unmount(); }
        expect(readRegisteredBrowserRuntimeWorkspaceOpeningAdapter(runtime.accountScope!, scopeId)).toBeNull();
    });
    it.each(['pane', 'chat'] as const)('retains the open Services pane through the first declared Start and Running regroup in %s, until explicit Open', async host => {
        firstStart = true;
        reopenService = true;
        inventoryRead.resolve();
        const { AppPaneScopeHost } = await import('@/components/appShell/panes/AppPaneScopeHost');
        const { MultiPaneHost } = await import('@/components/ui/panels/MultiPaneHost');
        const { motionTokens } = await import('@/components/ui/motion/motionTokens');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { useRegisterSessionPaneDriver } = await import('./useRegisterSessionPaneDriver');
        const { SessionRightSidebarProvider } = await import('./SessionRightPanel');
        const { View } = await import('react-native');
        const { createSessionPaneScopeId } = await import('./sessionPaneScopeId');
        let pane!: ReturnType<typeof useAppPaneScope>;
        function SessionPane() {
            const scopeId = useRegisterSessionPaneDriver('session-a', runtime.serverId);
            pane = useAppPaneScope(scopeId);
            return <AppPaneScopeHost scopeId={scopeId} main={<View testID="start-retention-chat" />}
                wrapScopeContent={content => <SessionRightSidebarProvider sessionId="session-a" scopeId={scopeId}>{content}</SessionRightSidebarProvider>} />;
        }
        function ChatSurface() {
            const scopeId = createSessionPaneScopeId('session-a', runtime.serverId);
            pane = useAppPaneScope(scopeId);
            return <SessionCockpitSurfaceScreen catalog={resolveSessionCockpitMobileCatalog({ terminalTabAvailable: false })}
                sessionId="session-a" scopeId={scopeId} surface="chat" experience="classic" routeServerId={runtime.serverId} />;
        }
        const machine = createHydratedPlainMachineFixture({ id: 'machine-a', accountId: 'account-a', machine: {
            active: true, activeAt: Date.now(), daemonStateVersion: 1,
            daemonState: { status: 'running', pid: 17, localServices: { v: 1, state: 'ready', runningCount: 0 } },
        } });
        publishMachineActivity(machine, machine, []);
        storage.getState().applyMachines([machine], false, { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
        storage.getState().applySessions([createSessionFixture({ id: 'session-a', serverId: runtime.serverId,
            metadata: { path: '/repo', host: 'test', machineId: machine.id } })]);
        storage.getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'localServices.launcher.start': ['ui'], 'browser.workspace.open': ['ui'] } }) });
        const screen = await renderScreen(<runtime.Wrapper>{host === 'pane' ? <SessionPane /> : <ChatSurface />}</runtime.Wrapper>);
        try {
            await act(async () => pane.openRight({ tabId: 'services' }));
            const rowId = `session-rightpanel-services-row:${firstStartTargetId}`;
            await expect.poll(() => screen.findAllByTestId(`${rowId}-start`).length).toBeGreaterThan(0);
            expect(screen.findByType(MultiPaneHost).props.layout.right).toBe('docked');
            await screen.pressByTestIdAsync(`${rowId}-start`);
            await expect.poll(() => serviceMethods.filter(method => method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START).length,
                { message: screen.getTextContent() }).toBe(1);
            expect(pane.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: 'services' });
            await act(async () => {
                nativeRunning = true;
                storage.getState().applyMachines([{ ...machine, daemonStateVersion: 2,
                    daemonState: { ...machine.daemonState, localServices: { v: 1, state: 'ready', runningCount: 1 } } }], false,
                { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
                startReply.resolve();
            });
            await expect.poll(() => screen.findAllByTestId(`${rowId}-status-running`).length).toBeGreaterThan(0);
            await flushHookEffects({ cycles: 30 });
            await act(async () => { await new Promise(resolve => setTimeout(resolve, motionTokens.durationMs.base)); });
            expect(pane.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: 'services' });
            expect(screen.findByType(MultiPaneHost).props.layout.right).toBe('docked');
            expect(pane.scopeState?.details.tabs).toHaveLength(0);
            expect(screen.findAllByType('iframe')).toHaveLength(0);
            expect(serviceMethods).not.toContain(RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE);
            await screen.pressByTestIdAsync(`${rowId}-open`);
            await expect.poll(() => pane.scopeState?.details.tabs.map(tab => tab.kind)).toEqual(['browser-view']);
        } finally { startReply.resolve(); await screen.unmount(); }
    });
    it.each(['available', 'unavailable', 'available-same-address'] as const)('returns the visible Browser to a Service through the real right-panel row after external navigation (access %s)', async access => {
        reopenService = true;
        inventoryRead.resolve();
        const { SessionRightPanel } = await import('./SessionRightPanel');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const { EMPTY_PLUGIN_BROWSER_PROJECTION } = await import('@/sync/domains/plugins/browser/targets');
        const paneSurfaceScope = { targetKind: 'session', sessionId: 'session-a', machineId: 'machine-a', serverId: runtime.serverId,
            pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: EMPTY_PLUGIN_BROWSER_PROJECTION,
            accountLifetime: captureActiveServerAccountScopeLifetime(), platform: 'web', projectionPhase: 'current', interactionEnabled: true } as const;
        const session = createSessionFixture({ id: 'session-a', serverId: runtime.serverId,
            metadata: { path: '/repo', host: 'test', machineId: 'machine-a' } });
        const machine = createHydratedPlainMachineFixture({ id: 'machine-a', accountId: 'account-a',
            machine: { active: true, activeAt: Date.now() } });
        publishMachineActivity(machine, machine, []);
        storage.getState().applyMachines([machine], false, { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
        storage.getState().applySessions([session]);
        storage.getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'browser.workspace.open': ['ui'] } }) });
        const screen = await renderScreen(<runtime.Wrapper>
            <SessionRightPanel sessionId="session-a" scopeId="session:session-a" paneSurfaceScope={paneSurfaceScope} />
            <RegisteredSessionDetails sessionId="session-a" routeServerId={runtime.serverId} scopeId="session:session-a" paneSurfaceScope={paneSurfaceScope} />
        </runtime.Wrapper>);
        try {
            await act(async () => runtime.pane.openRight({ tabId: 'services' }));
            const openRow = 'session-rightpanel-services-row:inventory:reopen-service-open';
            await expect.poll(() => screen.findAllByTestId(openRow).length).toBeGreaterThan(0);
            await screen.pressByTestIdAsync(openRow);
            expect(runtime.pane.scopeState?.details.tabs).toHaveLength(1);
            await expect.poll(() => screen.findAllByType('iframe').map(frame => frame.props.src)).toContain(servicePreview.accessUrl);
            await act(async () => screen.changeTextByTestId('browser-view-details-surface-address', 'https://example.com/elsewhere'));
            await act(async () => screen.findByTestId('browser-view-details-surface-address')?.props.onSubmitEditing());
            await expect.poll(() => screen.findByType('iframe').props.src).toBe('https://example.com/elsewhere');
            const { BrowserShell } = await import('@/components/browser/BrowserShell');
            if (access === 'available-same-address') {
                await act(async () => screen.changeTextByTestId('browser-view-details-surface-address', servicePreview.accessUrl));
                await act(async () => screen.findByTestId('browser-view-details-surface-address')?.props.onSubmitEditing());
                await expect.poll(() => screen.findByType('iframe').props.src).toBe(servicePreview.accessUrl);
                await act(async () => screen.findByType('iframe').props.onLoad());
                const state: React.ComponentProps<typeof BrowserShell>['state'] = screen.findByType(BrowserShell).props.state;
                expect(Object.values(state.viewsById).map(view => view.target.kind)).toEqual(['externalUrl']);
                expect(Object.values(state.viewsById).map(view => view.pendingUrl)).toEqual([null]);
            }
            const originalTabKey = runtime.pane.scopeState!.details.tabs[0]!.key;
            const previewReads = serviceMethods.filter(method => method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT).length;
            const previewAdmissions = serviceMethods.filter(method => method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE).length;
            accessUnavailable = access === 'unavailable';
            await screen.pressByTestIdAsync(openRow);
            if (accessUnavailable) {
                const { BrowserLocalPreviewElsewhere } = await import('@/components/browser/frame/BrowserLocalPreviewElsewhere');
                await expect.poll(() => screen.findAllByType(BrowserLocalPreviewElsewhere).length).toBe(1);
                expect(screen.findAllByType('iframe')).toHaveLength(0);
            } else await expect.poll(() => screen.findByType('iframe').props.src).toBe(servicePreview.accessUrl);
            const state: React.ComponentProps<typeof BrowserShell>['state'] = screen.findByType(BrowserShell).props.state;
            expect(Object.values(state.viewsById).map(view => view.target.kind)).toEqual(['localServicePreview']);
            expect(runtime.pane.scopeState?.details.tabs.map(tab => tab.key)).toEqual([originalTabKey]);
            expect(serviceMethods.filter(method => method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT)).toHaveLength(previewReads);
            // Each explicit Service open already obtains admission; returning the mounted
            // view must not add another registration or snapshot read of its own.
            expect(serviceMethods.filter(method => method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE)).toHaveLength(previewAdmissions + 1);
        } finally { await screen.unmount(); }
    });
    it.each(['session', 'workspace'] as const)('keeps Local-services reads and watches closed for a file-only %s Details owner', async owner => {
        const { createBrowserLaunchpadDetailsTab } = await import('@/components/browser/surfaces');
        const session = createSessionFixture({ id: 'session-a', serverId: runtime.serverId });
        const machine = createHydratedPlainMachineFixture({ id: 'machine-a', accountId: 'account-a',
            machine: { active: true, activeAt: Date.now() } });
        publishMachineActivity(machine, machine, []);
        storage.getState().applyMachines([machine], false, { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
        storage.getState().applySessions([{ ...session, metadata: { ...session.metadata!, machineId: 'machine-a' } }]);
        const screen = await renderScreen(<runtime.Wrapper>{owner === 'session'
            ? <RegisteredSessionDetails sessionId="session-a" routeServerId={runtime.serverId} scopeId="session:session-a" />
            : <WorkspaceDetailsPanel workspaceRef={{ id: 'workspace-a', serverId: runtime.serverId, machineId: 'machine-a',
                rootPath: '/repo', createdAtMs: 1 }} scopeId="session:session-a" />}</runtime.Wrapper>);
        try {
            await act(async () => runtime.pane.openDetailsTab({ key: 'file:a.txt', kind: 'file', title: 'a.txt',
                resource: { kind: 'file', path: 'a.txt' } }, { intent: 'pinned' }));
            await flushHookEffects({ cycles: 40 });
            expect(serviceMethods).toEqual([]);

            const browser = createBrowserLaunchpadDetailsTab();
            await act(async () => runtime.pane.openDetailsTab(browser, { intent: 'pinned' }));
            // Browser demand reads its scoped launcher once and parks that projection,
            // without acquiring the broad Machine inventory observation.
            await expect.poll(() => serviceMethods.filter(method => method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT).length,
                { message: JSON.stringify(serviceRequests.filter(request => request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT)) }).toBe(1);
            const launcherWatches = () => serviceRequests.filter(request => request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH
                && request.input !== null && typeof request.input === 'object' && 'launcherProjection' in request.input);
            await expect.poll(() => launcherWatches().length).toBe(1);
            expect(serviceMethods.filter(method => method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT)).toEqual([]);
            expect(serviceMethods.filter(method => method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH)).toHaveLength(1);
            await expect.poll(() => getLocalServicePreviewState({ machineId: 'machine-a', serverId: runtime.serverId,
                accountId: runtime.accountScope?.accountId }))
                .toMatchObject({ generatedAt: 3_000, refreshState: 'idle' });
            await act(async () => { runtime.pane.setActiveDetailsTab('file:a.txt'); });
            await flushHookEffects();
            const hiddenMethods = [...serviceMethods];
            await flushHookEffects();
            expect(serviceMethods).toEqual(hiddenMethods);
            await act(async () => { runtime.pane.setActiveDetailsTab(browser.key); });
            await expect.poll(() => launcherWatches().length).toBe(2);
            await expect.poll(() => serviceMethods.filter(method => method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT).length).toBe(2);
        } finally { inventoryRead.resolve(); await screen.unmount(); }
    });
    it.each([true, false])('honors supplied launcher state and explicit null without ambient reads (rows: %s)', async supplied => {
        const { applyLocalServiceLauncherSnapshot, createLocalServiceLauncherState } = await import('@/sync/domains/local/services/launch');
        const { createBrowserLaunchpadDetailsTab } = await import('@/components/browser/surfaces');
        const session = createSessionFixture({ id: 'session-a', serverId: runtime.serverId });
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-a' })]);
        storage.getState().applySessions([{ ...session, metadata: { ...session.metadata!, machineId: 'machine-a' } }]);
        const launcherState = applyLocalServiceLauncherSnapshot(createLocalServiceLauncherState(), {
            v: 1, machineId: 'machine-a', sessionId: 'session-a', updatedAt: 3_000,
            targets: [{
                id: 'inventory:session-browser-feed', source: 'inventory_entry',
                sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'session-browser-feed' },
                machineId: 'machine-a', sessionId: 'session-a', title: 'Session browser feed',
                subtitle: 'localhost:5173', confidence: 'high', state: 'available', actions: [],
                browserTarget: {
                    kind: 'localServicePreview', targetId: 'preview-session-browser-feed',
                    sessionId: 'session-a', machineId: 'machine-a',
                },
            }],
        });
        const screen = await renderScreen(<runtime.Wrapper>
            <RegisteredSessionDetails sessionId="session-a" routeServerId={runtime.serverId}
                scopeId="session:session-a" nowMs={() => 4_000}
                localServiceLauncherState={supplied ? launcherState : null} localServicePreviewState={null} />
        </runtime.Wrapper>);
        await act(async () => runtime.pane.openDetailsTab(createBrowserLaunchpadDetailsTab(), { intent: 'pinned' }));
        await flushHookEffects();
        if (supplied) expect(screen.getTextContent()).toContain('Session browser feed');
        else expect(screen.getTextContent()).not.toContain('Session browser feed');
        expect(serviceMethods).toEqual([]);
        await screen.unmount();
    });
});

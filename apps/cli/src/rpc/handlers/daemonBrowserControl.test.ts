import { FeaturesResponseSchema, type BrowserCommandV1, type BrowserCommandDispatchResultV1, type BrowserEventV1, type BrowserDaemonViewV1 } from '@happier-dev/protocol';
import { BrowserCommandV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createBrowserDaemonControlBroker } from '@/daemon/browser/control/broker';
import { createBrowserDaemonControlRoutes } from '@/daemon/browser/control/routes';
import { createBrowserSidecarCdpControlAdapter, type BrowserSidecarCdpEventSubscriber } from '@/daemon/browser/sidecar/controlAdapter';
import { createBrowserDaemonRuntimeActionExecutor } from '@/daemon/browser/actions/runtimeActionExecutor';
import { createBrowserDaemonFeatureGate } from '@/daemon/browser/featureGate';
import { registerDaemonBrowserControlHandler, registerDaemonBrowserViewWatchHandler } from './daemonBrowserControl';
import { createBrowserDaemonViewDiscovery } from '@/daemon/browser/control/viewDiscovery';
import { createExtensionBridgeActionHandler } from '@/daemon/browser/extensionBridge/extensionBridgeActionHandler';
import { createExtensionCdpControlTransport } from '@/daemon/browser/extensionBridge/extensionCdpControlTransport';

// Static CLI imports also load Socket.IO; install the canonical external boundary first.
vi.mock('../../../../ui/sources/dev/reactNativeStub.ts', async () => {
    const factoryPath = new URL('../../../../ui/sources/dev/testkit/runtime/reactNativeRuntime.ts', import.meta.url).href;
    const stubPath = new URL('../../../../ui/sources/dev/reactNativeStub.ts', import.meta.url).href;
    const { createReactNativeWebRuntime } = await import(factoryPath);
    return createReactNativeWebRuntime(undefined, () => vi.importActual(stubPath));
});
vi.mock('socket.io-client', async (importOriginal) => {
    const path = new URL('../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness.ts', import.meta.url).href;
    return (await import(path)).createSocketIoClientBoundary(importOriginal);
});
// Unistyles is the UI platform boundary; use its canonical testkit runtime.
vi.mock('react-native-unistyles', async () => {
    const path = new URL('../../../../ui/sources/dev/testkit/mocks/unistyles.ts', import.meta.url).href;
    const { createUnistylesMock } = await import(path);
    return createUnistylesMock();
});
vi.mock('expo-updates', async () => {
    const path = new URL('../../../../ui/sources/dev/testkit/mocks/expoUpdates.ts', import.meta.url).href;
    const { createExpoUpdatesMock } = await import(path);
    return createExpoUpdatesMock();
});
vi.mock('@shopify/react-native-skia', async () => {
    const path = new URL('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia.ts', import.meta.url).href;
    const { createReactNativeSkiaMock } = await import(path);
    return createReactNativeSkiaMock();
});
// No image is rendered in this RPC composition; mirror the testkit Voice harness's native leaf.
vi.mock('expo-image', () => ({ Image: 'Image' }));
vi.mock('react-native-reanimated', async () => {
    const path = new URL('../../../../ui/sources/dev/testkit/mocks/reanimated.ts', import.meta.url).href;
    return (await import(path)).createReanimatedModuleMock();
});
vi.mock('expo-file-system', async () => {
    const path = new URL('../../../../ui/sources/dev/testkit/mocks/expoFileSystem.ts', import.meta.url).href;
    const { createExpoFileSystemFileMock } = await import(path);
    return createExpoFileSystemFileMock().module;
});

const MACHINE_ID = 'machine_browser_control';
const BROWSER_SESSION_ID = 'browser_session_1';
const VIEW_ID = 'view_1';
const uiPath = (path: string) => new URL(`../../../../ui/sources/${path}`, import.meta.url).href;

// Runtime imports preserve package alias ownership without adding UI roots to CLI compilation.
const { installSessionActionRpcBoundary }: {
    installSessionActionRpcBoundary(respond: (request: SocketRpcRequestPayload) => unknown): SocketRpcRequestPayload[];
} = await import(uiPath('dev/testkit/harness/sessionActionRpcBoundary.ts'));
const { serveAccountHomes }: {
    serveAccountHomes(params: { homes: { key: string; serverUrl: string; accountId: string }[];
        route(request: { path: string }): Response | undefined }): Promise<{
            homes: Record<string, { id: string }>; dispose(): Promise<void>;
        }>;
} = await import(uiPath('dev/testkit/harness/actionHomesHttpHarness.ts'));
const { createPlainMachineRowFixture }: {
    createPlainMachineRowFixture(input: { id: string; accountId: string }): unknown;
} = await import(uiPath('dev/testkit/fixtures/machineFixtures.ts'));
const { installLocalStorageMock, installWebLockManagerMock }: {
    installLocalStorageMock(): { restore(): void };
    installWebLockManagerMock(): { restore(): void };
} = await import(uiPath('auth/storage/tokenStorage.web.testHelpers.ts'));

// Compile the cross-package UI graph during collection, outside the behavior deadline.
// Install the external relay before importing consumers; its delegate reads the current real RPC owner.
vi.stubGlobal('__DEV__', true);
vi.stubGlobal('self', globalThis);
const { installVitestRnShim }: { installVitestRnShim(): void } = await import(uiPath('dev/vitestRnShim.ts'));
installVitestRnShim();
let activeRpc: RpcHandlerManager | undefined;
installSessionActionRpcBoundary(request => {
    if (!request.method.startsWith(`${MACHINE_ID}:`)) throw new Error('RPC reached the wrong Machine');
    if (!activeRpc) throw new Error('Browser test RPC owner is unavailable');
    // This external Home relay boundary carries its verified human caller.
    return activeRpc.handleRequest({ ...request, callerAuthority: 'present_user' }, undefined,
        'authenticated_home_socket');
});
await Promise.all([
    import(uiPath('sync/domains/server/serverRuntime.ts')),
    import(uiPath('auth/storage/tokenStorage.ts')),
    import(uiPath('utils/system/runtimeFetch.ts')),
    import(uiPath('sync/domains/state/storage.ts')),
]);
const { createBrowserDaemonControlCommandSender, listBrowserDaemonViewsViaMachineRpc, watchBrowserDaemonViewsViaMachineRpc }: {
    createBrowserDaemonControlCommandSender(input: { machineId: string; serverId: string }):
        (command: BrowserCommandV1, onEvents?: (events: readonly BrowserEventV1[]) => void) =>
            Promise<{ ok: true; result: BrowserCommandDispatchResultV1 } | { ok: false; reason: string }>;
    listBrowserDaemonViewsViaMachineRpc(input: { machineId: string; serverId: string; browserSessionId: string }):
        Promise<{ ok: true; views: readonly BrowserDaemonViewV1[] } | { ok: false; reason: string }>;
    watchBrowserDaemonViewsViaMachineRpc(input: { machineId: string; serverId: string; accountId: string;
        browserSessionId: string; knownViewIds: readonly string[]; signal: AbortSignal }):
        Promise<{ ok: true; views: readonly BrowserDaemonViewV1[] } | { ok: false; reason: string }>;
} = await import(uiPath('sync/domains/browser/control/machineRpc.ts'));
const { serverScopedRpcSocketPool }: { serverScopedRpcSocketPool: { stopAll(): Promise<void> } } =
    await import(uiPath('sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool.ts'));

function createRuntime() {
    const pageCommands: string[] = [];
    const browserCommands: string[] = [];
    let notify: BrowserSidecarCdpEventSubscriber | undefined;
    const adapter = createBrowserSidecarCdpControlAdapter({
        browserSessionId: BROWSER_SESSION_ID, sidecarId: 'sidecar_browser_control',
        // Chromium CDP is the OS/network boundary. Bindings, events and dispatch stay real.
        transport: {
            openPage: async () => ({ targetId: 'target_browser_control', sessionId: 'cdp_browser_control' }),
            dispatchPageCommand: async ({ method, params }) => {
                pageCommands.push(method);
                if (method === 'Page.navigate' || method === 'Page.reload') notify?.({ method: 'Page.frameNavigated', sessionId: 'cdp_browser_control',
                    params: { frame: { id: 'frame', loaderId: `document_${pageCommands.length}`, url: params?.url ?? 'https://browser.example.test/' } } });
                return method === 'Page.getFrameTree'
                    ? { frameTree: { frame: { id: 'frame', loaderId: 'document', url: 'https://browser.example.test/' } } }
                    : {};
            },
            dispatchBrowserCommand: async ({ method, signal }) => {
                signal?.throwIfAborted();
                browserCommands.push(method);
                return { success: true };
            },
            subscribeCdpEvents: listener => { notify = listener; return () => { notify = undefined; }; },
        },
    });
    const broker = createBrowserDaemonControlBroker();
    broker.registerAdapter(adapter);
    const routes = createBrowserDaemonControlRoutes({ broker });
    const featureGate = createBrowserDaemonFeatureGate({ env: { NODE_ENV: 'test' },
        resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
            features: { browser: { enabled: true, viewTargets: { enabled: true },
                internal: { enabled: true }, sidecar: { enabled: true } } },
        }) }) });
    const execute = createBrowserDaemonRuntimeActionExecutor({ control: routes, featureGate });
    const rpc = new RpcHandlerManager({ scopePrefix: MACHINE_ID, encryptionMode: 'plain', logger: () => {} });
    registerDaemonBrowserControlHandler(rpc, { browserControl: routes });
    registerDaemonBrowserViewWatchHandler(rpc, createBrowserDaemonViewDiscovery({ broker }));
    return { adapter, rpc, pageCommands, browserCommands, execute, featureGate };
}

let browserStorage: { restore(): void };
let browserLocks: { restore(): void };
beforeEach(() => {
    vi.stubGlobal('__DEV__', true);
    vi.stubGlobal('self', globalThis);
    browserStorage = installLocalStorageMock();
    browserLocks = installWebLockManagerMock();
});
afterEach(() => {
    activeRpc = undefined;
    browserLocks.restore();
    browserStorage.restore();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('daemon Browser control UI seam', () => {
    it('parks personal bridge status without a view, follows native changes and preserves requester custody', async () => {
        const owner = 'browser-custodian';
        const bridge = createExtensionCdpControlTransport({ custodianAccountId: owner });
        let policy: 'capture_only' | 'deny' = 'capture_only';
        const browserBridgeStatus = createExtensionBridgeActionHandler({
            bridge, custodianAccountId: owner,
            readSessionBrowserPolicy: async sessionId => ({ sessionId, userBrowserExtension: policy }),
        });
        const rpc = new RpcHandlerManager({ scopePrefix: MACHINE_ID, encryptionMode: 'plain', logger: () => {} });
        const options = { browserBridgeStatus, getNativeClient: () => null };
        registerDaemonBrowserControlHandler(rpc, options);
        const custody = (accountId: string) => ({ accountId, machineId: MACHINE_ID, installationId: 'i', serverIdentityId: 'h' });
        const watch = (known: unknown, accountId = owner, signal?: AbortSignal, browserSessionId?: string) => rpc.invokeLocal(
            'daemon.browser.bridge.status.watch', { machineId: MACHINE_ID, known, ...(browserSessionId ? { browserSessionId } : {}) },
            { signal, localActionContext: { authenticatedLocalRootCustody: custody(accountId) } },
        );
        try {
            const initial = await browserBridgeStatus.execute('browser.bridge.status', { machineId: MACHINE_ID },
                { authenticatedLocalRootCustody: custody(owner) });
            const connecting = watch(initial).catch((error: unknown) => error);
            const disconnect = bridge.attachBridgeWriter(() => {});
            bridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true } });
            const connected = await connecting;
            expect(connected).toMatchObject({ status: 'connected', browserName: 'Chromium', attachedTabCount: 0 });

            const group = { groupId: 7, browserSessionId: BROWSER_SESSION_ID, title: 'Before rename', tabCount: 1 };
            bridge.handleIncomingBridgeMessage({ kind: 'tab_groups', groups: [group] });
            const populated = await watch(connected);
            expect(populated).toMatchObject({ groups: [group] });
            const renamed = watch(populated);
            bridge.handleIncomingBridgeMessage({ kind: 'tab_groups', groups: [{ ...group, title: 'After rename' }] });
            const updated = await renamed;
            expect(updated).toMatchObject({ groups: [{ ...group, title: 'After rename' }] });
            await expect(watch(updated, 'different-account')).resolves.toMatchObject({ ok: false, errorCode: 'permission_denied' });

            const controller = new AbortController();
            const canceled = expect(watch(updated, owner, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
            controller.abort();
            await canceled;
            const unplugged = watch(updated);
            disconnect();
            await expect(unplugged).resolves.toEqual(initial);

            const reconnecting = watch(initial, owner, undefined, BROWSER_SESSION_ID);
            bridge.attachBridgeWriter(() => {});
            bridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true } });
            const connectedForSession = await reconnecting;
            expect(connectedForSession).toMatchObject({ status: 'connected', supportsCdpAutomation: false });
            policy = 'deny';
            await expect(watch(connectedForSession, owner, undefined, BROWSER_SESSION_ID)).resolves.toMatchObject({
                status: 'policy_disabled', supportsCdpAutomation: false, attachedTabCount: 0,
            });
        } finally {
            browserBridgeStatus.dispose();
            bridge.dispose();
        }
    });

    it('cancels human Browser focus before the physical CDP effect', async () => {
        const runtime = createRuntime();
        const view = { browserSessionId: BROWSER_SESSION_ID, viewId: VIEW_ID };
        try {
            await runtime.rpc.invokeLocal(RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH,
                { machineId: MACHINE_ID, command: { kind: 'openView', commandId: 'open', ...view, platform: 'web',
                    target: { kind: 'externalUrl', targetId: 'external', url: 'https://browser.example.test/' } } },
                { verifiedPeerAuthority: 'present_user' });
            runtime.browserCommands.length = 0;
            const controller = new AbortController();
            controller.abort();
            await expect(runtime.rpc.invokeLocal(RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH,
                { machineId: MACHINE_ID, command: { kind: 'focusView', commandId: 'cancelled-focus', ...view } },
                { verifiedPeerAuthority: 'present_user', signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
            expect(runtime.browserCommands).toEqual([]);
        } finally { runtime.adapter.dispose(); }
    });
    it('opens and reloads the sidecar through real UI machine RPC, discovers its strict output and reports an unowned view', async () => {
        const runtime = createRuntime();
        activeRpc = runtime.rpc;
        await runtime.featureGate.refresh();
        const machine = createPlainMachineRowFixture({ id: MACHINE_ID, accountId: 'browser-account' });
        const homes = await serveAccountHomes({ homes: [{ key: 'browser', serverUrl: 'https://browser-control.example.test',
            accountId: 'browser-account' }], route: request => request.path === '/v1/machines/read-batch'
                ? Response.json(MachineReadBatchResponseV1Schema.parse({ results: [{ machineId: MACHINE_ID, status: 'found', machine }] })) : undefined });
        try {
            const scope = { machineId: MACHINE_ID, serverId: homes.homes.browser.id };
            const send = createBrowserDaemonControlCommandSender(scope);
            const events: BrowserEventV1[] = [];
            const changed = watchBrowserDaemonViewsViaMachineRpc({ ...scope, accountId: 'browser-account',
                browserSessionId: BROWSER_SESSION_ID, knownViewIds: [], signal: new AbortController().signal });
            expect(await send({ kind: 'openView', commandId: 'open', browserSessionId: BROWSER_SESSION_ID,
                viewId: VIEW_ID, platform: 'web', focus: true, target: { kind: 'externalUrl', targetId: 'external',
                    url: 'https://browser.example.test/' } }, incoming => events.push(...incoming)))
                .toMatchObject({ ok: true, result: { status: 'dispatched', adapterKind: 'chromiumSidecar' } });
            expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ viewId: VIEW_ID,
                currentUrl: 'https://browser.example.test/' })]));
            expect(await changed).toMatchObject({ ok: true, views: [{ browserSessionId: BROWSER_SESSION_ID, viewId: VIEW_ID }] });
            expect(await send({ kind: 'navigate', commandId: 'ui_navigate', browserSessionId: BROWSER_SESSION_ID,
                viewId: VIEW_ID, url: 'https://browser.example.test/next' }))
                .toMatchObject({ ok: true, result: { commandId: 'ui_navigate', status: 'dispatched' } });
            expect(await runtime.execute({ actionId: 'browser.view.focus', context: { defaultSessionId: BROWSER_SESSION_ID,
                    surface: 'ui', authority: 'present_user' },
                input: { kind: 'focusView', commandId: 'action_focus', browserSessionId: BROWSER_SESSION_ID,
                    viewId: VIEW_ID } }))
                .toMatchObject({ commandId: 'action_focus', status: 'dispatched' });
            expect(await listBrowserDaemonViewsViaMachineRpc({ ...scope, browserSessionId: BROWSER_SESSION_ID }))
                .toMatchObject({ ok: true, views: [{ browserSessionId: BROWSER_SESSION_ID, viewId: VIEW_ID,
                    adapterKind: 'chromiumSidecar', events: expect.arrayContaining([expect.objectContaining({
                        currentUrl: 'https://browser.example.test/next',
                    })]) }] });
            // The RPC has already validated the nested command before it reaches control routes.
            const parseCommandAgain = vi.spyOn(BrowserCommandV1Schema, 'safeParse');
            try {
                expect(await send({ kind: 'reload', commandId: 'reload', browserSessionId: BROWSER_SESSION_ID, viewId: VIEW_ID }))
                    .toMatchObject({ ok: true, result: { commandId: 'reload', status: 'dispatched' } });
                expect(runtime.pageCommands.filter(method => method === 'Page.reload')).toEqual(['Page.reload']);
                expect(parseCommandAgain).not.toHaveBeenCalled();
            } finally {
                parseCommandAgain.mockRestore();
            }
            expect(await send({ kind: 'stop', commandId: 'stop', browserSessionId: BROWSER_SESSION_ID, viewId: 'unowned' }))
                .toMatchObject({ ok: true, result: { status: 'failed', error: { code: 'view_not_found' } } });
        } finally {
            try {
                await serverScopedRpcSocketPool.stopAll();
            } finally { await homes.dispose(); runtime.adapter.dispose(); }
        }
    });

    it('keeps raw-RPC controller commands a human route; agents take control through the Action policy', async () => {
        const runtime = createRuntime();
        try {
            for (const kind of ['takeControl', 'handBack'] as const) {
                const command = { kind, commandId: `agent-${kind}`, browserSessionId: BROWSER_SESSION_ID, viewId: VIEW_ID };
                await expect(runtime.rpc.invokeLocal(RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH, { machineId: MACHINE_ID, command },
                    { verifiedPeerAuthority: 'account_automation' })).resolves.toMatchObject({
                        result: { status: 'failed', error: { code: 'permission_denied' } } });
                const human = await runtime.rpc.invokeLocal(RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH,
                    { machineId: MACHINE_ID, command: { ...command, commandId: `human-${kind}` } }, { verifiedPeerAuthority: 'present_user' });
                expect(human).not.toMatchObject({ result: { error: { code: 'permission_denied' } } });
            }
        } finally { runtime.adapter.dispose(); }
    });

    it('rejects malformed RPC and Action commands without touching Chromium and reports an unwired runtime', async () => {
        const runtime = createRuntime();
        try {
            await expect(runtime.rpc.invokeLocal(RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH,
                { machineId: MACHINE_ID, command: { kind: 'reload' } })).rejects.toThrow();
            await runtime.featureGate.refresh();
            await expect(runtime.execute({
                actionId: 'browser.view.focus', input: { kind: 'focusView', browserSessionId: BROWSER_SESSION_ID },
                context: { defaultSessionId: BROWSER_SESSION_ID, surface: 'ui', authority: 'present_user' },
            })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
            expect(runtime.pageCommands).toEqual([]);
            const unavailable = new RpcHandlerManager({ scopePrefix: MACHINE_ID, encryptionMode: 'plain', logger: () => {} });
            registerDaemonBrowserControlHandler(unavailable, { browserControl: null });
            await expect(unavailable.invokeLocal(RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH,
                { machineId: MACHINE_ID, command: { kind: 'reload', commandId: 'reload',
                    browserSessionId: BROWSER_SESSION_ID, viewId: VIEW_ID } })).rejects.toMatchObject({
                        rpcErrorCode: 'managed_package_missing',
                    });
            await expect(unavailable.invokeLocal(RPC_METHODS.DAEMON_BROWSER_VIEW_LIST,
                { machineId: MACHINE_ID, browserSessionId: BROWSER_SESSION_ID })).rejects.toMatchObject({
                    rpcErrorCode: 'managed_package_missing',
                });
        } finally { runtime.adapter.dispose(); }
    });

    it('preserves the missing managed-browser prerequisite through real UI discovery and control', async () => {
        // The CLI harness owns a fresh per-worker home, so the real managed source has no install.
        const rpc = new RpcHandlerManager({ scopePrefix: MACHINE_ID, encryptionMode: 'plain', logger: () => {} });
        registerDaemonBrowserControlHandler(rpc);
        activeRpc = rpc;
        const machine = createPlainMachineRowFixture({ id: MACHINE_ID, accountId: 'browser-account' });
        const homes = await serveAccountHomes({ homes: [{ key: 'browser', serverUrl: 'https://browser-control.example.test',
            accountId: 'browser-account' }], route: request => request.path === '/v1/machines/read-batch'
                ? Response.json(MachineReadBatchResponseV1Schema.parse({ results: [{ machineId: MACHINE_ID, status: 'found', machine }] })) : undefined });
        try {
            const scope = { machineId: MACHINE_ID, serverId: homes.homes.browser.id };
            expect(await listBrowserDaemonViewsViaMachineRpc({ ...scope, browserSessionId: BROWSER_SESSION_ID }))
                .toMatchObject({ ok: false, reason: 'managed_package_missing' });
            expect(await createBrowserDaemonControlCommandSender(scope)({ kind: 'reload', commandId: 'reload',
                browserSessionId: BROWSER_SESSION_ID, viewId: VIEW_ID }))
                .toMatchObject({ ok: false, reason: 'managed_package_missing' });
        } finally {
            try { await serverScopedRpcSocketPool.stopAll(); } finally { await homes.dispose(); }
        }
    });
});

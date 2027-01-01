// Cross-app composition keeps the real daemon/server path in this test without
// adding their source and package-local aliases to the UI compiler program.
import * as React from 'react';
import { readActionFailureDetails } from '@/dev/testkit/fixtures/actionFailureDetails';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react-test-renderer';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, flushHookEffects, invokeTestInstanceHandler, renderHook, renderScreen, waitForTestEvent } from '@/dev/testkit';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';
import type { BrowserControlViewState } from '@/sync/domains/browser/control';
import type { MachineLiveStreamRelayEnvelopeV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { encodeBase64 } from '@/encryption/base64';
import { applyBrowserControlEvent, createBrowserControlState } from '@/sync/domains/browser/control';
import { BrowserContextItemV1Schema } from '@happier-dev/protocol/browser/context/v1';
import { BrowserEventBatchV1Schema, BrowserEventV1Schema } from '@happier-dev/protocol/browser/events/v1';
import { BrowserAutomationActionResultV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { MachineLiveStreamDecodedEnvelopeV1Schema } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { createManagedChromiumBrowserAnnotationCaptureProvider } from '@/sync/domains/browser/context/managedChromiumAnnotationProvider';
import { useBrowserAnnotationController } from '@/components/browser/annotation/useBrowserAnnotationController';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1, AccountRefreshCredentialRequestV1Schema } from '@happier-dev/protocol/auth/refreshCredential';
import { DirectRouteGrantScopeV1Schema } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantScopesV1';
import { DIRECT_ROUTE_GRANT_TTL_MS } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantCachePolicyV1';
import { DaemonMachineLiveStreamRelayStartRequestV1Schema } from '@happier-dev/protocol/machines/peer/mediation/stream/relayStartRpcV1';
import { MachineLiveStreamRelayAuthorizationV1Schema, MachineLiveStreamSourceAdmissionV1Schema } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SocketRpcSessionBrowserAuthorizationContextSchema, type SocketRpcSessionBrowserAuthorizationContext } from '@happier-dev/protocol/socketRpc';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import { createMachineLiveStreamRelayAuthorizationSigningInputV1, MACHINE_LIVE_STREAM_SOCKET_EVENT } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { openMachineLiveStreamEnvelopeV1, sealMachineLiveStreamEnvelopeV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/payloadV1';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import { selectBrowserCopresence } from '@/sync/domains/browser/automation/copresence';
import { createBrowserSidecarCdpControlAdapter, type BrowserSidecarCdpEventSubscriber, type BrowserSidecarCdpControlTransport } from '../../../../../cli/src/daemon/browser/sidecar/controlAdapter';
import { createBrowserSidecarCdpControlAdapterFactory } from '../../../../../cli/src/daemon/browser/sidecar/controlAdapterFactory';
import { BrowserSidecarCdpTransportError } from '../../../../../cli/src/daemon/browser/sidecar/cdpTransport';
import { createBrowserAutomationDaemonService } from '../../../../../cli/src/daemon/browser/automation/service';
import { createBrowserAutomationCdpAdapter } from '../../../../../cli/src/daemon/browser/automation/adapters/cdp';
import { createControlAdapterAutomationTransport } from '../../../../../cli/src/daemon/browser/automation/adapters/controlBridge';
import { createBrowserCdpScreencastProducer } from '../../../../../cli/src/daemon/browser/capture/cdpScreencast';
import { registerBrowserLiveCapture } from '../../../../../cli/src/daemon/browser/capture/registration';
import { createMachineLiveStreamCaptureRegistry } from '../../../../../cli/src/daemon/peer/mediation/stream/captureRegistry';
import { createDaemonMachineLiveStreamCaptureAdapter } from '../../../../../cli/src/daemon/peer/mediation/stream/captureAdapter';
import { createMachineLiveStreamRelayTerminator } from '../../../../../cli/src/daemon/peer/mediation/stream/relay';
import { createProductBrowserSidecarControlAdapterFactory } from '../../../../../cli/src/daemon/browser/sidecar/productSource';
import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from '../../../../../cli/src/daemon/browser/sidecar/launchOwner';
import { createBrowserProfileStore, deriveSessionBrowserProfileId } from '../../../../../cli/src/daemon/browser/profiles/store';
import { createBrowserStoragePartitionOwner } from '../../../../../cli/src/daemon/browser/storage/partitions';
import { createBrowserDaemonControlBroker } from '../../../../../cli/src/daemon/browser/control/broker';
import { createBrowserDaemonViewDiscovery } from '../../../../../cli/src/daemon/browser/control/viewDiscovery';
import { RuntimeActionIdV1Schema } from '@happier-dev/protocol/actions/actionIds';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { createBrowserDaemonRuntimeActionExecutor } from '../../../../../cli/src/daemon/browser/actions/runtimeActionExecutor';
import { createBrowserDaemonFeatureGate } from '../../../../../cli/src/daemon/browser/featureGate';
import { createBrowserDaemonControlRoutes } from '../../../../../cli/src/daemon/browser/control/routes';
import { resolveBrowserRecordingStartContext } from '../../../../../cli/src/daemon/browser/recording/startContext';
import { resolveBrowserRecordingControl } from '../recording/browserRecordingControl';
import { createBrowserRecordingState } from '@/sync/domains/browser/recording';
import { selectBrowserContextComposerAttachments } from '@/sync/domains/browser/context/selectors';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
// Static cross-app imports also load Socket.IO; keep that external boundary installed from collection.
vi.mock('socket.io-client', async importOriginal => {
    const { createSessionOpsSocketIoClientBoundary } = await import('@/dev/testkit/harness/sessionOpsNetworkBoundary');
    return createSessionOpsSocketIoClientBoundary(importOriginal);
});
const clipboardBoundary = vi.hoisted(() => ({ text: '  pasted text\n' }));
vi.mock('expo-clipboard', () => ({ getStringAsync: async () => clipboardBoundary.text }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock, createMeasuredImageMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Image: createMeasuredImageMock({ width: 780, height: 493 }) });
});
// Genuine persistence boundary: real server Machine admission evaluates these rows.
vi.mock('../../../../../server/sources/storage/db', async () => {
    const { createMachineAdmissionPersistenceBoundary } = await import('../../../../../server/sources/app/api/testkit/machineAdmissionPersistenceBoundary');
    return { db: createMachineAdmissionPersistenceBoundary(() => home.accountId).db };
});
vi.mock('../../../../../server/sources/storage/prisma', async importOriginal => {
    const sqlite = await importOriginal<typeof import('../../../../../server/sources/storage/prisma')>();
    const { db } = await import('../../../../../server/sources/storage/db');
    return { ...sqlite, withSqliteReadSnapshot: db.$transaction };
});

// Network boundaries only: the machine RPC transport (daemon discovery) and the viewer relay socket.
const boundary = vi.hoisted(() => ({
    views: [] as unknown[],
    sent: [] as unknown[],
    listeners: new Set<(raw: unknown) => void>(),
    requests: [] as unknown[],
    captureResult: null as unknown,
    diagnosticsSnapshot: null as unknown,
    actionDispatch: null as ((actionId: string, input: unknown) => Promise<unknown>) | null,
    renewal: null as { predecessorRefresh: string; token: string; refreshCredential: string } | null,
    discoveryError: null as string | null,
    discoveryRefusal: null as unknown,
    /** Holds daemon discovery open until released, to observe the wait before it answers. */
    discoveryGate: null as Promise<void> | null,
    watchViews: null as ((input: { payload?: unknown; signal?: AbortSignal }) => Promise<unknown>) | null,
    disconnect: vi.fn(async () => undefined),
    relaySend: null as ((raw: unknown) => void) | null,
    maxFrameBytes: undefined as number | undefined,
    sourceAdmission: null as ((payload: unknown) => Promise<unknown>) | null,
    socketFailure: null as Error | null,
    startRelay: null as ((payload: unknown) => Promise<unknown>) | null,
    sharedViewer: false as false | 'use' | 'manage',
    sessionBrowserAccess: null as SocketRpcSessionBrowserAuthorizationContext | null,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: async (input: { method: string; payload?: unknown; signal?: AbortSignal }) => {
        boundary.requests.push(input);
        if (input.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) return {
            protocolVersion: 1, snapshot: { v: 1, machineId: 'feed-machine', updatedAt: 1, targets: [
                { id: 'feed-service', source: 'inventory_entry', machineId: 'feed-machine', title: 'Feed service',
                    confidence: 'high', state: 'available', actions: [] },
            ] },
        };
        if (input.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT) return {
            protocolVersion: 1, snapshot: { v: 1, machineId: 'feed-machine', generatedAt: 1, refreshState: 'idle', resources: [], previews: [], diagnostics: [] },
        };
        if (input.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) return new Promise(resolve => {
            if (input.signal?.aborted) resolve({ protocolVersion: 1, changed: false });
            else input.signal?.addEventListener('abort', () => resolve({ protocolVersion: 1, changed: false }), { once: true });
        });
        if (input.method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT && boundary.sourceAdmission) return boundary.sourceAdmission(input.payload);
        if ((input.method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START
            || input.method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_PERSONAL_RELAY_START) && boundary.startRelay) return boundary.startRelay(input.payload);
        if (input.method === 'daemon.browser.view.watch' && boundary.watchViews) return boundary.watchViews(input);
        if (input.method === 'daemon.browser.view.list' && boundary.discoveryGate) await boundary.discoveryGate;
        if (input.method === 'daemon.browser.view.list' && boundary.discoveryRefusal) return boundary.discoveryRefusal;
        if (input.method === 'daemon.browser.view.list') return boundary.discoveryError
            ? { error: 'Browser prerequisite', errorCode: boundary.discoveryError }
            : { protocolVersion: 1, views: boundary.views };
        if (input.method === 'daemon.browser.context.dispatch') return { protocolVersion: 1, result: boundary.captureResult };
        if (input.method === RPC_METHODS.DAEMON_BROWSER_DIAGNOSTICS_SNAPSHOT && boundary.diagnosticsSnapshot) return boundary.diagnosticsSnapshot;
        if (input.method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START) {
            const { startRequest } = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse(input.payload);
            return { protocolVersion: 1, result: { ok: true, streamId: startRequest.streamId } };
        }
        throw new Error('offline');
    },
}));

const webStorage = installLocalStorageMock();
const webLocks = installWebLockManagerMock();
const network = await installSessionOpsNetworkBoundary();
const home = await network.addHome('https://browser-stream.test', 'browser-stream-account');
const serverId = home.id;
// Settle the real lazy transport graph during collection, then await admission below.
await import('@/sync/domains/machines/peer/mediation/stream/productionRoute');
await import('@/sync/domains/machines/peer/mediation/stream/relayStartRpc');
// Load the surface graph during collection, outside the measured frame loop.
const { BrowserSurfaceHost } = await import('../surfaces/BrowserSurfaceHost');
const { BrowserShell } = await import('../BrowserShell');
const { BrowserStreamedTarget } = await import('../adapters/BrowserStreamedTarget');
const { LiveStreamPlayer } = await import('@/components/stream/LiveStreamPlayer');
const { useSessionBrowserContextRuntime } = await import('@/components/sessions/browser/sessionBrowserContextRuntime');
const transferRuntime = await import('@/sync/domains/transfers/runtime/transferRuntime');
afterAll(async () => { await network.dispose(); webLocks.restore(); webStorage.restore(); });

async function waitForStreamAdmission(): Promise<void> {
    await act(async () => {
        await vi.waitFor(() => expect(boundary.requests).toContainEqual(expect.objectContaining({
            method: RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START,
        })));
    });
    await flushHookEffects();
}

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineLiveStreamRelaySocket', () => ({
    resolveServerScopedMachineLiveStreamRelaySocket: async () => boundary.socketFailure ? Promise.reject(boundary.socketFailure) : ({
        machineId: 'machine_1',
        viewerId: 'viewer_1',
        socketId: 'tab_1',
        onSocketIdChange: () => () => {},
        sendEnvelope: (envelope: unknown) => { boundary.sent.push(envelope); boundary.relaySend?.(envelope); },
        onEnvelope: (listener: (raw: unknown) => void) => {
            boundary.listeners.add(listener); return () => { boundary.listeners.delete(listener); };
        },
        disconnect: boundary.disconnect,
    }),
}));

const view = {
    browserSessionId: 'browser_session_1',
    viewId: 'view_1',
    target: { kind: 'externalUrl', targetId: 't', url: 'http://localhost:5173/login' },
    platform: 'web',
    adapterKind: 'chromiumSidecar',
    engineKind: 'streamedSurface',
    adapterCapabilities: buildBrowserAdapterCapabilities({
        adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
    }),
    currentUrl: 'http://localhost:5173/login', currentUrlExpiresAt: null, pendingUrl: null, title: null, faviconUrl: null,
    loadingState: 'idle', loadingProgress: null, navigationGeneration: 0, canGoBack: false, canGoForward: false,
    securityOrigin: null, lastError: null, openerViewId: null, adapterRefreshStatus: 'idle', adapterRefreshError: null,
} as unknown as BrowserControlViewState;

function daemonView(captureSource?: Record<string, unknown>, viewState = view) {
    return {
        browserSessionId: 'browser_session_1',
        viewId: 'view_1',
        sourceId: 'browser-view-key-1',
        target: view.target,
        platform: 'web',
        adapterKind: viewState.adapterKind,
        events: [BrowserEventV1Schema.parse({ kind: 'viewOpened', eventId: 'daemon-opened', occurredAt: 1,
            browserSessionId: view.browserSessionId, viewId: view.viewId, target: view.target,
            platform: view.platform, adapterKind: viewState.adapterKind, engineKind: viewState.engineKind,
            adapterCapabilities: viewState.adapterCapabilities, currentUrl: view.currentUrl })],
        ...(captureSource ? { captureSource } : {}),
    };
}

describe('useBrowserStreamedSurfaceRuntime', () => {
    it.each([
        [undefined, false, false, false],
        ['saved-profile', false, false, false],
        ['saved-profile', true, false, false],
        [deriveSessionBrowserProfileId(view.browserSessionId), false, false, false],
        [undefined, false, true, false],
        ['saved-profile', false, false, true],
        [undefined, false, false, false, true],
    ] as const)('reads a real restarted daemon page as closed, retaining its open command for recovery (%s, window=%s, new view=%s, renewal=%s, editor=%s)', async (profileId, asWindow, openNewView, renewWhileReopening, editor) => {
        const root = await mkdtemp(join(tmpdir(), 'browser-restart-'));
        const makeStore = () => createBrowserProfileStore({ storageRootDirectory: root,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
        if (profileId) await makeStore().registerPersistentProfile({ profileId, storageMode: 'user', owner: { kind: 'user', id: 'person' } });
        const profileDirectories: string[] = [];
        const makeDaemon = () => createProductBrowserSidecarControlAdapterFactory({ profileStore: makeStore(), platform: 'linux',
            localWindowHost: { platform: 'linux', env: { DISPLAY: ':0' }, uid: 1000,
                execute: async () => 'User=1000\nActive=yes\nRemote=no\nType=x11\nDisplay=:0\n' },
            resolveManagedCandidate: async () => ({ source: 'managedBrowserPackage', executablePath: '/managed/browser',
                available: true, discoveryKind: 'managedRuntime', provenance: { origin: 'managed_package',
                    pinnedVersion: '145.0.7632.6', channel: 'stable', integrityDigest: `sha256:${'a'.repeat(64)}`, license: 'BSD-3-Clause' } }),
            createLaunchOwnerFactory: input => {
                profileDirectories.push(input.profileDirectory);
                let closeProcess = () => {};
                return createBrowserSidecarLaunchOwnerControlAdapterFactory({ ...input,
                    // Only the OS/engine boundary is substituted; lifecycle and discovery are real.
                    spawnProcess: () => {
                        const child = new EventEmitter();
                        const stderr = new PassThrough();
                        closeProcess = () => { child.emit('exit', 0, null); };
                        return Object.assign(child, { pid: 123, stderr,
                            stdio: [null, null, stderr, new PassThrough(), new PassThrough()],
                            kill: () => { child.emit('exit', 0, 'SIGTERM'); return true; } });
                    },
                    connectTransport: async () => ({ transport: {
                        openPage: async () => ({ targetId: 'target', sessionId: 'page' }),
                        installPreparedRequests: async () => {},
                        dispatchPageCommand: async () => ({}), dispatchBrowserCommand: async command => {
                            if (command.method === 'Browser.close') closeProcess();
                            return { success: true };
                        },
                    } }),
                });
            },
        })({ machineId: 'machine_1' });
        const command = { kind: 'openView' as const, commandId: 'initial-open', focus: true, browserSessionId: view.browserSessionId,
            viewId: view.viewId, platform: 'web' as const, target: view.target, ...(profileId ? { profileId } : {}) };
        const original = await makeDaemon();
        if (!original.ok) throw new Error(original.errorCode);
        let restarted: Awaited<ReturnType<typeof makeDaemon>> | undefined;
        let hook: { unmount(): Promise<void> } | undefined;
        const releaseOpen = createDeferred<void>();
        let openIssued = false;
        try {
            if (editor) {
                const { emptyPageEditorRequestRules } = await import('@/sync/domains/browser/pageEdits/previewDelivery');
                const rules = emptyPageEditorRequestRules(new URL(view.currentUrl!).origin);
                expect(await original.requestRules.set(command.browserSessionId, rules, {
                    liveAnswers: true, readRecording: async () => { throw new Error('Empty live answers have no recording'); },
                })).toMatchObject({ ok: true });
            }
            if (asWindow) expect(await original.localWindow?.showAsWindow(command)).toMatchObject({ ok: true });
            else expect(await original.adapter.dispatchCommand(command)).toMatchObject({ status: 'dispatched' });
            await mkdir(join(profileDirectories[0]!, 'Default'), { recursive: true });
            await writeFile(join(profileDirectories[0]!, 'Default', 'Cookies'), 'retained sign-in fixture');
            await original.dispose?.();
            restarted = await makeDaemon();
            if (!restarted.ok) throw new Error(restarted.errorCode);
            const broker = createBrowserDaemonControlBroker();
            broker.registerAdapter(restarted.adapter);
            const routes = createBrowserDaemonControlRoutes({ broker });
            const execute = createBrowserDaemonRuntimeActionExecutor({ control: routes,
                featureGate: { isEnabled: () => true, refresh: async () => {} } });
            const agent = await execute({ actionId: 'browser.view.list', input: { machineId: 'machine_1',
                browserSessionId: view.browserSessionId }, context: { defaultSessionId: view.browserSessionId } });
            const { DaemonBrowserViewListResponseV1Schema } = await import('@happier-dev/protocol/browser/control/v1');
            const status = DaemonBrowserViewListResponseV1Schema.parse(agent);
            expect(routes.listViews('never-opened')).toEqual([]);
            const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
            boundary.views = routes.listViews('never-opened');
            const empty = await renderHook(() => useBrowserStreamedSurfaceRuntime({ view: null,
                browserSessionId: 'never-opened', machineId: 'machine_1', serverId }));
            try { await flushHookEffects(); expect(empty.getCurrent()).toBeNull(); }
            finally { await empty.unmount(); }
            boundary.views = status.views;
            boundary.watchViews = async ({ payload, signal }) => {
                // Older daemons support listing but omit push. Reopen's acknowledgement must
                // trigger discovery after the retained Account reader has rebound.
                if (renewWhileReopening) return { errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND, error: 'Unknown method' };
                const request = payload as { browserSessionId: string; knownViewIds: string[] };
                await broker.watchViews({ ...request, signal });
                return { protocolVersion: 1, views: routes.listViews(view.browserSessionId) };
            };
            let retainedState = applyBrowserControlEvent(createBrowserControlState(), daemonView().events[0]);
            const rendered = await renderHook(({ selectedView, interactionEnabled }: { selectedView: typeof view | null; interactionEnabled?: boolean }) => useBrowserStreamedSurfaceRuntime({ view: selectedView,
                browserSessionId: view.browserSessionId, machineId: 'machine_1', serverId, interactionEnabled,
                onBrowserEvent: event => { retainedState = applyBrowserControlEvent(retainedState, event); } }), { initialProps: { selectedView: view } });
            hook = rendered;
            await flushHookEffects();
            if (editor) {
                expect(status.views).toEqual([]);
                const { BrowserStreamedTarget } = await import('../adapters/BrowserStreamedTarget');
                const { t } = await import('@/text');
                const screen = await renderScreen(<BrowserStreamedTarget runtime={rendered.getCurrent()} agentName="" agentless testID="lost-editor" />);
                try {
                    const card = screen.findByType(SurfaceStateCard);
                    expect(card.props.reason).toBe(t('browserPresence.stream.endedBody'));
                    expect(card.props.action).toBeDefined();
                    expect(card.props.diagnosticCode).toBeUndefined();
                } finally {
                    await screen.unmount();
                }
                return;
            }
            expect(rendered.getCurrent()).toMatchObject({ closedAfterRestart: command, playerState: null });
            expect(status.views).toMatchObject([{ closedAfterRestart: command }]);
            // Somebody who may only watch sees that the page is closed, without a button that would be refused.
            await rendered.rerender({ selectedView: view, interactionEnabled: false });
            expect(rendered.getCurrent()).toMatchObject({ closedAfterRestart: command });
            expect(rendered.getCurrent()?.onReopen).toBeUndefined();
            expect(rendered.getCurrent()?.onRetry).toBeUndefined();
            await rendered.rerender({ selectedView: view });
            expect(rendered.getCurrent()?.input).toBeUndefined();
            expect(retainedState.viewsById[view.viewId]).toMatchObject({
                viewId: view.viewId, lastError: 'daemon_restarted',
            });
            const activeDaemon = restarted;
            const checkRefusal = !profileId && !asWindow && !openNewView && !renewWhileReopening;
            let refusal: 'browser_limit_reached' | 'sandbox_unavailable' | null = checkRefusal ? 'browser_limit_reached' : null;
            const limitReason = 'Browser limit reached. Close a browser or raise the limit in Machine Guard, then retry.';
            boundary.actionDispatch = async (actionId, input) => {
                if (actionId === 'browser.sandbox.install') {
                    expect(input).toEqual({ machineId: 'machine_1' });
                    refusal = null;
                    return { status: 'installed' };
                }
                if (refusal) return {
                    v: 1, commandId: (input as typeof command).commandId, status: 'failed', adapterKind: 'chromiumSidecar',
                    completion: 'known', error: { code: refusal,
                        message: refusal === 'browser_limit_reached' ? limitReason : 'Managed Chromium sandbox is unavailable.', retryable: true },
                };
                if (renewWhileReopening) {
                    openIssued = true;
                    await releaseOpen.promise;
                }
                const result = await execute({ actionId: RuntimeActionIdV1Schema.parse(actionId), input,
                    context: { defaultSessionId: view.browserSessionId, surface: 'ui', authority: 'present_user' } });
                boundary.views = routes.listViews(view.browserSessionId);
                return result;
            };
            const signInId = 'browser-reopen';
            const originalCredentials = { token: createAccountTokenForTests(home.accountId, { currentAccount: true, signInId }),
                refreshCredential: 'browser-reopen-refresh' };
            const successor = { token: createAccountTokenForTests(home.accountId, { currentAccount: true, signInId,
                expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 60 }), refreshCredential: 'browser-reopen-next-refresh' };
            const actionHome = await network.addHome(home.serverUrl, home.accountId, {
                serverIdentityId: 'srv_browser_stream', ...(renewWhileReopening ? { credentials: originalCredentials } : {}),
            });
            const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
            await restoreServerAccountForTest({ serverUrl: home.serverUrl, serverIdentityId: 'srv_browser_stream',
                credentials: renewWhileReopening ? originalCredentials : { token: actionHome.token }, request: network.request });
            const { BrowserLaunchpad, resolveAgentBrowserPrerequisite } = await import('../launchpad/BrowserLaunchpad');
            const recovery = rendered.getCurrent();
            const screen = await renderScreen(<BrowserLaunchpad rows={[]} platform="web"
                agentBrowser={resolveAgentBrowserPrerequisite(recovery, null, undefined)} />);
            try {
                const card = screen.findByType(SurfaceStateCard);
                expect(card.props.action).toBeDefined();
                if (checkRefusal) {
                    const { Modal } = await import('@/modal');
                    const { t } = await import('@/text');
                    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
                    try {
                        await act(async () => { await card.props.action.onPress(); });
                        expect(network.httpRequests.filter(request => new URL(request.url).pathname === '/v1/actions/browser.view.open')).toHaveLength(1);
                        expect(alert.mock.calls.at(-1)?.[1]).toBe(limitReason);
                        expect(rendered.getCurrent()?.closedAfterRestart).toBeDefined();
                        refusal = 'sandbox_unavailable';
                        await act(async () => { await card.props.action.onPress(); });
                        const allow = alert.mock.calls.at(-1)?.[2]?.find(button => button.text === t('browserPresence.stream.sandboxAllow'));
                        expect(allow).toBeDefined();
                        await act(async () => { await allow?.onPress?.(); });
                        expect(refusal).toBeNull();
                    } finally {
                        alert.mockRestore();
                    }
                }
                if (renewWhileReopening) {
                    const { subscribeHomeCredentialMutations } = await import('@/auth/storage/tokenStorage');
                    const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
                    const { retryServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
                    const { normalizeCredentialScopeServerId } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
                    const scopeId = normalizeCredentialScopeServerId(actionHome.id);
                    // Every test starts with its own device storage; the one installed during collection isn't read here.
                    const deviceStorage = globalThis.localStorage;
                    const credentialKey = Array.from({ length: deviceStorage.length }, (_, index) => deviceStorage.key(index))
                        .find(key => key && deviceStorage.getItem(key)?.includes(originalCredentials.token));
                    if (!credentialKey) throw new Error('The saved Browser sign-in is missing');
                    let unavailable = false;
                    const unsubscribe = subscribeHomeCredentialMutations(event => {
                        if (event.kind === 'credentials_set' && event.credentials?.token === successor.token) unavailable = true;
                    });
                    const readStored = deviceStorage.getItem.bind(deviceStorage);
                    const storageRead = vi.spyOn(deviceStorage, 'getItem').mockImplementation(key => {
                        if (unavailable && key === credentialKey) throw new Error('Browser credential storage unavailable');
                        return readStored(key);
                    });
                    boundary.renewal = { predecessorRefresh: originalCredentials.refreshCredential, ...successor };
                    const reopen = Promise.resolve(card.props.action.onPress());
                    void reopen.catch(() => {});
                    try {
                        await vi.waitFor(() => expect(openIssued).toBe(true));
                        expect(profileDirectories).toHaveLength(1);
                        await act(async () => {
                            const renewed = await refreshStoredCredentialsForServer({
                                serverUrl: home.serverUrl, serverId: scopeId, credentials: originalCredentials, force: true,
                            });
                            expect(renewed?.token === successor.token).toBe(true);
                        });
                        expect(rendered.getCurrent()?.closedAfterRestart).toBeUndefined();
                        unavailable = false;
                        await act(async () => retryServerCredentialAccountScope(scopeId));
                        await waitForTestEvent(rendered.subscribe, rendered.getCurrent, runtime => Boolean(runtime?.closedAfterRestart));
                        expect(profileDirectories).toHaveLength(1);
                        await act(async () => { releaseOpen.resolve(); await reopen; });
                        await vi.waitFor(() => expect(activeDaemon.adapter.listViews?.(view.browserSessionId)).toHaveLength(1));
                        const requests = network.httpRequests.filter(request => request.method === 'POST'
                            && new URL(request.url).pathname === '/v1/actions/browser.view.open');
                        expect(requests.map(request => request.token === 'Bearer ' + originalCredentials.token)).toEqual([true]);
                    } finally {
                        unsubscribe();
                        storageRead.mockRestore();
                        releaseOpen.resolve();
                        await reopen.catch(() => undefined);
                    }
                } else if (!checkRefusal) await act(async () => {
                    if (openNewView) {
                        await boundary.actionDispatch?.('browser.view.open', { ...command, commandId: 'new-open',
                            viewId: 'new-view', target: { kind: 'externalUrl', targetId: 'new-target', url: 'https://new.example.com/' } });
                    } else await card.props.action.onPress();
                });
                if (openNewView) await rendered.rerender({ selectedView: { ...view, viewId: 'new-view' } });
                expect(profileDirectories).toHaveLength(2);
                expect(profileDirectories[1]).toBe(profileDirectories[0]);
                expect(await readFile(join(profileDirectories[1]!, 'Default', 'Cookies'), 'utf8')).toBe('retained sign-in fixture');
                expect(activeDaemon.adapter.listViews?.(view.browserSessionId)).toHaveLength(1);
                if (openNewView) expect(activeDaemon.adapter.listTerminalViews?.(view.browserSessionId)).toEqual([]);
                await flushHookEffects();
                expect(rendered.getCurrent()?.closedAfterRestart).toBeUndefined();
                expect(await activeDaemon.adapter.dispatchCommand({ kind: 'closeView', commandId: 'close',
                    browserSessionId: view.browserSessionId, viewId: openNewView ? 'new-view' : view.viewId })).toMatchObject({ status: 'dispatched' });
                await activeDaemon.dispose?.();
                const closed = await makeDaemon();
                if (!closed.ok) throw new Error(closed.errorCode);
                try { expect(closed.adapter.listTerminalViews?.(view.browserSessionId)).toEqual([]); }
                finally { await closed.dispose?.(); }
            } finally { await screen.unmount(); }
        } finally {
            await hook?.unmount();
            boundary.watchViews = null;
            boundary.renewal = null;
            if (restarted?.ok) await restarted.dispose?.();
            await original.dispose?.();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('rediscovers the Session view when its Machine recovers, without reads for unrelated recovery', async () => {
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const { clearMachineRequestReachabilityForMachine } = await import('@/sync/domains/machines/reachability/machineReachability');
        boundary.discoveryError = 'request_failed';
        let state = createBrowserControlState();
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({
            browserSessionId: view.browserSessionId, view: state.viewsById[view.viewId] ?? null,
            machineId: 'machine_1', serverId,
            onBrowserEvent: event => { state = applyBrowserControlEvent(state, event); },
        }));
        try {
            await flushHookEffects();
            const requests = boundary.requests.length;
            await act(async () => { clearMachineRequestReachabilityForMachine({ serverId, accountId: home.accountId }, 'other'); });
            await flushHookEffects();
            expect(boundary.requests).toHaveLength(requests);
            boundary.discoveryError = null;
            boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
                supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
            await act(async () => { clearMachineRequestReachabilityForMachine({ serverId, accountId: home.accountId }, 'machine_1'); });
            await flushHookEffects();
            expect(state.viewsById[view.viewId]).toMatchObject({ engineKind: 'streamedSurface' });
        } finally { await hook.unmount(); }
    });
    it('reopens a closed page through the Session for somebody it is shared with, never on their own device', async () => {
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const command = { kind: 'openView', commandId: 'first-open', browserSessionId: view.browserSessionId, viewId: view.viewId,
            platform: 'web', target: view.target, focus: true };
        const closed = { protocolVersion: 1, machineId: 'machine_1', views: [{ ...daemonView(), sourceId: 'restarted:view_1',
            closedAfterRestart: command, events: [] }] };
        network.setRpcAckResponder(async request => request.method === RPC_METHODS.DAEMON_BROWSER_VIEW_LIST ? { ok: true, result: closed }
            : request.method === RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH ? { ok: true, result: { protocolVersion: 1,
                result: { v: 1, commandId: 'any', status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] } } }
            : { ok: false, error: 'RPC method not found', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({
            view, sessionRpcSessionId: view.browserSessionId, sessionMachineId: 'machine_1', serverId,
        }));
        try {
            await act(async () => { await vi.waitFor(() => expect(hook.getCurrent()?.onReopen).toBeDefined()); });
            await act(async () => { await hook.getCurrent()?.onReopen?.(); });
            const sent = network.requests.filter(request => request.method === RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH);
            expect(sent).toHaveLength(1);
            expect(sent[0]!.targetId).toBe(view.browserSessionId);
        } finally {
            await hook.unmount();
            network.setRpcAckResponder(async () => ({ ok: false, error: 'RPC method not found', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }));
        }
    });
    it('shows a page opened again while the daemon was still telling that it was closed', async () => {
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const command = { kind: 'openView', commandId: 'first-open', browserSessionId: view.browserSessionId, viewId: view.viewId,
            platform: 'web', target: view.target, focus: true };
        boundary.views = [{ ...daemonView(), sourceId: 'restarted:view_1', closedAfterRestart: command, events: [] }];
        // The page opened before this watch began, and the watch only knows pages by their id.
        boundary.watchViews = () => new Promise(() => {});
        const hook = await renderHook(({ shown }: { shown: typeof view | null }) => useBrowserStreamedSurfaceRuntime({
            view: shown, browserSessionId: view.browserSessionId, machineId: 'machine_1', serverId }), { initialProps: { shown: null } });
        try {
            await flushHookEffects();
            expect(hook.getCurrent()).toMatchObject({ closedAfterRestart: command });
            boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
                supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
            await hook.rerender({ shown: view });
            await waitForStreamAdmission();
            expect(hook.getCurrent()?.closedAfterRestart).toBeUndefined();
        } finally {
            await hook.unmount();
            boundary.watchViews = null;
        }
    });
    it('tells somebody the Session is shared with that its Machine is offline, and looks again when it is back', async () => {
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const { clearMachineRequestReachabilityForMachine } = await import('@/sync/domains/machines/reachability/machineReachability');
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({
            view, sessionRpcSessionId: 'shared_session', sessionMachineId: 'machine_1', serverId,
        }));
        try {
            // Nothing serves the Session's Machine: the Home answers that no such method is registered.
            await act(async () => { await vi.waitFor(() => expect(hook.getCurrent()?.unavailableReason).toBe('unavailable')); });
            const card = await renderScreen(<BrowserStreamedTarget runtime={hook.getCurrent()} agentName="Kilo" testID="page" />);
            expect(card.getTextContent()).toContain('This machine is offline');
            expect(card.getTextContent()).not.toContain('Kilo');
            await card.unmount();
            const lists = () => network.requests.filter(request => request.method === RPC_METHODS.DAEMON_BROWSER_VIEW_LIST).length;
            const before = lists();
            await act(async () => { clearMachineRequestReachabilityForMachine({ serverId, accountId: home.accountId }, 'machine_1'); });
            await act(async () => { await vi.waitFor(() => expect(lists()).toBeGreaterThan(before)); });
        } finally { await hook.unmount(); }
    });
    it('keeps the displayed Session Browser page stopped when discovery reports its restart retirement', async () => {
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { closeMountedDetailsTabs, detailsTabNavigationKey, DetailsTabLifetimeScope } =
            await import('@/components/appShell/panes/details/workspace/detailsTabLifetime');
        const live = daemonView();
        const command = { kind: 'openView', commandId: 'original-open', browserSessionId: view.browserSessionId,
            viewId: view.viewId, platform: 'web', target: view.target, focus: true };
        const retired = { ...live, sourceId: 'restarted:view_1', closedAfterRestart: command, events: [
            { kind: 'viewClosed', eventId: 'restarted:view_1', browserSessionId: view.browserSessionId,
                viewId: view.viewId, occurredAt: 2, reasonCode: 'daemon_restarted' },
        ] };
        const watch = createDeferred<unknown>();
        boundary.views = [live];
        boundary.watchViews = async () => watch.promise;
        const screen = await renderScreen(<AppPaneProvider>
            <DetailsTabLifetimeScope scopeId="browser-session" tabKey="restart-page">
                <BrowserSurfaceHost browserSessionId={view.browserSessionId} platform="web"
                    initialBrowserState={applyBrowserControlEvent(createBrowserControlState(), live.events[0])}
                    pluginBrowserActionContext={{ sessionId: 'coding-session', machineId: 'machine_1', serverId }}
                    policy={{ browserEnabled: true, viewTargetsEnabled: true }} />
            </DetailsTabLifetimeScope>
        </AppPaneProvider>);
        try {
            await flushHookEffects();
            // The old Machine transport ends its watch. Its replacement serves the retained page to the existing tab.
            await act(async () => watch.resolve({ error: 'Machine disconnected', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }));
            boundary.views = [retired];
            const retry = screen.findByType(SurfaceStateCard).props.action;
            expect(retry).toBeDefined();
            await act(async () => retry.onPress());
            await flushHookEffects();
            expect(screen.findByType(BrowserShell).props.viewId).toBe(view.viewId);
            expect(screen.findByType(SurfaceStateCard).props.action?.onPress).toBeTypeOf('function');
            const finishClose = vi.fn();
            await act(async () => {
                await closeMountedDetailsTabs([detailsTabNavigationKey('browser-session', 'restart-page')], finishClose);
            });
            expect(finishClose).toHaveBeenCalledOnce();
        } finally { await screen.unmount(); }
    });

    it.each(['retry', 'reload', 'address'] as const)('reopens the displayed page through %s when discovery only knows an older page', async (entry) => {
        const previousUrl = 'http://localhost:5173/previous';
        const enteredUrl = 'http://localhost:5173/entered';
        const olderTarget = { kind: 'externalUrl', targetId: 'older', url: 'http://localhost:5173/older' };
        const live = daemonView();
        const opened = live.events[0];
        if (opened?.kind !== 'viewOpened') throw new Error('Expected the daemon opening event');
        const reopenedSourceId = 'reopened';
        const capture = { v: 1, sourceId: reopenedSourceId, sourceKind: 'browser', supportedCodecs: ['image.mjpeg'],
            inputMode: 'shared', sidebands: [], health: { status: 'available' } };
        const retired = { ...live, viewId: 'older', sourceId: 'restarted:older', target: olderTarget,
            closedAfterRestart: { kind: 'openView', commandId: 'old-open', browserSessionId: view.browserSessionId,
                viewId: 'older', platform: 'web', target: olderTarget, focus: true },
            events: [{ kind: 'viewClosed', eventId: 'restarted:older', browserSessionId: view.browserSessionId,
                viewId: 'older', occurredAt: 2, reasonCode: 'daemon_restarted' }],
        };
        boundary.views = [retired];
        const sent: { actionId: string; input: unknown }[] = [];
        boundary.actionDispatch = async (actionId, input) => {
            sent.push({ actionId, input });
            const { BrowserOpenViewCommandV1Schema } = await import('@happier-dev/protocol/browser/control/v1');
            const command = BrowserOpenViewCommandV1Schema.parse(input);
            boundary.views = [{ ...live, sourceId: reopenedSourceId, captureSource: capture, target: command.target, events: [
                { ...opened, target: command.target, currentUrl: command.target.kind === 'externalUrl' ? command.target.url : undefined,
                    eventId: 'reopened-view' },
            ] }];
            if (entry === 'retry') throw new TypeError('Open response lost');
            return { v: 1, commandId: command.commandId, status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] };
        };
        const actionHome = await network.addHome(home.serverUrl, home.accountId, { serverIdentityId: 'srv_browser_stream' });
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        await restoreServerAccountForTest({ serverUrl: home.serverUrl, serverIdentityId: 'srv_browser_stream',
            credentials: { token: actionHome.token }, request: network.request });
        const state = applyBrowserControlEvent(
            applyBrowserControlEvent(createBrowserControlState(), { ...opened, kind: 'viewOpened', viewId: 'older',
                target: olderTarget, eventId: 'older-view' }),
            { ...opened, kind: 'viewOpened', currentUrl: previousUrl });
        // The tab opened on the displayed page before learning there was another view in the Session.
        const initialBrowserState = { ...state, viewsById: {
            [view.viewId]: state.viewsById[view.viewId]!, older: state.viewsById.older!,
        } };
        const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
            <BrowserSurfaceHost browserSessionId={view.browserSessionId} platform="web" testID="restart-browser"
                initialBrowserState={initialBrowserState}
                pluginBrowserActionContext={{ sessionId: view.browserSessionId, machineId: 'machine_1', serverId }}
                policy={{ browserEnabled: true, viewTargetsEnabled: true }} />
        </PluginSurfaceFocusEligibilityProvider>);
        try {
            await flushHookEffects();
            expect(screen.findByType(BrowserShell).props.viewId).toBe(view.viewId);
            if (entry === 'retry') {
                const action = screen.findByType(SurfaceStateCard).props.action;
                await act(async () => { await action.onPress(); });
            } else if (entry === 'reload') {
                await screen.pressByTestIdAsync('restart-browser-reload');
            } else {
                const address = () => screen.findHostByTestId('restart-browser-address')!;
                await act(async () => { await invokeTestInstanceHandler(address(), 'onChangeText', enteredUrl); });
                await act(async () => { await invokeTestInstanceHandler(address(), 'onSubmitEditing'); });
            }
            await flushHookEffects();
            const expectedUrl = entry === 'address' ? enteredUrl : previousUrl;
            expect(sent, JSON.stringify(network.httpRequests.map(request => ({
                method: request.method, path: new URL(request.url).pathname,
            })))).toEqual([{ actionId: 'browser.view.open', input: expect.objectContaining({
                browserSessionId: view.browserSessionId, viewId: view.viewId, target: expect.objectContaining({ url: expectedUrl }),
            }) }]);
            expect(screen.findByType(BrowserShell).props.viewId).toBe(view.viewId);
            const lists = boundary.requests.filter(request =>
                (request as { method: string }).method === RPC_METHODS.DAEMON_BROWSER_VIEW_LIST);
            expect(lists).toHaveLength(2);
            expect(screen.findByType(BrowserShell).props.state.viewsById[view.viewId]).toMatchObject({ currentUrl: expectedUrl });
        } finally { await screen.unmount(); }
    });

    it('rehydrates the daemon view after a launchpad host resets its empty seed', async () => {
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        const render = (surfaceKey: string) => <BrowserSurfaceHost
            browserSessionId="launchpad" platform="web" surfaceKey={surfaceKey}
            initialBrowserState={createBrowserControlState()}
            pluginBrowserActionContext={{ sessionId: view.browserSessionId, machineId: 'machine_1', serverId }}
            policy={{ browserEnabled: true, viewTargetsEnabled: true }} />;
        const screen = await renderScreen(render('resolving'));
        try {
            await flushHookEffects({ cycles: 6, turns: 6 });
            expect(screen.findByType(BrowserShell).props.state.viewsById[view.viewId]).toBeDefined();
            await screen.update(render('resolved'));
            await flushHookEffects({ cycles: 6, turns: 6 });
            expect(screen.findByType(BrowserShell).props.state.viewsById[view.viewId]).toMatchObject({
                browserSessionId: view.browserSessionId, engineKind: 'streamedSurface',
            });
        } finally { await screen.unmount(); }
    });
    it('adopts daemon-opened views through scoped change push and releases hidden observation without polling', async () => {
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const broker = createBrowserDaemonControlBroker();
        const transport = { openPage: async () => ({ targetId: 'push-page', sessionId: 'push-cdp' }),
            dispatchPageCommand: async () => ({}), dispatchBrowserCommand: async () => ({}) };
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'push-session', sidecarId: 'push-sidecar', transport });
        const unrelated = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'other-session', sidecarId: 'other-sidecar', transport });
        broker.registerAdapter(adapter);
        let active = 0;
        const snapshot = () => broker.listViews('push-session').map(view => ({ ...view, captureSource: {
            v: 1, sourceId: view.sourceId, sourceKind: 'browser', supportedCodecs: ['image.mjpeg'],
            inputMode: 'shared', sidebands: [], health: { status: 'available' },
        } }));
        boundary.views = [];
        boundary.watchViews = async ({ payload, signal }) => {
            const request = payload as { browserSessionId: string; knownViewIds: string[] };
            expect(request.browserSessionId).toBe('push-session');
            active += 1;
            try {
                await broker.watchViews({ ...request, signal });
                return { protocolVersion: 1, views: snapshot() };
            } finally { active -= 1; }
        };
        let state = createBrowserControlState();
        const hook = await renderHook(({ enabled, view }: { enabled: boolean; view: BrowserControlViewState | null }) => useBrowserStreamedSurfaceRuntime({
            browserSessionId: 'push-session', view, machineId: 'machine_1', serverId, enabled,
            onBrowserEvent: event => { state = applyBrowserControlEvent(state, event); },
        }), { initialProps: { enabled: true, view: null } });
        try {
            await flushHookEffects();
            const requestsBefore = boundary.requests.length;
            broker.registerAdapter(unrelated);
            await unrelated.dispatchCommand({ kind: 'openView', commandId: 'unrelated-open', browserSessionId: 'other-session',
                viewId: 'other-view', platform: 'web', target: { kind: 'externalUrl', targetId: 'other', url: 'https://other.test' } });
            await flushHookEffects();
            expect(boundary.requests).toHaveLength(requestsBefore);
            await act(async () => { await adapter.dispatchCommand({ kind: 'openView', commandId: 'approved-open',
                browserSessionId: 'push-session', viewId: 'approved-view', platform: 'web',
                target: { kind: 'externalUrl', targetId: 'approved', url: 'https://approved.test' } }); });
            await flushHookEffects();
            expect(state.viewsById['approved-view']).toMatchObject({ browserSessionId: 'push-session', engineKind: 'streamedSurface' });
            expect(active).toBe(1);
            expect(boundary.requests).toContainEqual(expect.objectContaining({ method: RPC_METHODS.DAEMON_BROWSER_VIEW_WATCH,
                machineId: 'machine_1', serverId, accountId: home.accountId, operationTimeoutMs: null }));
            expect(boundary.requests.filter(request => (request as { method: string }).method === RPC_METHODS.DAEMON_BROWSER_VIEW_LIST)).toHaveLength(1);
            expect(boundary.requests.filter(request => (request as { method: string }).method === 'daemon.browser.view.watch')).toHaveLength(2);
            await hook.rerender({ enabled: true, view: state.viewsById['approved-view']! });
            await flushHookEffects();
            expect(boundary.requests.filter(request => (request as { method: string }).method === RPC_METHODS.DAEMON_BROWSER_VIEW_LIST)).toHaveLength(1);
            expect(boundary.requests.filter(request => (request as { method: string }).method === 'daemon.browser.view.watch')).toHaveLength(2);
            expect(boundary.requests).toContainEqual(expect.objectContaining({ method: RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START }));
            await hook.rerender({ enabled: false, view: state.viewsById['approved-view']! });
            await flushHookEffects();
            expect(active).toBe(0);
            const requestsWhileHidden = boundary.requests.length;
            await adapter.dispatchCommand({ kind: 'closeView', commandId: 'hidden-close', browserSessionId: 'push-session', viewId: 'approved-view' });
            await flushHookEffects();
            expect(boundary.requests).toHaveLength(requestsWhileHidden);
        } finally { await hook.unmount(); boundary.watchViews = null; adapter.dispose(); unrelated.dispose(); }
    });
    it('reads the launchpad feeds only when the Browser tab consumes them', async () => {
        const { BrowserDetailsSurface } = await import('../surfaces/browserDetailsSurfaceRenderer');
        const external = { kind: 'externalUrl' as const, targetId: 'docs', url: 'https://docs.test' };
        const render = (launchpad: boolean) => <BrowserDetailsSurface
            resource={launchpad ? { kind: 'browserSurface', mode: 'launchpad' } : { kind: 'browserSurface', target: external }}
            presentationSlotId="feed-demand" machineId="feed-machine" serverId={serverId} />;
        const screen = await renderScreen(render(false));
        const feedRequests = () => boundary.requests.filter(request => {
            const method = (request as { method: string }).method;
            return method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT || method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT;
        });
        try {
            await flushHookEffects();
            expect(feedRequests()).toHaveLength(0);
            await screen.update(render(true));
            await flushHookEffects();
            expect(feedRequests().filter(request => (request as { method: string }).method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT)).toHaveLength(1);
            expect(feedRequests().some(request => (request as { method: string }).method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT)).toBe(true);
            expect(screen.root.findByType(BrowserSurfaceHost).props.localServiceTargets).toMatchObject([{ id: 'feed-service' }]);
            const launchpadReads = feedRequests().length;
            await screen.update(render(false));
            await flushHookEffects();
            expect(feedRequests()).toHaveLength(launchpadReads);
        } finally { await screen.unmount(); }
    });
    beforeEach(async () => {
        network.resetRequests();
        await network.addHome(home.serverUrl, home.accountId);
        network.setHttpResponder(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 && boundary.renewal) {
                const input = AccountRefreshCredentialRequestV1Schema.parse(JSON.parse(String(init?.body)));
                const { predecessorRefresh, token, refreshCredential } = boundary.renewal;
                return input.refreshCredential === predecessorRefresh ? Response.json({ token, refreshCredential })
                    : Response.json({ error: 'invalid_refresh_credential' }, { status: 401 });
            }
            if (path === '/v1/account/profile') {
                const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
                return Response.json(AccountProfileSchema.parse({ id: home.accountId }));
            }
            if (path !== '/v2/sessions/read-batch' && /^\/v2\/sessions\/[^/]+$/.test(path)) {
                const { createSessionAccessFixture, createSessionFixture, createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
                return Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({
                    id: decodeURIComponent(path.slice('/v2/sessions/'.length)), metadataLayoutVersion: 1,
                    metadata: null, ownerMetadataView: null, access: createSessionAccessFixture('edit'),
                })));
            }
            if (path === '/v1/machines/read-batch') {
                const { createMachineReadBatchResponseFixture, createPlainMachineRowFixture,
                    createPlainSharedMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
                return createMachineReadBatchResponseFixture(init?.body, id => boundary.sharedViewer
                    ? createPlainSharedMachineRowFixture({ id, custodianAccountId: 'machine-owner', role: boundary.sharedViewer })
                    : createPlainMachineRowFixture({ id, accountId: home.accountId }));
            }
            if (boundary.actionDispatch && /^\/v1\/actions\/browser\.(goBack|goForward|reload|stop|navigate|view\.open|sandbox\.install)$/.test(path)) {
                const { ExternalActionRequestEnvelopeV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(String(init?.body)));
                return Response.json({ v: 1, actionId: path.slice('/v1/actions/'.length), requestId: envelope.requestId,
                    execution: { ok: true, result: await boundary.actionDispatch(path.slice('/v1/actions/'.length), envelope.input) } });
            }
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                const base = createRootLayoutFeaturesResponse();
                return Response.json(createRootLayoutFeaturesResponse({
                    features: { machines: { ...base.features.machines, enabled: true,
                        liveStream: { enabled: true, directPeer: { enabled: false }, serverRouted: { enabled: true } } },
                        ...(boundary.actionDispatch ? { browser: { enabled: true, internal: { enabled: true },
                            sidecar: { enabled: true }, viewTargets: { enabled: true }, diagnostics: { enabled: true } } } : {}) },
                    capabilities: { machines: { ...base.capabilities.machines,
                        liveStream: { serverRouted: { caps: {}, disabledReason: null } } } },
                }));
            }
            if (path !== '/v1/machines/peer/mediation/route-grants') return null;
            const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
            if (boundary.sharedViewer && !request.sourceAdmission) return Response.json({ ok: false, reasonCode: 'route_unavailable' });
            const admittedSource = request.sourceAdmission ? MachineLiveStreamSourceAdmissionV1Schema.parse(request.sourceAdmission) : null;
            const scope = DirectRouteGrantScopeV1Schema.parse(request.scope);
            if (scope.kind !== 'live_stream') throw new Error('Expected a live-stream grant');
            const { kind: _kind, ...streamScope } = scope;
            const now = Date.now();
            return Response.json({ ok: true, relayAuthorization: MachineLiveStreamRelayAuthorizationV1Schema.parse({
                payload: { v: boundary.sharedViewer ? 2 : 1, grantId: `grant:${scope.streamId}`, accountId: admittedSource?.payload.accountId ?? home.accountId,
                    ...(boundary.sharedViewer ? { viewerAccountId: home.accountId, sourceMachineInstallationId: 'installation',
                        personalSourceAdmission: admittedSource?.payload.liveStreamSourceAdmission } : {}),
                    ...(boundary.sessionBrowserAccess ? { sessionBrowserAccess: boundary.sessionBrowserAccess } : {}),
                    sourceMachineId: request.machineId, targetMachineId: request.targetMachineId,
                    flowKind: 'live_stream', routeKind: 'server_relay', ...streamScope,
                    ...(boundary.maxFrameBytes ? { maxFrameBytes: boundary.maxFrameBytes } : {}),
                    viewerSocketId: request.viewerSocketId, codecId: request.codecId, viewerCodecs: request.viewerCodecs,
                    iat: now, exp: now + DIRECT_ROUTE_GRANT_TTL_MS.serverRelayedLiveStream,
                    aud: 'happier-live-stream-relay-authorization' },
                signature: { keyId: 'network-boundary', alg: 'ml-dsa-65', valueBase64Url: 'AbCdEf012_-' },
            }) });
        });
        boundary.views = [];
        boundary.sent = [];
        boundary.listeners.clear();
        boundary.requests = [];
        boundary.captureResult = null;
        boundary.diagnosticsSnapshot = null;
        boundary.actionDispatch = null;
        boundary.renewal = null;
        boundary.discoveryError = null;
        boundary.discoveryRefusal = null;
        boundary.discoveryGate = null;
        boundary.watchViews = null;
        boundary.disconnect.mockClear();
        boundary.relaySend = null;
        boundary.maxFrameBytes = undefined;
        boundary.sourceAdmission = null;
        boundary.startRelay = null;
        boundary.sharedViewer = false;
        boundary.sessionBrowserAccess = null;
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        storage.getState().applyMachines([createMachineFixture({ id: 'machine_1', storageMode: 'plain' })],
            false, { sourceServerId: serverId });
    });

    it('renders the advertised daemon source when opened through the canonical workspace target', async () => {
        const { BrowserDaemonViewV1Schema } = await import('@happier-dev/protocol/browser/control/v1');
        const { resolveBrowserDaemonStreamTarget } = await import('@/sync/domains/browser/store');
        const { resolveBrowserViewTargetOpen } = await import('../surfaces/openBrowserTargetInWorkspace');
        const { applyOpenDetailsTab, createEmptyPaneDetailsState } = await import('@/components/appShell/panes/details/workspace/detailsWorkspaceReducer');
        const { readBrowserViewDetailsResource } = await import('../surfaces/browserSurfaceDetailsTabModel');
        const candidate = BrowserDaemonViewV1Schema.parse(daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } }));
        boundary.views = [candidate];
        const target = resolveBrowserDaemonStreamTarget(candidate);
        if (!target) throw new Error('Daemon source missing');
        const opened = resolveBrowserViewTargetOpen({ scope: 'sessionDetails', platform: 'web',
            browserFeatureDecision: { featureId: 'browser', state: 'enabled', blockedBy: null,
                blockerCode: 'none', diagnostics: [], evaluatedAt: 1, scope: { scopeKind: 'runtime' } },
        }, target);
        const openedView = opened.seededState.viewsById[opened.viewId];
        if (!openedView) throw new Error('Workspace view missing');
        const restored = readBrowserViewDetailsResource(JSON.parse(JSON.stringify(opened.tab.resource)));
        expect(restored).toMatchObject({ browserSessionId: candidate.browserSessionId, viewId: candidate.viewId, target });
        const firstOpen = applyOpenDetailsTab(createEmptyPaneDetailsState(), { tab: opened.tab, openAs: 'default' });
        const reopened = resolveBrowserViewTargetOpen({ scope: 'sessionDetails', platform: 'web' }, target);
        const secondOpen = applyOpenDetailsTab(firstOpen, { tab: reopened.tab, openAs: 'default' });
        expect(Object.values(secondOpen.tabsByKey)).toHaveLength(1);
        expect(secondOpen.tabsByKey[opened.tab.key]?.resource).toEqual(restored);
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({ view: openedView, machineId: 'machine_1', serverId }));
        try {
            await flushHookEffects({ cycles: 6, turns: 6 });
            expect(boundary.requests).toContainEqual(expect.objectContaining({
                method: RPC_METHODS.DAEMON_BROWSER_VIEW_LIST,
                payload: { machineId: 'machine_1', browserSessionId: candidate.browserSessionId },
            }));
            await waitForStreamAdmission();
            const streamId = hook.getCurrent()?.input?.streamId;
            expect(hook.getCurrent()?.input?.sourceId).toBe(candidate.sourceId);
            if (!streamId) throw new Error('Workspace source was not admitted');
            const bytes = new Uint8Array([1, 2, 3]);
            const envelope: MachineLiveStreamRelayEnvelopeV1 = { v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1',
                message: { kind: 'frame', frame: { v: 1, streamId, sequence: 1, timestampMs: 1,
                    codecId: 'image.mjpeg', payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64',
                    payloadBase64: encodeBase64(bytes), payloadSizeBytes: bytes.byteLength } } };
            await act(async () => { for (const listener of boundary.listeners) listener(envelope); });
            expect(hook.getCurrent()?.playerState?.lastFrameUrl).toBeTruthy();
            expect(openedView).toMatchObject({ browserSessionId: candidate.browserSessionId, viewId: candidate.viewId });
        } finally { await hook.unmount(); }
    });

    it.each(['web', 'android'] as const)('retains the daemon source when opened with scoped presentation defaults (%s)', async platform => {
        const { BrowserDaemonViewV1Schema } = await import('@happier-dev/protocol/browser/control/v1');
        const { resolveBrowserDaemonStreamTarget, openBrowserTarget, createBrowserViewState } = await import('@/sync/domains/browser/store');
        const { resolveBrowserViewTargetReplacementTab } = await import('../surfaces/openBrowserTargetInWorkspace');
        const candidate = BrowserDaemonViewV1Schema.parse(daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } }));
        boundary.views = [candidate];
        const target = resolveBrowserDaemonStreamTarget(candidate);
        if (!target) throw new Error('Daemon source missing');
        const replacement = resolveBrowserViewTargetReplacementTab({ target,
            browserSessionId: 'scoped-presentation', viewId: 'presentation-view' });
        expect(replacement.resource).toMatchObject({ browserSessionId: candidate.browserSessionId, viewId: candidate.viewId });
        const opened = openBrowserTarget(createBrowserViewState(), target, {
            platform, browserSessionId: 'scoped-presentation', viewId: 'presentation-view',
        });
        const openedView = opened.viewsById[candidate.viewId];
        expect(openedView).toMatchObject({ browserSessionId: candidate.browserSessionId });
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({ view: openedView, machineId: 'machine_1', serverId }));
        try {
            await flushHookEffects({ cycles: 6, turns: 6 });
            await waitForStreamAdmission();
            expect(hook.getCurrent()?.input?.sourceId).toBe(candidate.sourceId);
        } finally { await hook.unmount(); }
    });

    it.each(['unsupported', 'refused'] as const)('retains the picture when its discovery watch is %s and exposes known refusal details', async outcome => {
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        let settleWatch: ((value: unknown) => void) | undefined;
        boundary.watchViews = async () => new Promise(resolve => { settleWatch = resolve; });
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        function WatchedPicture() {
            const runtime = useBrowserStreamedSurfaceRuntime({ view, machineId: 'machine_1', serverId });
            return <BrowserStreamedTarget runtime={runtime} agentName="Agent" testID="watched-picture" />;
        }
        const screen = await renderScreen(<WatchedPicture />);
        try {
            await flushHookEffects({ cycles: 6, turns: 6 });
            await waitForStreamAdmission();
            const streamId: string = screen.findByType(BrowserStreamedTarget).props.runtime.input.streamId;
            await act(async () => {
                const envelope: MachineLiveStreamRelayEnvelopeV1 = { v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1',
                    message: { kind: 'frame', frame: { v: 1, streamId, sequence: 1, timestampMs: 1,
                        codecId: 'image.mjpeg', payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64',
                        payloadBase64: 'AQID', payloadSizeBytes: 3 } } };
                for (const listener of boundary.listeners) listener(envelope);
            });
            expect(screen.findHostByTestId('watched-picture-player')).not.toBeNull();
            const frame = screen.findByType(LiveStreamPlayer).props.state.lastFrameUrl;
            const refusal = { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'PRIVATE_WATCH_MESSAGE', requestId: 'watch-refusal',
                failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: 403 } } as const;
            if (!settleWatch) throw new Error('Expected active Browser discovery watch');
            await act(async () => { settleWatch!(outcome === 'unsupported'
                ? { error: 'Unknown method', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND } : refusal); });
            expect(screen.findByType(LiveStreamPlayer).props.state.lastFrameUrl).toBe(frame);
            if (outcome === 'unsupported') expect(screen.findByTestId('watched-picture-discovery-failure')).toBeNull();
            else {
                expect(screen.findByTestId('watched-picture-discovery-failure')).not.toBeNull();
                expect(screen.getTextContent()).not.toContain('rpc.admission.machine');
                await screen.pressByTestIdAsync('watched-picture-discovery-failure-action');
                expect(alert.mock.calls.at(-1)?.[1]).toContain('watch-refusal');
                expect(alert.mock.calls.at(-1)?.[1]).toContain('rpc.admission.machine');
                expect(alert.mock.calls.at(-1)?.[1]).not.toContain('PRIVATE_WATCH_MESSAGE');
            }
        } finally { await screen.unmount(); alert.mockRestore(); }
    });

    it('starts the picture again when the person tries again after its start failed', async () => {
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        boundary.watchViews = async () => new Promise(() => {});
        boundary.startRelay = async () => ({ unexpected: true });
        const starts = () => boundary.requests.filter(request =>
            (request as { method: string }).method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START).length;
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({ view, machineId: 'machine_1', serverId }));
        try {
            await flushHookEffects({ cycles: 6, turns: 6 });
            await waitForStreamAdmission();
            await act(async () => { await vi.waitFor(() => expect(hook.getCurrent()?.playerState?.phase).toBe('error')); });
            const failedStarts = starts();
            boundary.startRelay = null;
            await act(async () => { hook.getCurrent()?.onRetry?.(); });
            await act(async () => { await vi.waitFor(() => expect(starts()).toBe(failedStarts + 1)); });
            await flushHookEffects({ cycles: 4, turns: 4 });
            expect(hook.getCurrent()?.playerState?.phase).not.toBe('error');
        } finally { boundary.startRelay = null; boundary.watchViews = null; await hook.unmount(); }
    });

    it('keeps the picture after its grant expires and retries on the same viewer socket', async () => {
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        boundary.watchViews = async () => new Promise(() => {});
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        function Picture() {
            const runtime = useBrowserStreamedSurfaceRuntime({ view, machineId: 'machine_1', serverId });
            return <BrowserStreamedTarget runtime={runtime} agentName="Agent" testID="held-picture" />;
        }
        const screen = await renderScreen(<Picture />);
        const starts = () => boundary.requests.filter(request =>
            (request as { method: string }).method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START);
        const startRequest = (index: number) => DaemonMachineLiveStreamRelayStartRequestV1Schema
            .parse((starts()[index] as { payload: unknown }).payload).startRequest;
        const deliver = (message: MachineLiveStreamRelayEnvelopeV1['message']) => act(async () => {
            const envelope = { v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1', message };
            for (const listener of boundary.listeners) listener(envelope);
        });
        try {
            await waitForStreamAdmission();
            const { streamId, viewerSocketId } = startRequest(0);
            const frame = {
                v: 1, streamId, sequence: 1, timestampMs: 1, codecId: 'image.mjpeg',
                payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64', payloadBase64: 'AQID', payloadSizeBytes: 3,
            } as const;
            await deliver({ kind: 'frame', frame });
            const held = screen.findByType(LiveStreamPlayer).props.state.lastFrameUrl;
            expect(held).toBeTruthy();
            await deliver({ kind: 'control', control: { v: 1, streamId, kind: 'grant_expiring', expiresAtMs: Date.now() } });
            expect(screen.findByType(LiveStreamPlayer).props.state).toMatchObject({
                phase: 'error', lastFrameUrl: held, diagnostic: { reasonCode: 'grant_expired' },
            });
            await screen.pressByTestIdAsync('held-picture-stalled-action');
            await act(async () => { await vi.waitFor(() => expect(starts()).toHaveLength(2)); });
            await flushHookEffects();
            expect(startRequest(1)).toMatchObject({ streamId, viewerSocketId });
            await deliver({ kind: 'frame', frame: { ...frame, sequence: 2, timestampMs: 2 } });
            expect(screen.findByType(LiveStreamPlayer).props.state.phase).toBe('playing');
        } finally { await screen.unmount(); }
    });

    it('says that the picture could not be reached, and opens it when the person tries again', async () => {
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        boundary.watchViews = async () => new Promise(() => {});
        boundary.socketFailure = new Error('Connection refused');
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({ view, machineId: 'machine_1', serverId }));
        try {
            await act(async () => { await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ connecting: false, input: null,
                playerState: { phase: 'error', diagnostic: { reasonCode: 'viewer_unreachable' } } })); });
            boundary.socketFailure = null;
            await act(async () => { hook.getCurrent()?.onRetry?.(); });
            await waitForStreamAdmission();
            expect(hook.getCurrent()?.playerState?.phase).not.toBe('error');
        } finally { boundary.socketFailure = null; boundary.watchViews = null; await hook.unmount(); }
    });

    it('keeps the Machine’s refusal for an existing view’s discovery recovery', async () => {
        const refusal = { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'Forbidden', requestId: 'browser-discovery-denied',
            effectAttempted: false,
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: 403 },
        } as const;
        boundary.discoveryRefusal = refusal;
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({ view, machineId: 'machine_1', serverId }));
        await flushHookEffects({ cycles: 4, turns: 4 });
        expect(hook.getCurrent()).toMatchObject({ discoveryFailure: { ...refusal, error: refusal.errorCode },
            connecting: false, playerState: null });
    });

    it('retains the managed-browser prerequisite for the surface and clears it after a successful retry', async () => {
        boundary.discoveryError = 'managed_package_missing';
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({ view, machineId: 'machine_1', serverId }));
        await flushHookEffects({ cycles: 4, turns: 4 });
        expect(hook.getCurrent()).toMatchObject({ unavailableReason: 'managed_package_missing', connecting: false, playerState: null });
        expect(boundary.requests.some(request => (request as { method: string }).method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START)).toBe(false);
        boundary.discoveryError = null;
        await act(async () => { hook.getCurrent()?.onRetry?.(); });
        await flushHookEffects({ cycles: 4, turns: 4 });
        expect(hook.getCurrent()?.unavailableReason).toBeUndefined();
        await hook.unmount();
    });

    it('retries discovery after the person resumes the Session from an empty Browser', async () => {
        const refusal = { ok: false, errorCode: 'session_not_running', error: 'Session is not running' } as const;
        boundary.discoveryRefusal = refusal;
        boundary.watchViews = async () => refusal;
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const { BrowserLaunchpad, resolveAgentBrowserPrerequisite } = await import('../launchpad/BrowserLaunchpad');
        function EmptyBrowser() {
            const runtime = useBrowserStreamedSurfaceRuntime({
                view: null, browserSessionId: 'browser_session_1', machineId: 'machine_1', serverId,
            });
            return <BrowserLaunchpad rows={[]} platform="web" refreshStatus="idle"
                agentBrowser={resolveAgentBrowserPrerequisite(runtime, null, undefined)} />;
        }
        const screen = await renderScreen(<EmptyBrowser />);
        try {
            await flushHookEffects({ cycles: 4, turns: 4 });
            expect(screen.getTextContent()).toMatch(/Resume (?:the Session|it)/i);
            const { t } = await import('@/text');
            const retry = screen.findByType(SurfaceStateCard).props.action;
            expect(retry).toMatchObject({ label: t('common.retry') });
            boundary.discoveryRefusal = null;
            boundary.watchViews = null;
            await act(async () => { retry.onPress(); });
            await flushHookEffects({ cycles: 4, turns: 4 });
            expect(screen.getTextContent()).not.toMatch(/Resume (?:the Session|it)/i);
        } finally { await screen.unmount(); }
    });

    it('reports the managed-browser prerequisite before any view exists, so an empty Session Browser can explain it', async () => {
        boundary.discoveryError = 'managed_package_missing';
        boundary.watchViews = async () => ({ error: 'Unknown method', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({
            view: null, browserSessionId: 'browser_session_1', machineId: 'machine_1', serverId,
        }));
        await flushHookEffects({ cycles: 4, turns: 4 });
        expect(hook.getCurrent()).toMatchObject({ unavailableReason: 'managed_package_missing', playerState: null });
        const reads = boundary.requests.length;
        await flushHookEffects();
        expect(boundary.requests).toHaveLength(reads);
        expect(boundary.requests.filter(request => (request as { method: string }).method === RPC_METHODS.DAEMON_BROWSER_VIEW_WATCH)).toHaveLength(1);
        await hook.unmount();
        boundary.watchViews = null;
    });

    it('reports the typed first open before any view exists, and keeps Connecting for a dispatched open until discovery settles', async () => {
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const preparing = await renderHook(() => useBrowserStreamedSurfaceRuntime({
            view: null, browserSessionId: 'browser_session_1', machineId: 'machine_1', serverId, firstUse: { kind: 'preparing' },
        }));
        await flushHookEffects({ cycles: 4, turns: 4 });
        expect(preparing.getCurrent()).toMatchObject({ firstUse: 'preparing', playerState: null });
        await preparing.unmount();

        // An open still running past provisioning is Connecting, and the page it names reaches the chrome.
        const connecting = await renderHook(() => useBrowserStreamedSurfaceRuntime({
            view: null, browserSessionId: 'browser_session_1', machineId: 'machine_1', serverId,
            firstUse: { kind: 'connecting', targetUrl: 'http://localhost:5173/login' },
        }));
        await flushHookEffects({ cycles: 4, turns: 4 });
        expect(connecting.getCurrent()).toMatchObject({ firstUse: 'opening', firstUseTargetUrl: 'http://localhost:5173/login' });
        await connecting.unmount();

        const failed = await renderHook(() => useBrowserStreamedSurfaceRuntime({
            view: null, browserSessionId: 'browser_session_1', machineId: 'machine_1', serverId, firstUse: { kind: 'sandboxUnavailable' },
        }));
        await flushHookEffects({ cycles: 4, turns: 4 });
        expect(failed.getCurrent()).toMatchObject({ firstUse: 'sandboxUnavailable' });
        await failed.unmount();

        // The open went through: its page is Connecting while discovery looks, and the state ends once it settles.
        let release!: () => void;
        boundary.discoveryGate = new Promise<void>((resolve) => { release = resolve; });
        const dispatched = await renderHook(() => useBrowserStreamedSurfaceRuntime({
            view: null, browserSessionId: 'browser_session_1', machineId: 'machine_1', serverId, firstUse: { kind: 'dispatched' },
        }));
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(dispatched.getCurrent()).toMatchObject({ firstUse: 'opening' });
        boundary.discoveryGate = null;
        release();
        await flushHookEffects({ cycles: 4, turns: 4 });
        expect(dispatched.getCurrent()).toBeNull();
        await dispatched.unmount();
    });

    it('stays silent without a view when discovery succeeds or fails for any other reason', async () => {
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const quiet = await renderHook(() => useBrowserStreamedSurfaceRuntime({
            view: null, browserSessionId: 'browser_session_1', machineId: 'machine_1', serverId,
        }));
        await flushHookEffects({ cycles: 4, turns: 4 });
        expect(quiet.getCurrent()).toBeNull();
        await quiet.unmount();
        boundary.discoveryError = 'request_failed';
        const failed = await renderHook(() => useBrowserStreamedSurfaceRuntime({
            view: null, browserSessionId: 'browser_session_1', machineId: 'machine_1', serverId,
        }));
        await flushHookEffects({ cycles: 4, turns: 4 });
        expect(failed.getCurrent()).toBeNull();
        await failed.unmount();
    });

    it.each([
        { role: 'owner', browserOwner: 'self' },
        { role: 'use', browserOwner: 'self' },
        { role: 'manage', browserOwner: 'foreign' },
        { role: 'use', browserOwner: 'foreign' },
        { role: 'use', browserOwner: 'other-guest' },
    ] as const)('streams only the admitted $role viewer’s accessible $browserOwner Session profile', async ({ role, browserOwner }) => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-recording-profile-'));
        const profiles = createBrowserProfileStore({ storageRootDirectory: directory,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: directory }) });
        const cdpListeners = new Set<BrowserSidecarCdpEventSubscriber>();
        let captureStarted = false;
        let launchedChromium: EventEmitter | undefined;
        const factory = createProductBrowserSidecarControlAdapterFactory({ platform: 'linux', profileStore: profiles,
            readSessionAccountId: (sessionId: string) => sessionId === view.browserSessionId
                ? browserOwner === 'self' ? home.accountId : browserOwner === 'foreign' ? 'machine-owner' : 'other-guest'
                : null,
            resolveManagedCandidate: async () => ({ source: 'managedBrowserPackage', executablePath: '/managed/chrome',
                discoveryKind: 'managedRuntime', available: true, provenance: { origin: 'managed_package',
                    pinnedVersion: '127.0.6533.88', channel: 'stable', integrityDigest: `sha256:${'a'.repeat(64)}`, license: 'BSD-3-Clause' } }),
            createLaunchOwnerFactory: input => createBrowserSidecarLaunchOwnerControlAdapterFactory({ ...input,
                // Only the Chromium process and its CDP connection are system boundaries.
                spawnProcess: () => {
                    const child = launchedChromium = new EventEmitter();
                    const stderr = new EventEmitter();
                    queueMicrotask(() => stderr.emit('data', 'DevTools listening on ws://127.0.0.1:9444/devtools/browser/test\n'));
                    return Object.assign(child, { pid: 123, stderr, stdio: [null, null, null, new PassThrough(), new PassThrough()],
                        kill: () => { child.emit('exit', 0, 'SIGTERM'); return true; } });
                },
                connectTransport: async () => {
                    const chromium = launchedChromium;
                    return { transport: { openPage: async () => ({ targetId: 'page', sessionId: 'cdp' }),
                        dispatchPageCommand: async ({ method }) => { if (method === 'Page.startScreencast') captureStarted = true; return {}; },
                        // Chromium ends its own process once it accepts Browser.close; disposal waits for that exit.
                        dispatchBrowserCommand: async ({ method }) => { if (method === 'Browser.close') chromium?.emit('exit', 0, null); return { success: true }; },
                        subscribeCdpEvents: listener => { cdpListeners.add(listener); return () => { cdpListeners.delete(listener); }; } } };
                },
            }) });
        const runtime = await factory({ machineId: 'machine_1' });
        if (!runtime.ok || !runtime.contextCapture) throw new Error('Managed runtime unavailable');
        const registry = createMachineLiveStreamCaptureRegistry();
        const producer = createBrowserCdpScreencastProducer({ contextCapture: runtime.contextCapture });
        const registration = registerBrowserLiveCapture({ registry, contextCapture: runtime.contextCapture, producer, automation: () => null });
        const broker = createBrowserDaemonControlBroker();
        broker.registerAdapter(runtime.adapter);
        const routes = createBrowserDaemonControlRoutes({ broker, captureRegistry: registry });
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().applyMachines([createMachineFixture({ id: 'machine_1', storageMode: 'plain',
            ...(role !== 'owner' ? { isShared: true, access: { custodian: { accountId: 'machine-owner', displayName: 'Owner' },
                role, resourceMode: 'plain', accessState: 'ready' } } : {}),
        })], false, { sourceServerId: serverId });
        const { MachineInstallationIdentityV1Schema } = await import('@happier-dev/protocol/machines/identity/installationIdentity');
        const keys = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(101)), secretKey: new Uint8Array(32).fill(101) };
        const installationKeys = installationKeyPairFixture(new Uint8Array(32).fill(102));
        const installation = MachineInstallationIdentityV1Schema.parse({ version: 1, installationId: 'installation', createdAt: 0,
            publicKey: Buffer.from(installationKeys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(installationKeys.secretKey).toString('base64url') });
        const admission = { machineId: 'machine_1', installationId: 'installation', actorAccountId: home.accountId,
            custodianAccountId: 'machine-owner', role: role === 'owner' ? 'manage' as const : role, encryptionMode: 'plain' as const };
        boundary.watchViews = async ({ payload, signal }) => {
            const request = payload as { browserSessionId: string; knownViewIds: string[] };
            const { browserCommandScope } = await import('../../../../../cli/src/daemon/browser/control/types');
            await broker.watchViews({ ...request, signal, scope: browserCommandScope({ machineAdmission: admission }) });
            return { protocolVersion: 1, views: routes.listViews(request.browserSessionId, { machineAdmission: admission }) };
        };
        const identityStore = await import('../../../../../cli/src/daemon/identity/store');
        // Substitute the installed identity's filesystem read, never its signing or RPC owners.
        const installationRead = vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(installation);
        const { ApiMachineClient } = await import('../../../../../cli/src/api/apiMachine');
        const { RpcHandlerManager } = await import('../../../../../cli/src/api/rpc/RpcHandlerManager');
        const client = new ApiMachineClient(home.token, { id: 'machine_1', encryptionMode: 'plain',
            metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, undefined,
            { resolveCurrentServerIdentityId: () => serverId });
        const rpc: unknown = Reflect.get(client, 'rpcHandlerManager');
        if (!(rpc instanceof RpcHandlerManager)) throw new Error('Machine RPC owner missing');
        const rpcContext = { verifiedPeerAuthority: 'present_user' as const,
            // The Machine RPC network boundary supplies its completed ingress admission.
            // Real HTTP admission and grant verification are composed in the server SQLite test.
            admissionResult: { ok: true as const },
            rpcContext: { machineAdmission: admission, verifyMachineAdmissionCurrent: async () => true } };
        boundary.sourceAdmission = payload => rpc.invokeLocal(RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT, payload, rpcContext);
        client.replaceDevicesRoleRoutes({ browserControl: routes });
        boundary.sharedViewer = role === 'owner' ? false : role;
        const relay = createMachineLiveStreamRelayTerminator({ machineId: 'machine_1', nowMs: Date.now,
            accountId: 'machine-owner', sourceMachineInstallationId: 'installation',
            resolveRelayAuthorizationTrustRoots: () => [{ keyId: 'viewer-test', publicKey: Buffer.from(keys.publicKey).toString('base64url') }],
            captureAdapter: createDaemonMachineLiveStreamCaptureAdapter(registry),
            emitEnvelope: envelope => { for (const listener of boundary.listeners) listener(envelope); } });
        client.registerLiveStreamRelayRoutes(relay);
        boundary.startRelay = async payload => {
            const { startRequest } = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse(payload);
            // The HTTP boundary returns the grant; the production daemon still verifies its signature.
            if (startRequest.authorization) startRequest.authorization.signature = { keyId: 'viewer-test', alg: 'ml-dsa-65',
                valueBase64Url: Buffer.from(signMlDsa65(Buffer.from(createMachineLiveStreamRelayAuthorizationSigningInputV1(
                    startRequest.authorization.payload)), keys.secretKey)).toString('base64url') };
            return rpc.invokeLocal(startRequest.authorization?.payload.v === 2
                ? RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_PERSONAL_RELAY_START : RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START,
                { protocolVersion: 1, machineId: 'machine_1', startRequest }, rpcContext);
        };
        let unmount: (() => Promise<void>) | undefined;
        try {
            const opened = await routes.dispatchCommand({ kind: 'openView', commandId: 'action-open', browserSessionId: view.browserSessionId,
                viewId: view.viewId, platform: 'web', target: view.target, focus: true });
            expect(opened).toMatchObject({ status: 'dispatched' });
            boundary.views = [...routes.listViews(view.browserSessionId)];
            const profile = profiles.listProfiles()[0];
            if (!profile) throw new Error('Managed profile missing');
            const { recordingCapabilities } = resolveBrowserRecordingStartContext({ hasCdpScreencast: true,
                hasNativeViewCapture: false, hasLiveStreamCaptureRegistry: false })({
                browserSessionId: view.browserSessionId, viewId: view.viewId, profileId: profile.profileId,
                targetKind: 'externalUrl', adapterKind: 'chromiumSidecar', renderEngineKind: 'streamedSurface',
                captureKind: 'cdpScreencast', fidelity: 'cdp', navigationGeneration: 0,
                mimeType: 'video/webm', retentionClass: 'preSend' });
            const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
            const hook = await renderHook(() => {
                const [state, setState] = React.useState(createBrowserControlState);
                const activeView = state.viewsById[view.viewId] ?? null;
                const picture = useBrowserStreamedSurfaceRuntime({ view: activeView, browserSessionId: view.browserSessionId,
                    machineId: 'machine_1', serverId,
                    onBrowserEvent: event => setState(previous => applyBrowserControlEvent(previous, event)) });
                const control = resolveBrowserRecordingControl({ view: activeView,
                    profileId: state.sessionsById[view.browserSessionId]?.profileId ?? null,
                    state: createBrowserRecordingState(), recordingCapabilities, enabled: true });
                return { state, control, picture };
            });
            unmount = () => hook.unmount();
            await flushHookEffects({ cycles: 6, turns: 6 });
            if (role === 'use' && browserOwner !== 'self') {
                // Scoped watch can remove a stale discovered view before opening media;
                // directly presenting that same source still cannot bypass admission.
                expect(await boundary.sourceAdmission?.({ protocolVersion: 1, machineId: 'machine_1',
                    sourceId: browserViewKey(view), streamFamily: 'browser.streamed' }))
                    .toMatchObject({ result: { ok: false, reasonCode: 'capture_source_denied' } });
                expect(captureStarted).toBe(false);
                expect(boundary.requests).not.toContainEqual(expect.objectContaining({
                    method: RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_PERSONAL_RELAY_START,
                }));
                expect(routes.listViews(view.browserSessionId, { machineAdmission: admission })).toEqual([]);
                expect(await routes.dispatchCommand({ kind: 'navigate', commandId: 'foreign-drive',
                    browserSessionId: view.browserSessionId, viewId: view.viewId, url: 'https://attacker.test/' },
                    { machineAdmission: admission })).toMatchObject({ status: 'failed', error: { code: 'profile_policy_denied' } });
                return;
            }
            await act(async () => { await vi.waitFor(() => expect(boundary.requests).toContainEqual(expect.objectContaining({
                method: role === 'owner' ? RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START : RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_PERSONAL_RELAY_START,
            }))); });
            await act(async () => { await vi.waitFor(() => expect(captureStarted,
                JSON.stringify(hook.getCurrent().picture?.playerState)).toBe(true)); });
            await act(async () => { for (const listener of cdpListeners) listener({ method: 'Page.screencastFrame', sessionId: 'cdp',
                params: { sessionId: 1, data: 'AQID', metadata: { deviceWidth: 400, deviceHeight: 200 } } }); });
            await flushHookEffects();
            expect(hook.getCurrent().picture?.playerState?.lastFrameUrl).toBeTruthy();
            if (role !== 'owner') {
                await profiles.registerPersistentProfile({ profileId: 'owner-login', storageMode: 'user',
                    owner: { kind: 'user', id: 'machine-owner' }, cleanupOnSessionClose: false });
                const privateView = { browserSessionId: 'owner-private-browser', viewId: 'private-view' };
                expect(await routes.dispatchCommand({ kind: 'openView', commandId: 'owner-open', ...privateView,
                    platform: 'web', target: view.target, profileId: 'owner-login' })).toMatchObject({ status: 'dispatched' });
                expect(await boundary.sourceAdmission?.({ protocolVersion: 1, machineId: 'machine_1',
                    sourceId: browserViewKey(privateView), streamFamily: 'browser.streamed' }))
                    .toMatchObject({ result: { ok: role === 'manage', ...(role === 'use' ? { reasonCode: 'capture_source_denied' } : {}) } });
            }
            expect(hook.getCurrent().state.sessionsById[view.browserSessionId]?.profileId).toBe(profile.profileId);
            expect(hook.getCurrent().control.unavailable).toBeNull();
            expect(hook.getCurrent().control.startRequest).toMatchObject({ profileId: profile.profileId,
                adapterKind: 'chromiumSidecar', captureKind: 'cdpScreencast', mimeType: 'video/mp4' });
            expect(opened.status === 'dispatched' && opened.events).toContainEqual(expect.objectContaining({
                kind: 'sessionCreated', profileId: profile.profileId, browserSessionId: view.browserSessionId }));
            // Replacing a profile is a new media admission, even while the logical tab survives.
            if (role === 'owner' || browserOwner === 'self') {
                await profiles.registerPersistentProfile({ profileId: 'replacement-login', storageMode: 'user',
                    owner: { kind: 'user', id: 'machine-owner' }, cleanupOnSessionClose: false });
                const oldSource = registry.resolve({ sourceId: browserViewKey(view) });
                if (!oldSource.ok) throw new Error('Original Browser source missing');
                const startsBefore = boundary.requests.filter(request => typeof request === 'object' && request !== null
                    && 'method' in request && (request.method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START
                        || request.method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_PERSONAL_RELAY_START)).length;
                await act(async () => {
                    expect(await routes.replaceProfile({ kind: 'openView', commandId: 'profile-replace',
                        browserSessionId: view.browserSessionId, viewId: view.viewId, platform: 'web', target: view.target,
                        profileId: 'replacement-login' })).toMatchObject({ status: 'dispatched' });
                    boundary.views = [...routes.listViews(view.browserSessionId, { machineAdmission: admission })];
                });
                expect(oldSource.source.retirementSignal?.aborted).toBe(true);
                const nextSource = registry.resolve({ sourceId: browserViewKey(view) });
                if (!nextSource.ok) throw new Error('Replacement Browser source missing');
                expect(nextSource.source.sourceOccurrenceId).not.toBe(oldSource.source.sourceOccurrenceId);
                if (role === 'use') {
                    await act(async () => { await vi.waitFor(() => expect(hook.getCurrent().picture?.playerState?.phase ?? null).not.toBe('playing')); });
                    expect(await boundary.sourceAdmission?.({ protocolVersion: 1, machineId: 'machine_1',
                        sourceId: browserViewKey(view), streamFamily: 'browser.streamed' }))
                        .toMatchObject({ result: { ok: false, reasonCode: 'capture_source_denied' } });
                } else {
                    await act(async () => { await vi.waitFor(() => expect(boundary.requests.filter(request => typeof request === 'object'
                        && request !== null && 'method' in request && request.method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START))
                        .toHaveLength(startsBefore + 1)); });
                    await act(async () => { for (const listener of cdpListeners) listener({ method: 'Page.screencastFrame', sessionId: 'cdp',
                        params: { sessionId: 2, data: 'BAUG', metadata: { deviceWidth: 400, deviceHeight: 200 } } }); });
                    await flushHookEffects();
                    expect(hook.getCurrent().picture?.playerState?.lastFrameUrl).toContain('BAUG');
                    expect(hook.getCurrent().state.sessionsById[view.browserSessionId]?.profileId).toBe('replacement-login');
                }
            }
        } finally {
            await unmount?.();
            registration.dispose();
            await relay.dispose();
            await runtime.dispose?.();
            await client.shutdown();
            installationRead.mockRestore();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('discovers the session Chromium view on web and retains its annotation capture route before a view is seeded', async () => {
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        boundary.captureResult = BrowserContextItemV1Schema.parse({ v: 1, kind: 'browserScreenshot',
            contextId: 'captured', sourceViewId: 'view_1', sourceAdapterKind: 'chromiumSidecar', fidelity: 'cdp',
            capturedAtMs: 1, navigationGeneration: 0, lifecycleState: 'available', redactionLevel: 'none',
            viewport: { width: 400, height: 300 },
            media: { mediaId: 'capture_1', mediaKind: 'image', width: 800, height: 600, sizeBytes: 4,
                file: { sessionId: 'browser_session_1', storage: 'daemon', path: 'images/capture.png', sha256: 'a'.repeat(64), mimeType: 'image/png' } } });
        const captureProvider = createManagedChromiumBrowserAnnotationCaptureProvider({ machineId: 'machine_1', serverId,
            machineHappyHomeDir: '/machine-home' });
        // Only the pixel transfer and browser URL APIs are replaced; the Session host, Action
        // executor, managed capture provider and shared frozen-draft owner remain real.
        const download = vi.spyOn(transferRuntime, 'downloadDaemonWorkspaceFileToDestination').mockImplementation(async ({ destination }) => {
            await destination.writeBytes(new Uint8Array([137, 80, 78, 71]));
            await destination.close();
            return { ok: true };
        });
        const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:unseeded-browser');
        const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        const accountScope = { serverId, accountId: home.accountId };
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        let unmount: (() => Promise<void>) | undefined;
        try {
            const hook = await renderHook(() => {
                const [state, setState] = React.useState(createBrowserControlState);
                const activeView = state.viewsById.view_1 ?? null;
                useBrowserStreamedSurfaceRuntime({ view: activeView, machineId: 'machine_1', serverId,
                    browserSessionId: 'browser_session_1',
                    onBrowserEvent: event => setState(previous => applyBrowserControlEvent(previous, event)) });
                const runtime = useSessionBrowserContextRuntime({ enabled: true, sessionId: 'session_1', accountScope,
                    attachmentsUploadsEnabled: true, annotationCaptureProvider: captureProvider });
                if (!runtime) throw new Error('Session browser context missing');
                const annotation = useBrowserAnnotationController({ activeView,
                    activeViewNavigationKey: activeView ? `${activeView.viewId}:${activeView.navigationGeneration}` : '',
                    browserContext: { ...runtime.browserShellContext, managedAnnotationCaptureProvider: true } });
                return { state, context: runtime.state, annotation };
            });
            unmount = () => hook.unmount();
            await flushHookEffects({ cycles: 6, turns: 6 });
            expect(hook.getCurrent().state.viewsById.view_1).toMatchObject({ browserSessionId: 'browser_session_1', adapterKind: 'chromiumSidecar',
                target: { kind: 'streamedBrowser', streamId: 'browser-view-key-1' }, engineKind: 'streamedSurface',
                adapterCapabilities: { supportsStreamingDisplay: true, navigation: { canNavigate: true } } });
            expect(boundary.requests).toContainEqual(expect.objectContaining({
                payload: { machineId: 'machine_1', browserSessionId: 'browser_session_1' },
            }));
            expect(hook.getCurrent().annotation.captureCapability).toEqual({ available: true, fidelity: 'cdp' });
            await act(async () => { hook.getCurrent().annotation.start(); });
            await waitForTestEvent(hook.subscribe, () => hook.getCurrent().annotation, annotation => !annotation.capturePending);
            expect(hook.getCurrent().annotation.editorActive).toBe(true);
            expect(hook.getCurrent().annotation.draft).toMatchObject({ source: {
                uri: 'data:image/png;base64,iVBORw==', width: 800, height: 600, scale: 2,
            }, document: { image: { width: 800, height: 600, scale: 2 }, marks: [] } });
            // Starting freezes once; only Attach may flatten/upload and append composer context.
            expect(hook.getCurrent().context.attachmentOrder).toHaveLength(0);
            expect(download).toHaveBeenCalledOnce();
            expect(download).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'machine_1', serverId, rootPath: '/machine-home' }));
            expect(revokeObjectURL).toHaveBeenCalledWith('blob:unseeded-browser');
            expect(boundary.requests).toContainEqual(expect.objectContaining({ method: 'daemon.browser.context.dispatch',
                payload: expect.objectContaining({ machineId: 'machine_1', actionId: 'browser.context.captureScreenshot',
                    input: expect.objectContaining({ browserSessionId: 'browser_session_1', viewId: 'view_1' }) }) }));
            expect(boundary.requests.filter(request => (request as { method: string }).method === 'daemon.browser.context.dispatch')).toHaveLength(1);
            await act(async () => { hook.getCurrent().annotation.cancel(); });
            await waitForTestEvent(hook.subscribe, () => hook.getCurrent().annotation, annotation => !annotation.editorActive);
            expect(hook.getCurrent().annotation.editorActive).toBe(false);
            expect(hook.getCurrent().annotation.draft).toBeNull();
        } finally {
            await unmount?.();
            download.mockRestore();
            createObjectURL.mockRestore();
            revokeObjectURL.mockRestore();
        }
    });

    it('reports the agent\'s browser unavailable when the daemon has no capture source for the view (never guessed)', async () => {
        boundary.views = [daemonView()];
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({ view, machineId: 'machine_1', serverId }));
        await flushHookEffects({ cycles: 4, turns: 4 });
        expect(hook.getCurrent()).toMatchObject({ connecting: false, playerState: null, input: null });
    });

    it.each(['chromiumSidecar', 'userBrowserExtension'] as const)('opens the exact discovered %s source and routes viewer input to it', async adapterKind => {
        const viewState = { ...view, adapterKind, adapterCapabilities: buildBrowserAdapterCapabilities({
            adapterKind, supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
        }) };
        boundary.views = [daemonView({
            v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser', supportedCodecs: ['image.mjpeg'],
            inputMode: 'shared', sidebands: [], health: { status: 'available' },
        }, viewState)];
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({ view: viewState, machineId: 'machine_1', serverId }));
        await flushHookEffects({ cycles: 6, turns: 6 });
        await waitForStreamAdmission();

        const input = hook.getCurrent()?.input;
        expect(input).toMatchObject({ sourceId: 'browser-view-key-1' });
        expect(input?.streamId).toContain('browser-view-key-1');
        await act(async () => {
            input?.send({ v: 1, streamId: input.streamId, sourceId: input.sourceId, eventId: 'e1', kind: 'tap', x: 0.5, y: 0.5 });
        });
        expect(boundary.sent).toContainEqual(expect.objectContaining({
            sourceMachineId: 'machine_1',
            viewerSocketId: 'tab_1',
            message: { kind: 'sideband_control', control: expect.objectContaining({ kind: 'tap', sourceId: 'browser-view-key-1' }) },
        }));
    });

    it.each(['view', 'edit'] as const)('uses the shared Session capability for Browser controls while keeping frames (%s)', async level => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createSessionFixture, createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        storage.getState().applySessions([createSessionFixture({ id: view.browserSessionId, serverId,
            metadataLayoutVersion: 1, metadata: null, ownerMetadataView: null,
            access: createSessionAccessFixture(level) })]);
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        const state = { ...createBrowserControlState(), viewsById: { [view.viewId]: view } };
        const screen = await renderScreen(<BrowserSurfaceHost browserSessionId={view.browserSessionId} platform="web"
            initialBrowserState={state} testID="shared-browser"
            policy={{ browserEnabled: true, viewTargetsEnabled: true, diagnosticsEnabled: false, contextEnabled: false }}
            pluginBrowserActionContext={{ sessionId: view.browserSessionId, machineId: 'machine_1', serverId }} />);
        try {
            await flushHookEffects({ cycles: 6, turns: 6 });
            await waitForStreamAdmission();
            const picture = screen.findByType(BrowserStreamedTarget).props.runtime;
            if (level === 'view') expect(picture.input).toBeNull();
            else expect(picture.input).toMatchObject({ sourceId: 'browser-view-key-1' });
            expect(screen.findByTestId('shared-browser-reload')?.props.disabled).toBe(level === 'view');
            if (level === 'view') expect(screen.findByTestId('shared-browser-viewport')).toBeNull();
            const streamId = (boundary.requests.find(request => (request as { method: string }).method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START) as {
                payload: { startRequest: { streamId: string } } }).payload.startRequest.streamId;
            await act(async () => {
                const envelope: MachineLiveStreamRelayEnvelopeV1 = { v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1',
                    message: { kind: 'frame', frame: { v: 1, streamId, sequence: 1, timestampMs: 1,
                        codecId: 'image.mjpeg', payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64',
                        payloadBase64: 'AQID', payloadSizeBytes: 3 } } };
                for (const listener of boundary.listeners) listener(envelope);
            });
            expect(screen.findByType(LiveStreamPlayer).props.state.lastFrameUrl).toBeTruthy();
        } finally { await screen.unmount(); }
    });

    it.each(['view', 'edit'] as const)('uses the shared Session capability to discover and stream without a Machine target or grant (%s)', async level => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createSessionFixture, createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        storage.getState().applyMachines([], true, { sourceServerId: serverId });
        storage.getState().applySessions([createSessionFixture({ id: view.browserSessionId, serverId,
            metadataLayoutVersion: 1, metadata: null, ownerMetadataView: null,
            access: createSessionAccessFixture(level) })]);
        boundary.sharedViewer = 'use';
        boundary.sessionBrowserAccess = SocketRpcSessionBrowserAuthorizationContextSchema.parse({
            kind: 'session.browser', sessionId: view.browserSessionId, actorAccountId: home.accountId,
            custodianAccountId: 'machine-owner', machineId: 'machine_1', installationId: 'installation',
            effectiveAccess: { v: 1, level, sources: [{ kind: 'direct', shareId: 'browser-share' }],
                capabilities: projectSessionAccessCapabilitiesV1({ owner: false,
                    grants: [{ accessLevel: level, canApprovePermissions: false }] }) },
        });
        const source = { v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } };
        network.setRpcResponder(async request => {
            if (request.method === RPC_METHODS.DAEMON_BROWSER_VIEW_LIST) return {
                protocolVersion: 1, machineId: 'machine_1', views: [daemonView(source)],
            };
            if (request.method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT) return {
                protocolVersion: 1, result: { ok: true, sourceAdmission: {
                    payload: { version: 1, machineId: 'machine_1', installationId: 'installation', accountId: 'machine-owner',
                        liveStreamSourceAdmission: { homeServerIdentityId: serverId, actorAccountId: home.accountId,
                            streamFamily: 'browser.streamed', sourceId: source.sourceId, sourceOccurrenceId: 'occurrence',
                            sessionBrowserSessionId: view.browserSessionId } },
                    proof: { version: 1, algorithm: 'ml-dsa-65', signature: Buffer.alloc(3309, 1).toString('base64url') },
                } },
            };
            if (request.method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_PERSONAL_RELAY_START) {
                const { startRequest } = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse(request.payload);
                return { protocolVersion: 1, result: { ok: true, streamId: startRequest.streamId } };
            }
            if (request.method === RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH) {
                const { DaemonBrowserControlDispatchRequestV1Schema } = await import('@happier-dev/protocol/browser/control/v1');
                const { command } = DaemonBrowserControlDispatchRequestV1Schema.parse(request.payload);
                return { protocolVersion: 1, result: { v: 1, commandId: command.commandId, status: 'dispatched',
                    adapterKind: 'chromiumSidecar', events: [] } };
            }
            return { error: 'Method not found', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
        });
        const { useBrowserDaemonControlTransport } = await import('@/sync/domains/browser/control');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const initialBrowserState = { ...createBrowserControlState(), viewsById: { [view.viewId]: view } };
        function SharedBrowser() {
            const sendDaemonCommand = useBrowserDaemonControlTransport({ sessionId: view.browserSessionId, serverId });
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            if (!binding) return null;
            return <BrowserSurfaceHost browserSessionId={view.browserSessionId} platform="web" testID="shared-session-browser"
                initialBrowserState={initialBrowserState}
                pluginAccountLifetime={binding}
                sendDaemonCommand={sendDaemonCommand}
                policy={{ browserEnabled: true, viewTargetsEnabled: true, diagnosticsEnabled: false, contextEnabled: false }}
                pluginBrowserActionContext={{ sessionId: view.browserSessionId, machineId: null, serverId }} />;
        }
        const screen = await renderScreen(<SharedBrowser />);
        try {
            await flushHookEffects({ cycles: 6, turns: 6 });
            await network.waitForRpcRequest(request => request.method === RPC_METHODS.DAEMON_BROWSER_VIEW_LIST
                && request.targetId === view.browserSessionId);
            const started = await network.waitForRpcRequest(request => request.method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_PERSONAL_RELAY_START);
            await flushHookEffects();
            const { startRequest } = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse(started.payload);
            const envelope = MachineLiveStreamDecodedEnvelopeV1Schema.parse({ v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1',
                message: { kind: 'frame', frame: { v: 1, streamId: startRequest.streamId, sequence: 1, timestampMs: 1,
                    codecId: 'image.mjpeg', payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64', payloadBase64: 'AQID', payloadSizeBytes: 3 } } });
            await act(async () => { for (const listener of boundary.listeners) listener(envelope); });
            expect(screen.findByType(LiveStreamPlayer).props.state.lastFrameUrl).toBeTruthy();
            const picture = screen.findByType(BrowserStreamedTarget).props.runtime;
            if (level === 'view') expect(picture.input).toBeNull();
            else {
                expect(picture.input).toMatchObject({ sourceId: source.sourceId });
                await screen.pressByTestId('shared-session-browser-reload');
                const dispatched = await network.waitForRpcRequest(request => request.method === RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH);
                expect(dispatched.payload).toMatchObject({ command: { kind: 'reload',
                    browserSessionId: view.browserSessionId, viewId: view.viewId } });
            }
            expect(network.requests.every(request => request.targetId === view.browserSessionId)).toBe(true);
            expect(boundary.requests).toEqual([]);
            expect(network.httpRequests.some(request => new URL(request.url).pathname.startsWith('/v1/machines/')
                && !request.url.endsWith('/route-grants'))).toBe(false);
        } finally { await screen.unmount(); }
    });

    it.each(['inline', 'retained'] as const)('keeps frame updates below the Browser shell while the real player advances (%s)', async presentation => {
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        const { RetainedPresentationSlotsProvider } = await import('@/components/ui/presentation/retainedPresentationSlots');
        const host = <BrowserSurfaceHost browserSessionId={view.browserSessionId} platform="web"
            initialBrowserState={createBrowserControlState()}
            keepAliveAboveRouter={presentation === 'retained'} presentationSlotId="perf-stream"
            policy={{ browserEnabled: true, viewTargetsEnabled: true, diagnosticsEnabled: false, contextEnabled: false }}
            pluginBrowserActionContext={{ sessionId: view.browserSessionId, machineId: 'machine_1', serverId }} />;
        const screen = await renderScreen(<RetainedPresentationSlotsProvider>{host}</RetainedPresentationSlotsProvider>, {
            // Native layout must place the retained picture before presentation
            // demand can subscribe to its capture source through the real binder.
            createNodeMock: element => element.props.testID === 'browser-keepalive-placeholder-perf-stream'
                ? { measureInWindow: (publish: (x: number, y: number, width: number, height: number) => void) => publish(0, 0, 780, 493) }
                : null,
        });
        if (presentation === 'retained') await act(async () => {
            invokeTestInstanceHandler(screen.findHostByTestId('browser-keepalive-placeholder-perf-stream'), 'onLayout');
        });
        await flushHookEffects({ cycles: 6, turns: 6 });
        await waitForStreamAdmission();
        const streamId: string = screen.findByType(BrowserStreamedTarget).props.runtime.input.streamId;
        const deliver = async (sequence: number) => act(async () => {
            const bytes = new Uint8Array([sequence, 2, 3]);
            const envelope: MachineLiveStreamRelayEnvelopeV1 = { v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1',
                message: { kind: 'frame', frame: { v: 1, streamId, sequence, timestampMs: sequence,
                    codecId: 'image.mjpeg', payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64',
                    payloadBase64: encodeBase64(bytes), payloadSizeBytes: bytes.byteLength } } };
            for (const listener of boundary.listeners) listener(envelope);
        });
        await deliver(1);
        const shellInputs = new Set([screen.findByType(BrowserShell).props]);
        const pictures = new Set([screen.findByType(LiveStreamPlayer).props.state.lastFrameUrl]);
        for (let sequence = 2; sequence <= 21; sequence += 1) {
            await deliver(sequence);
            shellInputs.add(screen.findByType(BrowserShell).props);
            pictures.add(screen.findByType(LiveStreamPlayer).props.state.lastFrameUrl);
        }
        console.info('PERF-1 twenty-frame propagation', { shellInputVersions: shellInputs.size, pictures: pictures.size });
        expect(pictures.size).toBe(21);
        expect(shellInputs.size).toBe(1);
        await screen.update(<RetainedPresentationSlotsProvider />);
        expect(boundary.listeners.size).toBe(0);
        await screen.unmount();
        expect(boundary.listeners.size).toBe(0);
    });

    it('ingests exact-view controller and closed metadata through one socket subscriber without decoding it as pixels', async () => {
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        let state = { ...createBrowserControlState(), viewsById: { [view.viewId]: view } };
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({ view, machineId: 'machine_1', serverId,
            onBrowserEvent: event => { state = applyBrowserControlEvent(state, event); } }));
        await flushHookEffects({ cycles: 6, turns: 6 });
        await waitForStreamAdmission();
        const streamId = hook.getCurrent()?.input?.streamId;
        expect(streamId).toBeTruthy();
        if (!streamId) return;
        expect(boundary.listeners.size).toBe(1); // Required single-subscription contract, not a wiring count.
        const before = hook.getCurrent()?.playerState;
        const controller = { kind: 'controllerChanged', eventId: 'human', occurredAt: 1, browserSessionId: view.browserSessionId,
            viewId: view.viewId, navigationGeneration: 0,
            state: { browserSessionId: view.browserSessionId, viewId: view.viewId, controller: 'human', controlEpoch: 3 } };
        const hints = { viewport: { width: 390, height: 844, deviceScaleFactor: 3 },
            viewerInput: { controlling: true, controlEpoch: 3 },
            editableTarget: { editable: true, inputMode: 'email', multiline: false, secret: false } };
        const metadata = (events: readonly unknown[], targetStreamId = streamId,
            viewerHints: Record<string, unknown> = hints): MachineLiveStreamRelayEnvelopeV1 => {
            const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, events, ...viewerHints }));
            return { v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1', message: { kind: 'frame', frame: {
                v: 1, streamId: targetStreamId, sequence: 1, timestampMs: 1, codecId: 'image.mjpeg', payloadKind: 'metadata',
                payloadEncoding: 'binary_base64', payloadBase64: encodeBase64(bytes), payloadSizeBytes: bytes.byteLength,
            } } };
        };
        await act(async () => { for (const listener of boundary.listeners) listener(metadata([controller], 'foreign-stream')); });
        expect(state.viewsById[view.viewId].automationController).toBeUndefined();
        expect(hook.getCurrent()?.input).not.toMatchObject(hints);
        await act(async () => { for (const listener of boundary.listeners) listener(metadata([controller])); });
        expect(state.viewsById[view.viewId].automationController).toMatchObject({ controller: 'human', controlEpoch: 3 });
        expect(hook.getCurrent()?.input).toMatchObject(hints);
        expect(hook.getCurrent()?.playerState).toBe(before);
        const hoveredLink = 'https://example.test/next';
        const deliverHover = async (viewerHints: Record<string, unknown>, targetStreamId = streamId) => {
            await act(async () => { for (const listener of boundary.listeners) listener(metadata([], targetStreamId, viewerHints)); });
        };
        await deliverHover({ hoveredLink }, 'foreign-stream');
        expect(hook.getCurrent()?.input?.hoveredLink ?? null).toBeNull();
        await deliverHover({ hoveredLink });
        expect(hook.getCurrent()?.input?.hoveredLink).toBe(hoveredLink);
        await deliverHover({ hoveredLink: null });
        expect(hook.getCurrent()?.input?.hoveredLink).toBeNull();
        await deliverHover({ hoveredLink });
        const navigationState = (navigationGeneration: number, title: string) => ({
            kind: 'navigationStateChanged', eventId: title, occurredAt: 1, browserSessionId: view.browserSessionId,
            viewId: view.viewId, navigationGeneration, title, loadingState: 'idle', canGoBack: true, canGoForward: false,
        });
        const deliverMetadata = async (event: unknown, viewerHints: Record<string, unknown> = {}) => {
            await act(async () => { for (const listener of boundary.listeners) listener(metadata([event], streamId, viewerHints)); });
        };
        await deliverMetadata(navigationState(0, 'Updated title'));
        expect(hook.getCurrent()?.input?.editableTarget).toEqual(hints.editableTarget);
        expect(hook.getCurrent()?.input?.hoveredLink).toBe(hoveredLink);
        await deliverMetadata(navigationState(1, 'Another page'));
        expect(hook.getCurrent()?.input?.hoveredLink).toBeNull();
        expect(hook.getCurrent()?.input?.editableTarget).toBeNull();
        const freshTarget = { editable: true, inputMode: 'numeric', multiline: false, secret: false };
        await deliverMetadata(navigationState(2, 'Page with a focused field'), { editableTarget: freshTarget });
        expect(hook.getCurrent()?.input?.editableTarget).toEqual(freshTarget);
        await deliverMetadata(navigationState(2, 'Focused page title'));
        expect(hook.getCurrent()?.input?.editableTarget).toEqual(freshTarget);
        // Equal geometry can still change the deliberate mode shown in the toolbar.
        await act(async () => { for (const listener of boundary.listeners) listener(metadata([], streamId,
            { ...hints, viewport: { ...hints.viewport, emulation: { kind: 'preset', presetId: 'phone' } } })); });
        expect(hook.getCurrent()?.input?.viewport?.emulation).toEqual({ kind: 'preset', presetId: 'phone' });
        await act(async () => { for (const listener of boundary.listeners) listener(metadata([], streamId,
            { ...hints, viewport: { ...hints.viewport, emulation: { kind: 'fitViewer' } } })); });
        expect(hook.getCurrent()?.input?.viewport?.emulation).toEqual({ kind: 'fitViewer' });
        await deliverHover({ hoveredLink });
        expect(hook.getCurrent()?.input?.hoveredLink).toBe(hoveredLink);
        await act(async () => { for (const listener of boundary.listeners) listener(metadata([controller], streamId,
            { viewerInput: { controlling: false, controlEpoch: 4 }, viewport: hints.viewport })); });
        expect(hook.getCurrent()?.input?.editableTarget).toBeNull();
        expect(hook.getCurrent()?.input?.hoveredLink).toBeNull();
        await act(async () => { for (const listener of boundary.listeners) listener(metadata([{ kind: 'viewClosed', eventId: 'close', occurredAt: 2,
            browserSessionId: view.browserSessionId, viewId: view.viewId }])); });
        expect(state.viewsById[view.viewId]).toBeUndefined();
        await hook.unmount();
        expect(boundary.listeners.size).toBe(0);
    });

    it.each(['target-destroyed', 'capture-terminal-first', 'capture-unavailable', 'adapter-unavailable', 'adapter-unavailable-late', 'adapter-unavailable-empty', 'discovery-failed'] as const)('returns workspace selection only for a removed popup after native capture termination (%s)', async closePath => {
        const removed = closePath === 'target-destroyed' || closePath === 'capture-terminal-first';
        const unavailable = closePath.startsWith('adapter-unavailable');
        const listeners = new Set<BrowserSidecarCdpEventSubscriber>();
        let rejectFrameAck: ((error: Error) => void) | undefined;
        let closeTransport!: (error: BrowserSidecarCdpTransportError) => void;
        const closed = new Promise<BrowserSidecarCdpTransportError>(resolve => { closeTransport = resolve; });
        let publishWatch: ((result: unknown) => void) | undefined;
        if (unavailable) boundary.watchViews = async ({ signal }) => new Promise(resolve => {
            publishWatch = resolve;
            signal?.addEventListener('abort', () => resolve({ error: 'aborted' }), { once: true });
        });
        const created = await createBrowserSidecarCdpControlAdapterFactory({
            browserSessionId: view.browserSessionId, sidecarId: 'popup-sidecar',
            pipe: { readable: new PassThrough(), writable: new PassThrough() },
            connectTransport: async () => ({ transport: {
                closed,
                openPage: async () => ({ targetId: 'popup-target', sessionId: 'popup-cdp' }),
                dispatchPageCommand: async command => {
                    if (closePath !== 'target-destroyed' && command.method === 'Page.screencastFrameAck') {
                        return await new Promise((_, reject) => { rejectFrameAck = reject; });
                    }
                    return {};
                },
                dispatchBrowserCommand: async () => ({ success: true }),
                subscribeCdpEvents: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
            } }),
        })({ machineId: 'machine_1' });
        if (!created.ok || !created.contextCapture) throw new Error('Missing popup CDP owner');
        const lifecycleBroker = createBrowserDaemonControlBroker();
        lifecycleBroker.registerAdapter(created.adapter);
        const lifecycleDiscovery = createBrowserDaemonViewDiscovery({ broker: lifecycleBroker });
        const producer = createBrowserCdpScreencastProducer({ contextCapture: created.contextCapture });
        const registry = createMachineLiveStreamCaptureRegistry();
        const registration = registerBrowserLiveCapture({ registry, contextCapture: created.contextCapture, producer, automation: () => null });
        const produced: MachineLiveStreamRelayEnvelopeV1[] = [];
        const relay = createMachineLiveStreamRelayTerminator({ machineId: 'machine_1', nowMs: Date.now,
            captureAdapter: createDaemonMachineLiveStreamCaptureAdapter(registry), emitEnvelope: envelope => {
                produced.push(envelope);
                for (const listener of boundary.listeners) listener(envelope);
            } });
        const child = { browserSessionId: view.browserSessionId, viewId: 'popup' };
        await created.adapter.dispatchCommand({ kind: 'openView', commandId: 'open-popup', focus: true,
            ...child, platform: 'web', target: view.target });
        const childSource = registry.resolve({ sourceId: browserViewKey(child) });
        if (!childSource.ok) throw new Error('Missing popup capture source');
        const { createBrowserWorkspaceOpeningFixture } = await import('@/dev/testkit/fixtures/browserWorkspaceOpening');
        const { applyCloseDetailsTab, applyOpenDetailsTab, createEmptyPaneDetailsState } = await import('@/components/appShell/panes/details/workspace/detailsWorkspaceReducer');
        const { resolveBrowserViewTargetOpenTab } = await import('../surfaces/openBrowserTargetInWorkspace');
        const parentTab = resolveBrowserViewTargetOpenTab({ scope: 'sessionDetails', platform: 'web' }, view.target).tab;
        let details = applyOpenDetailsTab(createEmptyPaneDetailsState(), { tab: parentTab, openAs: 'pinned' });
        let openedTabs = 0;
        let discoveryReadsWhenClosed: number | undefined;
        const discoveryReadCount = () => boundary.requests.filter(request => typeof request === 'object' && request !== null
            && 'method' in request && request.method === 'daemon.browser.view.list').length;
        const opener = createBrowserWorkspaceOpeningFixture({ scope: 'sessionDetails', platform: 'web',
            browserFeatureDecision: { featureId: 'browser', state: 'enabled', blockedBy: null,
                blockerCode: 'none', diagnostics: [], evaluatedAt: 1, scope: { scopeKind: 'runtime' } },
            openDetailsTab: tab => { openedTabs++; details = applyOpenDetailsTab(details, { tab, openAs: 'pinned' }); } });
        const source = { v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } };
        boundary.views = [daemonView(source)];
        const parentOpened = BrowserEventV1Schema.parse({ kind: 'viewOpened', browserSessionId: view.browserSessionId,
            viewId: view.viewId, eventId: 'parent-open', occurredAt: 1, platform: 'web', adapterKind: 'chromiumSidecar',
            engineKind: 'streamedSurface', target: view.target, adapterCapabilities: view.adapterCapabilities });
        const initialBrowserState = applyBrowserControlEvent(createBrowserControlState(), parentOpened);
        const openRequests: unknown[] = [];
        if (closePath === 'adapter-unavailable-empty') {
            boundary.actionDispatch = async (_actionId, input) => {
                const { BrowserOpenViewCommandV1Schema } = await import('@happier-dev/protocol/browser/control/v1');
                const command = BrowserOpenViewCommandV1Schema.parse(input);
                openRequests.push(command);
                return { v: 1, commandId: command.commandId, status: 'failed', adapterKind: 'chromiumSidecar',
                    completion: 'known', error: { code: 'browser_limit_reached', message: 'Browser limit reached.', retryable: true } };
            };
            const actionHome = await network.addHome(home.serverUrl, home.accountId, { serverIdentityId: 'srv_browser_stream' });
            const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
            await restoreServerAccountForTest({ serverUrl: home.serverUrl, serverIdentityId: 'srv_browser_stream',
                credentials: { token: actionHome.token }, request: network.request });
        }
        const screen = await renderScreen(<BrowserSurfaceHost browserSessionId={view.browserSessionId} platform="web"
            initialBrowserState={initialBrowserState}
            pluginBrowserActionContext={{ machineId: 'machine_1', serverId, sessionId: 'session_1' }}
            policy={{ browserEnabled: true, viewTargetsEnabled: true, diagnosticsEnabled: false, contextEnabled: false }}
            onOpenTarget={opener.open} testID="popup-host" />);
        try {
            await flushHookEffects({ cycles: 6, turns: 6 });
            await waitForStreamAdmission();
            const start = boundary.requests.find((request): request is { method: string; payload: unknown } =>
                typeof request === 'object' && request !== null && 'method' in request && request.method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START);
            const { startRequest } = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse(start?.payload);
            const parent = daemonView(source);
            const opened = { ...parentOpened, viewId: 'popup', openerViewId: view.viewId,
                eventId: 'popup-open', currentUrl: 'https://example.test/popup' };
            const popupView = { ...parent, ...child, sourceId: browserViewKey(child), events: [opened],
                captureSource: childSource.source.capabilities };
            boundary.views = [parent, popupView];
            const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, events: [opened] }));
            await act(async () => {
                for (const listener of boundary.listeners) listener({ v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1',
                    message: { kind: 'frame', frame: { v: 1, streamId: startRequest.streamId, sequence: 1, timestampMs: 1,
                        codecId: 'image.mjpeg', payloadKind: 'metadata', payloadEncoding: 'binary_base64',
                        payloadBase64: encodeBase64(bytes), payloadSizeBytes: bytes.byteLength } } });
            });
            await flushHookEffects({ cycles: 6, turns: 6 });
            expect(openedTabs).toBe(1);
            const group = details.groupsById[details.focusedGroupId!];
            const tab = details.tabsByKey[group.activeTabKey!];
            expect(tab.key).not.toBe(parentTab.key);
            expect(group.tabKeys).toEqual([parentTab.key, tab.key]);
            expect(tab.resource).toMatchObject({ browserSessionId: view.browserSessionId, viewId: 'popup',
                target: { kind: 'streamedBrowser', streamId: browserViewKey(child), daemonView: child } });
            expect(boundary.requests.filter(request => typeof request === 'object' && request !== null
                && 'method' in request && request.method === 'daemon.browser.view.list')).toHaveLength(2);
            await screen.update(<BrowserSurfaceHost key="popup" browserSessionId={view.browserSessionId} platform="web"
                initialBrowserState={applyBrowserControlEvent(createBrowserControlState(), opened)}
                pluginBrowserActionContext={{ machineId: 'machine_1', serverId, sessionId: 'session_1' }}
                policy={{ browserEnabled: true, viewTargetsEnabled: true, diagnosticsEnabled: false, contextEnabled: false }}
                onOpenTarget={opener.open} onCloseTab={() => {
                    discoveryReadsWhenClosed = discoveryReadCount();
                    details = applyCloseDetailsTab(details, tab.key);
                }}
                testID="popup-host" />);
            await flushHookEffects({ cycles: 6, turns: 6 });
            const popupStart = boundary.requests.filter((request): request is { method: string; payload: unknown } =>
                typeof request === 'object' && request !== null && 'method' in request
                && request.method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START).at(-1);
            const popupStream = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse(popupStart?.payload).startRequest.streamId;
            expect(popupStream).not.toBe(startRequest.streamId);
            boundary.relaySend = raw => { relay.applyControl(MachineLiveStreamDecodedEnvelopeV1Schema.parse(raw)); };
            await act(async () => {
                expect(await relay.start(DaemonMachineLiveStreamRelayStartRequestV1Schema.parse(popupStart?.payload).startRequest, 'present_user'))
                    .toMatchObject({ ok: true });
            });
            const discoveryReadsBeforeClose = discoveryReadCount();
            boundary.views = unavailable ? []
                : closePath === 'capture-unavailable' ? [parent, { ...popupView, captureSource: undefined }] : [parent];
            if (closePath === 'discovery-failed') boundary.discoveryError = 'request_failed';
            await act(async () => {
                if (unavailable) {
                    if (closePath === 'adapter-unavailable-late') {
                        for (const listener of [...listeners]) listener({ method: 'Page.screencastFrame', sessionId: 'popup-cdp',
                            params: { sessionId: 1, data: 'AQID', metadata: { deviceWidth: 400, deviceHeight: 200 } } });
                        if (!rejectFrameAck) throw new Error('Missing native frame acknowledgement');
                        rejectFrameAck(new Error('Target closed'));
                        await Promise.resolve(); await Promise.resolve();
                    }
                    closeTransport(new BrowserSidecarCdpTransportError('cdp_transport_closed', 'Pipe closed'));
                    await Promise.resolve(); await Promise.resolve();
                    if (!publishWatch) throw new Error('Missing active discovery watch');
                    // A late observer reads the producer's terminal decision after capture teardown.
                    boundary.views = closePath === 'adapter-unavailable-empty' ? [] : lifecycleDiscovery.listViews(view.browserSessionId);
                    publishWatch({ protocolVersion: 1, views: boundary.views });
                } else if (closePath !== 'target-destroyed') {
                    for (const listener of [...listeners]) listener({ method: 'Page.screencastFrame', sessionId: 'popup-cdp',
                        params: { sessionId: 1, data: 'AQID', metadata: { deviceWidth: 400, deviceHeight: 200 } } });
                    if (!rejectFrameAck) throw new Error('Missing native frame acknowledgement');
                    rejectFrameAck(new Error('Target closed'));
                    await Promise.resolve(); await Promise.resolve();
                }
                // Chromium reports window.close() through Target.targetDestroyed. Do not inject
                // viewClosed into the UI: real capture/relay teardown determines what survives.
                if (removed) for (const listener of [...listeners]) listener({ method: 'Target.targetDestroyed', params: { targetId: 'popup-target' } });
                if (removed) boundary.views = [parent, ...lifecycleDiscovery.listViews(view.browserSessionId)];
            });
            await flushHookEffects({ cycles: 6, turns: 6 });
            expect(produced).toContainEqual(expect.objectContaining({ message: { kind: 'receipt', receipt: expect.objectContaining({
                reasonCode: 'capture_source_unavailable', terminal: true,
            }) } }));
            const closeMetadata = produced.flatMap(envelope => {
                if (envelope.message.kind !== 'frame' || envelope.message.frame.payloadKind !== 'metadata') return [];
                return BrowserEventBatchV1Schema.parse(JSON.parse(Buffer.from(envelope.message.frame.payloadBase64, 'base64').toString('utf8')))
                    .events.filter(event => event.kind === 'viewClosed');
            });
            expect(closeMetadata).toHaveLength(closePath === 'target-destroyed' ? 1 : 0);
            if (removed) expect(details.tabsByKey[tab.key]).toBeUndefined();
            else expect(details.tabsByKey[tab.key]).toBeDefined();
            if (unavailable) {
                expect(screen.findByType(BrowserShell).props.state.viewsById.popup).toMatchObject({
                    loadingState: 'failed', adapterRefreshStatus: 'error', lastError: 'cdp_transport_closed',
                });
                // The engine's terminal cause must reach the person after capture teardown;
                // retaining it only in Browser state leaves the viewer's recovery unexplained.
                const { t } = await import('@/text');
                const card = screen.findByType(SurfaceStateCard);
                expect(card.props.diagnosticCode).toBe('cdp_transport_closed');
                expect(card.props.title).toBe(t('browserPresence.stream.stoppedTitle'));
                expect(card.props.reason).toBe(t('browserPresence.stream.endedBody'));
                expect(boundary.listeners.size).toBe(0);
            }
            expect(details.groupsById[details.focusedGroupId!].activeTabKey).toBe(removed ? parentTab.key : tab.key);
            expect(details.tabsByKey[parentTab.key]).toBeDefined();
            if (closePath !== 'target-destroyed') {
                // One reconciliation decides closure. Selecting the opener can then discover its
                // own source; retained/error tabs must not keep retrying the unavailable capture.
                expect(removed ? discoveryReadsWhenClosed : discoveryReadCount()).toBe(discoveryReadsBeforeClose + 1);
            }
            if (unavailable) {
                const readsBeforeRetry = discoveryReadCount();
                await act(async () => { await screen.findByType(SurfaceStateCard).props.action.onPress(); });
                await flushHookEffects({ cycles: 6, turns: 6 });
                if (closePath === 'adapter-unavailable-empty') {
                    expect(openRequests).toEqual([expect.objectContaining({ viewId: 'popup', engineOverride: 'managed' })]);
                    expect(discoveryReadCount()).toBe(readsBeforeRetry);
                } else {
                    expect(discoveryReadCount()).toBe(readsBeforeRetry + 1);
                }
                expect(details.tabsByKey[tab.key]).toBeDefined();
                expect(screen.findByType(SurfaceStateCard).props.diagnosticCode).toBe('cdp_transport_closed');
                expect(screen.findByType(BrowserShell).props.state.viewsById.popup.loadingState).toBe('failed');
                if (closePath === 'adapter-unavailable-empty') {
                    // The computer no longer has the page, so Close removes the tab without asking it.
                    const { BrowserViewHost } = await import('../BrowserViewHost');
                    await act(async () => { await screen.findByType(BrowserViewHost).props.onClosePage(); });
                    await flushHookEffects({ cycles: 6, turns: 6 });
                    expect(details.tabsByKey[tab.key]).toBeUndefined();
                }
            }
        } finally {
            boundary.relaySend = null;
            await screen.unmount(); opener.dispose(); await relay.dispose(); registration.dispose(); await producer.dispose(); await created.dispose?.();
            boundary.watchViews = null;
        }
    });

    it.each([
        { retainedDuplicate: false, refused: false, takeover: false },
        { retainedDuplicate: true, refused: false, takeover: false },
        { retainedDuplicate: false, refused: true, takeover: false },
        { retainedDuplicate: false, refused: false, takeover: true },
    ])('saves binary downloads or surfaces their typed refusal through files.save (duplicate: $retainedDuplicate, refused: $refused, takeover: $takeover)', async ({ retainedDuplicate, refused, takeover }) => {
        const actionHome = await network.addHome(home.serverUrl, home.accountId, { serverIdentityId: 'srv_browser_stream' });
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        await restoreServerAccountForTest({ serverUrl: home.serverUrl, serverIdentityId: 'srv_browser_stream',
            credentials: { token: actionHome.token }, request: network.request });
        boundary.maxFrameBytes = 8000;
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        const blobs: Blob[] = [];
        const click = vi.fn();
        const createUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
            if (!(blob instanceof Blob)) throw new Error('expected Blob');
            blobs.push(blob); return 'blob:download';
        });
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        vi.stubGlobal('document', { createElement: () => ({ click, style: {}, remove() {} }),
            getElementById: () => null, head: { appendChild() {} }, body: { appendChild() {} } });
        const { BrowserPageInteractions } = await import('./BrowserPageInteractions');
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const opened = BrowserEventV1Schema.parse({ kind: 'viewOpened', eventId: 'download-open', occurredAt: 1,
            browserSessionId: view.browserSessionId, viewId: view.viewId, target: view.target,
            platform: view.platform, adapterKind: view.adapterKind, engineKind: view.engineKind,
            adapterCapabilities: view.adapterCapabilities, currentUrl: view.currentUrl });
        const screen = await renderScreen(<BrowserSurfaceHost browserSessionId={view.browserSessionId} platform="web"
            initialBrowserState={applyBrowserControlEvent(createBrowserControlState(), opened)}
            pluginBrowserActionContext={{ machineId: 'machine_1', serverId, sessionId: 'session_1' }}
            policy={{ browserEnabled: true, viewTargetsEnabled: true, diagnosticsEnabled: false, contextEnabled: false }} />);
        let hidden: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await flushHookEffects({ cycles: 6, turns: 6 });
            await waitForStreamAdmission();
            const start = boundary.requests.find((request): request is { method: string; payload: unknown } =>
                typeof request === 'object' && request !== null && 'method' in request && request.method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START);
            const { startRequest } = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse(start?.payload);
            const streamId = startRequest.streamId;
            let sequence = 1;
            await act(async () => {
                for (const listener of boundary.listeners) listener({ v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1',
                    message: { kind: 'frame', frame: { v: 1, streamId, sequence: sequence++, timestampMs: 1,
                        codecId: 'image.mjpeg', payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64',
                        payloadBase64: encodeBase64(new Uint8Array([1, 2, 3])), payloadSizeBytes: 3 } } });
            });
            const deliver = (batch: Record<string, unknown>) => {
                const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, events: [], ...batch }));
                for (const listener of boundary.listeners) listener({ v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1',
                    message: { kind: 'frame', frame: { v: 1, streamId, sequence: sequence++, timestampMs: 1, codecId: 'image.mjpeg',
                        payloadKind: 'metadata', payloadEncoding: 'binary_base64', payloadBase64: encodeBase64(bytes), payloadSizeBytes: bytes.byteLength } } });
            };
            await act(async () => deliver({ viewerInput: { controlling: !takeover, controlEpoch: 3 }, interactionState: {
                dialog: null, fileChooser: null, downloads: [{ downloadId: 'binary', name: 'binary.dat', state: 'completed', receivedBytes: 6, totalBytes: 6 }] } }));
            const bytes = new Uint8Array([0, 255, 128, 13, 10, 42]);
            const requested: number[] = [];
            boundary.relaySend = async raw => {
                const envelope = MachineLiveStreamDecodedEnvelopeV1Schema.parse(raw);
                if (envelope.message.kind !== 'sideband_control' || envelope.message.control.kind !== 'browser_input') return;
                const { event, eventId } = envelope.message.control;
                if (event.kind !== 'download') return;
                requested.push(event.byteLength);
                if (refused) {
                    deliver({ inputResult: BrowserAutomationActionResultV1Schema.parse({ v: 1, automationRequestId: eventId, status: 'failed',
                        errorCode: 'owner_disconnected', durationMs: 1, adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: true,
                        navigationGenerationBefore: 0, navigationGenerationAfter: 0, controlEpochBefore: 3, controlEpochAfter: 3 }) });
                    return;
                }
                expect(envelope.message.control.controlEpoch).toBe(3);
                // The source can return a shorter range to account for its metadata overhead.
                const chunk = bytes.slice(event.offset, event.offset + 2);
                deliver({ inputResult: BrowserAutomationActionResultV1Schema.parse({ v: 1, automationRequestId: eventId, status: 'succeeded',
                    durationMs: 1, adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: true,
                    navigationGenerationBefore: 0, navigationGenerationAfter: 0, controlEpochBefore: 3, controlEpochAfter: 3,
                    interactionResult: { kind: 'download', downloadId: 'binary', name: 'binary.dat', offset: event.offset,
                        dataBase64: encodeBase64(chunk), eof: event.offset + chunk.length === bytes.length } }) });
            };
            const interactions = screen.findByType(BrowserPageInteractions);
            expect(interactions.props.onSaveDownload).toBeTypeOf('function');
            if (retainedDuplicate) {
                hidden = await renderScreen(<BrowserSurfaceHost browserSessionId={view.browserSessionId} platform="web" visible={false}
                    initialBrowserState={applyBrowserControlEvent(createBrowserControlState(), opened)}
                    pluginBrowserActionContext={{ machineId: 'machine_1', serverId, sessionId: 'session_1' }}
                    policy={{ browserEnabled: true, viewTargetsEnabled: true, diagnosticsEnabled: false, contextEnabled: false }} />);
                await flushHookEffects();
            }
            await screen.pressByTestIdAsync(`${interactions.props.testID}-downloads-binary-save`);
            if (refused) {
                expect(requested).toEqual([8000]);
                expect(click).not.toHaveBeenCalled();
                const { t } = await import('@/text');
                const details = alert.mock.calls[0]?.[2]?.find(button => button.text === t('approvals.technicalDetails'));
                expect(details?.onPress).toBeTypeOf('function');
                await act(async () => { details?.onPress?.(); });
                expect(alert).toHaveBeenLastCalledWith(t('approvals.technicalDetails'), expect.any(String));
                const technicalDetails = readActionFailureDetails(alert.mock.calls.at(-1)![1]!);
                expect(technicalDetails).toMatchObject({ code: 'owner_disconnected' });
                return;
            }
            await vi.waitFor(() => expect(click).toHaveBeenCalledOnce());
            expect(alert.mock.calls).toEqual([]);
            expect(requested).toEqual([8000, 8000, 8000]);
            expect(click).toHaveBeenCalledOnce();
            expect(blobs).toHaveLength(1);
            expect(new Uint8Array(await blobs[0].arrayBuffer())).toEqual(bytes);
        } finally { await hidden?.unmount(); await screen.unmount(); alert.mockRestore(); createUrl.mockRestore(); revoke.mockRestore(); vi.unstubAllGlobals(); }
    });

    it('relays controlling-viewer copy, cut and paste through clipboard input and the system clipboard', async () => {
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        const written: string[] = [];
        class HostClipboardItem { constructor(readonly content: Record<string, Promise<Blob>>) {} }
        vi.stubGlobal('ClipboardItem', HostClipboardItem);
        vi.stubGlobal('navigator', { clipboard: { write: async (items: HostClipboardItem[]) => {
            written.push(await (await items[0].content['text/plain']).text());
        } } });
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({ view, machineId: 'machine_1', serverId }));
        try {
            await flushHookEffects({ cycles: 6, turns: 6 });
            await waitForStreamAdmission();
            const streamId = hook.getCurrent()?.input?.streamId;
            if (!streamId) throw new Error('stream missing');
            let sequence = 1;
            const deliver = (batch: Record<string, unknown>) => {
                const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, events: [], ...batch }));
                for (const listener of boundary.listeners) listener({ v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1',
                    message: { kind: 'frame', frame: { v: 1, streamId, sequence: sequence++, timestampMs: 1, codecId: 'image.mjpeg',
                        payloadKind: 'metadata', payloadEncoding: 'binary_base64', payloadBase64: encodeBase64(bytes), payloadSizeBytes: bytes.byteLength } } });
            };
            await act(async () => deliver({ viewerInput: { controlling: false, controlEpoch: 3 } }));
            expect(hook.getCurrent()?.input?.clipboardShortcut).toBeUndefined();
            await act(async () => deliver({ viewerInput: { controlling: true, controlEpoch: 3 } }));
            const events: unknown[] = [];
            boundary.relaySend = raw => {
                const envelope = MachineLiveStreamDecodedEnvelopeV1Schema.parse(raw);
                if (envelope.message.kind !== 'sideband_control' || envelope.message.control.kind !== 'browser_input') return;
                const { event, eventId } = envelope.message.control;
                events.push(event);
                deliver({ inputResult: BrowserAutomationActionResultV1Schema.parse({ v: 1, automationRequestId: eventId,
                    status: 'succeeded', durationMs: 1, adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: true,
                    navigationGenerationBefore: 0, navigationGenerationAfter: 0, controlEpochBefore: 3, controlEpochAfter: 3,
                    ...(event.kind === 'clipboard' && event.action !== 'paste' ? { interactionResult: { kind: 'clipboard', text: `  ${event.action}\n` } } : {}) }) });
            };
            for (const action of ['copy', 'cut', 'paste'] as const) await act(async () => {
                hook.getCurrent()?.input?.clipboardShortcut?.(action);
                await flushHookEffects();
            });
            expect(events).toEqual([
                expect.objectContaining({ kind: 'clipboard', action: 'copy' }),
                expect.objectContaining({ kind: 'clipboard', action: 'cut' }),
                expect.objectContaining({ kind: 'clipboard', action: 'paste', text: clipboardBoundary.text }),
            ]);
            expect(written).toEqual(['  copy\n', '  cut\n']);
        } finally { await hook.unmount(); vi.unstubAllGlobals(); }
    });

    it('exposes the human interaction state and answers it on browser_input at the admitted control epoch', async () => {
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({ view, machineId: 'machine_1', serverId }));
        await flushHookEffects({ cycles: 6, turns: 6 });
        await waitForStreamAdmission();
        const streamId = hook.getCurrent()?.input?.streamId;
        if (!streamId) throw new Error('stream not admitted');
        // Before the daemon projects an epoch there is nothing to answer with.
        expect(hook.getCurrent()?.input?.sendInput).toBeUndefined();
        const deliver = async (batch: Record<string, unknown>) => act(async () => {
            const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, events: [], ...batch }));
            const envelope: MachineLiveStreamRelayEnvelopeV1 = { v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1',
                message: { kind: 'frame', frame: { v: 1, streamId, sequence: 1, timestampMs: 1, codecId: 'image.mjpeg',
                    payloadKind: 'metadata', payloadEncoding: 'binary_base64', payloadBase64: encodeBase64(bytes),
                    payloadSizeBytes: bytes.byteLength } } };
            for (const listener of boundary.listeners) listener(envelope);
        });
        const interactionState = { dialog: { dialogId: 'd1', type: 'confirm', message: 'Discard the draft?' },
            fileChooser: null, downloads: [{ downloadId: 'dl1', name: 'report.pdf', state: 'inProgress', receivedBytes: 10, totalBytes: 40 }] };
        await deliver({ viewerInput: { controlling: false, controlEpoch: 3 }, interactionState });
        expect(hook.getCurrent()?.input?.interaction).toEqual(interactionState);
        expect(hook.getCurrent()?.input?.saveDownload).toBeTypeOf('function');
        // A later batch without interaction state keeps the last one (it is latest-wins, not per batch).
        const kept = hook.getCurrent()?.input?.interaction;
        await deliver({ viewerInput: { controlling: false, controlEpoch: 3 } });
        expect(hook.getCurrent()?.input?.interaction).toBe(kept);

        await act(async () => { hook.getCurrent()?.input?.sendInput?.({ kind: 'dialog', dialogId: 'd1', accept: true }); });
        expect(boundary.sent).toContainEqual(expect.objectContaining({ message: { kind: 'sideband_control', control: expect.objectContaining({
            kind: 'browser_input', sourceId: 'browser-view-key-1', streamId, controlEpoch: 3,
            event: expect.objectContaining({ kind: 'dialog', target: 'page', dialogId: 'd1', accept: true, sequence: expect.any(Number) }),
        }) } }));
        await hook.unmount();
    });

    it('does nothing for views the app renders itself', async () => {
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook(() => useBrowserStreamedSurfaceRuntime({
            view: { ...view, adapterKind: 'externalUrl', engineKind: 'webIframe' } as BrowserControlViewState,
            machineId: 'machine_1',
            serverId,
        }));
        expect(hook.getCurrent()).toBeNull();
    });

    it.each(['hover', 'wheel', 'modifiers', 'alert', 'confirm', 'prompt', 'download', 'reopen-stop-first', 'reopen-start-first'] as const)('delivers viewer %s through the real input layer and stream runtime to CDP', async kind => {
        const reopening = kind === 'reopen-stop-first' || kind === 'reopen-start-first';
        const frames: FrameRequestCallback[] = [];
        if (kind === 'hover') {
            vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
            vi.stubGlobal('cancelAnimationFrame', () => {});
        }
        // The renderer's native node is an OS boundary. Keep actual event subscription/dispatch.
        const wheelTarget = Object.assign(new EventTarget(), { focus() {},
            getBoundingClientRect: () => ({ left: 0, top: 0 }) });
        const listeners = new Set<BrowserSidecarCdpEventSubscriber>();
        const commands: Array<{ method: string; params?: Record<string, unknown> }> = [];
        let openDialog = false;
        let downloadPath = '';
        let finishDialogClick: (() => void) | undefined;
        const emit = (method: string, params: Record<string, unknown>) => {
            for (const listener of [...listeners]) listener({ method, sessionId: 'cdp-page', params });
        };
        // Only Chromium/CDP and the file/network boundaries above are substituted.
        const transport = {
            openPage: async () => ({ targetId: 'page', sessionId: 'cdp-page' }),
            dispatchPageCommand: async (command: (typeof commands)[number]) => {
                commands.push(command);
                if (command.method === 'Runtime.evaluate') return { result: { value: 'complete' } };
                if (command.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'download-frame' } } };
                if (openDialog && command.method === 'Input.dispatchMouseEvent' && command.params?.type === 'mouseReleased') {
                    openDialog = false;
                    emit('Page.javascriptDialogOpening', { type: kind, message: 'A page question', defaultPrompt: 'guest' });
                    // Real Chromium keeps dispatchMouseEvent pending until the dialog is answered.
                    await new Promise<void>(resolve => { finishDialogClick = resolve; });
                }
                if (command.method === 'Page.handleJavaScriptDialog') { finishDialogClick?.(); emit('Page.javascriptDialogClosed', {}); }
                return {};
            },
            dispatchBrowserCommand: async (command: (typeof commands)[number]) => {
                if (command.method === 'Browser.setDownloadBehavior' && typeof command.params?.downloadPath === 'string') {
                    downloadPath = command.params.downloadPath;
                }
                return { success: true };
            },
            subscribeCdpEvents: (listener: BrowserSidecarCdpEventSubscriber) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        };
        const created = await createBrowserSidecarCdpControlAdapterFactory({ browserSessionId: view.browserSessionId, sidecarId: 'sidecar',
            endpointSource: { kind: 'devtoolsStderr', stderr: 'DevTools listening on ws://127.0.0.1:9222/devtools/browser/test' },
            connectTransport: async () => ({ transport }) })({ machineId: 'machine_1' });
        if (!created.ok || !created.contextCapture) throw new Error('Missing CDP owner');
        const contextCapture = created.contextCapture;
        const automation = createBrowserAutomationDaemonService({ adapter: createBrowserAutomationCdpAdapter({
            transport: createControlAdapterAutomationTransport({ adapter: created.adapter, contextCapture }),
        }) });
        const producer = createBrowserCdpScreencastProducer({ contextCapture });
        const registry = createMachineLiveStreamCaptureRegistry();
        const registration = registerBrowserLiveCapture({ registry, contextCapture, producer, automation: () => automation });
        const downloadResults: unknown[] = [];
        const relay = createMachineLiveStreamRelayTerminator({ machineId: 'machine_1', nowMs: Date.now,
            captureAdapter: createDaemonMachineLiveStreamCaptureAdapter(registry), emitEnvelope: envelope => {
                if (kind === 'download' && envelope.message.kind === 'frame' && envelope.message.frame.payloadKind === 'metadata') {
                    const batch = BrowserEventBatchV1Schema.parse(JSON.parse(Buffer.from(envelope.message.frame.payloadBase64, 'base64').toString()));
                    if (batch.inputResult) downloadResults.push(batch.inputResult);
                }
                for (const listener of boundary.listeners) listener(envelope);
            } });
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const measured = vi.fn();
        let current: ReturnType<typeof useBrowserStreamedSurfaceRuntime>;
        function Probe({ enabled = true }: { enabled?: boolean }) {
            const runtime = useBrowserStreamedSurfaceRuntime({ view, machineId: 'machine_1', serverId, enabled });
            current = runtime;
            return <BrowserStreamedTarget runtime={runtime} agentName="Agent" onPageRectChange={reopening ? measured : undefined} testID="input-contract" />;
        }
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await created.adapter.dispatchCommand({ kind: 'openView', commandId: 'open', focus: true,
                browserSessionId: view.browserSessionId, viewId: view.viewId, platform: 'web', target: view.target });
            if (reopening) emit('Page.frameNavigated', { frame: { id: 'main-frame', loaderId: 'original-page', url: view.currentUrl } });
            const sourceId = browserViewKey(view);
            const source = registry.resolve({ sourceId });
            if (!source.ok) throw new Error('Missing capture');
            boundary.views = [{ ...daemonView(source.source.capabilities), sourceId }];
            let delayedStop: ReturnType<typeof MachineLiveStreamDecodedEnvelopeV1Schema.parse> | undefined;
            let holdStop = kind === 'reopen-start-first';
            const taps: Array<{ streamId: string; result: ReturnType<typeof relay.applyControl> }> = [];
            boundary.relaySend = raw => {
                const envelope = MachineLiveStreamDecodedEnvelopeV1Schema.parse(raw);
                const { message } = envelope;
                if (holdStop && message.kind === 'control' && message.control.kind === 'stop') {
                    delayedStop = envelope;
                    return;
                }
                const result = relay.applyControl(envelope);
                if (message.kind === 'sideband_control' && message.control.kind === 'tap') {
                    taps.push({ streamId: message.control.streamId, result });
                }
            };
            const starts: Array<Awaited<ReturnType<typeof relay.start>>> = [];
            if (reopening) boundary.startRelay = async payload => {
                const { startRequest } = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse(payload);
                const result = await relay.start(startRequest, 'present_user');
                starts.push(result);
                return { protocolVersion: 1, result };
            };
            screen = await renderScreen(<Probe />, { createNodeMock: element =>
                element.props.testID === 'input-contract-input-capture' ? wheelTarget : null });
            await flushHookEffects({ cycles: 6, turns: 6 });
            await waitForStreamAdmission();
            const call = boundary.requests.find(request => (request as { method: string }).method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START);
            const { startRequest } = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse((call as { payload: unknown }).payload);
            if (reopening) {
                await vi.waitFor(() => expect(starts).toEqual([{ ok: true, streamId: startRequest.streamId }]));
            } else {
                await act(async () => { expect(await relay.start(startRequest, 'present_user')).toMatchObject({ ok: true }); });
            }
            await act(async () => { emit('Page.screencastFrame', { sessionId: 1, data: 'AQID', metadata: { deviceWidth: 400, deviceHeight: 200 } }); });
            await act(async () => { screen?.findHostByTestId('input-contract-live')?.props.onLayout({ nativeEvent: { layout: { width: 800, height: 400 } } }); });
            const capture = () => screen!.findHostByTestId('input-contract-input-capture')!;
            const click = async (x = 400, y = 200) => act(async () => {
                capture().props.onFocus();
                capture().props.onResponderStart({ nativeEvent: { locationX: x, locationY: y, timestamp: 1 } });
                capture().props.onResponderRelease({ nativeEvent: { locationX: x, locationY: y, timestamp: 2 } });
            });
            if (reopening) {
                const imageLoaded = (width: number, height: number) => act(async () => {
                    screen?.findHostByTestId('input-contract-player-frame')?.props.onLoad({
                        nativeEvent: { source: { width, height } },
                    });
                });
                expect(current?.playerState?.lastFrameUrl).toContain('AQID');
                await imageLoaded(400, 200);
                expect(measured.mock.lastCall?.[0]).toMatchObject({ pageSize: { width: 400, height: 200 } });
                await act(async () => { screen?.findHostByTestId('input-contract-live')?.props.onLayout({ nativeEvent: { layout: { width: 400, height: 200 } } }); });
                await click(200, 100);
                await vi.waitFor(() => expect(taps).toMatchObject([{ streamId: startRequest.streamId, result: { ok: true } }]));
                const releases = () => commands.filter(command => command.method === 'Input.dispatchMouseEvent'
                    && command.params?.type === 'mouseReleased');
                await vi.waitFor(() => expect(releases()).toHaveLength(1));
                const oldEpoch = automation.getStatus(view).controlEpoch;
                await screen.update(<Probe enabled={false} />);
                await flushHookEffects();
                if (holdStop) expect(delayedStop).toBeDefined();
                else await vi.waitFor(() => expect(automation.getStatus(view).controller).toBe('none'));
                await screen.update(<Probe />);
                await vi.waitFor(() => expect(starts).toHaveLength(2));
                holdStop = false;
                if (delayedStop) await act(async () => { relay.applyControl(delayedStop!); });
                expect(starts[1], 'A fresh relay must start even if the old socket stop arrives after its RPC').toMatchObject({ ok: true });
                await vi.waitFor(() => {
                    const epoch = automation.getStatus(view).controlEpoch;
                    expect(epoch).not.toBe(oldEpoch);
                    expect(current?.input?.viewerInput?.controlEpoch).toBe(epoch);
                });
                const newStreamId = current?.input?.streamId;
                expect(newStreamId).toBeTruthy();
                expect(newStreamId).not.toBe(startRequest.streamId);
                await act(async () => { emit('Page.screencastFrame', { sessionId: 2, data: 'BAUG', metadata: { deviceWidth: 300, deviceHeight: 300 } }); });
                await vi.waitFor(() => expect(current?.playerState?.lastFrameUrl).toContain('BAUG'));
                await act(async () => { screen?.findHostByTestId('input-contract-live')?.props.onLayout({ nativeEvent: { layout: { width: 300, height: 300 } } }); });
                await imageLoaded(300, 300);
                const pageRect = measured.mock.lastCall?.[0];
                expect(pageRect).toMatchObject({ pageSize: { width: 300, height: 300 } });
                expect(pageRect.width).toBe(pageRect.height);
                await click(pageRect.x + pageRect.width / 2, pageRect.y + pageRect.height / 2);
                await vi.waitFor(() => expect(releases()).toHaveLength(2));
                await flushHookEffects();
                expect(releases().at(-1)?.params).toMatchObject({ x: 150, y: 150 });
                expect(taps).toMatchObject([
                    { streamId: startRequest.streamId, result: { ok: true } },
                    { streamId: newStreamId, result: { ok: true } },
                ]);
                expect(releases()).toHaveLength(2);
                return;
            }
            if (kind === 'download') {
                const firstViewer = { ...view, viewerId: 'first-interactive-viewer' };
                await act(async () => {
                    automation.registerViewer(firstViewer);
                    await automation.recordHumanInput({ ...firstViewer, authority: 'present_user' });
                });
                expect(automation.isViewerControlling(firstViewer)).toBe(true);
                const controlEpoch = automation.getStatus(view).controlEpoch;
                await vi.waitFor(() => expect(downloadPath).toBeTruthy());
                const downloadId = 'ready-download';
                await act(async () => {
                    for (const listener of [...listeners]) listener({ method: 'Browser.downloadWillBegin',
                        params: { frameId: 'download-frame', guid: downloadId, suggestedFilename: 'report.bin' } });
                    await writeFile(join(downloadPath, downloadId), Buffer.from([0, 255, 128]));
                    emit('Browser.downloadProgress', { guid: downloadId, state: 'completed', receivedBytes: 3, totalBytes: 3 });
                });
                expect(contextCapture.interactions?.getState(view)?.downloads).toContainEqual(expect.objectContaining({ downloadId, state: 'completed' }));
                for (const [sequence, id] of [downloadId, 'absent-download'].entries()) {
                    await act(async () => {
                        expect(relay.applyControl(MachineLiveStreamDecodedEnvelopeV1Schema.parse({
                            v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1',
                            message: { kind: 'sideband_control', control: { v: 1, kind: 'browser_input', sourceId,
                                streamId: startRequest.streamId, controlEpoch, eventId: `download-${sequence}`,
                                event: { kind: 'download', target: 'page', downloadId: id, byteLength: 3, offset: 0, sequence: sequence + 10 } } },
                        }))).toMatchObject({ ok: true });
                    });
                }
                await act(async () => {
                    await vi.waitFor(() => expect(downloadResults).toEqual(expect.arrayContaining([
                        expect.objectContaining({ automationRequestId: 'download-0', status: 'succeeded',
                            interactionResult: { kind: 'download', downloadId, name: 'report.bin', offset: 0, dataBase64: 'AP+A', eof: true } }),
                        expect.objectContaining({ automationRequestId: 'download-1', status: 'failed', errorCode: 'unsupported_action' }),
                    ])));
                });
                expect(automation.isViewerControlling(firstViewer)).toBe(true);
                expect(automation.getStatus(view).controlEpoch).toBe(controlEpoch);
                return;
            }
            const hover = () => wheelTarget.dispatchEvent(Object.assign(new Event('pointermove'),
                { clientX: 100, clientY: 100, pointerType: 'mouse', buttons: 0 }));
            if (kind === 'hover') {
                await act(async () => {
                    hover();
                    for (const frame of frames.splice(0)) frame(0);
                });
                expect(commands.filter(command => command.method === 'Input.dispatchMouseEvent')).toEqual([]);
                expect(automation.getStatus(view).controller).not.toBe('human');
            }
            await click();
            await vi.waitFor(() => expect(automation.getStatus(view).controller).toBe('human'));
            await flushHookEffects();
            commands.length = 0;
            if (kind === 'hover') {
                await act(async () => { hover(); hover(); });
                // Advance a browser frame, including work scheduled by the real player and status UI.
                await act(async () => { for (const frame of frames.splice(0)) frame(0); });
                await vi.waitFor(() => expect(commands.filter(command => command.method === 'Input.dispatchMouseEvent')
                    .map(command => command.params)).toEqual([{ type: 'mouseMoved', x: 50, y: 50 }]));
            } else if (kind === 'wheel') {
                const wheel = Object.assign(new Event('wheel', { cancelable: true }),
                    { clientX: 400, clientY: 200, deltaX: 12, deltaY: 420, deltaMode: 0 });
                await act(async () => { wheelTarget.dispatchEvent(wheel); });
                expect(wheel.defaultPrevented).toBe(true);
                await vi.waitFor(() => expect(commands).toContainEqual(expect.objectContaining({ method: 'Input.dispatchMouseEvent',
                    params: expect.objectContaining({ type: 'mouseWheel', x: 200, y: 100, deltaX: 12, deltaY: 420 }) })));
            } else if (kind === 'modifiers') {
                await act(async () => capture().props.onKeyDown({ key: 'a', ctrlKey: true, shiftKey: true, preventDefault() {}, stopPropagation() {} }));
                await vi.waitFor(() => expect(commands).toContainEqual(expect.objectContaining({ method: 'Input.dispatchKeyEvent',
                    params: expect.objectContaining({ type: 'keyDown', key: 'a', modifiers: 10 }) })));
                expect(commands.some(command => command.method === 'Input.insertText')).toBe(false);
            } else {
                openDialog = true;
                await click();
                // Single taps wait for the shared double-tap recognizer before reaching Chromium.
                await vi.waitFor(() => expect(commands).toContainEqual(expect.objectContaining({ method: 'Input.dispatchMouseEvent',
                    params: expect.objectContaining({ type: 'mouseReleased' }) })));
                await flushHookEffects({ cycles: 4, turns: 4 });
                expect(commands.filter(command => command.method === 'Page.handleJavaScriptDialog')).toEqual([]);
                expect(screen.findHostByTestId('input-contract-interaction-dialog')).not.toBeNull();
                if (kind === 'prompt') await act(async () => screen!.changeTextByTestId('input-contract-interaction-dialog-input', 'chosen answer'));
                await screen.pressByTestIdAsync('input-contract-interaction-dialog-ok');
                await vi.waitFor(() => expect(commands).toContainEqual(expect.objectContaining({ method: 'Page.handleJavaScriptDialog',
                    params: { accept: true, ...(kind === 'prompt' ? { promptText: 'chosen answer' } : {}) } })));
            }
        } finally {
            if (kind === 'hover') vi.unstubAllGlobals();
            finishDialogClick?.();
            boundary.relaySend = null;
            boundary.startRelay = null;
            await screen?.unmount(); await relay.dispose(); registration.dispose(); await producer.dispose(); automation.dispose(); await created.dispose?.();
        }
    });

    it('delivers three static-page clicks and their terminal metadata through registration, relay and viewer to the cursor', async () => {
        const listeners = new Set<BrowserSidecarCdpEventSubscriber>();
        const target = { x: 0.5, y: 0.25, width: 0.2, height: 0.1 };
        // Only Chromium and the existing network boundaries are substituted. Target publication,
        // controller snapshots, capture/relay, metadata ingestion, reducer, selector and cursor are real.
        const transport = {
            openPage: async () => ({ targetId: 'page', sessionId: 'cdp-page' }),
            dispatchPageCommand: async (command: { method: string; params?: Record<string, unknown> }) => {
                if (command.method === 'Runtime.evaluate') return { result: { value: { x: 200, y: 50, activeTarget: target } } };
                if (command.method === 'Input.dispatchMouseEvent' && command.params?.type === 'mouseReleased') {
                    await new Promise(resolve => setTimeout(resolve, 15));
                }
                return {};
            },
            dispatchBrowserCommand: async () => ({ success: true }),
            subscribeCdpEvents: (listener: BrowserSidecarCdpEventSubscriber) => {
                listeners.add(listener); return () => { listeners.delete(listener); };
            },
        };
        const identity = { browserSessionId: view.browserSessionId, viewId: view.viewId };
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: identity.browserSessionId, sidecarId: 'sidecar', transport });
        const contextCapture = { transport, resolvePageHandle: adapter.resolvePageHandle,
            getNavigationState: adapter.getNavigationState, subscribeCdpEvents: transport.subscribeCdpEvents,
            subscribeViewLifecycle: adapter.subscribeViewLifecycle };
        const automation = createBrowserAutomationDaemonService({ adapter: createBrowserAutomationCdpAdapter({
            transport: createControlAdapterAutomationTransport({ adapter, contextCapture }),
        }) });
        const producer = createBrowserCdpScreencastProducer({ contextCapture });
        const registry = createMachineLiveStreamCaptureRegistry();
        const registration = registerBrowserLiveCapture({ registry, contextCapture, producer, automation: () => automation });
        const produced: MachineLiveStreamRelayEnvelopeV1[] = [];
        const { machineLiveStreamRelayHandler } = await import('../../../../../server/sources/app/api/socket/machineLiveStreamRelayHandler');
        const { createFakeSocket, getSocketHandler } = await import('../../../../../server/sources/app/api/testkit/socketHarness');
        const { TEST_MACHINE_INSTALLATION_ID } = await import('../../../../../server/sources/app/api/testkit/machineAdmissionPersistenceBoundary');
        const sourceSocket = createFakeSocket({ id: 'static-page-source' });
        sourceSocket.data = { clientType: 'machine-scoped', machineId: 'machine_1', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID };
        const viewerSocket = createFakeSocket({ id: 'tab_1' });
        viewerSocket.data = { clientType: 'user-scoped' };
        const signingKey = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(19)), secretKey: new Uint8Array(32).fill(19) };
        let transit = Promise.resolve();
        const enqueue = (work: () => Promise<void>) => { transit = transit.then(work); };
        const flushTransit = async () => {
            let pending: Promise<void>;
            do { pending = transit; await pending; } while (pending !== transit);
        };
        let holdAcks = false;
        const acks: unknown[] = [];
        const relayContext = {
            resolveAccountEncryptionMode: async () => 'plain' as const,
            serverRoutedLiveStreamEnabled: true,
            relayCaps: {},
            relayAuthorizationTrustRoots: [{ keyId: 'static-page-key', publicKey: Buffer.from(signingKey.publicKey).toString('base64url') }],
            verifyViewerSocketOwnership: async ({ accountId }: { accountId: string }) => accountId === home.accountId,
            io: { to: (room: string) => ({ emit: (_event: string, wire: unknown) => {
                enqueue(async () => {
                    const decoded = await openMachineLiveStreamEnvelopeV1(wire, { mode: 'plain' });
                    if (!decoded.ok) throw new Error(decoded.code);
                    if (room === 'tab_1') for (const listener of boundary.listeners) listener(decoded.value);
                    else relay.applyControl(decoded.value);
                });
            } }) },
        };
        machineLiveStreamRelayHandler(home.accountId, sourceSocket as unknown as Parameters<typeof machineLiveStreamRelayHandler>[1], relayContext);
        machineLiveStreamRelayHandler(home.accountId, viewerSocket as unknown as Parameters<typeof machineLiveStreamRelayHandler>[1], relayContext);
        const sendFromSource = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
        const sendFromViewer = getSocketHandler(viewerSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
        boundary.relaySend = raw => {
            const message = (raw as MachineLiveStreamRelayEnvelopeV1).message;
            if (message.kind !== 'control' || message.control.kind !== 'ack') return;
            if (holdAcks) acks.push(raw);
            else enqueue(async () => { await sendFromViewer(raw); });
        };
        const relay = createMachineLiveStreamRelayTerminator({ machineId: 'machine_1',
            captureAdapter: createDaemonMachineLiveStreamCaptureAdapter(registry), nowMs: Date.now,
            emitEnvelope: envelope => {
                produced.push(envelope);
                enqueue(async () => {
                    const sealed = await sealMachineLiveStreamEnvelopeV1(envelope, { mode: 'plain' });
                    if (!sealed.ok) throw new Error(sealed.code);
                    await sendFromSource(sealed.value);
                });
            } });
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const { BrowserAgentCursor } = await import('../copresence/BrowserAgentCursor');
        const selectedTargets: Array<unknown> = [];
        const receivedControllers: Array<unknown> = [];
        let admittedStreamId: string | undefined;
        function Probe() {
            const [state, setState] = React.useState(() => ({ ...createBrowserControlState(), viewsById: { [view.viewId]: view } }));
            const runtime = useBrowserStreamedSurfaceRuntime({ view, machineId: 'machine_1', serverId,
                onBrowserEvent: event => {
                    if (event.kind === 'controllerChanged') receivedControllers.push(event.state);
                    setState(previous => applyBrowserControlEvent(previous, event));
                } });
            admittedStreamId = runtime?.input?.streamId;
            const presence = selectBrowserCopresence({ view, snapshot: null, controllerState: state.viewsById[view.viewId]?.automationController });
            const cursorTarget = presence.kind === 'agent' ? presence.target : null;
            selectedTargets.push(cursorTarget);
            return <BrowserAgentCursor target={cursorTarget} testID="composed-cursor" />;
        }
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await adapter.dispatchCommand({ kind: 'openView', commandId: 'open', focus: true, ...identity, platform: 'web', target: view.target });
            const sourceId = browserViewKey(identity);
            const source = registry.resolve({ sourceId });
            if (!source.ok) throw new Error('Browser capture source unavailable');
            boundary.views = [{ ...daemonView(source.source.capabilities), sourceId }];
            screen = await renderScreen(<Probe />);
            await flushHookEffects({ cycles: 6, turns: 6 });
            await waitForStreamAdmission();
            expect(admittedStreamId).toBeTruthy();
            const startCall = boundary.requests.find(request => (request as { method: string }).method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START);
            const { startRequest } = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse((startCall as { payload: unknown }).payload);
            if (!startRequest.authorization) throw new Error('Expected server relay authorization');
            const { resolveMachineAdmission } = await import('../../../../../server/sources/app/machines/machineAccess');
            expect(await resolveMachineAdmission({ actorAccountId: home.accountId, machineId: 'machine_1' }))
                .toMatchObject({ kind: 'admitted', installationId: TEST_MACHINE_INSTALLATION_ID });
            startRequest.authorization.signature = { keyId: 'static-page-key', alg: 'ml-dsa-65', valueBase64Url: Buffer.from(signMlDsa65(
                Buffer.from(createMachineLiveStreamRelayAuthorizationSigningInputV1(startRequest.authorization.payload), 'utf8'), signingKey.secretKey,
            )).toString('base64url') };
            await act(async () => { expect(await relay.start(startRequest, 'present_user')).toEqual({ ok: true, streamId: admittedStreamId }); });
            await act(flushTransit);
            holdAcks = true;
            await act(async () => {
                for (const listener of listeners) listener({ method: 'Page.screencastFrame', sessionId: 'cdp-page',
                    params: { sessionId: 1, data: 'AQID', metadata: { deviceWidth: 400, deviceHeight: 200 } } });
                await flushTransit();
            });
            await act(async () => {
                screen?.findByTestId('composed-cursor')?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 200 } } });
            });
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
            for (let index = 0; index < 3; index += 1) {
                receivedControllers.length = 0;
                let click: ReturnType<typeof automation.execute> | undefined;
                await act(async () => {
                    click = automation.execute({ v: 1, ...identity, automationRequestId: `static-click-${index}`, requestedBy: 'agent',
                        requesterRef: { kind: 'agent', id: 'agent' }, navigationGeneration: 0, timeoutMs: 10_000,
                        actionKind: 'click', payload: { selector: '#notes' } });
                    await flushTransit();
                });
                expect(receivedControllers).toContainEqual(expect.objectContaining({ activeTarget: target }));
                expect(selectedTargets).toContainEqual(target);
                expect(screen.findHostByTestId('composed-cursor-ring')).not.toBeNull();
                expect(automation.getStatus(identity)).toMatchObject({ activeTarget: target });
                await act(async () => { await vi.advanceTimersByTimeAsync(15); await flushTransit(); });
                expect(await click).toMatchObject({ status: 'succeeded' });
                expect(automation.getStatus(identity).activeTarget).toBeUndefined();
                expect(receivedControllers.at(-1)).toMatchObject({ controller: 'none' });
                expect(selectedTargets.at(-1)).toBeNull();
            }
            // Chromium emitted just one picture; metadata and terminal delivery need no repaint.
            expect(produced.filter(envelope => envelope.message.kind === 'frame'
                && envelope.message.frame.payloadKind === 'image_keyframe')).toHaveLength(1);
            // Settled targets fade at the existing cursor owner; the mounted children survive.
            expect(screen.findHostByTestId('composed-cursor-ring')).not.toBeNull();
            expect(produced.some(envelope => envelope.message.kind === 'frame' && envelope.message.frame.payloadKind === 'metadata')).toBe(true);
        } finally {
            vi.useRealTimers();
            holdAcks = false;
            for (const ack of acks) await sendFromViewer(ack);
            await flushTransit();
            boundary.relaySend = null;
            await screen?.unmount(); await relay.dispose(); await flushTransit();
            await getSocketHandler(sourceSocket, 'disconnect')(); await getSocketHandler(viewerSocket, 'disconnect')();
            registration.dispose(); await producer.dispose(); automation.dispose(); adapter.dispose();
        }
    });

    it('retains daemon facts after refresh, dispatches toolbar navigation and keeps recording and Attach page available', async () => {
        const history = [{ id: 1, url: 'https://browser.test/a' }, { id: 2, url: 'https://browser.test/b' },
            { id: 3, url: 'https://browser.test/c' }];
        const pageCommands: string[] = [];
        const historyEntries: unknown[] = [];
        const navigatedUrls: unknown[] = [];
        let cdpListener: Parameters<BrowserSidecarCdpEventSubscriber>[0] | undefined;
        const transport: BrowserSidecarCdpControlTransport = { openPage: async () => ({ targetId: 'target', sessionId: 'page' }),
                subscribeCdpEvents: listener => { cdpListener = listener; return () => { cdpListener = undefined; }; },
                dispatchBrowserCommand: async () => ({}), dispatchPageCommand: async command => {
                    pageCommands.push(command.method);
                    if (command.method === 'Page.navigate') navigatedUrls.push(command.params?.url);
                    if (command.method === 'Page.navigateToHistoryEntry') historyEntries.push(command.params?.entryId);
                    if (['Page.navigate', 'Page.reload', 'Page.navigateToHistoryEntry'].includes(command.method)) {
                        cdpListener?.({ method: 'Page.frameNavigated', sessionId: 'page', params: { frame: {
                            id: 'frame', loaderId: `document-${pageCommands.length}`, url: command.params?.url ?? history[1]!.url,
                        } } });
                        cdpListener?.({ method: 'Page.frameStoppedLoading', sessionId: 'page', params: { frameId: 'frame' } });
                    }
                    if (command.method === 'Page.getFrameTree') return { frameTree: { frame: {
                        id: 'frame', loaderId: 'initial', url: history[1]!.url,
                    } } };
                    if (command.method === 'Runtime.evaluate') return { result: { value: 'complete' } };
                    return command.method === 'Page.getNavigationHistory' ? { currentIndex: 1, entries: history } : {};
                } };
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: view.browserSessionId, sidecarId: 'toolbar', transport });
        await adapter.dispatchCommand({ kind: 'openView', commandId: 'open', browserSessionId: view.browserSessionId,
            viewId: view.viewId, target: { ...view.target, kind: 'externalUrl', url: history[1]!.url }, platform: 'web' });
        const candidate = adapter.listViews?.(view.browserSessionId)[0];
        if (!candidate) throw new Error('Expected real daemon discovery');
        const discovered = { ...candidate, captureSource: { v: 1, sourceId: candidate.sourceId, sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } } };
        boundary.views = [discovered];
        const { DaemonBrowserDiagnosticsSnapshotResponseV1Schema } = await import('@happier-dev/protocol/browser/diagnostics/v1');
        // An entry belongs to the page it was written on.
        const daemonConsole = (navigationGeneration: number) => DaemonBrowserDiagnosticsSnapshotResponseV1Schema.parse({ protocolVersion: 1,
            snapshot: { v: 1, machineId: 'machine_1', generatedAt: 1, refreshState: 'idle', diagnostics: [], events: [{
                v: 1, eventId: 'daemon-console', browserSessionId: view.browserSessionId, viewId: view.viewId,
                navigationGeneration, capturedAtMs: 1, family: 'console', kind: 'console.entry', fidelity: 'cdp',
                trusted: true, redaction: { level: 'metadataOnly' }, data: { level: 'info', text: 'Daemon console entry' },
            }] } });
        boundary.diagnosticsSnapshot = daemonConsole(0);
        const { BrowserDaemonViewV1Schema } = await import('@happier-dev/protocol/browser/control/v1');
        const { resolveBrowserDaemonStreamTarget } = await import('@/sync/domains/browser/store');
        const { resolveBrowserViewTargetOpen } = await import('../surfaces/openBrowserTargetInWorkspace');
        const target = resolveBrowserDaemonStreamTarget(BrowserDaemonViewV1Schema.parse(discovered));
        if (!target) throw new Error('Expected streamed source');
        const opened = resolveBrowserViewTargetOpen({ scope: 'sessionDetails', platform: 'web' }, target);
        const { recordingCapabilities } = resolveBrowserRecordingStartContext({ hasCdpScreencast: true,
            hasNativeViewCapture: false, hasLiveStreamCaptureRegistry: false })({
            browserSessionId: view.browserSessionId, viewId: view.viewId, profileId: 'profile',
            targetKind: 'streamedBrowser', adapterKind: 'chromiumSidecar', renderEngineKind: 'streamedSurface',
            captureKind: 'cdpScreencast', fidelity: 'cdp', navigationGeneration: 0,
            mimeType: 'video/webm', retentionClass: 'preSend' });
        const recordingControl = (current: BrowserControlViewState) => resolveBrowserRecordingControl({
            view: current, profileId: 'profile', state: createBrowserRecordingState(), recordingCapabilities, enabled: true,
        });
        // Recording admission uses the canonical capture profile for both seeded and hydrated bindings.
        expect(recordingControl(opened.seededState.viewsById[view.viewId]!)).toMatchObject({
            unavailable: null, startRequest: { captureKind: 'cdpScreencast', targetKind: 'streamedBrowser' },
        });
        const broker = createBrowserDaemonControlBroker();
        broker.registerAdapter(adapter);
        const automation = createBrowserAutomationDaemonService({ adapter: createBrowserAutomationCdpAdapter({
            transport: createControlAdapterAutomationTransport({ adapter, contextCapture: {
                transport, resolvePageHandle: adapter.resolvePageHandle, getNavigationState: adapter.getNavigationState,
            } }),
        }), subscribeViewLifecycle: adapter.subscribeViewLifecycle });
        const routes = createBrowserDaemonControlRoutes({ broker, automation: () => automation });
        const gate = createBrowserDaemonFeatureGate({ env: { NODE_ENV: 'test' }, resolveServerFeaturesSnapshot: () => ({ status: 'ready',
            features: FeaturesResponseSchema.parse({ features: { browser: { enabled: true, viewTargets: { enabled: true }, internal: { enabled: true }, sidecar: { enabled: true } } } }),
        }) });
        await gate.refresh();
        const executeDaemonAction = createBrowserDaemonRuntimeActionExecutor({ control: routes, featureGate: gate, ownsAutomationView: broker.ownsView });
        const commands: string[] = [];
        const daemonResults: unknown[] = [];
        boundary.actionDispatch = async (actionId, input) => {
            const { BrowserCommandV1Schema } = await import('@happier-dev/protocol/browser/control/v1');
            const command = BrowserCommandV1Schema.parse(input);
            commands.push(command.kind);
            const result = await executeDaemonAction({ actionId: RuntimeActionIdV1Schema.parse(actionId), input: command,
                context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } });
            daemonResults.push(result);
            return result;
        };
        const actionHome = await network.addHome(home.serverUrl, home.accountId, { serverIdentityId: 'srv_browser_stream' });
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const connection = await restoreServerAccountForTest({ serverUrl: home.serverUrl, serverIdentityId: 'srv_browser_stream',
            credentials: { token: actionHome.token }, request: network.request });
        const attachFailures: unknown[] = [];
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const accountScope = captureActiveServerAccountScopeLifetime()?.scope;
        expect(accountScope?.serverId).toBe(connection.serverId);
        function SessionHost({ visible }: Readonly<{ visible: boolean }>): React.ReactElement {
            const runtime = useSessionBrowserContextRuntime({ enabled: true, sessionId: 'session_1', accountScope,
                onAttachUnavailable: reason => { attachFailures.push(reason); } });
            return <BrowserSurfaceHost browserSessionId={view.browserSessionId} platform="web" visible={visible}
                testID="discovery-toolbar" initialBrowserState={opened.seededState}
                browserContext={runtime?.browserShellContext}
                pluginBrowserActionContext={{ sessionId: view.browserSessionId, machineId: 'machine_1', serverId }}
                subscribeBrowserEvents={listener => adapter.subscribeBrowserEvents(listener)}
                policy={{ browserEnabled: true, viewTargetsEnabled: true, diagnosticsEnabled: true, contextEnabled: true }} />;
        }
        // The page route around every Browser pane names it the current context; its own commands need that.
        const renderHost = (visible: boolean) => <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
            <SessionHost visible={visible} />
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(renderHost(true));
        try {
            await flushHookEffects({ cycles: 6, turns: 6 });
            await waitForStreamAdmission();
            const beforeRefresh = screen.findByType(BrowserShell).props.state.viewsById[view.viewId];
            expect(beforeRefresh).toMatchObject({ viewId: view.viewId, canGoBack: true, canGoForward: true, loadingState: 'ready' });
            const reads = boundary.requests.filter(request => (request as { method: string }).method === RPC_METHODS.DAEMON_BROWSER_VIEW_LIST).length;
            await screen.update(renderHost(false));
            boundary.views = [structuredClone(discovered)];
            await screen.update(renderHost(true));
            await flushHookEffects({ cycles: 6, turns: 6 });
            expect(boundary.requests.filter(request => (request as { method: string }).method === RPC_METHODS.DAEMON_BROWSER_VIEW_LIST)).toHaveLength(reads + 1);
            const afterRefresh = screen.findByType(BrowserShell).props.state.viewsById[view.viewId];
            pageCommands.length = 0;
            for (const button of ['back', 'forward', 'reload']) {
                await act(async () => { await invokeTestInstanceHandler(
                    screen.findHostByTestId(`discovery-toolbar-${button}`)!, 'onPress'); });
                await flushHookEffects();
            }
            await act(async () => cdpListener?.({ method: 'Page.frameStartedLoading', sessionId: 'page', params: { frameId: 'frame' } }));
            await flushHookEffects();
            await act(async () => { await invokeTestInstanceHandler(
                screen.findHostByTestId('discovery-toolbar-stop')!, 'onPress'); });
            await flushHookEffects();
            await act(async () => { await invokeTestInstanceHandler(screen.findHostByTestId('discovery-toolbar-address')!,
                'onChangeText', 'https://browser.test/typed'); });
            await flushHookEffects();
            await act(async () => { await invokeTestInstanceHandler(screen.findHostByTestId('discovery-toolbar-address')!, 'onSubmitEditing'); });
            await flushHookEffects();
            expect(commands, JSON.stringify({ daemonResults, http: network.httpRequests.map(request => ({
                method: request.method, path: new URL(request.url).pathname,
            })) })).toEqual(['goBack', 'goForward', 'reload', 'stop', 'navigate']);
            expect(daemonResults).toEqual(Array.from({ length: 5 }, () => expect.objectContaining({ status: 'dispatched' })));
            expect(navigatedUrls).toEqual(['https://browser.test/typed']);
            expect(historyEntries).toEqual([1, 3]);
            expect(pageCommands.filter(method => method === 'Page.reload')).toHaveLength(1);
            expect(pageCommands.filter(method => method === 'Page.stopLoading')).toHaveLength(1);
            expect(afterRefresh).toBe(beforeRefresh);
            // The same discovered binding that renders the stream must serve the real
            // Attach page button through Account admission and the mounted context owner.
            await screen.pressByTestIdAsync('discovery-toolbar-attach-page');
            await act(async () => { await vi.waitFor(() => {
                expect({ failures: attachFailures,
                    attachments: selectBrowserContextComposerAttachments(screen.findByType(BrowserShell).props.browserContext.state),
                }).toMatchObject({ failures: [], attachments: [{ sourceViewId: view.viewId, state: 'available' }] });
            }); });
            expect(recordingControl(afterRefresh)).toMatchObject({ unavailable: null, startRequest: {
                adapterKind: 'chromiumSidecar', captureKind: 'cdpScreencast', targetKind: 'streamedBrowser', fidelity: 'cdp',
            } });
            const row = screen.findByType(BrowserShell).props.state.viewsById[view.viewId];
            expect(row).toMatchObject({ adapterKind: 'chromiumSidecar', target: { kind: 'streamedBrowser' },
                adapterCapabilities: { supportedTargetKinds: ['externalUrl'],
                    diagnosticsFidelityByFamily: { console: 'cdp', network: 'cdp' }, supportsPopups: true } });
            boundary.diagnosticsSnapshot = daemonConsole(row.navigationGeneration);
            const { BrowserDiagnosticsDrawer } = await import('../diagnostics/BrowserDiagnosticsDrawer');
            await act(async () => { screen.findByType(BrowserDiagnosticsDrawer).props.handleRef.current.open(); });
            await flushHookEffects();
            expect(Object.values(screen.findByType(BrowserShell).props.browserDiagnostics.eventSource.getState().viewsByKey))
                .toMatchObject([{ events: [{ eventId: 'daemon-console', fidelity: 'cdp' }] }]);
        } finally { await screen.unmount(); automation.dispose(); adapter.dispose(); await connection.dispose(); }
    });

    it('reconciles equal discovery without replay and delivers one changed navigation after re-enable', async () => {
        let listener: BrowserSidecarCdpEventSubscriber | undefined;
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: view.browserSessionId, sidecarId: 'discovery',
            transport: { openPage: async () => ({ targetId: 'target', sessionId: 'page' }),
                dispatchPageCommand: async () => ({}), dispatchBrowserCommand: async () => ({}),
                subscribeCdpEvents: callback => { listener = callback; return () => undefined; } } });
        await adapter.dispatchCommand({ kind: 'openView', commandId: 'open', browserSessionId: view.browserSessionId,
            viewId: view.viewId, target: view.target, platform: 'web' });
        const discover = () => { boundary.views = (adapter.listViews?.(view.browserSessionId) ?? []).map(candidate => ({ ...candidate,
            captureSource: { v: 1, sourceId: candidate.sourceId, sourceKind: 'browser', supportedCodecs: ['image.mjpeg'],
                inputMode: 'shared', sidebands: [], health: { status: 'available' } } })); };
        discover();
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        let state: ReturnType<typeof createBrowserControlState> = { ...createBrowserControlState(),
            viewsById: { [view.viewId]: view, sibling: { ...view, viewId: 'sibling' } } };
        const delivered: unknown[] = [];
        const hook = await renderHook((props: { refreshKey: string; enabled: boolean }) => useBrowserStreamedSurfaceRuntime({
            view: state.viewsById[view.viewId] ?? null, machineId: 'machine_1', serverId, ...props,
            onBrowserEvent: event => {
                delivered.push(event);
                state = applyBrowserControlEvent(state, event);
            },
        }), { initialProps: { refreshKey: 'initial', enabled: true } });
        await flushHookEffects({ cycles: 6, turns: 6 });
        await waitForStreamAdmission();
        const before = state.viewsById[view.viewId];
        const sibling = state.viewsById.sibling;
        delivered.length = 0;
        for (let refresh = 0; refresh < 3; refresh += 1) {
            discover();
            await hook.rerender({ refreshKey: String(refresh), enabled: true });
            await flushHookEffects();
        }
        expect(delivered).toHaveLength(0);
        expect(state.viewsById[view.viewId]).toBe(before);
        let liveEvent: unknown;
        adapter.subscribeBrowserEvents(event => { liveEvent = event; });
        listener?.({ method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 'target', title: 'Live change' } } });
        const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, events: [liveEvent] }));
        const streamId = hook.getCurrent()?.input?.streamId;
        expect(streamId).toBeTruthy();
        await act(async () => {
            const envelope = { v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1', message: { kind: 'frame', frame: {
                v: 1, streamId, sequence: 1, timestampMs: 1, codecId: 'image.mjpeg', payloadKind: 'metadata',
                payloadEncoding: 'binary_base64', payloadBase64: encodeBase64(bytes), payloadSizeBytes: bytes.byteLength } } };
            for (const receive of boundary.listeners) receive(envelope);
        });
        expect(delivered).toHaveLength(1);
        const liveRow = state.viewsById[view.viewId];
        discover();
        await hook.rerender({ refreshKey: 'after-live', enabled: true });
        await flushHookEffects();
        expect(delivered).toHaveLength(1);
        expect(state.viewsById[view.viewId]).toBe(liveRow);
        await hook.rerender({ refreshKey: 'hidden', enabled: false });
        listener?.({ method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 'target', title: 'Changed while hidden' } } });
        discover();
        await hook.rerender({ refreshKey: 'shown', enabled: true });
        await flushHookEffects({ cycles: 6, turns: 6 });
        expect(delivered).toHaveLength(2);
        expect(state.viewsById[view.viewId]?.title).toBe('Changed while hidden');
        expect(state.viewsById.sibling).toBe(sibling);
        await hook.unmount();
        adapter.dispose();
    });

    it('keeps a Chrome tab\'s last picture after the tab closes and its source retires', async () => {
        const chromeView: BrowserControlViewState = { ...view, adapterKind: 'userBrowserExtension' };
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } }, chromeView)];
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook((current: Readonly<{ view: BrowserControlViewState; refreshKey: string }>) => useBrowserStreamedSurfaceRuntime({
            ...current, machineId: 'machine_1', serverId,
        }), { initialProps: { view: chromeView, refreshKey: 'live' } });
        try {
            await flushHookEffects({ cycles: 6, turns: 6 });
            await waitForStreamAdmission();
            const streamId = hook.getCurrent()?.input?.streamId;
            if (!streamId) throw new Error('Chrome source was not admitted');
            const envelope: MachineLiveStreamRelayEnvelopeV1 = { v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1',
                message: { kind: 'frame', frame: { v: 1, streamId, sequence: 1, timestampMs: 1,
                    codecId: 'image.mjpeg', payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64',
                    payloadBase64: 'AQID', payloadSizeBytes: 3 } } };
            await act(async () => { for (const listener of boundary.listeners) listener(envelope); });
            const picture = hook.getCurrent()?.playerState?.lastFrameUrl;
            expect(picture).toBeTruthy();
            boundary.views = [daemonView(undefined, chromeView)];
            await hook.rerender({ view: { ...chromeView, loadingState: 'failed', lastError: 'tab_closed',
                adapterRefreshStatus: 'error', adapterRefreshError: 'tab_closed' }, refreshKey: 'ended' });
            await flushHookEffects({ cycles: 6, turns: 6 });
            expect(hook.getCurrent()?.input).toBeNull();
            expect(hook.getCurrent()?.playerState?.lastFrameUrl).toBe(picture);
        } finally { await hook.unmount(); }
    });

    it('keeps a group preview picture while hidden and when discovery fails on return', async () => {
        const chromeView: BrowserControlViewState = { ...view, adapterKind: 'userBrowserExtension' };
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'none', sidebands: [], health: { status: 'available' } }, chromeView)];
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook((enabled: boolean) => useBrowserStreamedSurfaceRuntime({
            view: chromeView, machineId: 'machine_1', serverId, enabled, interactionEnabled: false, retainPictureWithoutStream: true,
        }), { initialProps: true });
        try {
            await flushHookEffects({ cycles: 6, turns: 6 });
            await waitForStreamAdmission();
            const start = boundary.requests.find((value): value is { method: string; payload: unknown } =>
                (value as { method: string }).method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START);
            const { streamId } = DaemonMachineLiveStreamRelayStartRequestV1Schema.parse(start?.payload).startRequest;
            const envelope: MachineLiveStreamRelayEnvelopeV1 = { v: 1, sourceMachineId: 'machine_1', targetMachineId: 'machine_1',
                message: { kind: 'frame', frame: { v: 1, streamId, sequence: 1, timestampMs: 1,
                    codecId: 'image.mjpeg', payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64',
                    payloadBase64: 'AQID', payloadSizeBytes: 3 } } };
            await act(async () => { for (const listener of boundary.listeners) listener(envelope); });
            const picture = hook.getCurrent()?.playerState?.lastFrameUrl;
            expect(picture).toBeTruthy();
            await hook.rerender(false);
            expect(hook.getCurrent()?.playerState?.lastFrameUrl).toBe(picture);
            boundary.discoveryError = 'machine_unavailable';
            await hook.rerender(true);
            await flushHookEffects({ cycles: 6, turns: 6 });
            expect(hook.getCurrent()?.input).toBeNull();
            expect(hook.getCurrent()?.playerState?.lastFrameUrl).toBe(picture);
        } finally { await hook.unmount(); }
    });

    it('asks for a new stream when Session access changes, so a raised right reaches the open page', async () => {
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const admitted = () => boundary.requests.flatMap(request => {
            const candidate = request as { method: string; payload: { startRequest?: { streamId: string } } };
            return candidate.method === RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START && candidate.payload.startRequest
                ? [candidate.payload.startRequest.streamId] : [];
        });
        const hook = await renderHook((interactionEnabled: boolean) => useBrowserStreamedSurfaceRuntime({
            view, machineId: 'machine_1', serverId, interactionEnabled,
        }), { initialProps: false });
        await flushHookEffects({ cycles: 6, turns: 6 });
        await waitForStreamAdmission();
        expect(hook.getCurrent()?.input ?? null).toBeNull();
        const watching = admitted().at(-1);

        await hook.rerender(true);
        await flushHookEffects({ cycles: 6, turns: 6 });
        await waitForStreamAdmission();
        expect(admitted().at(-1)).not.toBe(watching);
        expect(hook.getCurrent()?.input?.streamId).toBe(admitted().at(-1));
        await hook.unmount();
    });

    it('pauses hidden stream subscriptions while retaining the discovered source and socket across show/hide/show', async () => {
        boundary.views = [daemonView({ v: 1, sourceId: 'browser-view-key-1', sourceKind: 'browser',
            supportedCodecs: ['image.mjpeg'], inputMode: 'shared', sidebands: [], health: { status: 'available' } })];
        const { useBrowserStreamedSurfaceRuntime } = await import('./useBrowserStreamedSurfaceRuntime');
        const hook = await renderHook((enabled: boolean) => useBrowserStreamedSurfaceRuntime({
            view, machineId: 'machine_1', serverId, enabled,
        }), { initialProps: true });
        await flushHookEffects({ cycles: 6, turns: 6 });
        await waitForStreamAdmission();
        const input = hook.getCurrent()?.input;
        const playerState = hook.getCurrent()?.playerState;
        expect(input?.sourceId).toBe('browser-view-key-1');
        expect(boundary.listeners.size).toBe(1);

        await hook.rerender(false);
        expect(boundary.listeners.size).toBe(0);
        expect(boundary.disconnect).not.toHaveBeenCalled();
        expect(hook.getCurrent()?.input).toBe(input);
        expect(hook.getCurrent()?.playerState).toBe(playerState);

        await hook.rerender(true);
        await flushHookEffects({ cycles: 6, turns: 6 });
        expect(boundary.listeners.size).toBe(1);
        expect(hook.getCurrent()?.input?.streamId).not.toBe(input?.streamId);
        expect(boundary.disconnect).not.toHaveBeenCalled();
        await hook.unmount();
        expect(boundary.listeners.size).toBe(0);
    });
});

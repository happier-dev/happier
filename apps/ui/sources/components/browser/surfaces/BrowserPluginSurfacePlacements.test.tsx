import { replacePersistentUiStateForTest, PersistedPaneScopesSchema } from '@/dev/testkit/harness/persistentUiState';
import { paneUiState } from '@/sync/domains/state/filePaneUiState';
import { createBrowserViewState, openBrowserTarget } from '@/sync/domains/browser/store';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    type BrowserLocalServicePreviewTargetV1} from '@happier-dev/protocol/browser/target/v1';
import {
    type ActionExecuteResult} from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    PluginProjectionInstalledPackageV2Schema,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { initializeTerminalRouteRuntimeForTests, installTerminalRouteCommonModuleMocks } from '@/__tests__/routes/(app)/terminal/terminalRouteTestHelpers';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storageStore';
import {
    applyLocalServicePreviewSnapshot,
    createLocalServicePreviewState,
} from '@/sync/domains/local/services/preview/store';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { useAppPaneScope, type AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installTerminalRouteCommonModuleMocks();
await initializeTerminalRouteRuntimeForTests();

const { BrowserSurfaceHost } = await import('./BrowserSurfaceHost');
const { BrowserToolbarOverflowMenu } = await import('../toolbar/BrowserToolbarOverflowMenu');
await import('@/components/plugins/surfaces/PluginSurfaceHost');

const focusedTarget: BrowserLocalServicePreviewTargetV1 = {
    kind: 'localServicePreview',
    targetId: 'preview_1',
    sessionId: 'session_1',
    machineId: 'machine_1',
};

const browserPanelBinding = normalizePluginUiDestinationBindingV1({
    pluginId: 'acme.browser',
    destinationId: 'hosted-panel',
    rendererId: 'panel',
    container: 'browserPanel',
    target: { kind: 'browser', browserViewIdPath: '/browser/viewId' },
});
if (!browserPanelBinding) throw new Error('Browser panel binding fixture is required');

function createPreviewState() {
    return applyLocalServicePreviewSnapshot(createLocalServicePreviewState(), {
        generatedAt: 100,
        refreshState: 'idle',
        diagnostics: [],
        previews: [{
            previewId: 'preview_1',
            accessUrl: 'https://preview.happier.test/plugin/acme/',
            expiresAt: null,
            diagnostics: [],
            resource: {
                previewId: 'preview_1',
                sessionId: 'session_1',
                machineId: 'machine_1',
                owner: { kind: 'session', id: 'session_1' },
                target: {
                    scheme: 'https',
                    host: 'localhost',
                    port: 5173,
                },
                initialPath: { pathname: '/', search: '' },
                display: {
                    title: 'Preview',
                    addressLabel: 'localhost:5173',
                },
                originMode: 'host',
                browserTarget: focusedTarget,
            },
        }],
    });
}

const browserPanelPlacement = {
    id: 'surfacePlacement:acme.browser:hosted-panel',
    pluginId: 'acme.browser',
    occurrenceId: 'acme-browser-occurrence',
    contributionKind: 'surfacePlacement',
    descriptorId: 'hosted-panel',
    binding: browserPanelBinding,
    target: { kind: 'browser', browserViewIdPath: '/browser/viewId' },
    renderer: { kind: 'hostedWeb', contributionId: 'panel' },
    display: { label: 'Browser panel' },
    availability: { state: 'available', reason: 'available', diagnostics: [] },
    headerActions: [],
    // The Browser target is `machine_1`, but effects must use this exact
    // producer materialization. The controller rejects a plugin caller without
    // it rather than downgrading to a host presentation action.
    hostOrigin: {
        machineId: 'machine-admitted',
        serverId: 'srv_account_one',
        phase: 'current',
        interactionEnabled: true,
        executionOrigin: {
            serverIdentityId: 'srv_account_one',
            materializationRef: {
                pluginId: 'acme.browser',
                machineId: 'machine-admitted',
                materializationId: 'browser-panel-install-a',
            },
        },
    },
} as const;

const pluginUiProjection: PluginUiProjectionModel = {
    ...EMPTY_PLUGIN_UI_PROJECTION,
    installedPackagesById: { 'acme.browser': PluginProjectionInstalledPackageV2Schema.parse({
        id: 'acme.browser', displayName: 'Browser panel', version: '1.0.0', enabled: true,
        source: { kind: 'localPath', locator: 'acme.browser' },
        occurrenceId: 'acme-browser-occurrence',
        sourceCustody: { kind: 'development', registeredRootId: 'browser-panel-root' },
        declaresContributionPoints: false,
    }) },
    hostedWebById: {
        'hostedWeb:acme.browser:panel': {
            id: 'hostedWeb:acme.browser:panel',
            pluginId: 'acme.browser',
            occurrenceId: 'acme-browser-occurrence',
            contributionKind: 'hostedWeb',
            contributionId: 'panel',
            service: { kind: 'sessionEndpoint', endpointIdPath: '/endpointId' },
            entry: { routeMode: 'hostOrigin', path: '/' },
            bridge: { allowedMessages: ['hostApi'] },
            sandbox: { scripts: true },
            security: {},
            runtime: {
                state: 'available',
                diagnostics: [],
                decision: {
                    state: 'render',
                    reason: 'available',
                    diagnostics: [],
                },
            },
        },
    },
    surfacePlacementsById: {
        [browserPanelPlacement.id]: browserPanelPlacement,
    },
};

/**
 * Post the predecessor outer host-method envelope. The direct cut admits Host
 * API traffic only inside `kind: 'hostApi'`, so this raw form must not reach
 * the mounted action dispatcher.
 */
async function dispatchPredecessorExecuteActionEnvelope(params: Readonly<{
    sequence: number;
    nonce: string;
    iframeSource: WindowProxy;
    action: string;
    sessionId?: string | null;
}>) {
    await act(async () => {
        const event = new Event('message') as MessageEvent;
        Object.defineProperties(event, {
            origin: { value: 'https://preview.happier.test' },
            data: { value: {
                version: 1,
                pluginId: 'acme.browser',
                // The guest echoes the identity the host wrote into the frame
                // query: the bound controller's surface context, whose
                // `contributionId` is the DECLARING placement, not the renderer.
                contributionId: 'hosted-panel',
                surfaceId: 'surfacePlacement:acme.browser:hosted-panel',
                ...(params.sessionId ? { sessionId: params.sessionId } : {}),
                nonce: params.nonce,
                sequence: params.sequence,
                kind: 'executeAction',
                payload: {
                    action: params.action,
                    input: {
                        browserSessionId: 'browser_session_1',
                        viewId: 'browser_view:preview_1',
                    },
                },
            } },
            source: { value: params.iframeSource },
        });
        (globalThis as { window: Window }).window.dispatchEvent(event);
        await Promise.resolve();
    });
}

async function withBrowserPanelHarness(
    runtimeResult: () => ActionExecuteResult,
    run: (ctx: Readonly<{
        screen: Awaited<ReturnType<typeof renderScreen>>;
        iframeSource: WindowProxy;
        executeAction: ReturnType<typeof vi.fn>;
        nonce: string;
        sessionId: string;
        readPane: () => AppPaneScopeApi;
        remount: () => Promise<void>;
    }>) => Promise<void>,
    options: Readonly<{
        projection?: PluginUiProjectionModel;
        isFeatureEnabled?: (featureId: string) => boolean;
        endpointStatus?: 'online' | 'offline';
        executionMachineId?: string | null;
        executionServerId?: string | null;
        executionSessionId?: string | null;
        panelOpen?: boolean;
    }> = {},
): Promise<void> {
    const { BrowserPluginSurfacePlacements } = await import('./BrowserPluginSurfacePlacements');
    // The panel loads its host's code on first use; these cases judge the mounted host, not that download.
    await import('@/components/plugins/surfaces/PluginSurfaceHost');
    const iframeSource = { postMessage: vi.fn(), document: new EventTarget() } as unknown as WindowProxy;
    const previousWindow = (globalThis as { window?: Window }).window;
    const executeAction = vi.fn(async () => runtimeResult());
    const executionSessionId = options.executionSessionId ?? 'session_1';
    let panelPane: AppPaneScopeApi | undefined;
    let mountKey = 0;
    function PanelStateProbe() {
        panelPane = useAppPaneScope('browser-panels:browser-test');
        return null;
    }
    storage.getState().setEndpointConnectivity({ status: options.endpointStatus ?? 'online',
        reason: null, attempt: 0, nextRetryAt: null, lastConnectedAt: Date.now(),
        lastDisconnectedAt: null, lastErrorMessage: null });
    (globalThis as { window: unknown }).window = new EventTarget();
    (replacePersistentUiStateForTest(paneUiState, PersistedPaneScopesSchema.parse(options.panelOpen === false ? {} : {
        'browser-panels:browser-test': {
            mainHidden: false,
            right: { isOpen: false, activeTabId: null, selectedDestination: null, tabState: { [browserPanelPlacement.id]: { isOpen: true } } },
            details: { isOpen: false, tabs: [], activeTabKey: null, tabState: {} },
            bottom: { isOpen: false, activeTabId: null, selectedDestination: null, tabState: {} },
        },
    })), storage.getState().applyLocalSettings({ }));

    const panelTree = (key: number) => (
            <AppPaneProvider key={key}><PanelStateProbe /><BrowserPluginSurfacePlacements
                browserSessionId="browser-test"
                focusedTarget={focusedTarget}
                platform="desktop"
                pluginUiProjection={options.projection ?? pluginUiProjection}
                localServicePreviewState={createPreviewState()}
                executionMachineId={options.executionMachineId ?? 'machine-admitted'}
                executionServerId={options.executionServerId ?? 'srv_account_one'}
                executionSessionId={executionSessionId}
                executeAction={executeAction}
                isFeatureEnabled={options.isFeatureEnabled ?? (() => true)}
            /></AppPaneProvider>
    );

    try {
        const screen = await renderScreen(
            panelTree(0),
            {
                createNodeMock: (element) => (
                    (element as { type?: string }).type === 'iframe'
                        ? { contentWindow: iframeSource }
                        : null
                ),
            },
        );
        // Allow hosted-frame bridge effects to settle before dispatching.
        await flushHookEffects({ cycles: 3 });
        if (options.panelOpen !== false && (options.isFeatureEnabled?.('plugins.ui.hostedWeb') ?? true)) {
            await vi.waitFor(() => expect(screen.root.findAllByType('iframe')).toHaveLength(1));
        }
        const frame = screen.root.findAllByType('iframe')[0];
        const nonce = new URL(String(frame?.props.src ?? 'https://unused.test/')).searchParams.get('happierBridgeNonce') ?? '';
        await run({ screen, iframeSource, executeAction, nonce, sessionId: executionSessionId,
            readPane: () => {
                if (!panelPane) throw new Error('Browser panel state did not mount');
                return panelPane;
            },
            remount: async () => {
                await act(async () => screen.update(panelTree(++mountKey)));
                await flushHookEffects({ cycles: 3 });
            } });
    } finally {
        await standardCleanup();
        if (previousWindow) {
            (globalThis as { window?: Window }).window = previousWindow;
        } else {
            delete (globalThis as { window?: Window }).window;
        }
    }
}

let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
beforeEach(async () => {
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    resetServerFeaturesClientForTests();
    const { invalidateAccountEncryptionModeCache } = await import(
        '@/sync/api/account/apiAccountEncryptionMode'
    );
    invalidateAccountEncryptionModeCache();
    const serverUrl = 'https://browser-placement.example.test';
    await adoptHomeProfile({ descriptor: { v: 1, homeServerIdentityId: 'srv_account_one',
        canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] },
        source: 'qr', descriptorAuthority: 'current_connection_observation' });
    account = await restoreServerAccountForTest({ serverUrl, accountId: 'account-1', request: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/features' || path === '/v1/features/authenticated') {
            return Response.json(createRootLayoutFeaturesResponse({ features: {
                plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } },
                },
            } }));
        }
        return new Response('{}', { status: 404 });
    } });
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    await getServerFeaturesSnapshot({ serverId: account.home.id, force: true });
    storage.getState().applyMachines([createMachineFixture({ id: 'machine-admitted', activeAt: Date.now() })], true,
        { sourceServerId: account.home.id });
});
afterEach(async () => { await standardCleanup(); await account?.dispose(); });

describe('BrowserPluginSurfacePlacements', () => {
    it('keeps a new panel closed without mounting its renderer', async () => {
        await withBrowserPanelHarness(() => ({ ok: true, result: {} }), async ({ screen }) => {
            expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
            expect(screen.findByTestId(`browser-surface-plugin-placement-${browserPanelPlacement.id}`)).toBeNull();
        }, { panelOpen: false });
    });

    it('uses the persisted per-surface pane intent for opening and closing a panel', async () => {
        await withBrowserPanelHarness(() => ({ ok: true, result: {} }), async ({ screen, readPane, remount }) => {
            expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
            await act(async () => readPane().setRightTabState(browserPanelPlacement.id, { isOpen: true }));
            // Opening mounts the real host, which resolves its Account encryption mode before rendering the guest.
            await vi.waitFor(() => expect(screen.findByTestId('plugin-hosted-web-frame')).toBeTruthy());
            expect(paneUiState.readAll()['browser-panels:browser-test']?.right.tabState)
                .toMatchObject({ [browserPanelPlacement.id]: { isOpen: true } });
            await remount();
            await vi.waitFor(() => expect(screen.findByTestId('plugin-hosted-web-frame')).toBeTruthy());
            await act(async () => readPane().setRightTabState(browserPanelPlacement.id, { isOpen: false }));
            expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
            expect(paneUiState.readAll()['browser-panels:browser-test']?.right.tabState)
                .toMatchObject({ [browserPanelPlacement.id]: { isOpen: false } });
            await remount();
            expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
        }, { panelOpen: false });
    });

    it('opens and closes the eligible panel from Browser overflow across a remount', async () => {
        const browserSessionId = 'browser-overflow';
        const retainedPage = openBrowserTarget(createBrowserViewState(), focusedTarget, {
            browserSessionId, platform: 'desktop', currentUrl: 'https://preview.happier.test/plugin/acme/',
        });
        const renderBrowser = (key: number, hasTarget = true) => <AppPaneProvider key={key}>
            <BrowserSurfaceHost browserSessionId={browserSessionId} platform="desktop"
                initialBrowserState={hasTarget ? retainedPage : createBrowserViewState()}
                pluginUiProjection={pluginUiProjection} localServicePreviewState={createPreviewState()}
                pluginBrowserActionContext={{ machineId: 'machine-admitted', serverId: account.home.id, sessionId: 'session_1' }}
                policy={{ browserEnabled: true, viewTargetsEnabled: true, diagnosticsEnabled: false, contextEnabled: false }}
                testID="browser-overflow-host" />
        </AppPaneProvider>;
        const screen = await renderScreen(renderBrowser(0));
        const panelItem = () => screen.root.findAllByType(BrowserToolbarOverflowMenu)
            .flatMap(node => node.props.items as React.ComponentProps<typeof BrowserToolbarOverflowMenu>['items'])
            .find(item => item.label === 'Browser panel');
        const panel = () => screen.findByTestId(`browser-overflow-host-plugin-placement-${browserPanelPlacement.id}`);
        try {
            expect(panel()).toBeNull();
            expect(panelItem()?.selected).toBe(false);
            await act(async () => panelItem()?.onPress());
            expect(panel()).not.toBeNull();
            await screen.update(renderBrowser(1));
            expect(panelItem()?.selected).toBe(true);
            expect(panel()).not.toBeNull();
            await act(async () => panelItem()?.onPress());
            expect(panel()).toBeNull();
            await screen.update(renderBrowser(2, false));
            expect(panelItem()).toBeUndefined();
        } finally { await screen.unmount(); }
    });

    it('uses browser host feature context when filtering renderable placements', async () => {
        const gatedProjection: PluginUiProjectionModel = {
            ...pluginUiProjection,
            surfacePlacementsById: {
                [browserPanelPlacement.id]: {
                    ...browserPanelPlacement,
                    availability: { ...browserPanelPlacement.availability,
                        when: { fact: 'host.feature', operator: 'enabled', value: 'plugins.ui.hostedWeb' } },
                },
            },
        };

        await withBrowserPanelHarness(
            () => ({ ok: true, result: { state: 'available' } }),
            async ({ screen }) => {
                expect(screen.findByTestId('plugin-hosted-web-frame')).toBeTruthy();
            },
            {
                projection: gatedProjection,
                isFeatureEnabled: (featureId) => featureId === 'plugins.ui.hostedWeb',
            },
        );
        await withBrowserPanelHarness(
            () => ({ ok: true, result: { state: 'available' } }), async ({ screen }) => {
                expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
            }, { projection: gatedProjection, isFeatureEnabled: () => false });
    });

    it('keeps a loaded browser-panel surface non-interactive while the endpoint is offline', async () => {
        await withBrowserPanelHarness(
            () => ({ ok: true, result: { state: 'available' } }),
            async ({ screen, iframeSource, executeAction, nonce, sessionId }) => {
                // A retained surface must first have loaded while its endpoint was reachable.
                await act(async () => { screen.findByType('iframe').props.onLoad?.(); });
                await act(async () => storage.getState().setEndpointConnectivity({ status: 'offline',
                    reason: null, attempt: 0, nextRetryAt: null, lastConnectedAt: Date.now(),
                    lastDisconnectedAt: Date.now(), lastErrorMessage: null }));
                await flushHookEffects({ cycles: 3 });
                expect(screen.findByTestId('plugin-hosted-web-frame')).toBeTruthy();
                expect(nonce.length).toBeGreaterThan(0);
                // `inert`/`aria-hidden` are owned by the snapshot node inside the
                // boundary, not by the boundary wrapper itself.
                expect(
                    screen.findByTestId(
                        'plugin-surface-snapshot:surfacePlacement:acme.browser:hosted-panel',
                    )?.props,
                ).toMatchObject({
                    inert: true,
                    'aria-hidden': true,
                });

                await dispatchPredecessorExecuteActionEnvelope({
                    sequence: 2,
                    nonce,
                    iframeSource,
                    action: 'browser.navigate',
                    sessionId,
                });
                expect(executeAction).not.toHaveBeenCalled();
                expect(iframeSource.postMessage).not.toHaveBeenCalled();
            },
        );
    });

    it('rejects a predecessor direct browser-panel action envelope', async () => {
        await withBrowserPanelHarness(
            () => ({ ok: true, result: { state: 'available', snapshotId: 'snapshot_1' } }),
            async ({ iframeSource, executeAction, nonce, sessionId }) => {
                expect(nonce.length).toBeGreaterThan(0);
                await dispatchPredecessorExecuteActionEnvelope({
                    sequence: 2,
                    nonce,
                    iframeSource,
                    action: 'browser.navigate',
                    sessionId,
                });
                expect(executeAction).not.toHaveBeenCalled();
                expect(iframeSource.postMessage).not.toHaveBeenCalled();
            },
            {
                executionMachineId: 'machine-admitted',
                executionServerId: 'srv_account_one',
                executionSessionId: 'session-admitted',
            },
        );
    });

});

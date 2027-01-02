import * as React from 'react';
import { Text } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen as renderTestScreen, pressTestInstanceAsync } from '@/dev/testkit';
import { DetailsPaneHost } from '@/components/appShell/panes/details/DetailsPaneHost';
import { AppPaneScopeHost } from '@/components/appShell/panes/AppPaneScopeHost';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import type { ToolCall } from '@happier-dev/session-core/messages';

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-image', () => ({ Image: 'Image' }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/platform/responsive')>()), useDeviceType: () => boundary.deviceType }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ useWindowDimensions: () => ({ width: 1400, height: 900 }) });
});
const boundary = vi.hoisted(() => ({ views: [] as unknown[], requests: [] as unknown[], push: vi.fn(), deviceType: 'tablet' as 'tablet' | 'phone' }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: boundary.push } }).module;
});
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: async (input: unknown) => {
        boundary.requests.push(input);
        return { protocolVersion: 1, views: boundary.views };
    },
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({
    sessionRpcWithServerScope: async (input: unknown) => {
        boundary.requests.push(input);
        return { protocolVersion: 1, views: boundary.views, machineId: 'machine-1' };
    },
    sessionRpcWithServerAccountScope: async () => { throw new Error('unexpected Account-scoped read'); },
}));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key) });
});
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub, createStorageStoreMock } = await import('@/dev/testkit/mocks/storage');
    const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const storage = createStorageStoreMock({
        sessions: { session_1: createSessionFixture({ id: 'session_1', serverId: 'server_1' }),
            // Shared with this viewer: neither its folder nor its Machine is told.
            shared_1: createSessionFixture({ id: 'shared_1', serverId: 'server_1', metadata: null, access: { role: 'viewer' } } as never) },
        machineListByServerId: { server_1: [createMachineFixture()] },
    });
    return createStorageModuleStub({ storage, getStorage: () => storage });
});

// Imported at collection: the module graph is large and must not count against a test's timeout.
import { BrowserActionResultReference } from './BrowserActionResultReference';

const view = { browserSessionId: 'browser_session_1', viewId: 'browser_view_1' } as const;

function renderScreen(element: React.ReactElement) {
    return renderTestScreen(<AppPaneProvider>{element}</AppPaneProvider>);
}

function SessionPane(props: Readonly<{ sessionId: string; children: React.ReactNode }>) {
    return <AppPaneScopeHost
        scopeId={createSessionPaneScopeId(props.sessionId, 'server_1')}
        main={props.children}
        detailsPaneBuiltinAdapter={{
            destinationIds: ['session-details'],
            defaultDestinationId: 'session-details',
            render: ({ scopeId }) => <VisibleDetails scopeId={scopeId} />,
        }}
    />;
}

function VisibleDetails({ scopeId }: Readonly<{ scopeId: string }>) {
    const { scopeState } = useAppPaneScope(scopeId);
    return <Text testID="visible-session-details">{scopeState?.details.tabs[0]?.key}</Text>;
}

function tool(overrides: Partial<ToolCall>): ToolCall {
    return {
        name: 'mcp__happier__action_execute',
        state: 'completed',
        input: {},
        createdAt: 1,
        startedAt: 1,
        completedAt: 2,
        description: null,
        result: null,
        ...overrides,
    } as ToolCall;
}

describe('BrowserActionResultReference', () => {
    beforeEach(() => {
        boundary.views = [];
        boundary.requests = [];
        boundary.push.mockReset();
        boundary.deviceType = 'tablet';
    });

    it.each(['tablet', 'phone'] as const)('opens the exact tester Browser from the Run inspector (%s)', async (deviceType) => {
        boundary.deviceType = deviceType;
        boundary.views = [{ ...view, sourceId: 'exact-source', platform: 'web', adapterKind: 'chromiumSidecar',
            target: { kind: 'externalUrl', targetId: 'agent-target', url: 'https://example.com' }, events: [],
            captureSource: { v: 1, sourceId: 'exact-source', sourceKind: 'browser', supportedCodecs: ['image.mjpeg'],
                inputMode: 'shared', sidebands: [], health: { status: 'available' } } }];
        const screen = await renderScreen(<DetailsPaneHost
            main={null}
            onCloseDetails={() => {}}
            details={{ content: <BrowserActionResultReference sessionId="session_1" serverId="server_1" tool={tool({
                input: { actionId: 'browser.automation.tap', input: { ...view, actionKind: 'tap', payload: {} } },
            })} /> }}
        />);
        await pressTestInstanceAsync(screen.findByTestId('transcript-browser-action-browser.automation.tap-watch')!);
        expect(boundary.push).toHaveBeenCalledOnce();
        expect(boundary.requests).toEqual([]);
        const href = new URL(boundary.push.mock.calls[0][0], 'https://example.test');
        expect(href.pathname).toBe('/session/session_1');
        expect(Object.fromEntries(href.searchParams)).toEqual({
            serverId: 'server_1', ...(deviceType === 'phone' ? { mobileSurface: 'browser' } : { right: 'browser' }),
            browserSessionId: view.browserSessionId, browserViewId: view.viewId,
        });
    });

    it('watches the exact admitted daemon capture source without reopening the action URL', async () => {
        boundary.views = [{ ...view, sourceId: 'exact-source', platform: 'web', adapterKind: 'chromiumSidecar',
            target: { kind: 'externalUrl', targetId: 'agent-target', url: 'https://example.com' }, events: [],
            captureSource: { v: 1, sourceId: 'exact-source', sourceKind: 'browser', supportedCodecs: ['image.mjpeg'],
                inputMode: 'shared', sidebands: [], health: { status: 'available' } } }];
        let paneState: ReturnType<typeof useAppPaneScope>['scopeState'] = null;
        const readPaneState = (): ReturnType<typeof useAppPaneScope>['scopeState'] => paneState;
        function Probe() {
            paneState = useAppPaneScope(createSessionPaneScopeId('session_1', 'server_1')).scopeState;
            return null;
        }
        const screen = await renderScreen(<SessionPane sessionId="session_1">
            <BrowserActionResultReference sessionId="session_1" serverId="server_1" tool={tool({
                input: { actionId: 'browser.view.open', input: { ...view,
                    target: { kind: 'externalUrl', targetId: 'agent-target', url: 'https://example.com' } } },
            })} />
            <Probe />
        </SessionPane>);
        await pressTestInstanceAsync(screen.findByTestId('transcript-browser-action-browser.view.open-watch')!);
        expect(boundary.requests).toContainEqual(expect.objectContaining({ serverId: 'server_1', machineId: 'machine-1',
            payload: { machineId: 'machine-1', browserSessionId: 'browser_session_1' } }));
        expect(boundary.push).not.toHaveBeenCalled();
        expect(screen.findByTestId('visible-session-details')).not.toBeNull();
        expect(readPaneState()?.details.tabs[0]?.resource).toMatchObject({ ...view,
            target: { kind: 'streamedBrowser', streamId: 'exact-source', targetId: 'exact-source' } });
    });

    it('opens the Session Browser, which offers the page again, once the page has ended', async () => {
        boundary.views = [{ ...view, sourceId: 'restarted:browser_view_1', platform: 'web', adapterKind: 'chromiumSidecar',
            target: { kind: 'externalUrl', targetId: 'agent-target', url: 'https://example.com' }, events: [] }];
        let paneState: ReturnType<typeof useAppPaneScope>['scopeState'] = null;
        const readPaneState = (): ReturnType<typeof useAppPaneScope>['scopeState'] => paneState;
        function Probe() {
            paneState = useAppPaneScope(createSessionPaneScopeId('session_1', 'server_1')).scopeState;
            return null;
        }
        const screen = await renderScreen(<SessionPane sessionId="session_1">
            <BrowserActionResultReference sessionId="session_1" serverId="server_1" tool={tool({
                input: { actionId: 'browser.automation.tap', input: { ...view, actionKind: 'tap', payload: {} } },
            })} />
            <Probe />
        </SessionPane>);
        await pressTestInstanceAsync(screen.findByTestId('transcript-browser-action-browser.automation.tap-watch')!);
        expect(readPaneState()?.details.tabs[0]?.resource).toMatchObject({ kind: 'browser-view', mode: 'launchpad' });
    });

    it('lets somebody the Session is shared with watch the same page', async () => {
        const shared = { browserSessionId: 'shared_1', viewId: 'browser_view_1' };
        const screen = await renderScreen(<SessionPane sessionId="shared_1">
            <BrowserActionResultReference sessionId="shared_1" serverId="server_1"
                tool={tool({ input: { actionId: 'browser.automation.tap', input: { ...shared, actionKind: 'tap', payload: {} } } })} />
        </SessionPane>);
        await pressTestInstanceAsync(screen.findByTestId('transcript-browser-action-browser.automation.tap-watch')!);
        expect(boundary.requests).toContainEqual(expect.objectContaining({ serverId: 'server_1', sessionId: 'shared_1' }));
    });

    it.each(['tool call', 'approval receipt'] as const)('offers Watch for an opened page once, at the tool call (%s)', async (entry) => {
        const dispatched = {
            "v": 1,
            "commandId": "L47-r3-replace-replacement",
            "status": "dispatched",
            "adapterKind": "userBrowserExtension",
            "events": [
                {
                    "eventId": "extension-opened:11",
                    "browserSessionId": "d90ccfbb-1049-47b1-98bc-e3d912ca12c5",
                    "occurredAt": 1798630734512,
                    "viewId": "L47-r3-replace",
                    "kind": "viewOpened",
                    "target": {
                        "targetId": "L47-r3-replace-replacement",
                        "kind": "externalUrl",
                        "url": "http://127.0.0.1:44147/one.html?replace47"
                    },
                    "platform": "web",
                    "currentUrl": "http://127.0.0.1:44147/one.html?replace47",
                    "adapterKind": "userBrowserExtension",
                    "engineKind": "streamedSurface",
                    "adapterCapabilities": {
                        "adapterKind": "userBrowserExtension",
                        "supportedTargetKinds": [
                            "externalUrl"
                        ],
                        "supportedRenderEngines": [
                            "streamedSurface"
                        ],
                        "navigation": {
                            "canNavigate": true,
                            "canGoBack": false,
                            "canGoForward": false,
                            "canReload": true,
                            "canStop": true
                        },
                        "diagnosticsFidelityByFamily": {},
                        "contextKinds": [
                            "browserPageReference",
                            "browserSelectedElement"
                        ],
                        "inputRouting": "pmsControlSideband",
                        "supportsDownloads": false,
                        "supportsUploads": false,
                        "supportsPopups": false,
                        "supportsPermissions": false,
                        "supportsStreamingDisplay": true,
                        "disabledReasons": []
                    }
                }
            ],
        };
        const actionId = 'browser.view.open';
        const withCleanupFailure = {
            ...dispatched,
            cleanupFailure: {
                viewId: 'ext-view-42474312-5f28-45b3-a150-dfe9fc3c060b',
                error: { code: 'tab_still_open', message: 'Chrome refused to close or ungroup the attached tab.' },
            },
        };
        const screen = await renderScreen(entry === 'approval receipt' ? (
            <BrowserActionResultReference sessionId="session_1" actionResult={{ actionId, result: dispatched }} />
        ) : (
            <BrowserActionResultReference sessionId="session_1" tool={tool({
                input: { actionId, input: {
                    kind: 'openView', commandId: dispatched.commandId, browserSessionId: dispatched.events[0].browserSessionId,
                    viewId: dispatched.events[0].viewId, engineOverride: 'userBrowser', platform: 'web',
                    target: dispatched.events[0].target,
                } },
                result: { content: [{ type: 'text', text: JSON.stringify(withCleanupFailure) }] },
            })} />
        ));
        const watch = screen.findByTestId(`transcript-browser-action-${actionId}-watch`);
        if (entry === 'tool call') {
            expect(watch).not.toBeNull();
            expect(screen.getTextContent()).toContain('browserTool.opened:{"page":"127.0.0.1:44147/one.html"}');
            expect(screen.getTextContent()).toContain('browserPresence.replacedTabKept');
        } else {
            // The row of the call reads the same approval and already offers it.
            expect(watch).toBeNull();
            expect(screen.findByTestId(`transcript-browser-action-${actionId}-label`)).toBeNull();
        }
    });

    it.each([
        { kind: 'approval_request_created', artifactId: 'open-approval' },
        { v: 1, commandId: 'open-command', status: 'failed', error: { code: 'view_not_found', message: 'The tab is gone' } },
    ])('offers no Watch for an Open result without an opened page', async (result) => {
        const actionId = 'browser.view.open';
        const screen = await renderScreen(
            <BrowserActionResultReference sessionId="session_1" actionResult={{ actionId, result }} />,
        );
        expect(screen.findByTestId(`transcript-browser-action-${actionId}-watch`)).toBeNull();
    });

    it('shows that the browser kept the tab after a failed Open', async () => {
        const actionId = 'browser.view.open';
        const result = {
            v: 1, commandId: 'open-command', status: 'failed',
            error: { code: 'bridge_command_failed', message: 'navigation failed' },
            cleanupFailure: { viewId: 'retained-tab',
                error: { code: 'tab_still_open', message: 'Chrome refused to close the tab' } },
        };
        const screen = await renderScreen(<BrowserActionResultReference sessionId="session_1" tool={tool({
            input: { actionId, input: { ...view, target: { kind: 'externalUrl', targetId: 'target', url: 'https://example.com' } } },
            result: { content: [{ type: 'text', text: JSON.stringify(result) }] },
        })} />);
        expect(screen.getTextContent()).toContain('browserPresence.closeRefused');
        expect(screen.findByTestId(`transcript-browser-action-${actionId}-watch`)).toBeNull();
    });

    it('offers nothing to watch while the open still waits for an answer', async () => {
        const screen = await renderScreen(<BrowserActionResultReference sessionId="session_1" serverId="server_1" tool={tool({
            input: { actionId: 'browser.view.open', input: { ...view,
                target: { kind: 'externalUrl', targetId: 'agent-target', url: 'https://example.com' } } },
            result: { output: '{"kind":"approval_request_created","artifactId":"a-1","actionId":"browser.view.open"}', metadata: {} },
        })} />);
        expect(screen.getTextContent()).toContain('browserTool.present.opened');
        expect(screen.findByTestId('transcript-browser-action-browser.view.open-watch')).toBeNull();
    });

    it.each([
        { receipt: { status: 'interrupted', completion: 'unknown' }, label: 'automations.detail.runMeta.dispatchState.outcomeUnknown' },
        { receipt: { status: 'interrupted' }, label: 'machineGuard.session.stopped' },
        { receipt: { status: 'canceled' }, label: 'machineGuard.session.stopped' },
        { receipt: { status: 'timed_out' }, label: 'approvals.failureNamed' },
        { receipt: { status: 'succeeded' }, label: 'browserTool.clickedPage' },
    ])('labels a delivered browser receipt as $label', async ({ receipt, label }) => {
        const result = 'completion' in receipt && receipt.completion === 'unknown' ? { v: 1, ...receipt } : {
            v: 1, automationRequestId: 'request-1', durationMs: 10, adapterKind: 'chromiumSidecar',
            fidelity: 'cdp', trustedInput: true, navigationGenerationBefore: 1, navigationGenerationAfter: 1,
            controlEpochBefore: 1, controlEpochAfter: 1, ...receipt,
        };
        const screen = await renderScreen(<BrowserActionResultReference sessionId="session_1" tool={tool({
            input: { actionId: 'browser.automation.click', input: { ...view, actionKind: 'click', payload: {} } },
            result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, result }) }] },
        })} />);
        expect(screen.getTextContent()).toContain(label);
        if (receipt.status !== 'succeeded') expect(screen.getTextContent()).not.toContain('browserTool.clickedPage');
    });

    it('says what the agent did in the page and shows the screenshot it took', async () => {
        const click = await renderScreen(
            <BrowserActionResultReference
                sessionId="session_1"
                tool={tool({
                    input: {
                        actionId: 'browser.automation.click',
                        input: { ...view, actionKind: 'click', payload: { locator: 'role=button[name="Sign in"]', url: 'http://localhost:5173/login?x=1' } },
                    },
                })}
            />,
        );
        expect(click.getTextContent()).toContain('browserTool.clicked:{"target":"Sign in"}');
        expect(click.getTextContent()).toContain('localhost:5173/login');
        expect(click.getTextContent()).not.toContain('x=1');

        const shot = await renderScreen(
            <BrowserActionResultReference
                sessionId="session_1"
                tool={tool({
                    input: { actionId: 'browser.context.captureScreenshot', input: { ...view } },
                    result: {
                        screenshot: {
                            mediaId: 'media_1',
                            mediaKind: 'image',
                            width: 1280,
                            height: 800,
                            sizeBytes: 48_000,
                            file: {
                                sessionId: 'session_1',
                                storage: 'session',
                                path: '.happier/media/browser/shot-1.png',
                                sha256: 'b'.repeat(64),
                                mimeType: 'image/png',
                            },
                        },
                    },
                })}
            />,
        );
        expect(shot.getTextContent()).toContain('browserTool.screenshot');
        expect(shot.findByTestId(
            'transcript-browser-action-browser.context.captureScreenshot-inline-image:.happier/media/browser/shot-1.png',
        )).toBeTruthy();
    });

    it('shows the thumbnail of a screenshot the daemon stored for this Session', async () => {
        // The managed browser's captures live in the daemon's Session media store (W2B), not in the
        // Session's working directory.
        const shot = await renderScreen(
            <BrowserActionResultReference
                sessionId="session_1"
                serverId="server_1"
                tool={tool({
                    input: { actionId: 'browser.context.captureScreenshot', input: { ...view } },
                    result: {
                        screenshot: {
                            mediaId: 'media_2',
                            mediaKind: 'image',
                            width: 1280,
                            height: 800,
                            sizeBytes: 48_000,
                            file: {
                                sessionId: 'session_1',
                                storage: 'daemon',
                                path: 'media/sessions/session_1/shot-2.png',
                                sha256: 'c'.repeat(64),
                                mimeType: 'image/png',
                            },
                        },
                    },
                })}
            />,
        );
        expect(shot.findByTestId(
            'transcript-browser-action-browser.context.captureScreenshot-inline-image:media/sessions/session_1/shot-2.png',
        )).toBeTruthy();
    });

    it('renders nothing for a tool call that is not a browser Action', async () => {
        const screen = await renderScreen(
            <BrowserActionResultReference
                sessionId="session_1"
                tool={tool({ input: { actionId: 'workflow.run.start', input: {} } })}
            />,
        );
        expect(screen.tree.toJSON()).toBeNull();
    });
});

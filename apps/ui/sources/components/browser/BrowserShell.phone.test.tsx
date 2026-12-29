import * as React from 'react';
import type { BrowserCommandV1} from '@happier-dev/protocol/browser/control/v1';
import type { BrowserEventV1 } from '@happier-dev/protocol/browser/events/v1';
import { Animated, StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';
import type { BrowserControlState } from '@/sync/domains/browser/control';

// Collect the shell's module graph before timed interactions; a cold in-test import can outlive
// the test and leave its renderer work overlapping the next case.
import { BrowserShell } from './BrowserShell';
import { PhoneFloatingChromeFixture } from '@/dev/testkit/fixtures/phoneFloatingChromeFixture';
import { SessionCockpitFullscreenSurface } from '@/components/workspaceCockpit/session/SessionCockpitFullscreenSurface';
import { installImageAnnotationCanvasBoundary } from '@/dev/testkit/mocks/imageAnnotationCanvas';
import { createBrowserAnnotationCaptureProvider, createBrowserContextState } from '@/sync/domains/browser/context';

const windowSize = vi.hoisted(() => ({ width: 390, height: 844 }));

// The phone composition is decided by the window (a compact device) as well as the container, so
// this file defaults to 390 × 844 through the canonical React Native boundary mock; the address
// interaction regression also exercises the desktop composition.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ useWindowDimensions: () => ({ ...windowSize, scale: 3, fontScale: 1 }) });
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub, createStorageStoreMock } = await import('@/dev/testkit/mocks/storage');
    const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const session = createSessionFixture({ id: 'session_1', metadataLayoutVersion: 0, metadata: { path: '/repo', host: 'mac', flavor: 'claude' } as never });
    const storage = createStorageStoreMock({ sessions: { session_1: session } });
    return createStorageModuleStub({
        storage,
        getStorage: () => storage,
        useSession: (id: string) => (id === 'session_1' ? session : null),
    });
});

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key) });
});

async function createPageState() {
    const reducer = await import('@/sync/domains/browser/control/reducer');
    const events: readonly BrowserEventV1[] = [{
        kind: 'sessionCreated',
        eventId: 'event_session',
        browserSessionId: 'browser_session_1',
        profileId: 'profile_1',
        occurredAt: 1_000,
    }, {
        kind: 'viewOpened',
        eventId: 'event_view',
        browserSessionId: 'browser_session_1',
        viewId: 'view_1',
        target: { kind: 'externalUrl', targetId: 'page_1', url: 'https://app.lumen.test/login' },
        platform: 'web',
        currentUrl: 'https://app.lumen.test/login',
        adapterKind: 'externalUrl',
        engineKind: 'webIframe',
        adapterCapabilities: {
            ...buildBrowserAdapterCapabilities({
                adapterKind: 'externalUrl',
                supportedTargetKinds: ['externalUrl'],
                supportedRenderEngines: ['webIframe'],
            }),
            navigation: { canNavigate: true, canGoBack: true, canGoForward: false, canReload: true, canStop: false },
        },
        occurredAt: 1_001,
    }, {
        kind: 'viewFocused',
        eventId: 'event_focus',
        browserSessionId: 'browser_session_1',
        viewId: 'view_1',
        occurredAt: 1_002,
    }, {
        kind: 'navigationFinished',
        eventId: 'event_loaded',
        browserSessionId: 'browser_session_1',
        viewId: 'view_1',
        currentUrl: 'https://app.lumen.test/login',
        occurredAt: 1_003,
    }];
    return events.reduce(
        (state, event) => reducer.applyBrowserControlEvent(state, event),
        reducer.createBrowserControlState(),
    );
}

describe('BrowserShell on a phone', () => {
    beforeEach(() => { windowSize.width = 390; windowSize.height = 844; });

    it.each([390, 1440])('takes control on a real address edit, preserving the draft through owner updates at width %i', async (width) => {
        windowSize.width = width;
        const reducer = await import('@/sync/domains/browser/control/reducer');
        const initial = await createPageState();
        const view = initial.viewsById.view_1;
        const daemonState = {
            ...initial,
            viewsById: { ...initial.viewsById, view_1: { ...view, adapterKind: 'chromiumSidecar' as const, engineKind: 'streamedSurface' as const,
                adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'] }) } },
        };
        const controlled = (controller: 'agent' | 'human', controlEpoch: number, interruptionSettling = false) => reducer.applyBrowserControlEvent(daemonState, {
            kind: 'controllerChanged', eventId: `control_${controlEpoch}_${interruptionSettling}`, browserSessionId: 'browser_session_1', viewId: 'view_1', occurredAt: controlEpoch,
            state: { browserSessionId: 'browser_session_1', viewId: 'view_1', controller, controlEpoch, interruptionSettling },
        });
        const commands: BrowserCommandV1[] = [];
        const render = (state: BrowserControlState) => <BrowserShell browserSessionId="browser_session_1" platform="web" state={state}
            onCommand={command => { commands.push(command); }} testID="browser-shell" />;
        const screen = await renderScreen(render(controlled('agent', 4)));
        await act(async () => { screen.findByTestId('browser-shell-address')?.props.onFocus?.({}); });
        if (width === 1440) await screen.pressByTestIdAsync('browser-shell-address-copy');
        expect(commands).toEqual([]);

        // A repeated platform value is not an edit; the first changed value interrupts before Submit.
        await act(async () => { screen.findByTestId('browser-shell-address')?.props.onChangeText?.('https://app.lumen.test/login'); });
        expect(commands).toEqual([]);
        await act(async () => { screen.findByTestId('browser-shell-address')?.props.onChangeText?.('next.example/path'); });
        expect(commands).toEqual([expect.objectContaining({ kind: 'takeControl', browserSessionId: 'browser_session_1', viewId: 'view_1' })]);
        expect(screen.findByTestId('browser-shell-address')?.props.value).toBe('next.example/path');
        expect(screen.findByTestId('browser-shell-presence-human')).toBeFalsy();

        // Repeated keystrokes do not issue independent takeovers while this owner's epoch drains.
        await act(async () => { screen.findByTestId('browser-shell-address')?.props.onChangeText?.('next.example/path?q=1'); });
        expect(commands.map(command => command.kind)).toEqual(['takeControl']);
        // No owner answer can also mean a failed transport. A fresh edit gesture must be retryable.
        await act(async () => { screen.findByTestId('browser-shell-address')?.props.onBlur?.({}); });
        await act(async () => { screen.findByTestId('browser-shell-address')?.props.onFocus?.({}); });
        await act(async () => { screen.findByTestId('browser-shell-address')?.props.onChangeText?.('next.example/path?q=1'); });
        expect(commands.map(command => command.kind)).toEqual(['takeControl', 'takeControl']);
        await screen.update(render(controlled('human', 5, true)));
        expect(screen.findByTestId('browser-shell-address')?.props.value).toBe('next.example/path?q=1');
        await screen.update(render(controlled('human', 5)));
        await act(async () => { screen.findByTestId('browser-shell-address')?.props.onChangeText?.('next.example/path?q=2'); });
        await act(async () => { screen.findByTestId('browser-shell-address')?.props.onSubmitEditing?.({}); });
        expect(commands.map(command => command.kind)).toEqual(['takeControl', 'takeControl', 'navigate']);
        expect(commands[2]).toMatchObject({ kind: 'navigate', url: 'https://next.example/path?q=2' });

        // A later agent-owned epoch is a new edit intent even if the field remains focused.
        await screen.update(render(controlled('agent', 6)));
        await act(async () => { screen.findByTestId('browser-shell-address')?.props.onChangeText?.('other.example/'); });
        expect(commands.map(command => command.kind)).toEqual(['takeControl', 'takeControl', 'navigate', 'takeControl']);
    });

    it('recomposes the chrome: the host capsule on top, the page controls in a bottom bar', async () => {
        const screen = await renderScreen(
            <BrowserShell
                browserSessionId="browser_session_1"
                platform="web"
                state={await createPageState()}
                onCommand={vi.fn()}
                testID="browser-shell"
            />,
        );

        // The address capsule names the host only; the path waits for a tap.
        expect(screen.findByTestId('browser-shell-address')?.props.value).toBe('app.lumen.test');

        // Back, forward, reload and ⋯ live in the bottom bar, not beside the address.
        const bar = screen.findByTestId('browser-shell-bottom-bar');
        expect(bar).toBeTruthy();
        for (const control of ['browser-shell-back', 'browser-shell-forward', 'browser-shell-reload', 'browser-shell-overflow']) {
            expect(bar?.findAll((node) => node.props.testID === control).length, control).toBeGreaterThan(0);
        }
        const top = screen.findByTestId('browser-shell-top-bar');
        expect(top?.findAll((node) => node.props.testID === 'browser-shell-back')).toHaveLength(0);
    });

    it('keeps the page tools out of the bar while the agent drives its own browser (lab A)', async () => {
        const reducer = await import('@/sync/domains/browser/control/reducer');
        const { createBrowserContextState } = await import('@/sync/domains/browser/context');
        const opened: readonly BrowserEventV1[] = [{
            kind: 'sessionCreated', eventId: 'e1', browserSessionId: 'browser_session_1', profileId: 'profile_1', occurredAt: 1,
        }, {
            kind: 'viewOpened', eventId: 'e2', browserSessionId: 'browser_session_1', viewId: 'view_1',
            target: { kind: 'externalUrl', targetId: 'page_1', url: 'http://localhost:5173/login' },
            platform: 'web', currentUrl: 'http://localhost:5173/login', adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface',
            adapterCapabilities: buildBrowserAdapterCapabilities({
                adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
            }),
            occurredAt: 2,
        }, { kind: 'viewFocused', eventId: 'e3', browserSessionId: 'browser_session_1', viewId: 'view_1', occurredAt: 3 }];
        const base = opened.reduce((state, event) => reducer.applyBrowserControlEvent(state, event), reducer.createBrowserControlState());
        const withController = (controller: 'agent' | 'human') => reducer.applyBrowserControlEvent(base, {
            kind: 'controllerChanged', eventId: `c_${controller}`, browserSessionId: 'browser_session_1', viewId: 'view_1', occurredAt: 4,
            state: { browserSessionId: 'browser_session_1', viewId: 'view_1', controller, controlEpoch: controller === 'agent' ? 1 : 2 },
        } as BrowserEventV1);
        const context: NonNullable<React.ComponentProps<typeof BrowserShell>['browserContext']> = {
            state: createBrowserContextState(),
            contextCapabilities: {
                enabled: true, available: true, supportedContextKinds: ['browserPageReference'], supportedAdapterKinds: ['chromiumSidecar'],
                screenshot: { supported: false, requiresAttachmentUploads: true }, text: { maxSelectionChars: 2048, maxSummaryChars: 8192 },
                disabledReasons: [], policyDeniedReasons: [],
            },
            attachmentsUploadsEnabled: true,
            onStateChange: vi.fn(),
            nowMs: () => 1,
        };
        const render = (state: ReturnType<typeof withController>) => (
            <BrowserShell browserSessionId="browser_session_1" platform="web" state={state} onCommand={vi.fn()} browserContext={context} agent={{ sessionId: 'session_1' }} testID="browser-shell" />
        );

        const screen = await renderScreen(render(withController('agent')));
        expect(screen.findByTestId('browser-shell-attach-page')).toBeFalsy();
        // The capsule names the session's agent even though in-app automation is not part of this
        // surface: the daemon's view is the agent's browser either way.
        expect(screen.getTextContent()).toContain('browserPresence.agentBrowsing');
        expect(screen.getTextContent()).not.toContain('browserPresence.agentFallbackName');

        // A host that knows the agent without this client holding the Session record names it too.
        await screen.update(
            <BrowserShell browserSessionId="browser_session_1" platform="web" state={withController('agent')} onCommand={vi.fn()} browserContext={context} agent={{ sessionId: 'elsewhere', knownAgentId: 'claude' }} testID="browser-shell" />,
        );
        expect(screen.getTextContent()).not.toContain('browserPresence.agentFallbackName');

        // The person has the page: Attach page returns, so what they signed in to can go to the chat.
        await screen.update(render(withController('human')));
        expect(screen.findByTestId('browser-shell-attach-page')).toBeTruthy();
    });

    it.each([390, 1440])('keeps idle Diagnostics in ⋯ with no bar under the page (lab Q), width %i', async (width) => {
        windowSize.width = width;
        const { createBrowserDiagnosticsUiStore } = await import('@/sync/domains/browser/diagnostics');
        const { resetBrowserDiagnosticsDrawerStateForTests } = await import('./diagnostics/BrowserDiagnosticsDrawer');
        resetBrowserDiagnosticsDrawerStateForTests();
        const screen = await renderScreen(
            <BrowserShell
                browserSessionId="browser_session_1"
                platform="web"
                state={await createPageState()}
                onCommand={vi.fn()}
                browserDiagnostics={{
                    state: createBrowserDiagnosticsUiStore(),
                    requestEval: vi.fn(() => false),
                    requestGetProperties: vi.fn(() => false),
                    requestReleaseObjectGroup: vi.fn(() => false),
                }}
                testID="browser-shell"
            />,
        );

        // Every width gives the idle bar's row back to the page (lab Q); Diagnostics is one ⋯ item.
        expect(screen.findByTestId('browser-shell-diagnostics-header')).toBeFalsy();
        // The ⋯ popover listens to the window's resize (platform boundary).
        stubBrowserEventWindowForTests('https://app.happier.test');
        await screen.pressByTestIdAsync('browser-shell-overflow');
        await screen.pressByTestIdAsync('browser-shell-overflow-item-open-diagnostics');
        expect(screen.findByTestId('browser-shell-diagnostics-body-clip')).toBeTruthy();

        // Closing it puts it back in ⋯, with no bar left behind.
        await screen.pressByTestIdAsync('browser-shell-diagnostics-close');
        expect(screen.findByTestId('browser-shell-diagnostics-header')).toBeFalsy();
        vi.unstubAllGlobals();
    });

    it.each([
        ['never admitted (Can’t reach)', undefined, 'localhost:5173'],
        ['a bare path', '/', 'localhost:5173'],
        ['a path on the preview', '/dashboard', 'localhost:5173/dashboard'],
    ])('names a preview with no absolute address by its last known location: %s', async (_case, currentUrl, expected) => {
        windowSize.width = 1440;
        const reducer = await import('@/sync/domains/browser/control/reducer');
        const events: readonly BrowserEventV1[] = [{
            kind: 'sessionCreated', eventId: 'e1', browserSessionId: 'browser_session_1', profileId: 'profile_1', occurredAt: 1,
        }, {
            kind: 'viewOpened', eventId: 'e2', browserSessionId: 'browser_session_1', viewId: 'view_1',
            target: { kind: 'localServicePreview', targetId: 'preview_1', machineId: 'machine_1', display: { title: 'Lumen web', addressLabel: 'localhost:5173' } },
            platform: 'web', ...(currentUrl ? { currentUrl } : {}), adapterKind: 'localPreview', engineKind: 'webIframe',
            adapterCapabilities: buildBrowserAdapterCapabilities({
                adapterKind: 'localPreview', supportedTargetKinds: ['localServicePreview'], supportedRenderEngines: ['webIframe'],
            }),
            occurredAt: 2,
        }, { kind: 'viewFocused', eventId: 'e3', browserSessionId: 'browser_session_1', viewId: 'view_1', occurredAt: 3 }];
        const state = events.reduce((next, event) => reducer.applyBrowserControlEvent(next, event), reducer.createBrowserControlState());
        const screen = await renderScreen(
            <BrowserShell browserSessionId="browser_session_1" platform="web" state={state} onCommand={vi.fn()} testID="browser-shell" />,
        );

        expect(screen.findByTestId('browser-shell-address')?.props.value).toBe(expected);
    });

    it('shows the launchpad on its own, with no browser chrome around it (lab W)', async () => {
        const reducer = await import('@/sync/domains/browser/control/reducer');
        const screen = await renderScreen(
            <BrowserShell
                browserSessionId="browser_session_1"
                platform="web"
                state={reducer.createBrowserControlState()}
                onCommand={vi.fn()}
                onNavigateInPlace={vi.fn()}
                testID="browser-shell"
            />,
        );

        expect(screen.findByTestId('browser-shell-launchpad-url-entry')).toBeTruthy();
        expect(screen.findByTestId('browser-shell-address')).toBeFalsy();
        expect(screen.findByTestId('browser-shell-bottom-bar')).toBeFalsy();
    });

    it('swaps the start page for the opened page at once, since the bars that come with it would push it down', async () => {
        const { createBrowserControlState } = await import('@/sync/domains/browser/control/reducer');
        const shell = (state: BrowserControlState) => <BrowserShell browserSessionId="browser_session_1" platform="web" state={state}
            onCommand={vi.fn()} testID="browser-shell" />;
        const screen = await renderScreen(shell(createBrowserControlState()));
        expect(screen.findByTestId('browser-shell-launchpad')).toBeTruthy();
        // The platform animation runs for its own length; the test one would land in the same tick.
        const timing = vi.spyOn(Animated, 'timing').mockImplementation(() => ({ start: () => {}, stop: () => {}, reset: () => {} }) as unknown as Animated.CompositeAnimation);
        try {
            await screen.update(shell(await createPageState()));
            expect(screen.findByTestId('browser-shell-top-bar')).toBeTruthy();
            expect(screen.findByTestId('browser-shell-launchpad-layer')).toBeNull();
        } finally {
            timing.mockRestore();
        }
    });

    it('keeps its controls and the annotator above the tab bar and the Voice bar floating over it', async () => {
        installImageAnnotationCanvasBoundary();
        const initial = await createPageState();
        const view = initial.viewsById.view_1!;
        const state: BrowserControlState = { ...initial, viewsById: { ...initial.viewsById, view_1: { ...view,
            adapterCapabilities: { ...view.adapterCapabilities,
                diagnosticsFidelityByFamily: { ...view.adapterCapabilities.diagnosticsFidelityByFamily, screenshot: 'injectedPage' },
                contextKinds: ['browserPageReference', 'browserAnnotation'] } } } };
        const annotationCaptureProvider = createBrowserAnnotationCaptureProvider({ captureScreenshot: async () => ({ ok: true,
            snapshot: { bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png', width: 40, height: 30, sizeBytes: 3 } }) });
        let context = createBrowserContextState();
        function Harness(props: Readonly<{ voice: number }>) {
            const [current, publish] = React.useState(context);
            return <PhoneFloatingChromeFixture bar={56} voice={props.voice}>
                <BrowserShell browserSessionId="browser_session_1" platform="web" state={state} onCommand={vi.fn()} testID="browser-shell"
                    browserContext={{ state: current, readState: () => context, attachmentsUploadsEnabled: true, annotationCaptureProvider,
                        accountScope: { serverId: 'home_1', accountId: 'viewer' },
                        contextCapabilities: { enabled: true, available: true,
                            supportedContextKinds: ['browserPageReference', 'browserAnnotation'], supportedAdapterKinds: ['externalUrl'],
                            screenshot: { supported: true, requiresAttachmentUploads: true }, text: { maxSelectionChars: 2048, maxSummaryChars: 8192 },
                            disabledReasons: [], policyDeniedReasons: [] },
                        commitAnnotation: async () => ({ ok: false, reason: 'not_attached' }),
                        onStateChange: (next) => { context = next; publish(next); } }} />
            </PhoneFloatingChromeFixture>;
        }
        const clearance = () => ['browser-shell', 'browser-shell-bottom-bar'].reduce((sum, id) => {
            const node = screen.findHostByTestId(id);
            return sum + (node ? Number(StyleSheet.flatten(node.props.style)?.paddingBottom ?? 0) : 0);
        }, 0);
        const screen = await renderScreen(<Harness voice={0} />);
        expect(clearance()).toBe(56);
        await screen.update(<Harness voice={70} />);
        expect(clearance()).toBe(126);

        await screen.pressByTestIdAsync('browser-shell-mark-up');
        await vi.waitFor(() => expect(screen.findByTestId('browser-annotator-stage')).toBeTruthy());
        expect(clearance()).toBe(126);
        await screen.update(<Harness voice={0} />);
        expect(clearance()).toBe(56);
        await screen.unmount();
    });

    it.each([
        { name: 'in the Session cockpit, under its tab bar and the Voice bar', scene: true, bar: 56, voice: 70, page: 'web' },
        { name: 'in the Session cockpit, under its tab bar alone', scene: true, bar: 56, voice: 0, page: 'web' },
        { name: 'in the Session cockpit, under the Voice bar alone', scene: true, bar: 0, voice: 70, page: 'web' },
        { name: 'with a simulator open', scene: false, bar: 56, voice: 70, page: 'simulator' },
        { name: 'with a simulator open under the Voice bar alone', scene: false, bar: 0, voice: 70, page: 'simulator' },
        { name: 'with a simulator open in the Session cockpit', scene: true, bar: 56, voice: 70, page: 'simulator' },
    ] as const)('clears the floating bars exactly once $name', async ({ scene, bar, voice, page }) => {
        const initial = await createPageState();
        const view = initial.viewsById.view_1!;
        const state: BrowserControlState = page === 'web' ? initial : { ...initial, viewsById: { ...initial.viewsById, view_1: { ...view,
            target: { kind: 'simulatorPreview', targetId: 'simulator_1', deviceId: 'device_1', display: { title: 'iPhone 16' } },
            adapterKind: 'simulatorPreview', engineKind: 'streamedSurface', currentUrl: null,
            adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind: 'simulatorPreview',
                supportedTargetKinds: ['simulatorPreview'], supportedRenderEngines: ['streamedSurface'] }) } } };
        const shell = <BrowserShell browserSessionId="browser_session_1" platform="web" state={state} onCommand={vi.fn()} testID="browser-shell"
            simulatorPreviewRuntime={{ viewerId: 'viewer_1', selectedSimulatorId: 'sim_1', actions: {}, resources: [{ v: 1,
                simulatorId: 'sim_1', platform: 'ios', deviceId: 'device_1', displayName: 'iPhone 16',
                capture: { status: 'available', sourceId: 'source_1', supportedCodecs: ['image.mjpeg'], inputMode: 'exclusive' } }] }} />;
        const screen = await renderScreen(<PhoneFloatingChromeFixture bar={bar} voice={voice}>
            {scene ? <SessionCockpitFullscreenSurface screenTestID="session-browser-screen" safeAreaPadding={false}>{shell}</SessionCockpitFullscreenSurface> : shell}
        </PhoneFloatingChromeFixture>);
        const simulator = 'browser-shell-view-simulator-preview';
        if (page === 'simulator') await vi.waitFor(() => expect(screen.findHostByTestId(simulator)).toBeTruthy());
        const paddings = ['session-browser-screen', 'browser-shell', simulator].map((id) =>
            Number(StyleSheet.flatten(screen.findHostByTestId(id)?.props.style)?.paddingBottom ?? 0));
        expect(paddings.reduce((sum, padding) => sum + padding, 0)).toBe(bar + voice);
        await screen.unmount();
    });
});

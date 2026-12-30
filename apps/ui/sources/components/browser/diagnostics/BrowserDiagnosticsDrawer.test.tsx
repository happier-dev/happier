import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { createStore, type StoreApi } from 'zustand/vanilla';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import type {
    BrowserPreviewProxyDiagnosticsProjection,
    BrowserViewDiagnosticsProjection,
    BrowserDiagnosticsUiStore,
} from '@/sync/domains/browser/diagnostics';
import { applyBrowserDiagnosticEvents, createBrowserDiagnosticsUiStore, selectBrowserDiagnosticsForView } from '@/sync/domains/browser/diagnostics/store';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';

import type { BrowserDiagnosticsDrawerHandle } from './BrowserDiagnosticsDrawer';
import type { BrowserDiagnosticsInteractionControls } from './BrowserDiagnosticsInteractionPanel';
import { useBrowserDiagnosticsRuntime } from './useBrowserDiagnosticsRuntime';
import { createBrowserControlState, dispatchBrowserControlCommand } from '@/sync/domains/browser/control';

afterEach(() => vi.unstubAllGlobals());

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const reducedMotionRef = vi.hoisted(() => ({ value: false }));
vi.mock('@/hooks/ui/useReducedMotionPreference', async () => {
    const { createReducedMotionPreferenceModuleMock } = await import('@/dev/testkit/mocks/reducedMotionPreference');
    return createReducedMotionPreferenceModuleMock(() => reducedMotionRef.value);
});

// `SegmentedTabBar` (the canonical tab list this drawer now renders) reads the app's motion
// preferences, which live in the settings store. The canonical testkit stub is the boundary owner —
// without it the store initialisation never settles and every case times out.
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({});
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

type BrowserDiagnosticsDrawerModule = Readonly<{
    BrowserDiagnosticsDrawer?: React.ComponentType<{
        diagnostics: unknown;
        handleRef?: React.Ref<BrowserDiagnosticsDrawerHandle>;
        interaction?: BrowserDiagnosticsInteractionControls;
        eventSource?: Pick<StoreApi<BrowserDiagnosticsUiStore>, 'getState' | 'subscribe'>;
        testID?: string;
    }>;
}>;

async function loadDrawer(): Promise<BrowserDiagnosticsDrawerModule | null> {
    const path = './BrowserDiagnosticsDrawer';
    return import(path) as Promise<BrowserDiagnosticsDrawerModule | null>;
}

const hostDiagnostics: BrowserViewDiagnosticsProjection = {
    status: 'available',
    sourceKind: 'browserDiagnostics',
    browserSessionId: 'browser_session_1',
    viewId: 'view_1',
    navigationGeneration: 2,
    fidelity: 'injectedPage',
    trusted: false,
    eventCount: 2,
    families: [
        {
            family: 'console',
            status: 'available',
            fidelity: 'injectedPage',
            trusted: false,
        },
        {
            family: 'elements',
            status: 'available',
            fidelity: 'injectedPage',
            trusted: false,
        },
    ],
    events: [
        {
            eventId: 'evt_console_1',
            family: 'console',
            kind: 'console.entry',
            fidelity: 'injectedPage',
            trusted: false,
            capturedAtMs: 2_000,
            summary: 'console metadata captured',
        },
        {
            eventId: 'evt_elements_1',
            family: 'elements',
            kind: 'elements.snapshot',
            fidelity: 'injectedPage',
            trusted: false,
            capturedAtMs: 2_100,
            summary: 'main#app',
        },
    ],
};

function hostDiagnosticsFor(viewId: string): BrowserViewDiagnosticsProjection {
    return { ...hostDiagnostics, viewId };
}

describe('BrowserDiagnosticsDrawer', () => {
    it('uses the existing Diagnostics header for the desktop destination whenever the drawer stands', async () => {
        const { BrowserDiagnosticsDrawer: Drawer } = await import('./BrowserDiagnosticsDrawer');
        const handleRef = React.createRef<BrowserDiagnosticsDrawerHandle>();
        const destination = 'https://guest.test/destination';
        const render = (hoveredLink: string | null) => <Drawer handleRef={handleRef} testID="link-drawer"
            diagnostics={hostDiagnosticsFor('desktop_link_header')}
            {...{ hoveredLink, closedFooter: <View testID="desktop-fallback" /> }} />;
        const screen = await renderScreen(render(destination));
        try {
            expect(screen.findByTestId('desktop-fallback')).not.toBeNull();
            expect(screen.findByTestId('link-drawer-hovered-link')).toBeNull();
            await act(async () => { handleRef.current?.open(); });
            expect(screen.findByTestId('desktop-fallback')).toBeNull();
            expect(screen.getTextContent()).toContain(destination);
            await screen.pressByTestIdAsync('link-drawer-collapse');
            expect(screen.findByTestId('link-drawer-hovered-link')).not.toBeNull();
            await screen.update(render(null));
            expect(screen.findByTestId('link-drawer-hovered-link')).toBeNull();
            expect(screen.findByTestId('link-drawer-tab:console')).not.toBeNull();
            await screen.pressByTestIdAsync('link-drawer-close');
            expect(screen.findByTestId('desktop-fallback')).not.toBeNull();
        } finally {
            await screen.unmount();
        }
    });
    it('shows ordered automation outcomes without rendering the event details', async () => {
        const { BrowserDiagnosticsDrawer: Drawer } = await import('./BrowserDiagnosticsDrawer');
        const handleRef = React.createRef<BrowserDiagnosticsDrawerHandle>();
        const entries = [
            { timelineEntryId: 'first', actionKind: 'type' as const, status: 'succeeded' as const,
                queuedAtMs: 1, targetSummary: { value: 'typed-secret' } },
            { timelineEntryId: 'second', actionKind: 'click' as const, status: 'failed' as const,
                queuedAtMs: 2, resultSummary: { message: 'result-secret' } },
        ];
        const readAutomationTimeline = vi.fn(async () => ({ ok: true as const, entries }));
        const screen = await renderScreen(<Drawer handleRef={handleRef} diagnostics={hostDiagnosticsFor('timeline_view')}
            {...{ readAutomationTimeline }} testID="timeline-drawer" />);
        expect(readAutomationTimeline).not.toHaveBeenCalled();
        await act(async () => { handleRef.current?.open(); });
        expect(readAutomationTimeline).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('timeline-drawer-tab:automation');
        const output = screen.getTextContent();
        expect(screen.findByTestId('timeline-drawer-body-first')).toBeTruthy();
        expect(screen.findByTestId('timeline-drawer-body-second')).toBeTruthy();
        expect(output).toContain('browserShell.devtools.automation.status.succeeded');
        expect(output.indexOf('browserShell.devtools.automation.status.failed'))
            .toBeGreaterThan(output.indexOf('browserShell.devtools.automation.status.succeeded'));
        expect(output).not.toMatch(/typed-secret|result-secret/);
        expect(readAutomationTimeline).toHaveBeenCalledTimes(1);
    });
    it('lets the user enable and deliberately disable collector-backed embedded diagnostics', async () => {
        let nonce = 0;
        vi.stubGlobal('crypto', { randomUUID: () => `collector_nonce_${++nonce}` });
        const { BrowserDiagnosticsDrawer: Drawer } = await import('./BrowserDiagnosticsDrawer');
        const handleRef = React.createRef<BrowserDiagnosticsDrawerHandle>();
        const state = dispatchBrowserControlCommand(createBrowserControlState(), {
            kind: 'openView', commandId: 'open_embedded_diagnostics', browserSessionId: 'browser_session_1', viewId: 'embedded_diagnostics',
            target: { kind: 'localServicePreview', targetId: 'preview_1', sessionId: 'session_1', machineId: 'machine_1' },
            platform: 'web', currentUrl: 'https://preview.happier.test', focus: true,
        }).state;
        const view = state.viewsById.embedded_diagnostics;
        if (!view) throw new Error('Browser control did not create the embedded view');
        function MountedDiagnostics() {
            const runtime = useBrowserDiagnosticsRuntime({ view, enabled: true, automationEnabled: true,
                parentOrigin: 'https://app.happier.test' });
            return <Drawer handleRef={handleRef} diagnostics={hostDiagnosticsFor(view.viewId)} interaction={runtime?.interaction} testID="embedded-diagnostics" />;
        }
        const screen = await renderScreen(<MountedDiagnostics />);
        await act(async () => { handleRef.current?.open(); });
        await screen.pressByTestIdAsync('embedded-diagnostics-body-interaction-enable');
        expect(screen.findByTestId('embedded-diagnostics-body-eval-console')).toBeTruthy();
        await screen.pressByTestIdAsync('embedded-diagnostics-body-interaction-disable');
        expect(screen.findByTestId('embedded-diagnostics-body-eval-console')).toBeNull();
        expect(screen.findByTestId('embedded-diagnostics-body-interaction-enable')).toBeTruthy();
    });
    it('reads current collected events when open and performs no detail projection while closed', async () => {
        const mod = await loadDrawer();
        expect(mod?.BrowserDiagnosticsDrawer).toBeTypeOf('function');
        if (!mod?.BrowserDiagnosticsDrawer) return;
        const handleRef = React.createRef<BrowserDiagnosticsDrawerHandle>();
        const view = { browserSessionId: 'browser_session_1', viewId: 'view_subscription_scope' };
        const key = browserViewKey(view);
        let detailReads = 0;
        const stateFor = (eventId: string) => {
            const state = applyBrowserDiagnosticEvents(createBrowserDiagnosticsUiStore(), { events: [{
                v: 1, eventId, ...view, navigationGeneration: 2, capturedAtMs: 2000,
                family: 'console', kind: 'console.entry', fidelity: 'cdp', trusted: true,
                data: { level: 'log', text: eventId }, redaction: { level: 'metadataOnly', queryRedacted: true, headersRedacted: true, truncated: false },
            }] });
            const accepted = state.viewsByKey[key]!;
            return { viewsByKey: { ...state.viewsByKey, [key]: { ...accepted, events: accepted.events.map(event => new Proxy(event, {
                get(target, property, receiver) {
                    if (property === 'data') detailReads += 1;
                    return Reflect.get(target, property, receiver);
                },
            })) } } };
        };
        const source = createStore<BrowserDiagnosticsUiStore>(() => stateFor('first'));
        const screen = await renderScreen(<mod.BrowserDiagnosticsDrawer
            handleRef={handleRef}
            diagnostics={selectBrowserDiagnosticsForView(createBrowserDiagnosticsUiStore(), view)}
            eventSource={source} testID="scoped-diagnostics"
        />);
        // The drawer opens closed (lab Q: the page leads); open it to read a section.
        await act(async () => { handleRef.current?.open(); });
        expect(screen.findByTestId('scoped-diagnostics-body-console-row-first')).toBeTruthy();
        await screen.pressByTestIdAsync('scoped-diagnostics-close');
        const closedReads = detailReads;
        await act(async () => { source.setState(stateFor('second'), true); });
        expect(detailReads).toBe(closedReads);
        await act(async () => { handleRef.current?.open(); });
        expect(screen.findByTestId('scoped-diagnostics-body-console-row-second')).toBeTruthy();
        expect(detailReads).toBeGreaterThan(closedReads);
    });
    it('selects section detail before mapping and retains Network detail on Console pushes', async () => {
        const { BrowserDiagnosticsDrawer: Drawer } = await import('./BrowserDiagnosticsDrawer');
        const handleRef = React.createRef<BrowserDiagnosticsDrawerHandle>();
        const view = { browserSessionId: 'browser_session_1', viewId: 'view_consumed_family' };
        let consoleReads = 0;
        let networkReads = 0;
        const base = { v: 1 as const, ...view, navigationGeneration: 2, capturedAtMs: 2000,
            fidelity: 'cdp' as const, trusted: true, redaction: { level: 'metadataOnly' as const, queryRedacted: true, headersRedacted: true, truncated: false } };
        const network = { ...base, eventId: 'network', family: 'network' as const, kind: 'network.finished' as const,
            data: { requestId: 'r', status: 200, url: '/api', get securityState() { networkReads += 1; return 'secure'; } } };
        const log = (eventId: string) => ({ ...base, eventId, family: 'console' as const, kind: 'console.entry' as const,
            data: { level: 'log' as const, get text() { consoleReads += 1; return eventId; } } });
        const source = createStore<BrowserDiagnosticsUiStore>(() => applyBrowserDiagnosticEvents(createBrowserDiagnosticsUiStore(), {
            events: [network, log('first')],
        }));
        const screen = await renderScreen(<Drawer handleRef={handleRef}
            diagnostics={selectBrowserDiagnosticsForView(createBrowserDiagnosticsUiStore(), view)}
            eventSource={source} testID="family-diagnostics" />);
        await act(async () => { handleRef.current?.open(); });
        await screen.pressByTestIdAsync('family-diagnostics-tab:network');
        consoleReads = 0;
        networkReads = 0;
        await act(async () => { source.setState(state => applyBrowserDiagnosticEvents(state, { events: [log('second')] }), true); });
        expect(consoleReads).toBe(0);
        expect(networkReads).toBe(0);
        expect(screen.findByTestId('family-diagnostics-body-network-panel')).toBeTruthy();
        await act(async () => { source.setState(state => applyBrowserDiagnosticEvents(state, {
            events: [{ ...network, data: { ...network.data, status: 503 } }],
        }), true); });
        const changedRow = screen.findByTestId('family-diagnostics-body-network-row-network');
        expect(changedRow?.findAll(node => typeof node.type === 'string' && node.children.includes('503')).length).toBeGreaterThan(0);

        await screen.pressByTestIdAsync('family-diagnostics-tab:console');
        expect(screen.findByTestId('family-diagnostics-body-console-row-second')).toBeTruthy();
        expect(consoleReads).toBeGreaterThan(0);
    });

    it('opens from its external handle, resizes, and disappears when closed', async () => {
        const mod = await loadDrawer();
        expect(mod?.BrowserDiagnosticsDrawer).toBeTypeOf('function');
        if (!mod?.BrowserDiagnosticsDrawer) return;
        const handleRef = React.createRef<BrowserDiagnosticsDrawerHandle>();

        const screen = await renderScreen(
            <mod.BrowserDiagnosticsDrawer
                handleRef={handleRef}
                diagnostics={hostDiagnosticsFor('view_toggle')}
                testID="browser-diagnostics-drawer"
            />,
        );

        // Closed diagnostics leave the page visible until the external overflow control opens them.
        expect(screen.findByTestId('browser-diagnostics-drawer-container-closed')).toBeNull();
        expect(screen.findByTestId('browser-diagnostics-drawer-body')).toBeNull();

        // Opening goes to full height.
        await act(async () => { handleRef.current?.open(); });
        expect(screen.findByTestId('browser-diagnostics-drawer-container-expanded')).toBeTruthy();
        expect(screen.findByTestId('browser-diagnostics-drawer-body')).toBeTruthy();

        // Collapse back to the peek-height state.
        await screen.pressByTestIdAsync('browser-diagnostics-drawer-collapse');
        expect(screen.findByTestId('browser-diagnostics-drawer-container-collapsed')).toBeTruthy();
        expect(screen.findByTestId('browser-diagnostics-drawer-body')).toBeTruthy();

        // Close removes the drawer; reopening goes through the same external handle.
        await screen.pressByTestIdAsync('browser-diagnostics-drawer-close');
        expect(screen.findByTestId('browser-diagnostics-drawer-container-closed')).toBeNull();
        expect(screen.findByTestId('browser-diagnostics-drawer-body')).toBeNull();
        await act(async () => { handleRef.current?.open(); });
        expect(screen.findByTestId('browser-diagnostics-drawer-container-expanded')).toBeTruthy();
    });

    it('renders one section tab per present family and shows a single family at a time', async () => {
        const mod = await loadDrawer();
        expect(mod?.BrowserDiagnosticsDrawer).toBeTypeOf('function');
        if (!mod?.BrowserDiagnosticsDrawer) return;
        const handleRef = React.createRef<BrowserDiagnosticsDrawerHandle>();

        const screen = await renderScreen(
            <mod.BrowserDiagnosticsDrawer
                handleRef={handleRef}
                diagnostics={hostDiagnosticsFor('view_tabs')}
                testID="browser-diagnostics-drawer"
            />,
        );
        // The drawer opens closed (lab Q: the page leads); open it to read a section.
        await act(async () => { handleRef.current?.open(); });

        // A tab per present family.
        expect(screen.findByTestId('browser-diagnostics-drawer-tab:console')).toBeTruthy();
        expect(screen.findByTestId('browser-diagnostics-drawer-tab:elements')).toBeTruthy();
        // No tab for absent families.
        expect(screen.findByTestId('browser-diagnostics-drawer-tab:network')).toBeNull();

        // Default section is the first family (console). Only console panel renders.
        expect(screen.findByTestId('browser-diagnostics-drawer-body-console-panel')).toBeTruthy();
        expect(screen.findByTestId('browser-diagnostics-drawer-body-elements-panel')).toBeNull();
        // One state line, no mechanism chip.
        expect(screen.findByTestId('browser-diagnostics-drawer-body-fidelity-injectedPage')).toBeNull();
        expect(screen.findByTestId('browser-diagnostics-drawer-body-console-available')).toBeTruthy();

        // Switching to elements shows the elements panel and hides console.
        await screen.pressByTestIdAsync('browser-diagnostics-drawer-tab:elements');
        expect(screen.findByTestId('browser-diagnostics-drawer-body-elements-panel')).toBeTruthy();
        expect(screen.findByTestId('browser-diagnostics-drawer-body-console-panel')).toBeNull();
        expect(screen.findByTestId('browser-diagnostics-drawer-body-fidelity-injectedPage')).toBeNull();
    });

    it('routes page errors through a console-grade section and persists the active section per view', async () => {
        const mod = await loadDrawer();
        expect(mod?.BrowserDiagnosticsDrawer).toBeTypeOf('function');
        if (!mod?.BrowserDiagnosticsDrawer) return;
        const handleRef = React.createRef<BrowserDiagnosticsDrawerHandle>();

        const diagnostics: BrowserViewDiagnosticsProjection = {
            ...hostDiagnostics,
            viewId: 'view_page_errors',
            eventCount: 2,
            families: [
                { family: 'console', status: 'available', fidelity: 'injectedPage', trusted: false },
                { family: 'pageError', status: 'available', fidelity: 'injectedPage', trusted: false },
            ],
            events: [
                {
                    eventId: 'evt_console_1',
                    family: 'console',
                    kind: 'console.entry',
                    fidelity: 'injectedPage',
                    trusted: false,
                    capturedAtMs: 2_000,
                    summary: 'console metadata captured',
                },
                {
                    eventId: 'evt_page_error_1',
                    family: 'pageError',
                    kind: 'pageError.thrown',
                    fidelity: 'injectedPage',
                    trusted: false,
                    capturedAtMs: 2_100,
                    summary: 'TypeError: failed',
                    detail: {
                        fields: [{ key: 'message', value: 'TypeError: failed' }],
                    },
                },
            ],
        };

        const screen = await renderScreen(
            <mod.BrowserDiagnosticsDrawer
                handleRef={handleRef}
                diagnostics={diagnostics}
                testID="browser-diagnostics-drawer"
            />,
        );
        // The drawer opens closed (lab Q: the page leads); open it to read a section.
        await act(async () => { handleRef.current?.open(); });

        await screen.pressByTestIdAsync('browser-diagnostics-drawer-tab:pageError');
        expect(screen.findByTestId('browser-diagnostics-drawer-body-pageError-panel')).toBeTruthy();
        expect(screen.findByTestId('browser-diagnostics-drawer-body-console-panel')).toBeNull();
        expect(screen.getTextContent()).not.toContain('pageError - page.error');

        await screen.unmount();

        const remounted = await renderScreen(
            <mod.BrowserDiagnosticsDrawer
                handleRef={handleRef}
                diagnostics={{
                    ...diagnostics,
                    navigationGeneration: 3,
                    events: [{
                        eventId: 'evt_page_error_2',
                        family: 'pageError',
                        kind: 'pageError.thrown',
                        fidelity: 'injectedPage',
                        trusted: false,
                        capturedAtMs: 3_100,
                        summary: 'ReferenceError: missing',
                    }],
                }}
                testID="browser-diagnostics-drawer"
            />,
        );

        expect(remounted.findByTestId('browser-diagnostics-drawer-body-pageError-panel')).toBeTruthy();
        expect(remounted.findByTestId('browser-diagnostics-drawer-body-console-panel')).toBeNull();
    });

    it('surfaces the trusted element picker only on the Elements section', async () => {
        const mod = await loadDrawer();
        expect(mod?.BrowserDiagnosticsDrawer).toBeTypeOf('function');
        if (!mod?.BrowserDiagnosticsDrawer) return;
        const handleRef = React.createRef<BrowserDiagnosticsDrawerHandle>();

        let startCount = 0;
        const enabledIdle: BrowserDiagnosticsInteractionControls = {
            state: 'enabled',
            ownerOnly: true,
            pickerState: 'idle',
            onStartElementPicker: () => {
                startCount += 1;
            },
        };

        const screen = await renderScreen(
            <mod.BrowserDiagnosticsDrawer
                handleRef={handleRef}
                diagnostics={hostDiagnosticsFor('view_picker')}
                interaction={enabledIdle}
                testID="browser-diagnostics-drawer"
            />,
        );
        // The drawer opens closed (lab Q: the page leads); open it to read a section.
        await act(async () => { handleRef.current?.open(); });

        // Console section: the picker affordance is not shown.
        expect(screen.findByTestId('browser-diagnostics-drawer-body-picker-start')).toBeNull();

        // Switch to Elements: the start-picker affordance becomes reachable.
        await screen.pressByTestIdAsync('browser-diagnostics-drawer-tab:elements');
        expect(screen.findByTestId('browser-diagnostics-drawer-body-picker-start')).toBeTruthy();
        screen.pressByTestId('browser-diagnostics-drawer-body-picker-start');
        expect(startCount).toBe(1);
    });

    it('surfaces the eval console on Console and keeps the element picker isolated to Elements', async () => {
        const mod = await loadDrawer();
        expect(mod?.BrowserDiagnosticsDrawer).toBeTypeOf('function');
        if (!mod?.BrowserDiagnosticsDrawer) return;
        const handleRef = React.createRef<BrowserDiagnosticsDrawerHandle>();

        let startCount = 0;
        const onSubmitExpression = vi.fn(() => true);
        const enabledWithEval: BrowserDiagnosticsInteractionControls = {
            state: 'enabled',
            ownerOnly: true,
            pickerState: 'idle',
            onStartElementPicker: () => {
                startCount += 1;
            },
            evalConsole: {
                entries: [],
                objectProperties: {},
                onSubmitExpression,
                onExpandObject: vi.fn(() => true),
                onCancelEval: vi.fn(),
            },
        };

        const screen = await renderScreen(
            <mod.BrowserDiagnosticsDrawer
                handleRef={handleRef}
                diagnostics={hostDiagnosticsFor('view_eval')}
                interaction={enabledWithEval}
                testID="browser-diagnostics-drawer"
            />,
        );
        // The drawer opens closed (lab Q: the page leads); open it to read a section.
        await act(async () => { handleRef.current?.open(); });

        // Console section: eval is reachable, but the element picker is not.
        expect(screen.findByTestId('browser-diagnostics-drawer-body-eval-console')).toBeTruthy();
        expect(screen.findByTestId('browser-diagnostics-drawer-body-picker-start')).toBeNull();

        // Elements section: picker is reachable, but the console REPL is not duplicated here.
        await screen.pressByTestIdAsync('browser-diagnostics-drawer-tab:elements');
        expect(screen.findByTestId('browser-diagnostics-drawer-body-picker-start')).toBeTruthy();
        expect(screen.findByTestId('browser-diagnostics-drawer-body-eval-console')).toBeNull();
        screen.pressByTestId('browser-diagnostics-drawer-body-picker-start');
        expect(startCount).toBe(1);
    });

    it('keeps the picker ungated when interaction is disabled (fail-closed)', async () => {
        const mod = await loadDrawer();
        expect(mod?.BrowserDiagnosticsDrawer).toBeTypeOf('function');
        if (!mod?.BrowserDiagnosticsDrawer) return;
        const handleRef = React.createRef<BrowserDiagnosticsDrawerHandle>();

        const disabled: BrowserDiagnosticsInteractionControls = {
            state: 'disabled',
            ownerOnly: true,
            canEnable: true,
            pickerState: 'idle',
            onEnableInteraction: () => undefined,
        };

        const screen = await renderScreen(
            <mod.BrowserDiagnosticsDrawer
                handleRef={handleRef}
                diagnostics={hostDiagnosticsFor('view_disabled_picker')}
                interaction={disabled}
                testID="browser-diagnostics-drawer"
            />,
        );
        // The drawer opens closed (lab Q: the page leads); open it to read a section.
        await act(async () => { handleRef.current?.open(); });

        await screen.pressByTestIdAsync('browser-diagnostics-drawer-tab:elements');
        // No start-picker affordance while interaction is disabled.
        expect(screen.findByTestId('browser-diagnostics-drawer-body-picker-start')).toBeNull();
        // The enable-interaction affordance is the only control surfaced.
        expect(screen.findByTestId('browser-diagnostics-drawer-body-interaction-enable')).toBeTruthy();
    });

    it('renders the preview-proxy projection as a single section without family tabs', async () => {
        const mod = await loadDrawer();
        expect(mod?.BrowserDiagnosticsDrawer).toBeTypeOf('function');
        if (!mod?.BrowserDiagnosticsDrawer) return;
        const handleRef = React.createRef<BrowserDiagnosticsDrawerHandle>();

        const previewProxy: BrowserPreviewProxyDiagnosticsProjection = {
            status: 'available',
            sourceKind: 'previewProxy',
            fidelity: 'previewProxy',
            trusted: true,
            attribution: 'traffic_for_preview_all_views',
            activeFlowCount: 1,
            families: [],
            flows: [
                {
                    flowId: 'tunnel_1',
                    family: 'network',
                    fidelity: 'previewProxy',
                    trusted: true,
                    lifecycleState: 'active',
                    method: 'GET',
                    path: '/dashboard',
                    statusCode: 200,
                    bytesIn: 128,
                    bytesOut: 256,
                    messagesIn: 2,
                    messagesOut: 3,
                    activeSubstreams: 1,
                    lastActivityAtMs: 1_500,
                },
            ],
        };

        const screen = await renderScreen(
            <mod.BrowserDiagnosticsDrawer
                handleRef={handleRef}
                diagnostics={previewProxy}
                testID="browser-diagnostics-drawer"
            />,
        );
        // The drawer opens closed (lab Q: the page leads); open it to read a section.
        await act(async () => { handleRef.current?.open(); });

        expect(screen.findByTestId('browser-diagnostics-drawer-body')).toBeTruthy();
        expect(screen.findByTestId('browser-diagnostics-drawer-body-status')).toBeTruthy();
        expect(screen.findByTestId('browser-diagnostics-drawer-body-flow-tunnel_1')).toBeTruthy();
    });

    it('keeps the active performance section and drawer state across diagnostics refreshes', async () => {
        const mod = await loadDrawer();
        expect(mod?.BrowserDiagnosticsDrawer).toBeTypeOf('function');
        if (!mod?.BrowserDiagnosticsDrawer) return;
        const handleRef = React.createRef<BrowserDiagnosticsDrawerHandle>();

        const diagnostics: BrowserViewDiagnosticsProjection = {
            status: 'available',
            sourceKind: 'browserDiagnostics',
            browserSessionId: 'browser_session_1',
            viewId: 'view_performance',
            navigationGeneration: 2,
            fidelity: 'injectedPage',
            trusted: false,
            eventCount: 2,
            families: [
                { family: 'console', status: 'available', fidelity: 'injectedPage', trusted: false },
                { family: 'performance', status: 'available', fidelity: 'injectedPage', trusted: false },
            ],
            events: [
                {
                    eventId: 'evt_console_1',
                    family: 'console',
                    kind: 'console.entry',
                    fidelity: 'injectedPage',
                    trusted: false,
                    capturedAtMs: 2_000,
                    summary: 'console metadata captured',
                },
                {
                    eventId: 'evt_perf_1',
                    family: 'performance',
                    kind: 'performance.vitals',
                    fidelity: 'injectedPage',
                    trusted: false,
                    capturedAtMs: 2_100,
                    detail: {
                        fields: [{ key: 'lcpMs', value: 1200 }],
                    },
                },
            ],
        };

        const screen = await renderScreen(
            <mod.BrowserDiagnosticsDrawer
                handleRef={handleRef}
                diagnostics={diagnostics}
                testID="browser-diagnostics-drawer"
            />,
        );
        // The drawer opens closed (lab Q: the page leads); open it to read a section.
        await act(async () => { handleRef.current?.open(); });

        expect(screen.findByTestId('browser-diagnostics-drawer-tab:performance')).toBeTruthy();
        await screen.pressByTestIdAsync('browser-diagnostics-drawer-tab:performance');
        expect(screen.findByTestId('browser-diagnostics-drawer-body-performance-panel')).toBeTruthy();

        // Move the drawer OFF the state opening gives (`expanded`) before refreshing, so a
        // surviving `collapsed` tells persistence apart from a reset.
        await screen.pressByTestIdAsync('browser-diagnostics-drawer-collapse');
        expect(screen.findByTestId('browser-diagnostics-drawer-container-collapsed')).toBeTruthy();

        await screen.update(
            <mod.BrowserDiagnosticsDrawer
                handleRef={handleRef}
                diagnostics={{
                    ...diagnostics,
                    navigationGeneration: 3,
                    eventCount: 1,
                    events: [
                        {
                            eventId: 'evt_perf_2',
                            family: 'performance',
                            kind: 'performance.vitals',
                            fidelity: 'injectedPage',
                            trusted: false,
                            capturedAtMs: 3_100,
                            detail: {
                                fields: [{ key: 'lcpMs', value: 980 }],
                            },
                        },
                    ],
                }}
                testID="browser-diagnostics-drawer"
            />,
        );

        expect(screen.findByTestId('browser-diagnostics-drawer-container-collapsed')).toBeTruthy();
        expect(screen.findByTestId('browser-diagnostics-drawer-body-performance-panel')).toBeTruthy();
        expect(screen.findByTestId('browser-diagnostics-drawer-body-console-panel')).toBeNull();
        expect(screen.getTextContent()).toContain('980 ms');
    });
});

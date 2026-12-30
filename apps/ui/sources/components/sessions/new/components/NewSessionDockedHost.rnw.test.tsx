// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';

import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { loadPreparedSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

const viewport = vi.hoisted(() => ({ width: 1440 }));

vi.mock('react-native', async () => ({
    ...await vi.importActual<typeof import('react-native-web')>('react-native-web'),
    useWindowDimensions: () => ({ width: viewport.width, height: 900, scale: 1, fontScale: 1 }),
}));
// Select the actual web editor, as Metro does for the web bundle.
vi.mock('@/components/ui/forms/MultiTextInput', async () => await import('@/components/ui/forms/MultiTextInput.web'));
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, Text, ScrollView } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    const mock = createReanimatedModuleMock({ settleTimingCallbacks: true });
    const animated = { ...mock.default, View, Text, ScrollView };
    return { ...mock, ...animated, default: animated };
});
vi.mock('react-native-safe-area-context', async () =>
    (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/session/desk-session',
}).module);
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'div' }));
vi.mock('@react-native-masked-view/masked-view', () => ({ default: 'div' }));
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => false }));
vi.mock('expo-blur', () => ({ BlurView: 'div' }));
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

const account = createProviderSettingsAccountHarness();
await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
const { NewSessionDockedHost } = await import('./NewSessionDockedHost');
const { NewSessionShellHostProvider, useNewSessionShellHost, useOpenNewSession } =
    await import('../navigation/newSessionEntry');
const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
const { HeaderHeightContext } = await import('expo-router/build/react-navigation/elements/index');
const { Dimensions, View, Text, TextInput } = await import('react-native');
const { SessionCockpitChromeRegistryProvider, useSessionCockpitPageBottomClearance } =
    await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { KeyboardShortcutProvider, useKeyboardCommand, useKeyboardShortcutHandlers } = await import('@/keyboard/KeyboardShortcutProvider');
const { TabBarNewSessionButton } = await import('@/components/ui/navigation/TabBarNewSessionButton');
const { usePaneRegionFocusBoundary } = await import('@/components/appShell/panes/paneRegion');
const { AgentActionButton } = await import('@happier-dev/plugin-ui/components');
const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
const { PluginUiPresentationHostProviderInternal } = await import('../../../../../../../packages/plugin-ui/src/presentationHost/context');
const { createHostApiStub, createSurfaceContext } = await import('../../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport');
const { createPluginUiPrivatePresentationHost } = await import('@/components/plugins/surfaces/pluginUiPrivatePresentationHost');
const { createPluginOpenNewSessionHostApiHandler } = await import('@/components/plugins/surfaces/pluginOpenNewSessionHostApi');
await import('../NewSessionScreen');

afterEach(async () => { await account.reset(); });

it.each(['menu row', 'review face'] as const)('seats a New Session from the split %s under its detail and returns focus', async (entry) => {
    viewport.width = 1440;
    const scope = await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
    const context = createSurfaceContext();
    const surface: PluginUiSurfaceContextV1 = {
        pluginId: 'com.acme.fixture',
        contributionId: 'details',
        surfaceId: 'task-details',
        placement: 'appSurface',
        platform: 'web',
        channel: 'internal',
        resourceScope: [],
        diagnostics: [],
    };
    const present = createPluginUiPrivatePresentationHost({ displayName: 'Task actions' });
    const handle = createPluginOpenNewSessionHostApiHandler({
        pluginId: surface.pluginId,
        contributionLocalId: surface.contributionId,
        accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        isCurrent: () => true,
        executeSelectedOperation: async () => { throw new Error('An ordinary seed needs no operation'); },
    });
    const hostApi = createHostApiStub(context, {
        openNewSession: async (payload) => {
            expect(await handle({
                version: 1, method: 'openNewSession', payload: projectNativeJsonValueForTransport(payload), requestId: 'draft', surface,
            })).toBeNull();
        },
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
    const layout = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const id = this.getAttribute('data-testid');
        if (id === 'multi-pane-main-column') return new DOMRect(80, 0, 530, 900);
        if (id === 'multi-pane-details-docked') return new DOMRect(610, 0, 830, 900);
        return new DOMRect(750, 100, 180, 40);
    });
    const previousResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
    const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    const preparation = createDeferred<void>();
    const launch = createDeferred<void>();
    const modes: string[] = [];
    function LaunchControl() {
        const [pending, setPending] = React.useState(false);
        return <AgentActionButton
            title="Start with Claude"
            launchMode={entry === 'menu row' ? 'start' : 'review'}
            pending={pending}
            onLaunch={async mode => {
                modes.push(mode);
                await preparation.promise;
                setPending(true);
                await launch.promise;
                try {
                    await hostApi.openNewSession({ prompt: 'Task instructions' });
                } finally {
                    setPending(false);
                }
            }}
        />;
    }
    try {
        await React.act(async () => root.render(
            <NavigationContext.Provider value={createNavigationPropMock()}>
                <HeaderHeightContext.Provider value={0}>
                    <KeyboardShortcutProvider handlers={{}}>
                        <NewSessionShellHostProvider>
                            <SessionCockpitChromeRegistryProvider>
                                <NewSessionDockedHost>
                                    <nav><TabBarNewSessionButton /></nav>
                                    <div data-testid="multi-pane-main-column" />
                                    <div data-testid="multi-pane-details-docked">
                                        <PluginUiProvider hostApi={hostApi} context={context}>
                                            <PluginUiPresentationHostProviderInternal host={present}>
                                                <LaunchControl />
                                            </PluginUiPresentationHostProviderInternal>
                                        </PluginUiProvider>
                                    </div>
                                </NewSessionDockedHost>
                            </SessionCockpitChromeRegistryProvider>
                        </NewSessionShellHostProvider>
                    </KeyboardShortcutProvider>
                </HeaderHeightContext.Provider>
            </NavigationContext.Provider>,
        ));
        const arrow = host.querySelector<HTMLElement>('[aria-haspopup="menu"]')!;
        const detail = byId('multi-pane-details-docked');
        const face = detail.querySelector<HTMLElement>('[aria-label="Start with Claude"]')!;
        const opener = entry === 'menu row' ? arrow : face;
        const arrowTabIndex = arrow.tabIndex;
        await React.act(async () => { opener.focus(); opener.click(); });
        if (entry === 'menu row') {
            const choice = await vi.waitFor(() => {
                const row = [...document.querySelectorAll<HTMLElement>('[data-testid^="dropdown-option-"]')]
                    .find(item => item.hasAttribute('tabindex') && item.textContent?.includes('Add instructions'));
                expect(row).toBeDefined();
                return row!;
            });
            expect(detail.contains(choice)).toBe(false);
            expect(choice.closest('[data-testid="popover-phone-sheet"]')).toBeNull();
            await React.act(async () => {
                choice.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1 }));
                choice.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
                choice.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
            });
            expect(choice.isConnected).toBe(false);
        }
        await vi.waitFor(() => expect(document.activeElement).toBe(opener));
        expect(modes).toEqual(['review']);
        await React.act(async () => preparation.resolve());
        expect(arrow.getAttribute('aria-disabled')).toBe('true');
        expect(arrow.matches(':disabled')).toBe(false);
        // jsdom can keep activeElement when RNW removes the tab stop.
        expect(arrow.tabIndex).toBe(arrowTabIndex);
        expect(arrow.getAttribute('aria-busy')).toBe('true');
        expect(arrow.querySelectorAll('[role=progressbar]')).toHaveLength(1);
        expect(document.activeElement).toBe(opener);
        await React.act(async () => {
            arrow.click();
            arrow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
            arrow.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }));
        });
        expect(arrow.getAttribute('aria-expanded')).toBe('false');
        expect(modes).toEqual(['review']);
        await React.act(async () => launch.resolve());
        await vi.waitFor(() => expect(byId('new-session-composer-input')?.contains(document.activeElement)).toBe(true));
        await vi.waitFor(() => expect(byId('new-session-docked-composer-layer').querySelector('[style*="margin-left: 610px"]')).not.toBeNull());
        await React.act(async () => byId('new-session-composer-close').click());
        expect(document.activeElement).toBe(opener);

        await React.act(async () => byId('tabbar-start-new-session').click());
        await vi.waitFor(() => expect(byId('new-session-composer-input')?.contains(document.activeElement)).toBe(true));
        await vi.waitFor(() => expect(byId('new-session-docked-composer-layer').querySelector('[style*="margin-left: 80px"]')).not.toBeNull());
    } finally {
        await React.act(async () => root.unmount());
        host.remove();
        dimensions.mockRestore();
        layout.mockRestore();
        globalThis.ResizeObserver = previousResizeObserver;
    }
});

function SessionPage() {
    const open = useOpenNewSession();
    const keyboardCommand = useKeyboardCommand();
    const shell = useNewSessionShellHost()!;
    const clearance = useSessionCockpitPageBottomClearance();
    const [pageActions, setPageActions] = React.useState(0);
    return <main style={{ display: 'flex', flex: 1, flexDirection: 'column', minHeight: 0, paddingBottom: clearance }} data-testid="session-page">
        <button type="button" onClick={() => open()}>New Session</button>
        <button type="button" data-testid="focus-composer" onClick={() => keyboardCommand('composer.focus')}>Focus composer</button>
        <button type="button" data-testid="fold-dock" onClick={shell.collapse}>Fold</button>
        <button type="button" data-testid="page-action" onClick={() => setPageActions((count) => count + 1)}>{pageActions}</button>
        <View testID="session-transcript" style={{ flex: 1, overflow: 'scroll' }}>
            <View style={{ height: 925, flexShrink: 0 }} />
            <Text testID="session-pending-message">Review the queued changes</Text>
        </View>
        <TextInput testID="session-composer-input" multiline value="A Session draft" />
    </main>;
}

it.each([1440, 390])('preserves the RN Web Session under the dock at %i px', async (width) => {
    viewport.width = width;
    await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
    const host = document.createElement('div');
    host.style.cssText = `display: flex; width: ${width}px; height: 900px;`;
    document.body.appendChild(host);
    const root = createRoot(host);
    const sessionInput = () => host.querySelector<HTMLTextAreaElement>('textarea[data-testid="session-composer-input"]');
    const focusComposer = () => React.act(async () => {
        host.querySelector<HTMLElement>('[data-testid="focus-composer"]')!.click();
    });
    try {
        await React.act(async () => root.render(
            <NavigationContext.Provider value={createNavigationPropMock()}>
                <HeaderHeightContext.Provider value={0}>
                    <KeyboardShortcutProvider handlers={{ 'composer.focus': () => { sessionInput()?.focus(); } }}>
                        <NewSessionShellHostProvider>
                            <SessionCockpitChromeRegistryProvider>
                                <NewSessionDockedHost><SessionPage /></NewSessionDockedHost>
                            </SessionCockpitChromeRegistryProvider>
                        </NewSessionShellHostProvider>
                    </KeyboardShortcutProvider>
                </HeaderHeightContext.Provider>
            </NavigationContext.Provider>,
        ));
        const dockInput = () => host.querySelector<HTMLElement>('[data-testid="new-session-composer-input"]');
        const pageInput = sessionInput()!;
        const transcript = host.querySelector<HTMLElement>('[data-testid="session-transcript"]')!;
        const pending = host.querySelector('[data-testid="session-pending-message"]');
        expect(pending?.textContent).toBe('Review the queued changes');
        transcript.scrollTop = 180;
        const page = host.querySelector<HTMLElement>('[data-testid="session-page"]')!;
        const bottomClearance = page.style.paddingBottom;
        const expectSamePage = () => {
            expect(sessionInput()).toBe(pageInput);
            expect(sessionInput()?.value).toBe('A Session draft');
            expect(page.style.paddingBottom).toBe(bottomClearance);
            expect(transcript.scrollTop).toBe(180);
            expect(host.querySelector('[data-testid="session-pending-message"]')).toBe(pending);
        };
        const open = host.querySelector('button')!;
        await React.act(async () => {
            pageInput.focus();
            open.click();
        });
        await vi.waitFor(() => expect(dockInput()?.contains(document.activeElement)).toBe(true));
        expectSamePage();
        await focusComposer();
        expect(dockInput()?.contains(document.activeElement)).toBe(true);
        const pageAction = host.querySelector<HTMLElement>('[data-testid="page-action"]')!;
        await React.act(async () => {
            pageAction.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
            pageAction.click();
        });
        expect(pageAction.textContent).toBe('1');

        // The narrow dock has no fold control. Exercise the same shell transition directly.
        const fold = width === 1440 ? 'new-session-docked-collapse' : 'fold-dock';
        await React.act(async () => host.querySelector<HTMLElement>(`[data-testid="${fold}"]`)!.click());
        expectSamePage();
        expect(document.activeElement).toBe(pageInput);
        await focusComposer();
        expect(document.activeElement).toBe(pageInput);
        expect(host.querySelector('[data-testid="new-session-docked-retained"]')?.hasAttribute('inert')).toBe(true);

        await React.act(async () => open.click());
        await vi.waitFor(() => expect(dockInput()?.contains(document.activeElement)).toBe(true));
        // The open dock stays in front while the person works on the page, whose Escape is its own.
        await React.act(async () => pageInput.focus());
        await React.act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(host.querySelector('[data-testid="new-session-docked-retained"]')?.hasAttribute('inert')).toBe(false);
        await React.act(async () => open.click());
        await vi.waitFor(() => expect(dockInput()?.contains(document.activeElement)).toBe(true));
        await React.act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expectSamePage();
        expect(document.activeElement).toBe(pageInput);
        expect(host.querySelector('[data-testid="new-session-docked-retained"]')?.hasAttribute('inert')).toBe(true);
    } finally {
        await React.act(async () => root.unmount());
        host.remove();
    }
});

function FocusReturnPage(props: Readonly<{ fallback: 'composer' | 'list' | null }>) {
    const composer = React.useRef<React.ElementRef<typeof TextInput>>(null);
    const focusList = usePaneRegionFocusBoundary('sessionList', props.fallback === 'list', undefined, 'region');
    useKeyboardShortcutHandlers(props.fallback === 'composer' ? { 'composer.focus': () => { composer.current?.focus(); } } : {});
    return props.fallback === 'composer'
        ? <TextInput testID="page-composer" ref={composer} />
        : <div ref={focusList.ref} onFocusCapture={focusList.onFocusCapture} tabIndex={0}>
            <button type="button" data-testid="first-session">First session</button>
            <button type="button">Second session</button>
        </div>;
}

it.each([
    { width: 390, fallback: null, target: 'tabbar-start-new-session' },
    { width: 390, fallback: 'composer', target: 'page-composer' },
    { width: 390, fallback: 'list', target: 'first-session' },
] as const)('returns focus to $target when the RN Web dock closes at $width px', async ({ width, fallback, target }) => {
    viewport.width = width;
    await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
    const host = document.createElement('div');
    host.style.cssText = `display: flex; width: ${width}px; height: 900px;`;
    document.body.appendChild(host);
    const root = createRoot(host);
    const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const render = (showOpener: boolean) => React.act(async () => root.render(
        <NavigationContext.Provider value={createNavigationPropMock()}>
            <HeaderHeightContext.Provider value={0}>
                <KeyboardShortcutProvider handlers={{}}>
                    <NewSessionShellHostProvider>
                        <SessionCockpitChromeRegistryProvider>
                            <NewSessionDockedHost>
                                <FocusReturnPage fallback={fallback} />
                                {showOpener ? <TabBarNewSessionButton /> : null}
                            </NewSessionDockedHost>
                        </SessionCockpitChromeRegistryProvider>
                    </NewSessionShellHostProvider>
                </KeyboardShortcutProvider>
            </HeaderHeightContext.Provider>
        </NavigationContext.Provider>,
    ));
    try {
        await render(true);
        const opener = byId('tabbar-start-new-session')!;
        expect(document.activeElement).toBe(document.body);
        await React.act(async () => opener.click());
        await vi.waitFor(() => expect(byId('new-session-composer-input')?.contains(document.activeElement)).toBe(true));
        if (fallback) {
            await render(false);
            expect(opener.isConnected).toBe(false);
        }
        await React.act(async () => byId('new-session-composer-close')!.click());
        expect(byId('new-session-docked-retained')?.hasAttribute('inert')).toBe(true);
        expect(document.activeElement).toBe(byId(target));
    } finally {
        await React.act(async () => root.unmount());
        host.remove();
    }
});

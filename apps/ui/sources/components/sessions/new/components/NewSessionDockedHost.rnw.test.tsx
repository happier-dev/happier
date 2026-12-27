// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { loadPreparedSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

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
const { View, Text, TextInput } = await import('react-native');
const { SessionCockpitChromeRegistryProvider, useSessionCockpitPageBottomClearance } =
    await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { KeyboardShortcutProvider, useKeyboardCommand, useKeyboardShortcutHandlers } = await import('@/keyboard/KeyboardShortcutProvider');
const { TabBarNewSessionButton } = await import('@/components/ui/navigation/TabBarNewSessionButton');
const { usePaneRegionFocusBoundary } = await import('@/components/appShell/panes/paneRegion');
await import('../NewSessionScreen');

afterEach(async () => { await account.reset(); });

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

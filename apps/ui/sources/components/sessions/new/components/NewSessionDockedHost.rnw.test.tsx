// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => ({
    ...await vi.importActual<typeof import('react-native-web')>('react-native-web'),
    useWindowDimensions: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }),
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
await loadSyncSingletonForTests();
const { NewSessionDockedHost } = await import('./NewSessionDockedHost');
const { NewSessionShellHostProvider, useNewSessionDockHoldsComposerSeat, useOpenNewSession } =
    await import('../navigation/newSessionEntry');
const { NavigationContext } = await import('@react-navigation/native');
const { HeaderHeightContext } = await import('@react-navigation/elements');
const { TextInput } = await import('react-native');
const { KeyboardShortcutProvider, useKeyboardCommand } = await import('@/keyboard/KeyboardShortcutProvider');
await import('../NewSessionScreen');

afterEach(async () => { await account.reset(); });

function SessionPage() {
    const open = useOpenNewSession();
    const keyboardCommand = useKeyboardCommand();
    const dockHoldsComposerSeat = useNewSessionDockHoldsComposerSeat();
    return <main>
        <button type="button" onClick={() => open()}>New Session</button>
        <button type="button" data-testid="focus-composer" onClick={() => keyboardCommand('composer.focus')}>Focus composer</button>
        {!dockHoldsComposerSeat ? <TextInput testID="session-composer-input" multiline value="A Session draft" /> : null}
    </main>;
}

it('mounts a single RN Web composer when the dock opens over a desktop Session page', async () => {
    await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
    const host = document.createElement('div');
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
                            <NewSessionDockedHost><SessionPage /></NewSessionDockedHost>
                        </NewSessionShellHostProvider>
                    </KeyboardShortcutProvider>
                </HeaderHeightContext.Provider>
            </NavigationContext.Provider>,
        ));
        const dockInput = () => host.querySelector<HTMLElement>('[data-testid="new-session-composer-input"]');
        expect(sessionInput()?.value).toBe('A Session draft');
        await React.act(async () => host.querySelector('button')!.click());
        await vi.waitFor(() => expect(dockInput()).toBeInstanceOf(HTMLElement));
        expect(host.querySelectorAll('[data-testid$="composer-input"]')).toHaveLength(1);
        expect(sessionInput()).toBeNull();
        await React.act(async () => host.querySelector<HTMLElement>('[data-testid="focus-composer"]')!.focus());
        await focusComposer();
        expect(dockInput()?.contains(document.activeElement)).toBe(true);

        await React.act(async () => host.querySelector<HTMLElement>('[data-testid="new-session-docked-collapse"]')!.click());
        expect(sessionInput()?.value).toBe('A Session draft');
        await focusComposer();
        expect(document.activeElement).toBe(sessionInput());
        expect(host.querySelector('[data-testid="new-session-docked-retained"]')?.hasAttribute('inert')).toBe(true);

        await React.act(async () => host.querySelector<HTMLElement>('[data-testid="new-session-docked-pill"]')!.click());
        expect(sessionInput()).toBeNull();
        await React.act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(sessionInput()?.value).toBe('A Session draft');
        expect(host.querySelector('[data-testid="new-session-docked-retained"]')?.hasAttribute('inert')).toBe(true);
    } finally {
        await React.act(async () => root.unmount());
        host.remove();
    }
});

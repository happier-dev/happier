import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { AuthRouteStepFrame } from '@/components/onboarding/ui/AuthRouteStepFrame';
import { standardCleanup } from '@/dev/testkit';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ useWindowDimensions: () => ({ width: 1000, height: 800, scale: 1, fontScale: 1 }) });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key: string) => key }));

// The desktop shell is the boundary: a Linux window draws no buttons of its own.
const desktop = vi.hoisted(() => ({ host: true }));
vi.mock('@/utils/platform/desktopHost', async importOriginal => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    isDesktopHost: () => desktop.host,
    invokeDesktopHost: async (command: string) => command === 'desktop_get_window_chrome_policy' ? { strategy: 'custom-controls' } : null,
}));
vi.mock('@/utils/platform/desktopWindowBridge', async importOriginal => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopWindowBridge')>(),
    listenDesktopWindowState: async () => async () => {},
}));

afterEach(() => { desktop.host = true; standardCleanup(); });

const page = () => (
    <InjectedAuthProvider credentials={null}>
        <AuthRouteStepFrame testID="recovery" title="Sign in again"><></></AuthRouteStepFrame>
    </InjectedAuthProvider>
);

it('gives every signed-out page of the desktop App its window buttons', async () => {
    const screen = await renderScreen(page());
    // The desktop answers what the window needs a moment later.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.findByTestId('desktop-window-controls-host')).toBeTruthy();
});

it('draws none in a browser', async () => {
    desktop.host = false;
    const screen = await renderScreen(page());
    expect(screen.findByTestId('desktop-window-controls-host')).toBeNull();
});

// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).loadActualExpoRouterModule('expo-router/build/index'));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    await vi.importActual('expo-router/build/react-navigation/native/index'));
// Native screens are the platform boundary; route registration, navigation and Redirect remain real.
vi.mock('expo-router/build/react-navigation/native-stack/index', () => ({
    NativeStackView: (props: Readonly<{
        state: Readonly<{ index: number; routes: readonly Readonly<{ key: string }>[] }>;
        descriptors: Readonly<Record<string, Readonly<{ render: () => React.ReactNode }>>>;
    }>) => <>{props.descriptors[props.state.routes[props.state.index]!.key]!.render()}</>,
}));
vi.mock('@/utils/system/runtimeFetch', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/system/runtimeFetch')>(),
    runtimeFetch: async () => new Response('', { status: 503 }),
    runtimeFetchManualResponse: async (_input: unknown, _init: unknown, onIssued?: () => void) => {
        onIssued?.();
        return new Response('', { status: 503 });
    },
}));

const { ExpoRoot, Stack } = await import('expo-router');
const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
const { renderRootLayoutRedirectGate } = await import('./RootLayoutRedirectGate');
await initializeAuthRouteRuntimeForTests();
let locks: ReturnType<typeof installWebLockManagerMock>;
beforeEach(() => { locks = installWebLockManagerMock(); });
afterEach(() => { locks.restore(); });

it('settles a signed-out first machine deep link through the registered Home navigator without mounting protected content', async () => {
    const protectedMount = vi.fn();
    function Machine() { protectedMount(); return React.createElement('ProtectedMachine'); }
    const context = getMockContext({
        _layout: () => <Stack screenOptions={{ headerShown: false }} />,
        '(app)/_layout': () => <Stack layout={renderRootLayoutRedirectGate} screenOptions={{ headerShown: false }} />,
        '(app)/index': () => React.createElement('HomeSurface'),
        '(app)/machines/[id]/index': Machine,
    });
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
        <ExpoRoot context={context} location={new URL('http://localhost/machines/machine-a')} />
    </InjectedAuthProvider>);
    try {
        await vi.waitFor(() => expect(screen.findAllByType('HomeSurface' as never)).toHaveLength(1));
        expect(protectedMount).not.toHaveBeenCalled();
    } finally { await screen.unmount(); }
});

import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

const preloadSpy = vi.fn(async () => undefined);
vi.mock('@/components/markdown/enriched/preloadEnrichedMarkdownRuntime', () => ({
    preloadEnrichedMarkdownRuntime: () => preloadSpy(),
}));

const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { UniversalSearchRuntimeProvider } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');
const { SessionsList } = await import('./SessionsList');

const INACTIVE_SURFACE = { visible: false, dataActive: false, interactive: false } as const;
const NOOP_SEARCH_RUNTIME = { open: () => {}, buildCommands: () => [] };

function SessionsListTestTree(): React.ReactElement {
    return (
        <InjectedAuthProvider credentials={null}>
            <UniversalSearchRuntimeProvider value={NOOP_SEARCH_RUNTIME}>
                <SessionsList surfaceOwnership={INACTIVE_SURFACE} />
            </UniversalSearchRuntimeProvider>
        </InjectedAuthProvider>
    );
}

describe('B1: SessionsList gates preloadEnrichedMarkdownRuntime on whenLaunchUsable', () => {
    afterEach(() => {
        preloadSpy.mockClear();
        standardCleanup();
    });

    it('holds preloadEnrichedMarkdownRuntime while LaunchCurtain is up, cancels unmounted listeners, fires once when usable, and fires immediately thereafter', async () => {
        const curtain = startTestLaunchCurtain();
        try {
            const unmountedEarly = await renderScreen(<SessionsListTestTree />);
            await flushHookEffects({ cycles: 2 });
            expect(preloadSpy).toHaveBeenCalledTimes(0);
            await unmountedEarly.unmount();

            const screen = await renderScreen(<SessionsListTestTree />);
            await flushHookEffects({ cycles: 2 });
            expect(preloadSpy).toHaveBeenCalledTimes(0);

            await act(async () => {
                curtain.releaseShell();
            });
            await curtain.paint();
            await flushHookEffects({ cycles: 2 });
            expect(preloadSpy).toHaveBeenCalledTimes(1);
            await screen.unmount();

            curtain.finish();
            preloadSpy.mockClear();
            const postUsableScreen = await renderScreen(<SessionsListTestTree />);
            await flushHookEffects({ cycles: 2 });
            expect(preloadSpy).toHaveBeenCalledTimes(1);
            await postUsableScreen.unmount();
        } finally {
            curtain.dispose();
        }
    });
});

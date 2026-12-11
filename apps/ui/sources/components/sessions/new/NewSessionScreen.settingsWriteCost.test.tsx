import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';

const boundary = vi.hoisted(() => ({
    width: 1440,
    pathname: '/',
    params: {} as Record<string, string>,
    push: vi.fn(),
    replace: vi.fn(),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        useWindowDimensions: () => ({ width: boundary.width, height: 900, scale: 1, fontScale: 1 }),
    });
});
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock({ settleTimingCallbacks: true }),
);
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        router: { push: boundary.push, replace: boundary.replace },
        pathname: () => boundary.pathname,
        params: () => boundary.params,
    }).module,
);
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
vi.mock('@react-native-masked-view/masked-view', () => ({ default: 'MaskedView' }));
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => false }));
vi.mock('expo-blur', () => ({ BlurView: 'BlurView' }));

const account = createProviderSettingsAccountHarness();
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();

const { NewSessionScreen } = await import('./NewSessionScreen');
const { NewSessionEmbeddedHostProvider } = await import('./navigation/newSessionHost');
const { useNewSessionEmbeddedHostState } = await import('./navigation/useNewSessionEmbeddedHostState');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { ComposerBannerCollapseProvider } = await import('@/components/sessions/composerBanners/ComposerBannerCollapseProvider');
const { getStorage } = await import('@/sync/domains/state/storage');
const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
const { HeaderHeightContext } = await import('expo-router/build/react-navigation/elements/index');

function EmbeddedHomeComposer(props: Readonly<{ presented: boolean }>) {
    const { host } = useNewSessionEmbeddedHostState();
    return (
        <NavigationContext.Provider value={createNavigationPropMock()}>
            <HeaderHeightContext.Provider value={0}>
                <PluginSurfaceFocusEligibilityProvider active={props.presented} presentationActive={props.presented}>
                    <NewSessionEmbeddedHostProvider host={host}>
                        <ComposerBannerCollapseProvider>
                            <NewSessionScreen presentation="embedded" />
                        </ComposerBannerCollapseProvider>
                    </NewSessionEmbeddedHostProvider>
                </PluginSurfaceFocusEligibilityProvider>
            </HeaderHeightContext.Provider>
        </NavigationContext.Provider>
    );
}

describe('NewSessionScreen settings-write cost', () => {
    beforeAll(async () => {
        await import('./NewSessionScreen');
    });

    afterEach(async () => {
        standardCleanup();
        await account.reset();
        boundary.pathname = '/';
        boundary.params = {};
    });

    it('commits nothing for an unrelated Account settings write and once for a terminal key the screen reads', async () => {
        await account.restore({ settings: { glassPreset: 'solid' } });
        const counter = createCommittedFiberRenderCounter();
        let root: ReturnType<typeof readTestRendererRoot> | undefined;
        const screen = await renderScreen(
            <React.Profiler id="settings-write-cost" onRender={() => { if (root) counter.onCommitRoot(root()); }}>
                <EmbeddedHomeComposer presented />
            </React.Profiler>,
        );
        root = readTestRendererRoot(screen.tree.root);
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.tree.root.findAllByProps({ testID: 'new-session-composer-input' }).length).toBeGreaterThan(0);
        }, { timeout: 10_000 });
        // Let mount-time publications settle before measuring a write.
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });

        const write = async (patch: Record<string, unknown>) => {
            await act(async () => {
                const state = getStorage().getState();
                state.applySettings({ ...state.settings, ...patch } as typeof state.settings, (state.settingsVersion ?? 0) + 1);
            });
            await act(async () => {});
        };
        const measure = async (patch: Record<string, unknown>) => {
            counter.start();
            await write(patch);
            const read = counter.read();
            counter.stop();
            return read.commits;
        };

        expect(await measure({ hideInactiveSessions: !getStorage().getState().settings.hideInactiveSessions })).toBe(0);
        expect(await measure({ sessionTerminalHost: 'zellij' })).toBe(1);
        await act(async () => screen.unmount());
    });
});

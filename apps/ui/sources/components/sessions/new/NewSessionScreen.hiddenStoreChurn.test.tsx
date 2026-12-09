import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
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
const { NewSessionSimplePanel } = await import('./components/NewSessionSimplePanel');
const { NewSessionEmbeddedHostProvider } = await import('./navigation/newSessionHost');
const { useNewSessionEmbeddedHostState } = await import('./navigation/useNewSessionEmbeddedHostState');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { ComposerBannerCollapseProvider } = await import('@/components/sessions/composerBanners/ComposerBannerCollapseProvider');
const { getStorage } = await import('@/sync/domains/state/storage');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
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

describe('NewSessionScreen hidden store-churn suppression', () => {
    beforeAll(async () => {
        await import('./NewSessionScreen');
    });

    afterEach(async () => {
        standardCleanup();
        await account.reset();
        boundary.pathname = '/';
        boundary.params = {};
    });

    it('renders NewSessionScreenInner / NewSessionSimplePanel 0 times on store updates while hidden behind another route and preserves draft text on return', async () => {
        await account.restore({ settings: { glassPreset: 'solid' } });
        const counter = createCommittedFiberRenderCounter();
        let root: ReturnType<typeof readTestRendererRoot> | undefined;
        let presented = true;
        const measured = () => (
            <React.Profiler id="hidden-new-session" onRender={() => { if (root) counter.onCommitRoot(root()); }}>
                <EmbeddedHomeComposer presented={presented} />
            </React.Profiler>
        );
        const screen = await renderScreen(measured());
        root = readTestRendererRoot(screen.tree.root);

        const findInput = () => screen.tree.root
            .findAllByProps({ testID: 'new-session-composer-input' })
            .find((node) => typeof node.props.onChangeText === 'function' && typeof node.props.value === 'string');

        await vi.waitFor(async () => {
            await act(async () => {});
            expect(findInput()).toBeDefined();
        }, { timeout: 10_000 });

        const firstInput = findInput();
        await act(async () => firstInput!.props.onChangeText('Draft kept across /machines'));
        expect(findInput()?.props.value).toBe('Draft kept across /machines');

        // Navigate away to /machines — Home tab is retained behind the active destination (presented = false).
        presented = false;
        boundary.pathname = '/machines';
        await screen.update(measured());
        await act(async () => {});

        // Start counting renders while hidden and simulate heavy store churn on /machines, /reviews, /discussions.
        counter.start();
        const serverId = getActiveServerSnapshot().serverId;
        for (let i = 0; i < 6; i += 1) {
            await act(async () => {
                const state = getStorage().getState();
                state.applySessions([
                    createSessionFixture({
                        id: `churn-session-${i}`,
                        serverId,
                        active: true,
                        updatedAt: 1_700_000_000_000 + i * 1_000,
                    }),
                ]);
                state.applyMachines([{
                    id: `machine-churn-${i}`,
                    seq: i + 1,
                    createdAt: 1_700_000_000_000,
                    updatedAt: 1_700_000_000_000 + i * 1_000,
                    active: true,
                    activeAt: 1_700_000_000_000 + i * 1_000,
                    metadata: { host: `host-${i}`, platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/tmp', homeDir: '/tmp' },
                    metadataVersion: 1,
                    daemonState: null,
                    daemonStateVersion: 0,
                } as never]);
            });
        }
        const hiddenCounts = counter.read();
        counter.stop();

        expect(hiddenCounts.renders.get('NewSessionScreenInner') ?? 0).toBe(0);
        expect(hiddenCounts.rendersFor(NewSessionSimplePanel)).toBe(0);

        // Return to Home — draft text and host input instance MUST be preserved immediately!
        presented = true;
        boundary.pathname = '/';
        await screen.update(measured());
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(findInput()?.props.value).toBe('Draft kept across /machines');
        }, { timeout: 10_000 });
        expect(findInput()).toBe(firstInput);

        await act(async () => screen.unmount());
    });
});

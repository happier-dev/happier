// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import {
    useHostedFrameLifecycle,
    type HostedFrameRetirementReason,
} from '@/components/ui/surfaces/framed/useHostedFrameLifecycle';

// React Native is the platform boundary; ReactDOM must receive the real web
// adapter so the retained scene's styles and Suspense layout cleanup are real.
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('@react-navigation/native', async () => await vi.importActual('@react-navigation/native'));

// The SDK's native-screens view is the boundary. Keep the actual tab router,
// descriptors and the product's externally hosted Chat scene below it.
vi.mock('@react-navigation/bottom-tabs', async () => ({
    BottomTabView: (props: Readonly<{
        state: Readonly<{ index: number; routes: readonly Readonly<{ key: string }>[] }>;
        descriptors: Readonly<Record<string, Readonly<{ render: () => React.ReactNode }>>>;
    }>) => {
        const focusedKey = props.state.routes[props.state.index]!.key;
        const [visited, setVisited] = React.useState<readonly string[]>([focusedKey]);
        if (!visited.includes(focusedKey)) setVisited([...visited, focusedKey]);
        return <>{props.state.routes
            .filter(route => visited.includes(route.key) || route.key === focusedKey)
            .map(route => <div key={route.key} hidden={route.key !== focusedKey}>
                {props.descriptors[route.key]!.render()}
            </div>)}</>;
    },
}));

const { BaseNavigationContainer, createNavigationContainerRef } = await import('@react-navigation/native');
const { createSessionCockpitTabNavigator, SESSION_COCKPIT_TAB_SCREEN_OPTIONS } = await import('./sessionCockpitTabs');
const { FloatingChromeClearanceReservedContext } = await import('@/components/ui/layout/useFloatingChromeClearance');
const Tabs = createSessionCockpitTabNavigator();

function FilePage() {
    return <button type="button" data-bottom-cleared={React.useContext(FloatingChromeClearanceReservedContext)}>B6</button>;
}

function RaisedFrame(props: React.PropsWithChildren<Readonly<{ raised: boolean }>>) {
    return <div>{props.children}</div>;
}

function HostedFrameAttempt(props: Readonly<{ onRetire: (reason: HostedFrameRetirementReason) => void }>) {
    // This is the real lifecycle used by PluginHostedWebPane. The test stops
    // at its retirement output; it does not simulate a guest or claim playback.
    const lifecycle = useHostedFrameLifecycle({ lifetimeKey: 'recording-document', onRetireAttempt: props.onRetire });
    React.useEffect(() => {
        lifecycle.markLoaded();
        lifecycle.markReady();
    }, [lifecycle.markLoaded, lifecycle.markReady]);
    return <output data-testid="hosted-frame-attempt">{lifecycle.ready ? 'ready' : 'loading'}</output>;
}

describe('hosted frame lifetime in the real cockpit navigator', () => {
    it('seats the same draft under the file through selection, Back and reopening', async () => {
        const navigation = createNavigationContainerRef<{ chat: undefined; tabs: undefined }>();
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        function Frame(props: React.PropsWithChildren<{ raised: boolean; docked: boolean; onDockedHeightChange?: (height: number) => void }>) {
            React.useEffect(() => { props.onDockedHeightChange?.(props.docked ? 330 : 0); }, [props.docked, props.onDockedHeightChange]);
            return <div data-docked={props.docked}>{props.children}</div>;
        }
        try {
            await React.act(async () => root.render(<BaseNavigationContainer ref={navigation}>
                <Tabs.Navigator initialRouteName="chat"
                    screenOptions={SESSION_COCKPIT_TAB_SCREEN_OPTIONS}
                    tabBar={() => null}
                    raisedScene={{ routeName: 'chat', raised: false, dockedUnder: 'tabs', Frame }}>
                    <Tabs.Screen name="chat">{() => <input aria-label="Message" />}</Tabs.Screen>
                    <Tabs.Screen name="tabs">{() => <FilePage />}</Tabs.Screen>
                </Tabs.Navigator>
            </BaseNavigationContainer>));
            const draft = container.querySelector('input')!;
            draft.value = 'Update Porcelain';
            await React.act(async () => { navigation.navigate('tabs'); });
            expect(draft.closest('[data-docked="true"]')).not.toBeNull();
            // The file ends above the composer, which stands on the tab bar: its page leaves no second gap for that bar.
            expect(container.querySelector('button')!.dataset.bottomCleared).toBe('true');
            container.querySelector('button')!.focus();
            expect(document.activeElement?.textContent).toBe('B6');
            await React.act(async () => { navigation.goBack(); });
            expect(navigation.getCurrentRoute()?.name).toBe('chat');
            await React.act(async () => { navigation.navigate('tabs'); });
            expect(container.querySelector('input')).toBe(draft);
            expect(draft.value).toBe('Update Porcelain');
        } finally {
            await React.act(async () => root.unmount());
            container.remove();
        }
    });
    it('keeps the visited frame live through Chat → Tabs → Chat under the Session scene policy', async () => {
        const navigation = createNavigationContainerRef<{ chat: undefined; tabs: undefined }>();
        const retirements: HostedFrameRetirementReason[] = [];
        const onRetire = (reason: HostedFrameRetirementReason) => { retirements.push(reason); };
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        try {
            await React.act(async () => {
                root.render(<BaseNavigationContainer ref={navigation}>
                    <Tabs.Navigator initialRouteName="chat"
                        screenOptions={SESSION_COCKPIT_TAB_SCREEN_OPTIONS}
                        tabBar={() => null}
                        raisedScene={{ routeName: 'chat', raised: false, Frame: RaisedFrame }}>
                        <Tabs.Screen name="chat">{() => <HostedFrameAttempt onRetire={onRetire} />}</Tabs.Screen>
                        <Tabs.Screen name="tabs">{() => <div data-testid="file-scene" />}</Tabs.Screen>
                    </Tabs.Navigator>
                </BaseNavigationContainer>);
            });
            expect(navigation.getCurrentRoute()?.name).toBe('chat');
            expect(container.querySelector('[data-testid="hosted-frame-attempt"]')?.textContent).toBe('ready');
            expect(retirements).toEqual([]);

            await React.act(async () => { navigation.navigate('tabs'); });
            expect(navigation.getCurrentRoute()?.name).toBe('tabs');
            expect(container.querySelector('[data-testid="file-scene"]')).not.toBeNull();
            await React.act(async () => { navigation.navigate('chat'); });
            expect(navigation.getCurrentRoute()?.name).toBe('chat');
            expect(container.querySelector('[data-testid="hosted-frame-attempt"]')?.textContent).toBe('ready');
            // Navigation retains this document. Only actual replacement or
            // unmount may publish terminal retirement to its bridge owner.
            expect(retirements).toEqual([]);
        } finally {
            await React.act(async () => { root.unmount(); });
            container.remove();
        }
        expect(retirements).toEqual(['unmount']);
    });
});

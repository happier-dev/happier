import * as React from 'react';
import { Animated, PanResponder } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';

const counters = vi.hoisted(() => ({
    platformOS: 'ios' as 'ios' | 'android' | 'web',
    panCreations: 0,
    pinchCreations: 0,
    animatedStyleCalls: 0,
    animatedStyleMissingDeps: 0,
    derivedValueCalls: 0,
    derivedValueMissingDeps: 0,
    lastAnimatedStyles: [] as Array<() => Record<string, unknown>>,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            get OS() {
                return counters.platformOS;
            },
            select: <T,>(options: Partial<Record<'ios' | 'android' | 'web' | 'native' | 'default', T>>) =>
                options[counters.platformOS] ?? options.default ?? options.web,
        },
        useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    });
});

vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key: string) => key }));

vi.mock('react-native-safe-area-context', async () => {
    const R = await import('react');
    const insets = { top: 44, bottom: 34, left: 0, right: 0 };
    return {
        SafeAreaInsetsContext: R.createContext(insets),
        useSafeAreaInsets: () => insets,
    };
});

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const R = await import('react');
    return {
        NavigationContext: R.createContext(undefined),
        useTheme: () => ({ colors: { background: '#ffffff' } }),
    };
});

vi.mock('@react-native-masked-view/masked-view', () => ({
    default: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
        React.createElement('MaskedView', props, children),
}));

vi.mock('react-native-gesture-handler', async () => {
    const base = (await import('@/dev/testkit/mocks/gestureHandler')).createGestureHandlerMock();
    return {
        ...base,
        Gesture: {
            ...base.Gesture,
            Pan: () => {
                counters.panCreations += 1;
                return base.Gesture.Pan();
            },
            Pinch: () => {
                counters.pinchCreations += 1;
                const pinchFactory = (base.Gesture as Record<string, (() => unknown) | undefined>).Pinch;
                return typeof pinchFactory === 'function' ? pinchFactory() : base.Gesture.Pan();
            },
        },
    };
});

vi.mock('react-native-reanimated', async () => {
    const base = (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock();
    return {
        ...base,
        useAnimatedStyle: <T extends Record<string, unknown>>(updater: () => T, deps?: readonly unknown[]) => {
            counters.animatedStyleCalls += 1;
            if (deps === undefined) counters.animatedStyleMissingDeps += 1;
            counters.lastAnimatedStyles.push(updater);
            return updater();
        },
        useDerivedValue: <T,>(updater: () => T, deps?: readonly unknown[]) => {
            counters.derivedValueCalls += 1;
            if (deps === undefined) counters.derivedValueMissingDeps += 1;
            return { value: updater() };
        },
    };
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        localSettings: { filesImageBackgroundByKind: {} },
    });
});

vi.mock('@/components/atmosphere/renderBackdrop.native', () => ({
    renderNativeOrderedMask: vi.fn(async () => 'data:image/png;base64,AA=='),
}));

vi.mock('@/components/voice/presence/VoiceMarkCanvas', () => ({
    VoiceMarkCanvas: () => React.createElement('VoiceMarkCanvas'),
}));

vi.mock('@/components/ui/media/useFilePreviewSource', () => ({
    useFilePreviewSource: () => ({ status: 'loaded', uri: 'file:///preview.png' }),
}));

vi.mock('@/components/ui/media/MediaPicture', () => ({
    MediaPicture: () => React.createElement('MediaPicture'),
}));

vi.mock('@/components/ui/overlays/OverlayScrim', () => ({
    OverlayScrim: () => React.createElement('OverlayScrim'),
}));

vi.mock('@/components/ui/lists/virtualized/VirtualizedList', () => ({
    VirtualizedList: () => React.createElement('VirtualizedList'),
}));

import { useSheetDrag } from './sheetDragDismiss';
import {
    SessionCockpitChromeRegistryProvider,
    useSessionCockpitBottomChromeHeightSetter,
} from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { PhoneAskSheetFrame } from '@/components/sessions/composer/phoneAsk/PhoneAskSheetFrame';
import { StorySheetFrame } from '@/components/ui/storyDeck/StorySheetFrame';
import { KeepStack } from '@/components/sessions/keepOrLetGo/KeepStack';
import { ImageWell } from '@/components/ui/media/ImageWell';
import { VoiceMarkArt } from '@/components/voice/presence/VoiceMark';
import { AppRailBadge } from '@/components/navigation/shell/appRail/AppRailBadge';
import { ScrimBand } from '@/components/ui/overlays/ScrimBand';
import { AtmosphereDissolve } from '@/components/atmosphere/AtmosphereDissolve.native';
import { ScmTimelineGutter } from '@/components/workspaces/scm/history/ScmTimelineGutter';

function resetCounters() {
    counters.platformOS = 'ios';
    counters.panCreations = 0;
    counters.pinchCreations = 0;
    counters.animatedStyleCalls = 0;
    counters.animatedStyleMissingDeps = 0;
    counters.derivedValueCalls = 0;
    counters.derivedValueMissingDeps = 0;
    counters.lastAnimatedStyles = [];
}

describe('mobile freeze & rerender pass 13 cost contracts', () => {
    beforeEach(() => {
        resetCounters();
    });

    afterEach(() => {
        standardCleanup();
    });

    it('keeps PanResponder identity stable across inline onDismiss rerenders and uses native driver on iOS settle', async () => {
        const createSpy = vi.spyOn(PanResponder, 'create');
        const timingSpy = vi.spyOn(Animated, 'timing');

        const seenHandlers = new Set<unknown>();
        let latestDismiss = vi.fn();
        const hook = await renderHook(
            (props: { onDismiss: (() => void) | null }) => useSheetDrag(props.onDismiss),
            { initialProps: { onDismiss: latestDismiss } },
        );
        seenHandlers.add(hook.getCurrent().panHandlers);

        for (let i = 0; i < 4; i += 1) {
            latestDismiss = vi.fn();
            await hook.rerender({ onDismiss: latestDismiss });
            seenHandlers.add(hook.getCurrent().panHandlers);
        }

        expect(createSpy).toHaveBeenCalledTimes(1);
        expect(seenHandlers.size).toBe(1);

        // Settle below threshold uses useNativeDriver: true on iOS
        const responderConfig = createSpy.mock.calls[0]![0];
        hook.getCurrent().onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } } as never);
        const gesture = {
            stateID: 1, moveX: 0, moveY: 0, x0: 0, y0: 0,
            dx: 0, dy: 40, vx: 0, vy: 0.05, numberActiveTouches: 1, _accountsForMovesUpTo: 0,
        };
        await act(async () => {
            responderConfig.onPanResponderRelease?.({} as never, gesture);
        });
        expect((timingSpy.mock.calls.at(-1)?.[1] as Record<string, unknown> | undefined)?.useNativeDriver).toBe(true);

        // Release past dismiss threshold invokes the LATEST onDismiss ref
        await act(async () => {
            responderConfig.onPanResponderRelease?.({} as never, { ...gesture, dy: 260 });
        });
        expect(latestDismiss).toHaveBeenCalledTimes(1);

        await hook.unmount();
        createSpy.mockRestore();
        timingSpy.mockRestore();
    });

    it('does not rerender PhoneAskSheetFrame on bottom-chrome changes while closed, and updates worklet while raised', async () => {
        let setBottomHeight: ((h: number) => void) | null = null;
        function ChromeDriver() {
            setBottomHeight = useSessionCockpitBottomChromeHeightSetter();
            return null;
        }

        const screen = await renderScreen(
            <SessionCockpitChromeRegistryProvider>
                <ChromeDriver />
                <PhoneAskSheetFrame raised={false}>
                    {React.createElement('ChatScene')}
                </PhoneAskSheetFrame>
            </SessionCockpitChromeRegistryProvider>,
        );

        const callsAfterMount = counters.animatedStyleCalls;
        for (const h of [56, 64, 0, 56, 72]) {
            await act(async () => {
                setBottomHeight?.(h);
            });
        }
        expect(counters.animatedStyleCalls).toBe(callsAfterMount);

        // Raise the sheet and change bottom chrome height — UI-thread worklet reads the updated reservation without recreating worklet.
        await screen.update(
            <SessionCockpitChromeRegistryProvider>
                <ChromeDriver />
                <PhoneAskSheetFrame raised={true}>
                    {React.createElement('ChatScene')}
                </PhoneAskSheetFrame>
            </SessionCockpitChromeRegistryProvider>,
        );
        const callsAfterRaise = counters.animatedStyleCalls;
        await act(async () => {
            setBottomHeight?.(88);
        });
        expect(counters.animatedStyleCalls).toBe(callsAfterRaise);
        const lastUpdater = counters.lastAnimatedStyles.at(-1)!;
        expect(lastUpdater().height).toBe(88);
    });

    it('keeps Gesture.Pan stable and passes explicit useAnimatedStyle deps in StorySheetFrame', async () => {
        const screen = await renderScreen(
            <StorySheetFrame testID="story-sheet" onDismiss={() => {}}>
                {React.createElement('Body')}
            </StorySheetFrame>,
        );
        for (let i = 0; i < 4; i += 1) {
            await screen.update(
                <StorySheetFrame testID="story-sheet" onDismiss={() => {}}>
                    {React.createElement('Body')}
                </StorySheetFrame>,
            );
        }
        expect(counters.panCreations).toBe(1);
        expect(counters.animatedStyleMissingDeps).toBe(0);
    });

    it('keeps Gesture.Pan stable and passes explicit useAnimatedStyle deps in KeepStack', async () => {
        const items = [{ id: 'item-1', title: 'Item 1', meta: 'Meta' }];
        const screen = await renderScreen(
            <KeepStack items={items} onKeep={() => Promise.resolve({ ok: true })} onComplete={() => {}} />,
        );
        for (let i = 0; i < 4; i += 1) {
            await screen.update(
                <KeepStack items={items} onKeep={() => Promise.resolve({ ok: true })} onComplete={() => {}} />,
            );
        }
        expect(counters.panCreations).toBe(1);
        expect(counters.animatedStyleMissingDeps).toBe(0);
    });

    it('keeps Gesture.Pinch stable across inline onOpenStage rerenders in ImageWell', async () => {
        const source = { enabled: true, kind: 'uri' as const, uri: 'file:///preview.png' };
        const screen = await renderScreen(
            <ImageWell
                kind="raster"
                title="Preview"
                source={source as never}
                alphaCapable={false}
                layout="inline"
                onOpenStage={() => {}}
            />,
        );
        for (let i = 0; i < 4; i += 1) {
            await screen.update(
                <ImageWell
                    kind="raster"
                    title="Preview"
                    source={source as never}
                    alphaCapable={false}
                    layout="inline"
                    onOpenStage={() => {}}
                />,
            );
        }
        expect(counters.pinchCreations).toBe(1);
    });

    it('passes explicit Reanimated worklet deps across VoiceMark, AppRailBadge, ScrimBand, AtmosphereDissolve.native, and ScmTimelineGutter', async () => {
        const sharedProgress = { value: 1 } as never;
        await renderScreen(
            <>
                <VoiceMarkArt pose="mic" size={24} />
                <AppRailBadge signal={{ kind: 'count', value: 3, tone: 'attention' }} />
                <ScrimBand
                    shown
                    rampHeight={48}
                    progress={sharedProgress}
                    axes="edge"
                    strength="soft"
                    picture={null}
                    reach={{ right: 0, bottom: 0 }}
                />
                <AtmosphereDissolve visible height={200} leave="fade" reducedMotion={false}>
                    {React.createElement('AtmosphereChild')}
                </AtmosphereDissolve>
                <ScmTimelineGutter when="10:44" pointTopPx={8} tone="landed" />
            </>,
        );

        expect(counters.animatedStyleCalls).toBeGreaterThanOrEqual(5);
        expect(counters.animatedStyleMissingDeps).toBe(0);
        expect(counters.derivedValueCalls).toBeGreaterThanOrEqual(1);
        expect(counters.derivedValueMissingDeps).toBe(0);
    });
});

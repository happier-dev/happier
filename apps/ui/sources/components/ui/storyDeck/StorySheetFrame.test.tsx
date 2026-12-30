import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { Pressable, Text } from 'react-native';

const runtime = vi.hoisted(() => ({
    bottomInset: 0,
    height: 740,
    platform: 'web' as 'web' | 'ios' | 'android',
    width: 390,
}));

const gestureState = vi.hoisted(() => ({
    enabledCalls: [] as boolean[],
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            get OS() {
                return runtime.platform;
            },
            select: <T,>(options: Partial<Record<'web' | 'ios' | 'android' | 'native' | 'default', T>>) => {
                return options[runtime.platform] ?? options.default;
            },
        },
        useWindowDimensions: () => ({
            fontScale: 1,
            height: runtime.height,
            scale: 1,
            width: runtime.width,
        }),
    });
});

vi.mock('react-native-safe-area-context', async () => ({
    ...(await (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock()),
    useSafeAreaInsets: () => ({ bottom: runtime.bottomInset, left: 0, right: 0, top: 0 }),
}));

vi.mock('expo-blur', () => ({
    BlurView: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
        React.createElement('BlurView', props, children),
}));

const createPanGesture = () => {
    const chain = {
        activeOffsetY: () => chain,
        enabled: (value: boolean) => {
            gestureState.enabledCalls.push(value);
            return chain;
        },
        failOffsetX: () => chain,
        onEnd: () => chain,
        onUpdate: () => chain,
    };
    return chain;
};

vi.mock('react-native-gesture-handler', () => ({
    Gesture: {
        Pan: createPanGesture,
    },
    GestureDetector: ({ children }: React.PropsWithChildren) => React.createElement(React.Fragment, null, children),
}));

vi.mock('react-native-reanimated', () => ({
    default: {
        View: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
            React.createElement('AnimatedView', props, children),
    },
    Easing: {
        bezier: () => 'bezier',
        out: () => 'out',
    },
    runOnJS: <T extends (...args: never[]) => unknown>(callback: T) => callback,
    useAnimatedStyle: (callback: () => Record<string, unknown>) => callback(),
    useSharedValue: <T,>(value: T) => ({ value }),
    withSpring: <T,>(value: T) => value,
    withTiming: <T,>(value: T, _config?: unknown, callback?: (finished?: boolean) => void) => {
        callback?.(true);
        return value;
    },
}));

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.map(flattenStyle));
    }
    if (style && typeof style === 'object') {
        return style as Record<string, unknown>;
    }
    return {};
}

describe('StorySheetFrame', () => {
    beforeEach(() => {
        gestureState.enabledCalls = [];
        runtime.bottomInset = 0;
    });

    it('uses drawer chrome on phone-width web screens', async () => {
        runtime.platform = 'web';
        runtime.width = 390;
        runtime.height = 740;
        const { StorySheetFrame } = await import('./StorySheetFrame');

        const screen = await renderScreen(
            <StorySheetFrame testID="story-sheet" onDismiss={() => {}}>
                <></>
            </StorySheetFrame>
        );

        expect(screen.findByTestId('story-sheet')?.props.style).toEqual(
            expect.arrayContaining([expect.objectContaining({ height: 740, width: 390 })]),
        );
        expect(gestureState.enabledCalls).toContain(true);
    });

    it('retains the active child step across both sides of the phone breakpoint', async () => {
        runtime.platform = 'web';
        runtime.width = 480;
        const { StorySheetFrame } = await import('./StorySheetFrame');

        function Steps() {
            const [step, setStep] = React.useState(1);
            return (
                <Pressable testID="story-next" onPress={() => setStep(step + 1)}>
                    <Text>{step}</Text>
                </Pressable>
            );
        }
        const render = () => <StorySheetFrame onDismiss={() => {}}><Steps /></StorySheetFrame>;
        const screen = await renderScreen(render());
        await screen.pressByTestIdAsync('story-next');
        await screen.pressByTestIdAsync('story-next');
        expect(screen.getTextContent()).toContain('3');

        runtime.width = 481;
        await screen.update(render());
        expect(screen.getTextContent()).toContain('3');
        runtime.width = 480;
        await screen.update(render());
        expect(screen.getTextContent()).toContain('3');
    });

    it('keeps centered chrome on wide web screens', async () => {
        runtime.platform = 'web';
        runtime.width = 900;
        runtime.height = 740;
        const { StorySheetFrame } = await import('./StorySheetFrame');

        const screen = await renderScreen(
            <StorySheetFrame testID="story-sheet" onDismiss={() => {}}>
                <></>
            </StorySheetFrame>
        );

        expect(gestureState.enabledCalls).toContain(false);
    });

    it('renders an optional quiet action in the sheet top-right corner', async () => {
        runtime.platform = 'web';
        runtime.width = 900;
        const { StorySheetFrame } = await import('./StorySheetFrame');

        const screen = await renderScreen(
            <StorySheetFrame
                testID="story-sheet"
                topRightAction={<React.Fragment><span>Skip</span></React.Fragment>}
            >
                <></>
            </StorySheetFrame>,
        );

        expect(screen.findByTestId('story-sheet-top-right-action')).toBeTruthy();
        expect(screen.getTextContent()).toContain('Skip');
    });

    it('does not duplicate centered modal motion owned by BaseModal', async () => {
        runtime.platform = 'web';
        runtime.width = 900;
        runtime.height = 740;
        const { StorySheetFrame } = await import('./StorySheetFrame');

        const screen = await renderScreen(
            <StorySheetFrame testID="story-sheet" onDismiss={() => {}}>
                <></>
            </StorySheetFrame>
        );

        const sheet = screen.findByType('AnimatedView' as never);
        const style = flattenStyle(sheet.props.style);
        expect(style.opacity).toBeUndefined();
        expect(style.transform).toBeUndefined();
    });

    it('gives native phone story decks a concrete bounded height', async () => {
        runtime.platform = 'android';
        runtime.width = 390;
        runtime.height = 740;
        const { StorySheetFrame } = await import('./StorySheetFrame');

        const screen = await renderScreen(
            <StorySheetFrame testID="story-sheet" onDismiss={() => {}}>
                <></>
            </StorySheetFrame>,
        );

        const sheet = screen.findByType('AnimatedView' as never);
        expect(flattenStyle(sheet.props.style)).toEqual(expect.objectContaining({
            height: 629,
            maxHeight: 629,
            width: 390,
        }));
    });

    it('fills a phone edge to edge and stands as one portrait card on a wide screen in the story format', async () => {
        runtime.platform = 'ios';
        runtime.width = 390;
        runtime.height = 844;
        runtime.bottomInset = 34;
        const { StorySheetFrame } = await import('./StorySheetFrame');

        const phone = await renderScreen(
            <StorySheetFrame testID="story-sheet" format="story" onDismiss={() => {}}><></></StorySheetFrame>,
        );
        const phoneStyle = flattenStyle(phone.findByType('AnimatedView' as never).props.style);
        expect(phoneStyle).toEqual(expect.objectContaining({ width: 390, height: 844 }));
        expect(phoneStyle.borderTopLeftRadius ?? 0).toBe(0);
        // The story paints under the home indicator and insets its own footer.
        expect(phoneStyle.paddingBottom ?? 0).toBe(0);
        expect(gestureState.enabledCalls).toContain(true);

        runtime.platform = 'web';
        runtime.width = 1440;
        runtime.height = 900;
        const desktop = await renderScreen(
            <StorySheetFrame testID="story-sheet" format="story" onDismiss={() => {}}><></></StorySheetFrame>,
        );
        const card = flattenStyle(desktop.findByType('AnimatedView' as never).props.style) as { width: number; height: number };
        expect(card.height).toBeLessThanOrEqual(900);
        expect(card.width / card.height).toBeCloseTo(9 / 16, 2);
    });

    it('uses a standard opaque surface without an inner blur layer', async () => {
        runtime.platform = 'ios';
        runtime.width = 390;
        runtime.height = 740;
        const { StorySheetFrame } = await import('./StorySheetFrame');

        const screen = await renderScreen(
            <StorySheetFrame testID="story-sheet" onDismiss={() => {}}>
                <></>
            </StorySheetFrame>
        );

        const sheet = screen.findByType('AnimatedView' as never);
        expect(flattenStyle(sheet.props.style).backgroundColor).not.toBe('transparent');
        expect(screen.tree.root.findAllByType('BlurView' as never)).toHaveLength(0);
    });

    it('reaches the bottom edge on a native phone and pads the home-indicator inset inside the sheet', async () => {
        runtime.platform = 'ios';
        runtime.width = 390;
        runtime.height = 740;
        runtime.bottomInset = 34;
        const { StorySheetFrame } = await import('./StorySheetFrame');

        const screen = await renderScreen(
            <StorySheetFrame testID="story-sheet" onDismiss={() => {}}>
                <></>
            </StorySheetFrame>,
        );

        // The sheet surface fills the inset; only its content sits above the home indicator.
        expect(flattenStyle(screen.findByTestId('story-sheet')?.props.style).paddingBottom ?? 0).toBe(0);
        expect(flattenStyle(screen.findByType('AnimatedView' as never).props.style).paddingBottom).toBe(34);
    });
});

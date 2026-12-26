import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invokeTestInstanceHandler, pressTestInstance, renderScreen } from '@/dev/testkit';
import { installTranscriptCommonModuleMocks } from './transcriptTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
// React Native's own dismissal stays observable: on a device the keyboard controller dismisses instead.
const keyboardDismissMock = vi.fn();
const nativeKeyboard = vi.hoisted(() => ({
    dismiss: vi.fn(async () => undefined),
    onEnd: undefined as ((event: { height: number; progress: number }) => void) | undefined,
}));
const landscape = { width: 2400 / 2.625, height: 1080 / 2.625, scale: 2.625, fontScale: 1 };

function flattenStyle(style: unknown): Record<string, unknown> {
    if (!style) return {};
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
    }
    if (typeof style === 'object') return style as Record<string, unknown>;
    return {};
}

function findRenderedByTestId(tree: renderer.ReactTestRenderer, testID: string) {
    const rendered = tree.root.findAllByProps({ testID }).find((node) => typeof node.type === 'string');
    if (!rendered) {
        throw new Error(`Expected rendered node with testID ${testID}`);
    }
    return rendered;
}

installTranscriptCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Keyboard: {
                addListener: () => ({ remove: () => {} }),
                dismiss: keyboardDismissMock,
            },
            Platform: {
                OS: 'android',
                select: (v: any) => v.android ?? v.native ?? v.default,
            },
            Dimensions: { get: () => landscape },
            useWindowDimensions: () => landscape,
            View: (props: any) => React.createElement('View', props, props.children),
            ScrollView: (props: any) => React.createElement('ScrollView', props, props.children),
        });
    },
});

vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/platform/responsive')>()),
    useHeaderHeight: () => 0,
}));

vi.mock('react-native-safe-area-context', async () => (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock());
vi.mock('expo-device', async (importOriginal) => {
    const actual = await importOriginal<typeof import('expo-device')>();
    return { ...actual, deviceType: actual.DeviceType.PHONE };
});

// Vitest resolves the extensionless import to web; exercise the Android entry here.
vi.mock('@/components/sessions/transcript/AgentContentView', () => import('./AgentContentView.native'));

vi.mock('react-native-keyboard-controller', () => ({
    KeyboardAvoidingView: (props: any) => React.createElement('KeyboardAvoidingView', props, props.children),
    useKeyboardHandler: (handlers: { onEnd: typeof nativeKeyboard.onEnd }) => {
        nativeKeyboard.onEnd = handlers.onEnd;
    },
    useReanimatedKeyboardAnimation: () => ({
        height: { value: 0 },
        progress: { value: 0 },
    }),
    KeyboardController: { dismiss: nativeKeyboard.dismiss },
}));

vi.mock('react-native-reanimated', async (importOriginal) => {
    const React = await import('react');
    return {
        ...(await importOriginal<typeof import('react-native-reanimated')>()),
        __esModule: true,
        default: {
            View: (props: any) => React.createElement('AnimatedView', props, props.children),
            ScrollView: (props: any) => React.createElement('AnimatedScrollView', props, props.children),
            createAnimatedComponent: (component: unknown) => component,
        },
        useAnimatedStyle: (fn: any) => fn(),
        useSharedValue: (initial: any) => ({ value: initial }),
        runOnJS: (fn: unknown) => fn,
    };
});

afterEach(() => {
    keyboardDismissMock.mockReset();
    nativeKeyboard.dismiss.mockClear();
});

describe('AgentContentView (android keyboard)', () => {
    it('withdraws the landscape Back button while the keyboard covers the transcript and restores it on dismissal', async () => {
        const { SessionViewLayout } = await import('../shell/view/SessionViewLayout');
        const onBackPress = vi.fn();
        const screen = await renderScreen(
            <SessionViewLayout content={null} input={null} placeholder={null}
                isLandscape deviceType="phone" onBackPress={onBackPress}
            />,
        );
        const findBack = () => screen.findHostByTestId('session-view-landscape-back-button');
        expect(findBack()).toBeTruthy();

        const onEnd = nativeKeyboard.onEnd;
        if (!onEnd) throw new Error('Expected the Android keyboard handler');
        act(() => onEnd({ height: 560 / 2.625, progress: 1 }));
        expect(findBack()).toBeFalsy();

        act(() => onEnd({ height: 0, progress: 0 }));
        const back = findBack();
        if (!back) throw new Error('Expected Back after closing the keyboard');
        pressTestInstance(back);
        expect(onBackPress).toHaveBeenCalledOnce();
        await screen.unmount();
    });

    it('keeps transcript content in normal flex layout while only the composer is lifted on Android', async () => {
        const { AgentContentView } = await import('./AgentContentView.native');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<AgentContentView
                    content={<React.Fragment>content</React.Fragment>}
                    input={<React.Fragment>input</React.Fragment>}
                    placeholder={<React.Fragment>placeholder</React.Fragment>}
                />)).tree;

        const keyboardHost = findRenderedByTestId(tree!, 'agent-content-keyboard-host');
        expect(flattenStyle(keyboardHost.props.style)).toMatchObject({
            flex: 1,
            minHeight: 0,
        });
        expect(flattenStyle(keyboardHost.props.style).backgroundColor).toBeTruthy();

        const contentRegion = findRenderedByTestId(tree!, 'agent-content-scroll-region');
        expect(flattenStyle(contentRegion.props.style)).toMatchObject({
            flex: 1,
            minHeight: 0,
            minWidth: 0,
        });
        expect(flattenStyle(contentRegion.props.style).position).not.toBe('absolute');

        const contentLayer = findRenderedByTestId(tree!, 'agent-content-layer');
        expect(flattenStyle(contentLayer.props.style)).toMatchObject({
            bottom: 0,
            left: 0,
            minWidth: 0,
            overflow: 'hidden',
            position: 'absolute',
            right: 0,
            top: 0,
        });

        const placeholderLayer = findRenderedByTestId(tree!, 'agent-content-placeholder-layer');
        expect(flattenStyle(placeholderLayer.props.style)).toMatchObject({
            bottom: 0,
            left: 0,
            minWidth: 0,
            position: 'absolute',
            right: 0,
            top: 0,
        });

        const inputFooter = findRenderedByTestId(tree!, 'agent-content-input-footer');
        expect(flattenStyle(inputFooter.props.style).backgroundColor).toBeTruthy();
        expect(flattenStyle(inputFooter.props.style)).toMatchObject({
            bottom: 0,
            left: 0,
            position: 'absolute',
            right: 0,
        });

        expect(tree!.findAllByType('KeyboardAvoidingView' as any)).toHaveLength(0);
        expect(tree!.findAllByType('AnimatedView' as any)).toHaveLength(1);
        expect(tree!.findAllByType('AnimatedScrollView' as any)).toHaveLength(0);
    });

    it('dismisses the keyboard when transcript content is tapped outside the composer', async () => {
        const { AgentContentView } = await import('./AgentContentView.native');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<AgentContentView
                    content={<React.Fragment>content</React.Fragment>}
                    input={<React.Fragment>input</React.Fragment>}
                    placeholder={<React.Fragment>placeholder</React.Fragment>}
                />)).tree;

        const contentContainer = tree!.root.findByProps({ testID: 'agent-content-scroll-region' });
        expect(contentContainer).toBeTruthy();

        invokeTestInstanceHandler(
            contentContainer!,
            'onTouchStart',
            { nativeEvent: { pageX: 16, pageY: 24 } },
            'agent-content-tap-start',
        );
        invokeTestInstanceHandler(
            contentContainer!,
            'onTouchEnd',
            { nativeEvent: { pageX: 16, pageY: 24 } },
            'agent-content-tap-end',
        );

        expect(nativeKeyboard.dismiss).toHaveBeenCalledTimes(1);
        expect(keyboardDismissMock).not.toHaveBeenCalled();
    });

    it('does not dismiss the keyboard when transcript content is scrolled', async () => {
        const { AgentContentView } = await import('./AgentContentView.native');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<AgentContentView
                    content={<React.Fragment>content</React.Fragment>}
                    input={<React.Fragment>input</React.Fragment>}
                    placeholder={<React.Fragment>placeholder</React.Fragment>}
                />)).tree;

        const contentContainer = tree!.root.findByProps({ testID: 'agent-content-scroll-region' });
        expect(contentContainer).toBeTruthy();

        invokeTestInstanceHandler(
            contentContainer!,
            'onTouchStart',
            { nativeEvent: { pageX: 16, pageY: 24 } },
            'agent-content-scroll-start',
        );
        invokeTestInstanceHandler(
            contentContainer!,
            'onTouchMove',
            { nativeEvent: { pageX: 16, pageY: 48 } },
            'agent-content-scroll-move',
        );
        invokeTestInstanceHandler(
            contentContainer!,
            'onTouchEnd',
            { nativeEvent: { pageX: 16, pageY: 48 } },
            'agent-content-scroll-end',
        );

        expect(nativeKeyboard.dismiss).not.toHaveBeenCalled();
        expect(keyboardDismissMock).not.toHaveBeenCalled();
    });
});

/** @vitest-environment jsdom */
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { Platform, View } from 'react-native';

import { renderScreen } from '@/dev/testkit';
import { reactNativeWebAppState } from '@/dev/testkit/mocks/reactNative';
import { VoiceHoldButton, VoiceHoldControl } from './VoiceHoldButton';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

async function holdMark(pointerType: 'mouse' | 'touch') {
    const held = { ready: Promise.resolve(true), release: vi.fn(async () => {}), cancel: vi.fn(async () => {}) };
    const mark = { setPointerCapture: vi.fn(), getBoundingClientRect: () => ({ left: 100, right: 130, top: 10, bottom: 40 }) };
    const screen = await renderScreen(
        <VoiceHoldControl testID="voice-hold" onPress={() => {}} beginHoldToTalk={() => held}>
            {press => <View testID="voice-hold-button" {...press} />}
        </VoiceHoldControl>,
    );
    const gesture = screen.findByTestId('voice-hold-gesture')!.props;
    const button = screen.findByTestId('voice-hold-button')!.props;
    const pointer = (clientX: number, clientY: number, pointerId = 7) => ({
        currentTarget: mark,
        nativeEvent: { pointerId, pointerType, isPrimary: pointerId === 7, clientX, clientY },
    });
    const start = () => act(async () => {
        gesture.onPointerDown(pointer(112, 22));
        button.onPressIn();
        button.onLongPress();
    });
    await start();
    return { screen, held, mark, gesture, pointer, start, moveTo: (clientX: number, clientY: number) =>
        act(async () => gesture.onPointerMove(pointer(clientX, clientY))) };
}

describe('VoiceHoldControl with a web pointer', () => {
    it('keeps the pointer once the hold has begun, and sends once when it is let go', async () => {
        const { screen, held, mark, gesture, moveTo, pointer } = await holdMark('mouse');
        expect(mark.setPointerCapture).toHaveBeenCalledExactlyOnceWith(7);
        await moveTo(112, 22);
        await act(async () => { gesture.onPointerUp(pointer(112, 22)); gesture.onPointerLeave(pointer(112, 22)); });
        expect(held.release).toHaveBeenCalledOnce();
        expect(held.cancel).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('cancels when the person moves away from the place that was pressed', async () => {
        const { screen, held, gesture, moveTo, pointer } = await holdMark('mouse');
        await moveTo(112, 80);
        await act(async () => gesture.onPointerUp(pointer(112, 80)));
        expect(held.cancel).toHaveBeenCalledOnce();
        expect(held.release).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('cancels a captured finger lifted outside and sends on a fresh hold released inside', async () => {
        const { screen, held, gesture, mark, start, moveTo, pointer } = await holdMark('touch');
        try {
            expect(mark.setPointerCapture).not.toHaveBeenCalled();
            await moveTo(112, 80);
            await act(async () => gesture.onPointerUp(pointer(112, 80)));
            expect(held.cancel).toHaveBeenCalledOnce();
            expect(held.release).not.toHaveBeenCalled();

            await start();
            await moveTo(112, 80);
            await act(async () => gesture.onPointerUp(pointer(112, 22)));
            expect(held.cancel).toHaveBeenCalledOnce();
            expect(held.release).toHaveBeenCalledOnce();
        } finally {
            await screen.unmount();
        }
    });

    it('leaves a held turn to the finger that started it', async () => {
        const { screen, held, gesture, start, pointer } = await holdMark('touch');
        try {
            await act(async () => {
                gesture.onPointerDown(pointer(112, 22, 8));
                gesture.onPointerUp(pointer(112, 22, 8));
                gesture.onTouchEnd?.({ nativeEvent: { changedTouches: [{ identifier: 8 }] } });
                gesture.onPointerLeave(pointer(112, 80, 8));
            });
            expect(held.release).not.toHaveBeenCalled();
            expect(held.cancel).not.toHaveBeenCalled();

            await act(async () => gesture.onPointerCancel(pointer(112, 22)));
            expect(held.cancel).toHaveBeenCalledOnce();
            expect(held.release).not.toHaveBeenCalled();

            await start();
            await act(async () => gesture.onPointerUp(pointer(112, 22)));
            expect(held.release).toHaveBeenCalledOnce();
        } finally {
            await screen.unmount();
        }
    });

    it('cancels an active hold when host focus drops and refuses hold while inactive without re-rendering', async () => {
        const held = { ready: Promise.resolve(true), release: vi.fn(async () => {}), cancel: vi.fn(async () => {}) };
        const beginHoldToTalk = vi.fn(() => held);
        let childRenders = 0;
        const screen = await renderScreen(
            <VoiceHoldControl testID="voice-hold" onPress={() => {}} beginHoldToTalk={beginHoldToTalk}>
                {press => {
                    childRenders += 1;
                    return <View testID="voice-hold-button" {...press} />;
                }}
            </VoiceHoldControl>,
        );
        try {
            const rendersAfterMount = childRenders;
            const button = screen.findByTestId('voice-hold-button')!.props;
            const gesture = screen.findByTestId('voice-hold-gesture')!.props;
            const pointer = (pointerId: number) => ({
                currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 20, bottom: 20 }) },
                nativeEvent: { pointerId, pointerType: 'touch', clientX: 10, clientY: 10 },
            });
            await act(async () => {
                gesture.onPointerDown(pointer(1));
                button.onPressIn();
                button.onLongPress();
            });
            expect(beginHoldToTalk).toHaveBeenCalledTimes(1);

            // Host background/focus loss cancels active hold with 0 re-renders.
            await act(async () => { reactNativeWebAppState.emit('background'); });
            expect(held.cancel).toHaveBeenCalledTimes(1);
            expect(childRenders).toBe(rendersAfterMount);

            // Starting a hold while inactive is refused with 0 re-renders.
            await act(async () => {
                button.onPressIn();
                button.onLongPress();
            });
            expect(beginHoldToTalk).toHaveBeenCalledTimes(1);
            expect(childRenders).toBe(rendersAfterMount);

            // Restoring host activity allows hold again with 0 re-renders.
            await act(async () => { reactNativeWebAppState.emit('active'); });
            expect(childRenders).toBe(rendersAfterMount);
            await act(async () => {
                // A backgrounded tab may miss the first contact's terminal event.
                gesture.onPointerDown(pointer(2));
                button.onPressIn();
                button.onLongPress();
            });
            expect(beginHoldToTalk).toHaveBeenCalledTimes(2);
            await act(async () => gesture.onPointerUp(pointer(2)));
            expect(held.release).toHaveBeenCalledOnce();
        } finally {
            await act(async () => { reactNativeWebAppState.emit('active'); });
            await screen.unmount();
        }
    });
});

describe('VoiceHoldButton on native touch', () => {
    it.each(['android', 'ios'] as const)('settles only the owning contact on %s', async platform => {
        const previousPlatform = Platform.OS;
        Platform.OS = platform;
        const held = { ready: Promise.resolve(true), release: vi.fn(async () => {}), cancel: vi.fn(async () => {}) };
        const tap = vi.fn();
        const screen = await renderScreen(
            <VoiceHoldButton testID="native-hold" accessibilityLabel="Hold to talk" icon={null} onPress={tap} beginHoldToTalk={() => held} />,
            {
                createNodeMock: ({ props }) => props.testID === 'native-hold-gesture' ? {
                    measure: (measured: (...bounds: number[]) => void) => measured(0, 0, 32, 32, 0, 0),
                } : null,
            },
        );
        try {
            const gesture = screen.findHostByTestId('native-hold-gesture')!.props;
            const button = screen.findHostByTestId('native-hold')!.props;
            const finger = { identifier: 7, pageX: 16, pageY: 16 };
            const other = { identifier: 8, pageX: 15, pageY: 15 };
            const touch = (changed: (typeof finger)[], remaining: (typeof finger)[]) => ({
                nativeEvent: { ...changed[0]!, touches: remaining, changedTouches: changed },
            });
            const hold = async () => {
                await act(async () => {
                    const initial = touch([finger], [finger]);
                    button.onPressIn(initial);
                    button.onLongPress(initial);
                });
            };
            await hold();
            await act(async () => {
                gesture.onTouchEnd(touch([other], [finger]));
                gesture.onTouchCancel(touch([other], [finger]));
                button.onPressOut(touch([{ ...other, pageX: 70 }], [other, finger]));
            });
            expect(held.release).not.toHaveBeenCalled();
            expect(held.cancel).not.toHaveBeenCalled();

            // The other contact may still be down when the owner's raw touch ends.
            await act(async () => {
                gesture.onTouchEnd(touch([finger], [other]));
                gesture.onTouchEnd(touch([other], []));
                button.onPressOut(touch([other], []));
            });
            expect(held.release).toHaveBeenCalledTimes(1);

            await hold();
            // The first active touch is not necessarily the one that moved.
            const moved = { ...finger, pageX: 160 };
            await act(async () => {
                gesture.onTouchMove(touch([moved], [other, moved]));
                gesture.onTouchEnd(touch([moved], [other]));
            });
            expect(held.cancel).toHaveBeenCalledTimes(1);
            expect(held.release).toHaveBeenCalledTimes(1);

            await hold();
            await act(async () => {
                gesture.onTouchCancel(touch([other, finger], []));
                gesture.onTouchEnd(touch([finger], []));
            });
            expect(held.cancel).toHaveBeenCalledTimes(2);
            expect(held.release).toHaveBeenCalledTimes(1);
            expect(tap).not.toHaveBeenCalled();
        } finally {
            Platform.OS = previousPlatform;
            await screen.unmount();
        }
    });
});

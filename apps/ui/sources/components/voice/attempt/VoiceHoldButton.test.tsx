/** @vitest-environment jsdom */
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { View } from 'react-native';

import { renderScreen } from '@/dev/testkit';
import { reactNativeWebAppState } from '@/dev/testkit/mocks/reactNative';
import { VoiceHoldControl } from './VoiceHoldButton';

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
    await act(async () => {
        gesture.onPointerDown({ currentTarget: mark, nativeEvent: { pointerId: 7, pointerType } });
        button.onPressIn();
    });
    expect(mark.setPointerCapture).not.toHaveBeenCalled();
    await act(async () => button.onLongPress());
    return { screen, held, mark, gesture, moveTo: (clientX: number, clientY: number) =>
        act(async () => gesture.onPointerMove({ nativeEvent: { clientX, clientY } })) };
}

describe('VoiceHoldControl under a mouse', () => {
    it('keeps the pointer once the hold has begun, and sends once when it is let go', async () => {
        const { screen, held, mark, gesture, moveTo } = await holdMark('mouse');
        expect(mark.setPointerCapture).toHaveBeenCalledExactlyOnceWith(7);
        await moveTo(112, 22);
        await act(async () => { gesture.onPointerUp(); gesture.onPointerLeave(); });
        expect(held.release).toHaveBeenCalledOnce();
        expect(held.cancel).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('cancels when the person moves away from the place that was pressed', async () => {
        const { screen, held, gesture, moveTo } = await holdMark('mouse');
        await moveTo(112, 80);
        await act(async () => gesture.onPointerUp());
        expect(held.cancel).toHaveBeenCalledOnce();
        expect(held.release).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('leaves a finger to the browser, which already keeps it on the mark', async () => {
        const { screen, held, mark, moveTo } = await holdMark('touch');
        await moveTo(112, 80);
        expect(mark.setPointerCapture).not.toHaveBeenCalled();
        expect(held.cancel).not.toHaveBeenCalled();
        await screen.unmount();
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
            await act(async () => {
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
                button.onPressIn();
                button.onLongPress();
            });
            expect(beginHoldToTalk).toHaveBeenCalledTimes(2);
        } finally {
            await act(async () => { reactNativeWebAppState.emit('active'); });
            await screen.unmount();
        }
    });
});

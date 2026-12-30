/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

vi.mock('react-native', async () => await vi.importActual('react-native-web'));
vi.mock('react-native-keyboard-controller', () => ({ KeyboardController: { dismiss: vi.fn() } }));

const { useKeyboardDismissOnTap } = await import('./useKeyboardDismissOnTap');

function TranscriptTapTarget() {
    return (
        <View {...useKeyboardDismissOnTap()}>
            <View testID="transcript-tap-target" onTouchMove={(event) => event.stopPropagation()} />
        </View>
    );
}

it('dismisses the directly focused editor after a transcript tap and keeps focus during a scroll gesture', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<><textarea /><TranscriptTapTarget /></>));
        const editor = container.querySelector('textarea')!;
        const transcript = container.querySelector('[data-testid="transcript-tap-target"]')!;
        editor.focus();
        expect(document.activeElement).toBe(editor);

        function touch(type: string, pageY: number) {
            const event = new Event(type, { bubbles: true, cancelable: true });
            const point = { identifier: 0, pageX: 12, pageY, target: transcript };
            Object.defineProperties(event, {
                touches: { value: type === 'touchend' ? [] : [point] },
                changedTouches: { value: [point] },
            });
            transcript.dispatchEvent(event);
        }

        touch('touchstart', 12);
        touch('touchmove', 60);
        touch('touchend', 12);
        expect(document.activeElement).toBe(editor);

        touch('touchstart', 12);
        touch('touchend', 12);
        expect(document.activeElement).toBe(document.body);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

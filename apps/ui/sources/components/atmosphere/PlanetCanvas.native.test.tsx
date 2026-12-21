import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { PlanetCanvas } from './PlanetCanvas.native';

vi.mock('@shopify/react-native-skia', async () => {
    const { createReactNativeSkiaMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
    return {
        ...createReactNativeSkiaMock(),
        createPicture: () => {
            let disposed = false;
            return {
                dispose() { disposed = true; },
                draw() {
                    if (disposed) throw new Error('Attempted to access a disposed object.');
                },
            };
        },
    };
});

type RecordedPicture = Readonly<{ draw(): void }>;

it('leaves a published planet picture drawable through the native commit while the React subtree hides and returns', async () => {
    const mark = { theme: 'dark', size: 24 } as const;
    const scene = (mode: 'visible' | 'hidden') => (
        <React.Activity mode={mode}><PlanetCanvas width={24} height={24} mark={mark} /></React.Activity>
    );
    const screen = await renderScreen(scene('visible'));
    try {
        const renderedPicture = screen.findByType('Picture').props.picture as RecordedPicture;
        await screen.update(scene('hidden'));
        // Skia can still hold the previous commit's node while Activity disconnects its effects.
        expect(() => renderedPicture.draw()).not.toThrow();
        await screen.update(scene('visible'));
        const revealedPicture = screen.findByType('Picture').props.picture as RecordedPicture;
        expect(() => revealedPicture.draw()).not.toThrow();
    } finally {
        await screen.unmount();
    }
});

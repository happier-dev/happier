import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen } from '@/dev/testkit';
import { AnnotatorHistoryButtons, AnnotatorPalette } from '@/components/ui/media/annotation/AnnotatorPalette';

import { HeldComputerAnnotation, type HeldComputerAnnotationProps } from './HeldComputerAnnotation';

vi.mock('@expo/vector-icons', async () =>
    (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock('react-native', async () => {
    const React = await import('react');
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    // Image decoding is a platform boundary; the held picture's geometry and annotator stay real.
    return createReactNativeWebMock({
        Image: (props: Record<string, unknown>) => React.createElement('Image', props),
    });
});
// Native Skia and bundled font asset loading are platform boundaries; the annotator store and its palette stay real.
vi.mock('expo-asset', () => ({ Asset: { fromModule: () => ({ localUri: 'file:///inter.ttf' }) } }));
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/skia')).createSkiaModuleMock().module);
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: key => key });
});

const source = { uri: 'data:image/png;base64,AQID', width: 800, height: 600, scale: 1 };
const document = { v: 1 as const, image: { width: 800, height: 600, scale: 1 }, marks: [] };

function held(overrides: Partial<HeldComputerAnnotationProps> = {}): HeldComputerAnnotationProps {
    return { id: 'held', source, document, onDocumentChange: vi.fn(), ...overrides };
}

async function layOut(screen: Awaited<ReturnType<typeof renderScreen>>, width: number, height: number) {
    const stage = screen.root.findByProps({ testID: 'computer-held-annotation' }).props.children[0];
    await act(async () => stage.props.onLayout({ nativeEvent: { layout: { width, height } } }));
}

describe('HeldComputerAnnotation', () => {
    it('stands Interact · Point · Draw, the shipped palette and Watch region in one bar with one Undo and Redo', async () => {
        const onInteract = vi.fn();
        const onPoint = vi.fn();
        const onWatchRegion = vi.fn();
        const screen = await renderScreen(<HeldComputerAnnotation annotation={held({ onInteract, onPoint, onWatchRegion })} />);
        try {
            await layOut(screen, 400, 308);
            const bar = screen.root.findByProps({ testID: 'computer-held-annotation-bar' });
            expect(bar.findAllByType(AnnotatorPalette)).toHaveLength(1);
            expect(bar.findAllByProps({ testID: 'computer-held-mode:draw' }).length).toBeGreaterThan(0);
            expect(bar.findAllByProps({ testID: 'computer-held-watch-region' }).length).toBeGreaterThan(0);
            // The bar palette carries the only Undo and Redo.
            expect(screen.root.findAllByType(AnnotatorHistoryButtons)).toHaveLength(1);
            await screen.pressByTestIdAsync('computer-held-watch-region');
            expect(onWatchRegion).toHaveBeenCalledTimes(1);

            await screen.pressByTestIdAsync('computer-held-mode:point');
            expect(screen.root.findAllByType(AnnotatorPalette)).toHaveLength(0);
            expect(screen.root.findAllByType(AnnotatorHistoryButtons)).toHaveLength(0);
            expect(screen.root.findAllByProps({ testID: 'computer-held-watch-region' })).toHaveLength(0);
            const surface = screen.root.findAll(node => node.props.testID === 'computer-held-point-surface' && typeof node.props.onPress === 'function')[0]!;
            await act(async () => surface.props.onPress({ nativeEvent: { locationX: 100, locationY: 50 } }));
            expect(onPoint).toHaveBeenCalledWith({ x: 200, y: 100 });

            await screen.pressByTestIdAsync('computer-held-mode:draw');
            expect(screen.root.findAllByType(AnnotatorPalette)).toHaveLength(1);
            await screen.pressByTestIdAsync('computer-held-mode:interact');
            expect(onInteract).toHaveBeenCalledTimes(1);
            expect(screen.root.findAllByType(AnnotatorPalette)).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('keeps one Undo and Redo on a phone and labels a running watch as Stop', async () => {
        const screen = await renderScreen(<HeldComputerAnnotation compact
            annotation={held({ onWatchRegion: vi.fn(), watchingRegion: true })} />);
        try {
            await layOut(screen, 358, 500);
            expect(screen.root.findByType(AnnotatorPalette).props.layout).toBe('phone');
            expect(screen.root.findAllByType(AnnotatorHistoryButtons)).toHaveLength(1);
            const watch = screen.root.findAll(node => node.props.testID === 'computer-held-watch-region' && node.props.selected === true)[0]!;
            expect(watch.props.accessibilityLabel).toBe('voicePresence.heldPicture.stopWatch');
            // Draw is the only mode without other holders, so no mode capsule appears.
            expect(screen.root.findAllByProps({ testID: 'computer-held-mode:draw' })).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('takes back Voice\'s last mark with the same Undo', async () => {
        const step = (id: string) => ({ id, kind: 'step' as const, at: { x: 10, y: 20 }, color: 'red' as const, size: 'm' as const });
        const onGuidanceChange = vi.fn();
        const screen = await renderScreen(<HeldComputerAnnotation annotation={held({
            guidance: { ...document, marks: [step('voice-1'), step('voice-2')] }, onGuidanceChange })} />);
        try {
            await layOut(screen, 400, 300);
            await screen.pressByTestIdAsync('annotator-undo');
            expect(onGuidanceChange).toHaveBeenCalledExactlyOnceWith({ ...document, marks: [step('voice-1')] });
        } finally { await screen.unmount(); }
    });

    it('offers only the shipped palette when the holder handles no other mode or watch', async () => {
        const screen = await renderScreen(<HeldComputerAnnotation annotation={held()} />);
        try {
            await layOut(screen, 400, 300);
            expect(screen.root.findAllByType(AnnotatorPalette)).toHaveLength(1);
            expect(screen.root.findAllByProps({ testID: 'computer-held-watch-region' })).toHaveLength(0);
        } finally { await screen.unmount(); }
    });
});

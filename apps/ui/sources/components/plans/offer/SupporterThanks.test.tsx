import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

// The QR renderer draws through Skia on native: a platform canvas boundary.
vi.mock('@/components/qr', () => ({
    QRCode: (props: { data: string }) => React.createElement('QRCode', props),
}));

// Safe-area insets come from the native layout host, which the test renderer does not mount.
const nativeEnvironment = vi.hoisted(() => ({
    keyboard: { isVisible: false, height: 0 },
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
}));
vi.mock('react-native-safe-area-context', async () => {
    const { createSafeAreaContextMock } = await import('@/dev/testkit/mocks/nativeEnvironment');
    return createSafeAreaContextMock(nativeEnvironment);
});

// Reanimated runs on the native UI thread; the testkit engine finishes each timing at once and calls
// its completion, which is where the pass's turn swaps faces.
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ completeTimings: true });
});

const IDENTITY = { number: 42, name: 'Ada', sinceMs: Date.UTC(2026, 10, 3) };

const wait = (ms: number) => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
});

describe('SupporterThanks', () => {
    it('lets the pass assemble blank, then turns it over to the number', async () => {
        const { SupporterThanks } = await import('./SupporterThanks');
        const screen = await renderScreen(
            <SupporterThanks identity={IDENTITY} ring onRingChange={vi.fn()} error={null} onDone={vi.fn()} />,
        );
        const passLabel = () => screen.root.find((node) => node.props.accessibilityRole === 'image').props.accessibilityLabel as string;

        expect(passLabel()).not.toContain('0042');
        await wait(1_500);
        expect(passLabel()).toContain('0042');
    });

    it('keeps the ring switch and Done in reach from the first frame', async () => {
        const { SupporterThanks } = await import('./SupporterThanks');
        const onRingChange = vi.fn();
        const onDone = vi.fn();
        const screen = await renderScreen(
            <SupporterThanks identity={IDENTITY} ring onRingChange={onRingChange} error={null} onDone={onDone} />,
        );

        const ring = screen.root.find((node) => node.props.testID === 'supporter-thanks-ring' && typeof node.props.onValueChange === 'function');
        await act(async () => {
            ring.props.onValueChange(false);
        });
        expect(onRingChange).toHaveBeenCalledWith(false);

        await act(async () => {
            screen.pressByTestId('supporter-thanks-done');
        });
        expect(onDone).toHaveBeenCalledTimes(1);
    });

    it('offers no ring switch and says the number is coming while the purchase has no number yet', async () => {
        const { SupporterThanks } = await import('./SupporterThanks');
        const screen = await renderScreen(
            <SupporterThanks identity={null} ring={false} onRingChange={vi.fn()} error={null} onDone={vi.fn()} />,
        );

        expect(screen.root.findAll((node) => node.props.testID === 'supporter-thanks-ring')).toHaveLength(0);
        const hint = screen.root.find((node) => node.props.testID === 'supporter-thanks-hint' && typeof node.props.children === 'string');
        expect(hint.props.children).toContain("as soon as the store confirms");
    });

    it('covers the page behind with its own fill on native, where glass does not hide it', async () => {
        const { SupporterThanks } = await import('./SupporterThanks');
        const screen = await renderScreen(
            <SupporterThanks identity={IDENTITY} ring onRingChange={vi.fn()} error={null} onDone={vi.fn()} />,
        );

        expect(Platform.OS).not.toBe('web');
        expect(screen.root.findAll((node) => node.props.testID === 'supporter-thanks-fill').length).toBeGreaterThan(0);
    });

    it('thanks someone who supports again without introducing the pack a second time', async () => {
        const { SupporterThanks } = await import('./SupporterThanks');
        const screen = await renderScreen(
            <SupporterThanks identity={IDENTITY} returning ring={false} onRingChange={vi.fn()} error={null} onDone={vi.fn()} />,
        );

        const header = screen.root.find((node) => node.props.accessibilityRole === 'header' && typeof node.props.children === 'string');
        expect(header.props.children).toBe('Thank you, again.');
    });

    it('tilts the pass toward the pointer without rendering anything', async () => {
        const platformOS = Platform.OS;
        Platform.OS = 'web';
        try {
            const { SupporterThanks } = await import('./SupporterThanks');
            let commits = 0;
            const screen = await renderScreen(
                <React.Profiler id="thanks" onRender={() => { commits += 1; }}>
                    <SupporterThanks identity={IDENTITY} ring onRingChange={vi.fn()} error={null} onDone={vi.fn()} />
                </React.Profiler>,
            );
            await wait(1_500);
            const stage = screen.root.find((node) => node.props.testID === 'supporter-thanks' && typeof node.props.onPointerMove === 'function');
            const settled = commits;

            await act(async () => {
                for (let index = 0; index < 30; index += 1) {
                    stage.props.onPointerMove({ nativeEvent: { pointerType: 'mouse', clientX: 40 + index * 10, clientY: 60 + index * 5 } });
                }
            });
            expect(commits).toBe(settled);
        } finally {
            Platform.OS = platformOS;
        }
    });
});

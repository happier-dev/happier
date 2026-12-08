import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';

// The QR renderer draws through Skia on native: a platform canvas boundary.
vi.mock('@/components/qr', () => ({
    QRCode: (props: { data: string }) => React.createElement('QRCode', props),
}));

// Safe-area insets come from the native layout host, which the test renderer does not mount.
vi.mock('react-native-safe-area-context', async () =>
    (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock({ top: 0, right: 0, bottom: 0, left: 0 }));

// Reanimated runs on the native UI thread; the testkit engine settles each timing at once and calls
// its completion, which is where the pass's turn swaps faces.
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ settleTimingCallbacks: true });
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

    it('mentions the public profile only when the Account has published one', async () => {
        const { SupporterThanks } = await import('./SupporterThanks');
        const props = { identity: null, ring: true, onRingChange: () => {}, error: null, onDone: () => {} };
        const unpublished = await renderScreen(<SupporterThanks {...props} />);
        expect(unpublished.getTextContent()).toContain(t('planSurface.thanksRingHint'));
        expect(unpublished.getTextContent()).not.toContain(t('planSurface.thanksPublicProfileRingHint'));

        const published = await renderScreen(<SupporterThanks {...props} hasPublishedPublicProfile />);
        expect(published.getTextContent()).toContain(t('planSurface.thanksPublicProfileRingHint'));
    });
});

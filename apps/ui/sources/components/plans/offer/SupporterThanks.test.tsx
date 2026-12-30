import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';
import type { CustomModalChromeConfig } from '@/modal/types';
import { t } from '@/text';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';

import { SupporterThanks } from './SupporterThanks';

const native = vi.hoisted(() => ({ appState: 'active', appStateListeners: new Set<(state: string) => void>(), continuousAnimations: 0 }));

// The host's foreground state is the native AppState, driven here to exercise the pass after background and resume.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    AppState: {
        get currentState() { return native.appState; },
        addEventListener: (event: string, listener: (state: string) => void) => {
            if (event === 'change') native.appStateListeners.add(listener);
            return { remove: () => native.appStateListeners.delete(listener) };
        },
    },
}));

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
    const base = createReanimatedModuleMock({ settleTimingCallbacks: true });
    return { ...base, withRepeat: (value: unknown, repeats: number) => {
        if (repeats < 0) native.continuousAnimations += 1;
        return base.withRepeat(value);
    } };
});

const IDENTITY = { number: 42, name: 'Ada', sinceMs: Date.UTC(2026, 10, 3) };

const wait = (ms: number) => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
});

describe('SupporterThanks', () => {
    it('lets the pass assemble blank, then turns it over to the number', async () => {
        const screen = await renderScreen(
            <SupporterThanks identity={IDENTITY} ring onRingChange={vi.fn()} error={null} onDone={vi.fn()} />,
        );
        const passLabel = () => screen.root.find((node) => node.props.accessibilityRole === 'image').props.accessibilityLabel as string;

        expect(passLabel()).not.toContain('0042');
        await wait(1_500);
        expect(passLabel()).toContain('0042');
    });

    it('thanks the person by name in the sheet head, with their number, and draws no title of its own', async () => {
        let chrome: CustomModalChromeConfig | null = null;
        const screen = await renderScreen(
            <ModalChromeHost onChrome={(next) => { chrome = next; }}>
                {(setChrome) => <SupporterThanks setChrome={setChrome} identity={IDENTITY} ring onRingChange={vi.fn()} error={null} onDone={vi.fn()} />}
            </ModalChromeHost>,
        );
        await wait(1_500);

        const card = chrome as CustomModalChromeConfig | null;
        expect(card?.kind).toBe('card');
        if (card?.kind !== 'card') return;
        expect(card.header).toBe('question');
        expect(card.title).toBe(t('planSurface.thanksTitleNamed', { name: 'Ada' }));
        expect(card.subtitle).toBe(t('planSurface.thanksBody', { number: '0042' }));
        // The head is the step's only title: the body draws no headline or eyebrow of its own.
        expect(screen.root.findAll((node) => node.props.accessibilityRole === 'header' && typeof node.type === 'string')).toHaveLength(0);
    });

    it('keeps the ring switch in the sheet and Done in its footer from the first frame', async () => {
        const onRingChange = vi.fn();
        const onDone = vi.fn();
        const screen = await renderScreen(
            <ModalChromeHost>
                {(setChrome) => <SupporterThanks setChrome={setChrome} identity={IDENTITY} ring onRingChange={onRingChange} error={null} onDone={onDone} />}
            </ModalChromeHost>,
        );

        const ring = screen.root.find((node) => node.props.testID === 'plan-supporter-ring-switch' && typeof node.props.onValueChange === 'function');
        expect(ring.props.value).toBe(true);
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
            let commits = 0;
            const screen = await renderScreen(
                <React.Profiler id="thanks" onRender={() => { commits += 1; }}>
                    <SupporterThanks identity={IDENTITY} ring onRingChange={vi.fn()} error={null} onDone={vi.fn()} />
                </React.Profiler>,
            );
            await wait(1_500);
            const stage = screen.root.find((node) => node.props.testID === 'supporter-pass-moment' && typeof node.props.onPointerMove === 'function');
            const settled = commits;

            await act(async () => {
                stage.props.onPointerEnter({ currentTarget: { getBoundingClientRect: () => ({ left: 40, top: 60, width: 210, height: 292 }) } });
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
        const props = { identity: null, ring: true, onRingChange: () => {}, error: null, onDone: () => {} };
        const unpublished = await renderScreen(<SupporterThanks {...props} />);
        expect(unpublished.getTextContent()).toContain(t('planSurface.ringSubtitle'));
        expect(unpublished.getTextContent()).not.toContain(t('planSurface.thanksPublicProfileRingHint'));

        const published = await renderScreen(<SupporterThanks {...props} hasPublishedPublicProfile />);
        expect(published.getTextContent()).toContain(t('planSurface.thanksPublicProfileRingHint'));
    });

    it.each([false, true])('reveals the pass and leaves it at rest through resume (reduced motion: %s)', async (reducedMotion) => {
        setReducedMotionPreferenceOverride(reducedMotion);
        const resting = native.continuousAnimations;
        const screen = await renderScreen(
            <SupporterThanks identity={IDENTITY} ring onRingChange={vi.fn()} error={null} onDone={vi.fn()} />,
        );
        try {
            await wait(1_500);
            expect(screen.root.find((node) => node.props.accessibilityRole === 'image').props.accessibilityLabel).toContain('0042');
            for (const appState of ['background', 'active']) {
                await act(async () => {
                    native.appState = appState;
                    for (const listener of native.appStateListeners) listener(appState);
                });
            }
            expect(native.continuousAnimations - resting).toBe(0);
        } finally {
            native.appState = 'active';
            await screen.unmount();
            setReducedMotionPreferenceOverride(null);
        }
    });
});

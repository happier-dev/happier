import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { Platform } from 'react-native';
import { ImageCompare } from './ImageCompare';
import { ImageWell } from '@/components/ui/media/ImageWell';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';

const decoder = vi.hoisted(() => ({ renders: 0 }));
// Native image drawing/loading is the boundary; retain real ImageWell and preview logic.
vi.mock('expo-image', () => ({ Image: (props: object) => {
    if (++decoder.renders > 25) throw new Error('Image comparison did not settle after image load');
    return React.createElement('DecodedImage', props);
} }));

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

describe('ImageCompare dimension reporting', () => {
    beforeEach(() => { decoder.renders = 0; });
    it.each(['changed', 'added'] as const)('settles after layout and intrinsic load for an %s image', async kind => {
        const preview = { enabled: true, source: { kind: 'uri' as const, uri: 'blob:image' } };
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
                <ImageCompare filePath="logo.png" kind="image" alphaCapable={false}
                    before={kind === 'added' ? { kind: 'added' } : { kind: 'present', uri: 'blob:before', sizeBytes: 10 }}
                    after={{ kind: 'present', uri: 'blob:after', sizeBytes: 20 }}
                    beforePreviewInput={preview} afterPreviewInput={preview} />
        </InjectedAuthProvider>);
        try {
            await act(async () => {
                screen.findByTestId('image-compare-after')!.props.onLayout({ nativeEvent: { layout: { width: 500, height: 300 } } });
                screen.findByTestId('image-compare-after-picture')!.props.onLoad({ source: { width: 100, height: 60 } });
            });
            expect(decoder.renders).toBeLessThan(10);
            const settled = decoder.renders;
            await act(async () => {});
            expect(decoder.renders).toBe(settled);
        } finally { await screen.unmount(); }
    });

    it('says the caller’s reason for a missing picture beside the one there is, and opens on Swipe once both are there', async () => {
        const preview = { enabled: true, source: { kind: 'uri' as const, uri: 'blob:image' } };
        const after = { kind: 'present' as const, uri: 'blob:after', sizeBytes: null };
        const view = (before: React.ComponentProps<typeof ImageCompare>['before']) => <InjectedAuthProvider credentials={null}>
            <ImageCompare filePath="Press Enter" kind="image" alphaCapable={false} opensOn="swipe" frame={(_side, content) => typeof content === 'function' ? <>{content({ width: 400, height: 250 })}</> : content} before={before} after={after}
                beforePreviewInput={preview} afterPreviewInput={preview} sides={{ after: { note: 'All 1,284 transactions' } }} />
        </InjectedAuthProvider>;
        const screen = await renderScreen(view({ kind: 'without', state: 'empty', words: 'This step couldn’t be repeated.' }));
        try {
            expect(screen.getTextContent()).toContain('This step couldn’t be repeated.');
            expect(screen.findByTestId('image-compare-after')).not.toBeNull();
            await act(async () => screen.update(view({ kind: 'present', uri: 'blob:before', sizeBytes: null })));
            expect(screen.findByTestId('image-compare-after')).toBeNull();
            expect(screen.findAll(node => node.props.accessibilityRole === 'adjustable')).not.toHaveLength(0);
            expect(screen.getTextContent()).toContain('All 1,284 transactions');
        } finally { await screen.unmount(); }
    });

    it('takes keyboard input on the web Swipe divider', async () => {
        const originalPlatform = Platform.OS;
        Object.assign(Platform, { OS: 'web' });
        const preview = { enabled: true, source: { kind: 'uri' as const, uri: 'blob:image' } };
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
                <ImageCompare filePath="logo.png" kind="image" alphaCapable={false}
                    before={{ kind: 'present', uri: 'blob:before', sizeBytes: 10 }}
                    after={{ kind: 'present', uri: 'blob:after', sizeBytes: 20 }}
                    beforePreviewInput={preview} afterPreviewInput={preview} />
            </InjectedAuthProvider>);
            try {
                await act(async () => screen.pressByTestId('image-compare-mode:swipe'));
                const frame = screen.findAll((node) => typeof node.props.onLayout === 'function').at(-1);
                await act(async () => frame?.props.onLayout({ nativeEvent: { layout: { width: 400 } } }));
                const divider = screen.findAll((node) => node.props.accessibilityRole === 'adjustable').at(-1);
                expect(divider?.props.focusable).toBe(true);
                const preventDefault = vi.fn();
                await act(async () => divider?.props.onKeyDown({ key: 'ArrowRight', preventDefault }));
                expect(preventDefault).toHaveBeenCalledOnce();
                const dividerStyles = divider?.props.style;
                expect(dividerStyles.at(-1).transform[0].translateX.__getValue()).toBeCloseTo(220);
            } finally { await screen.unmount(); }
        } finally { Object.assign(Platform, { OS: originalPlatform }); }
    });

    it('says an interrupted read failed and retries that side, while an unreadable revision offers no retry', async () => {
        const onRetry = vi.fn();
        const interrupted = 'The direct machine connection was interrupted. Retry the transfer.';
        const preview = { enabled: false, source: { kind: 'uri' as const, uri: '' } };
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <ImageCompare filePath="assets/logo.svg" kind="svg" alphaCapable
                before={{ kind: 'unavailable', reason: { kind: 'unverified', error: 'The revision bytes do not match their content hash.' } }}
                after={{ kind: 'unavailable', reason: { kind: 'loadFailed', error: interrupted } }}
                beforePreviewInput={preview} afterPreviewInput={preview} onRetry={onRetry} />
        </InjectedAuthProvider>);
        try {
            const text = screen.getTextContent();
            expect(text).toContain("Couldn't load logo.svg");
            expect(text).toContain('This image could not be read');
            expect(screen.findByTestId('image-compare-before-retry')).toBeNull();
            await act(async () => screen.pressByTestId('image-compare-after-retry'));
            expect(onRetry).toHaveBeenCalledWith('after');
            expect(onRetry).toHaveBeenCalledOnce();
        } finally { await screen.unmount(); }
    });

    it.each([
        { name: 'over budget', side: { kind: 'unavailable', reason: { kind: 'tooLarge', sizeBytes: 40_000_000 } }, says: ['Too large to preview', '40'] },
        { name: 'unsupported', side: { kind: 'unavailable', reason: { kind: 'unsupported' } }, says: ["Can't preview this format"] },
        { name: 'missing', side: { kind: 'unavailable', reason: { kind: 'missing' } }, says: ['File not found'] },
    ] as const)('says why a side is $name and offers no retry', async ({ side, says }) => {
        const onRetry = vi.fn();
        const preview = { enabled: false, source: { kind: 'uri' as const, uri: '' } };
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <ImageCompare filePath="assets/hero.png" kind="image" alphaCapable={false}
                before={side} after={{ kind: 'unavailable', reason: { kind: 'loadFailed', error: 'interrupted' } }}
                beforePreviewInput={preview} afterPreviewInput={preview} onRetry={onRetry} />
        </InjectedAuthProvider>);
        try {
            const text = screen.getTextContent();
            for (const phrase of says) expect(text).toContain(phrase);
            expect(text).not.toContain('No preview');
            expect(screen.findByTestId('image-compare-before-retry')).toBeNull();
            expect(screen.findByTestId('image-compare-after-retry')).not.toBeNull();
        } finally { await screen.unmount(); }
    });

    it('lifts a loaded well into the stage when a two-touch pinch starts', async () => {
        const onOpenStage = vi.fn();
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <ImageWell kind="image" title="photo.png" alphaCapable={false} layout="inline"
                source={{ enabled: true, source: { kind: 'uri', uri: 'blob:photo' } }} onOpenStage={onOpenStage} />
        </InjectedAuthProvider>);
        try {
            const detector = screen.findByType('GestureDetector');
            await act(async () => detector.props.gesture.__handlers.onStart({ numberOfPointers: 2 }));
            expect(onOpenStage).toHaveBeenCalledOnce();
        } finally { await screen.unmount(); }
    });
});

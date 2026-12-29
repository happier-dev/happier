import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { useZoomableViewport, type ZoomableViewportPlace } from './useZoomableViewport';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

// Native recognizers are a system boundary; the canonical adapter records their callbacks.
type RecordedGesture = {
    __config?: { testId?: string };
    __handlers?: Record<string, (event: Record<string, number>, success?: boolean) => void>;
    gestures?: RecordedGesture[];
};
function recognizer(gesture: unknown, id: string): RecordedGesture {
    const root = gesture as RecordedGesture;
    if (root.__config?.testId === id) return root;
    for (const child of root.gestures ?? []) {
        try { return recognizer(child, id); } catch { /* Another recognizer in the composition. */ }
    }
    throw new Error(`No recognizer ${id}`);
}

describe('zoom gesture arbitration', () => {
    it('refits on viewport changes and retains a user zoom and its centre content point', async () => {
        let current: ReturnType<typeof useZoomableViewport> | undefined;
        function Harness({ viewportSize }: { viewportSize: { width: number; height: number } }) {
            current = useZoomableViewport({
                imageSize: { width: 2000, height: 1000 }, viewportSize,
                devicePixelRatio: 1, reducedMotion: true,
            });
            return null;
        }
        const screen = await renderScreen(<Harness viewportSize={{ width: 1376, height: 756 }} />);
        await screen.update(<Harness viewportSize={{ width: 358, height: 844 }} />);
        expect(current!.scale.value).toBeCloseTo(358 / 2000);
        expect(current!.translationX.value).toBe(0);
        expect(current!.translationY.value).toBe(0);

        // The existing zoomed-resize contract keeps image pixels and the centre content point,
        // clamping only when the new viewport cannot pan that far.
        await act(async () => {
            current!.actual();
            current!.wheelHandlers.onPan({ x: 100, y: 50 });
        });
        await screen.update(<Harness viewportSize={{ width: 812, height: 390 }} />);
        expect(current!.scale.value).toBe(1);
        expect(current!.translationX.value / current!.scale.value).toBe(100);
        expect(current!.translationY.value / current!.scale.value).toBe(50);
        await screen.unmount();
    });

    it('publishes the fitted state when an enlarged viewport catches up to user zoom', async () => {
        const onZoomSettled = vi.fn();
        const onDismiss = vi.fn();
        let current: ReturnType<typeof useZoomableViewport> | undefined;
        function Harness({ size }: { size: number }) {
            current = useZoomableViewport({
                imageSize: { width: 1000, height: 1000 }, viewportSize: { width: size, height: size },
                devicePixelRatio: 1, reducedMotion: true, onZoomSettled, onDismiss,
            });
            return null;
        }
        const screen = await renderScreen(<Harness size={500} />);
        await act(async () => current!.zoomIn());
        expect(onZoomSettled).toHaveBeenLastCalledWith(true);

        await screen.update(<Harness size={990} />);
        expect(current!.scale.value).toBeCloseTo(0.99);
        expect(onZoomSettled.mock.calls).toEqual([[true], [false]]);
        const pan = recognizer(current!.gesture, 'media-pan').__handlers!;
        await act(async () => {
            pan.onStart({ translationX: 0, translationY: 0 });
            pan.onUpdate({ translationX: 0, translationY: 300, numberOfPointers: 1 });
            pan.onEnd({ translationX: 0, translationY: 300, velocityX: 0, velocityY: 1000 });
        });
        expect(onDismiss).toHaveBeenCalledWith(1000);
        await screen.unmount();
    });

    it('opens interactive content from its top and returns to the place it was left at', async () => {
        const keptView = React.createRef<ZoomableViewportPlace>() as React.RefObject<ZoomableViewportPlace | null>;
        let current: ReturnType<typeof useZoomableViewport> | undefined;
        const unmeasured = { width: 0, height: 0 };
        function Harness({ imageSize, viewportSize }: Record<'imageSize' | 'viewportSize', { width: number; height: number }>) {
            current = useZoomableViewport({ imageSize, viewportSize, devicePixelRatio: 1, reducedMotion: true, interactiveContent: true, keptView });
            return null;
        }
        const drawing = { width: 500, height: 2000 };
        const phone = { width: 390, height: 600 };
        const open = async () => {
            const screen = await renderScreen(<Harness imageSize={unmeasured} viewportSize={unmeasured} />);
            await screen.update(<Harness imageSize={drawing} viewportSize={phone} />);
            return screen;
        };
        const first = await open();
        expect(current!.scale.value).toBe(1);
        expect(current!.translationY.value).toBe(700);
        await act(async () => current!.wheelHandlers.onPan({ x: 20, y: -900 }));
        // Content that grows below leaves the shown part where it is.
        await first.update(<Harness imageSize={{ width: 500, height: 2400 }} viewportSize={phone} />);
        expect(current!.translationY.value).toBe(0);
        await first.unmount();

        const again = await open();
        expect(current!.scale.value).toBe(1);
        expect(current!.translationX.value).toBe(20);
        expect(current!.translationY.value).toBe(-200);
        await again.unmount();
    });

    it('keeps a fitted drawing fitted when turning the phone changes its layout too', async () => {
        let current: ReturnType<typeof useZoomableViewport> | undefined;
        function Harness({ imageSize, viewportSize }: Record<'imageSize' | 'viewportSize', { width: number; height: number }>) {
            current = useZoomableViewport({ imageSize, viewportSize, devicePixelRatio: 1, reducedMotion: true, interactiveContent: true });
            return null;
        }
        const screen = await renderScreen(<Harness imageSize={{ width: 752, height: 960 }} viewportSize={{ width: 402, height: 504 }} />);
        await act(async () => current!.fit());
        await screen.update(<Harness imageSize={{ width: 874, height: 960 }} viewportSize={{ width: 874, height: 192 }} />);
        expect(current!.scale.value).toBeCloseTo(0.2);
        expect(current!.translationY.value).toBe(0);
        // A drawing that grows in the same viewport keeps the size the person was reading it at.
        await screen.update(<Harness imageSize={{ width: 874, height: 1200 }} viewportSize={{ width: 874, height: 192 }} />);
        expect(current!.scale.value).toBeCloseTo(0.2);
        await screen.unmount();
    });

    it('returns a cancelled gallery drag and pages only when the stroke started at the pan edge', async () => {
        const onPage = vi.fn();
        let current: ReturnType<typeof useZoomableViewport> | undefined;
        function Harness() {
            current = useZoomableViewport({ imageSize: { width: 1000, height: 1000 }, viewportSize: { width: 500, height: 500 }, devicePixelRatio: 1, reducedMotion: true, onPage });
            return null;
        }
        await renderScreen(<Harness />);
        const pan = recognizer(current!.gesture, 'media-pan').__handlers!;
        await act(async () => {
            pan.onStart({});
            pan.onUpdate({ translationX: 200, translationY: 0, numberOfPointers: 1 });
        });
        expect(current!.pageTranslation.value).toBe(200);
        await act(async () => pan.onFinalize({}, false));
        expect(current!.pageTranslation.value).toBe(0);
        await act(async () => current!.actual());
        const swipe = () => act(async () => {
            pan.onStart({});
            pan.onUpdate({ translationX: 300, translationY: 0, numberOfPointers: 1 });
            pan.onEnd({ translationX: 300, translationY: 0, velocityX: 0, velocityY: 0 });
            pan.onFinalize({}, true);
        });
        await swipe();
        expect(onPage).not.toHaveBeenCalled();
        await swipe();
        expect(onPage).toHaveBeenCalledWith(-1, 0);
    });

    it('ignores a lifted pinch finger and reserves dismiss for a vertical fit gesture', async () => {
        const onDismiss = vi.fn();
        const onPage = vi.fn();
        const onZoomSettled = vi.fn();
        let current: ReturnType<typeof useZoomableViewport> | undefined;
        function Harness() {
            current = useZoomableViewport({
                imageSize: { width: 1000, height: 1000 }, viewportSize: { width: 500, height: 500 },
                devicePixelRatio: 1, reducedMotion: true, onDismiss, onPage, onZoomSettled,
            });
            return null;
        }
        await renderScreen(<Harness />);
        const pinch = recognizer(current!.gesture, 'media-pinch').__handlers!;
        await act(async () => pinch.onFinalize({}, false));
        expect(onZoomSettled).not.toHaveBeenCalled();
        await act(async () => {
            pinch.onStart({ focalX: 250, focalY: 250, numberOfPointers: 2 });
            pinch.onUpdate({ focalX: 250, focalY: 250, numberOfPointers: 2, scale: 2 });
        });
        expect(current!.scale.value).toBe(1);
        await act(async () => pinch.onUpdate({ focalX: 0, focalY: 0, numberOfPointers: 1, scale: 0 }));
        expect(current!.scale.value).toBe(1);
        await act(async () => pinch.onEnd({}));
        const pan = recognizer(current!.gesture, 'media-pan').__handlers!;
        await act(async () => {
            pan.onStart({ translationX: 0, translationY: 0 });
            pan.onUpdate({ translationX: 0, translationY: 200 });
            pan.onEnd({ translationX: 0, translationY: 200, velocityX: 0, velocityY: 1000 });
        });
        expect(onDismiss).not.toHaveBeenCalled();
        await act(async () => current!.fit());
        await act(async () => {
            pan.onStart({ translationX: 0, translationY: 0 });
            pan.onUpdate({ translationX: 0, translationY: 200 });
            pan.onEnd({ translationX: 0, translationY: 200, velocityX: 0, velocityY: 1000 });
        });
        expect(onDismiss).toHaveBeenCalledWith(1000);
        expect(onPage).not.toHaveBeenCalled();
    });
});

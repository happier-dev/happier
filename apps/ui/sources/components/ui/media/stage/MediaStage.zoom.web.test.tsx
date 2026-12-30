import * as React from 'react';
import { PixelRatio, StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { flattenTestStyle, renderScreen } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { KeyboardShortcutProvider, useKeyboardCommand } from '@/keyboard/KeyboardShortcutProvider';
import { MediaStage } from './MediaStage';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Dimensions: { get: () => ({ width: 1024, height: 900, scale: 1, fontScale: 1 }) },
    });
});
// The runner resolves the native variant; the web one owns wheel events.
vi.mock('../zoom/useWheelZoom', () => import('../zoom/useWheelZoom.web'));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ settleTimingCallbacks: true });
});

// OS recognizers are the boundary: use the canonical recorder, not a mocked zoom owner.
type RecordedGesture = {
    __config?: { testId?: string };
    __handlers?: Record<string, (event: Record<string, number>, success?: boolean) => void>;
    gestures?: RecordedGesture[];
};
function recognizer(gesture: unknown, id: string): RecordedGesture | undefined {
    const root = gesture as RecordedGesture;
    return root.__config?.testId === id ? root : root.gestures?.map(child => recognizer(child, id)).find(Boolean);
}

describe('Media stage desktop small-picture zoom', () => {
    it.each([[100, true], [2000, false]] as const)('double-clicks a %ipx picture above fit, selects crisp pixels only for small pictures, then returns to fit', async (width, pixelated) => {
        setReducedMotionPreferenceOverride(true);
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><MediaStage initialIndex={0} onClose={() => {}}
            items={[{ kind: 'image', title: 'hero.png', source: { enabled: true, source: { kind: 'uri', uri: 'blob:hero-small' } } }]} /></InjectedAuthProvider>);
        try {
            await act(async () => screen.findByTestId('media-stage-image')!.props.onLoad({ source: { width, height: width } }));
            const detector = screen.findAllByType('GestureDetector')[0]!;
            const doubleTap = recognizer(detector.props.gesture, 'media-double-tap')!.__handlers!.onEnd!;
            // Use the picture centre, not its dismiss backing.
            const viewport = StyleSheet.flatten(detector.parent!.props.style);
            const event = { x: viewport.width / 2, y: viewport.height / 2, pointerType: 2 };
            const zoomText = `${pixelated ? 200 * PixelRatio.get() : 100}%`;
            await act(async () => doubleTap(event, true));
            expect(screen.getTextContent()).toContain(zoomText);
            const picture = screen.findByTestId('media-stage-image')!;
            expect(picture.props.allowDownscaling).toBe(false);
            expect(flattenTestStyle(picture.props.style).imageRendering).toBe(pixelated ? 'pixelated' : undefined);
            await act(async () => doubleTap(event, true));
            expect(screen.getTextContent()).not.toContain(zoomText);
            expect(flattenTestStyle(screen.findByTestId('media-stage-image')!.props.style).imageRendering).toBeUndefined();
        } finally { await screen.unmount(); setReducedMotionPreferenceOverride(null); }
    });
    it('zooms, fits and shows actual size through the picture stage shortcuts', async () => {
        setReducedMotionPreferenceOverride(true);
        let execute!: ReturnType<typeof useKeyboardCommand>;
        function Keys() { execute = useKeyboardCommand(); return null; }
        const dom = new JSDOM();
        vi.stubGlobal('window', dom.window);
        vi.stubGlobal('document', dom.window.document);
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            screen = await renderScreen(<InjectedAuthProvider credentials={null}>
                <KeyboardShortcutProvider handlers={{}}>
                    <Keys />
                    <MediaStage initialIndex={0} onClose={() => {}}
                        items={[{ kind: 'image', title: 'hero.png', source: { enabled: true, source: { kind: 'uri', uri: 'blob:hero-keys' } } }]} />
                </KeyboardShortcutProvider>
            </InjectedAuthProvider>);
            const image = screen.findByTestId('media-stage-image')!;
            await act(async () => image.props.onLoad({ source: { width: 2000, height: 2000 } }));
            const command = async (id: Parameters<typeof execute>[0]) => {
                await act(async () => { expect(execute(id)).toBe(true); });
            };
            const percentage = () => screen?.getTextContent().match(/\b\d+%/)?.[0];
            expect(percentage()).toBeUndefined();
            await command('media.zoomIn');
            expect(percentage()).toBeDefined();
            await command('media.zoomOut');
            expect(percentage()).toBeUndefined();
            await command('media.actualSize');
            expect(percentage()).toBe('100%');
            await command('media.fit');
            expect(percentage()).toBeUndefined();
        } finally {
            await screen?.unmount();
            setReducedMotionPreferenceOverride(null);
            vi.unstubAllGlobals();
            dom.window.close();
        }
    });

    it.each([['pdf', false], ['image', true]] as const)('takes the plain wheel over a full-screen %s: %s', async (kind, taken) => {
        const nodes: EventTarget[] = [];
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><MediaStage initialIndex={0} onClose={() => {}}
            items={[{ kind, title: `item.${kind}`, source: { enabled: true, source: { kind: 'uri', uri: `blob:wheel-${kind}` } } }]} /></InjectedAuthProvider>, {
            createNodeMock: () => {
                const node = Object.assign(new EventTarget(), { getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }) });
                nodes.push(node);
                return node;
            },
        });
        try {
            const wheels = nodes.map(node => {
                const event = Object.assign(new Event('wheel', { cancelable: true }), { deltaX: 0, deltaY: 100, deltaMode: 0, clientX: 50, clientY: 50, ctrlKey: false, metaKey: false });
                node.dispatchEvent(event);
                return event.defaultPrevented;
            });
            expect(wheels.length).toBeGreaterThan(0);
            expect(wheels.includes(true)).toBe(taken);
        } finally { await screen.unmount(); }
    });
});

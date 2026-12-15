/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CaptureSelectionLayerProps } from './CaptureSelectionLayer';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('./CaptureSelectionHint', () => ({
    CaptureSelectionHint: () => React.createElement('div', { 'data-testid': 'capture-selection-hint' }),
}));
vi.mock('react-native-unistyles', () => ({
    ScopedTheme: (props: { children: React.ReactNode }) => props.children,
    useUnistyles: () => ({
        theme: {
            borderRadius: { md: 8 },
            space: { s8: 8, s10: 10 },
            colors: {
                overlay: {
                    foreground: '#fff',
                    scrimWizard: 'rgba(19,17,17,.78)',
                    scrimStrong: 'rgba(19,17,17,.86)',
                },
                shadow: { color: '#000' },
            },
        },
    }),
}));
vi.mock('@/hooks/ui/useReducedMotionPreference', async () => {
    const { createReducedMotionPreferenceModuleMock } = await import('@/dev/testkit/mocks/reducedMotionPreference');
    return createReducedMotionPreferenceModuleMock(() => true);
});
vi.mock('@/constants/Typography', () => ({
    Typography: { variant: () => ({}), default: () => ({ fontFamily: 'Inter' }), mono: () => ({ fontFamily: 'Mono' }) },
}));

const { CaptureSelectionLayer } = await import('./CaptureSelectionLayer.web');

const terminal = {
    windowId: 2,
    frame: { x: 700, y: 70, width: 700, height: 600 },
    appName: 'Terminal',
    title: 'vitest',
};

function pointer(type: string, x: number, y: number, button = 0): PointerEvent {
    const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button }) as unknown as PointerEvent;
    Object.defineProperty(event, 'pointerId', { value: 1 });
    return event;
}

function wrapStyleProp(style: CSSStyleDeclaration, prop: string, cssName: string, onWrite: () => void) {
    Object.defineProperty(style, prop, {
        configurable: true,
        get() {
            return style.getPropertyValue(cssName);
        },
        set(value: string) {
            onWrite();
            style.setProperty(cssName, value);
        },
    });
}

function wrapTextContent(node: HTMLElement, onWrite: () => void) {
    const descriptor = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
    if (!descriptor?.get || !descriptor.set) return;
    Object.defineProperty(node, 'textContent', {
        configurable: true,
        get() {
            return descriptor.get!.call(this);
        },
        set(value: string | null) {
            onWrite();
            descriptor.set!.call(this, value);
        },
    });
}

describe('CaptureSelectionLayer.web W100C-7 reflow cost contract', () => {
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;
    const originalResizeObserver = globalThis.ResizeObserver;

    afterEach(() => {
        act(() => root?.unmount());
        host?.remove();
        root = null;
        host = null;
        if (originalResizeObserver === undefined) {
            delete (globalThis as Record<string, unknown>).ResizeObserver;
        } else {
            globalThis.ResizeObserver = originalResizeObserver;
        }
    });

    async function mountInstrumented(
        props: Partial<Pick<CaptureSelectionLayerProps, 'display' | 'safeAreaTop' | 'hitTest'>> = {},
    ) {
        const onCommit = vi.fn();
        const onCancel = vi.fn();
        const hitTest = props.hitTest ?? vi.fn(async () => terminal);
        host = document.createElement('div');
        document.body.append(host);
        Object.assign(HTMLElement.prototype, {
            setPointerCapture: () => {},
            releasePointerCapture: () => {},
            hasPointerCapture: () => false,
            animate: undefined,
        });

        root = createRoot(host);
        await act(async () => {
            root!.render(
                <CaptureSelectionLayer
                    display={props.display ?? { width: 1440, height: 900 }}
                    safeAreaTop={props.safeAreaTop ?? 0}
                    windows={[terminal]}
                    hitTest={hitTest}
                    mode="still"
                    onModeChange={() => {}}
                    onCommit={onCommit}
                    onCancel={onCancel}
                />,
            );
        });

        const layer = host.querySelector<HTMLElement>('[data-testid="capture-selection-layer"]')!;
        const children = Array.from(layer.children) as HTMLElement[];
        const cut = children.find((el) => el.style.boxShadow.includes('100vmax'))!;
        const label = children.find((el) => el.style.whiteSpace === 'pre')!;
        const hint = layer.querySelector<HTMLElement>('[data-testid="capture-selection-hint"]')!.parentElement!;
        const cross = children.find((el) => el.style.zIndex === '4')!;
        expect(cut).toBeTruthy();
        expect(label).toBeTruthy();
        expect(hint).toBeTruthy();
        expect(cross).toBeTruthy();

        const rootOrigin = { left: 40, top: 20 };
        const labelBox = { width: 112, height: 26 };
        const hintBox = { x: 500, y: 24, width: 440, height: 40 };

        let inPointerMove = false;
        let wroteInMove = false;

        const counters = {
            rootRectReads: 0,
            labelReads: 0,
            labelOffsetPropReads: 0,
            hintReads: 0,
            hintOffsetHeightReads: 0,
            hintOffsetPropReads: 0,
            readAfterWriteCount: 0,
        };

        const markWrite = () => {
            if (inPointerMove) wroteInMove = true;
        };
        const markRead = () => {
            if (inPointerMove && wroteInMove) counters.readAfterWriteCount += 1;
        };

        for (const [prop, cssName] of [
            ['left', 'left'],
            ['top', 'top'],
            ['width', 'width'],
            ['height', 'height'],
            ['borderRadius', 'border-radius'],
        ] as const) {
            wrapStyleProp(cut.style, prop, cssName, markWrite);
        }
        wrapStyleProp(label.style, 'left', 'left', markWrite);
        wrapStyleProp(label.style, 'top', 'top', markWrite);
        wrapStyleProp(label.style, 'opacity', 'opacity', markWrite);
        wrapStyleProp(cross.style, 'transform', 'transform', markWrite);
        for (const span of Array.from(label.querySelectorAll('span'))) {
            wrapTextContent(span, markWrite);
        }

        layer.getBoundingClientRect = () => {
            markRead();
            counters.rootRectReads += 1;
            return {
                left: rootOrigin.left,
                top: rootOrigin.top,
                right: rootOrigin.left + 1440,
                bottom: rootOrigin.top + 900,
                width: 1440,
                height: 900,
                x: rootOrigin.left,
                y: rootOrigin.top,
                toJSON: () => ({}),
            } as DOMRect;
        };

        Object.defineProperties(label, {
            offsetWidth: {
                configurable: true,
                get() {
                    markRead();
                    counters.labelReads += 1;
                    counters.labelOffsetPropReads += 1;
                    return labelBox.width;
                },
            },
            offsetHeight: {
                configurable: true,
                get() {
                    markRead();
                    counters.labelOffsetPropReads += 1;
                    return labelBox.height;
                },
            },
        });

        Object.defineProperties(hint, {
            offsetLeft: {
                configurable: true,
                get() {
                    markRead();
                    counters.hintOffsetPropReads += 1;
                    return hintBox.x;
                },
            },
            offsetTop: {
                configurable: true,
                get() {
                    markRead();
                    counters.hintOffsetPropReads += 1;
                    return hintBox.y;
                },
            },
            offsetWidth: {
                configurable: true,
                get() {
                    markRead();
                    counters.hintReads += 1;
                    counters.hintOffsetPropReads += 1;
                    return hintBox.width;
                },
            },
            offsetHeight: {
                configurable: true,
                get() {
                    markRead();
                    counters.hintOffsetHeightReads += 1;
                    counters.hintOffsetPropReads += 1;
                    return hintBox.height;
                },
            },
        });

        const dispatchMove = (clientX: number, clientY: number) => {
            inPointerMove = true;
            wroteInMove = false;
            try {
                layer.dispatchEvent(pointer('pointermove', clientX, clientY));
            } finally {
                inPointerMove = false;
            }
        };

        return {
            layer,
            cut,
            label,
            hint,
            cross,
            rootOrigin,
            labelBox,
            hintBox,
            counters,
            onCommit,
            onCancel,
            dispatchMove,
        };
    }

    it('eliminates per-frame root/hint/label forced reflows and read-after-write thrashing across 60 drag moves while preserving rect, label, and hintEdge parity', async () => {
        const ctx = await mountInstrumented();
        const { layer, label, hint, rootOrigin, counters, onCommit, dispatchMove } = ctx;

        // Start drag at local (600, 420) => client (640, 440)
        await act(async () => {
            layer.dispatchEvent(pointer('pointerdown', rootOrigin.left + 600, rootOrigin.top + 420));
        });

        // Move #1 crosses gesture slop immediately and triggers setDragging(true).
        await act(async () => {
            dispatchMove(rootOrigin.left + 623, rootOrigin.top + 394);
        });

        // Moves #2..#57 drag upward into hint box (x in [500, 940), y in [24, 64)):
        // step 56 lands at y=64 (still top), step 57 lands at y=58 (flips hintEdge top -> bottom).
        await act(async () => {
            for (let step = 2; step <= 57; step += 1) {
                dispatchMove(rootOrigin.left + 620 + step * 3, rootOrigin.top + 400 - step * 6);
            }
        });

        // Moves #58..#60 continue dragging with hintEdge === 'bottom' to local (800, 40).
        await act(async () => {
            for (let step = 58; step <= 60; step += 1) {
                dispatchMove(rootOrigin.left + 620 + step * 3, rootOrigin.top + 400 - step * 6);
            }
        });

        // Release at local (800, 40) => client (840, 60)
        await act(async () => {
            layer.dispatchEvent(pointer('pointerup', rootOrigin.left + 800, rootOrigin.top + 40));
        });

        const totalForcedReads = counters.rootRectReads + counters.labelReads + counters.hintReads;
        console.log(
            'W100C7_DRAG60_METRICS',
            JSON.stringify({
                ...counters,
                totalForcedReads,
                hintTransform: hint.style.transform,
                labelLeft: label.style.left,
                labelTop: label.style.top,
            }),
        );

        // Exact functional parity: committed rect, flipped hintEdge transform, and label placement.
        expect(onCommit).toHaveBeenCalledExactlyOnceWith({
            kind: 'rect',
            rect: { x: 600, y: 420, width: 200, height: -380 },
            under: terminal,
        });
        // display.height (900) - hintTop (24) - HINT_EDGE_PT (24) - hintHeight (40) = 812px
        expect(hint.style.transform).toBe('translate(-50%, 812px)');
        // area = { x: 600, y: 40, width: 200, height: 380 }, corner = { x: 800, y: 40 }, label = 112x26
        expect(label.style.left).toBe('688px');
        expect(label.style.top).toBe('430px');

        // Cost contract: 1 root read, <= 2 hint reads, bounded label reads, zero read-after-write thrashing.
        expect(counters.rootRectReads).toBe(1);
        expect(counters.hintReads).toBeLessThanOrEqual(2);
        expect(counters.hintOffsetHeightReads).toBeLessThanOrEqual(2);
        expect(counters.labelReads).toBeLessThanOrEqual(4);
        expect(counters.readAfterWriteCount).toBe(0);
    });

    it('invalidates cached rootBounds and hintRect on window resize without reflowing during resize and uses fresh bounds on subsequent drag', async () => {
        const ctx = await mountInstrumented();
        const { layer, cross, hint, rootOrigin, hintBox, counters, onCommit, dispatchMove } = ctx;

        // First trace move populates rootBounds cache with initial origin (40, 20).
        await act(async () => {
            dispatchMove(rootOrigin.left + 200, rootOrigin.top + 200);
        });
        expect(counters.rootRectReads).toBe(1);
        expect(cross.style.transform).toBe('translate(189px, 189px)');

        // Resize changes root origin and hint geometry; resize handler must only invalidate (zero reflow).
        rootOrigin.left = 100;
        rootOrigin.top = 50;
        hintBox.x = 200;
        hintBox.y = 24;
        hintBox.width = 320;
        hintBox.height = 44;

        await act(async () => {
            window.dispatchEvent(new Event('resize'));
        });
        expect(counters.rootRectReads).toBe(1);
        expect(counters.hintReads).toBe(0);

        // Subsequent drag under the new origin (100, 50): local (250, 200) -> local (450, 40) crosses new hint box!
        await act(async () => {
            layer.dispatchEvent(pointer('pointerdown', rootOrigin.left + 250, rootOrigin.top + 200));
        });
        await act(async () => {
            for (let step = 1; step <= 10; step += 1) {
                dispatchMove(rootOrigin.left + 250 + step * 20, rootOrigin.top + 200 - step * 16);
            }
        });
        await act(async () => {
            layer.dispatchEvent(pointer('pointerup', rootOrigin.left + 450, rootOrigin.top + 40));
        });

        console.log(
            'W100C7_RESIZE_METRICS',
            JSON.stringify({
                ...counters,
                hintTransform: hint.style.transform,
            }),
        );

        // Exactly 1 fresh root read after resize (total 2), zero per-move reads during the 10-step drag.
        expect(counters.rootRectReads).toBe(2);
        expect(counters.hintReads).toBeLessThanOrEqual(2);
        expect(counters.readAfterWriteCount).toBe(0);
        // Exact post-resize local coordinates committed.
        expect(onCommit).toHaveBeenCalledExactlyOnceWith({
            kind: 'rect',
            rect: { x: 250, y: 200, width: 200, height: -160 },
            under: terminal,
        });
        // Uses fresh post-resize hintHeight (44): 900 - 24 - 24 - 44 = 808px
        expect(hint.style.transform).toBe('translate(-50%, 808px)');
    });

    it('uses ResizeObserver for label dimensions when available so 60 drag moves perform at most 1 synchronous label read and disconnects cleanly on unmount', async () => {
        const observed: Element[] = [];
        const disconnect = vi.fn();
        let activeCallback = null as ResizeObserverCallback | null;
        class FakeResizeObserver {
            callback: ResizeObserverCallback;
            constructor(callback: ResizeObserverCallback) {
                this.callback = callback;
                activeCallback = callback;
            }
            observe(target: Element) {
                observed.push(target);
            }
            unobserve() {}
            disconnect() {
                disconnect();
            }
        }
        globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

        const ctx = await mountInstrumented();
        const { layer, label, hint, rootOrigin, counters, onCommit, dispatchMove } = ctx;

        expect(observed).toContain(label);
        expect(observed).toContain(hint);

        await act(async () => {
            layer.dispatchEvent(pointer('pointerdown', rootOrigin.left + 600, rootOrigin.top + 420));
        });
        await act(async () => {
            dispatchMove(rootOrigin.left + 623, rootOrigin.top + 394);
        });
        await act(async () => {
            for (let step = 2; step <= 59; step += 1) {
                dispatchMove(rootOrigin.left + 620 + step * 3, rootOrigin.top + 400 - step * 6);
            }
        });

        // Simulate ResizeObserver reporting a wider label box (160x26); final move must use it with 0 extra offset reads.
        activeCallback?.(
            [{ target: label, borderBoxSize: [{ inlineSize: 160, blockSize: 26 }] } as unknown as ResizeObserverEntry],
            {} as ResizeObserver,
        );
        await act(async () => {
            dispatchMove(rootOrigin.left + 800, rootOrigin.top + 40);
        });

        await act(async () => {
            layer.dispatchEvent(pointer('pointerup', rootOrigin.left + 800, rootOrigin.top + 40));
        });

        expect(onCommit).toHaveBeenCalledExactlyOnceWith({
            kind: 'rect',
            rect: { x: 600, y: 420, width: 200, height: -380 },
            under: terminal,
        });
        // With ResizeObserver-reported width 160: x = 800 - 160 = 640px
        expect(label.style.left).toBe('640px');
        expect(counters.rootRectReads).toBe(1);
        expect(counters.labelReads).toBe(1);
        expect(counters.hintReads).toBeLessThanOrEqual(2);
        expect(counters.readAfterWriteCount).toBe(0);

        act(() => root?.unmount());
        root = null;
        expect(disconnect).toHaveBeenCalledTimes(1);
    });
});

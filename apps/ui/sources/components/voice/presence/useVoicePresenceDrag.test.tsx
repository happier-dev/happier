/**
 * @vitest-environment jsdom
 */
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit/hooks/renderHook';

const platformState = vi.hoisted(() => ({ os: 'web' }));
const springCalls = vi.hoisted(() => [] as unknown[]);
const timingCalls = vi.hoisted(() => [] as unknown[]);
const cancelled = vi.hoisted(() => [] as unknown[]);

vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    return {
        ...actual,
        Platform: {
            ...actual.Platform,
            get OS() {
                return platformState.os;
            },
        },
    };
});

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const base = createReanimatedModuleMock() as Record<string, unknown>;
    return {
        ...base,
        default: (base as { default?: unknown }).default,
        cancelAnimation: (value: unknown) => { cancelled.push(value); },
        withSpring: <T,>(value: T, config?: unknown): T => {
            springCalls.push(config);
            return value;
        },
        withTiming: <T,>(value: T, config?: unknown): T => {
            timingCalls.push(config);
            return value;
        },
    };
});

import { useVoicePresenceDrag } from '@/components/voice/presence/useVoicePresenceDrag';

function pointerEvent(type: string, x: number, y: number, timeStamp: number): MouseEvent {
    const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: x,
        clientY: y,
        screenX: x,
        screenY: y,
    });
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    return event;
}

describe('useVoicePresenceDrag reduced motion', () => {
    beforeEach(() => {
        platformState.os = 'web';
        springCalls.length = 0;
        timingCalls.length = 0;
        cancelled.length = 0;
    });

    it('re-grabs a settling spring from both displayed coordinates rather than its destination', async () => {
        const initialPoint = { x: 120, y: 200 };
        const hook = await renderHook(() => useVoicePresenceDrag({
            bounds: { minX: 12, maxX: 282, minY: 71, maxY: 394 },
            initialPoint, noDragRegions: [], onDragRelease: vi.fn(),
        }));
        const handle = document.createElement('div');
        handle.setAttribute('data-voice-orb', 'true');
        document.body.appendChild(handle);
        hook.getCurrent().dragTargetRef(handle as never);
        await act(async () => {
            handle.dispatchEvent(pointerEvent('pointerdown', 120, 200, 0));
            window.dispatchEvent(pointerEvent('pointermove', 150, 170, 20));
            window.dispatchEvent(pointerEvent('pointerup', 150, 170, 40));
        });
        // The OS animation is midway to a different destination on both axes.
        hook.getCurrent().translateX.value = 180;
        hook.getCurrent().translateY.value = 160;
        cancelled.length = 0;
        await act(async () => {
            handle.dispatchEvent(pointerEvent('pointerdown', 180, 160, 100));
            window.dispatchEvent(pointerEvent('pointermove', 185, 166, 120));
        });
        expect(hook.getCurrent().translateX.value).toBe(185);
        expect(hook.getCurrent().translateY.value).toBe(166);
        expect(cancelled).toContain(hook.getCurrent().translateX);
        expect(cancelled).toContain(hook.getCurrent().translateY);
        hook.getCurrent().dragTargetRef(null);
        handle.remove();
        await hook.unmount();
    });

    it('lets a tap finish without interrupting an in-flight web settle', async () => {
        const onDragRelease = vi.fn();
        const hook = await renderHook(() => useVoicePresenceDrag({
            bounds: { minX: 12, maxX: 282, minY: 71, maxY: 394 },
            initialPoint: { x: 120, y: 200 }, noDragRegions: [], onDragRelease,
        }));
        const handle = document.createElement('div');
        handle.setAttribute('data-voice-orb', 'true');
        document.body.appendChild(handle);
        hook.getCurrent().dragTargetRef(handle as never);
        try {
            await act(async () => {
                handle.dispatchEvent(pointerEvent('pointerdown', 120, 200, 0));
                window.dispatchEvent(pointerEvent('pointermove', 150, 170, 20));
                window.dispatchEvent(pointerEvent('pointerup', 150, 170, 40));
            });
            cancelled.length = 0;
            await act(async () => {
                handle.dispatchEvent(pointerEvent('pointerdown', 140, 180, 100));
                window.dispatchEvent(pointerEvent('pointerup', 140, 180, 120));
            });
            expect(cancelled).toHaveLength(0);
            expect(onDragRelease).toHaveBeenCalledTimes(1);
        } finally {
            hook.getCurrent().dragTargetRef(null);
            handle.remove();
            await hook.unmount();
        }
    });

    it.each(['web', 'ios'] as const)('stays in place once the press became something else on %s, and the next press drags again', async (os) => {
        platformState.os = os;
        const onDragRelease = vi.fn();
        const hook = await renderHook(() => useVoicePresenceDrag({
            bounds: { minX: 12, maxX: 282, minY: 71, maxY: 394 },
            initialPoint: { x: 120, y: 200 }, noDragRegions: [], onDragRelease, motionPolicy: 'snap',
        }));
        const at = () => [hook.getCurrent().translateX.value, hook.getCurrent().translateY.value];
        const handle = document.createElement('div');
        handle.setAttribute('data-voice-orb', 'true');
        document.body.appendChild(handle);
        if (os === 'web') hook.getCurrent().dragTargetRef(handle as never);
        const pan = () => (hook.getCurrent().gesture as unknown as { __handlers: Record<string, (...args: unknown[]) => void> }).__handlers;
        const fail = vi.fn();
        const press = {
            down: () => os === 'web' ? handle.dispatchEvent(pointerEvent('pointerdown', 120, 200, 0)) : pan().onBegin({ absoluteX: 120, absoluteY: 200 }),
            slide: () => os === 'web' ? window.dispatchEvent(pointerEvent('pointermove', 150, 170, 20))
                : (pan().onTouchesMove?.({ allTouches: [] }, { fail }), pan().onUpdate({ translationX: 30, translationY: -30 })),
            up: () => os === 'web' ? window.dispatchEvent(pointerEvent('pointerup', 150, 170, 40))
                : (pan().onEnd({ translationX: 30, translationY: -30, velocityX: 0, velocityY: 0 }), pan().onFinalize()),
        };
        try {
            await act(async () => { press.down(); hook.getCurrent().yieldPress(); press.slide(); });
            expect(at()).toEqual([120, 200]);
            if (os === 'ios') expect(fail).toHaveBeenCalled();
            await act(async () => { press.up(); });
            expect(at()).toEqual([120, 200]);
            expect(onDragRelease).not.toHaveBeenCalled();
            expect(hook.getCurrent().shouldSuppressPress()).toBe(false);

            await act(async () => { press.down(); press.slide(); });
            expect(at()).toEqual([150, 170]);
            await act(async () => { press.up(); });
            expect(onDragRelease).toHaveBeenCalledOnce();
        } finally {
            hook.getCurrent().dragTargetRef(null);
            handle.remove();
            await hook.unmount();
        }
    });

    it('keeps programmatic native placement after a tap', async () => {
        platformState.os = 'ios';
        const hook = await renderHook(() => useVoicePresenceDrag({
            bounds: { minX: 12, maxX: 282, minY: 71, maxY: 394 },
            initialPoint: { x: 120, y: 200 }, noDragRegions: [], onDragRelease: vi.fn(),
            motionPolicy: 'snap',
        }));
        try {
            const gesture = hook.getCurrent().gesture as unknown as {
                __handlers: Record<string, (...args: unknown[]) => void>;
            };
            await act(async () => { hook.getCurrent().moveTo({ x: 240, y: 100 }); });
            expect([hook.getCurrent().translateX.value, hook.getCurrent().translateY.value]).toEqual([240, 100]);
            await act(async () => {
                gesture.__handlers.onBegin({ absoluteX: 240, absoluteY: 100 });
                gesture.__handlers.onFinalize({}, false);
            });
            expect([hook.getCurrent().translateX.value, hook.getCurrent().translateY.value]).toEqual([240, 100]);
        } finally {
            await hook.unmount();
        }
    });

    it('snaps web lift and release while keeping pointer movement direct', async () => {
        const hook = await renderHook(() => useVoicePresenceDrag({
            bounds: { minX: 12, maxX: 282, minY: 71, maxY: 394 },
            initialPoint: { x: 120, y: 200 },
            noDragRegions: [],
            onDragRelease: vi.fn(),
            motionPolicy: 'snap',
        }));
        const handle = document.createElement('div');
        handle.setAttribute('data-voice-orb', 'true');
        document.body.appendChild(handle);
        hook.getCurrent().dragTargetRef(handle as never);

        await act(async () => {
            handle.dispatchEvent(pointerEvent('pointerdown', 120, 200, 0));
            window.dispatchEvent(pointerEvent('pointermove', 155, 180, 20));
        });
        expect(hook.getCurrent().translateX.value).toBe(155);
        expect(hook.getCurrent().translateY.value).toBe(180);
        expect(hook.getCurrent().dragProgress.value).toBe(1);

        await act(async () => {
            window.dispatchEvent(pointerEvent('pointerup', 155, 180, 40));
        });

        expect(springCalls).toHaveLength(0);
        expect(timingCalls).toHaveLength(0);
        expect(hook.getCurrent().dragProgress.value).toBe(0);

        hook.getCurrent().dragTargetRef(null);
        handle.remove();
        await hook.unmount();
    });

    it('does not attach or start the web pointer session while drag is disabled', async () => {
        const onDragRelease = vi.fn();
        const hook = await renderHook((enabled: boolean) => useVoicePresenceDrag({
            bounds: { minX: 12, maxX: 282, minY: 71, maxY: 394 },
            initialPoint: { x: 120, y: 200 },
            noDragRegions: [],
            onDragRelease,
            motionPolicy: 'snap',
            enabled,
        }), { initialProps: true });
        const handle = document.createElement('div');
        handle.setAttribute('data-voice-orb', 'true');
        document.body.appendChild(handle);
        const removeEventListener = vi.spyOn(handle, 'removeEventListener');
        hook.getCurrent().dragTargetRef(handle as never);

        // Expanded can be entered after a collapsed mount, so the transition must detach the
        // listener that was already live rather than only declining to attach a new one.
        await hook.rerender(false);
        expect(removeEventListener).toHaveBeenCalledWith('pointerdown', expect.any(Function));

        const pointerDown = pointerEvent('pointerdown', 120, 200, 0);
        await act(async () => {
            handle.dispatchEvent(pointerDown);
            window.dispatchEvent(pointerEvent('pointermove', 175, 150, 20));
            window.dispatchEvent(pointerEvent('pointerup', 175, 150, 40));
        });

        expect(pointerDown.defaultPrevented).toBe(false);
        expect(hook.getCurrent().translateX.value).toBe(120);
        expect(hook.getCurrent().translateY.value).toBe(200);
        expect(hook.getCurrent().dragProgress.value).toBe(0);
        expect(hook.getCurrent().shouldSuppressPress()).toBe(false);
        expect(onDragRelease).not.toHaveBeenCalled();

        hook.getCurrent().dragTargetRef(null);
        handle.remove();
        await hook.unmount();
    });

    it('releases the Island onto centre/top with the existing per-axis Companion springs', async () => {
        const onDragRelease = vi.fn();
        const hook = await renderHook(() => useVoicePresenceDrag({
            bounds: { minX: 12, maxX: 282, minY: 71, maxY: 394 },
            initialPoint: { x: 140, y: 150 },
            noDragRegions: [], onDragRelease, anchors: 'island',
        }));
        const handle = document.createElement('div');
        handle.setAttribute('data-voice-orb', 'true');
        document.body.appendChild(handle);
        hook.getCurrent().dragTargetRef(handle as never);
        await act(async () => {
            handle.dispatchEvent(pointerEvent('pointerdown', 140, 150, 0));
            window.dispatchEvent(pointerEvent('pointermove', 147, 90, 100));
            window.dispatchEvent(pointerEvent('pointerup', 147, 90, 500));
        });
        expect(hook.getCurrent().translateX.value).toBe(147);
        expect(hook.getCurrent().translateY.value).toBe(71);
        expect(onDragRelease).toHaveBeenCalledWith(expect.objectContaining({ point: { x: 147, y: 71 } }));
        expect(springCalls).toEqual([
            expect.objectContaining({ dampingRatio: 1, velocity: expect.any(Number) }),
            expect.objectContaining({ dampingRatio: 1, velocity: expect.any(Number) }),
        ]);
        hook.getCurrent().dragTargetRef(null);
        handle.remove();
        await hook.unmount();
    });
});

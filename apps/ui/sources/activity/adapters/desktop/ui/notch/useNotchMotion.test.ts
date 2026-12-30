import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';

import { useNotchMotion, type NotchMotionTarget } from './useNotchMotion';

// Drive the animation runtime's completion notifications independently, as it can finish an
// unchanged width before a height spring. The hook owns when native may shrink its window.
const springFinished = vi.hoisted(() => new Map<number, (finished: boolean) => void>());
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return {
        ...createReanimatedModuleMock(),
        withSpring: (value: number, _config: unknown, callback?: (finished: boolean) => void) => {
            if (callback) springFinished.set(value, callback);
            return value;
        },
    };
});

afterEach(() => {
    springFinished.clear();
    standardCleanup();
});

describe('notch motion', () => {
    it('delays the first reveal until the envelope fits and keeps open content visible while it grows', async () => {
        const present = vi.fn<(settled: boolean) => void>();
        const rest: NotchMotionTarget = {
            form: 'standard',
            body: { width: 220, height: 36 },
            centre: { x: 0, y: 0 },
            corner: 18,
            shoulder: 8,
            standardShown: true,
            openShown: false,
        };
        const open: NotchMotionTarget = {
            ...rest,
            form: 'open',
            body: { width: 464, height: 400 },
            standardShown: false,
            openShown: true,
        };
        const hook = await renderHook((target: NotchMotionTarget) => useNotchMotion({
            target,
            placementKey: 'left',
            reduceMotion: false,
            present,
        }), { initialProps: rest });
        const finishSize = async (target: NotchMotionTarget) => {
            await act(async () => {
                springFinished.get(target.body.width)?.(true);
                springFinished.get(target.body.height)?.(true);
            });
        };
        await hook.rerender(open);
        expect(hook.getCurrent().openOpacity.value).toBe(0);
        const firstFrame = { ...open, body: { ...open.body, height: 440 } };
        await hook.rerender(firstFrame);
        expect(hook.getCurrent().openOpacity.value).toBe(0);
        await finishSize(firstFrame);
        expect(hook.getCurrent().openOpacity.value).toBe(1);

        const grown = { ...open, body: { ...open.body, height: 520 } };
        await hook.rerender(grown);
        expect(hook.getCurrent().openOpacity.value).toBe(1);
        await finishSize(grown);
        expect(hook.getCurrent().openOpacity.value).toBe(1);
        await hook.unmount();
    });

    it('holds the native paint envelope until a height-only shrink finishes', async () => {
        const present = vi.fn<(settled: boolean) => void>();
        const open: NotchMotionTarget = {
            form: 'open',
            body: { width: 464, height: 780 },
            centre: { x: 0, y: 0 },
            corner: 24,
            shoulder: 8,
            standardShown: false,
            openShown: true,
        };
        const hook = await renderHook((target: NotchMotionTarget) => useNotchMotion({
            target,
            placementKey: 'left',
            reduceMotion: false,
            present,
        }), { initialProps: open });
        present.mockClear();
        springFinished.clear();

        await hook.rerender({ ...open, body: { ...open.body, height: 70 } });
        await act(async () => { springFinished.get(open.body.width)?.(true); });
        expect(present.mock.calls).toEqual([[false]]);

        await act(async () => { springFinished.get(70)?.(true); });
        expect(present.mock.calls).toEqual([[false], [true]]);
        await hook.unmount();
    });
});

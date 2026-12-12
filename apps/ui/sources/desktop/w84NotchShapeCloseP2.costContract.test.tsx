import * as React from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

const springCallbacks = vi.hoisted(() => [] as Array<() => void>);

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return {
        ...createReanimatedModuleMock(),
        withSpring: (value: number, _config: unknown, callback?: (finished?: boolean) => void) => {
            if (callback) springCallbacks.push(() => callback(true));
            return value;
        },
    };
});

vi.mock('react-native-svg', () => {
    const mk = (name: string) => (props: Record<string, unknown>) => React.createElement(name, props, props.children as React.ReactNode);
    return {
        default: mk('Svg'),
        Defs: mk('Defs'),
        LinearGradient: mk('LinearGradient'),
        RadialGradient: mk('RadialGradient'),
        Circle: mk('Circle'),
        G: mk('G'),
        Path: mk('Path'),
        Rect: mk('Rect'),
        Stop: mk('Stop'),
    };
});

vi.mock('@/hooks/ui/useReducedMotionPreference', async () => {
    const { createReducedMotionPreferenceModuleMock } = await import('@/dev/testkit/mocks/reducedMotionPreference');
    return createReducedMotionPreferenceModuleMock(() => false);
});

import { NotchShape, type NotchPresentFrame } from '@/activity/adapters/desktop/ui/notch/NotchShape';

afterEach(() => {
    springCallbacks.length = 0;
});

describe('W84 NotchShape close-cycle IPC contract', () => {
    it('closes from open to standard in one present(false) + one settled present(true) cycle without phantom re-trigger', () => {
        const frames: NotchPresentFrame[] = [];
        let reportStandardLayout: ((layout: { size: { width: number; height: number }; leadingWing: number; trailingWing: number }) => void) | null = null;
        let reportPanelHeight: ((height: number) => void) | null = null;

        const baseProps = {
            dock: 'top' as const,
            growth: { x: null, y: 'down' as const },
            anchorOffset: { x: 0, y: 0 },
            camera: null,
            renderStandard: (onLayout: (layout: { size: { width: number; height: number }; leadingWing: number; trailingWing: number }) => void) => {
                reportStandardLayout = onLayout;
                return null;
            },
            renderOpen: ({ onNaturalHeight }: { onNaturalHeight: (height: number) => void }) => {
                reportPanelHeight = onNaturalHeight;
                return null;
            },
            onTipPress: () => {},
            tipAccessibilityLabel: 'Activity',
            onPresent: (frame: NotchPresentFrame) => {
                frames.push(frame);
            },
        };

        let renderer!: ReturnType<typeof create>;
        act(() => {
            renderer = create(<NotchShape {...baseProps} form="open" />);
        });
        act(() => {
            reportStandardLayout?.({ size: { width: 120, height: 32 }, leadingWing: 0, trailingWing: 0 });
            reportPanelHeight?.(200);
        });
        act(() => {
            for (const cb of springCallbacks.splice(0)) cb();
        });

        frames.length = 0;
        springCallbacks.length = 0;

        act(() => {
            renderer.update(<NotchShape {...baseProps} form="standard" />);
        });
        act(() => {
            for (const cb of springCallbacks.splice(0)) cb();
        });
        act(() => {
            for (const cb of springCallbacks.splice(0)) cb();
        });

        expect(frames.map((f) => f.settled)).toEqual([false, true]);
        expect(frames[0]?.paintInsets.bottom).toBeGreaterThan(0);
        expect(frames[1]?.paintInsets).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });

        act(() => {
            renderer.unmount();
        });
    });
});

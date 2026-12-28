/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';
import { t } from '@/text';

const viewport = vi.hoisted(() => ({ width: 900, height: 320 }));
installPopoverCommonModuleMocks({
    reactNative: async () => ({
        ...await vi.importActual<typeof import('react-native-web')>('react-native-web'),
        useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
        Dimensions: {
            get: () => ({ ...viewport, scale: 1, fontScale: 1 }),
            addEventListener: () => ({ remove: () => {} }),
        },
    }),
});
vi.mock('react-native-reanimated', async (importOriginal) => {
    const reanimated = await importOriginal<typeof import('react-native-reanimated')>();
    const { View, ScrollView } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { ...reanimated, default: { ...reanimated.default, View, ScrollView } };
});
const { DateTimePickerPopover } = await import('./DateTimePickerPopover.web');
const { View } = await import('react-native');

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function scrollViewport(node: HTMLElement | null): HTMLElement | null {
    for (let parent = node?.parentElement; parent; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflowY === 'auto' || getComputedStyle(parent).overflowY === 'scroll') return parent;
    }
    return null;
}

describe('web date and time pickers at a central anchor', () => {
    it.each(['date', 'time'] as const)('keeps the last calendar row or Done reachable in the %s pane', async (mode) => {
        vi.useFakeTimers();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('innerHeight', viewport.height);
        vi.stubGlobal('innerWidth', viewport.width);
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        const onChange = vi.fn();
        const onDismiss = vi.fn();
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            return this.dataset.testid === 'picker-trigger'
                ? new DOMRect(300, 140, 180, 40)
                : new DOMRect(0, 0, mode === 'date' ? 344 : 280, 350);
        });
        function Harness() {
            const anchorRef = React.useRef<React.ComponentRef<typeof View>>(null);
            return <>
                <View ref={anchorRef} testID="picker-trigger" />
                <DateTimePickerPopover mode={mode} anchorRef={anchorRef} value={new Date(2026, 8, 11, 9, 25)}
                    accentColor="#888" onChange={onChange} onDismiss={onDismiss} />
            </>;
        }
        try {
            await act(async () => { root.render(<Harness />); });
            await act(async () => { await vi.advanceTimersByTimeAsync(400); });
            const panel = document.querySelector<HTMLElement>('[id^="popover-"]')!;
            expect(panel.style.opacity).toBe('1');
            const calendarDay = panel.querySelector<HTMLElement>('[data-testid="date-time-picker-calendar-day-2026-10-11"]');
            const picker = panel.querySelector<HTMLElement>(`[data-testid="date-time-picker-${mode}-picker"]`);
            const scroll = scrollViewport(picker);
            expect(scroll).not.toBeNull();
            expect(Number.parseFloat(panel.style.top)).toBeLessThan(140);
            if (mode === 'date') {
                expect(calendarDay).not.toBeNull();
                expect(scroll?.contains(calendarDay)).toBe(true);
                await act(async () => calendarDay?.click());
                expect(onChange).toHaveBeenCalledWith(new Date(2026, 9, 11, 9, 25));
            } else {
                const done = Array.from(panel.querySelectorAll<HTMLElement>('[role="button"],button'))
                    .find(button => button.textContent === t('common.done'));
                expect(done).toBeDefined();
                expect(scroll?.contains(done ?? null)).toBe(false);
                await act(async () => done?.click());
            }
            expect(onDismiss).toHaveBeenCalledOnce();
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
});

/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));

// Viewport dimensions are the platform boundary; the real RNW, Popover and submenu placement run below it.
vi.mock('react-native', async () => ({
    ...(await vi.importActual<typeof import('react-native-web')>('react-native-web')),
    useWindowDimensions: () => viewport,
    Dimensions: { get: () => viewport, addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { View } = await import('react-native');
const { AgentInputSelectionPopover } = await import('./AgentInputSelectionPopover');
const { AgentInputActionMenuSubmenuContext } = await import('./agentInputActionMenuSubmenu');

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

// The Home composer at 1440×900 (PC-DESIGN-ACCEPT-1215 `32-auto-open-1440`): the + menu ends at x 851.
const RECTS: Readonly<Record<string, readonly [number, number, number, number]>> = {
    plus: [532, 508, 34, 32],
    'automations-row': [533, 380, 318, 36],
    'agent-input-selection-surface': [532, 56, 319, 452],
};
const SENTENCE_WIDTH = 432;

it('opens a + menu row\'s picker beside its row at its own width, not within the menu it belongs to', async () => {
    vi.useFakeTimers();
    // jsdom has no layout: window rects are the measured boundary.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const rect = RECTS[this.dataset.testid ?? ''];
        return rect ? new DOMRect(...rect) : new DOMRect(0, 0, SENTENCE_WIDTH, 300);
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const submenu = { title: 'Automations', returnToMenu: () => {}, onSurfacePointerChange: () => {} };
    function Harness() {
        const plus = React.useRef<React.ComponentRef<typeof View>>(null);
        const row = React.useRef<React.ComponentRef<typeof View>>(null);
        const [pickerOpen, setPickerOpen] = React.useState(false);
        return <>
            <View ref={plus} testID="plus" />
            <AgentInputSelectionPopover open anchorRef={plus} maxWidthCap={319} onRequestClose={() => {}}>
                {() => <>
                    <View ref={row} testID="automations-row" />
                    <button data-testid="open-picker" onClick={() => setPickerOpen(true)} />
                    {pickerOpen ? <AgentInputActionMenuSubmenuContext.Provider value={submenu}>
                        <AgentInputSelectionPopover open anchorRef={row} maxWidthCap={SENTENCE_WIDTH} maxHeightCap={640} onRequestClose={() => {}}>
                            {() => <View testID="automation-sentence" />}
                        </AgentInputSelectionPopover>
                    </AgentInputActionMenuSubmenuContext.Provider> : null}
                </>}
            </AgentInputSelectionPopover>
        </>;
    }
    const pickerTrigger = () => document.querySelector<HTMLElement>('[data-testid="open-picker"]');
    const panel = (element: Element | null) => element?.closest<HTMLElement>('[id^="popover-"]') ?? null;
    const advancePlacement = async () => {
        for (let frame = 0; frame < 20; frame++) await act(async () => { await vi.advanceTimersByTimeAsync(16); });
    };
    try {
        await act(async () => root.render(<Harness />));
        await advancePlacement();
        expect(panel(pickerTrigger())?.style.opacity, 'the menu is placed before opening its picker').toBe('1');
        await act(async () => { pickerTrigger()!.click(); });
        await advancePlacement();
        const submenuPanel = panel(document.querySelector('[data-testid="automation-sentence"]'));
        expect(submenuPanel?.style.opacity, 'the submenu is placed').toBe('1');
        const [x, , width] = RECTS['automations-row']!;
        expect(Number.parseFloat(submenuPanel!.style.left)).toBeGreaterThanOrEqual(x + width);
        expect(Number.parseFloat(submenuPanel!.style.width)).toBe(SENTENCE_WIDTH);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

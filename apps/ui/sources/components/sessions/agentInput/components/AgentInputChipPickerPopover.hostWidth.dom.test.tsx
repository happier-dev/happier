/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));

// Viewport dimensions are the platform boundary; the real RNW, Popover, composer column bound and picker run below it.
vi.mock('react-native', async () => ({
    ...(await vi.importActual<typeof import('react-native-web')>('react-native-web')),
    useWindowDimensions: () => viewport,
    Dimensions: { get: () => viewport, addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// react-dom mounts the picker's Animated hosts: give them the platform's own, which flatten styles as a browser does.
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());

const { TextInput, View } = await import('react-native');
const { AgentInputChipPickerPopover } = await import('./AgentInputChipPickerPopover');
const { AgentInputPopoverColumnContext } = await import('../selection/useAgentInputPopoverLayout');

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const AGENTS = ['claude', 'codex', 'cursor'].map((id) => ({
    id, label: id, detailTitle: id, detailContent: <View testID={`models-${id}`} />,
}));

/** Opens the Agent picker from a chip in a composer column of `columnWidth`, in a 1440 × 900 window. */
async function openPickerInColumn(columnWidth: number): Promise<'rail' | 'strip'> {
    vi.useFakeTimers();
    const columnX = viewport.width - columnWidth - 20;
    const rects: Readonly<Record<string, readonly [number, number, number, number]>> = {
        'composer-column': [columnX, 480, columnWidth, 400],
        'agent-chip': [columnX + 12, 840, 96, 28],
    };
    // jsdom has no layout: window rects are the measured boundary.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const rect = rects[this.dataset.testid ?? ''];
        return rect ? new DOMRect(...rect) : new DOMRect(0, 0, columnWidth, 400);
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    function Composer() {
        const column = React.useRef<React.ComponentRef<typeof View>>(null);
        const chip = React.useRef<React.ComponentRef<typeof View>>(null);
        return <AgentInputPopoverColumnContext.Provider value={column}>
            <View ref={column} testID="composer-column"><View ref={chip} testID="agent-chip" /></View>
            <AgentInputChipPickerPopover open anchorRef={chip} title="" options={AGENTS} selectedOptionId="claude"
                onSelect={() => {}} onRequestClose={() => {}} detailContentOwnsScroll maxWidthCap={720} maxHeightCap={640} />
        </AgentInputPopoverColumnContext.Provider>;
    }
    try {
        await act(async () => root.render(<Composer />));
        for (let frame = 0; frame < 20; frame++) await act(async () => { await vi.advanceTimersByTimeAsync(16); });
        const picker = document.querySelector<HTMLElement>('[data-testid="agent-input-chip-picker"]');
        expect(picker?.closest<HTMLElement>('[id^="popover-"]')?.style.opacity, 'the picker is placed').toBe('1');
        const rail = document.querySelector('[data-testid="agent-input-chip-picker.option-rail-scroll"]') !== null;
        const strip = document.querySelector('[data-testid="agent-input-chip-picker.top-selector"]') !== null;
        expect(rail, 'exactly one way to switch Agents').not.toBe(strip);
        return rail ? 'rail' : 'strip';
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
}

// VISUAL-CHECK p148 row 104: Side Chat's composer at 1440 squeezed the Agent rail to about 120 px ("C…", "C…", "C…").
it('sets Agents in the strip inside a narrow composer column and in the rail inside a wide one, in the same window', async () => {
    expect(await openPickerInColumn(360)).toBe('strip');
    expect(await openPickerInColumn(900)).toBe('rail');
});

it("takes what a person types on the rail or a model into the shown Agent's search", async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const searchable = ['claude', 'codex'].map((id) => ({ id, label: id, detailTitle: id,
        detailContent: <TextInput testID={`search-${id}`} /> }));
    function Composer() {
        const chip = React.useRef<React.ComponentRef<typeof View>>(null);
        return <View><View ref={chip} testID="agent-chip" />
            <AgentInputChipPickerPopover open anchorRef={chip} title="" options={searchable} selectedOptionId="codex"
                onSelect={() => {}} onRequestClose={() => {}} detailContentOwnsScroll maxWidthCap={720} maxHeightCap={640} /></View>;
    }
    const press = (init: KeyboardEventInit) => act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    });
    try {
        await act(async () => root.render(<Composer />));
        const rail = document.querySelector<HTMLElement>('[data-testid="agent-input-chip-picker.option:claude"]')!;
        const search = document.querySelector<HTMLElement>('[data-testid="search-codex"]')!;
        rail.focus();
        for (const shortcut of [{ key: 'k', metaKey: true }, { key: ' ' }, { key: 'Tab' }]) {
            await press(shortcut);
            expect(document.activeElement).not.toBe(search);
        }
        rail.focus();
        await press({ key: 's' });
        expect(document.activeElement).toBe(search);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

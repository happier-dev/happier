// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Dimensions, Text, View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { WidgetFrame } from './WidgetFrame';

vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
const device = vi.hoisted(() => ({ appearance: 'light' as 'light' | 'dark' }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { darkTheme } = await import('@/theme');
    const light = await createUnistylesMock();
    const dark = await createUnistylesMock({ theme: darkTheme, rt: { themeName: 'dark', colorScheme: 'dark' } });
    return { ...light, useUnistyles: () => (device.appearance === 'light' ? light : dark).useUnistyles() };
});

installWebLayoutBridge();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each([390, 1440])('right-aligns the Machine action in the title row at %i px', async width => {
    const header = await import('./widgetFrameHeaderBinding');
    const { WidgetFrameBodyMetaContext } = await import('./widgetFrameBodyCaption');
    const { SelectionListFilterChip } = await import('@/components/ui/selectionList');
    const open = () => {};
    function Body() {
        const binding = header.useWidgetFrameHeaderBinding();
        const input = { line: null, actions: null, caption: 'PRs & Issues', open, openAttention: '5 need you' };
        return <>
            <header.WidgetFrameHeaderAction>{() => <SelectionListFilterChip filter={{
                id: 'run-on', label: 'Run on', valueLabel: 'Studio Mac', testID: 'machine-chip',
                options: [{ id: 'studio', label: 'Studio Mac' }], onChange: () => {},
            }} />}</header.WidgetFrameHeaderAction>
            {binding?.renderPaneHeader(input)}
            <View testID="source-attention"><Text>Could not read ledger</Text></View>
        </>;
    }
    function Placement() {
        const [meta, setMeta] = React.useState<React.ReactNode>(null);
        return <WidgetFrameBodyMetaContext.Provider value={setMeta}>
            <WidgetFrame testID="triage-frame" placement="home" frameStyle="card" title="New for you"
                source="PRs & Issues" meta={meta} body={{ kind: 'content', children: <Body /> }} />
        </WidgetFrameBodyMetaContext.Provider>;
    }
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    container.style.width = `${width}px`;
    try {
        await act(async () => root.render(<Placement />));
        const layout = await measureWebLayout(container, { viewport: { width, height: 800 }, settle: replay => act(replay) });
        const chip = layout.rect('machine-chip');
        const title = layout.rect('triage-frame.title');
        const notice = layout.rect('source-attention');
        expect(chip.left).toBeGreaterThan(title.left);
        expect(chip.top).toBeLessThan(title.bottom);
        expect(chip.bottom).toBeGreaterThan(title.top);
        expect(chip.bottom).toBeLessThanOrEqual(notice.top);
        expect(chip.right).toBeCloseTo(notice.right, 0);
        expect(chip.receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it.each(['light', 'dark'] as const)('keeps the held height when short phone captions settle inline in %s', async appearance => {
    const width = 390;
    const height = 844;
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
    device.appearance = appearance;
    const container = document.createElement('div');
    document.body.append(container);
    container.style.width = `${width}px`;
    const root = createRoot(container);
    const cards = [
        { id: 'plan-fit', title: 'Plan fit', caption: 'Plans', held: 18, settled: 32 },
        { id: 'human-loop', title: 'Human loop', caption: 'Steering by Agent', held: 18, settled: 34 },
        { id: 'planet', title: 'Your planet', caption: 'Last 30 days', held: 324, settled: 324 },
    ];
    const render = (settled: boolean) => root.render(<View>
        {cards.map(card => <WidgetFrame key={card.id} testID={card.id} placement="companion" frameStyle="plain"
            pageSection sourceHeld title={card.title} source={settled ? card.caption : undefined} bodyHeight="content"
            body={{ kind: 'content', children: <View testID={`${card.id}.data`}
                style={{ height: settled ? card.settled : card.held }} /> }} />)}
        <View testID="below-cards" style={{ height: 20 }} />
    </View>);
    const viewport = { width, height };
    try {
        await act(async () => render(false));
        const held = await measureWebLayout(container, { viewport, settle: replay => act(replay) });
        await act(async () => render(true));
        // The fit callback reads a parent-relative offset. The bridge only supplies page coordinates.
        const settled = await measureWebLayout(container, { viewport });
        for (const card of cards) {
            const title = settled.rect(`${card.id}.title`);
            const caption = settled.rect(`${card.id}.source`);
            expect(caption.top).toBeLessThan(title.bottom);
            expect(caption.left).toBeGreaterThan(title.left);
            expect(settled.rect(`${card.id}.data`).height).toBe(card.settled);
            expect.soft(settled.rect(card.id).height, card.title).toBe(held.rect(card.id).height);
        }
        expect(settled.rect('below-cards').top).toBe(held.rect('below-cards').top);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        device.appearance = 'light';
        dimensions.mockRestore();
    }
});

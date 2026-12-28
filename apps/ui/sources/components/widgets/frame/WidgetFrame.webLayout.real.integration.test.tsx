// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Dimensions, Text, View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { WidgetFrame } from './WidgetFrame';

vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
const device = vi.hoisted(() => ({ appearance: 'light' as 'light' | 'dark' }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { darkTheme } = await import('@/theme');
    const light = await createUnistylesMock();
    const dark = await createUnistylesMock({ theme: darkTheme, rt: { themeName: 'dark', colorScheme: 'dark' } });
    return { ...light, useUnistyles: () => (device.appearance === 'light' ? light : dark).useUnistyles() };
});

// A fitting caption reads its position, and a browser reports no box that only moved.
installWebLayoutBridge({ sizeChangesOnly: true });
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

it.each([[390, 322, 'Analytics view', 'Studio Mac for Product Analytics'], [390, 366, 'Design panel', 'NLDW3-5-36-33'],
    // A Session Board in a desktop side pane: the window is wide, the card is not.
    [1440, 284, 'Design panel', 'NLDW3-5-36-33'], [1440, 284, 'Analytics view', 'Studio Mac for Product Analytics']])('gives a narrow Board title the row when a named Machine takes too much space (%i px window, %i px card, %s)', async (width, cardWidth, frameTitle, machineName) => {
    const height = 844;
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
    const { WidgetFrameHeaderAction } = await import('./widgetFrameHeaderBinding');
    const { SelectionListFilterChip } = await import('@/components/ui/selectionList');
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<View style={{ width: cardWidth }}><WidgetFrame testID="board-view" placement="board" narrow={width > cardWidth * 2} frameStyle="card"
            title={frameTitle} menu={<View testID="board-view-menu" style={{ width: 60, height: 28 }} />} body={{ kind: 'content', children: (
                <WidgetFrameHeaderAction>{() => <SelectionListFilterChip filter={{ id: 'run-on', label: 'Run on',
                    valueLabel: machineName, testID: 'board-machine-chip',
                    options: [{ id: 'studio', label: machineName }], onChange: () => {},
                }} />}</WidgetFrameHeaderAction>
            ) }} /></View>));
        const layout = await measureWebLayout(container, { viewport: { width, height }, settle: replay => act(replay) });
        expect(layout.rect('board-view').width).toBe(cardWidth);
        const title = layout.rect('board-view.title');
        const chip = layout.rect('board-machine-chip');
        expect(chip.top).toBeGreaterThanOrEqual(title.bottom);
        expect(chip.receivesPointer).toBe(true);
        // A long Machine name shortens inside the card; the ⋯ stands where it does in a card without the chip.
        expect(chip.right).toBeLessThanOrEqual(layout.rect('board-view').right);
        const menu = layout.rect('board-view-menu');
        expect(layout.rect('board-view').right - menu.right).toBeLessThanOrEqual(17);
        expect(menu.top).toBeLessThan(title.top + 20);
        expect(menu.bottom).toBeLessThanOrEqual(chip.top);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        dimensions.mockRestore();
    }
});

// A Project page's side column on a desktop: the range and the Machine left "Heap used" no room at all.
it.each([[272, 'Heap used'], [272, 'p95 request time'], [360, 'Heap used']])('keeps a desktop card\'s name when its body lends a range and a Machine choice (%i px card, %s)', async (cardWidth, name) => {
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 844, scale: 1, fontScale: 1 });
    const { WidgetFrameHeaderAction } = await import('./widgetFrameHeaderBinding');
    const { SelectionListFilterChip } = await import('@/components/ui/selectionList');
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const render = (picker: boolean) => root.render(<View style={{ width: cardWidth }}><WidgetFrame testID="metric" placement="home" frameStyle="card" mark="chart-line"
        title={name} source="Liveapp Walk 4 · Production" meta="last 24 h" menu={<View testID="metric-menu" style={{ width: 32, height: 28 }} />}
        body={{ kind: 'content', children: picker ? <WidgetFrameHeaderAction>{() => <SelectionListFilterChip filter={{
            id: 'run-on', label: 'Run on', valueLabel: 'NLDW6-3-11-20', testID: 'metric-machine',
            options: [{ id: 'one', label: 'NLDW6-3-11-20' }], onChange: () => {},
        }} />}</WidgetFrameHeaderAction> : <View /> }} /></View>);
    const measure = () => measureWebLayout(container, { viewport: { width: 1440, height: 844 }, settle: replay => act(replay) });
    try {
        await act(async () => render(true));
        const layout = await measure();
        const card = layout.rect('metric');
        const title = layout.rect('metric.title');
        expect(title.width).toBeGreaterThan(40);
        expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth! + 1);
        for (const id of ['metric-machine', 'metric.meta']) expect(layout.rect(id).top, id).toBeGreaterThanOrEqual(title.bottom);
        expect(layout.rect('metric-machine').right).toBeLessThanOrEqual(card.right);
        const menu = layout.rect('metric-menu');
        expect(menu.right).toBeLessThanOrEqual(card.right);
        expect(menu.top).toBeLessThan(title.bottom);
        // The range alone leaves the name its room, so it stays on the title's line.
        await act(async () => render(false));
        const words = await measure();
        expect(words.rect('metric.meta').top).toBeLessThan(words.rect('metric.title').bottom);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        dimensions.mockRestore();
    }
});

it.each([[408, false], [700, true]])('shows the name beside a desktop title whole or not at all (%i px card)', async (cardWidth, shown) => {
    const name = 'Conversation Channels';
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 844, scale: 1, fontScale: 1 });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<View style={{ width: cardWidth }}><WidgetFrame testID="channels" placement="board" frameStyle="card" title="Channels"
            source={name} meta={<View style={{ width: 166, height: 32 }} />} menu={<View style={{ width: 60, height: 28 }} />}
            body={{ kind: 'content', children: <View /> }} /></View>));
        const layout = await measureWebLayout(container, { viewport: { width: 1440, height: 844 }, settle: replay => act(replay) });
        const title = layout.rect('channels.title');
        const source = layout.rect('channels.source');
        // Whole: every word is drawn. Not there: it lies past the title's one line, which clips it.
        expect(source.scrollWidth).toBeLessThanOrEqual(source.clientWidth! + 1);
        expect(source.top < title.bottom).toBe(shown);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        dimensions.mockRestore();
    }
});

// Owner ruling 12-14 (A, USAGE-DESIGN-ACCEPT-335-1213): a phone frame holds no caption line. A caption arrives when its
// body mounts; one that fits sits on the title line and moves nothing, one that wraps grows the frame once, then.
it.each(['light', 'dark'] as const)('holds no phone caption line: a fitting caption adds no room, a wrapping one grows its frame once in %s', async appearance => {
    const width = 390;
    const height = 844;
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
    device.appearance = appearance;
    const container = document.createElement('div');
    document.body.append(container);
    container.style.width = `${width}px`;
    const root = createRoot(container);
    const cards = [
        { id: 'plan-fit', title: 'Plan fit', caption: 'Plans', held: 18, settled: 32, wraps: false },
        { id: 'human-loop', title: 'Human loop', caption: 'Steering by Agent across every connected Machine this week', held: 18, settled: 34, wraps: true },
        { id: 'planet', title: 'Your planet', caption: 'Last 30 days', held: 324, settled: 324, wraps: false },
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
        const before = await measureWebLayout(container, { viewport, settle: replay => act(replay) });
        await act(async () => render(true));
        const after = await measureWebLayout(container, { viewport, settle: replay => act(replay) });
        let moved = 0;
        for (const card of cards) {
            expect(container.querySelector(`[data-testid="${card.id}.source.held"]`), card.title).toBeNull();
            const chrome = (layout: typeof before) => layout.rect(card.id).height - layout.rect(`${card.id}.data`).height;
            const title = after.rect(`${card.id}.title`);
            const caption = after.rect(`${card.id}.source`);
            expect(after.rect(`${card.id}.data`).height).toBe(card.settled);
            if (card.wraps) {
                expect(caption.top, card.title).toBeGreaterThanOrEqual(title.bottom);
                expect(chrome(after) - chrome(before), card.title).toBeGreaterThan(0);
            } else {
                expect(caption.top, card.title).toBeLessThan(title.bottom);
                expect(caption.left, card.title).toBeGreaterThan(title.left);
                expect(chrome(after), card.title).toBeCloseTo(chrome(before), 1);
            }
            moved += after.rect(card.id).height - before.rect(card.id).height;
        }
        // The page below moves by what the bodies grew plus the one wrapped caption, and by nothing else.
        expect(after.rect('below-cards').top - before.rect('below-cards').top).toBeCloseTo(moved, 1);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        device.appearance = 'light';
        dimensions.mockRestore();
    }
});

// USAGE-DESIGN-ACCEPT-335-1213 (D7, D8, D9 on this flow): a Usage body with cached data names its source when it mounts.
// A cold phone load must end where the same page resized from desktop does, with no held caption line left under it.
// D11 (Usage Limits at 390): a wrapping caption moves under the whole header however the frame reached its width, even
// when its one layout event arrives before the frame knows that width.
it.each([
    { fit: 'fits the title line', title: 'Projects', caption: 'Last 7 days', metaWidth: 0, wraps: false },
    { fit: 'wraps', title: 'Plan limits', caption: 'every plan · longest window', metaWidth: 180, wraps: true },
])('ends a cold phone frame at the height of the same frame resized from desktop when its caption $fit', async ({ title, caption: named, metaWidth, wraps }) => {
    const desktop = { width: 1440, height: 900 };
    const viewport = { ...desktop };
    const dimensions = vi.spyOn(Dimensions, 'get').mockImplementation(() => ({ ...viewport, scale: 1, fontScale: 1 }));
    const resizeListeners = new Set<() => void>();
    const follow = vi.spyOn(Dimensions, 'addEventListener').mockImplementation(((_type: string, listener: () => void) => {
        resizeListeners.add(listener);
        return { remove: () => { resizeListeners.delete(listener); } };
    }) as unknown as typeof Dimensions.addEventListener);
    const { WidgetFrameBodyCaptionContext, useWidgetFrameBodyCaption } = await import('./widgetFrameBodyCaption');
    function CachedBody() {
        useWidgetFrameBodyCaption(named);
        return <View testID="work.data" style={{ height: 253 }} />;
    }
    // The area's wiring (WidgetArea): the lent caption is host state, held under the title until the body names it.
    function Area() {
        const [caption, setCaption] = React.useState<string | null>(null);
        const body = React.useMemo(() => ({ kind: 'content' as const, children: (
            <WidgetFrameBodyCaptionContext.Provider value={setCaption}><CachedBody /></WidgetFrameBodyCaptionContext.Provider>
        ) }), []);
        return <View>
            <WidgetFrame testID="work" placement="companion" frameStyle="plain" pageSection sourceHeld title={title}
                meta={metaWidth > 0 ? <View style={{ width: metaWidth, height: 16 }} /> : undefined} source={caption ?? undefined} bodyHeight="content" body={body} />
            <View testID="below-work" style={{ height: 20 }} />
        </View>;
    }
    const mount = () => {
        const container = document.createElement('div');
        document.body.append(container);
        container.style.width = `${viewport.width}px`;
        return { container, root: createRoot(container) };
    };
    const phone = { width: 390, height: 844 };
    const resized = mount();
    let cold: ReturnType<typeof mount> | null = null;
    try {
        await act(async () => resized.root.render(<Area />));
        await measureWebLayout(resized.container, { viewport: desktop, settle: replay => act(replay) });
        Object.assign(viewport, phone);
        resized.container.style.width = `${phone.width}px`;
        await act(async () => resizeListeners.forEach(listener => listener()));
        const fromDesktop = await measureWebLayout(resized.container, { viewport: phone, settle: replay => act(replay) });

        cold = mount();
        // A browser lays out and paints the mounting render before it runs passive effects; act would run them first.
        flushSync(() => cold!.root.render(<Area />));
        const coldLoad = await measureWebLayout(cold.container, { viewport: phone, settle: replay => act(replay) });

        for (const [name, layout] of Object.entries({ coldLoad, fromDesktop })) {
            // Under the whole header the caption has left the title's column; wrapped inside it, it stays there.
            expect.soft(layout.rects.has('work.sourceSlot'), name).toBe(!wraps);
            expect(layout.rect('work.source').top >= layout.rect('work.title').bottom, name).toBe(wraps);
            expect(layout.rect('work.data').height).toBe(253);
        }
        expect(fromDesktop.rect('work.header').height).toBeCloseTo(coldLoad.rect('work.header').height, 1);
        expect(coldLoad.rect('work').height).toBeCloseTo(fromDesktop.rect('work').height, 1);
        expect(coldLoad.rect('below-work').top).toBeCloseTo(fromDesktop.rect('below-work').top, 1);
    } finally {
        await act(async () => resized.root.unmount());
        resized.container.remove();
        if (cold) {
            const { root, container } = cold;
            await act(async () => root.unmount());
            container.remove();
        }
        follow.mockRestore();
        dimensions.mockRestore();
    }
});

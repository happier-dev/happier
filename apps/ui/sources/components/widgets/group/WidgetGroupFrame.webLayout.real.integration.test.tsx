// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Dimensions, View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { resolveWidgetGroupColumns } from '@happier-dev/plugin-ui/presentation';

import { CardGrid, CardGridCell } from '@/components/ui/cardGrid/CardGrid';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { useWidgetBodyLastHeight } from '@/components/widgets/frame/widgetFrameBody';
import { createNearViewportTracker, useMeasuredNearViewport } from '@/components/widgets/nearViewport';
import { useDeviceType } from '@/utils/platform/responsive';
import { WidgetGroupFrame } from './WidgetGroupFrame';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock(),
);
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

installWebLayoutBridge();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('stacks the columns of a full group whose own place is too narrow for two, whatever the window is', async () => {
    const viewport = { width: 1440, height: 800 };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const cells = [{ id: 'daily', columnSpan: 1, rowSpan: 2 }, { id: 'summary', columnSpan: 1, rowSpan: 2 }];
    const render = (width: number) => root.render(
        <View style={{ width }}>
            <WidgetGroupFrame testID="overview" group={{ id: 'overview', width: 'full', frameStyle: 'card', dividers: 'hairline' }}
                placement="board" cells={cells} columns={2} customizing={false} title={null} accessibilityLabel="Overview"
                renderChild={id => <View testID={id} style={{ height: 80 }} />} />
        </View>,
    );
    const at = async (width: number) => {
        await act(async () => render(width));
        return measureWebLayout(container, { viewport, settle: replay => act(replay) });
    };
    try {
        const wide = await at(900);
        expect(wide.rect('summary').top).toBe(wide.rect('daily').top);
        const narrow = await at(270);
        expect(narrow.rect('summary').top).toBeGreaterThan(narrow.rect('daily').bottom - 1);
        expect(narrow.rect('summary').left).toBe(narrow.rect('daily').left);
        const again = await at(900);
        expect(again.rect('summary').top).toBe(again.rect('daily').top);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('keeps an unchanged grouped widget at its held height when the widget below it grows', async () => {
    const viewport = { width: 1200, height: 800 };
    const container = document.createElement('div');
    container.style.width = `${viewport.width}px`;
    document.body.append(container);
    const root = createRoot(container);
    const cells = [
        { id: 'daily', columnSpan: 1, rowSpan: 4 },
        { id: 'summary', columnSpan: 1, rowSpan: 2 },
        { id: 'capacity', columnSpan: 1, rowSpan: 2 },
    ];
    const render = (capacityHeight: number) => root.render(
        <WidgetGroupFrame testID="overview" group={{ id: 'overview', frameStyle: 'card', dividers: 'hairline' }}
            placement="board" cells={cells} columns={2} customizing={false} title={null} accessibilityLabel="Overview"
            renderChild={id => (
                <WidgetFrame testID={id} placement="board" frameStyle="plain" title={id}
                    grouped fill bodyHeight="content" body={{ kind: 'content', children: (
                        <View testID={`${id}.content`} style={{ height: id === 'daily' ? 360 : id === 'summary' ? 156 : capacityHeight }} />
                    ) }} />
            )}
        />,
    );
    try {
        await act(async () => render(44));
        const held = await measureWebLayout(container, { viewport, settle: replay => act(replay) });
        await act(async () => render(236));
        const settled = await measureWebLayout(container, { viewport, settle: replay => act(replay) });
        expect(held.rect('daily').left).toBeLessThan(held.rect('summary').left);
        expect(held.rect('summary').left).toBe(held.rect('capacity').left);
        expect(settled.rect('capacity.content').height).toBeGreaterThan(held.rect('capacity.content').height);
        expect(settled.rect('summary.content').height).toBe(held.rect('summary.content').height);
        expect.soft(settled.rect('summary').height).toBe(held.rect('summary').height);
        expect.soft(settled.rect('capacity').top).toBe(held.rect('capacity').top);
        expect(settled.rect('daily').bottom).toBeCloseTo(settled.rect('capacity').bottom, 0);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('keeps already-open widget bodies in the grid and the group below the build window during a resize', async () => {
    let viewport = { width: 1440, height: 900 };
    const dimensions = vi.spyOn(Dimensions, 'get').mockImplementation(() => ({ ...viewport, scale: 1, fontScale: 1 }));
    const listeners = new Set<() => void>();
    const addPlatformListener = Dimensions.addEventListener.bind(Dimensions);
    const dimensionEvents = vi.spyOn(Dimensions, 'addEventListener').mockImplementation((event, listener) => {
        const notify = () => listener({ window: Dimensions.get('window'), screen: Dimensions.get('screen') });
        listeners.add(notify);
        const subscription = addPlatformListener(event, () => {});
        const remove = subscription.remove.bind(subscription);
        return Object.assign(subscription, { remove: () => { listeners.delete(notify); remove(); } });
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const readNode = (id: string) => container.querySelector(`[data-testid="${id}"]`);
    const tracker = createNearViewportTracker({
        quantum: 1,
        initialViewportHeight: viewport.height,
        readContentNode: () => readNode('content'),
    });
    const moveWindow = (y: number) => tracker.onScroll({
        nativeEvent: { contentOffset: { x: 0, y } },
    } as Parameters<typeof tracker.onScroll>[0]);
    const measure = () => measureWebLayout(container, { viewport, settle: replay => act(replay) });
    const resize = async (size: typeof viewport) => {
        viewport = size;
        await act(async () => { for (const notify of listeners) notify(); });
        return measure();
    };
    // The test body makes the real viewport gate and height owner observable without a Resource.
    function Card({ id, height }: Readonly<{ id: string; height: number }>) {
        const ref = React.useRef<View>(null);
        const [opened, open] = React.useState(false);
        const { near, measure: measureCard } = useMeasuredNearViewport(opened ? null : tracker, ref, true, id);
        const lastBodyHeight = useWidgetBodyLastHeight();
        if (near && !opened) open(true);
        return <View ref={ref} testID={id} onLayout={measureCard}>
            <View style={{ height: 46 }} />
            {opened ? <View testID={`${id}.body`} onLayout={lastBodyHeight.onBodyLayout} style={{ height }}>
                <button type="button" data-testid={`${id}.action`}>{id}</button>
            </View>
                : <View style={{ minHeight: lastBodyHeight.read() }} />}
        </View>;
    }
    const group = { id: 'group', width: 'full', frameStyle: 'card', dividers: 'hairline' } as const;
    const cells = [{ id: 'efficiency', columnSpan: 1, rowSpan: 2 }, { id: 'rhythm', columnSpan: 1, rowSpan: 2 }];
    function OverviewGroup() {
        const columns = resolveWidgetGroupColumns(group.width, useDeviceType() === 'phone');
        return <WidgetGroupFrame testID="overview" group={group} placement="board" cells={cells} columns={columns}
            customizing={false} title={null} accessibilityLabel="Overview"
            renderChild={id => <Card id={id} height={id === 'efficiency' ? 166 : 220} />} />;
    }
    try {
        await act(async () => {
            moveWindow(1900);
            root.render(<View testID="content">
                <View style={{ height: 2300 }} />
                <CardGrid testID="grid" columns={2}>
                    <CardGridCell key="standalone" rows={2}><Card id="standalone" height={150} /></CardGridCell>
                    <CardGridCell key="second" rows={3}><View testID="second" style={{ height: 75 }} /></CardGridCell>
                    <CardGridCell key="third" rows={1}><View testID="third" style={{ height: 40 }} /></CardGridCell>
                    <CardGridCell key="group" rows={4} span="row"><OverviewGroup /></CardGridCell>
                </CardGrid>
                <View style={{ height: 2600 }} />
                <CardGrid columns={2}>
                    <CardGridCell key="cold" rows={2}><Card id="cold" height={180} /></CardGridCell>
                </CardGrid>
            </View>);
        });
        const desktop = await measure();
        const ids = ['standalone', 'efficiency', 'rhythm'];
        const bodies = ids.map(id => readNode(`${id}.body`));
        expect(bodies.every(Boolean)).toBe(true);
        expect(readNode('cold.body')).toBeNull();
        expect(desktop.rect('efficiency').left).toBeLessThan(desktop.rect('rhythm').left);
        expect(desktop.rect('standalone').left).toBe(desktop.rect('third').left);
        expect(desktop.rect('standalone').left).toBeLessThan(desktop.rect('second').left);
        const action = readNode('rhythm.action') as HTMLButtonElement;
        action.focus();
        expect(document.activeElement).toBe(action);
        await act(async () => moveWindow(0));
        const phone = await resize({ width: 390, height: 844 });
        expect(phone.rect('standalone').top).toBeGreaterThan(tracker.getWindow()!.bottom);
        expect(phone.rect('efficiency').bottom).toBeLessThan(phone.rect('rhythm').top);
        expect(phone.rect('second').top).toBeLessThan(phone.rect('third').top);
        expect(readNode('second')!.compareDocumentPosition(readNode('third')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
        expect.soft(document.activeElement === action, 'focused grouped control').toBe(true);
        for (const [index, id] of ids.entries()) {
            expect.soft(readNode(`${id}.body`) === bodies[index], id).toBe(true);
            expect.soft(phone.rect(id).height, id).toBe(desktop.rect(id).height);
        }
        expect(readNode('cold.body')).toBeNull();
        const roundTrip = await resize({ width: 1440, height: 900 });
        expect(roundTrip.rect('efficiency').left).toBeLessThan(roundTrip.rect('rhythm').left);
        expect.soft(document.activeElement === action, 'focused grouped control after widening').toBe(true);
        for (const [index, id] of ids.entries()) {
            expect.soft(readNode(`${id}.body`) === bodies[index], id).toBe(true);
            expect.soft(roundTrip.rect(id).height, id).toBe(desktop.rect(id).height);
        }
        await act(async () => moveWindow(5000));
        expect(readNode('cold.body')).not.toBeNull();
    } finally {
        await act(async () => root.unmount());
        dimensions.mockRestore();
        dimensionEvents.mockRestore();
        container.remove();
    }
});

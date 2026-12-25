/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import { HappierDataValuesMenuContext, StackedSeriesChart } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';
import { createCommittedFiberRenderCounter } from '@/dev/testkit/performance/committedFiberCounts';

vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});

import { WidgetFrame } from './WidgetFrame';
import { useWidgetFrameBodySpareRoom } from './widgetFrameBody';
import { useWidgetFrameValuesEntries } from './widgetFrameBodyActions';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { buildWidgetFrameStyleActions } from './widgetFrameMenu';
import { readWidgetDescriptor } from '@/components/widgets/widgetCatalog';
import { WidgetGroupFrame } from '@/components/widgets/group/WidgetGroupFrame';
import { WidgetGroupMenuButton } from '@/components/widgets/group/WidgetGroupMenuButton';
import type { WidgetGroupMenuInput } from '@/components/widgets/group/widgetGroupMenu';
import { HubSectionMenu } from '@/components/hub/layout/HubSectionMenu';
import type { HomeHubLayout } from '@/components/hub/layout/useHomeHubLayout';
import { t } from '@/text';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('names widget options from each frame title and updates the name without remounting its trigger', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const frames = (title: string) => <>
        {[title, 'Costs'].map((name, index) => <WidgetFrame key={index} testID={`named-frame-${index}`}
            frameStyle="card" placement="home" title={name} body={{ kind: 'content', children: 'Rows' }}
            menu={<div><ItemRowActions title="Fallback title" overflowOnly overflowTriggerTestID={`named-options-${index}`}
                actions={[{ id: 'rename', title: 'Rename', icon: 'pencil', onPress: () => {} }]} /></div>} />)}
    </>;
    try {
        await act(async () => root.render(frames('Daily usage')));
        const trigger = container.querySelector<HTMLElement>('[data-testid="named-options-0"]')!;
        expect(trigger.getAttribute('aria-label')).toBe('Options for Daily usage');
        expect(container.querySelector('[data-testid="named-options-1"]')?.getAttribute('aria-label')).toBe('Options for Costs');
        await act(async () => root.render(frames('Daily budget')));
        expect(container.querySelector('[data-testid="named-options-0"]')).toBe(trigger);
        expect(trigger.getAttribute('aria-label')).toBe('Options for Daily budget');
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('shows a plain widget\'s options button while keyboard focus is on it', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<WidgetFrame testID="plain" frameStyle="plain" placement="board" title="Costs"
            body={{ kind: 'content', children: 'Rows' }}
            menu={<ItemRowActions title="Costs" overflowOnly overflowTriggerTestID="plain-options"
                actions={[{ id: 'rename', title: 'Rename', icon: 'pencil', onPress: () => {} }]} />} />));
        const controls = () => getComputedStyle(container.querySelector('[data-testid="plain.controls"]')!).opacity;
        const trigger = container.querySelector<HTMLElement>('[data-testid="plain-options"]')!;
        expect(controls()).toBe('0');
        await act(async () => trigger.focus());
        expect(controls()).not.toBe('0');
        await act(async () => trigger.blur());
        expect(controls()).toBe('0');
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('moves through the options menu with the arrow keys, and to its last row with End', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<ItemRowActions title="Costs" overflowOnly overflowTriggerTestID="options"
            renderOverflowSurface={({ children }) => <div data-testid="open-menu">{children}</div>}
            actions={['rename', 'duplicate', 'remove'].map(id => ({ id, title: id, icon: 'pencil', onPress: () => {} }))} />));
        await act(async () => container.querySelector<HTMLElement>('[data-testid="options"]')!.click());
        const rows = [...container.querySelectorAll<HTMLElement>('[data-testid="open-menu"] [role="button"], [data-testid="open-menu"] button')];
        expect(rows.map(row => row.textContent)).toEqual(['rename', 'duplicate', 'remove']);
        const press = (key: string) => act(async () => {
            document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });
        await act(async () => rows[0]!.focus());
        await press('ArrowDown');
        expect(document.activeElement).toBe(rows[1]);
        await press('End');
        expect(document.activeElement).toBe(rows[2]);
        await press('Home');
        expect(document.activeElement).toBe(rows[0]);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('distinguishes a named group from its same-titled widget and preserves the group bar name', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const title = 'Costs';
    const input: WidgetGroupMenuInput = {
        group: { kind: 'group', id: 'group', title, width: 'full', frameStyle: 'card', dividers: 'hairline',
            children: [{ kind: 'widget', instance: { v: 1, id: 'costs', definition: { kind: 'builtin', id: 'usage_daily' }, bindings: {} } }] },
        childTitle: () => title,
        operations: { setWidth: vi.fn(), setFrame: vi.fn(), setDividers: vi.fn(), ungroup: vi.fn(), remove: vi.fn(), move: vi.fn(), create: vi.fn() },
        showWidth: false, editInputs: undefined, onRename: undefined, onSave: undefined, onAddTo: undefined,
    };
    const layout = (customizing: boolean) => (
        <WidgetGroupFrame testID="cost-group" placement="home" group={input.group} title={title}
            accessibilityLabel={title} columns={1} customizing={customizing}
            cells={[{ id: 'costs', columnSpan: 1, rowSpan: 1 }]}
            menu={customizing ? null : <WidgetGroupMenuButton input={input} testID="cost-group-menu" />}
            bar={customizing ? <WidgetGroupMenuButton input={input} testID="cost-group-bar" /> : null}
            renderChild={() => <WidgetFrame testID="cost-card" placement="home" title={title} frameStyle="plain"
                body={{ kind: 'content', children: 'Rows' }}
                menu={<ItemRowActions title={title} overflowOnly overflowTriggerTestID="cost-card-options"
                    actions={[{ id: 'rename', title: 'Rename', icon: 'pencil', onPress: () => {} }]} />} />}
        />
    );
    const triggerName = (id: string) => container.querySelector(`[data-testid="${id}"]`)?.getAttribute('aria-label');
    try {
        await act(async () => root.render(layout(false)));
        const headerName = triggerName('cost-group-menu.trigger');
        const widgetName = triggerName('cost-card-options');
        await act(async () => root.render(layout(true)));
        expect(headerName).toBe(triggerName('cost-group-bar.trigger'));
        expect(headerName).toBe('Group options: Costs');
        expect(widgetName).toBe('Options for Costs');
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('preserves the built-in Home section menu name in its frame', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const section = { kind: 'builtin', id: 'automations', hidden: false, hideable: true } as const;
    const title = t('homeWidgets.latestRunsTitle');
    // The menu only reads the sections during render. The write ports are unused in this accessibility case.
    const write = vi.fn(async () => {});
    const layout: HomeHubLayout = {
        order: [section.id], sections: [section], items: [], available: [], isDefault: true,
        hiddenSetupStepCount: 0, status: 'ready', hasSnapshot: true, preview: false, canCancelFailedIntent: false,
        cancelFailedIntent: vi.fn(), projectMove: () => [section.id], retry: write, move: write, moveTo: write,
        reorder: write, setHidden: write, setFrameStyle: write, showHiddenSetupSteps: write, reset: write,
        addInstance: write, remove: write, rename: write, setInputs: write, setSize: write, setNetwork: write,
        createGroup: write, ungroup: write, setGroup: write, setGroupInputs: write, moveItem: write,
    };
    try {
        await act(async () => root.render(<WidgetFrame testID="automation-section" placement="home" frameStyle="card"
            title={title} body={{ kind: 'content', children: 'Runs' }}
            menu={<HubSectionMenu section={section} index={0} layout={layout} onCustomize={() => {}} />} />));
        expect(container.querySelector('[data-testid="home-hub.automations.menuTrigger"]')?.getAttribute('aria-label'))
            .toBe(`${t('settingsOverview.homeSectionOptions')}: ${title}`);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('builds no group destinations for closed Home card menus, and builds them when one opens (ui-refinements r16 P2 #1)', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const write = vi.fn(async () => {});
    const sections = (['automations', 'machines', 'sessions'] as const).map(id => ({ kind: 'builtin', id, hidden: false, hideable: true } as const));
    const layout: HomeHubLayout = {
        order: sections.map(section => section.id), sections, items: [], available: [], isDefault: true,
        hiddenSetupStepCount: 0, status: 'ready', hasSnapshot: true, preview: false, canCancelFailedIntent: false,
        cancelFailedIntent: vi.fn(), projectMove: () => sections.map(section => section.id), retry: write, move: write, moveTo: write,
        reorder: write, setHidden: write, setFrameStyle: write, showHiddenSetupSteps: write, reset: write,
        addInstance: write, remove: write, rename: write, setInputs: write, setSize: write, setNetwork: write,
        createGroup: write, ungroup: write, setGroup: write, setGroupInputs: write, moveItem: write,
    };
    // The group builder walks the layout and fits each group; a closed menu must not run it.
    const groupWalks = vi.fn(() => [{ id: 'widget-group-move', title: 'Move to group', icon: 'stack' as const, onPress: () => {} }]);
    try {
        await act(async () => root.render(<>{sections.map((section, index) => (
            <WidgetFrame key={section.id} testID={`${section.id}-section`} placement="home" frameStyle="card"
                title={section.id} body={{ kind: 'content', children: section.id }}
                menu={<HubSectionMenu section={section} index={index} layout={layout} onCustomize={() => {}} groupActions={groupWalks} />} />
        ))}</>));
        expect(groupWalks).not.toHaveBeenCalled();
        const trigger = container.querySelector<HTMLElement>('[data-testid="home-hub.machines.menuTrigger"]')!;
        await act(async () => { trigger.click(); });
        expect(groupWalks).toHaveBeenCalled();
        expect(document.querySelector('[data-testid="widget-group-move"]')).not.toBeNull();
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('names two untitled cards for their distinct widget kinds', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const kinds = ['usage_daily', 'usage_capacity'] as const;
    const descriptors = kinds.map(id => readWidgetDescriptor(null, { kind: 'builtin', id })!);
    try {
        await act(async () => root.render(<>
            {descriptors.map(({ title }, index) => (
                <WidgetFrame key={title} testID={`untitled-${index}`} title={null} placement="home" frameStyle="card"
                    body={{ kind: 'content', children: 'Rows' }}
                    menu={<ItemRowActions title={title} overflowOnly overflowTriggerTestID={`untitled-options-${index}`}
                        actions={[{ id: 'rename', title: 'Rename', icon: 'pencil', onPress: () => {} }]} />} />
            ))}
        </>));
        const names = kinds.map((_, index) =>
            container.querySelector(`[data-testid="untitled-options-${index}"]`)?.getAttribute('aria-label'));
        expect(names).toEqual(descriptors.map(({ title }) => `Options for ${title}`));
        expect(new Set(names).size).toBe(2);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it.each([
    ['keyboard', 'frameStyle'], ['pointer', 'frameStyle'],
    ['keyboard', 'frameStyleReset'], ['pointer', 'frameStyleReset'],
] as const)('returns focus to the mounted widget trigger after %s %s selection', async (input, actionId) => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}),
    });
    const changed = vi.fn();
    function Harness() {
        const [override, setOverride] = React.useState<'card' | 'plain' | null>(actionId === 'frameStyleReset' ? 'plain' : null);
        return <WidgetFrame testID="capacity" frameStyle={override ?? 'card'} placement="home" title="Capacity"
            body={{ kind: 'content', children: <input data-testid="capacity-body" /> }}
            menu={<ItemRowActions title="Capacity" overflowOnly overflowTriggerTestID="capacity-options"
                actions={buildWidgetFrameStyleActions({ placement: 'home', surfaceDefault: 'card', override,
                    onSet: style => { changed(style); setOverride(style); } })} />} />;
    }
    try {
        await act(async () => root.render(<Harness />));
        const trigger = document.querySelector<HTMLElement>('[data-testid="capacity-options"]')!;
        const body = document.querySelector('[data-testid="capacity-body"]');
        trigger.focus();
        await act(async () => trigger.click());
        await vi.waitFor(() => expect(document.querySelector(`[data-testid="${actionId}"]`)).not.toBeNull());
        const option = document.querySelector<HTMLElement>(`[data-testid="${actionId}"]`)!;
        await act(async () => {
            option.focus();
            if (input === 'keyboard') {
                option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
                option.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }));
                // jsdom does not perform a button's native Enter default action.
                expect(option.tagName).toBe('BUTTON');
                option.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
            } else {
                option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
                option.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
                option.click();
            }
        });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(changed).toHaveBeenCalledWith(actionId === 'frameStyleReset' ? null : 'plain');
        });
        expect(document.querySelector(`[data-testid="${actionId}"]`)).toBeNull();
        expect(document.querySelector('[data-testid="capacity-body"]')).toBe(body);
        expect(document.querySelector('[data-testid="capacity-options"]')).toBe(trigger);
        expect(trigger.isConnected).toBe(true);
        expect(document.activeElement).toBe(trigger);
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        container.remove();
    }
});

it('hands a web widget its measured room in the first commit, before any layout event can reach it', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 0, y: 0, width: 429, height: 307, top: 0, left: 0, right: 429, bottom: 307, toJSON: () => ({}),
    });
    const widths: Array<number | undefined> = [];
    function Body() {
        widths.push(useWidgetPresentation()?.geometry?.width);
        return <>laid out from its width</>;
    }
    try {
        // A jsdom page fires no layout events: only the frame's own first-commit read can tell the body its width.
        await act(async () => root.render(<WidgetFrame testID="measured" frameStyle="card" grouped placement="home" title="Capacity"
            widgetPresentation={{ size: 'small', footprint: { columns: 2, columnSpan: 1, rowSpan: 2, height: 'regular', width: 'half' } }}
            body={{ kind: 'content', children: <Body /> }} />));
        expect(widths.at(-1)).toBe(429);
    } finally {
        measure.mockRestore();
        await act(async () => root.unmount());
        container.remove();
    }
});


it('gives a deferred width-dependent body its room on its only activation layout', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let active = false;
    // The OS layout boundary has width before deferred content gives the body height.
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
        x: 0, y: 0, width: 330, height: active ? 240 : 0,
        top: 0, left: 0, right: 330, bottom: active ? 240 : 0, toJSON: () => ({}),
    }));
    const layouts: Array<number | undefined> = [];
    function Body() {
        const width = useWidgetPresentation()?.geometry?.width;
        React.useLayoutEffect(() => { layouts.push(width); });
        return <div style={{ height: width === 330 ? 240 : 664 }}>Width-dependent rows</div>;
    }
    const render = () => <WidgetFrame testID="deferred-room" frameStyle="card" placement="home" title="Capacity"
        bodyHeight="content"
        widgetPresentation={{ size: 'small', footprint: { columns: 2, columnSpan: 1, rowSpan: 2, height: 'regular', width: 'half' } }}
        body={{ kind: 'content', children: active ? <Body /> : <div style={{ height: 0 }} /> }} />;
    try {
        await act(async () => root.render(render()));
        expect(layouts).toEqual([]);
        active = true;
        await act(async () => root.render(render()));
        expect(layouts).toEqual([330]);
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        container.remove();
    }
});


it('retries an unavailable room when a deferred body activates with unchanged presentation', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let active = false;
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
        x: 0, y: 0, width: active ? 330 : 0, height: active ? 240 : 0,
        top: 0, left: 0, right: active ? 330 : 0, bottom: active ? 240 : 0, toJSON: () => ({}),
    }));
    const presentation = { size: 'small', footprint: { columns: 2, columnSpan: 1, rowSpan: 2, height: 'regular', width: 'half' } } as const;
    let width: number | undefined;
    function Body() {
        width = useWidgetPresentation()?.geometry?.width;
        return <>Width-dependent rows</>;
    }
    const render = () => <WidgetFrame testID="unavailable-room" frameStyle="card" placement="home" title="Capacity"
        bodyHeight="content" widgetPresentation={presentation}
        body={{ kind: 'content', children: active ? <Body /> : <div /> }} />;
    try {
        await act(async () => root.render(render()));
        active = true;
        await act(async () => root.render(render()));
        expect(width).toBe(330);
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        container.remove();
    }
});


it('places the Machine action on the right of the title and keeps attention in the footer link', async () => {
    const header = await import('./widgetFrameHeaderBinding');
    const { WidgetFrameBodyMetaContext } = await import('./widgetFrameBodyCaption');
    const { Text } = await import('react-native');
    const open = () => {};
    function Body() {
        const binding = header.useWidgetFrameHeaderBinding();
        const input = { line: null, actions: null, caption: 'PRs & Issues', open, openAttention: '5 need you' };
        return <>
            <header.WidgetFrameHeaderAction>{() => <Text testID="machine-chip">Studio Mac</Text>}</header.WidgetFrameHeaderAction>
            {binding?.renderPaneHeader(input)}
            <Text testID="source-attention">Could not read ledger</Text>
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
    try {
        await act(async () => root.render(<Placement />));
        const find = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
        const title = find('triage-frame.title');
        const chip = find('machine-chip');
        const notice = find('source-attention');
        const row = Array.from(container.querySelectorAll<HTMLElement>('div')).reverse().find(node =>
            node.contains(title) && node.contains(chip) && !node.contains(notice));
        expect(row).toBeDefined();
        expect(getComputedStyle(row!).flexDirection).toBe('row');
        expect(title.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(find('triage-frame.open').getAttribute('aria-label')).toBe('5 need you · Open PRs & Issues');
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});


/**
 * RNW lays a View out through one shared ResizeObserver, observing only Views that have `onLayout`; this stand-in
 * records which nodes it watches and can deliver their boxes.
 */
const layoutObserver = vi.hoisted(() => ({
    observed: new Set<Element>(),
    deliver: null as null | ((entries: Array<{ target: Element }>) => void),
}));
function installLayoutObserver(): void {
    if ((window as { ResizeObserver?: unknown }).ResizeObserver) return;
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
        constructor(callback: (entries: Array<{ target: Element }>) => void) { layoutObserver.deliver = callback; }
        observe(node: Element) { layoutObserver.observed.add(node); }
        unobserve(node: Element) { layoutObserver.observed.delete(node); }
        disconnect() { layoutObserver.observed.clear(); }
    };
}
const homeCard = { size: 'medium', footprint: { columns: 2, columnSpan: 1, rowSpan: 2, height: 'regular', width: 'half' } } as const;

it('measures no cell height for a Home card whose body never reads spare room (ui-refinements r12 P2 #1)', async () => {
    installLayoutObserver();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const render = (active: boolean) => <WidgetFrame testID="plain" frameStyle="card" placement="home" title="Sessions"
        widgetPresentation={homeCard} fill
        body={{ kind: 'content', children: active ? <>Rows that hug their content</> : <div style={{ minHeight: 120 }} /> }} />;
    const cellObserved = () => [...layoutObserver.observed].some(node => node.getAttribute('data-testid') === 'plain.viewport');
    try {
        // Deferred, then active: neither body reads the band, so the cell is never watched.
        await act(async () => root.render(render(false)));
        expect(cellObserved()).toBe(false);
        await act(async () => root.render(render(true)));
        expect(cellObserved()).toBe(false);
        // The body box still reports layout: its width is the body's room.
        expect([...layoutObserver.observed].some(node => node.getAttribute('data-testid') === 'plain.viewportBody')).toBe(true);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('watches the cell only while a body reads spare room, and lends that body the room below its flow height', async () => {
    installLayoutObserver();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const rooms: number[] = [];
    function FillingBody() {
        rooms.push(useWidgetFrameBodySpareRoom(true));
        return <>Bars that grow into the band</>;
    }
    const renders = createCommittedFiberRenderCounter();
    const render = (reading: boolean) => <React.Profiler id="daily-frame" onRender={() => renders.onCommit(container)}>
        <WidgetFrame testID="daily" frameStyle="card" placement="home" title="Daily usage"
            widgetPresentation={homeCard} fill
            body={{ kind: 'content', children: reading ? <FillingBody /> : <>Waiting for its first read</> }} />
    </React.Profiler>;
    const node = (testID: string) => container.querySelector(`[data-testid="${testID}"]`)!;
    const box = (element: Element, height: number) => {
        Object.defineProperty(element, 'offsetHeight', { configurable: true, value: height });
        Object.defineProperty(element, 'offsetWidth', { configurable: true, value: 330 });
    };
    try {
        await act(async () => root.render(render(false)));
        expect(layoutObserver.observed.has(node('daily.viewport'))).toBe(false);
        await act(async () => root.render(render(true)));
        expect(layoutObserver.observed.has(node('daily.viewport'))).toBe(true);
        // A taller partner stretches the cell to 420 px; the body's own flow is 300 px.
        box(node('daily.viewport'), 420);
        box(node('daily.viewportBody'), 300);
        await act(async () => {
            layoutObserver.deliver?.([{ target: node('daily.viewport') }, { target: node('daily.viewportBody') }]);
            await new Promise(resolve => setTimeout(resolve, 0));
        });
        expect(rooms.at(-1)).toBe(120);
        const body = node('daily.viewportBody');
        async function resizeBody(height: number) {
            box(body, height);
            await act(async () => {
                layoutObserver.deliver?.([{ target: body }]);
                await new Promise(resolve => setTimeout(resolve, 0));
            });
        }
        await resizeBody(425);
        expect(rooms.at(-1)).toBe(0);
        renders.start();
        await resizeBody(430);
        renders.stop();
        expect(renders.read().rendersFor(WidgetFrame)).toBe(0);
        await resizeBody(360);
        expect(rooms.at(-1)).toBe(60);
        // The reader leaves (its read failed into a state body): the cell is no longer watched.
        await act(async () => root.render(render(false)));
        expect(layoutObserver.observed.has(node('daily.viewport'))).toBe(false);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});


it('announces the current disclosure state when reopening a widget’s exact values menu', async () => {
    function ChartFrame() {
        const values = useWidgetFrameValuesEntries();
        const { theme } = useUnistyles();
        const chartTheme = usePluginUiTheme(theme);
        return <HappierDataValuesMenuContext.Provider value={values.lend}>
            <ItemRowActions title="Daily usage" overflowOnly overflowTriggerTestID="usage-chart-menu"
                actions={[...values.actions]} renderOverflowSurface={({ children }) => <div>{children}</div>} />
            <StackedSeriesChart theme={chartTheme} label="Daily tokens" variant="bar" width={480} size="full"
                testID="usage-chart" valuesLabel="Exact values" valuesCollapseLabel="Hide values"
                series={[{ id: 'tokens', label: 'Tokens', points: [{ id: 'a', x: 'Mon', y: 1234 }, { id: 'b', x: 'Tue', y: 21 }] }]} />
        </HappierDataValuesMenuContext.Provider>;
    }

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const click = async (control: HTMLElement) => {
        await act(async () => { control.click(); });
    };
    const readValuesButton = () => container.querySelector<HTMLElement>('[data-testid^="values"]');
    const readTable = () => container.querySelector('[data-testid="usage-chart-values"]');
    try {
        await act(async () => root.render(<ChartFrame />));
        const menu = container.querySelector<HTMLElement>('[data-testid="usage-chart-menu"]')!;
        await click(menu);
        const closed = readValuesButton();
        expect(closed?.textContent).toContain('Exact values');
        expect(readTable()).toBeNull();
        const collapsedState = closed?.getAttribute('aria-expanded');
        await click(closed!);
        await vi.waitFor(() => expect(readTable()?.textContent).toMatch(/1,?234/u));
        await click(menu);
        const opened = readValuesButton();
        expect(opened?.textContent).toContain('Hide values');
        const expandedState = opened?.getAttribute('aria-expanded');
        await click(opened!);
        await vi.waitFor(() => expect(readTable()).toBeNull());
        await click(menu);
        expect([collapsedState, expandedState, readValuesButton()?.getAttribute('aria-expanded')]).toEqual(['false', 'true', 'false']);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Dimensions, View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { Button, Collection, CollectionToolbar, Item as PluginItem, ItemGroup as PluginItemGroup, RowStatusLine, Select, Text as PluginText, useHappierCollection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HAPPIER_PAGE_METRICS, HappierPageChromeProvider } from '@happier-dev/plugin-ui/presentation';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { HeaderActionsScope, useStackHeaderActionsPublisher } from '@/components/navigation/stackHeaderActions';
import { renderPluginNavigationActions } from '@/components/plugins/surfaces/pluginPageHeaderActions';
import { PluginMachineExecutionChipFitContext } from '@/components/settings/machines/pluginMachineExecutionChipFit';
import { SelectionList, SelectionListFilterChip } from '@/components/ui/selectionList';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { ItemGroup, ItemGroupDefaultSurfaceProvider } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PLUGIN_CARD_MIN_WIDTH_PX, PluginsPageCollection } from '@/components/settings/plugins/collection/PluginsPageCollection';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { getStorage } from '@/sync/domains/state/storage';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';
import { CoreCollectionScope } from './CoreCollectionScope';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/dev/reactNativeReanimatedStub', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock(),
);

installWebLayoutBridge();

const pickerRecord = [{ id: 'result', title: 'Search result' }];

function PickerCollectionResult() {
    const model = useHappierCollection({ items: pickerRecord, keyOf: row => row.id, openKey: null, onOpenChange: () => {} });
    return <CoreCollectionScope>
        <Collection model={model} presentation="list" detail="none" minListWidth={300} minDetailWidth={300} preferredListRatio={0.5} accessibilityLabel="Results" anatomy={{
            title: row => row.title,
            accessibilityLabel: row => row.title,
            columnTitles: { title: 'Name' },
            byline: () => 'Work folder',
            glyph: () => <View testID="picker-result-glyph" style={{ width: 16, height: 16 }} />,
        }} />
    </CoreCollectionScope>;
}

it('aligns a phone picker Collection with the search glyph', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
    try {
        await act(async () => root.render(<View style={{ width: 390, height: 600 }}>
            <SelectionList rootStep={{ id: 'root', inputPlaceholder: 'Search', emptyStateLabel: 'No matches', sections: [] }}
                testID="picker" onSelect={() => {}} onRequestClose={() => {}} disableTransitions fillAvailableSpace
                contentState={<PickerCollectionResult />} />
        </View>));
        const layout = await measureWebLayout(host, { viewport: { width: 390, height: 844 }, settle: act });
        const searchIcon = layout.rect('picker:header:leading:search-icon');
        expect(layout.rect('picker-result-glyph').left).toBeCloseTo(searchIcon.left, 0);
    } finally {
        await act(async () => root.unmount());
        dimensions.mockRestore();
        host.remove();
    }
});

it.each([390, 1440])('keeps a source status together and aligns wrapped actions at %i px', async (width) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const title = 'Example Workspace';
    const status = 'Not read · Trying again won’t fix this. Details has what support needs.';
    try {
        await act(async () => root.render(<View style={{ width }}><CoreCollectionScope renderPageScroller={renderPageScroller}>
            <PluginItemGroup title="Configured sources">
                <PluginItem title={title} subtitle="Bitbucket Cloud · example workspace"
                    icon={<View style={{ width: 16, height: 16 }} />}
                    accessory={<Button variant="plain" title="Fix" testID="source-fix" onPress={() => {}} />}
                    secondaryActions={[{ id: 'details', label: 'Details' }]} onSecondaryAction={() => {}}>
                    <RowStatusLine tone="warn" numberOfLines={3} text={status} testID="source-status" />
                </PluginItem>
            </PluginItemGroup>
        </CoreCollectionScope></View>));
        const statusLine = host.querySelector('[data-testid="source-status"]')!;
        statusLine.firstElementChild!.setAttribute('data-testid', 'source-status-dot');
        const layout = await measureWebLayout(host, { viewport: { width, height: 900 }, texts: [title, status, 'Fix'], settle: replay => act(replay) });
        const dot = layout.rect('source-status-dot');
        const words = layout.textRects(status)[0]!;
        const firstLine = words.textFragments?.[0] ?? words;
        const titleBox = layout.textRects(title)[0]!;
        const fix = layout.textRects('Fix')[0]!;
        expect.soft(dot.top + dot.height / 2).toBeGreaterThan(firstLine.top);
        expect.soft(dot.top + dot.height / 2).toBeLessThan(firstLine.bottom);
        expect.soft(dot.right).toBeLessThanOrEqual(firstLine.left);
        expect.soft(layout.rect('source-status').left).toBeCloseTo(titleBox.left, 0);
        if (width === 390) {
            expect.soft(fix.left).toBeCloseTo(titleBox.left, 0);
            expect.soft(fix.top).toBeGreaterThanOrEqual(words.bottom);
        } else {
            expect.soft(fix.left).toBeGreaterThan(titleBox.left);
            expect.soft(fix.top).toBeLessThan(words.bottom);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

const fOriginName = 'NODE3-5-36-33';
const fRouteKey = 'f-tasks';

function FOriginChip() {
    const fit = React.useContext(PluginMachineExecutionChipFitContext);
    return <SelectionListFilterChip {...(fit && 'compact' in fit ? { compactSuffix: fit } : {})}
        filter={{ id: 'run-on', label: 'Run on', valueLabel: fOriginName, valueQualifier: '2463', note: 'Auto',
            icon: <View style={{ width: 18, height: 18 }} />, options: [{ id: 'f-machine', label: fOriginName }], onChange: () => {} }} />;
}

function FToolbarChrome({ children }: { children: React.ReactNode }) {
    const renderOrigin = React.useCallback(() => <FOriginChip />, []);
    useStackHeaderActionsPublisher(fRouteKey, renderOrigin);
    const chrome = { showsTitle: false, renderNavigationActions: renderPluginNavigationActions };
    return <HeaderActionsScope scopeKey={fRouteKey}>
        <HappierPageChromeProvider chrome={chrome}>{children}</HappierPageChromeProvider>
    </HeaderActionsScope>;
}

it.each([
    { tasks: true, attention: '8 sources need attention.' },
    { tasks: false, attention: '8 sources need attention.' },
    { tasks: false, attention: 'Happier exceptions could not be read. Their entries may be missing or out of date.' },
    { tasks: true, attention: '4 sources need attention.', fOrigin: true },
])('keeps the 1440 px toolbar height when freshness arrives (Tasks=$tasks, $attention)', async ({ tasks, attention, fOrigin }) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const noop = () => {};
    const Chrome = fOrigin ? FToolbarChrome : React.Fragment;
    // At 1300 px, arriving freshness compacts to its count and the Run on chip keeps the machine name.
    const render = (label?: string) => <View style={{ width: 1300 }}><CoreCollectionScope renderPageScroller={renderPageScroller}>
        <Chrome><CollectionToolbar testID="toolbar" slots={{
            title: <Select label="Page" presentation="segmented" value={tasks ? 'tasks' : 'prs'} onChange={noop}
                options={[{ value: 'tasks', label: 'Tasks' }, { value: 'prs', label: 'PRs & Issues' }]} />,
            search: <View style={{ flexGrow: 1, flexBasis: HAPPIER_PAGE_METRICS.toolbarSearchMinWidthPx, height: 32, maxWidth: 380 }} />,
            selection: null,
            pageActions: fOrigin ? <View /> : <View style={{ width: 248, height: 32 }} />,
        }}
            scope={tasks ? <Select label="Show tasks" presentation="segmented" value="mine" onChange={noop}
                options={[{ value: 'mine', label: 'Mine' }, { value: 'agents', label: 'Agents' }, { value: 'everyone', label: 'Everyone' }]} /> : undefined}
            lens={<Button title="Views" variant="plain" onPress={noop} />}
            freshness={label === undefined ? null : {
                label, tone: 'muted', indicator: true, foldedItemId: 'manage-sources',
                ...(fOrigin ? { attentionCount: 4 } : {}),
                action: <Button variant="plain" size="small" testID="manage-sources" accessibilityLabel="Manage sources" onPress={noop}>
                    <PluginText variant="meta" tone="secondary" value="Manage sources" />
                </Button>,
            }}
            refresh={{ label: 'Refresh', busy: label === undefined, onPress: noop }}
            more={{ label: 'More', items: [{ id: 'organize-list', label: 'Organize list' },
                { id: 'configure-actions', label: 'Configure actions' }, { id: 'manage-sources', label: 'Manage sources' }], onSelect: noop }}
            views={{ label: 'View', value: 'list', onChange: noop, options: [{ value: 'list', label: 'List', icon: 'list' },
                { value: 'board', label: 'Board', icon: 'board' }] }}
            primary={tasks ? { label: 'New task', testID: 'new-task', onPress: noop } : undefined}
        /></Chrome>
    </CoreCollectionScope></View>;
    const visible = fOrigin ? '4' : attention.slice(0, -1);
    const layout = { viewport: { width: 1440, height: 900 }, texts: [visible, 'Manage sources', fOriginName, 'Auto'] };
    try {
        await act(async () => root.render(render()));
        const before = await measureWebLayout(host, layout);
        await act(async () => root.render(render(attention)));
        const first = await measureWebLayout(host, layout);
        const settled = await measureWebLayout(host, { ...layout, settle: replay => act(replay) });
        expect(first.rect('toolbar').height).toBe(before.rect('toolbar').height);
        expect(settled.rect('toolbar').height).toBe(first.rect('toolbar').height);
        const action = settled.rect('manage-sources');
        const statusText = settled.textRects(visible);
        expect(statusText).toHaveLength(1);
        const copy = statusText[0]!;
        expect(action.right).toBeLessThanOrEqual(settled.rect('toolbar').right);
        expect(action.clipped).toBe(false);
        expect(copy.right).toBeLessThan(action.left);
        expect(copy.top).toBeLessThan(action.bottom);
        expect(copy.bottom).toBeGreaterThan(action.top);
        if (attention.startsWith('Happier')) expect(copy.clipped).toBe(true);
        if (tasks) expect(settled.rect('new-task').text).toBe('New task');
        if (fOrigin) {
            const chip = host.querySelector('[data-testid="selection-list-filter:run-on"]')!;
            expect(before.textRects('Auto')).toHaveLength(1);
            expect(chip.textContent).toBe(fOriginName);
            expect(chip.getAttribute('aria-label')).toBe(`Run on: ${fOriginName} · 2463, Auto`);
            expect(copy.clipped).toBe(false);
            expect(settled.rect('new-task').right).toBeLessThanOrEqual(settled.rect('toolbar').right);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

const items = [{ key: 'a', group: 'first', title: 'First item' }, { key: 'b', group: 'second', title: 'Second item' }];
type Entry = typeof items[number];
const anatomy: CollectionAnatomy<Entry> = {
    glyph: (item) => <View testID={`mark:${item.key}`} style={{ width: 18, height: 18 }} />,
    title: (item) => item.title,
    accessibilityLabel: (item) => item.title,
    columnTitles: { title: 'Name' },
};
const groups = {
    groupOf: (item: Entry) => item.group,
    axis: [{ key: 'first', title: 'First section' }, { key: 'second', title: 'Second section' }],
};
const keyOf = (item: Entry) => item.key;
/** Where a row's leading column starts, read from the title that follows it. */
const rowTextEdge = (title: { left: number }) => title.left - HAPPIER_PAGE_METRICS.rowLeadingColumnPx - HAPPIER_PAGE_METRICS.rowLeadingGapPx;
const neighborSection = <ItemGroup title="Neighbor section"><Item title="Neighbor item"
    icon={<View testID="neighbor-mark" style={{ width: 18, height: 18 }} />} /></ItemGroup>;
function ToolbarCollection({ presentation, withAge = true, minListWidth = 300 }: { presentation: 'list' | 'table'; withAge?: boolean; minListWidth?: number }) {
    const model = useHappierCollection({ items, keyOf, window: { kind: 'complete' }, openKey: null, onOpenChange: () => {} });
    return <CoreCollectionScope>
        <Collection model={model} anatomy={{ ...anatomy, age: () => withAge ? '6d' : null,
            ...(!withAge ? { titleMeta: () => '6d' } : {}), peek: () => <PluginText value="Preview" />, testID: keyOf }}
            accessibilityLabel="Entries" presentation={presentation} detail="none"
            minListWidth={minListWidth} minDetailWidth={300} preferredListRatio={0.5}
            useRowActions={() => ({ secondaryActions: [{ id: 'pin', label: 'Pin' }],
                onSecondaryAction: () => {}, secondaryActionAccessibilityLabel: 'Entry actions' })}
            header={(slots) => <CollectionToolbar slots={slots} testID="toolbar"
                sectionSwitch={<Button title="Tasks" testID="rail-leading" onPress={() => {}} />}
                views={{ label: 'Arrange', value: 'list', onChange: () => {},
                    options: [{ value: 'list', label: 'List', icon: 'list' }, { value: 'board', label: 'Board', icon: 'board', testID: 'rail-board' }] }}
                refresh={{ label: 'Refresh', onPress: () => {} }}
                freshness={{ label: 'Updated just now', tone: 'muted' }}
                statusPlacement="footer"
                primary={{ label: 'New', testID: 'rail-create', onPress: () => {} }} />}
            testID="collection" listTestID="collection-list" />
    </CoreCollectionScope>;
}

it('uses the collection header gap between a toolbar and its desktop table', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View style={{ width: 1440, height: 800 }}><ToolbarCollection presentation="table" /></View>));
        const layout = await measureWebLayout(host, { viewport: { width: 1440, height: 900 }, settle: replay => act(replay) });
        expect(layout.rect('collection-list').top - layout.rect('toolbar').bottom).toBe(HAPPIER_PAGE_METRICS.collectionHeaderGapPx);
        const table = host.querySelector('[data-testid="collection-list"]')!;
        const footer = host.querySelector('[data-testid="collection:footer"]');
        expect(footer?.textContent).toContain('Updated just now');
        expect(footer?.querySelector('[aria-label="Refresh"]')).not.toBeNull();
        expect(host.querySelector('[data-testid="toolbar"]')?.textContent).not.toContain('Updated just now');
        for (let edge: Element | null = table; edge && edge !== host; edge = edge.parentElement) {
            expect(getComputedStyle(edge).borderTopWidth || '0px').toBe('0px');
            expect(getComputedStyle(edge).borderTopLeftRadius || '0px').toBe('0px');
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('keeps the header gap when a table recomposes as a phone list', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View style={{ width: 390, height: 800 }}><ToolbarCollection presentation="table" minListWidth={420} /></View>));
        const layout = await measureWebLayout(host, { viewport: { width: 390, height: 900 }, texts: ['Name'], settle: replay => act(replay) });
        // Recomposed as a list: no column titles, and the first row keeps the header gap.
        expect(layout.textRects('Name')).toHaveLength(0);
        expect(layout.rect('a').top - layout.rect('toolbar').bottom).toBeGreaterThanOrEqual(HAPPIER_PAGE_METRICS.collectionHeaderGapPx);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each([
    ['list', true], ['table', true], ['table', false],
] as const)('aligns the %s trailing value (age: %s) and replaces it with overflow', async (presentation, withAge) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const matchMedia = vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(pointer: fine)' || query === '(hover: hover)',
        addEventListener() {}, removeEventListener() {},
    }));
    try {
        const width = presentation === 'table' ? 1440 : 680;
        await act(async () => root.render(<View style={{ width, height: 800 }}><ToolbarCollection presentation={presentation} withAge={withAge} /></View>));
        expect(host.querySelector('[data-testid="a:peek"]')).toBeNull();
        const options = { viewport: { width, height: 900 }, texts: ['6d', 'First item'], settle: (replay: () => Promise<void>) => act(replay) };
        const layout = await measureWebLayout(host, options);
        const age = layout.textRects('6d')[0]!;
        if (presentation === 'list') {
            // Boxes (the toolbar, the row's fill) stand on the column's edge; what is read stands one text inset inside it
            // at both ends (0ea8de3a3e7, ca12a267705).
            const toolbar = layout.rect('toolbar');
            expect(age.right).toBeCloseTo(toolbar.right - HAPPIER_PAGE_METRICS.headingOpticalInsetPx, 0);
            expect(rowTextEdge(layout.textRects('First item')[0]!)).toBeCloseTo(toolbar.left + HAPPIER_PAGE_METRICS.headingOpticalInsetPx, 0);
        }
        const trigger = host.querySelector<HTMLElement>('[aria-label="Entry actions"]')!;
        trigger.dataset.testid = 'rail-overflow';
        const row = host.querySelector<HTMLElement>('[data-testid="a"]')!;
        const value = Array.from(row.querySelectorAll<HTMLElement>('*')).find(node => node.childElementCount === 0 && node.textContent === '6d')!;
        const hidden = (node: HTMLElement) => {
            for (let current: HTMLElement | null = node; current && current !== host; current = current.parentElement) {
                if (getComputedStyle(current).opacity === '0') return true;
            }
            return false;
        };
        expect(hidden(trigger)).toBe(true);
        expect(hidden(value)).toBe(false);
        await act(async () => row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
        expect(hidden(trigger)).toBe(false);
        expect(hidden(value)).toBe(true);
        const hovered = await measureWebLayout(host, options);
        // In a list the ⋯ is a control of the toolbar's kind: its box ends on the toolbar's edge, under the toolbar's last button.
        expect(hovered.rect('rail-overflow').right).toBeCloseTo(presentation === 'list' ? hovered.rect('toolbar').right : age.right, 0);
        expect(hovered.textRects('6d')[0]?.right).toBeCloseTo(age.right, 0);
        await act(async () => {
            row.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
            row.focus();
        });
        expect(document.activeElement).toBe(row);
        expect(hidden(trigger)).toBe(false);
        expect(hidden(value)).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        matchMedia.unstubAllGlobals();
    }
});

function FiguresTable() {
    const model = useHappierCollection({ items, keyOf, window: { kind: 'complete' }, openKey: null, onOpenChange: () => {} });
    return <CoreCollectionScope>
        <Collection model={model} accessibilityLabel="Entries" presentation="table" detail="none"
            minListWidth={300} minDetailWidth={300} preferredListRatio={0.5}
            anatomy={{ ...anatomy, testID: keyOf, byline: undefined, age: undefined, fields: [
                { key: 'requests', title: 'Requests', minWidth: 72, priority: 2, align: 'end', render: () => '912' },
                { key: 'share', title: 'In database', minWidth: 72, priority: 1, align: 'end', render: () => '59%' },
            ] }}
            useRowActions={(item) => item.key === 'a' ? { secondaryActions: [{ id: 'pin', label: 'Pin' }], onSecondaryAction: () => {},
                secondaryActionAccessibilityLabel: 'Entry actions' } : {}} />
    </CoreCollectionScope>;
}

// The captured endpoints at 1440: with the mouse on a row, the ⋯ stood on its last figure ("59%").
it.each(['mouse', 'finger'] as const)('keeps the last figure of a table row beside its ⋯ with a %s', async (pointer) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    vi.stubGlobal('matchMedia', () => ({ matches: pointer === 'mouse', addEventListener() {}, removeEventListener() {} }));
    try {
        await act(async () => root.render(<View style={{ width: 1000, height: 400 }}><FiguresTable /></View>));
        const options = { viewport: { width: 1000, height: 400 }, texts: ['59%', 'In database'], settle: (replay: () => Promise<void>) => act(replay) };
        await measureWebLayout(host, options);
        const row = host.querySelector<HTMLElement>('[data-testid="a"]')!;
        const more = host.querySelector<HTMLElement>('[aria-label="Entry actions"]')!;
        more.dataset.testid = 'row-more';
        const shown = () => {
            for (let node: HTMLElement | null = more; node && node !== host; node = node.parentElement)
                if (getComputedStyle(node).opacity === '0') return false;
            return true;
        };
        expect(shown()).toBe(pointer === 'finger');
        if (pointer === 'mouse') await act(async () => { row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
        expect(shown()).toBe(true);
        const layout = await measureWebLayout(host, options);
        const figures = layout.textRects('59%');
        expect(figures.length).toBeGreaterThan(1);
        for (const figure of figures) {
            expect(figure.right).toBeLessThanOrEqual(layout.rect('row-more').left);
            // Every figure, with a menu beside it or not, ends under its title.
            expect(figure.right).toBeCloseTo(layout.textRects('In database')[0]!.right, 0);
        }
    } finally {
        await act(async () => root.unmount());
        vi.unstubAllGlobals();
        host.remove();
    }
});

function SelectableCards({ presentation, ownActions, preview, flat }: { presentation: 'grid' | 'board'; ownActions: boolean; preview: boolean; flat?: boolean }) {
    const model = useHappierCollection({ items, keyOf, selection: 'multiple', window: { kind: 'complete' }, openKey: null, onOpenChange: () => {},
        ...(presentation === 'board' ? { groups } : {}) });
    return <CoreCollectionScope>
        <Collection model={model} accessibilityLabel="Entries" presentation={presentation} detail="none"
            {...(flat ? { boardLayout: 'stackedFlat' as const } : {})}
            minListWidth={300} minDetailWidth={300} preferredListRatio={0.5} testID="collection"
            anatomy={{ ...anatomy, testID: keyOf, byline: () => 'Work folder', age: () => '6d',
                // A post names its time beside its account, so its card shows facts and no age.
                ...(flat ? { card: { facts: () => 'Scheduled' } } : {}),
                ...(preview ? { preview: () => <View testID="picture" style={{ width: '100%', height: '100%' }} /> } : {}) }}
            useRowActions={() => ownActions ? { secondaryActions: [{ id: 'pin', label: 'Pin' }], onSecondaryAction: () => {} } : {}} />
    </CoreCollectionScope>;
}

// On touch the ⋯ is always drawn. A card whose only action is the list's own Select must hold it like any other card.
it.each([
    { card: 'an Artifact card', presentation: 'grid', ownActions: false, preview: true },
    { card: 'a card without a picture', presentation: 'grid', ownActions: false, preview: false },
    { card: 'a card with its own actions', presentation: 'grid', ownActions: true, preview: true },
    { card: 'a Board card (Tasks)', presentation: 'board', ownActions: true, preview: false },
    { card: 'a stacked Board card (Social posts)', presentation: 'board', ownActions: true, preview: false, flat: true },
    { card: 'a Board card with Select alone', presentation: 'board', ownActions: false, preview: false },
] as const)('holds the picture and the ⋯ inside the frame of $card on a phone', async ({ presentation, ownActions, preview, ...rest }) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
    // A finger: neither a fine pointer nor hover.
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    try {
        await act(async () => root.render(<View style={{ width: 390, height: 844 }}>
            <SelectableCards presentation={presentation} ownActions={ownActions} preview={preview} {...('flat' in rest ? { flat: rest.flat } : {})} /></View>));
        const options = { viewport: { width: 390, height: 844 }, texts: 'flat' in rest ? [] : ['6d'], settle: (replay: () => Promise<void>) => act(replay) };
        await measureWebLayout(host, options);
        const row = host.querySelector<HTMLElement>('[data-testid="a"]')!.closest<HTMLElement>('[role="row"]')!;
        row.querySelector<HTMLElement>('[aria-label="More actions"]')!.dataset.testid = 'card-more';
        for (let node: HTMLElement | null = row.querySelector<HTMLElement>('[data-testid="card-more"]'); node && node !== row; node = node.parentElement)
            expect(getComputedStyle(node).opacity).not.toBe('0');
        const layout = await measureWebLayout(host, options);
        const frame = layout.rect('a:chrome');
        const more = layout.rect('card-more');
        const parts = preview ? [more, layout.rect('a:preview')] : [more];
        for (const part of parts) {
            expect(part.left, JSON.stringify({ frame, part })).toBeGreaterThanOrEqual(frame.left - 1);
            expect(part.right, JSON.stringify({ frame, part })).toBeLessThanOrEqual(frame.right + 1);
        }
        // The age keeps its own place: the ⋯ is never drawn over it.
        for (const age of layout.textRects('6d'))
            expect(age.right <= more.left || age.left >= more.right || age.bottom <= more.top || age.top >= more.bottom, JSON.stringify({ age, more })).toBe(true);
        // The card's rim is one pixel on each side.
        if (presentation === 'grid') expect(frame.width).toBeGreaterThanOrEqual(layout.rect('a:card').width - 2);
    } finally {
        await act(async () => root.unmount());
        dimensions.mockRestore();
        vi.unstubAllGlobals();
        host.remove();
    }
});

function PageContents({ children }: { children: React.ReactNode }) {
    const maxWidth = useLayoutMaxWidth();
    return <View style={{ width: '100%', maxWidth, alignSelf: 'center' }}>
        <PageHeader title="Collection page" />
        {children}
        {neighborSection}
    </View>;
}
const renderPageScroller = (children: React.ReactNode) => (
    <ItemList>
        <PageContents>{children}</PageContents>
    </ItemList>
);

function PageList() {
    const model = useHappierCollection({ items, keyOf, groups, window: { kind: 'complete' }, openKey: null, onOpenChange: () => {} });
    return <CoreCollectionScope renderPageScroller={renderPageScroller}>
        <Collection model={model} anatomy={anatomy} accessibilityLabel="Entries" presentation="list" detail="none" scroll="page"
            minListWidth={PLUGIN_CARD_MIN_WIDTH_PX} minDetailWidth={PLUGIN_CARD_MIN_WIDTH_PX} preferredListRatio={0.5} />
    </CoreCollectionScope>;
}

function PhoneSizes() {
    const model = useHappierCollection({ items, keyOf, window: { kind: 'complete' }, openKey: null, onOpenChange: () => {} });
    return <CoreCollectionScope renderPageScroller={renderPageScroller}>
        <Collection model={model} accessibilityLabel="Entries" presentation="list" detail="none" scroll="page"
            minListWidth={300} minDetailWidth={300} preferredListRatio={0.5}
            anatomy={{ ...anatomy, testID: keyOf, byline: () => 'In use', titleMetaAlign: 'row', titleMeta: () => '11.5 MB' }}
            useRowActions={(item) => item.key === 'a' ? { secondaryActions: [{ id: 'copy', label: 'Copy path' }], onSecondaryAction: () => {} } : {}} />
    </CoreCollectionScope>;
}

// A disk list on a phone: "8 small items" has no ⋯ and ended its size 37 px further right than the folder above it.
it('ends every phone row\'s value at one edge, with a ⋯ after it or not', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    try {
        await act(async () => root.render(<View style={{ width: 390, height: 844 }}><PhoneSizes /></View>));
        const layout = await measureWebLayout(host, { viewport: { width: 390, height: 844 }, texts: ['11.5 MB'], settle: replay => act(replay) });
        const sizes = layout.textRects('11.5 MB');
        expect(sizes).toHaveLength(2);
        expect(sizes[1]!.right).toBeCloseTo(sizes[0]!.right, 0);
    } finally {
        await act(async () => root.unmount());
        dimensions.mockRestore();
        vi.unstubAllGlobals();
        host.remove();
    }
});

function PluginsList() {
    const model = useHappierCollection({ items, keyOf, groups, window: { kind: 'complete' }, openKey: null, onOpenChange: () => {} });
    return <PluginsPageCollection model={model} anatomy={anatomy} accessibilityLabel="Entries" presentation="list"
        header={<PageHeader title="Collection page" />}
        footer={neighborSection}
        testID="plugins-page" />;
}

// Flat sections are what a person sees unless they choose cards in Appearance (7858c72c2db, b9eeba09463).
it.each([
    [1440, 'flat', 'Core page', PageList], [1440, 'sheet', 'Core page', PageList], [390, 'flat', 'Core page', PageList],
    [1440, 'flat', 'Plugins page', PluginsList], [1440, 'sheet', 'Plugins page', PluginsList], [390, 'flat', 'Plugins page', PluginsList],
] as const)('aligns page-list headings and row marks with their page anatomy at %i px in %s sections through %s', async (width, sections, _surfaceName, Surface) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View style={{ width }}>
            <ItemGroupDefaultSurfaceProvider value={sections}><Surface /></ItemGroupDefaultSurfaceProvider>
        </View>));
        const groupHeadings = ['First section', 'Second section'];
        const layout = await measureWebLayout(host, { viewport: { width, height: 1200 }, texts: ['Collection page', 'Neighbor section', ...groupHeadings], settle: (replay) => act(replay) });
        const left = (heading: string) => layout.textRects(heading)[0]!.left;
        const pageEdge = left('Neighbor section');
        expect.soft(Math.abs(left('Collection page') - pageEdge), 'Collection page').toBeLessThanOrEqual(1);
        for (const [index, item] of items.entries()) {
            const heading = groupHeadings[index]!;
            const mark = layout.rect(`mark:${item.key}`);
            // A group's title stands on its own rows (191eb869252). Laid out flat, both are on the page's text edge; a card
            // insets them together, as it does the neighbouring section's rows.
            expect.soft(Math.abs(mark.left + mark.width / 2 - HAPPIER_PAGE_METRICS.rowLeadingColumnPx / 2 - left(heading)), item.title).toBeLessThanOrEqual(1);
            expect.soft(Math.abs(mark.left - layout.rect('neighbor-mark').left), item.title).toBeLessThanOrEqual(1);
            if (sections === 'flat') expect.soft(Math.abs(left(heading) - pageEdge), heading).toBeLessThanOrEqual(1);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each([1440, 390])('stands the Artifacts list on the text edge of its title at %i px', async (width) => {
    const { ArtifactsBrowser } = await import('@/components/artifacts/ArtifactsBrowserScreen');
    const initialState = getStorage().getState();
    const artifact: DecryptedArtifact = {
        id: 'layout-note', title: 'Layout note', isDecrypted: true,
        header: { title: 'Layout note' }, headerVersion: 1, bodyVersion: 1,
        seq: 1, body: 'A note', createdAt: 1, updatedAt: 1, access: 'owner', storageMode: 'plain',
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        getStorage().setState({ settings: { ...initialState.settings,
            collectionDisplayPreferencesV1: { ...initialState.settings.collectionDisplayPreferencesV1,
                artifact: { ...initialState.settings.collectionDisplayPreferencesV1.artifact, presentation: 'list' } } } });
        await act(async () => root.render(<InjectedAuthProvider credentials={null}><View style={{ width }}><AppPaneProvider>
            <ItemGroupDefaultSurfaceProvider value="flat">
                <ArtifactsBrowser artifacts={[artifact]} loaded loadFailed={false} onRetry={() => {}} usage={null} />
            </ItemGroupDefaultSurfaceProvider>
        </AppPaneProvider></View></InjectedAuthProvider>));
        const title = t('artifacts.title');
        const layout = await measureWebLayout(host, { viewport: { width, height: 1200 }, texts: [title, 'Layout note'], settle: (replay) => act(replay) });
        // The row's fill reaches past the text; its content shares the header's text edge (8bdbcaed361, b9eeba09463).
        expect(Math.abs(rowTextEdge(layout.textRects('Layout note')[0]!) - layout.textRects(title)[0]!.left)).toBeLessThanOrEqual(1);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        getStorage().setState(initialState, true);
    }
});

it.each([1440, 390])('keeps a nested Managed size table on its enclosing card at %i px', async (width) => {
    const { ManagedSizeTable } = await import('@/components/settings/machines/managed/ManagedChoiceSections');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View style={{ width }}><ItemGroupDefaultSurfaceProvider value="sheet"><ItemList>
            <ItemGroup title="Size choices"><ManagedSizeTable
                sizes={[{ id: 'small', name: 'Small', cpu: '2 cores', memory: '4 GB', disk: '40 GB', spec: '2 cores · 4 GB' }]}
                value="small" onChange={() => {}} testID="managed-layout" />
            </ItemGroup>
        </ItemList></ItemGroupDefaultSurfaceProvider></View>));
        const layout = await measureWebLayout(host, { viewport: { width, height: 1200 }, texts: ['Size choices'], settle: replay => act(replay) });
        // The section's title stands one text inset inside the card's edge (8bdbcaed361); the table fills the card.
        const cardLeft = layout.textRects('Size choices')[0]!.left - HAPPIER_PAGE_METRICS.headingOpticalInsetPx;
        expect(Math.abs(layout.rect('managed-layout:stage').left - cardLeft)).toBeLessThanOrEqual(1);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each([1440, 390])('stands a flat section\'s table on the section\'s text edge at %i px, a list on a phone', async (width) => {
    const { ManagedSizeTable } = await import('@/components/settings/machines/managed/ManagedChoiceSections');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View style={{ width }}><ItemGroupDefaultSurfaceProvider value="flat"><ItemList>
            <ItemGroup title="Size choices"><ManagedSizeTable
                sizes={[{ id: 'small', name: 'Small', cpu: '2', memory: '4 GB', disk: '40 GB', spec: 'small', hourly: '$0.01' }]}
                value="small" onChange={() => {}} testID="flat-sizes" />
            </ItemGroup>
        </ItemList></ItemGroupDefaultSurfaceProvider></View>));
        const layout = await measureWebLayout(host, { viewport: { width, height: 1200 }, texts: ['Size choices', 'Size', 'Small'], settle: replay => act(replay) });
        const content = width === 390 ? rowTextEdge(layout.textRects('Small')[0]!) : layout.textRects('Size')[0]!.left;
        expect(Math.abs(content - layout.textRects('Size choices')[0]!.left)).toBeLessThanOrEqual(1);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

// An authored name is read whole on a page list and on its title, even when a phone at 200% text leaves
// 195 CSS px (FIN-QA-LARGETEXT T1): the row and the title grow instead of cutting the name.
const longItems = [{ key: 'long', group: 'first', title: 'FIN-QA-VARIANTS-B-1112 dispose of the retired staging Machine and its volumes' }];
function LongNameList() {
    const model = useHappierCollection({ items: longItems, keyOf, groups, window: { kind: 'complete' }, openKey: null, onOpenChange: () => {} });
    return <CoreCollectionScope renderPageScroller={renderPageScroller}>
        <Collection model={model} anatomy={longAnatomy} accessibilityLabel="Entries" presentation="list" detail="none" scroll="page"
            minListWidth={PLUGIN_CARD_MIN_WIDTH_PX} minDetailWidth={PLUGIN_CARD_MIN_WIDTH_PX} preferredListRatio={0.5} />
    </CoreCollectionScope>;
}
// A Library row: its name, then where it runs (lab two-line resting row).
const longAnatomy: CollectionAnatomy<Entry> = { ...anatomy, where: () => '3 steps · On a schedule' };

it('keeps a long authored row name and the collection title whole at 195 px', async () => {
    const { CollectionTitleButton } = await import('./CollectionTitleButton');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View style={{ width: 195 }}>
            <View style={{ flexDirection: 'row', paddingHorizontal: 16 }}>
                <CollectionTitleButton testID="space-title" label="All workflows" accessibilityLabel="All workflows"
                    expanded={false} hasPopup="menu" onPress={() => {}} scale="page" />
            </View>
            <LongNameList />
        </View>));
        const texts = [longItems[0]!.title, 'All workflows'];
        const layout = await measureWebLayout(host, { viewport: { width: 195, height: 1600 }, texts, settle: (replay) => act(replay) });
        for (const text of texts) {
            const rects = layout.textRects(text);
            expect(rects.length, text).toBeGreaterThan(0);
            for (const rect of rects) {
                expect(rect.clipped, `${text}: ${JSON.stringify(rect)}`).toBe(false);
                expect(rect.right, text).toBeLessThanOrEqual(195);
            }
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

// One title control shows several names in turn (a phone's Workflows · Runs switch keeps the same Space title in
// place): each name decides its own step, so a short name after a longer one keeps the phone's hero size.
it('keeps the hero title step when a phone title changes to a name that fits', async () => {
    const { HappierCollectionTitleButton } = await import('@happier-dev/plugin-ui/presentation');
    const { collectionTitleStyles } = await import('./CollectionTitleButton');
    const { Text } = await import('@/components/ui/text/Text');
    const title = (label: string) => <View style={{ width: 390 }}>
        <View style={{ flexDirection: 'row', paddingHorizontal: 16 }}>
            <HappierCollectionTitleButton testID="space-title" label={label} accessibilityLabel={label} expanded={false}
                hasPopup="menu" onPress={() => {}} scale="page" phone styles={collectionTitleStyles} Text={Text} chevron={null} />
        </View>
    </View>;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(title('All workflows')));
        const first = await measureWebLayout(host, { viewport: { width: 390, height: 400 }, texts: ['All workflows'], settle: (replay) => act(replay) });
        const heroSize = first.textRects('All workflows')[0]?.fontSize;
        await act(async () => root.render(title('All runs')));
        const second = await measureWebLayout(host, { viewport: { width: 390, height: 400 }, texts: ['All runs'], settle: (replay) => act(replay) });
        expect(heroSize).toBeGreaterThan(20);
        expect(second.textRects('All runs')[0]?.fontSize).toBe(heroSize);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

// A lens wider than its share of the folded toolbar's line (here: all but 40 px of it) (Triage Tasks: Mine · Agents · Everyone and Views,
// DESIGN-ACCEPT-209 at 308 px) gives the arrangement switch the next line instead of having it drawn over it.
function WideLensList({ lensWidth }: { lensWidth: number }) {
    const model = useHappierCollection({ items, keyOf, groups, window: { kind: 'complete' }, openKey: null, onOpenChange: () => {} });
    return <CoreCollectionScope renderPageScroller={renderPageScroller}>
        <Collection model={model} anatomy={anatomy} accessibilityLabel="Entries" presentation="list" detail="none" scroll="page"
            minListWidth={PLUGIN_CARD_MIN_WIDTH_PX} minDetailWidth={PLUGIN_CARD_MIN_WIDTH_PX} preferredListRatio={0.5}
            header={(slots) => <CollectionToolbar slots={slots} testID="toolbar"
                lens={<View testID="wide-lens" style={{ width: lensWidth, height: 28 }} />}
                views={{ label: 'Arrange', value: 'list', onChange: () => {},
                    options: [{ value: 'list', label: 'List', icon: 'list', testID: 'view:list' },
                        { value: 'board', label: 'Board', icon: 'board', testID: 'view:board' }] }} />} />
    </CoreCollectionScope>;
}

it('keeps the Sessions Add filter menu open after typing t with colliding Projects', async () => {
    const { buildCollectionConditionEditorLabels, CollectionFilterMenu } = await import('@happier-dev/plugin-ui/components');
    const { buildSessionListConditionBindings, buildSessionListConditionModel } =
        await import('@/components/sessions/shell/search/sessionListConditionFields');
    const { buildSessionListConditionLabels, buildSessionListFilterEditorLabels } = await import('@/components/sessions/shell/search/SessionListFilterControl');
    const { createSessionListViewFilterDefaults } = await import('@/components/sessions/shell/search/sessionListViewFilters');
    const editorLabels = buildSessionListFilterEditorLabels();
    const labels = buildCollectionConditionEditorLabels((key, fallback) => fallback ?? key);
    const project = { serverId: 'home-a', projectKey: 'tools', label: 'Tools' };
    const { bindings } = buildSessionListConditionBindings({ editorLabels, copy: buildSessionListConditionLabels(),
        homes: [{ serverId: 'home-a', label: 'Home A' }, { serverId: 'home-b', label: 'Home B' }],
        scopesAvailable: { my_work: true, assigned_to_me: true, following: true, involving_me: true, all_accessible: true },
        tags: [], audiences: [], attentionAvailable: true, inactiveVisibilityAvailable: true, sourceAvailable: true,
        projects: [project, { ...project }, { ...project, serverId: 'home-b', label: 'Tools on Home B' }],
    });
    const model = buildSessionListConditionModel(createSessionListViewFilterDefaults({ homeServerIds: ['home-a', 'home-b'] }), true, bindings);
    const onChange = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<CoreCollectionScope>
            <CollectionFilterMenu filter={{ model, labels, onChange }} trigger="add" open testID="sessions-add-filter" />
        </CoreCollectionScope>));
        const input = document.querySelector<HTMLInputElement>(`input[placeholder="${labels.add}"]`)!;
        expect(input).not.toBeNull();
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 't');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const projects = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')]
            .filter(row => row.textContent?.includes('Tools'));
        expect(projects).toHaveLength(2);
        await act(async () => projects.find(row => !row.textContent?.includes('Home B'))!.click());
        expect(onChange).toHaveBeenCalledWith({ type: 'add', condition: { fieldId: 'projects', operator: 'is',
            values: [{ serverId: 'home-a', projectKey: 'tools' }] } });
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each(['Tasks', 'PRs & Issues'] as const)('keeps the %s search and controls on one rail at 1440 and the table header close beneath', async (title) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const noop = () => {};
    function TriageTable() {
        const model = useHappierCollection({ items, keyOf, openKey: null, onOpenChange: noop });
        return <Collection model={model} anatomy={{ ...anatomy, age: () => '6d' }} accessibilityLabel={title} title={title}
            presentation="table" detail="none" minListWidth={300} minDetailWidth={300}
            preferredListRatio={0.5} testID="triage-geometry"
            search={{ label: `Search ${title}`, value: '', onValueChange: noop, testID: 'triage-geometry-search' }}
            header={slots => <CollectionToolbar slots={slots} statusPlacement="footer" testID="triage-geometry-toolbar"
                sectionSwitch={<Select label="Page" presentation="segmented" onChange={noop} value={title}
                    options={[{ value: 'Tasks', label: 'Tasks', testID: 'triage-geometry-tab' }, { value: 'PRs & Issues', label: 'PRs & Issues' }]} />}
                refine={{ label: 'Filter entries', sheet: { header: 'none', render: () => null } }}
                views={{ label: 'View', value: 'list', onChange: noop,
                    options: [{ value: 'list', label: 'List', icon: 'list' }, { value: 'board', label: 'Board', icon: 'board' }] }}
                primary={{ label: 'New task', testID: 'triage-geometry-add', onPress: noop }} />} />;
    }
    try {
        await act(async () => root.render(<View style={{ width: 1344, height: 860, marginTop: 40 }}>
            <CoreCollectionScope><FToolbarChrome><TriageTable /></FToolbarChrome></CoreCollectionScope>
        </View>));
        host.querySelector('[aria-label="View"]')!.setAttribute('data-testid', 'triage-geometry-view');
        host.querySelector('[aria-label="Filter entries"]')!.setAttribute('data-testid', 'triage-geometry-filter');
        const layout = await measureWebLayout(host, { viewport: { width: 1440, height: 900 },
            texts: ['Name', fOriginName], settle: replay => act(replay) });
        const search = layout.rect('triage-geometry-search.field');
        const tab = layout.rect('triage-geometry-tab');
        const filter = layout.rect('triage-geometry-filter');
        const view = layout.rect('triage-geometry-view');
        const origin = layout.textRects(fOriginName)[0]!;
        const add = layout.rect('triage-geometry-add');
        const center = (rect: typeof search) => rect.top + rect.height / 2;
        expect.soft(search.height).toBe(28);
        for (const [left, right] of [[tab, search], [search, filter], [filter, view], [view, origin], [origin, add]]) {
            expect.soft(left!.right).toBeLessThanOrEqual(right!.left);
            expect.soft(Math.abs(center(left!) - center(right!))).toBeLessThanOrEqual(1);
        }
        const header = layout.textRects('Name')[0]!;
        expect.soft(header.top).toBeGreaterThan(layout.rect('triage-geometry-toolbar').bottom);
        expect.soft(header.top).toBeLessThanOrEqual(135);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('leaves the section switch clickable while the folded search is collapsed', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const noop = () => {};
    function CollapsedSearchCollection() {
        const model = useHappierCollection({ items, keyOf, openKey: null, onOpenChange: noop });
        return <Collection model={model} anatomy={anatomy} accessibilityLabel="Tasks" title="Tasks"
            presentation="list" detail="none" minListWidth={300} minDetailWidth={300} preferredListRatio={0.5} testID="collapsed-search"
            search={{ label: 'Search Tasks', value: '', onValueChange: noop, testID: 'collapsed-search-field' }}
            header={slots => <CollectionToolbar slots={slots} testID="collapsed-search-toolbar"
                sectionSwitch={<Select label="Page" presentation="segmented" onChange={noop} value="Tasks"
                    options={[{ value: 'Tasks', label: 'Tasks', testID: 'collapsed-search-tab' }, { value: 'PRs & Issues', label: 'PRs & Issues', testID: 'collapsed-search-other-tab' }]} />}
                primary={{ label: 'New task', onPress: noop }} />} />;
    }
    try {
        await act(async () => root.render(<View style={{ width: 480, height: 800 }}>
            <CoreCollectionScope><CollapsedSearchCollection /></CoreCollectionScope>
        </View>));
        const layout = await measureWebLayout(host, { viewport: { width: 480, height: 900 }, settle: replay => act(replay) });
        // The folded search is closed: nothing it keeps mounted may take the pointer from the controls beside it.
        expect(layout.rect('collapsed-search-tab').receivesPointer).toBe(true);
        expect(layout.rect('collapsed-search-other-tab').receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('keeps the section switch, View and create on one rail row', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View style={{ width: 680, height: 800 }}><ToolbarCollection presentation="list" /></View>));
        expect(host.querySelector('[data-testid="rail-board"]')).toBeNull();
        host.querySelector('[aria-label="Arrange"]')!.setAttribute('data-testid', 'rail-view');
        const layout = await measureWebLayout(host, { viewport: { width: 680, height: 900 }, settle: replay => act(replay) });
        const section = layout.rect('rail-leading');
        const view = layout.rect('rail-view');
        const create = layout.rect('rail-create');
        expect(section.left).toBeCloseTo(layout.rect('toolbar').left, 0);
        expect(section.right).toBeLessThanOrEqual(view.left);
        expect(view.right).toBeLessThanOrEqual(create.left);
        expect(view.top + view.height / 2).toBeCloseTo(section.top + section.height / 2, 0);
        expect(create.top).toBeCloseTo(view.top, 0);
        expect(host.textContent).not.toContain('Updated just now');
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each([308, 390])('keeps the arrangement switch clear of a wide lens in the folded toolbar at %i px', async (width) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View style={{ width }}><WideLensList lensWidth={width - 40} /></View>));
        const layout = await measureWebLayout(host, { viewport: { width, height: 900 }, settle: (replay) => act(replay) });
        const lens = layout.rect('wide-lens');
        const toolbar = layout.rect('toolbar');
        for (const text of ['view:list', 'view:board']) {
            const rect = layout.rect(text);
            const overlaps = rect.left < lens.right && rect.right > lens.left && rect.top < lens.bottom && rect.bottom > lens.top;
            expect(overlaps, `${text} ${JSON.stringify(rect)} over lens ${JSON.stringify(lens)}`).toBe(false);
            expect(rect.right, text).toBeLessThanOrEqual(toolbar.right + 1);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

// Triage Tasks on a phone (TRIAGE-DESIGN-ACCEPT-250 F9): the page switch and Views, whose tasks (Mine · Agents ·
// Everyone), and List | Board took three toolbar lines, the last one holding the switch alone. The scope takes the line
// under the lens, so the arrangement switch stays with the lens and the toolbar is two lines.
function ScopedList({ lensWidth }: { lensWidth: number }) {
    const model = useHappierCollection({ items, keyOf, groups, window: { kind: 'complete' }, openKey: null, onOpenChange: () => {} });
    return <CoreCollectionScope renderPageScroller={renderPageScroller}>
        <Collection model={model} anatomy={anatomy} accessibilityLabel="Entries" presentation="list" detail="none" scroll="page"
            minListWidth={PLUGIN_CARD_MIN_WIDTH_PX} minDetailWidth={PLUGIN_CARD_MIN_WIDTH_PX} preferredListRatio={0.5}
            header={(slots) => <CollectionToolbar slots={slots} testID="toolbar"
                lens={<View testID="lens" style={{ width: lensWidth, height: 32 }} />}
                scope={<View testID="scope" style={{ width: 208, height: 32 }} />}
                views={{ label: 'Arrange', value: 'list', onChange: () => {},
                    options: [{ value: 'list', label: 'List', icon: 'list', testID: 'view:list' },
                        { value: 'board', label: 'Board', icon: 'board', testID: 'view:board' }] }} />} />
    </CoreCollectionScope>;
}

it.each([
    { where: 'a phone (its scope takes the line under the lens)', width: 390, lensWidth: 226, beside: false },
    { where: 'a narrowed wide list (its scope stays beside the lens)', width: 700, lensWidth: 60, beside: true },
])('keeps the arrangement switch on the lens line beside a scope on $where', async ({ width, lensWidth, beside }) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View style={{ width }}><ScopedList lensWidth={lensWidth} /></View>));
        const layout = await measureWebLayout(host, { viewport: { width, height: 900 }, settle: (replay) => act(replay) });
        const lens = layout.rect('lens');
        const scope = layout.rect('scope');
        const board = layout.rect('view:board');
        expect(board.top, JSON.stringify({ lens, board })).toBeLessThan(lens.bottom);
        expect(scope.top < lens.bottom && scope.bottom > lens.top, JSON.stringify({ lens, scope })).toBe(beside);
        if (!beside) expect(scope.top).toBeGreaterThanOrEqual(board.bottom);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

// A list narrowed beside a detail pane (Triage Tasks at 1440, DESIGN-ACCEPT-209): the page's name beside the search
// left the field about 70 px ("Searc"). The name takes its own line instead, so the search keeps a readable width.
function TitledSearchList() {
    const model = useHappierCollection({ items, keyOf, groups, window: { kind: 'complete' }, openKey: null, onOpenChange: () => {} });
    return <CoreCollectionScope renderPageScroller={renderPageScroller}>
        <Collection model={model} anatomy={anatomy} accessibilityLabel="Entries" presentation="list" detail="none" scroll="page"
            minListWidth={PLUGIN_CARD_MIN_WIDTH_PX} minDetailWidth={PLUGIN_CARD_MIN_WIDTH_PX} preferredListRatio={0.5}
            search={{ label: 'Search tasks', value: '', onValueChange: () => {}, testID: 'search' }}
            header={(slots) => <CollectionToolbar slots={{ ...slots, title: <View testID="page-name" style={{ width: 165, height: 32 }} /> }}
                testID="toolbar" lens={<View style={{ width: 200, height: 28 }} />}
                primary={{ label: 'New task', onPress: () => {} }}
                more={{ label: 'More', items: [{ id: 'refresh', label: 'Refresh' }], onSelect: () => {} }} />} />
    </CoreCollectionScope>;
}

it.each([400, 780])('gives the search a readable width beside a page name in the folded toolbar at %i px', async (width) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<View style={{ width }}><TitledSearchList /></View>));
        const layout = await measureWebLayout(host, { viewport: { width, height: 900 }, settle: (replay) => act(replay) });
        const field = layout.rect('search.field');
        const name = layout.rect('page-name');
        expect(field.width, JSON.stringify(field)).toBeGreaterThanOrEqual(220);
        // Neither is drawn over the other; with room for both, the name stays on the search's line.
        expect(field.top >= name.bottom || field.left >= name.right).toBe(true);
        if (width === 780) expect(field.top).toBeLessThan(name.bottom);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

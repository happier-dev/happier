/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HappierUiPlatformProvider } from '@happier-dev/plugin-ui/environment';
import type { CollectionFilter } from '@happier-dev/plugin-ui/components';
import { createDefaultCollectionSpaceV1 } from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';
import { DEFAULT_REVIEW_LIST_FILTER_V1, reviewListFilterFieldsV1, type ReviewListFilterV1 } from '@happier-dev/protocol/reviews/reviewListFilterV1';
import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

installPopoverCommonModuleMocks({
    reactNative: async () => ({
        ...await vi.importActual<typeof import('react-native-web')>('react-native-web'),
        // Physical layout is the boundary; the column, its search, the funnel, the menus and Popover stay real.
        useWindowDimensions: () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }),
        Dimensions: { get: () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }), addEventListener: () => ({ remove: () => {} }) },
    }),
});
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { CollectionList, CollectionShellColumnScope } = await import('./CollectionList');
const { ScopedFilterMenu, useCollectionConditionHeader } = await import('./useCollectionConditionHeader');
const { useCollectionSpaceHeader } = await import('./useCollectionSpaceHeader');

const FUNNEL = new DOMRect(300, 120, 28, 28);
const TITLE = new DOMRect(16, 120, 120, 28);

/** A saved-space list's column, as Reviews, Discussions, Workflows and Services draw theirs, with a filter on. */
function SpaceColumn() {
    const base = React.useMemo(() => createDefaultCollectionSpaceV1('review'), []);
    const [filters, setFilters] = React.useState<ReviewListFilterV1>({ needsDecision: true });
    const [query, setQuery] = React.useState('');
    const header = useCollectionSpaceHeader({ entityKind: 'review', testIDPrefix: 'list', defaultName: 'Reviews',
        view: { spaces: [base], selectedSpaceId: base.id, selectedSpace: base, activeSpace: base,
            spacesEnabled: true, spacesReady: true, spaceSettingsScope: { serverId: 'home', accountId: 'alice' },
            filters, setFilters: next => { setFilters(next); return true; } },
        registry: reviewListFilterFieldsV1, bindings: {}, defaultIcon: base.icon });
    return <CollectionList titleControl={<>{header.titleControl}{header.overlays}</>} conditions={header.conditionRow}
        search={{ testID: 'list-search', value: query, onChangeText: setQuery, placeholder: 'Search',
            trailing: header.filterButton, held: header.searchHeld }}><div /></CollectionList>;
}

/** Sessions' own chrome, which holds its search with the same menu. */
function SessionsColumn({ Chrome }: Readonly<{ Chrome: typeof import('@/components/sessions/shell/search/SessionListSearchChrome').SessionListSearchChrome }>) {
    const [filters, setFilters] = React.useState<ReviewListFilterV1>(DEFAULT_REVIEW_LIST_FILTER_V1);
    const [query, setQuery] = React.useState('');
    const [open, setOpen] = React.useState(false);
    const { model, applyEdit } = useCollectionConditionHeader({ testIDPrefix: 'unused', registry: reviewListFilterFieldsV1, bindings: {},
        filters, setFilters, baseFilter: DEFAULT_REVIEW_LIST_FILTER_V1 });
    const build = (labels: CollectionFilter['labels']): CollectionFilter => ({ model, labels, onChange: applyEdit });
    return <Chrome rowLayout={{ preset: 'calm' }} searchQuery={query} onSearchQueryChange={setQuery}
        filterControl={<button data-testid="sessions-open-filter" onClick={() => setOpen(true)}>My work</button>}
        filterButton={{ open, onOpen: () => setOpen(true),
            menu: <ScopedFilterMenu build={build} trigger="funnel" activeCount={0} open={open} onOpenChange={setOpen} testID="session-list-filter-open" /> }} />;
}

const at = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
function isHidden(element: Element): boolean {
    for (let node: Element | null = element; node; node = node.parentElement) if (getComputedStyle(node).display === 'none') return true;
    return false;
}
const settled = () => act(async () => { await vi.advanceTimersByTimeAsync(400); });
/** A press moves focus to the control before it activates it, as a browser's does. */
const press = async (id: string) => {
    expect(at(id), id).not.toBeNull();
    await act(async () => { at(id)!.focus(); at(id)!.click(); });
    await settled();
};
const key = async (value: string) => {
    await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, composed: true })); });
    await settled();
};
const filterMenu = () => document.querySelector('[data-testid^="dropdown-option-collection-filter"]')?.closest<HTMLElement>('[id^="popover-"]') ?? null;

const tokens = () => [...document.querySelectorAll('[data-testid^="list-filter-token:"]')].filter(token => !isHidden(token));

const COLUMNS = [
    { column: 'a saved-space column', field: 'list-search', funnel: 'list-filter-open',
        render: async () => <SpaceColumn />,
        openFromTitle: async () => { await press('list-title'); await press('list-menu-filter'); }, filterOn: true },
    { column: 'the Sessions column', field: 'session-list-search-input', funnel: 'session-list-filter-open',
        render: async () => {
            const { SessionListSearchChrome } = await import('@/components/sessions/shell/search/SessionListSearchChrome');
            return <SessionsColumn Chrome={SessionListSearchChrome} />;
        },
        openFromTitle: () => press('sessions-open-filter'), filterOn: false },
] as const;

describe.each(COLUMNS)('the filter of $column on the web while its search is folded', ({ field, funnel, render, openFromTitle, filterOn }) => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    const fieldShown = () => { const input = at(field); return input !== null && !isHidden(input); };
    const expectMenuUnderFunnel = () => {
        const menu = filterMenu();
        expect(menu).not.toBeNull();
        // A menu that never measured its funnel stays mounted and transparent.
        expect(menu!.style.opacity).toBe('1');
        expect(Number.parseFloat(menu!.style.top)).toBeGreaterThanOrEqual(FUNNEL.bottom);
        expect(Number.parseFloat(menu!.style.top)).toBeLessThan(FUNNEL.bottom + 16);
        expect(fieldShown()).toBe(true);
        expect(document.activeElement).not.toBe(at(field));
    };

    beforeEach(async () => {
        const element = await render();
        vi.useFakeTimers();
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            // What stands under `display: none` has no box: the folded field's funnel measures 0x0.
            if (isHidden(this)) return new DOMRect(0, 0, 0, 0);
            if (this.closest('[id^="popover-"]')) return new DOMRect(0, 0, 320, 250);
            const button = at(funnel);
            const input = at(field);
            if (button && (button.contains(this) || (this.contains(button) && !this.contains(input)))) return FUNNEL;
            return this.closest('[data-testid="list-title"]') ? TITLE : new DOMRect(0, 0, 1440, 1000);
        });
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        await act(async () => root.render(<HappierUiPlatformProvider platform={{ platform: 'web', colorScheme: 'light' }}>
            <CollectionShellColumnScope>{element}</CollectionShellColumnScope></HappierUiPlatformProvider>));
        await settled();
        expect(fieldShown()).toBe(false);
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('opens from the title under the field it unfolds, and folds the field again when it closes', async () => {
        await openFromTitle();
        expectMenuUnderFunnel();
        await key('Escape');
        expect(filterMenu()).toBeNull();
        expect(fieldShown()).toBe(false);
    });

    it('hands focus to the magnifier when it closes after opening from the title', async () => {
        await openFromTitle();
        await key('Escape');
        // A filter that is on does not keep the field open: its tokens say it.
        expect(fieldShown()).toBe(false);
        if (filterOn) expect(tokens()).not.toHaveLength(0);
        expect(at(`${field}:toggle`)).not.toBeNull();
        expect(document.activeElement).toBe(at(`${field}:toggle`));
    });

    it.runIf(filterOn)('leaves focus in the form its last row opens', async () => {
        await openFromTitle();
        await press('dropdown-option-collection-filter-menu_save-view');
        expect(filterMenu()).toBeNull();
        expect(fieldShown()).toBe(false);
        expect(at('list-name')).not.toBeNull();
        expect(document.activeElement).toBe(at('list-name'));
    });

    it('opens on F, then folds the field and hands focus to the magnifier when it closes', async () => {
        await key('f');
        expectMenuUnderFunnel();
        await key('Escape');
        expect(filterMenu()).toBeNull();
        expect(fieldShown()).toBe(false);
        expect(document.activeElement).toBe(at(`${field}:toggle`));
    });

    it('leaves a search the person opened with the magnifier open when it closes', async () => {
        await press(`${field}:toggle`);
        expect(document.activeElement).toBe(at(field));
        await press(funnel);
        expectMenuUnderFunnel();
        await key('Escape');
        expect(filterMenu()).toBeNull();
        expect(fieldShown()).toBe(true);
        expect(document.activeElement).toBe(at(funnel));
    });
});

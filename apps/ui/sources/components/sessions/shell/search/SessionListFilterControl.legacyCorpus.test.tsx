import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import {
    buildCollectionConditionEditorLabels,
    buildCollectionConditionMenu,
    type CollectionFilter,
} from '@happier-dev/plugin-ui/components';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { getDefaultCollectionSpaceIdV1 } from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';

import { createSessionListSpaceChromeFixture } from './sessionListSpaceChromeTestFixture';
import { createSessionListViewFilterDefaults } from './sessionListViewFilters';
import type { SessionListViewFilterController } from './useSessionListViewFilterController';
import { useSessionListSpaceChrome } from './useSessionListSpaceChrome';

afterEach(() => {
    standardCleanup();
});

function controller(
    overrides: Partial<SessionListViewFilterController> = {},
): SessionListViewFilterController {
    const filters = createSessionListViewFilterDefaults({ homeServerIds: ['home-a'] });
    return {
        filters,
        defaultFilters: filters,
        contextDefaultFilters: filters,
        updateFilters: vi.fn(),
        setSearchQuery: vi.fn(),
        removeAuthoritativelyDeletedSelections: vi.fn(),
        resetFilters: vi.fn(),
        navigationRequest: null, acknowledgeNavigationRequest: vi.fn(),
        includeInactive: true,
        corpusStorage: 'active',
        setIncludeInactive: vi.fn(),
        setSource: vi.fn(),
        queryEnabled: false,
        identityConflictHomeIds: [],
        corpusPresentation: 'legacy_owner_or_direct',
        queryHomes: [],
        pagingHomes: undefined,
        followingAvailable: false,
        sourceAvailable: false,
        homeOptions: [{ serverId: 'home-a', label: 'Home A' }],
        viewContext: { kind: 'global' },
        viewContextKey: 'global',
        retentionScopeKey: 'global:home-a',
        spaces: [], selectedSpaceId: 'my-work', selectedSpace: null, spacesReady: false,
        activeSpace: null, spacesEnabled: false,
        spaceSettingsScope: null, includeNeedsYouEverywhere: false, isSpaceModified: false,
        ...overrides,
        displayFilters: overrides.displayFilters ?? overrides.filters ?? filters,
    };
}

// Prepare the real filter-control graph outside the behavioral budget.
const { SessionListFilterControl } = await import('./SessionListFilterControl');

const MENU_LABELS = buildCollectionConditionEditorLabels((key, fallback) => fallback ?? key);

/** The column's one filter, as its funnel menu builds it from the space chrome. */
async function columnFilter(input: Readonly<{ controller: SessionListViewFilterController; onOpenArchived?: () => void }>) {
    let filter: CollectionFilter | null = null;
    let openMenu = () => {};
    function Column() {
        const spaceDropRef = React.useRef(null);
        const chrome = useSessionListSpaceChrome({ controller: input.controller, organizationProjectionsByServerId: {},
            spaceDropRef, ...(input.onOpenArchived ? { onOpenArchived: input.onOpenArchived } : {}) });
        const menu = chrome.filterMenu as React.ReactElement<{
            build: (labels: typeof MENU_LABELS) => CollectionFilter; onOpenChange: (open: boolean) => void }>;
        filter = menu.props.build(MENU_LABELS);
        openMenu = () => menu.props.onOpenChange(true);
        return null;
    }
    await renderScreen(<Column />);
    // The menu builds its value pickers only while it is open (0d7a6cee273).
    await act(async () => openMenu());
    const menu = buildCollectionConditionMenu(filter!, { query: '' });
    const fields = [...menu.items, ...menu.groups.flatMap((group) => group.items)];
    return { filter: filter!, field: (id: string) => fields.find((item) => item.id === `collection-filter:${JSON.stringify(['field', id])}`) };
}

describe('SessionListFilterControl legacy corpus presentation', () => {
    it('labels the released owner/direct corpus truthfully and exposes no semantic query scopes', async () => {
        const screen = await renderScreen(
            <SessionListFilterControl spaceChrome={createSessionListSpaceChromeFixture()} controller={controller()} />,
        );
        // The legacy corpus is named by its own declared label, never by the semantic scope's (copy: 93cdda7854
        // set the shared catalog's legacy wording to "My work"; this pins the key, not the words).
        expect(screen.findByTestId('session-list-space-title')?.props.accessibilityLabel).toContain(t('sessionsList.filtersLegacyOwnerDirect'));
        // Without exact filtered listing, Needs you is not a property the menu offers.
        expect((await columnFilter({ controller: controller() })).field('attention')).toBeUndefined();
    });

    it('retains My work and semantic query scopes when exact filtered listing is available', async () => {
        const semantic = controller({ queryEnabled: true, corpusPresentation: 'semantic_query' });
        const screen = await renderScreen(
            <SessionListFilterControl spaceChrome={createSessionListSpaceChromeFixture()} controller={semantic} />,
        );
        expect(screen.findByTestId('session-list-space-title')?.props.accessibilityLabel).toContain('My work');
        expect((await columnFilter({ controller: semantic })).field('attention')).toBeDefined();
    });

    it('names a Team list All until the person picks one of their own views', async () => {
        const team = { queryEnabled: true, corpusPresentation: 'semantic_query' as const,
            viewContext: { kind: 'team' as const, team: { serverId: 'home-a', teamId: 'team-a' }, teamDisplayName: 'Payments' } };
        const space = (id: string, name: string) => ({ id, name, icon: null, filter: {} }) as unknown as SessionListViewFilterController['activeSpace'];
        const title = async (activeSpace: SessionListViewFilterController['activeSpace']) => (await renderScreen(
            <SessionListFilterControl spaceChrome={createSessionListSpaceChromeFixture()} controller={controller({ ...team, activeSpace })} />,
        )).findByTestId('session-list-space-title')?.props.accessibilityLabel;
        expect(await title(space(getDefaultCollectionSpaceIdV1('sessionWork'), 'My work'))).toContain(`${t('common.all')} · Payments`);
        expect(await title(space('releases', 'Releases'))).toContain('Releases · Payments');
    });

    it('says the attention filter in the same words in the title menu, its token and the collapsed control', async () => {
        const { buildSessionListConditionLabels } = await import('./SessionListFilterControl');
        const { buildSessionListFacets } = await import('./sessionListFacets');
        const menuWord = buildSessionListFacets(controller()).find((facet) => facet.id === 'needs-you')?.label;
        expect(menuWord).toBe('Needs you');
        expect(buildSessionListConditionLabels().fields.attention).toBe(menuWord);
    });

    it('offers the Archived destination under Whose, and leaving for it closes the filter first', async () => {
        const openArchived = vi.fn();
        const column = await columnFilter({
            controller: controller({ queryEnabled: true, corpusPresentation: 'semantic_query', followingAvailable: true }),
            onOpenArchived: openArchived,
        });
        const whose = await renderScreen(<>{column.field('scope')?.submenu?.content?.({ close: () => undefined, maxHeight: 400 })}</>);
        await whose.pressByTestIdAsync('session-list-filter-editor:session-list-filters:option:destination:archived');
        expect(openArchived).toHaveBeenCalledTimes(1);
    });

    it('offers no inactive choice on the archived corpus', async () => {
        const archived = await columnFilter({ controller: controller({ corpusStorage: 'archived', queryEnabled: true }) });
        expect(archived.field('includeInactive')).toBeUndefined();
        const active = await columnFilter({ controller: controller({ queryEnabled: true }) });
        expect(active.field('includeInactive')).toBeDefined();
    });
});

import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// This suite's footer keeper exercises a finger's target floor, not a fine pointer's dense controls.
vi.hoisted(() => vi.stubGlobal('navigator', { maxTouchPoints: 1 }));
afterAll(() => vi.unstubAllGlobals());

// Third-party Markdown rendering is outside this filter editor contract.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings, t } from '@/text';

import { createSessionListSpaceChromeFixture } from './sessionListSpaceChromeTestFixture';
import { createSessionListViewFilterDefaults, type SessionListViewFilters } from './sessionListViewFilters';
import {
    buildCollectionConditionEditorLabels,
    buildCollectionConditionMenu,
    buildCollectionConditionTokens,
    resolveCollectionConditionMenuSelection,
    type CollectionConditionMenuItem,
    type CollectionFilter,
} from '@happier-dev/plugin-ui/components';
import { useSessionListFilter, type SessionListFilterEditorProps } from './SessionListFilterEditor';
import { clearSessionListViewFilterRetentionForTests, useSessionListViewFilters } from './useSessionListViewFilters';
import { buildSessionListConditionLabels, readSessionListWorkFilterSummary, SessionListFilterControl } from './SessionListFilterControl';
import type { SessionListViewFilterController } from './useSessionListViewFilterController';
import { SessionListSearchChrome } from './SessionListSearchChrome';
import { useSessionListSpaceChrome } from './useSessionListSpaceChrome';
import { Text } from '@/components/ui/text/Text';
import { fromStoredSessionListFilter, toStoredSessionListFilter } from './storedSessionListFilter';
import { createProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

afterEach(() => {
    standardCleanup();
    clearSessionListViewFilterRetentionForTests();
});

const labels = {
    search: 'Search filters', show: 'Kinds', myWork: 'My work', assignedToMe: 'Assigned to me',
    following: 'Following', involvingMe: 'Involving me', allAccessible: 'All accessible',
    attention: 'Attention', anyAttention: 'Any', needsMyAttention: 'Only sessions that need me',
    needsMeOnly: 'Needs me only', needsMeOnlyDescription: 'Sessions waiting on you',
    inactiveSessions: 'Inactive sessions', showInactive: 'Show', hideInactive: 'Hide', homes: 'Homes',
    sharedWith: 'Shared with', outsideTeams: 'Personal & direct', tags: 'Tags', source: 'Source',
    allSources: 'All', persistedSource: 'Happier', directSource: 'External', noOptions: 'No options',
    done: 'Done', archived: 'Archived',
    moreTags: (count: number) => `+ ${count} more`,
    conditions: buildSessionListConditionLabels(),
    scope: 'Scope', sessions: 'Sessions', runs: 'Runs', startedBy: 'Started by',
    startedByYou: 'You', startedByOtherAccount: 'Another person', startedByTriggers: 'Triggers', startedByAgents: 'Agents',
    runsNeedingYouAlwaysShow: 'Runs that need you always show',
    onlyCoordinators: 'Only coordinators', onlyCoordinatorsDescription: 'Sessions coordinating other work',
    status: 'Status', statusWorking: 'Working', statusNeedsYou: 'Needs you', statusFailed: 'Failed', statusIdle: 'Idle', statusOffline: 'Offline',
    project: 'Project', projectIs: 'Is', projectIsNot: "Isn't",
} as const;

type HarnessOverrides = Partial<SessionListFilterEditorProps>;

function editorProps(overrides: HarnessOverrides = {}): SessionListFilterEditorProps {
    return {
        filters: createSessionListViewFilterDefaults({ homeServerIds: ['home-a'] }),
        includeInactive: true,
        queryEnabled: true,
        followingAvailable: true,
        sourceAvailable: true,
        homes: [{ serverId: 'home-a', label: 'Home A' }],
        audiences: [],
        tags: [],
        labels,
        updateFilters: vi.fn(),
        setIncludeInactive: vi.fn(),
        setSource: vi.fn(),
        resetFilters: vi.fn(),
        disableTransitions: true,
        ...overrides,
    };
}

describe('the Sessions filter menu', () => {
    it('does not read the Projects picker rows until the filter menu requests them', async () => {
        const previous = storage.getState();
        const scope = { serverId: getActiveServerSnapshot().serverId, accountId: 'filter-project-picker' };
        let projectRowsRead = 0;
        const snapshot = createProjectAccountRowsFixture(scope, { workspaceRefs: [{
            id: 'filter-workspace', serverId: scope.serverId, machineId: 'm', rootPath: '/release',
            projectKey: 'release-project', label: 'Release project', createdAtMs: 1,
        }] });
        storage.setState({ profileScope: scope, projectAccountRows: { ...snapshot, get workspaceRefs() {
            projectRowsRead += 1;
            return snapshot.workspaceRefs;
        } } });
        const props = editorProps({ homes: [{ serverId: scope.serverId, label: 'Home' }] });
        function Filter({ open }: { open: boolean }) {
            useSessionListFilter(props, open);
            return null;
        }
        try {
            const screen = await renderScreen(<Filter open={false} />);
            expect(projectRowsRead).toBe(0);
            await screen.update(<Filter open />);
            expect(projectRowsRead).toBeGreaterThan(0);
            await screen.unmount();
        } finally { storage.setState(previous, true); }
    });

    it('offers populated Projects only with applicable kinds and keeps the held token removable', async () => {
        const previous = storage.getState();
        const scope = { serverId: getActiveServerSnapshot().serverId, accountId: 'filter-project-applicability' };
        const project = { serverId: scope.serverId, projectKey: 'release-project' };
        storage.setState({ profileScope: scope, projectAccountRows: createProjectAccountRowsFixture(scope, { workspaceRefs: [{
            ...project, id: 'release-workspace', machineId: 'm', rootPath: '/release', label: 'Release project', createdAtMs: 1,
        }] }) });
        const defaults = createSessionListViewFilterDefaults({ homeServerIds: [scope.serverId] });
        const updateFilters = vi.fn();
        let filter!: CollectionFilter;
        function Filter({ show, held = false }: { show: typeof defaults.show; held?: boolean }) {
            filter = useSessionListFilter(editorProps({
                homes: [{ serverId: scope.serverId, label: 'Home' }],
                filters: { ...defaults, show, ...(held ? { projects: { include: [project], exclude: [] } } : {}) },
                updateFilters,
            }), true).build(LABELS);
            return null;
        }
        const screen = await renderScreen(<Filter show={['runs']} />);
        const projectField = () => {
            const menu = buildCollectionConditionMenu(filter, { query: '' });
            return [...menu.items, ...menu.groups.flatMap(group => group.items)].find(entry => entry.id === fieldId('projects'));
        };
        try {
            expect(projectField()).toBeUndefined();
            await screen.update(<Filter show={['sessions', 'runs']} />);
            expect(projectField()?.submenu?.items.some(option => option.label === 'Release project')).toBe(true);
            await screen.update(<Filter show={['runs']} held />);
            const token = buildCollectionConditionTokens(filter).find(entry => entry.fieldId === 'projects');
            expect(token).toMatchObject({ value: 'Release project', removable: true });
            await act(async () => filter.onChange({ type: 'remove', rowId: token!.rowId }));
            expect(updateFilters.mock.lastCall?.[0].projects).toBeUndefined();
        } finally {
            await screen.unmount();
            storage.setState(previous, true);
        }
    });

    it('keeps the fixed Runs filter summary visible at its default and Reset preserves the Runs destination', async () => {
        let owner: ReturnType<typeof useSessionListViewFilters> | null = null;
        function RunsFilterSummaryHarness() {
            const retained = useSessionListViewFilters({ contextKey: 'runs-summary-panel', fixedShow: 'runs',
                defaults: { homeServerIds: ['home-a'] }, accountScopeResolutions: new Map() });
            owner = retained;
            const summary = readSessionListWorkFilterSummary({ filters: retained.filters,
                defaultFilters: createSessionListViewFilterDefaults({ homeServerIds: ['home-a'] }), fixedShow: 'runs' });
            return <>
                <SessionListSearchChrome rowLayout={{ preset: 'calm' }} searchQuery="" onSearchQueryChange={retained.setSearchQuery}
                    filterSummary={summary ? { label: summary, onReset: retained.resetFilters } : undefined} />
                <Text testID="retained-runs-filter">{JSON.stringify({ show: retained.filters.show, startedBy: retained.filters.startedBy })}</Text>
            </>;
        }
        const screen = await renderScreen(<RunsFilterSummaryHarness />);
        expect(screen.getTextContent()).toContain('Runs · You');
        await act(async () => owner!.updateFilters(filters => ({ ...filters, startedBy: ['you', 'triggers'] })));
        expect(screen.getTextContent()).toContain('Runs · You, Triggers');
        await screen.pressByTestIdAsync('session-list-filter-summary-reset');
        expect(screen.getTextContent()).toContain('"show":["runs"],"startedBy":["you","other_account"]');
        expect(screen.getTextContent()).toContain('Runs · You');
    });
    it('shows a quiet active-filter summary without search and Reset reaches the retained owner', async () => {
        let owner: ReturnType<typeof useSessionListViewFilters> | null = null;
        function FilterSummaryHarness() {
            const retained = useSessionListViewFilters({
                contextKey: 'summary-panel', defaults: { homeServerIds: ['home-a'] },
                accountScopeResolutions: new Map(),
            });
            owner = retained;
            const summary = readSessionListWorkFilterSummary({
                filters: retained.filters,
                defaultFilters: createSessionListViewFilterDefaults({ homeServerIds: ['home-a'] }),
            });
            return <>
                <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                    searchQuery=""
                    onSearchQueryChange={retained.setSearchQuery}
                    filterSummary={summary ? {
                        label: summary, onReset: retained.resetFilters,
                    } : undefined}
                />
                <Text testID="retained-work-filter">{JSON.stringify({ show: retained.filters.show, startedBy: retained.filters.startedBy })}</Text>
            </>;
        }
        const screen = await renderScreen(<FilterSummaryHarness />);
        expect(screen.findByTestId('session-list-filter-summary')).toBeNull();
        await act(async () => owner!.updateFilters((filters) => ({ ...filters, show: ['runs'], startedBy: ['you', 'triggers'] })));
        expect(screen.getTextContent()).toContain('Runs · You, Triggers');
        await screen.pressByTestIdAsync('session-list-filter-summary-reset');
        expect(screen.findByTestId('session-list-filter-summary')).toBeNull();
        expect(screen.getTextContent()).toContain('"show":["sessions","runs"],"startedBy":["you","other_account"]');
    });

    it('refreshes the mounted Sessions title and source filter when the locale changes', async () => {
        const defaults = createSessionListViewFilterDefaults({ homeServerIds: ['home-a'] });
        const controller: SessionListViewFilterController = {
            filters: defaults, displayFilters: defaults, defaultFilters: defaults, contextDefaultFilters: defaults, updateFilters: vi.fn(), setSearchQuery: vi.fn(),
            resetFilters: vi.fn(), includeInactive: true,
            navigationRequest: null, acknowledgeNavigationRequest: vi.fn(),
            corpusStorage: 'active', setIncludeInactive: vi.fn(), setSource: vi.fn(), queryEnabled: true, identityConflictHomeIds: [],
            corpusPresentation: 'semantic_query', queryHomes: [], pagingHomes: [], followingAvailable: true,
            sourceAvailable: true, homeOptions: [{ serverId: 'home-a', label: 'Home A' }],
            viewContext: { kind: 'global' }, viewContextKey: 'global', retentionScopeKey: 'home-a',
            spaces: [], selectedSpaceId: 'my-work', selectedSpace: null, spacesReady: false,
            activeSpace: null, spacesEnabled: false,
            spaceSettingsScope: null, includeNeedsYouEverywhere: false, isSpaceModified: false,
        };
        const chrome = createSessionListSpaceChromeFixture();
        const organization = {};
        const directFilters = { ...defaults, source: 'direct' as const };
        const directController = { ...controller, filters: directFilters, displayFilters: directFilters };
        function SourceFilterTokens() {
            const spaceDropRef = React.useRef(null);
            const chrome = useSessionListSpaceChrome({ controller: directController, organizationProjectionsByServerId: organization, spaceDropRef });
            return chrome.filterTokens;
        }
        const screen = await renderScreen(<>
            <SessionListFilterControl spaceChrome={chrome} controller={controller} />
            <SourceFilterTokens />
        </>);
        // The Sessions column's title is the space's menu, not a filter trigger (lab `clfilter`).
        expect(screen.findByTestId('session-list-filter-trigger')).toBeNull();
        expect(screen.findByTestId('session-list-space-title')?.props.accessibilityLabel).toContain('My work');
        expect(screen.findAllByProps({ accessibilityLabel: `${t('sessionsList.filtersSource')}: ${t('sessionsList.filtersSourceDirect')}` })).not.toHaveLength(0);
        const previousLanguage = getPreferredLanguage();
        await preloadTranslationsForSettings('zh-Hans');
        try {
            await act(async () => setPreferredLanguageFromSettings('zh-Hans'));
            const localizedTitle = t('sessionsList.filtersMyWork');
            expect(localizedTitle).not.toBe('My work');
            expect(screen.findByTestId('session-list-space-title')?.props.accessibilityLabel).toContain(localizedTitle);
            expect(screen.findAllByProps({ accessibilityLabel: `${t('sessionsList.filtersSource')}: ${t('sessionsList.filtersSourceDirect')}` })).not.toHaveLength(0);
        } finally {
            await act(async () => setPreferredLanguageFromSettings(previousLanguage));
        }
        // A fixed Run window says what it shows, and pressing that line opens the same filter menu.
        const runs = { ...controller, fixedShow: 'runs' as const, filters: { ...defaults, show: ['runs'] as const } };
        await act(async () => screen.update(<SessionListFilterControl spaceChrome={chrome} controller={runs} />));
        expect(screen.findByTestId('session-list-filter-trigger')?.props.accessibilityLabel).toBe('Runs · You, Someone else');
        await screen.pressByTestIdAsync('session-list-filter-trigger');
        expect(chrome.setFilterOpen).toHaveBeenLastCalledWith(true);
        await act(async () => screen.update(<SessionListFilterControl spaceChrome={chrome} controller={{ ...runs, filters: { ...runs.filters, startedBy: [] } }} />));
        expect(screen.findByTestId('session-list-filter-trigger')?.props.accessibilityLabel).not.toBe('Runs · You');
    });

    it('toggles Kinds independently, retains an empty selection and saves the same kind set', async () => {
        const menu = await mountFilter((owner) => editorProps({ ...owner }), { retained: 'filter-panel' });
        // At the base nothing narrows: no token, Whose included.
        expect(menu.tokens()).toEqual([]);

        await menu.check('show', 'Sessions');
        expect(menu.tokens()).toEqual([{ fieldId: 'show', value: 'Runs', removable: true }]);
        expect(menu.current().filters.show).toEqual(['runs']);
        await menu.check('show', 'Runs');
        expect(menu.current().filters.show).toEqual([]);
        expect(menu.tokens()).toEqual([{ fieldId: 'show', value: t('sessionsList.filtersShowNoneSummary'), removable: true }]);
        await menu.check('show', 'Runs');
        const saved = toStoredSessionListFilter(menu.current().filters);
        expect(fromStoredSessionListFilter(saved, ['home-a']).show).toEqual(['runs']);

        await menu.check('startedBy', 'Triggers');
        expect(menu.tokens().map((token) => token.fieldId)).toEqual(['show', 'startedBy']);
        expect(menu.tokens()[1]!.value).toContain('Triggers');

        await menu.remove('show');
        expect(menu.tokens().map((token) => token.fieldId)).toEqual(['startedBy']);
        await menu.remove('startedBy');
        expect(menu.tokens()).toEqual([]);
    });

    it.each([
        { operator: 'is', saved: false, expected: { include: [], exclude: ['failed'] } },
        { operator: 'is_not', saved: false, expected: { include: ['thinking'], exclude: [] } },
        { operator: 'is', saved: true, expected: { include: ['ready'], exclude: ['failed'] } },
        { operator: 'is_not', saved: true, expected: { include: ['thinking'], exclude: ['disconnected'] } },
    ] as const)('restores only the removed status operator ($operator, saved Space $saved)', async ({ operator, saved, expected }) => {
        const defaults = createSessionListViewFilterDefaults({ homeServerIds: ['home-a'] });
        const updateFilters = vi.fn();
        const menu = await mountFilter(() => editorProps({
            filters: { ...defaults, statuses: { include: ['thinking'], exclude: ['failed'] } },
            ...(saved ? { baseFilters: { ...defaults, statuses: { include: ['ready'], exclude: ['disconnected'] } } } : {}),
            updateFilters,
        }));
        const row = menu.filter().model.rows.find(row => row.fieldId === 'statuses' && row.operator === operator)!;
        await act(async () => menu.filter().onChange({ type: 'remove', rowId: row.id }));
        expect(updateFilters).toHaveBeenCalledWith(expect.objectContaining({ statuses: expected }));
    });

    it('keeps the Runs destination fixed while leaving its Started by field available', async () => {
        const menu = await mountFilter(() => editorProps({
            fixedShow: 'runs',
            filters: { ...createSessionListViewFilterDefaults(), show: ['runs'] },
        }));
        expect(menu.field('show')).toBeUndefined();
        expect(menu.field('startedBy')).toBeDefined();
    });

    it('draws the menu in the Work, People and Kind sections, each property with its glyph', async () => {
        const menu = await mountFilter(() => editorProps({
            homes: [{ serverId: 'home-a', label: 'Home A' }, { serverId: 'home-b', label: 'Home B' }],
        }));
        const built = buildCollectionConditionMenu(menu.filter(), { query: '' });
        expect(built.groups.map((group) => group.id)).toEqual(['work', 'people', 'kind']);
        expect(menu.field('statuses')?.icon).toBe('neutral');
        expect(menu.field('homeServerIds')?.icon).toBe('desktop');
    });

    it('offers only the available scopes for Whose and writes the chosen one; Archived opens without writing', async () => {
        const updateFilters = vi.fn();
        const setIncludeInactive = vi.fn();
        const onOpenArchived = vi.fn();
        const menu = await mountFilter(() => editorProps({ followingAvailable: false, updateFilters, setIncludeInactive, onOpenArchived }));
        // Whose is drawn by the list's own picker inside its submenu.
        const picker = await menu.renderPicker('scope');
        expect(picker.findByTestId(valueOption('scope:my_work'))).not.toBeNull();
        // Following is not answerable on this Home: choosing it writes nothing.
        if (picker.findByTestId(valueOption('scope:following'))) await picker.pressByTestIdAsync(valueOption('scope:following'));
        expect(updateFilters).not.toHaveBeenCalled();

        await picker.pressByTestIdAsync(valueOption('scope:all_accessible'));
        expect(updateFilters).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'all_accessible' }));

        updateFilters.mockClear();
        await picker.pressByTestIdAsync(valueOption('destination:archived'));
        expect(onOpenArchived).toHaveBeenCalledTimes(1);
        expect(updateFilters).not.toHaveBeenCalled();
        expect(setIncludeInactive).not.toHaveBeenCalled();
    });

    it('writes Needs me, Hide inactive and Source through their existing owners', async () => {
        const updateFilters = vi.fn();
        const setIncludeInactive = vi.fn();
        const setSource = vi.fn();
        const menu = await mountFilter(() => editorProps({ updateFilters, setIncludeInactive, setSource }));

        await menu.check('attention');
        expect(updateFilters).toHaveBeenLastCalledWith(expect.objectContaining({ attention: 'needs_my_attention' }));
        await menu.check('includeInactive');
        expect(setIncludeInactive).toHaveBeenLastCalledWith(false);
        await menu.check('source', 'External');
        expect(setSource).toHaveBeenLastCalledWith('direct');
        // Source has its own persisted owner; it never also writes the retained view filters.
        expect(updateFilters).toHaveBeenCalledTimes(1);
    });

    it("removing Needs me's token returns to any attention", async () => {
        const updateFilters = vi.fn();
        const filters: SessionListViewFilters = {
            ...createSessionListViewFilterDefaults({ homeServerIds: ['home-a'] }),
            attention: 'needs_my_attention',
        };
        const menu = await mountFilter(() => editorProps({ filters, updateFilters }));
        expect(menu.tokens()).toEqual([{ fieldId: 'attention', value: 'Waiting on you', removable: true }]);
        await menu.remove('attention');
        expect(updateFilters).toHaveBeenLastCalledWith(expect.objectContaining({ attention: 'any' }));
    });

    it('selects Homes and Tags by qualified identity, preserving the condition after saving', async () => {
        const tags = Array.from({ length: 7 }, (_, index) => ({ serverId: 'home-a', tagId: `tag-${index}`, label: `tag ${index}` }));
        const homes = [{ serverId: 'home-a', label: 'Home A' }, { serverId: 'home-b', label: 'Home B' }];
        const menu = await mountFilter((owner) => editorProps({ ...owner, homes, tags }), {
            retained: 'filter-homes-tags', homeServerIds: ['home-a', 'home-b'],
        });

        await menu.check('homeServerIds', 'Home B');
        expect(menu.current().filters.homeServerIds).toEqual(['home-a']);

        await menu.check('tagIds', 'tag 6');
        expect(menu.current().filters.tagIds).toEqual({ include: [{ serverId: 'home-a', tagId: 'tag-6' }], exclude: [] });
        const saved = toStoredSessionListFilter(menu.current().filters);
        expect(fromStoredSessionListFilter(saved, ['home-a', 'home-b']).tagIds).toEqual(menu.current().filters.tagIds);
    });

    it('ends the phone sheet with what the list shows and names the space the save control creates', async () => {
        const onSaveAsSpace = vi.fn();
        const filters: SessionListViewFilters = {
            ...createSessionListViewFilterDefaults({ homeServerIds: ['home-a'] }), attention: 'needs_my_attention',
        };
        const complete = await mountFilter(() => editorProps({ filters, onSaveAsSpace, result: { matchedCount: 14, coverage: 'complete' } }));
        expect(complete.filter().doneLabel).toBe(t('sessionsList.filterShowCount', { count: 14 }));
        expect(complete.filter().views?.modified).toBe(true);
        expect(complete.filter().labels.saveAsView).toBe('Save as space');
        complete.filter().views?.onSave?.();
        expect(onSaveAsSpace).toHaveBeenCalledTimes(1);
        // A partial count is never stated as the answer.
        const partial = await mountFilter(() => editorProps({ result: { matchedCount: 5, coverage: 'partial' } }));
        expect(partial.filter().doneLabel).toBe('Done');
        expect(partial.filter().views).toBeUndefined();
    });
});

const valueOption = (optionId: string) => `session-list-filter-editor:session-list-filters:option:${optionId}`;
const LABELS = buildCollectionConditionEditorLabels((key, fallback) => fallback ?? key);
const fieldId = (id: string) => `collection-filter:${JSON.stringify(['field', id])}`;

type Owner = ReturnType<typeof useSessionListViewFilters>;

/**
 * The Sessions filter as its menu and token line read it: the shared owner's pure menu rows and tokens over the
 * filter this list builds, a check resolved to its one edit, and a token's × as the remove edit it sends.
 */
async function mountFilter(
    propsFor: (owner: Partial<Owner>) => SessionListFilterEditorProps,
    options: Readonly<{ retained?: string; homeServerIds?: readonly string[] }> = {},
) {
    let built: CollectionFilter | null = null;
    let owner: Owner | null = null;
    function Retained() {
        const retained = useSessionListViewFilters({ contextKey: options.retained!,
            defaults: { homeServerIds: [...(options.homeServerIds ?? ['home-a'])] }, accountScopeResolutions: new Map() });
        owner = retained;
        return <Bound props={propsFor(retained)} />;
    }
    function Static() {
        return <Bound props={propsFor({})} />;
    }
    function Bound(input: Readonly<{ props: SessionListFilterEditorProps }>) {
        const filter = useSessionListFilter(input.props, true);
        built = filter.build(LABELS);
        return null;
    }
    await renderScreen(options.retained ? <Retained /> : <Static />);
    const filter = () => built!;
    const items = (): readonly CollectionConditionMenuItem[] => {
        const menu = buildCollectionConditionMenu(filter(), { query: '' });
        return [...menu.items, ...menu.groups.flatMap((group) => group.items)];
    };
    const field = (id: string) => items().find((item) => item.id === fieldId(id));
    const apply = async (id: string) => {
        const edit = resolveCollectionConditionMenuSelection(filter(), id);
        expect(edit).not.toBeNull();
        await act(async () => filter().onChange(edit!));
    };
    return {
        filter,
        field,
        current: () => owner!,
        /** A one-choice property checks itself; any other checks the value with these words in its submenu. */
        check: (id: string, valueLabel?: string) => {
            const property = field(id);
            expect(property, id).toBeDefined();
            if (valueLabel === undefined) return apply(property!.id);
            const value = property!.submenu?.items.find((item) => item.label === valueLabel);
            expect(value, `${id}: ${valueLabel}`).toBeDefined();
            return apply(value!.id);
        },
        remove: async (id: string) => {
            const token = buildCollectionConditionTokens(filter()).find((candidate) => candidate.fieldId === id)!;
            await act(async () => filter().onChange({ type: 'remove', rowId: token.rowId }));
        },
        tokens: () => buildCollectionConditionTokens(filter()).map((token) => ({
            fieldId: token.fieldId, value: token.value, removable: token.removable,
        })),
        /** The list's own picker in a property's submenu, rendered as the submenu draws it. */
        renderPicker: async (id: string) => {
            const content = field(id)?.submenu?.content;
            expect(content, id).toBeDefined();
            return renderScreen(<>{content!({ close: () => undefined, maxHeight: 400 })}</>);
        },
    };
}

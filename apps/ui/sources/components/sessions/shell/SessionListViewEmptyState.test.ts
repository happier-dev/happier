import { describe, expect, it } from 'vitest';

import { resolveSessionListViewEmptyState } from './sessionListViewEmptyStateModel';
import { createSessionListViewFilterDefaults } from './search/sessionListViewFilters';

const globalDefaults = {
    ...createSessionListViewFilterDefaults(),
    scope: 'my_work',
    attention: 'any',
    homeServerIds: ['home-a'],
    audiences: { include: [], exclude: [] },
    tagIds: { include: [], exclude: [] },
    source: 'all',
    searchQuery: '',
} as const;

describe('resolveSessionListViewEmptyState', () => {
    it.each(['sessions', 'runs'] as const)('names a zero-result %s search even when a Home cannot answer the query', (kind) => {
        const show = [kind];
        expect(resolveSessionListViewEmptyState({
            presentation: { kind: 'partial', unavailableHomes: [{ serverId: 'home-a', reason: 'unsupported' }] },
            visibleSessionCount: 0,
            filters: { ...globalDefaults, show, searchQuery: 'missing work' },
            defaults: { ...globalDefaults, show },
            viewContext: { kind: 'global' },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        })).toMatchObject({
            mode: 'empty',
            titleKey: kind === 'runs' ? 'sessionsList.runsQuery.noMatchesLoaded' : 'sessionsList.queryNoMatchesLoadedTitle',
            action: 'clear_filters',
        });
    });
    it.each([
        { coordinator: 'coordinator' as const },
        { statuses: { include: ['failed' as const], exclude: [] } },
        { coordinator: 'coordinator' as const, statuses: { include: ['failed' as const], exclude: [] } },
    ])('uses the existing filtered-empty recovery for work facets %j', (selection) => {
        const input = {
            visibleSessionCount: 0,
            filters: { ...globalDefaults, ...selection },
            defaults: globalDefaults,
            viewContext: { kind: 'global' as const },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        };
        expect(resolveSessionListViewEmptyState({ ...input, presentation: { kind: 'ready', complete: true } }))
            .toMatchObject({ mode: 'empty', titleKey: 'sessionsList.queryNoMatchesTitle', action: 'clear_filters' });
        expect(resolveSessionListViewEmptyState({ ...input, presentation: { kind: 'ready', complete: false } }))
            .toMatchObject({ mode: 'empty', titleKey: 'sessionsList.queryNoMatchesLoadedTitle', action: 'load_more' });
    });

    it('offers to clear a changed view of a Needs you Space only', () => {
        const defaults = { ...globalDefaults, attention: 'needs_my_attention' } as const;
        const input = {
            presentation: { kind: 'ready', complete: true },
            visibleSessionCount: 0,
            filters: defaults,
            defaults,
            viewContext: { kind: 'global' },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
            emptySpaceName: 'Needs you',
        } as const;
        expect.soft(resolveSessionListViewEmptyState(input)).toMatchObject({ mode: 'empty', action: null });
        expect(resolveSessionListViewEmptyState({
            ...input, filters: { ...defaults, searchQuery: 'missing work' },
        })).toMatchObject({ mode: 'empty', action: 'clear_filters' });
    });

    it('names the selected Space when it is empty, not the scope its filter happens to use', () => {
        const input = {
            presentation: { kind: 'ready', complete: true },
            visibleSessionCount: 0,
            filters: globalDefaults,
            defaults: globalDefaults,
            viewContext: { kind: 'global' },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        } as const;
        expect(resolveSessionListViewEmptyState({ ...input, emptySpaceName: 'Launch 0.3' })).toEqual({
            mode: 'empty',
            titleKey: 'sessionsList.querySpaceEmptyTitle',
            titleParams: { name: 'Launch 0.3' },
            descriptionKey: 'sessionsList.querySpaceEmptyDescription',
            action: null,
        });
        // The default space keeps its scope wording and the way out to everything.
        expect(resolveSessionListViewEmptyState(input)).toMatchObject({
            titleKey: 'sessionsList.queryMyWorkEmptyTitle',
            action: 'browse_all_accessible',
        });
    });
    it('keeps an incomplete text-search zero explicitly limited to loaded Sessions', () => {
        expect(resolveSessionListViewEmptyState({
            presentation: { kind: 'ready', complete: false },
            visibleSessionCount: 0,
            filters: { ...globalDefaults, searchQuery: 'auth' },
            defaults: globalDefaults,
            viewContext: { kind: 'global' },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        })).toEqual({
            mode: 'empty',
            titleKey: 'sessionsList.queryNoMatchesLoadedTitle',
            descriptionKey: 'sessionsList.queryNoMatchesLoadedDescription',
            action: 'load_more',
        });
    });

    it('keeps an incomplete Source zero explicitly limited to loaded Sessions', () => {
        expect(resolveSessionListViewEmptyState({
            presentation: { kind: 'ready', complete: false },
            visibleSessionCount: 0,
            filters: { ...globalDefaults, source: 'direct' },
            defaults: globalDefaults,
            viewContext: { kind: 'global' },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        })).toEqual({
            mode: 'empty',
            titleKey: 'sessionsList.queryNoMatchesLoadedTitle',
            descriptionKey: 'sessionsList.queryNoMatchesLoadedDescription',
            action: 'load_more',
        });
    });

    it('treats a complete filtered zero as authoritative and clearable', () => {
        expect(resolveSessionListViewEmptyState({
            presentation: { kind: 'ready', complete: true },
            visibleSessionCount: 0,
            filters: { ...globalDefaults, tagIds: { include: [{ serverId: 'home-a', tagId: 'urgent' }], exclude: [] } },
            defaults: globalDefaults,
            viewContext: { kind: 'global' },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        })).toEqual({
            mode: 'empty',
            titleKey: 'sessionsList.queryNoMatchesTitle',
            descriptionKey: 'sessionsList.queryNoMatchesDescription',
            action: 'clear_filters',
        });
    });

    it('says that runs started by a schedule are left out when only runs you started are shown', () => {
        const read = (filters: Partial<Parameters<typeof resolveSessionListViewEmptyState>[0]['filters']>) => resolveSessionListViewEmptyState({
            presentation: { kind: 'ready', complete: true }, visibleSessionCount: 0,
            filters: { ...globalDefaults, show: ['runs'], ...filters }, defaults: globalDefaults,
            viewContext: { kind: 'global' }, includeInactive: true, hasHiddenInactiveSessions: false,
        });
        expect(read({})).toMatchObject({ titleKey: 'sessionsList.runsQuery.noMatches',
            descriptionKey: 'sessionsList.runsQuery.startersLeftOut', action: 'clear_filters' });
        expect(read({ startedBy: ['you', 'other_account', 'triggers', 'agents'] }))
            .toMatchObject({ descriptionKey: 'sessionsList.queryNoMatchesDescription' });
        expect(read({ show: ['sessions'], tagIds: { include: [{ serverId: 'home-a', tagId: 'urgent' }], exclude: [] } }))
            .toMatchObject({ descriptionKey: 'sessionsList.queryNoMatchesDescription' });
    });

    it('keeps the personal-scope recovery inside Team Sessions', () => {
        const teamDefaults = {
            ...createSessionListViewFilterDefaults(),
            scope: 'all_accessible',
            attention: 'any',
            homeServerIds: ['home-a'],
            audiences: { include: [{ serverId: 'home-a', kind: 'team', teamId: 'team-a' }], exclude: [] },
            tagIds: { include: [], exclude: [] },
            source: 'all',
            searchQuery: '',
        } as const;

        // A personal scope inside a Team is not evidence that the Team is empty,
        // so the scope answer and its Browse-all recovery must survive.
        expect(resolveSessionListViewEmptyState({
            presentation: { kind: 'ready', complete: true },
            visibleSessionCount: 0,
            filters: { ...teamDefaults, scope: 'assigned_to_me' },
            defaults: teamDefaults,
            viewContext: { kind: 'team', team: { serverId: 'home-a', teamId: 'team-a' } },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        })).toMatchObject({
            mode: 'empty',
            titleKey: 'sessionsList.queryAssignedEmptyTitle',
            action: 'browse_all_accessible',
        });
    });

    it('distinguishes Team and personal-scope authoritative zeros', () => {
        const teamDefaults = {
            ...createSessionListViewFilterDefaults(),
            scope: 'all_accessible',
            attention: 'any',
            homeServerIds: ['home-a'],
            audiences: { include: [{ serverId: 'home-a', kind: 'team', teamId: 'team-a' }], exclude: [] },
            tagIds: { include: [], exclude: [] },
            source: 'all',
            searchQuery: '',
        } as const;

        expect(resolveSessionListViewEmptyState({
            presentation: { kind: 'ready', complete: true },
            visibleSessionCount: 0,
            filters: teamDefaults,
            defaults: teamDefaults,
            viewContext: { kind: 'team', team: { serverId: 'home-a', teamId: 'team-a' } },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        })).toMatchObject({
            mode: 'empty',
            titleKey: 'sessionsList.queryTeamEmptyTitle',
            action: null,
        });

        expect(resolveSessionListViewEmptyState({
            presentation: { kind: 'ready', complete: true },
            visibleSessionCount: 0,
            filters: globalDefaults,
            defaults: globalDefaults,
            viewContext: { kind: 'global' },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        })).toMatchObject({
            mode: 'empty',
            titleKey: 'sessionsList.queryMyWorkEmptyTitle',
            action: 'browse_all_accessible',
        });
    });

    it('retains rows through refresh/error and offers retry only for recoverable coverage', () => {
        expect(resolveSessionListViewEmptyState({
            presentation: { kind: 'refreshing', retainedRows: true },
            visibleSessionCount: 2,
            filters: globalDefaults,
            defaults: globalDefaults,
            viewContext: { kind: 'global' },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        })).toEqual({
            mode: 'status',
            titleKey: 'sessionsList.queryUpdatingTitle',
            descriptionKey: null,
            action: null,
        });

        expect(resolveSessionListViewEmptyState({
            presentation: { kind: 'error', retainedRows: true },
            visibleSessionCount: 2,
            filters: globalDefaults,
            defaults: globalDefaults,
            viewContext: { kind: 'global' },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        })).toEqual({
            mode: 'status',
            titleKey: 'sessionsList.queryRefreshFailedTitle',
            descriptionKey: 'sessionsList.queryRefreshFailedRetainedDescription',
            action: 'retry',
        });

        expect(resolveSessionListViewEmptyState({
            presentation: {
                kind: 'partial',
                unavailableHomes: [{ serverId: 'home-b', reason: 'unsupported' }],
            },
            visibleSessionCount: 0,
            filters: globalDefaults,
            defaults: globalDefaults,
            viewContext: { kind: 'global' },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        })).toMatchObject({
            mode: 'empty',
            titleKey: 'sessionsList.queryIncompleteTitle',
            descriptionKey: 'sessionsList.queryHomesNeedUpdateDescription',
            action: null,
        });

        expect(resolveSessionListViewEmptyState({
            presentation: {
                kind: 'partial',
                unavailableHomes: [{ serverId: 'home-b', reason: 'unsupported' }],
            },
            visibleSessionCount: 3,
            filters: globalDefaults,
            defaults: globalDefaults,
            viewContext: { kind: 'global' },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        })).toMatchObject({
            mode: 'status',
            titleKey: 'sessionsList.queryIncompleteTitle',
            action: null,
        });
    });

    it('offers Show inactive only when inactive Sessions are actually hidden', () => {
        const input = {
            presentation: { kind: 'ready', complete: true } as const,
            visibleSessionCount: 0,
            filters: globalDefaults,
            defaults: globalDefaults,
            viewContext: { kind: 'global' } as const,
            includeInactive: false,
        };

        expect(resolveSessionListViewEmptyState({
            ...input,
            hasHiddenInactiveSessions: false,
        })).toMatchObject({
            titleKey: 'sessionsList.queryMyWorkEmptyTitle',
            action: 'browse_all_accessible',
        });

        expect(resolveSessionListViewEmptyState({
            ...input,
            hasHiddenInactiveSessions: true,
        })).toMatchObject({
            titleKey: 'settingsFeatures.hiddenInactiveSessionsEmptyStateTitle',
            descriptionKey: null,
            action: 'show_inactive',
        });
    });

    it('explains how to include a missing Home without clearing default filters', () => {
        expect(resolveSessionListViewEmptyState({
            presentation: { kind: 'partial', unavailableHomes: [{ serverId: 'home-b', reason: 'not_selected' }] },
            visibleSessionCount: 0,
            filters: globalDefaults,
            defaults: globalDefaults,
            viewContext: { kind: 'global' },
            includeInactive: true,
            hasHiddenInactiveSessions: false,
        })).toMatchObject({
            mode: 'empty',
            titleKey: 'sessionsList.queryIncompleteTitle',
            descriptionKey: 'sessionsList.queryHomesNotSelectedDescription',
            action: null,
        });
    });
});

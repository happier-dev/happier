import { describe, expect, it } from 'vitest';

import { composeSessionsLibraryScene, readSessionsLibraryNarrowing } from './sessionsLibraryState';
import { buildSessionListFilterQueryHomes, resolveSessionListViewContextDefaults } from '../shell/search/sessionListViewFilters';
import { SESSIONS_LIBRARY_VIEW, resolveSessionsLibraryCoverage } from './useSessionsLibraryCoverage';

it('treats a retained page as partial when it cannot prove the whole corpus was read', () => {
    const homes = buildSessionListFilterQueryHomes(resolveSessionListViewContextDefaults(SESSIONS_LIBRARY_VIEW, ['home'], 'all').defaults,
        { storage: 'active', includeInactive: true, mountedHomeServerIds: ['home'] });
    const scopes = new Map([['home', { kind: 'bound' as const, scope: { serverId: 'home', accountId: 'account' } }]]);
    const retained = [{ serverId: 'home', accountId: 'account', sessionIds: ['one', 'one', 'two'] }];
    expect(resolveSessionsLibraryCoverage(homes, scopes, retained)).toEqual({ count: 2, coverage: 'partial' });
});

describe('Sessions library empty scenes', () => {
    const active = { tab: 'active', rows: 0, pending: false, incomplete: false, hasNext: false,
        narrowed: false, base: { coverage: 'unknown', count: 0 } } as const;

    it('hides the duplicate create action only when the first-run card owns it', () => {
        const base = { coverage: 'complete', count: 0 } as const;
        expect(composeSessionsLibraryScene({ ...active, base })).toEqual({
            scene: 'firstRun',
            showCreate: false,
        });
        expect(composeSessionsLibraryScene({ ...active, base, narrowed: true })).toEqual({
            scene: 'noMatch',
            showCreate: true,
        });
        expect(composeSessionsLibraryScene({ ...active, base, rows: 1 })).toEqual({
            scene: null,
            showCreate: true,
        });
    });

    it('uses line recovery unless the phone Active page can continue from its empty scene', () => {
        expect(composeSessionsLibraryScene({ ...active, pending: true }).scene).toBe('loading');
        expect(composeSessionsLibraryScene({ ...active, incomplete: true }).scene).toBeNull();
        expect(composeSessionsLibraryScene({ ...active, hasNext: true }).scene).toBeNull();
        expect(composeSessionsLibraryScene({ ...active, hasNext: true, incomplete: true, phoneContinuation: true }).scene)
            .toBe('agentFinished');
        expect(composeSessionsLibraryScene({ ...active, rows: 1, pending: true }).scene).toBeNull();
    });

    it('keeps archive and narrowed states ahead of first use and distinguishes an unknown base', () => {
        const base = { coverage: 'complete', count: 0 } as const;
        expect(composeSessionsLibraryScene(active).scene).toBe('agentFinished');
        expect(composeSessionsLibraryScene({ ...active, base }).scene).toBe('firstRun');
        expect(composeSessionsLibraryScene({ ...active, tab: 'archived', base }).scene).toBe('archiveEmpty');
        expect(composeSessionsLibraryScene({ ...active, tab: 'archived', base, narrowed: true }).scene).toBe('noMatch');
    });
});

it('names what filtered the page to nothing: each condition, then the searched words', () => {
    expect(readSessionsLibraryNarrowing({ conditions: ['Build box', 'Started by Tom'], searchQuery: ' wishlist ' }))
        .toEqual(['Build box', 'Started by Tom', '“wishlist”']);
    expect(readSessionsLibraryNarrowing({ conditions: [], searchQuery: '' })).toEqual([]);
});

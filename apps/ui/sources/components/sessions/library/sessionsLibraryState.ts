import type { SessionsLibraryTab } from '@happier-dev/protocol/actions/scopeActionFamily';
export type { SessionsLibraryTab };
export type SessionsLibraryCoverage = Readonly<{
    coverage: 'complete' | 'partial' | 'retained' | 'unknown';
    count: number;
}>;

function resolveSessionsLibraryScene(input: Readonly<{
    tab: SessionsLibraryTab;
    rows: number;
    pending: boolean;
    incomplete: boolean;
    hasNext: boolean;
    phoneContinuation?: boolean;
    narrowed: boolean;
    base: SessionsLibraryCoverage;
}>) {
    if (input.rows > 0) return null;
    if (input.pending) return 'loading';
    if (input.phoneContinuation && input.hasNext && input.tab === 'active') return 'agentFinished';
    if (input.incomplete || input.hasNext) return null;
    if (input.narrowed) return 'noMatch';
    if (input.tab === 'archived') return 'archiveEmpty';
    if (input.base.coverage === 'complete' && input.base.count === 0) return 'firstRun';
    return input.tab === 'active' ? 'agentFinished' : null;
}

export function composeSessionsLibraryScene(input: Parameters<typeof resolveSessionsLibraryScene>[0]) {
    const scene = resolveSessionsLibraryScene(input);
    return { scene, showCreate: scene !== 'firstRun' };
}

/** What a filtered-to-nothing page names (lab noMatch): each condition beyond the space, then the searched words. */
export function readSessionsLibraryNarrowing(input: Readonly<{ conditions: readonly string[]; searchQuery: string }>): readonly string[] {
    const query = input.searchQuery.trim();
    return query ? [...input.conditions, `“${query}”`] : input.conditions;
}

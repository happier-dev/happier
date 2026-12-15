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
    narrowed: boolean;
    base: SessionsLibraryCoverage;
}>) {
    if (input.rows > 0) return null;
    if (input.pending) return 'loading';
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

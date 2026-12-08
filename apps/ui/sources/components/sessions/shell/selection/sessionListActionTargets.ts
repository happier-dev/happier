import type { VisibleSessionNavigationEntry } from '@/sync/domains/session/navigation/sessionNavigationOrder';

/** Selection owns entities; keyboard focus owns occurrences of those entities. */
export function resolveSessionListActionEntries(params: Readonly<{
    entries: readonly VisibleSessionNavigationEntry[];
    selectedKeys: ReadonlySet<string>;
    currentKey: string | null;
}>): readonly VisibleSessionNavigationEntry[] {
    const seen = new Set<string>();
    return params.entries.filter(entry => {
        const selected = params.selectedKeys.size > 0
            ? params.selectedKeys.has(entry.sessionKey)
            : entry.occurrenceKey === params.currentKey || entry.sessionKey === params.currentKey;
        if (!selected || seen.has(entry.sessionKey)) return false;
        seen.add(entry.sessionKey);
        return true;
    });
}

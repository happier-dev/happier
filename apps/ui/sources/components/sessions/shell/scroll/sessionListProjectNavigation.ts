import { resolveProjectGroupKey } from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';
import { buildServerScopedSessionKey } from '@/sync/domains/session/navigation/sessionNavigationOrder';

type SessionListSessionRow = Extract<SessionListViewItem, { type: 'session' }>;

/**
 * The project a session row belongs to: the group the list files it under, or the group a placement
 * (pinned, attention, working) moved it out of. A folder belongs to the project that holds it.
 */
export function resolveSessionListRowProjectGroupKey(
    row: Pick<SessionListSessionRow, 'groupKey' | 'homeGroupKey'>,
): string | null {
    return resolveProjectGroupKey(row.homeGroupKey ?? row.groupKey) || null;
}

/** The projects the list shows a header for, once each however many sections show them. */
export function collectSessionListProjectHeaderGroupKeys(
    items: ReadonlyArray<SessionListViewItem>,
): ReadonlySet<string> {
    const keys = new Set<string>();
    for (const item of items) {
        if (item.type === 'header' && item.headerKind === 'project' && item.groupKey) keys.add(item.groupKey);
    }
    return keys;
}

/**
 * Where the list shows the row's project: its header in the row's own activity section, else the
 * project's header in another section. `null` when the list shows no header for the project.
 */
export function resolveSessionListProjectHeaderIndex(
    items: ReadonlyArray<SessionListViewItem>,
    row: Pick<SessionListSessionRow, 'groupKey' | 'homeGroupKey' | 'section'>,
): number | null {
    const projectGroupKey = resolveSessionListRowProjectGroupKey(row);
    if (!projectGroupKey) return null;
    let otherSectionIndex: number | null = null;
    for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        if (item.type !== 'header' || item.headerKind !== 'project' || item.groupKey !== projectGroupKey) continue;
        // A split list files a project once per activity section; an undivided list files it once for all.
        if (item.projectSection === undefined || item.projectSection === 'sessions' || item.projectSection === row.section) return index;
        if (otherSectionIndex === null) otherSectionIndex = index;
    }
    return otherSectionIndex;
}

export function findSessionListSessionRowByKey(
    items: ReadonlyArray<SessionListViewItem>,
    sessionKey: string,
): SessionListSessionRow | null {
    for (const item of items) {
        if (item.type === 'session' && buildServerScopedSessionKey(item.session.id, item.serverId) === sessionKey) {
            return item;
        }
    }
    return null;
}

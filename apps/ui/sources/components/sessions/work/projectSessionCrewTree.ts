import type { SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import type { WorkItem, WorkStateGroups } from './workProjection';

export type SessionCrewTreeStart = Readonly<{
    item: WorkItem;
    statusOnly: boolean;
    runHelpers?: readonly WorkItem[];
}>;

export type SessionCrewTreeRow = Readonly<{
    row: SessionCrewRowV1;
    starts: readonly SessionCrewTreeStart[];
    children: readonly SessionCrewTreeRow[];
}>;

/** Place starts using their admitted row ID and existing Work relation. Titles and Roles can repeat. */
export function projectSessionCrewTree(input: Readonly<{
    rows: readonly SessionCrewRowV1[];
    branchRowId?: string;
    groups: WorkStateGroups;
    rowIdByItemKey: ReadonlyMap<string, string>;
}>): Readonly<{ roots: readonly SessionCrewTreeRow[]; groups: WorkStateGroups }> {
    const { rows, groups, rowIdByItemKey } = input;
    const childrenByParent = new Map<string | undefined, SessionCrewRowV1[]>();
    for (const row of rows) {
        const siblings = childrenByParent.get(row.parentRowId);
        if (siblings) siblings.push(row);
        else childrenByParent.set(row.parentRowId, [row]);
    }
    const runHelpersByParent = new Map<string, WorkItem[]>();
    for (const items of [groups.needsYou, groups.working, groups.recent]) {
        for (const item of items) {
            if (item.kind !== 'agent' || item.parentKey === null) continue;
            const siblings = runHelpersByParent.get(item.parentKey);
            if (siblings) siblings.push(item);
            else runHelpersByParent.set(item.parentKey, [item]);
        }
    }
    const startsByRow = new Map<string, SessionCrewTreeStart[]>();
    function groupStarts(items: readonly WorkItem[], statusOnly: boolean): void {
        for (const item of items) {
            const rowId = rowIdByItemKey.get(item.key);
            if (rowId === undefined) continue;
            const starts = startsByRow.get(rowId);
            const runHelpers = item.kind === 'background_run' ? runHelpersByParent.get(item.key) : undefined;
            const start = { item, statusOnly, ...(runHelpers ? { runHelpers } : {}) };
            if (starts) starts.push(start);
            else startsByRow.set(rowId, [start]);
        }
    }
    groupStarts(groups.needsYou, true);
    groupStarts(groups.working, false);
    groupStarts(groups.recent, false);
    groupStarts(groups.archived, false);

    const claimed = new Set<string>();
    const claimedHelpers = new Set<string>();
    function buildRows(parentRowId: string | undefined, parentKeys: ReadonlySet<string | null>): readonly SessionCrewTreeRow[] {
        return (childrenByParent.get(parentRowId) ?? []).map(row => {
            const starts = (startsByRow.get(row.rowId) ?? []).filter(({ item }) => {
                if (!parentKeys.has(item.parentKey)) return false;
                // On a computer shared with this person, a Session row runs inside its lead.
                return row.as === 'session' || item.kind === 'background_run';
            });
            for (const { item, runHelpers } of starts) {
                claimed.add(item.key);
                for (const helper of runHelpers ?? []) {
                    claimed.add(helper.key);
                    claimedHelpers.add(helper.key);
                }
            }
            return {
                row,
                starts,
                children: buildRows(row.rowId, new Set(starts.map(start => start.item.key))),
            };
        });
    }
    const roots = buildRows(input.branchRowId, new Set([null]));
    if (claimed.size === 0) return { roots, groups };
    const excludeRoster = (items: readonly WorkItem[]) => items.filter(item => !claimed.has(item.key));
    return {
        roots,
        groups: {
            needsYou: claimedHelpers.size === 0 ? groups.needsYou : groups.needsYou.filter(item => !claimedHelpers.has(item.key)),
            working: excludeRoster(groups.working),
            recent: excludeRoster(groups.recent),
            archived: excludeRoster(groups.archived),
        },
    };
}

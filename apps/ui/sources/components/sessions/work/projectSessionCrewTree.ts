import type { SessionCrewRosterV1, SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import type { WorkItem, WorkStateGroups } from './workProjection';

export type SessionCrewTreeStart = Readonly<{
    item: WorkItem;
    statusOnly: boolean;
    runHelpers?: readonly WorkItem[];
    /** A started Session's own list, once it is read: its branch is drawn from it and edited in it. */
    roster?: SessionCrewRosterV1;
    /** What stands under this start. */
    children: readonly SessionCrewTreeRow[];
}>;

export type SessionCrewTreeRow = Readonly<{
    row: SessionCrewRowV1;
    starts: readonly SessionCrewTreeStart[];
    /** What stands under a row nobody started; a start has its own. */
    children: readonly SessionCrewTreeRow[];
}>;

type RowsByParent = ReadonlyMap<string | undefined, readonly SessionCrewRowV1[]>;

function groupRowsByParent(rows: readonly SessionCrewRowV1[]): RowsByParent {
    const byParent = new Map<string | undefined, SessionCrewRowV1[]>();
    for (const row of rows) {
        const siblings = byParent.get(row.parentRowId);
        if (siblings) siblings.push(row);
        else byParent.set(row.parentRowId, [row]);
    }
    return byParent;
}

/**
 * Place starts using their admitted row ID and existing Work relation. Titles and Roles can repeat. A started Session
 * decides its own branch: its rows can be edited there, or come from the Crew it leads. Until its list is read, this
 * list's own rows stand in for it.
 */
export function projectSessionCrewTree(input: Readonly<{
    rows: readonly SessionCrewRowV1[];
    branchRowId?: string;
    groups: WorkStateGroups;
    rowIdByItemKey: ReadonlyMap<string, string>;
    rosterByItemKey?: ReadonlyMap<string, SessionCrewRosterV1>;
}>): Readonly<{ roots: readonly SessionCrewTreeRow[]; groups: WorkStateGroups }> {
    const { groups, rowIdByItemKey, rosterByItemKey } = input;
    const runHelpersByParent = new Map<string, WorkItem[]>();
    for (const items of [groups.needsYou, groups.working, groups.recent]) {
        for (const item of items) {
            if (item.kind !== 'agent' || item.parentKey === null) continue;
            const siblings = runHelpersByParent.get(item.parentKey);
            if (siblings) siblings.push(item);
            else runHelpersByParent.set(item.parentKey, [item]);
        }
    }
    const startsByRow = new Map<string, Omit<SessionCrewTreeStart, 'children'>[]>();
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
    /** `parentKey` is the start these rows stand under: null is the open Session, undefined a row nobody started. */
    function buildRows(rows: RowsByParent, parentRowId: string | undefined, parentKey: string | null | undefined): readonly SessionCrewTreeRow[] {
        return (rows.get(parentRowId) ?? []).map(row => {
            const starts = (startsByRow.get(row.rowId) ?? []).filter(({ item }) => {
                if (item.parentKey !== parentKey) return false;
                // On a computer shared with this person, a Session row runs inside its lead.
                return row.as === 'session' || item.kind === 'background_run';
            }).map((start): SessionCrewTreeStart => {
                const { key } = start.item;
                const roster = rosterByItemKey?.get(key);
                return roster ? { ...start, roster, children: buildRows(groupRowsByParent(roster.rows), roster.branchRowId, key) }
                    : { ...start, children: buildRows(rows, row.rowId, key) };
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
                children: starts.length > 0 ? [] : buildRows(rows, row.rowId, undefined),
            };
        });
    }
    const roots = buildRows(groupRowsByParent(input.rows), input.branchRowId, null);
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

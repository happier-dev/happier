import { resolvePieceGroup, type PieceGroup } from '@happier-dev/plugin-ui/presentation';

import { pieceColumn } from '@/components/work/status/workStatusBuckets';
import { retainShallow } from '@/sync/domains/state/structuralSharing';

import { readWorkItemGroupInput } from './workBoardProjection';
import { selectWorkPieces, WORK_OVERVIEW_MIN, type WorkPiece, type WorkPieceFilter } from './workPieces';
import type { WorkItem, WorkProjection } from './workProjection';

/** A card is a piece with everybody on it (the one at work first), or work that belongs to no piece. */
export type WorkBoardEntry = Readonly<{ key: string; group: PieceGroup }>
    & (Readonly<{ item: WorkItem; piece?: undefined }> | Readonly<{ piece: WorkPiece; workers: readonly WorkItem[]; item?: undefined }>);

const EMPTY_BOARD: readonly WorkBoardEntry[] = Object.freeze([]);

export function indexWorkItems(projection: WorkProjection): ReadonlyMap<string, WorkItem> {
    return new Map([projection.sessions, projection.workflows, projection.backgroundRuns, projection.agents, projection.projectCommands, projection.pieceWorkers ?? []]
        .flatMap(section => section.map(item => [item.key, item] as const)));
}

/** From a few on, the picture of the whole job stands over its Board. */
export const hasWorkOverview = ({ pieces }: WorkProjection, agents: readonly WorkBoardEntry[]) => (pieces.length > 0 ? pieces : agents).length >= WORK_OVERVIEW_MIN;

/** What is over isn't chosen; a piece that needs you is answered. */
export function canChooseWork(entry: Readonly<{ group: PieceGroup; item?: WorkItem; canChoose?: boolean; piece?: WorkPiece }>): boolean {
    const own = entry.canChoose ?? entry.piece?.canChoose;
    if (own !== undefined) return own;
    const column = pieceColumn(entry.group);
    return column === 'working' || column === 'waiting' || column === 'ready_for_review' || (entry.item !== undefined && column === 'needs_you');
}

export function canChooseWorkItem(item: WorkItem): boolean {
    const group = resolvePieceGroup(readWorkItemGroupInput(item));
    return group !== null && canChooseWork({ group, item });
}

/** Work that belongs to no piece, by the column it stands in. */
export function groupWorkByColumn(items: readonly WorkItem[]): ReadonlyMap<PieceGroup, readonly WorkItem[]> {
    const columns = new Map<PieceGroup, WorkItem[]>();
    for (const item of items) {
        const group = resolvePieceGroup(readWorkItemGroupInput(item));
        if (group === null) continue;
        const column = pieceColumn(group);
        const members = columns.get(column);
        // Under a lead that stands in another column there is nothing to stand in from.
        const placed = item.level === 0 || members?.some(({ key }) => key === item.parentKey) ? item : { ...item, level: 0 };
        if (members) members.push(placed);
        else columns.set(column, [placed]);
    }
    return columns;
}

/** Everybody on a piece, then whom it was given to. */
export function readPieceWorkers(piece: WorkPiece, itemByKey: ReadonlyMap<string, WorkItem>): readonly WorkItem[] {
    const keys = piece.assignedKey === undefined ? piece.workerKeys : [...piece.workerKeys, piece.assignedKey];
    return keys.flatMap(key => itemByKey.get(key) ?? []);
}

/** The Board's cards for what Show shows, from the same admitted rows as Work. An unchanged card keeps its reference. */
export function groupWorkForBoard(
    projection: WorkProjection, show: WorkPieceFilter = 'everything', previous?: readonly WorkBoardEntry[],
): readonly WorkBoardEntry[] {
    const previousByKey = new Map(previous?.map(entry => [entry.key, entry]));
    const itemByKey = projection.pieces.length > 0 ? indexWorkItems(projection) : null;
    const rows: WorkBoardEntry[] = [];
    for (const entry of selectWorkPieces(projection, show).entries) {
        const old = previousByKey.get(entry.key);
        if (entry.kind === 'piece') {
            const workers = retainShallow(old?.piece && old.workers, readPieceWorkers(entry, itemByKey!));
            rows.push(old?.piece === entry && old.workers === workers ? old : { key: entry.key, group: entry.group, piece: entry, workers });
            continue;
        }
        const group = old?.item === entry ? old.group : resolvePieceGroup(readWorkItemGroupInput(entry));
        if (projection.savedTaskPiecesRead && group === 'done'
            && (entry.kind === 'session' || entry.kind === 'background_run' || entry.kind === 'agent')) continue;
        if (group !== null) rows.push(old?.item === entry ? old : { key: entry.key, item: entry, group });
    }
    return rows.length === 0 ? EMPTY_BOARD : retainShallow(previous, rows);
}

/** Who leads whom among the shown work: each member of a crew inside it, and its lead, by that lead. Work under nobody has none. */
export function readWorkLeads(projection: WorkProjection): ReadonlyMap<string, WorkItem> {
    const itemByKey = indexWorkItems(projection);
    const leadByKey = new Map<string, WorkItem>();
    for (const item of itemByKey.values()) {
        let lead = item;
        for (let parent = item.parentKey; parent !== null && itemByKey.has(parent); parent = lead.parentKey) lead = itemByKey.get(parent)!;
        if (lead !== item) leadByKey.set(item.key, lead).set(lead.key, lead);
    }
    return leadByKey;
}

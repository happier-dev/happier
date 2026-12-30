import { resolvePieceGroup, type PieceGroup } from '@happier-dev/plugin-ui/presentation';

import { readWorkItemGroupInput } from './workBoardProjection';
import { WORK_OVERVIEW_MIN, type WorkPiecePhase } from './workPieces';
import type { WorkItem, WorkProjection } from './workProjection';

export type WorkMapAgent = Readonly<{ item: WorkItem; state: PieceGroup; /** The part of the job its piece belongs to. */ part: WorkPiecePhase | null }>;
/** Whoever leads agents of their own, with everybody under them. Agents nobody else leads stand together under the lead. */
export type WorkMapGroup = Readonly<{ key: string; lead: WorkItem | null; agents: readonly WorkMapAgent[] }>;

/** From here on agents that nobody else leads are one group too: as single cards they no longer fit beside each other. */
const LOOSE_GROUP_MIN = 13;
export const LOOSE_GROUP_KEY = 'direct';

/**
 * The Map of a big job by groups: null while the job is small enough for a card for each agent. Who belongs to whom
 * is the Work projection's own manager ancestry; a group is one of the lead's own agents that leads others.
 */
export function readWorkMapGroups(projection: WorkProjection): readonly WorkMapGroup[] | null {
    const items = [...projection.sessions, ...projection.backgroundRuns, ...projection.agents];
    if (items.length < WORK_OVERVIEW_MIN) return null;
    const itemByKey = new Map(items.map((item) => [item.key, item]));
    const topOf = (item: WorkItem): WorkItem => {
        let top = item;
        for (let parent = item.parentKey; parent !== null; parent = top.parentKey) {
            const next = itemByKey.get(parent);
            if (!next) break;
            top = next;
        }
        return top;
    };
    const under = new Map<string, { lead: WorkItem; agents: WorkMapAgent[] }>();
    const firstPieceByWorker = new Map<string, { phase: WorkPiecePhase; order: number }>();
    for (const [order, piece] of projection.pieces.entries()) {
        if (piece.phase === null) continue;
        const part = { phase: piece.phase, order };
        for (const key of piece.workerKeys) {
            if (!firstPieceByWorker.has(key)) firstPieceByWorker.set(key, part);
        }
        if (piece.assignedKey !== undefined && !firstPieceByWorker.has(piece.assignedKey)) {
            firstPieceByWorker.set(piece.assignedKey, part);
        }
    }
    const readAgent = (item: WorkItem): WorkMapAgent => ({
        item, state: resolvePieceGroup(readWorkItemGroupInput(item)) ?? 'waiting',
        part: firstPieceByWorker.get(item.key)?.phase ?? null,
    });
    for (const item of items) {
        const lead = topOf(item);
        if (lead === item) continue;
        const group = under.get(lead.key);
        if (group) group.agents.push(readAgent(item));
        else under.set(lead.key, { lead, agents: [readAgent(item)] });
    }
    const loose = items.filter((item) => topOf(item) === item && !under.has(item.key));
    if (under.size === 0 && loose.length < LOOSE_GROUP_MIN) return null;
    const groups = items.flatMap<{ key: string; lead: WorkItem | null; agents: WorkMapAgent[] }>((item) => {
        const group = under.get(item.key);
        return group ? [{ key: item.key, ...group }] : [];
    });
    if (loose.length > 0) groups.push({ key: LOOSE_GROUP_KEY, lead: null, agents: loose.map(readAgent) });
    if (firstPieceByWorker.size > 0) {
        const orderOf = ({ item }: WorkMapAgent) => firstPieceByWorker.get(item.key)?.order ?? projection.pieces.length;
        for (const { agents } of groups) agents.sort((a, b) => orderOf(a) - orderOf(b));
    }
    return groups;
}

import { isFinishedTaskFlowState, projectTaskFlow } from '@happier-dev/plugin-ui/components';

import type { WorkPiece } from './workPieces';
import type { WorkProjection } from './workProjection';

/** One part of the job in Flow: its pieces, and the parts that come before it. The pieces of a job without parts are one with no name. */
export type WorkFlowPart = Readonly<{
    key: string; title: string | null; pieces: readonly WorkPiece[]; after: readonly string[];
    edges: ReturnType<typeof projectTaskFlow>['rows'][number][number]['edges']; finished: number;
}>;

export type WorkFlow = Readonly<{
    /** Parts that wait for the same ones stand beside each other. */
    rows: readonly (readonly WorkFlowPart[])[];
    columns: ReadonlyMap<string, number>;
    edges: ReturnType<typeof projectTaskFlow>['edges'];
    pieceByKey: ReadonlyMap<string, WorkPiece>;
    partByPiece: ReadonlyMap<string, string>;
    /** What a piece waits for, and what waits for it: directly, whether done or not. */
    before: ReadonlyMap<string, readonly string[]>;
    behind: ReadonlyMap<string, readonly string[]>;
    /** Waits for nothing that is open and has the most open ones behind it. `first` can start as soon as it is done. */
    blocker: Readonly<{ piece: WorkPiece; count: number; first: number }> | null;
}>;

const NONE: readonly string[] = Object.freeze([]);
export const isFinishedPiece = ({ group }: WorkPiece) => isFinishedTaskFlowState(group);

/** Everything one way along the lines, through any depth. */
export function readWorkFlowReach(lines: ReadonlyMap<string, readonly string[]>, from: string): ReadonlySet<string> {
    const reached = new Set<string>();
    const pending = [...lines.get(from) ?? NONE];
    for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
        if (key === from || reached.has(key)) continue;
        reached.add(key);
        pending.push(...lines.get(key) ?? NONE);
    }
    return reached;
}

/** How many open pieces can't go on without this one, through any depth. */
export function countWaitingPieces({ pieces, pieceDependencyEdges }: Pick<WorkProjection, 'pieces' | 'pieceDependencyEdges'>, key: string): number {
    const behind = new Map<string, string[]>();
    for (const { from, to } of pieceDependencyEdges) behind.set(from, [...behind.get(from) ?? NONE, to]);
    const reached = readWorkFlowReach(behind, key);
    return pieces.filter(piece => reached.has(piece.key) && !isFinishedPiece(piece)).length;
}

export function hasWorkFlow(projection: Pick<WorkProjection, 'pieceDependencyEdges' | 'phaseDependencyEdges'> | null | undefined): boolean {
    return (projection?.pieceDependencyEdges.length ?? 0) > 0 || (projection?.phaseDependencyEdges?.length ?? 0) > 0;
}

export function readWorkFlow({ pieces, pieceDependencyEdges, flowPhases, phaseDependencyEdges }: Pick<
    WorkProjection, 'pieces' | 'pieceDependencyEdges' | 'flowPhases' | 'phaseDependencyEdges'
>): WorkFlow {
    const pieceByKey = new Map(pieces.map(piece => [piece.key, piece]));
    const titles = new Map(flowPhases?.map(({ key, title }) => [key, title]));
    for (const { phase } of pieces) if (phase && !titles.has(phase.key)) titles.set(phase.key, phase.title);
    const blockers = new Map<string, string[]>();
    for (const edges of [pieceDependencyEdges, phaseDependencyEdges ?? []]) {
        for (const { from, to } of edges) {
            const row = blockers.get(to);
            if (row) row.push(from);
            else blockers.set(to, [from]);
        }
    }
    const graph = projectTaskFlow([
        ...[...titles.keys()].map(id => ({ id, group: true as const, blockedBy: blockers.get(id) })),
        ...pieces.map(piece => ({ id: piece.key, parentId: piece.phase?.key, state: piece.group, blockedBy: blockers.get(piece.key) })),
    ]);
    const partByPiece = new Map(pieces.map(({ key }) => [key, graph.groupByTask.get(key) ?? '']));
    const rows = graph.rows.map(row => row.map(({ id, members, after, edges, finished }): WorkFlowPart => ({
        key: id ?? '', title: id === null ? null : titles.get(id)!, pieces: members.map(key => pieceByKey.get(key)!),
        after: after.map(key => key ?? ''), edges, finished,
    })));
    // This summary answers which open Work card holds the most other cards.
    const before = graph.before;
    const behind = graph.behind;
    const open = (key: string) => {
        const piece = pieceByKey.get(key);
        return piece !== undefined && !isFinishedPiece(piece);
    };

    let blocker: WorkFlow['blocker'] = null;
    for (const piece of pieces) {
        if (isFinishedPiece(piece) || !behind.has(piece.key) || before.get(piece.key)?.some(open)) continue;
        const count = [...readWorkFlowReach(behind, piece.key)].filter(open).length;
        if (count <= (blocker?.count ?? 0)) continue;
        const first = behind.get(piece.key)!.filter(key => open(key) && before.get(key)!.every(other => other === piece.key || !open(other))).length;
        blocker = { piece, count, first };
    }
    return { rows, columns: graph.columns, edges: graph.edges, pieceByKey, partByPiece, before, behind, blocker };
}

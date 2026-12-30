import type { PieceGroup } from '@happier-dev/plugin-ui/presentation';

import type { WorkPiece } from './workPieces';
import type { WorkProjection } from './workProjection';

/** One part of the job in Flow: its pieces, and the parts that come before it. The pieces of a job without parts are one with no name. */
export type WorkFlowPart = Readonly<{ key: string; title: string | null; pieces: readonly WorkPiece[]; after: readonly string[] }>;

export type WorkFlow = Readonly<{
    /** Parts that wait for the same ones stand beside each other. */
    rows: readonly (readonly WorkFlowPart[])[];
    pieceByKey: ReadonlyMap<string, WorkPiece>;
    partByPiece: ReadonlyMap<string, string>;
    /** What a piece waits for, and what waits for it: directly, whether done or not. */
    before: ReadonlyMap<string, readonly string[]>;
    behind: ReadonlyMap<string, readonly string[]>;
    /** Waits for nothing that is open and has the most open ones behind it. `first` can start as soon as it is done. */
    blocker: Readonly<{ piece: WorkPiece; count: number; first: number }> | null;
}>;

const NONE: readonly string[] = Object.freeze([]);
const FINISHED: ReadonlySet<PieceGroup> = new Set<PieceGroup>(['done', 'canceled']);
export const isFinishedPiece = ({ group }: WorkPiece) => FINISHED.has(group);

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

/** How many of `keys` stand one after the other before each of them. */
export function readWorkFlowDepths(keys: readonly string[], before: ReadonlyMap<string, readonly string[]>): ReadonlyMap<string, number> {
    const own = new Set(keys);
    const depths = new Map<string, number>();
    const depthOf = (key: string): number => {
        const known = depths.get(key);
        if (known !== undefined) return known;
        depths.set(key, 0);
        const depth = Math.max(-1, ...(before.get(key) ?? NONE).filter(other => own.has(other)).map(depthOf)) + 1;
        depths.set(key, depth);
        return depth;
    };
    keys.forEach(depthOf);
    return depths;
}

/** How many open pieces can't go on without this one, through any depth. */
export function countWaitingPieces({ pieces, pieceDependencyEdges }: Pick<WorkProjection, 'pieces' | 'pieceDependencyEdges'>, key: string): number {
    const behind = new Map<string, string[]>();
    for (const { from, to } of pieceDependencyEdges) behind.set(from, [...behind.get(from) ?? NONE, to]);
    const reached = readWorkFlowReach(behind, key);
    return pieces.filter(piece => reached.has(piece.key) && !isFinishedPiece(piece)).length;
}

export function readWorkFlow({ pieces, pieceDependencyEdges }: Pick<WorkProjection, 'pieces' | 'pieceDependencyEdges'>): WorkFlow {
    const pieceByKey = new Map(pieces.map(piece => [piece.key, piece]));
    const before = new Map<string, string[]>();
    const behind = new Map<string, string[]>();
    const push = (map: Map<string, string[]>, key: string, value: string) => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };
    for (const { from, to } of pieceDependencyEdges) { push(before, to, from); push(behind, from, to); }
    const open = (key: string) => !isFinishedPiece(pieceByKey.get(key)!);

    const parts = new Map<string, { key: string; title: string | null; pieces: WorkPiece[]; after: string[] }>();
    for (const piece of pieces) {
        if (piece.phase && !parts.has(piece.phase.key)) parts.set(piece.phase.key, { ...piece.phase, pieces: [], after: [] });
    }
    const others = { key: '', title: null, pieces: [] as WorkPiece[], after: [] as string[] };
    const partByPiece = new Map<string, string>();
    for (const piece of pieces) {
        const part = (piece.phase && parts.get(piece.phase.key)) ?? others;
        part.pieces.push(piece);
        partByPiece.set(piece.key, part.key);
    }
    const order = others.pieces.length === 0 ? [...parts.values()] : [...parts.values(), others];
    // Only an earlier part comes before another, so two that wait for each other's pieces keep the order of the job.
    order.forEach((part, index) => {
        const waited = new Set(part.pieces.flatMap(({ key }) => before.get(key) ?? NONE).map(key => partByPiece.get(key)!));
        part.after = order.slice(0, index).filter(({ key }) => waited.has(key)).map(({ key }) => key);
    });
    const afterOf = new Map(order.map(({ key, after }) => [key, after]));
    const depths = readWorkFlowDepths(order.map(({ key }) => key), afterOf);
    const rows: WorkFlowPart[][] = [];
    for (const part of order) {
        // What a longer way already says needs no line of its own.
        const after = part.after.filter(key => !part.after.some(other => other !== key && readWorkFlowReach(afterOf, other).has(key)));
        (rows[depths.get(part.key)!] ??= []).push({ ...part, after });
    }

    let blocker: WorkFlow['blocker'] = null;
    for (const piece of pieces) {
        if (isFinishedPiece(piece) || !behind.has(piece.key) || before.get(piece.key)?.some(open)) continue;
        const count = [...readWorkFlowReach(behind, piece.key)].filter(open).length;
        if (count <= (blocker?.count ?? 0)) continue;
        const first = behind.get(piece.key)!.filter(key => open(key) && before.get(key)!.every(other => other === piece.key || !open(other))).length;
        blocker = { piece, count, first };
    }
    return { rows, pieceByKey, partByPiece, before, behind, blocker };
}

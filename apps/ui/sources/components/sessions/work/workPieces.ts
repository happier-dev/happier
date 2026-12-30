import { resolvePieceGroup, type PieceGroup, type PieceGroupInput } from '@happier-dev/plugin-ui/presentation';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { buildTaskAddressKeyV1, type TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowInvocationPathV1';
import { buildTriageEntryRouteSegmentV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import { retainDeep, retainKeyedRows, retainShallow } from '@/sync/domains/state/structuralSharing';
import { readWorkItemGroupInput } from './workBoardProjection';
import type { WorkItem, WorkProjection } from './workProjection';
import type { WorkViewKind } from './workViewPreference';

export type WorkPieceRef =
    | (TaskResourceAddressV1 & Readonly<{ kind: 'task' }>)
    | Readonly<{ kind: 'source'; entryRef: TriageEntryRefV1 }>
    | Readonly<{ kind: 'workflow_item'; runId: string; path: WorkflowInvocationPathV1 }>
    | (Readonly<{ kind: 'assignment'; name: string }> & (Readonly<{ sessionId: string }> | Readonly<{ runId: string }>));

/** From here on a list no longer says at one look how far the whole is. */
export const WORK_OVERVIEW_MIN = 7;

export type WorkPieceFilter = 'everything' | 'work' | 'agents';
type WorkPiecePicture = Extract<WorkerDeliverableReferenceV1, { kind: 'screenshot' }>;

type WorkPieceCause = Readonly<{ key: string; repair: WorkItem['open'] }>;

export type WorkPieceSource = Readonly<{
    ref: WorkPieceRef;
    title: string;
    classification: PieceGroupInput;
    href?: string;
    workerKeys?: readonly string[];
    /** Given to this worker, who has not taken it: a name on the piece that says nothing about its state. */
    assignedKey?: string;
    savedFrom?: Exclude<WorkPieceRef, { kind: 'task' }>;
    phaseKey?: string;
    picture?: WorkPiecePicture;
    attention?: WorkPieceCause;
    /** The Task or invocation owner’s count of downstream work this piece holds. */
    heldCount?: number;
}>;

export type WorkPiece = Readonly<{
    kind: 'piece';
    key: string;
    ref: WorkPieceRef;
    title: string;
    group: PieceGroup;
    href?: string;
    workerKeys: readonly string[];
    assignedKey?: string;
    phaseKey: string | null;
    picture: WorkPiecePicture | null;
    attention?: WorkPieceCause;
    heldCount?: number;
}>;

export type WorkPieceProjection = Readonly<{
    pieces: readonly WorkPiece[];
    piecesByWorkerKey: ReadonlyMap<string, readonly WorkPiece[]>;
    pieceKeyByOrigin: ReadonlyMap<string, string>;
    pieceCounts: Readonly<Partial<Record<PieceGroup, number>>>;
    pieceAttention: readonly (WorkPieceCause & Readonly<{ pieceKeys: readonly string[] }>)[];
    highestPieceDependencies: readonly WorkPiece[];
}>;

export const EMPTY_WORK_PIECE_PROJECTION: WorkPieceProjection = Object.freeze({
    pieces: Object.freeze([]),
    piecesByWorkerKey: new Map(),
    pieceKeyByOrigin: new Map(),
    pieceCounts: Object.freeze({}),
    pieceAttention: Object.freeze([]),
    highestPieceDependencies: Object.freeze([]),
});

export function readWorkPieceKey(ref: WorkPieceRef): string {
    switch (ref.kind) {
        case 'task': return `task:${buildTaskAddressKeyV1(ref)}`;
        case 'source': return `source:${buildTriageEntryRouteSegmentV1(ref.entryRef)}`;
        case 'workflow_item': return `workflow_item:${JSON.stringify([ref.runId, ref.path.blockId, ref.path.scope])}`;
        case 'assignment': return 'sessionId' in ref
            ? `assignment:session:${JSON.stringify([ref.sessionId, ref.name])}`
            : `assignment:run:${JSON.stringify([ref.runId, ref.name])}`;
    }
}

const pieceKey = (piece: WorkPiece) => piece.key;

function retainIndex<T>(previous: ReadonlyMap<string, T> | undefined, next: ReadonlyMap<string, T>): ReadonlyMap<string, T> {
    if (previous?.size !== next.size) return next;
    for (const [key, value] of next) if (previous.get(key) !== value) return next;
    return previous;
}

/** Join only exact owner refs and admitted WorkItem keys. A saved Task inherits its explicit origin's assignments. */
export function projectWorkPieces(
    sources: readonly WorkPieceSource[] | undefined,
    workers: Iterable<WorkItem> | undefined,
    previous?: WorkPieceProjection | null,
): WorkPieceProjection {
    if (!sources?.length) return EMPTY_WORK_PIECE_PROJECTION;
    const workerGroups = new Map<string, PieceGroup | null>();
    for (const worker of workers ?? []) workerGroups.set(worker.key, resolvePieceGroup(readWorkItemGroupInput(worker)));

    const piecesByKey = new Map<string, Readonly<{ source: WorkPieceSource; group: PieceGroup }>>();
    const keyByOrigin = new Map<string, string>();
    for (const source of sources) {
        const group = resolvePieceGroup(source.classification);
        if (group === null) continue;
        const key = readWorkPieceKey(source.ref);
        piecesByKey.set(key, { source, group });
        if (source.ref.kind === 'task' && source.savedFrom) keyByOrigin.set(readWorkPieceKey(source.savedFrom), key);
    }
    const rows: WorkPiece[] = [];
    for (const [key, { source, group }] of piecesByKey) {
        if (keyByOrigin.has(key)) continue;
        const origin = source.savedFrom && piecesByKey.get(readWorkPieceKey(source.savedFrom))?.source;
        const assigned = new Set([...(source.workerKeys ?? []), ...(origin?.workerKeys ?? [])]);
        const active: string[] = [];
        const others: string[] = [];
        let asks = false;
        for (const workerKey of assigned) {
            if (!workerGroups.has(workerKey)) continue;
            asks ||= workerGroups.get(workerKey) === 'needs_you';
            (workerGroups.get(workerKey) === 'working' ? active : others).push(workerKey);
        }
        rows.push({
            kind: 'piece', key, ref: source.ref, title: source.title,
            // A started piece stands where whoever is on it stands: at work, or asking the person something.
            group: group !== 'waiting' || (source.classification.state ?? 'started') !== 'started' ? group
                : asks ? 'needs_you' : active.length > 0 ? 'working' : group,
            workerKeys: [...active, ...others],
            ...(source.assignedKey !== undefined && !assigned.has(source.assignedKey) && workerGroups.has(source.assignedKey)
                ? { assignedKey: source.assignedKey } : {}),
            ...(source.href === undefined ? {} : { href: source.href }),
            phaseKey: source.phaseKey ?? origin?.phaseKey ?? null, picture: source.picture ?? origin?.picture ?? null,
            ...(source.attention === undefined ? {} : { attention: source.attention }),
            ...(source.heldCount === undefined ? {} : { heldCount: source.heldCount }),
        });
    }
    if (rows.length === 0) return EMPTY_WORK_PIECE_PROJECTION;

    const pieces = retainKeyedRows(previous?.pieces, rows, pieceKey);
    const piecesByWorkerKey = new Map<string, WorkPiece[]>();
    const counts: Partial<Record<PieceGroup, number>> = {};
    const attention = new Map<string, WorkPieceCause & { pieceKeys: string[] }>();
    const dependencies: WorkPiece[] = [];
    for (const piece of pieces) {
        counts[piece.group] = (counts[piece.group] ?? 0) + 1;
        for (const workerKey of piece.assignedKey === undefined ? piece.workerKeys : [...piece.workerKeys, piece.assignedKey]) {
            const workerPieces = piecesByWorkerKey.get(workerKey);
            if (workerPieces) workerPieces.push(piece);
            else piecesByWorkerKey.set(workerKey, [piece]);
        }
        if (piece.group === 'needs_you' && piece.attention) {
            const cause = attention.get(piece.attention.key);
            if (cause) cause.pieceKeys.push(piece.key);
            else attention.set(piece.attention.key, { ...piece.attention, pieceKeys: [piece.key] });
        }
        if ((piece.heldCount ?? 0) > 0) dependencies.push(piece);
    }
    const byWorker = new Map<string, readonly WorkPiece[]>();
    for (const [key, entries] of piecesByWorkerKey) byWorker.set(key, retainShallow(previous?.piecesByWorkerKey.get(key), entries));
    dependencies.sort((a, b) => (b.heldCount ?? 0) - (a.heldCount ?? 0));
    return {
        pieces,
        piecesByWorkerKey: retainIndex(previous?.piecesByWorkerKey, byWorker),
        pieceKeyByOrigin: retainIndex(previous?.pieceKeyByOrigin, keyByOrigin),
        pieceCounts: retainShallow(previous?.pieceCounts, counts),
        pieceAttention: retainDeep(previous?.pieceAttention, [...attention.values()]),
        highestPieceDependencies: retainShallow(previous?.highestPieceDependencies, dependencies),
    };
}

/** Whether a piece already stands for this worker. One that was only given a piece still shows what it does itself. */
export function isOnWorkPiece({ piecesByWorkerKey }: Pick<WorkPieceProjection, 'piecesByWorkerKey'>, workerKey: string): boolean {
    return piecesByWorkerKey.get(workerKey)?.some(piece => piece.assignedKey !== workerKey) === true;
}

export function selectWorkPieces(projection: WorkProjection, filter: WorkPieceFilter): Readonly<{
    entries: readonly (WorkPiece | WorkItem)[];
    agentCount: number;
    headlineCount: number;
    defaultView: WorkViewKind;
}> {
    const { pieces, sessions, workflows, backgroundRuns, agents, projectCommands } = projection;
    const workers = [...sessions, ...backgroundRuns, ...agents];
    const rows = [...sessions, ...workflows, ...backgroundRuns, ...agents, ...projectCommands];
    const entries = filter === 'work' ? pieces : filter === 'agents' ? workers : pieces.length === 0
        ? rows : [...pieces, ...rows.filter(({ key }) => !isOnWorkPiece(projection, key))];
    const headlineCount = pieces.length || rows.length;
    return { entries, agentCount: workers.length, headlineCount, defaultView: headlineCount >= WORK_OVERVIEW_MIN ? 'board' : 'list' };
}

/** The agents Show leaves in views that draw who works for whom: whoever leads one of them keeps their place. */
export function filterWorkProjection(projection: WorkProjection, filter: WorkPieceFilter): WorkProjection {
    if (filter === 'everything') return projection;
    if (filter === 'agents') return { ...projection, workflows: [], projectCommands: [] };
    const sections = [projection.sessions, projection.workflows, projection.backgroundRuns, projection.agents, projection.projectCommands];
    const itemByKey = new Map(sections.flatMap(section => section.map(item => [item.key, item] as const)));
    const kept = new Set<string>();
    for (const workerKey of projection.piecesByWorkerKey.keys()) {
        for (let key: string | null = workerKey; key !== null && !kept.has(key); key = itemByKey.get(key)?.parentKey ?? null) kept.add(key);
    }
    const keep = (items: readonly WorkItem[]) => items.filter(({ key }) => kept.has(key));
    return {
        ...projection, sessions: keep(projection.sessions), workflows: keep(projection.workflows), backgroundRuns: keep(projection.backgroundRuns),
        agents: keep(projection.agents), projectCommands: keep(projection.projectCommands),
    };
}

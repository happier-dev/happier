import { readPieceAgentFacts, resolvePieceGroup, type PieceGroup, type PieceGroupInput } from '@happier-dev/plugin-ui/presentation';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { buildTaskAddressKeyV1, type TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowInvocationPathV1';
import { buildTriageEntryRouteSegmentV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import { retainDeep, retainKeyedRows, retainShallow } from '@/sync/domains/state/structuralSharing';
import type { WorkFailureCause } from './workFailureCause';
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

export type WorkPiecePhase = Readonly<{ key: string; title: string }>;

type WorkPieceCause = Readonly<{ key: string; repair: WorkItem['open'] }>;

/** Of a Task nobody has begun: whether it may start, and who holds it and why. A hold of its job is not its own. */
type WorkPiecePause = Readonly<{ pause?: 'open' | 'held'; pauseReason?: string; pausedByMe?: true }>;

export type WorkPieceSource = Readonly<{
    ref: WorkPieceRef;
    title: string;
    classification: PieceGroupInput;
    blockedBy?: readonly TaskResourceAddressV1[];
    href?: string;
    workerKeys?: readonly string[];
    workerRunId?: string;
    /** Given to this worker, who has not taken it: a name on the piece that says nothing about its state. */
    assignedKey?: string;
    savedFrom?: Exclude<WorkPieceRef, { kind: 'task' }>;
    /** The part of the job it belongs to: the Task above it. */
    phase?: WorkPiecePhase;
    picture?: WorkPiecePicture;
    attention?: WorkPieceCause;
    /** The Task or invocation owner’s count of downstream work this piece holds. */
    heldCount?: number;
} & WorkPiecePause>;

export type WorkPiece = Readonly<{
    kind: 'piece';
    key: string;
    ref: WorkPieceRef;
    title: string;
    group: PieceGroup;
    href?: string;
    workerKeys: readonly string[];
    assignedKey?: string;
    phase: WorkPiecePhase | null;
    picture: WorkPiecePicture | null;
    attention?: WorkPieceCause;
    /** Why it failed, where everybody who failed on it reports one known cause. */
    cause?: WorkFailureCause;
    heldCount?: number;
    /** The first piece it still waits for, and how many more. */
    waitsFor?: Readonly<{ title: string; more: number }>;
} & WorkPiecePause>;

type WorkPieceDependencyEdge = Readonly<{ from: string; to: string }>;

export type WorkPieceProjection = Readonly<{
    pieces: readonly WorkPiece[];
    piecesByWorkerKey: ReadonlyMap<string, readonly WorkPiece[]>;
    pieceKeyByOrigin: ReadonlyMap<string, string>;
    pieceCounts: Readonly<Partial<Record<PieceGroup, number>>>;
    pieceAttention: readonly (WorkPieceCause & Readonly<{ pieceKeys: readonly string[] }>)[];
    highestPieceDependencies: readonly WorkPiece[];
    /** Direct Task dependencies between pieces in this projection, from blocker to dependent. */
    pieceDependencyEdges: readonly WorkPieceDependencyEdge[];
}>;

export const EMPTY_WORK_PIECE_PROJECTION: WorkPieceProjection = Object.freeze({
    pieces: Object.freeze([]),
    piecesByWorkerKey: new Map(),
    pieceKeyByOrigin: new Map(),
    pieceCounts: Object.freeze({}),
    pieceAttention: Object.freeze([]),
    highestPieceDependencies: Object.freeze([]),
    pieceDependencyEdges: Object.freeze([]),
});

/** A worker's pieces read like its way through them: done, begun, not begun. */
const readPieceStep = (group: PieceGroup): number => group === 'done' ? 0 : group === 'waiting' || group === 'can_start' ? 2 : 1;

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

function readFailedWorkersCause(workers: readonly WorkItem[]): WorkFailureCause | undefined {
    const failed = workers.filter(worker => readWorkItemGroupInput(worker).lastAttempt === 'failed');
    const cause = failed[0]?.cause;
    return cause && failed.every(worker => worker.cause?.key === cause.key) ? cause : undefined;
}

/** What everybody on a piece says about it together: a question first, then work, then what came back or waits. */
function readWorkersFacts(workers: readonly WorkItem[]): Pick<PieceGroupInput, 'questionWaiting' | 'running' | 'resting' | 'held' | 'lastAttempt'> {
    const inputs = workers.map(readWorkItemGroupInput);
    if (inputs.some(({ questionWaiting }) => questionWaiting)) return { questionWaiting: true };
    // Work words a usage limit that goes on by itself as a wait; for the piece it is the same limit.
    const facts = workers.map(({ status, usageLimit, settled }) => readPieceAgentFacts({
        state: usageLimit?.state === 'waiting' ? 'usage_limited' : status.state, bucket: status.bucket, settled }));
    if (facts.some(({ running }) => running)) return { running: true };
    const attempts = inputs.flatMap(({ lastAttempt }) => lastAttempt ?? []);
    if (facts.some(({ resting }, index) => resting && inputs[index]!.lastAttempt === undefined)) return { resting: true };
    if (facts.some(({ held }) => held)) return { held: true };
    return attempts.length === 0 ? {} : { lastAttempt: attempts.includes('failed') ? 'failed' : 'stopped' };
}

/** Join only exact owner refs and admitted WorkItem keys. A saved Task inherits its explicit origin's assignments. */
export function projectWorkPieces(
    sources: readonly WorkPieceSource[] | undefined,
    workers: Iterable<WorkItem> | undefined,
    previous?: WorkPieceProjection | null,
): WorkPieceProjection {
    if (!sources?.length) return EMPTY_WORK_PIECE_PROJECTION;
    const workerByKey = new Map<string, WorkItem>();
    const runWorkers = sources.some(source => source.workerRunId !== undefined) ? new Map<string, string>() : undefined;
    for (const worker of workers ?? []) {
        workerByKey.set(worker.key, worker);
        const { open } = worker;
        if (runWorkers && (worker.kind === 'background_run' && open.kind === 'agent_activity'
            || open.kind === 'workflow_run') && open.runId) runWorkers.set(open.runId, worker.key);
    }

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
        const runWorker = source.workerRunId === undefined ? undefined : runWorkers?.get(source.workerRunId);
        if (runWorker !== undefined) assigned.add(runWorker);
        const active: string[] = [];
        const others: string[] = [];
        for (const workerKey of assigned) {
            const worker = workerByKey.get(workerKey);
            if (worker) (resolvePieceGroup(readWorkItemGroupInput(worker)) === 'working' ? active : others).push(workerKey);
        }
        const workerKeys = [...active, ...others];
        const workers = workerKeys.map(key => workerByKey.get(key)!);
        // A started piece stands where whoever took it stands; what its own source says of it counts first.
        const currentGroup = source.classification.state !== 'started' && (source.classification.state !== undefined || group !== 'waiting') ? group
            : resolvePieceGroup({ ...readWorkersFacts(workers), ...source.classification }) ?? group;
        // Why its whole Run failed says nothing about one step of it.
        const isStep = source.ref.kind === 'workflow_item' || origin?.ref.kind === 'workflow_item';
        const cause = currentGroup !== 'failed' ? undefined
            : readFailedWorkersCause(isStep ? workers.filter(worker => worker.kind !== 'workflow_run') : workers);
        rows.push({
            kind: 'piece', key, ref: source.ref, title: source.title, group: currentGroup, workerKeys,
            ...(cause ? { cause } : {}),
            ...(source.assignedKey !== undefined && !assigned.has(source.assignedKey) && workerByKey.has(source.assignedKey)
                ? { assignedKey: source.assignedKey } : {}),
            ...(source.href === undefined ? {} : { href: source.href }),
            phase: source.phase ?? origin?.phase ?? null, picture: source.picture ?? origin?.picture ?? null,
            ...(source.attention === undefined ? {} : { attention: source.attention }),
            ...(source.heldCount === undefined ? {} : { heldCount: source.heldCount }),
            ...(source.pause === undefined ? {} : { pause: source.pause, pauseReason: source.pauseReason, pausedByMe: source.pausedByMe }),
        });
    }
    if (rows.length === 0) return EMPTY_WORK_PIECE_PROJECTION;

    const rowByKey = new Map(rows.map(row => [row.key, row]));
    const blockersOf = (key: string) => [...new Set(piecesByKey.get(key)?.source.blockedBy?.map(address => readWorkPieceKey({ ...address, kind: 'task' })))]
        .flatMap(blocker => rowByKey.get(blocker) ?? []);
    const pieces = retainKeyedRows(previous?.pieces, rows.map((row): WorkPiece => {
        const [first, ...more] = row.group === 'waiting' ? blockersOf(row.key).filter(({ group }) => group !== 'done') : [];
        return first === undefined ? row : { ...row, waitsFor: { title: first.title, more: more.length } };
    }), pieceKey);
    const dependencyEdges: WorkPieceDependencyEdge[] = [];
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
        for (const blocker of blockersOf(piece.key)) dependencyEdges.push({ from: blocker.key, to: piece.key });
        if ((piece.heldCount ?? 0) > 0) dependencies.push(piece);
    }
    const byWorker = new Map<string, readonly WorkPiece[]>();
    for (const [key, entries] of piecesByWorkerKey) byWorker.set(key, retainShallow(previous?.piecesByWorkerKey.get(key), entries.sort((a, b) => readPieceStep(a.group) - readPieceStep(b.group))));
    dependencies.sort((a, b) => (b.heldCount ?? 0) - (a.heldCount ?? 0));
    return {
        pieces,
        piecesByWorkerKey: retainIndex(previous?.piecesByWorkerKey, byWorker),
        pieceKeyByOrigin: retainIndex(previous?.pieceKeyByOrigin, keyByOrigin),
        pieceCounts: retainShallow(previous?.pieceCounts, counts),
        pieceAttention: retainDeep(previous?.pieceAttention, [...attention.values()]),
        highestPieceDependencies: retainShallow(previous?.highestPieceDependencies, dependencies),
        pieceDependencyEdges: retainDeep(previous?.pieceDependencyEdges, dependencyEdges),
    };
}

/** Whether a piece already stands for this worker. One that was only given a piece still shows what it does itself. */
export function isOnWorkPiece(
    { piecesByWorkerKey }: Pick<WorkPieceProjection, 'piecesByWorkerKey'>,
    workerKey: string,
    kind?: WorkPieceRef['kind'],
): boolean {
    return piecesByWorkerKey.get(workerKey)?.some(piece =>
        piece.assignedKey !== workerKey && (kind === undefined || piece.ref.kind === kind)) === true;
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

export type WorkFailureGroup = Readonly<{ key: string; cause: WorkFailureCause; pieces: readonly WorkPiece[] }>;

/** The pieces that failed for one and the same known cause, from two on. */
export function groupPiecesByFailure(pieces: readonly WorkPiece[]): readonly WorkFailureGroup[] {
    const byCause = new Map<string, WorkFailureGroup & { pieces: WorkPiece[] }>();
    for (const piece of pieces) {
        if (piece.group !== 'failed' || !piece.cause) continue;
        const group = byCause.get(piece.cause.key);
        if (group) group.pieces.push(piece);
        else byCause.set(piece.cause.key, { key: piece.cause.key, cause: piece.cause, pieces: [piece] });
    }
    return [...byCause.values()].filter(group => group.pieces.length > 1);
}

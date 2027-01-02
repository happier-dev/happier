import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import { readPieceAgentFacts, resolvePieceGroup, type PieceGroup, type PieceGroupInput } from '@happier-dev/plugin-ui/presentation';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { buildTaskAddressKeyV1, type TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';
import { savedWorkWorkflowPartNameV1 } from '@happier-dev/protocol/todos/todoPlanSaveV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowInvocationPathV1';
import { buildTriageEntryRouteSegmentV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import { retainDeep, retainKeyedRows, retainShallow } from '@/sync/domains/state/structuralSharing';
import { isWorkStatusNeedsYou } from '@/components/work/status/resolveWorkStatusTone';
import { pieceColumn } from '@/components/work/status/workStatusBuckets';
import { readWorkPieceWait, type WorkFailureCause } from './workFailureCause';
import { isFinishedPiece, readWorkFlowReach } from './workFlow';
import { readWorkItemGroupInput } from './workBoardProjection';
import type { WorkItem, WorkProjection } from './workProjection';
import type { WorkViewKind } from './workViewPreference';

export type WorkPieceRef =
    | (TaskResourceAddressV1 & Readonly<{ kind: 'task' }>)
    | Readonly<{ kind: 'source'; entryRef: TriageEntryRefV1 }>
    /** A Session of a folder nobody leads: it is its own piece of work. */
    | Readonly<{ kind: 'session'; sessionId: string }>
    | Readonly<{ kind: 'workflow_item'; runId: string; path: WorkflowInvocationPathV1 }>
    | (Readonly<{ kind: 'assignment'; name: string }> & (Readonly<{ sessionId: string }> | Readonly<{ runId: string }>));

/** From here on a list no longer says at one look how far the whole is. */
export const WORK_OVERVIEW_MIN = 7;

export type WorkPieceFilter = 'everything' | 'work' | 'agents';
type WorkPieceUnavailableSource = Readonly<Pick<NonNullable<PluginWorkItemV1['source']>, 'tracker' | 'reason'>>;
type WorkTaskFacts = NonNullable<PluginWorkItemV1['task']>;
type WorkPieceSteps =
    | (Readonly<{ kind: 'task' }> & NonNullable<WorkTaskFacts['steps']>)
    | Readonly<{ kind: 'workflow'; progress: NonNullable<WorkItem['workflowStepProgress']> }>;

type WorkPiecePicture = Extract<WorkerDeliverableReferenceV1, { kind: 'screenshot' }>;

export type WorkPiecePhase = Readonly<{ key: string; title: string }>;

/** Of a Task nobody has begun: whether it may start, and who holds it and why. A hold of its job is not its own. */
type WorkPiecePause = Readonly<{ pause?: 'open' | 'held'; pauseReason?: string; pausedByMe?: true }>;

export type WorkPieceSource = Readonly<{
    ref: WorkPieceRef;
    title: string;
    classification: PieceGroupInput;
    blockedBy?: readonly TaskResourceAddressV1[];
    href?: string;
    sourceUnavailable?: WorkPieceUnavailableSource;
    workerKeys?: readonly string[];
    workerRunId?: string;
    taskSteps?: WorkTaskFacts['steps'];
    finishedAtMs?: WorkTaskFacts['finishedAtMs'];
    takenBySessionKey?: string;
    /** Given to this worker, who has not taken it: a name on the piece that says nothing about its state. */
    assignedKey?: string;
    savedFrom?: Exclude<WorkPieceRef, { kind: 'task' }>;
    /** The part of the job it belongs to: the Task above it. */
    phase?: WorkPiecePhase;
    /** Said where who may be chosen doesn't follow from the group. */
    canChoose?: boolean;
    /** A saved phase is a Flow node without a Work card. */
    flowGroup?: true;
    picture?: WorkPiecePicture;
    /** The Task or invocation owner’s count of downstream work this piece holds. */
    heldCount?: number;
} & WorkPiecePause>;

export type WorkPiece = Readonly<{
    kind: 'piece';
    key: string;
    ref: WorkPieceRef;
    title: string;
    group: PieceGroup;
    canChoose?: boolean;
    href?: string;
    sourceUnavailable?: WorkPieceUnavailableSource;
    workerKeys: readonly string[];
    assignedKey?: string;
    phase: WorkPiecePhase | null;
    picture: WorkPiecePicture | null;
    steps?: WorkPieceSteps;
    firstWorkerStartedAtMs?: number;
    finish?: Readonly<{ key: string; atMs: number }>;
    /** Why it failed or what it waits for, where everybody on it reports one known cause. */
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
    highestPieceDependencies: readonly WorkPiece[];
    /** Direct Task dependencies between pieces in this projection, from blocker to dependent. */
    pieceDependencyEdges: readonly WorkPieceDependencyEdge[];
    /** Present when the authorized saved Tasks include phase records. */
    flowPhases?: readonly WorkPiecePhase[];
    phaseDependencyEdges?: readonly WorkPieceDependencyEdge[];
}>;

export const EMPTY_WORK_PIECE_PROJECTION: WorkPieceProjection = Object.freeze({
    pieces: Object.freeze([]),
    piecesByWorkerKey: new Map(),
    pieceKeyByOrigin: new Map(),
    pieceCounts: Object.freeze({}),
    highestPieceDependencies: Object.freeze([]),
    pieceDependencyEdges: Object.freeze([]),
});

/** A worker's pieces read like its way through them: done, begun, not begun. */
const readPieceStep = (group: PieceGroup): number => group === 'done' ? 0 : group === 'waiting' || group === 'can_start' ? 2 : 1;

/** The one row key of a Session, wherever Work names it. */
export const SESSION_WORK_KEY_PREFIX = 'session:';
export const readWorkSessionKey = (sessionId: string): string => `${SESSION_WORK_KEY_PREFIX}${sessionId}`;

export function readWorkPieceKey(ref: WorkPieceRef): string {
    switch (ref.kind) {
        case 'task': return `task:${buildTaskAddressKeyV1(ref)}`;
        case 'source': return `source:${buildTriageEntryRouteSegmentV1(ref.entryRef)}`;
        case 'session': return readWorkSessionKey(ref.sessionId);
        case 'workflow_item': return savedWorkWorkflowPartNameV1(ref.runId, ref.path);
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

/** The one known cause that everybody who put the piece where it stands reports. */
function readWorkersCause(group: PieceGroup, workers: readonly WorkItem[], isStep: boolean): WorkFailureCause | undefined {
    const concerned = group === 'failed'
        // Why its whole Run failed says nothing about one step of it.
        ? workers.filter(worker => readWorkItemGroupInput(worker).lastAttempt === 'failed' && !(isStep && worker.kind === 'workflow_run'))
        : group === 'needs_you' ? workers.filter(worker => readWorkItemGroupInput(worker).questionWaiting === true)
        : group === 'waiting' ? workers.filter(isHeldWorker) : [];
    const cause = concerned[0]?.cause;
    return cause && (cause.waits === true) === (group !== 'failed') && concerned.every(worker => worker.cause?.key === cause.key) ? cause : undefined;
}

/** In a folder each Session stands for its own work: what came back is ready to be looked at, and done once it was. */
export function projectFolderPieces(sessions: readonly WorkItem[]): readonly WorkPieceSource[] {
    return sessions.flatMap((item): WorkPieceSource[] => item.open.kind !== 'session' || !item.folderSession ? [] : [{
        ref: { kind: 'session', sessionId: item.open.sessionId }, title: item.title, workerKeys: [item.key], canChoose: item.folderSession.canSend,
        classification: UNREAD_STATES.has(item.status.state) && !isWorkStatusNeedsYou(item.status) ? { state: 'ready_for_review' } : readWorkItemGroupInput(item),
    }]);
}

const UNREAD_STATES: ReadonlySet<string> = new Set(['unread', 'finished_unseen']);

const isHeldWorker = (worker: WorkItem) => worker.stalled === true || worker.cause?.waits === true;

/** What everybody on a piece says about it together: a question first, then work, then whether its workers are waiting or ended. */
function readWorkersFacts(workers: readonly WorkItem[], takenBySessionKey?: string): Pick<PieceGroupInput, 'questionWaiting' | 'running' | 'held' | 'lastAttempt' | 'atRest'> {
    const inputs = workers.map(readWorkItemGroupInput);
    if (inputs.some(({ questionWaiting }) => questionWaiting)) return { questionWaiting: true };
    // Work words a usage limit that goes on by itself as a wait; for the piece it is the same limit.
    const facts = workers.map((worker) => isHeldWorker(worker) ? { held: true } : readPieceAgentFacts({
        state: worker.usageLimit?.state === 'waiting' ? 'usage_limited' : worker.status.state, bucket: worker.status.bucket,
        settled: worker.key === takenBySessionKey ? worker.settled : undefined,
    }));
    if (facts.some(({ running }) => running)) return { running: true };
    const attempts = inputs.flatMap(({ lastAttempt }) => lastAttempt ?? []);
    if (facts.some(({ held }) => held)) return { held: true };
    if (attempts.length > 0) return { lastAttempt: attempts.includes('failed') ? 'failed' : 'stopped' };
    return { atRest: facts.some(({ atRest }, index) => atRest && workers[index]?.key === takenBySessionKey) };
}

/** Join only exact owner refs and admitted WorkItem keys. A saved Task inherits its explicit origin's assignments. */
export function projectWorkPieces(
    sources: readonly WorkPieceSource[] | undefined,
    workers: Iterable<WorkItem> | undefined,
    previous?: WorkPieceProjection | null,
    leadKey?: string,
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

    const phaseByKey = new Map<string, WorkPieceSource>();
    const piecesByKey = new Map<string, Readonly<{ source: WorkPieceSource; group: PieceGroup }>>();
    const keyByOrigin = new Map<string, string>();
    for (const source of sources) {
        const key = readWorkPieceKey(source.ref);
        if (source.flowGroup) {
            phaseByKey.set(key, source);
            continue;
        }
        const group = resolvePieceGroup(source.classification);
        if (group === null) continue;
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
        let finishedWorkers = 0;
        let firstWorkerStartedAtMs = Infinity;
        for (const workerKey of assigned) {
            const worker = workerByKey.get(workerKey);
            if (!worker) continue;
            const startedAtMs = worker.timelineStartedAtMs;
            if (workerKey !== leadKey && startedAtMs != null && Number.isFinite(startedAtMs)) {
                firstWorkerStartedAtMs = Math.min(firstWorkerStartedAtMs, startedAtMs);
            }
            const workerGroup = resolvePieceGroup(readWorkItemGroupInput(worker));
            (workerGroup === 'working' ? active : others).push(workerKey);
            if (workerGroup === 'done' && worker.settled && !isHeldWorker(worker)) finishedWorkers++;
        }
        const workerKeys = [...active, ...others];
        const workers = workerKeys.map(key => workerByKey.get(key)!);
        // Tracker completion takes precedence. Open issues and PRs follow the workers linked to them.
        const followsWorkers = source.ref.kind === 'source' && group !== 'done' && group !== 'canceled' && workers.length > 0;
        const followsStartedWork = source.classification.state === 'started'
            || (source.classification.state === undefined && group === 'waiting');
        const currentGroup = followsWorkers && finishedWorkers === workers.length ? 'done'
            : followsWorkers || followsStartedWork
                ? resolvePieceGroup({ ...readWorkersFacts(workers, source.takenBySessionKey), ...source.classification }) ?? group
                : group;
        const cause = readWorkersCause(currentGroup, workers, source.ref.kind === 'workflow_item' || origin?.ref.kind === 'workflow_item');
        const sourceUnavailable = source.sourceUnavailable ?? origin?.sourceUnavailable;
        // A whole Run's timestamps and tally cannot describe one invocation inside it.
        const exactRun = source.ref.kind === 'workflow_item' || runWorker === undefined ? undefined : workerByKey.get(runWorker);
        const steps: WorkPieceSteps | undefined = source.taskSteps
            ? { kind: 'task', ...source.taskSteps }
            : exactRun?.workflowStepProgress ? { kind: 'workflow', progress: exactRun.workflowStepProgress } : undefined;
        const runStartedAtMs = exactRun?.timelineStartedAtMs;
        const runEndedAtMs = exactRun?.timelineEndedAtMs;
        const finishedAtMs = exactRun
            ? (currentGroup === 'done' || source.finishedAtMs !== undefined)
                && runStartedAtMs != null && Number.isFinite(runStartedAtMs)
                && runEndedAtMs != null && Number.isFinite(runEndedAtMs) && runEndedAtMs > runStartedAtMs
                ? runEndedAtMs : undefined
            : source.finishedAtMs !== undefined && workerKeys.some(workerKey => workerKey !== leadKey)
                ? source.finishedAtMs : undefined;
        rows.push({
            kind: 'piece', key, ref: source.ref, title: source.title, group: currentGroup, workerKeys,
            ...(cause ? { cause } : {}),
            ...(steps === undefined ? {} : { steps }),
            ...(firstWorkerStartedAtMs === Infinity ? {} : { firstWorkerStartedAtMs }),
            ...(finishedAtMs === undefined ? {} : { finish: { key: exactRun?.key ?? key, atMs: finishedAtMs } }),
            ...(source.assignedKey !== undefined && !assigned.has(source.assignedKey) && workerByKey.has(source.assignedKey)
                ? { assignedKey: source.assignedKey } : {}),
            ...(source.canChoose === undefined ? {} : { canChoose: source.canChoose }),
            ...(source.href === undefined ? {} : { href: source.href }),
            ...(sourceUnavailable === undefined ? {} : { sourceUnavailable }),
            phase: source.phase ?? origin?.phase ?? null, picture: source.picture ?? origin?.picture ?? null,
            ...(source.heldCount === undefined ? {} : { heldCount: source.heldCount }),
            ...(source.pause === undefined ? {} : { pause: source.pause, pauseReason: source.pauseReason, pausedByMe: source.pausedByMe }),
        });
    }
    if (rows.length === 0 && phaseByKey.size === 0) return EMPTY_WORK_PIECE_PROJECTION;

    const rowByKey = new Map(rows.map(row => [row.key, row]));
    const blockerKeys = (source: WorkPieceSource | undefined) => new Set(source?.blockedBy?.map(address => readWorkPieceKey({ ...address, kind: 'task' })));
    const blockersOf = (key: string) => [...blockerKeys(piecesByKey.get(key)?.source)].flatMap(blocker => rowByKey.get(blocker) ?? []);
    const pieces = retainKeyedRows(previous?.pieces, rows.map((row): WorkPiece => {
        const [first, ...more] = row.group === 'waiting' ? blockersOf(row.key).filter(({ group }) => group !== 'done') : [];
        return first === undefined ? row : { ...row, waitsFor: { title: first.title, more: more.length },
            // Done with that one, a piece that waits for others too still can't go on.
            ...(row.cause === undefined && more.length === 0 ? { cause: readWorkPieceWait(first.key, first.title) } : {}) };
    }), pieceKey);
    const dependencyEdges: WorkPieceDependencyEdge[] = [];
    const phaseEdges: WorkPieceDependencyEdge[] = [];
    for (const [to, source] of phaseByKey) {
        for (const from of blockerKeys(source)) {
            if (phaseByKey.has(from) || rowByKey.has(from)) phaseEdges.push({ from, to });
        }
    }
    const piecesByWorkerKey = new Map<string, WorkPiece[]>();
    const counts: Partial<Record<PieceGroup, number>> = {};
    const dependencies: WorkPiece[] = [];
    for (const piece of pieces) {
        counts[piece.group] = (counts[piece.group] ?? 0) + 1;
        for (const workerKey of piece.assignedKey === undefined ? piece.workerKeys : [...piece.workerKeys, piece.assignedKey]) {
            const workerPieces = piecesByWorkerKey.get(workerKey);
            if (workerPieces) workerPieces.push(piece);
            else piecesByWorkerKey.set(workerKey, [piece]);
        }
        for (const from of blockerKeys(piecesByKey.get(piece.key)?.source)) {
            if (rowByKey.has(from)) dependencyEdges.push({ from, to: piece.key });
            else if (phaseByKey.has(from)) phaseEdges.push({ from, to: piece.key });
        }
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
        highestPieceDependencies: retainShallow(previous?.highestPieceDependencies, dependencies),
        pieceDependencyEdges: retainDeep(previous?.pieceDependencyEdges, dependencyEdges),
        ...(phaseByKey.size === 0 ? {} : {
            flowPhases: retainDeep(previous?.flowPhases, [...phaseByKey].map(([key, { title }]) => ({ key, title }))),
            phaseDependencyEdges: retainDeep(previous?.phaseDependencyEdges, phaseEdges),
        }),
    };
}

type WorkPace = Readonly<{ minutes: number; staleAtMs: number }>;

/** Estimate from observed piece finishes, at the whole job's pace so far. */
export function readWorkPace({ pieces, pieceCounts }: Pick<WorkPieceProjection, 'pieces' | 'pieceCounts'>, paused: boolean): WorkPace | undefined {
    if (paused || !pieceCounts.working) return undefined;

    const firstStart = pieces.reduce((earliest, piece) => Math.min(earliest, piece.firstWorkerStartedAtMs ?? Infinity), Infinity);
    if (firstStart === Infinity) return undefined;

    let lastFinish = -Infinity;
    let remaining = 0;
    const finishedPieces = new Set<string>();
    for (const piece of pieces) {
        if (!isFinishedPiece(piece)) remaining++;
        const finish = piece.finish;
        if (!finish || finish.atMs < firstStart) continue;
        finishedPieces.add(finish.key);
        lastFinish = Math.max(lastFinish, finish.atMs);
    }
    if (finishedPieces.size < 2 || lastFinish <= firstStart) return undefined;
    const msPerPiece = (lastFinish - firstStart) / finishedPieces.size;
    const minutes = remaining * msPerPiece / 60_000;
    const step = minutes < 10 ? 1 : minutes <= 60 ? 5 : 30;
    return {
        minutes: Math.max(1, Math.round(minutes / step) * step),
        staleAtMs: Math.floor(lastFinish + 2 * msPerPiece) + 1,
    };
}

export function readWorkMinutesRemaining(pace: WorkPace | undefined, nowMs: number): number | undefined {
    return pace && nowMs < pace.staleAtMs ? pace.minutes : undefined;
}

/** The steps a piece has, where its Task or its Run counts them, and how many of them are behind it. */
export function readPieceSteps({ steps }: WorkPiece): Readonly<{ completed: number; total: number }> | undefined {
    const counted = steps?.kind === 'task' ? steps : steps?.progress;
    if (!counted || counted.total === 0) return undefined;
    const skipped = steps?.kind === 'workflow' ? steps.progress.skipped ?? 0 : 0;
    return { completed: counted.completed + skipped, total: counted.total };
}

/** How full its mark stands while somebody works on it: the steps behind it and half of the one they are at. */
export function readPieceLevel(piece: WorkPiece): number | undefined {
    const steps = piece.group === 'working' ? readPieceSteps(piece) : undefined;
    return steps && Math.min(0.88, Math.max(0.12, (steps.completed + 0.5) / steps.total));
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

export type WorkCauseGroup = Readonly<{
    key: string;
    /** The column its pieces stand in. */
    column: PieceGroup;
    cause: WorkFailureCause;
    pieces: readonly WorkPiece[];
    /** Helpers that appear in the card without a piece. */
    helpers: readonly WorkItem[];
    /** How many open pieces can't go on before these, through any depth. */
    behind: number;
}>;

/** Work stopped by the same cause stands together. A helper asking to sign in can stand by itself. */
export function groupPiecesByCause(
    { pieceDependencyEdges, pieces, sessions, backgroundRuns }: Pick<WorkProjection, 'pieces' | 'pieceDependencyEdges' | 'sessions' | 'backgroundRuns'>,
    shown?: ReadonlySet<string>,
): readonly WorkCauseGroup[] {
    const byCause = new Map<string, Omit<WorkCauseGroup, 'behind' | 'pieces' | 'helpers'> & { pieces: WorkPiece[]; helpers: WorkItem[] }>();
    const represented = new Map<string, string>();
    for (const piece of pieces) {
        if (!piece.cause || shown?.has(piece.key) === false) continue;
        const { cause } = piece;
        const group = byCause.get(cause.key);
        if (group) group.pieces.push(piece);
        else byCause.set(cause.key, { key: cause.key, column: cause.standing ? 'needs_you' : pieceColumn(piece.group), cause, pieces: [piece], helpers: [] });
        if (cause.standing) for (const worker of piece.workerKeys) represented.set(worker, cause.key);
    }
    for (const helper of [...sessions, ...backgroundRuns]) {
        const { cause } = helper;
        if (!cause?.standing || represented.get(helper.key) === cause.key || shown?.has(helper.key) === false) continue;
        const group = byCause.get(cause.key);
        if (group) group.helpers.push(helper);
        else byCause.set(cause.key, { key: cause.key, column: 'needs_you', cause, pieces: [], helpers: [helper] });
    }
    const groups = [...byCause.values()].filter(group => group.cause.standing || group.pieces.length > 1);
    if (groups.length === 0) return [];
    const open = new Set(pieces.flatMap(piece => isFinishedPiece(piece) ? [] : [piece.key]));
    const next = new Map<string, string[]>();
    for (const { from, to } of pieceDependencyEdges) {
        const after = next.get(from);
        if (after) after.push(to);
        else next.set(from, [to]);
    }
    return groups.map((group): WorkCauseGroup => {
        const own = new Set(group.pieces.map(({ key }) => key));
        const reached = new Set([...own].flatMap(key => [...readWorkFlowReach(next, key)]));
        return { ...group, behind: [...reached].filter(key => open.has(key) && !own.has(key)).length };
    }).sort((a, b) => b.pieces.length + b.behind - a.pieces.length - a.behind);
}

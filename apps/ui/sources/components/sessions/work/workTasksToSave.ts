import { resolvePieceGroup, type PieceGroup } from '@happier-dev/plugin-ui/presentation';
import type { InternalTaskListOutput, InternalTaskPlanCreateInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { ExecutionRunIntent } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { classifyWorkerUpdateEventV1, projectWorkerTaskReturnV1, type WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import { savedWorkRunNameV1 } from '@happier-dev/protocol/todos/todoPlanSaveV1';
import type { Message } from '@happier-dev/session-core/messages';

import { readUnreadableRunAnswer } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import type { LatestWorkerUpdates } from '@/sync/store/latestWorkerUpdates';

import { isWorkerResultFailure, readWorkerResult } from './readWorkerResult';
import { projectSessionWorkTaskPiece } from './sessionWorkTaskItems';
import { readWorkItemGroupInput } from './workBoardProjection';
import { isOnWorkPiece, projectWorkPieces, type WorkPiece } from './workPieces';
import { readWorkSessionKey, type WorkItem, type WorkProjection } from './workProjection';

type PlanTask = ReturnType<typeof InternalTaskPlanCreateInputSchema.parse>['plan']['tasks'][number];
type Work = NonNullable<PlanTask['work']>;
type Attempt = Work['attempt'];

export type WorkTaskSavePart = Readonly<{
    key: string; workerKey?: string; title: string; group: PieceGroup;
    about?: PlanTask['about']; blockedBy?: PlanTask['blockedBy']; work?: Work; endedAttempt?: Attempt;
}>;
export type WorkTaskSaveRun = Readonly<{ runId: string; succeeded: boolean }>;
export type WorkTasksToSave = Readonly<{ sourceId: string | null; parts: readonly WorkTaskSavePart[] }>;

export type WorkTasksToSaveInput = Readonly<{
    sessionId: string;
    projection: WorkProjection;
    latestWorkerUpdates?: LatestWorkerUpdates;
    readMessage?: (id: string) => Message | undefined;
    /** Use the activity owner's Run intent. Undefined means the Run's intent has yet to load. */
    readRunIntent: (item: WorkItem) => ExecutionRunIntent | undefined;
}>;

function readAttempt(item: WorkItem, lead: string, piece: WorkPiece | undefined): Attempt | undefined {
    const { open } = item;
    if (open.kind === 'session') return { sessionId: open.sessionId };
    if (open.kind === 'agent_activity') {
        if (item.kind === 'agent') return { sessionId: lead };
        if (open.runId) return { sessionId: lead, runId: open.runId };
    }
    if (open.kind === 'workflow_run' && piece?.ref.kind === 'assignment'
        && 'runId' in piece.ref && piece.ref.runId === open.runId) return { sessionId: lead, runId: open.runId };
}

function readUpdate(input: WorkTasksToSaveInput, item: WorkItem, attempt: Attempt): WorkerUpdateV1 | undefined {
    // A native in-session helper has its lead's address but has no Session worker-update identity.
    if (item.kind === 'agent') return undefined;
    const kind = item.kind === 'session' ? 'session' : item.kind === 'workflow_run' ? 'workflow_run' : 'execution_run';
    const workerId = attempt.runId ?? attempt.sessionId;
    const messageId = input.latestWorkerUpdates?.[kind]?.[workerId]?.messageId;
    const message = messageId ? input.readMessage?.(messageId) : undefined;
    const update = message?.kind === 'agent-event' && message.event.type === 'worker-update' ? message.event.update : undefined;
    // "Has been quiet for a while" is no report of what the helper did.
    return update?.wake === 'quiet' ? undefined : update;
}

function* workItems(projection: WorkProjection) {
    yield* projection.sessions;
    yield* projection.backgroundRuns;
    yield* projection.agents;
    yield* projection.workflows;
}

function* readShownManagedRuns(projection: WorkProjection) {
    for (const item of projection.workflows) {
        if (item.managedWorkflowState !== undefined && item.open.kind === 'workflow_run') yield { item, runId: item.open.runId };
    }
}

function* readOwnManagedRuns({ projection, sessionId }: Pick<WorkTasksToSaveInput, 'projection' | 'sessionId'>) {
    for (const run of readShownManagedRuns(projection)) {
        if (run.item.workflowOriginSessionId === sessionId) yield run;
    }
}

export function readWorkTaskSaveRuns(input: Pick<WorkTasksToSaveInput, 'projection' | 'sessionId'>): readonly WorkTaskSaveRun[] {
    return Array.from(readOwnManagedRuns(input), ({ item, runId }) => ({
        runId, succeeded: item.managedWorkflowState === 'succeeded',
    }));
}

function* readCandidates(input: WorkTasksToSaveInput, includeRepresented = false) {
    const { projection, sessionId } = input;
    const leadKey = readWorkSessionKey(sessionId);
    const managedRunIds = new Set(Array.from(readShownManagedRuns(projection), ({ runId }) => runId));
    for (const item of workItems(projection)) {
        // Step Sessions belong to the Work Run, even when that Run cannot be saved here.
        if (item.managedWorkflowState !== undefined || (item.workflowStepRunId && managedRunIds.has(item.workflowStepRunId))) continue;
        if (item.kind === 'session' ? item.managerSessionId !== sessionId : item.timelineStarterKey !== leadKey) continue;
        const runIntent = item.kind === 'background_run' ? input.readRunIntent(item) : undefined;
        if (item.kind === 'background_run' && (runIntent === undefined || runIntent === 'side_question')) continue;
        const isRepresented = isOnWorkPiece(projection, item.key, 'task');
        if (isRepresented && !includeRepresented) continue;
        const represented = projection.piecesByWorkerKey.get(item.key)?.filter(piece => piece.assignedKey !== item.key);
        // A single, exact piece can supply the title. The key is always the worker's own address: the writer
        // makes one Task per worker from it, on every device.
        const piece = represented?.length === 1 && represented[0]?.workerKeys.length === 1 ? represented[0] : undefined;
        const attempt = readAttempt(item, sessionId, piece);
        if (!attempt) continue;
        const title = piece?.sourceUnavailable ? item.title : piece?.title || item.title;
        const groupInput = readWorkItemGroupInput(item);
        const { questionWaiting, running, state, lastAttempt } = groupInput;
        const working = (questionWaiting === true && lastAttempt === undefined) || running === true || item.status.bucket === 'working';
        const update = working ? undefined : readUpdate(input, item, attempt);
        const event = update && classifyWorkerUpdateEventV1(update);
        const failed = lastAttempt !== undefined || event === 'failed_or_stopped';
        const returned = state === 'completed' || state === 'ready_for_review' || event === 'finished';
        if (working || failed || returned || isRepresented) yield { item, title, attempt, working, failed, returned, update, groupInput, runIntent,
            about: piece?.ref.kind === 'source' ? piece.ref.entryRef : undefined };
    }
}

/** The closed menu asks only for as many candidates as its words need, from existing Work facts. */
export function hasWorkTasksToSave(input: Pick<WorkTasksToSaveInput, 'sessionId' | 'projection' | 'readRunIntent'>, atLeast = 1): boolean {
    let found = 0;
    for (const { item } of readOwnManagedRuns(input)) {
        if (atLeast === 1) return true;
        const progress = item.workflowStepProgress;
        if (progress === undefined) continue;
        found += progress.total - (progress.skipped ?? 0);
        if (found >= atLeast) return true;
    }
    const candidates = readCandidates(input);
    for (; found < atLeast; found += 1) if (candidates.next().done) return false;
    return true;
}

/** Read the open sheet's existing sources by exact worker identity. No subscription or Task request here. */
export function projectWorkTasksToSave(input: WorkTasksToSaveInput, includeRepresented = false): WorkTasksToSave {
    const candidates: { part: WorkTaskSavePart; started: number }[] = [];
    for (const { item, title, attempt, working, failed, returned, update, groupInput, runIntent, about } of readCandidates(input, includeRepresented)) {
        const key = attempt.runId ? savedWorkRunNameV1(attempt.runId) : item.key;
        let work: Work | undefined;
        let endedAttempt: Attempt | undefined;
        if (working) {
            work = { state: 'working', attempt };
        } else if (failed || returned) {
            const unreadableAnswer = update?.workerKind === 'execution_run'
                ? readUnreadableRunAnswer(update.executionRunOutcome?.error) : null;
            const text = update && !isWorkerResultFailure(update, unreadableAnswer)
                ? runIntent === 'delegate' ? update.result : readWorkerResult(update).text
                : undefined;
            const answer = projectWorkerTaskReturnV1({ result: text, deliverables: update?.deliverables });
            if (!failed || answer.report || answer.results) {
                work = { state: 'returned', attempt, ...answer };
            } else {
                endedAttempt = attempt;
            }
        }
        const group = work?.state === 'working' ? (resolvePieceGroup(groupInput) ?? 'working')
            : work?.state === 'returned' ? 'ready_for_review' : endedAttempt ? 'waiting' : 'can_start';
        candidates.push({ part: { key, workerKey: item.key, title, group, ...(about ? { about } : {}), ...(work ? { work } : {}),
            ...(endedAttempt ? { endedAttempt } : {}) }, started: item.timelineStartedAtMs ?? Infinity });
    }
    candidates.sort((a, b) => a.started - b.started || (a.part.key < b.part.key ? -1 : a.part.key > b.part.key ? 1 : 0));
    const parts = candidates.map(({ part }) => part);
    return { sourceId: parts[0]?.key ?? null, parts };
}

/** Match the pressed helpers to Tasks in the bound Home using the same join as Work. */
export function readWorkTasksAlreadyRepresented(
    sessionId: string,
    projection: WorkProjection,
    parts: readonly WorkTaskSavePart[],
    list: Extract<InternalTaskListOutput, { status: 'ok' }>,
): ReadonlyMap<string, TaskResourceAddressV1> {
    const { accountId } = list.scope;
    const pieces = list.todos.map(task => projectSessionWorkTaskPiece({
        address: { taskId: task.id, ownerAccountId: task.ownerAccountId ?? accountId },
        title: task.title, state: task.state, readiness: task.readiness,
        claim: task.attemptBinding, returnedBy: task.lastReturned?.by ?? task.runLink,
        assigneeSessionId: task.assignee?.kind === 'session' ? task.assignee.sessionId : undefined,
    }, sessionId, accountId));
    const current = projectWorkPieces(pieces, workItems(projection));
    const represented = new Map<string, TaskResourceAddressV1>();
    for (const { key, workerKey } of parts) {
        if (workerKey === undefined) continue;
        const piece = current.piecesByWorkerKey.get(workerKey)?.find(({ ref, assignedKey }) => ref.kind === 'task' && assignedKey !== workerKey);
        if (piece?.ref.kind === 'task') {
            const { ownerAccountId, taskId } = piece.ref;
            represented.set(key, { ownerAccountId, taskId });
        }
    }
    return represented;
}

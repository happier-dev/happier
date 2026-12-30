import * as React from 'react';
import { isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { InternalTaskMutationOutputSchema, InternalTaskReadOutputSchema, type InternalTaskScope } from '@happier-dev/protocol/actions/internalTaskActions';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import type { SessionTranscriptActions } from '@/components/sessions/transcript/source/types';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { PlanOutputChecksV1Schema, PlanOutputTasksV1Schema, type PlanOutputCheckV1, type PlanOutputTaskV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

import { knownTools } from '@/components/tools/catalog';
import { log } from '@/log';
import { Modal } from '@/modal';
import { requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { resolveServerIdForSessionIdFromLocalCache } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';
import { t } from '@/text';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { planTasksHoldStart } from './planTaskSaveState';
import { usePlanStart } from './usePlanStart';
import { usePlanTaskSave } from './usePlanTaskSave';

export type ExitPlanInput = Readonly<{ plan: string | null; tasks: PlanOutputTaskV1[] | null; invalidTasks: boolean; checks: readonly PlanOutputCheckV1[]; watchOut: readonly string[] }>;

/** What an Agent's plan request carries: its text when it sent one, and the Tasks it proposes. */
export function readExitPlanInput(input: unknown): ExitPlanInput {
    const parsed = knownTools.ExitPlanMode.input.safeParse(input);
    const plan = parsed.success ? parsed.data.plan : null;
    const tasks = typeof input === 'object' && input !== null && Object.hasOwn(input, 'tasks')
        ? PlanOutputTasksV1Schema.safeParse(parsed.success ? parsed.data.tasks : undefined)
        : null;
    const checks = PlanOutputChecksV1Schema.safeParse(parsed.success ? parsed.data.checks : undefined);
    const { watchOut } = readRecord(input);
    return {
        checks: checks.data ?? [],
        watchOut: Array.isArray(watchOut) && watchOut.every(line => typeof line === 'string') ? watchOut : [],
        plan: typeof plan === 'string' && plan.trim().length > 0 ? plan : null,
        tasks: tasks?.success && tasks.data.length > 0 ? tasks.data : null,
        invalidTasks: tasks?.success === false,
    };
}

const NO_TASKS: readonly PlanOutputTaskV1[] = [];

type SendAnswer = () => Promise<'waiting' | void>;
export type NativePlanRequest = Readonly<{ id: string; turnId?: string; createdAt?: number | null }>;

export type ExitPlanApproval = Readonly<{
    start: (send: SendAnswer) => Promise<boolean>;
    /** Saving the Tasks the plan proposes. Absent when it proposes none. */
    taskSave: ReturnType<typeof usePlanTaskSave> | null;
    taskCount: number;
    startHeld: boolean;
    decline: (send: SendAnswer) => Promise<boolean>;
    state: ReturnType<typeof usePlanStart>['state'];
    currentRequestId: string | null;
    offerKey: string;
    occurrence: NativePlanRequest;
}>;

type BoundTaskVersion = Readonly<{ taskId: string; scope: InternalTaskScope; expectedVersion: number }>;
type TaskExecution = Pick<ReturnType<typeof useMountedActionExecution>, 'executeValue' | 'executeCaptured' | 'binding'>;

/** Why the plan's Tasks weren't taken, in the words the card shows. Nothing was started. */
function taskFailure(code: string) {
    const words = code === 'task_claimed' ? t('session.planOutput.taskTaken')
        : code === 'task_version_conflict' || code === 'task_claim_lost' ? t('session.planOutput.saveConflict')
        : t('session.planOutput.tasksUnavailable');
    return Object.assign(new Error(words), { code });
}

async function readTask(executeValue: TaskExecution['executeValue'], taskId: string) {
    const reply = InternalTaskReadOutputSchema.parse(await executeValue('tasks.internal.read', { taskId }));
    if (reply.status === 'applied') return reply;
    throw taskFailure('reason' in reply ? reply.reason : 'task_read_unavailable');
}

async function releasePlanTakes(execution: TaskExecution, takes: readonly BoundTaskVersion[], sessionId: string) {
    if (!execution.binding) return;
    const binding = execution.binding;
    for (const take of takes) {
        try {
            const result = await execution.executeCaptured(binding, 'tasks.internal.transition', {
                ...take, state: 'unstarted', claim: { kind: 'release', attemptBinding: { sessionId } },
            }, { confirmed: true, retainEffectResult: true });
            requireActionSuccess(result);
            const reply = InternalTaskMutationOutputSchema.parse(result.result);
            if (reply.status !== 'applied') throw taskFailure('reason' in reply ? reply.reason : 'unavailable');
        } catch (error) {
            log.log(`[ExitPlanApproval] Task release failed: ${readActionErrorCodeV1(error) ?? 'unknown'}`);
        }
    }
}

async function approvalCanReleaseTakes(
    error: unknown,
    readRequestOutcome: SessionTranscriptActions['readRequestOutcome'],
    request: NativePlanRequest,
): Promise<boolean> {
    const code = readActionErrorCodeV1(error);
    const { decision, answered } = readRecord(readRecord(error).details);
    if (answered === true || isActionOutcomeUnknownErrorCodeV1(code) || code === 'approval_request_created'
        || code === 'session_interaction_response_invalid') return false;
    if (code !== 'permission_request_not_found') return true;

    // The Session may report that a different response already settled this same request.
    if (typeof decision === 'string') return decision === 'denied' || decision === 'abort';
    if (!readRequestOutcome) return true;
    try {
        // A bare conflict can also mean another response is applying. Either observed state keeps its Takes.
        await readRequestOutcome(request.id, { turnId: request.turnId, requestCreatedAt: request.createdAt });
        return false;
    } catch (readError) {
        return readActionErrorCodeV1(readError) === 'permission_request_not_found'
            || (readError instanceof SessionSnapshotReadError && readError.httpStatus === 404);
    }
}

export function useExitPlanApproval(
    request: NativePlanRequest,
    { tasks, invalidTasks }: Pick<ExitPlanInput, 'tasks' | 'invalidTasks'>,
): ExitPlanApproval {
    const source = useSessionTranscriptSource();
    const presented = useLayoutPresentationActive();
    const taskExecution = useMountedActionExecution(tasks ? source.serverId ?? resolveServerIdForSessionIdFromLocalCache(source.sessionId) : null);
    const answered = source.useAgentStateSelection(agentState => agentState?.requests?.[request.id] === undefined);
    const taskSave = usePlanTaskSave({
        sessionId: source.sessionId, serverId: source.serverId, source: { kind: 'native_exit_plan', id: request.id },
        tasks: tasks ?? NO_TASKS, visible: source.kind === 'app' && presented && tasks !== null, answered,
    });
    const offerKey = pendingRequestOccurrenceKey({
        sessionId: source.sessionId, serverId: source.serverId, requestId: request.id,
        turnId: request.turnId, requestCreatedAt: request.createdAt,
    });
    const { start, state } = usePlanStart(offerKey);
    const currentRequestId = source.useAgentStateSelection(agentState => {
        if (state.status !== 'overtaken') return null;
        let newest: { id: string; createdAt: number } | null = null;
        for (const [id, open] of Object.entries(agentState?.requests ?? {})) {
            if (id === request.id || normalizeToolNameForView(open.tool) !== 'ExitPlanMode') continue;
            const createdAt = open.createdAt ?? 0;
            if (newest === null || createdAt > newest.createdAt) newest = { id, createdAt };
        }
        return newest?.id ?? null;
    });
    const rejectInvalidTasks = () => {
        Modal.alert(t('tools.names.todoList'), t('errors.invalidFormat'));
        return false;
    };
    const answer = (send: SendAnswer, approving: boolean) => start(async () => {
        const takes: BoundTaskVersion[] = [];
        if (approving && tasks) {
            const saved = await taskSave.save();
            if (!saved) return 'not_released';
            const { executeValue } = taskExecution;
            const rows = taskSave.inOwnSession ? await Promise.all(saved.tasks.map(({ taskId }) => readTask(executeValue, taskId))) : [];
            // Rejoin or refuse an existing claim before writing any new claims on this press.
            const claimed = rows.filter(({ todo }) => todo.readiness?.ready === false && todo.readiness.reason === 'task_claimed');
            const ready = rows.filter(({ todo }) => todo.readiness?.ready === true);
            for (const { todo, scope } of [...claimed, ...ready]) {
                if (todo.version === undefined) throw taskFailure('task_version_unavailable');
                const taskId = todo.id;
                const takeKey = JSON.stringify(['native_exit_plan', source.sessionId, request.id, taskId]);
                const reply = await executeValue('tasks.internal.transition', {
                    taskId, scope, expectedVersion: todo.version, state: 'started',
                    claim: { kind: 'take', attemptBinding: { sessionId: source.sessionId }, takeKey },
                }, { confirmed: true, retainEffectResult: true }).then(
                    value => {
                        const parsed = InternalTaskMutationOutputSchema.safeParse(value);
                        return parsed.success ? parsed.data : null;
                    }, error => {
                        if (isActionOutcomeUnknownErrorCodeV1(readActionErrorCodeV1(error))) return null;
                        throw error;
                    });
                if (reply?.status === 'applied' && reply.todo.version !== undefined) {
                    takes.push({ taskId, scope: reply.scope, expectedVersion: reply.todo.version });
                    continue;
                }
                if (!reply || reply.status === 'uncertain' || reply.status === 'applied') {
                    taskSave.markTakeUnconfirmed(() => readTask(executeValue, taskId).then(() => true, () => false));
                    return 'not_released';
                }
                throw taskFailure('reason' in reply ? reply.reason : 'task_take_unavailable');
            }
        }
        try {
            const outcome = await send();
            return outcome === 'waiting' ? 'queued_native_answer' : approving ? 'native_answer' : 'revision_requested';
        } catch (error) {
            if (takes.length > 0 && await approvalCanReleaseTakes(error, source.actions?.readRequestOutcome, request)) {
                await releasePlanTakes(taskExecution, takes, source.sessionId);
            }
            if (readActionErrorCodeV1(error) !== 'permission_request_not_found') throw error;
            return 'overtaken';
        }
    });
    return {
        start: async send => invalidTasks ? rejectInvalidTasks() : answer(send, true),
        taskSave: tasks ? taskSave : null,
        taskCount: tasks?.length ?? 0,
        startHeld: tasks !== null && planTasksHoldStart(taskSave.state),
        decline: send => answer(send, false),
        state,
        currentRequestId,
        offerKey,
        occurrence: request,
    };
}

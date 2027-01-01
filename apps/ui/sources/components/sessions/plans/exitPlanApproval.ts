import * as React from 'react';
import type { PlanStepAssignments } from './planStepAssignments';
import { isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { pendingRequestOccurrenceFacts, pendingRequestOccurrenceKey, type SessionPendingRequest } from '@happier-dev/session-core/pending';
import { buildReducerStoredPermissionFromCompletedRequest } from '@happier-dev/session-core/reducer';
import type { ToolCall } from '@happier-dev/session-core/messages';
import type { AgentState } from '@happier-dev/session-core/state';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import type { SessionTranscriptActions } from '@/components/sessions/transcript/source/types';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import {
    PlanOutputChecksV1Schema, PlanOutputMilestonesV1Schema, PlanOutputTasksV1Schema, validPlanMilestoneReferences,
    type PlanOutputCheckV1, type PlanOutputMilestoneV1, type PlanOutputTaskV1,
} from '@happier-dev/protocol/messages/structured/planOutputV1';

import { knownTools } from '@/components/tools/catalog';
import { SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { t } from '@/text';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { nativePlanTaskSource } from './planChangeRoute';
import { planTasksHoldStart } from './planTaskSaveState';
import { useNativePlanTaskLinks } from './useNativePlanTaskLinks';
import type { PlanSavedJob } from './planCardModel';
import { useOfferedPlanJob } from './useOfferedPlanJob';
import { usePlanStart } from './usePlanStart';
import { usePlanTaskSave } from './usePlanTaskSave';

export type ExitPlanInput = Readonly<{ plan: string | null; tasks: PlanOutputTaskV1[] | null; milestones?: PlanOutputMilestoneV1[]; checks: readonly PlanOutputCheckV1[]; watchOut: readonly string[] }>;

/** What an Agent's plan request carries: its text when it sent one, and the Tasks it proposes with their phases. Tasks that can't be read never hold up the plan. */
export function readExitPlanInput(input: unknown): ExitPlanInput {
    const parsed = knownTools.ExitPlanMode.input.safeParse(input);
    const plan = parsed.success ? parsed.data.plan : null;
    const tasks = PlanOutputTasksV1Schema.safeParse(parsed.success ? parsed.data.tasks : undefined);
    const checks = PlanOutputChecksV1Schema.safeParse(parsed.success ? parsed.data.checks : undefined);
    const { watchOut, milestones } = readRecord(input);
    const proposed = tasks.success && tasks.data.length > 0 ? tasks.data : null;
    const phases = PlanOutputMilestonesV1Schema.safeParse(milestones).data;
    // A Task that names a phase the plan doesn't have stands in the job itself; the plan stays usable.
    const inPhases = proposed !== null && validPlanMilestoneReferences({ tasks: proposed, milestones: phases });
    return {
        checks: checks.data ?? [],
        watchOut: Array.isArray(watchOut) && watchOut.every(line => typeof line === 'string') ? watchOut : [],
        plan: typeof plan === 'string' && plan.trim().length > 0 ? plan : null,
        tasks: inPhases ? proposed : proposed?.map(({ milestoneId: _unknown, ...task }) => task) ?? null,
        ...(inPhases && phases?.length ? { milestones: phases } : {}),
    };
}

const NO_TASKS: readonly PlanOutputTaskV1[] = [];

type SendAnswer = () => Promise<'waiting' | void>;
export type NativePlanRequest = Readonly<{ id: string; turnId?: string; createdAt?: number | null; requestCreatedAt?: number | null; createdAtIsTranscriptOnly?: true; revisesPlanRequestId?: string }>;

export type ExitPlanApproval = Readonly<{
    start: (send: SendAnswer, pressedTasks?: readonly PlanOutputTaskV1[], assignments?: PlanStepAssignments) => Promise<boolean>;
    /** Saving the Tasks the plan proposes. Absent when it proposes none. */
    taskSave: ReturnType<typeof usePlanTaskSave> | null;
    /** The job those Tasks were saved as, once the chat has read it. */
    savedJob?: PlanSavedJob;
    taskTitles: readonly string[];
    startHeld: boolean;
    taskStartApproved: boolean;
    retryTaskLinks?: ReturnType<typeof useNativePlanTaskLinks>['retry'];
    decline: (send: SendAnswer) => Promise<boolean>;
    state: ReturnType<typeof usePlanStart>['state'];
    currentRequestId: string | null;
    offerKey: string;
    occurrence: NativePlanRequest;
    activeRequest: SessionPendingRequest | null;
    offerGone: boolean;
    completion: Pick<NonNullable<ToolCall['permission']>, 'status' | 'decisionActor'> | null;
}>;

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
        const requestCreatedAt = pendingRequestOccurrenceFacts(request).requestCreatedAt;
        await readRequestOutcome(request.id, {
            turnId: request.turnId,
            ...(requestCreatedAt === undefined ? {} : { requestCreatedAt }),
        });
        return false;
    } catch (readError) {
        return readActionErrorCodeV1(readError) === 'permission_request_not_found'
            || (readError instanceof SessionSnapshotReadError && readError.httpStatus === 404);
    }
}

export function useExitPlanApproval(
    request: NativePlanRequest,
    { plan, tasks, milestones, checks, watchOut }: ExitPlanInput,
    activeRequest: SessionPendingRequest | null,
    presentedAnswer: Partial<Pick<NonNullable<ToolCall['permission']>, 'status' | 'decisionActor'>>,
    storedAnswer: NonNullable<AgentState['completedRequests']>[string] | null,
    previouslyPending: boolean,
): ExitPlanApproval {
    const source = useSessionTranscriptSource();
    const presented = useLayoutPresentationActive();
    const answered = activeRequest === null;
    const taskSave = usePlanTaskSave({
        sessionId: source.sessionId, serverId: source.serverId, source: nativePlanTaskSource(request),
        tasks: tasks ?? NO_TASKS, milestones, changePlanId: request.id, visible: source.kind === 'app' && presented && tasks !== null, answered,
    });
    const savedJob = useOfferedPlanJob(source.sessionId, taskSave);
    const occurrence = {
        sessionId: source.sessionId, serverId: source.serverId, requestId: request.id,
        turnId: request.turnId, ...pendingRequestOccurrenceFacts(request),
    };
    const offerKey = pendingRequestOccurrenceKey(occurrence);
    const taskTitles = React.useMemo(() => (tasks ?? NO_TASKS).map(task => task.title), [tasks]);
    const presentedStatus = presentedAnswer.status;
    const status = presentedStatus && presentedStatus !== 'pending' ? presentedStatus : storedAnswer?.status;
    const completion = status ? { status,
        decisionActor: presentedAnswer.decisionActor ?? (storedAnswer && buildReducerStoredPermissionFromCompletedRequest(storedAnswer).decisionActor) ?? undefined } : null;
    const settledOccurrence = presentedStatus && presentedStatus !== 'pending' ? occurrence
        : { sessionId: source.sessionId, serverId: source.serverId, requestId: request.id, ...pendingRequestOccurrenceFacts(storedAnswer) };
    const taskLinks = useNativePlanTaskLinks(taskSave.account, occurrence,
        completion ? { status: completion.status, occurrence: settledOccurrence } : null);
    const { start, state } = usePlanStart(offerKey);
    const offerGone = previouslyPending && activeRequest === null && completion === null && state.status === 'waiting';
    const pending = React.useRef(activeRequest);
    React.useLayoutEffect(() => {
        pending.current = activeRequest;
        return () => { pending.current = null; };
    }, [activeRequest]);
    const answer = (send: SendAnswer, approving: boolean, pressedTasks?: readonly PlanOutputTaskV1[], assignments?: PlanStepAssignments) => start(async () => {
        if (activeRequest === null || pending.current !== activeRequest) return 'not_released';
        const prepared = approving && tasks ? await taskSave.prepareStart(undefined, pressedTasks, assignments, 'native') : null;
        if (approving && tasks && !prepared) return 'not_released';
        let outcome: Awaited<ReturnType<SendAnswer>>;
        try {
            outcome = await send();
        } catch (error) {
            if (prepared?.release && await approvalCanReleaseTakes(error, source.actions?.readRequestOutcome, request)) {
                await prepared.release();
            }
            if (readActionErrorCodeV1(error) !== 'permission_request_not_found') throw error;
            return readRecord(readRecord(error).details).decision === 'approved' ? 'native_answer' : 'overtaken';
        }
        if (prepared && (prepared.forAgent || prepared.included)) {
            taskLinks.deliver({
                plan: { summary: plan ?? '', milestones, checks: [...checks], risks: [...watchOut],
                    tasks: prepared.included ? [...(pressedTasks ?? tasks ?? NO_TASKS)] : undefined },
                saved: prepared.forAgent,
                included: prepared.included,
            }, prepared.account, outcome === 'waiting');
        }
        return outcome === 'waiting' ? 'queued_native_answer' : approving ? 'native_answer' : 'revision_requested';
    });
    return {
        start: (send, pressedTasks, assignments) => answer(send, true, pressedTasks, assignments),
        taskSave: tasks ? taskSave : null,
        savedJob,
        taskTitles,
        taskStartApproved: Boolean(tasks && (state.status === 'started' || taskLinks.approved)),
        retryTaskLinks: taskLinks.retry,
        startHeld: tasks !== null && planTasksHoldStart(taskSave.state),
        decline: send => answer(send, false),
        state,
        currentRequestId: null,
        offerKey,
        occurrence: request,
        activeRequest,
        offerGone,
        completion,
    };
}

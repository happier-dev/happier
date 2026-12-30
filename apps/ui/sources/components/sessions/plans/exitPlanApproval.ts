import * as React from 'react';
import { isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import type { SessionTranscriptActions } from '@/components/sessions/transcript/source/types';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import {
    PlanOutputChecksV1Schema, PlanOutputMilestonesV1Schema, PlanOutputTasksV1Schema, validPlanMilestoneReferences,
    type PlanOutputCheckV1, type PlanOutputMilestoneV1, type PlanOutputTaskV1,
} from '@happier-dev/protocol/messages/structured/planOutputV1';

import { knownTools } from '@/components/tools/catalog';
import { Modal } from '@/modal';
import { SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { t } from '@/text';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { nativePlanTaskSource } from './planChangeRoute';
import { planTasksHoldStart } from './planTaskSaveState';
import { useNativePlanTaskLinks } from './useNativePlanTaskLinks';
import { usePlanStart } from './usePlanStart';
import { usePlanTaskSave } from './usePlanTaskSave';

export type ExitPlanInput = Readonly<{ plan: string | null; tasks: PlanOutputTaskV1[] | null; milestones?: PlanOutputMilestoneV1[]; invalidTasks: boolean; checks: readonly PlanOutputCheckV1[]; watchOut: readonly string[] }>;

/** What an Agent's plan request carries: its text when it sent one, and the Tasks it proposes with their phases. */
export function readExitPlanInput(input: unknown): ExitPlanInput {
    const parsed = knownTools.ExitPlanMode.input.safeParse(input);
    const plan = parsed.success ? parsed.data.plan : null;
    const tasks = typeof input === 'object' && input !== null && Object.hasOwn(input, 'tasks')
        ? PlanOutputTasksV1Schema.safeParse(parsed.success ? parsed.data.tasks : undefined)
        : null;
    const checks = PlanOutputChecksV1Schema.safeParse(parsed.success ? parsed.data.checks : undefined);
    const { watchOut, milestones } = readRecord(input);
    const proposed = tasks?.success && tasks.data.length > 0 ? tasks.data : null;
    const phases = PlanOutputMilestonesV1Schema.safeParse(milestones).data;
    // A Task that names a phase the plan doesn't have stands in the job itself; the plan stays usable.
    const inPhases = proposed !== null && validPlanMilestoneReferences({ tasks: proposed, milestones: phases });
    return {
        checks: checks.data ?? [],
        watchOut: Array.isArray(watchOut) && watchOut.every(line => typeof line === 'string') ? watchOut : [],
        plan: typeof plan === 'string' && plan.trim().length > 0 ? plan : null,
        tasks: inPhases ? proposed : proposed?.map(({ milestoneId: _unknown, ...task }) => task) ?? null,
        ...(inPhases && phases?.length ? { milestones: phases } : {}),
        invalidTasks: tasks?.success === false,
    };
}

const NO_TASKS: readonly PlanOutputTaskV1[] = [];

type SendAnswer = () => Promise<'waiting' | void>;
export type NativePlanRequest = Readonly<{ id: string; turnId?: string; createdAt?: number | null; revisesPlanRequestId?: string }>;

export type ExitPlanApproval = Readonly<{
    start: (send: SendAnswer) => Promise<boolean>;
    /** Saving the Tasks the plan proposes. Absent when it proposes none. */
    taskSave: ReturnType<typeof usePlanTaskSave> | null;
    taskTitles: readonly string[];
    startHeld: boolean;
    taskStartApproved: boolean;
    retryTaskLinks?: () => void;
    decline: (send: SendAnswer) => Promise<boolean>;
    state: ReturnType<typeof usePlanStart>['state'];
    currentRequestId: string | null;
    offerKey: string;
    occurrence: NativePlanRequest;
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
        await readRequestOutcome(request.id, { turnId: request.turnId, requestCreatedAt: request.createdAt });
        return false;
    } catch (readError) {
        return readActionErrorCodeV1(readError) === 'permission_request_not_found'
            || (readError instanceof SessionSnapshotReadError && readError.httpStatus === 404);
    }
}

export function useExitPlanApproval(
    request: NativePlanRequest,
    { plan, tasks, milestones, checks, watchOut, invalidTasks }: ExitPlanInput,
): ExitPlanApproval {
    const source = useSessionTranscriptSource();
    const presented = useLayoutPresentationActive();
    const answered = source.useAgentStateSelection(agentState => agentState?.requests?.[request.id] === undefined);
    const taskSave = usePlanTaskSave({
        sessionId: source.sessionId, serverId: source.serverId, source: nativePlanTaskSource(request),
        tasks: tasks ?? NO_TASKS, milestones, visible: source.kind === 'app' && presented && tasks !== null, answered,
    });
    const occurrence = {
        sessionId: source.sessionId, serverId: source.serverId, requestId: request.id,
        turnId: request.turnId, requestCreatedAt: request.createdAt,
    };
    const offerKey = pendingRequestOccurrenceKey(occurrence);
    const taskTitles = React.useMemo(() => (tasks ?? NO_TASKS).map(task => task.title), [tasks]);
    const taskLinks = useNativePlanTaskLinks(taskSave.account, occurrence);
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
        const prepared = approving && tasks ? await taskSave.prepareStart() : null;
        if (approving && tasks && !prepared) return 'not_released';
        let outcome: Awaited<ReturnType<SendAnswer>>;
        try {
            outcome = await send();
        } catch (error) {
            if (prepared?.release && await approvalCanReleaseTakes(error, source.actions?.readRequestOutcome, request)) {
                await prepared.release();
            }
            if (readActionErrorCodeV1(error) !== 'permission_request_not_found') throw error;
            return 'overtaken';
        }
        if (prepared?.forAgent) {
            taskLinks.deliver({ summary: plan ?? '', milestones, checks: [...checks], risks: [...watchOut] }, prepared.forAgent, prepared.account, outcome === 'waiting');
        }
        return outcome === 'waiting' ? 'queued_native_answer' : approving ? 'native_answer' : 'revision_requested';
    });
    return {
        start: async send => invalidTasks ? rejectInvalidTasks() : answer(send, true),
        taskSave: tasks ? taskSave : null,
        taskTitles,
        taskStartApproved: Boolean(tasks && (state.status === 'started' || taskLinks.approved)),
        retryTaskLinks: taskLinks.retry,
        startHeld: tasks !== null && planTasksHoldStart(taskSave.state),
        decline: send => answer(send, false),
        state,
        currentRequestId,
        offerKey,
        occurrence: request,
    };
}

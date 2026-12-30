import * as React from 'react';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { PlanOutputChecksV1Schema, PlanOutputTasksV1Schema, type PlanOutputCheckV1, type PlanOutputTaskV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

import { knownTools } from '@/components/tools/catalog';
import { Modal } from '@/modal';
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

/** Whether a refusal carries the person's changed plan, which goes to the Agent as the plan's own fields. */
export function isChangedPlan(feedback: string): boolean {
    try {
        return readExitPlanInput(JSON.parse(feedback)).plan !== null;
    } catch {
        return false;
    }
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

export function useExitPlanApproval(
    request: NativePlanRequest,
    { tasks, invalidTasks }: Pick<ExitPlanInput, 'tasks' | 'invalidTasks'>,
): ExitPlanApproval {
    const source = useSessionTranscriptSource();
    const presented = useLayoutPresentationActive();
    const taskSave = usePlanTaskSave({
        sessionId: source.sessionId, serverId: source.serverId, source: { kind: 'native_exit_plan', id: request.id },
        tasks: tasks ?? NO_TASKS, visible: source.kind === 'app' && presented && tasks !== null,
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
            if (newest === null || open.createdAt > newest.createdAt) newest = { id, createdAt: open.createdAt };
        }
        return newest?.id ?? null;
    });
    const rejectInvalidTasks = () => {
        Modal.alert(t('tools.names.todoList'), t('errors.invalidFormat'));
        return false;
    };
    const answer = (send: SendAnswer, approving: boolean) => start(async () => {
        if (approving && tasks && !await taskSave.save()) return 'not_released';
        try {
            const outcome = await send();
            return outcome === 'waiting' ? 'queued_native_answer' : approving ? 'native_answer' : 'revision_requested';
        } catch (error) {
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

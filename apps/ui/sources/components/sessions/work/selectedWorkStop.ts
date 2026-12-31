import {
    EXECUTION_RUN_STOP_ACTION_ID_V1,
    SESSION_STOP_ACTION_ID_V1,
    WORKFLOW_RUN_CANCEL_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import {
    parseActionExecuteFailure,
    projectUnexpectedActionFailureV1,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationApiV3';
import { ExecutionRunStopResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { WorkflowRunCancelResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';

import { executeSessionLifecycleAction } from '@/components/sessions/actions/sessionActionExecution';
import { selectedTargetActionFailure, selectRetryTargets } from '@/components/sessions/actions/selectedTargetOutcome';
import { DEFAULT_SESSION_BULK_ACTION_CONCURRENCY } from '@/components/sessions/actions/sessionBulkActionTypes';
import { projectSelectedSessionStop, type SelectedSessionStopOutcome } from '@/components/sessions/sessionStopArchiveFlow';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { runTasksWithLimit } from '@/sync/runtime/orchestration/runTasksWithLimit';
import type { WorkItem } from './workProjection';

export type WorkStopResource =
    | Readonly<{ kind: 'session'; sessionId: string }>
    | Readonly<{ kind: 'background_run'; sessionId: string; runId: string; sideQuestion?: true }>
    | Readonly<{ kind: 'background_run'; sessionId: null; runId: string; machineId: string }>
    | Readonly<{ kind: 'workflow_run'; runId: string; expectedRevision: number }>;

export type SelectedWorkStopTarget = Readonly<{
    key: string;
    serverId: string;
    expectedAccountId: string;
}> & WorkStopResource;

export type SelectedWorkStopOutcome = SelectedSessionStopOutcome<SelectedWorkStopTarget>;

export type SelectedWorkStopLead = Readonly<{
    sessionId: string;
    serverId: string;
    expectedAccountId: string;
}>;

export type WorkStopAddress = Readonly<{
    leadSessionId: string;
    target: SelectedWorkStopTarget;
}>;

type WorkStopEffect = Readonly<{ count?: number; effect: 'ends' | 'continues' | 'unknown' }>;

export type WorkStopScope = Readonly<{
    smallHelpers: WorkStopEffect | null;
    backgroundCommands: WorkStopEffect | null;
    sessionsBelow: number;
    runsBelow: number;
}>;

const EMPTY_WORK_STOP_SCOPE: WorkStopScope = Object.freeze({
    smallHelpers: null, backgroundCommands: null, sessionsBelow: 0, runsBelow: 0,
});

export function describeWorkStopScope(item: WorkItem): WorkStopScope {
    return item.stopScope ?? EMPTY_WORK_STOP_SCOPE;
}

/** Resolve the control authorized by the current Work row for this exact lead and scope. */
export function readSelectedWorkStopTarget(item: WorkItem, lead: SelectedWorkStopLead): SelectedWorkStopTarget | null {
    const stop = item.stopAddress;
    if (!stop || stop.leadSessionId !== lead.sessionId || stop.target.serverId !== lead.serverId
        || stop.target.expectedAccountId !== lead.expectedAccountId) return null;
    return stop.target;
}

export type SelectedWorkStopResult = Readonly<{
    outcomes: readonly SelectedWorkStopOutcome[];
    workingHelpers: number | undefined;
}>;

const executeAction = createFrontDoorActionExecute();

async function stopSelectedTarget(target: SelectedWorkStopTarget): Promise<SelectedWorkStopOutcome> {
    const { serverId, expectedAccountId } = target;
    if (target.kind === 'session') {
        return projectSelectedSessionStop(target, await executeSessionLifecycleAction(
            SESSION_STOP_ACTION_ID_V1, target.sessionId, { serverId, expectedAccountId },
        ));
    }
    const context = { surface: 'ui' as const, serverId, expectedAccountId };
    const response = target.kind === 'background_run'
        ? await executeAction(EXECUTION_RUN_STOP_ACTION_ID_V1, {
            sessionId: target.sessionId, runId: target.runId,
            ...('sideQuestion' in target && target.sideQuestion ? { sideQuestion: true } : {}),
        }, target.sessionId === null ? { ...context, executionRunTargetMachineId: target.machineId } : context)
        : await executeAction(WORKFLOW_RUN_CANCEL_ACTION_ID_V1, {
            runId: target.runId, expectedRevision: target.expectedRevision,
        }, context);
    if (!response.ok) return selectedTargetActionFailure(target, response);

    const receipt = classifyHomeActionOutcome(response);
    if (receipt.kind === 'approval_pending') return { target, status: 'pending', code: 'approval_request_created' };
    if (target.kind === 'background_run') {
        const run = ExecutionRunStopResponseSchema.safeParse(response.result);
        if (!run.success) return { target, status: 'unconfirmed', code: 'invalid_action_output' };
        return run.data.status || run.data.outcome === 'already_finished'
            ? { target, status: 'done' }
            : { target, status: 'pending' };
    }

    const run = WorkflowRunCancelResultV1Schema.safeParse(response.result);
    if (!run.success) return { target, status: 'unconfirmed', code: 'invalid_action_output' };
    if ('run' in run.data) {
        if (run.data.run.id !== target.runId) return { target, status: 'unconfirmed', code: 'invalid_action_output' };
        return isTerminalAutomationRunStateV3(run.data.run.state)
            ? { target, status: 'done' }
            : { target, status: 'pending' };
    }
    // The Workflow owner also emits a content-free exact cancellation receipt.
    return run.data.intent === 'cancelled' ? { target, status: 'done' } : { target, status: 'pending' };
}

/** Run the selected resource controls. The screen may also consume pushed owner observations. */
export async function executeSelectedWorkStop(params: Readonly<{
    targets: readonly SelectedWorkStopTarget[];
    onOutcome?: (outcome: SelectedWorkStopOutcome) => void;
    readWorkingHelpers?: () => number | undefined;
}>): Promise<SelectedWorkStopResult> {
    // Capture the selection before an Ask or a different Home can suspend the call.
    const targets = params.targets.map(target => ({ ...target }));
    for (const target of targets) params.onOutcome?.({ target, status: 'pending' });
    const outcomes = await runTasksWithLimit(targets.map(target => async () => {
        let outcome: SelectedWorkStopOutcome;
        try {
            outcome = await stopSelectedTarget(target);
        } catch (error) {
            outcome = selectedTargetActionFailure(target,
                parseActionExecuteFailure(error) ?? projectUnexpectedActionFailureV1(null));
        }
        params.onOutcome?.(outcome);
        return outcome;
    }), DEFAULT_SESSION_BULK_ACTION_CONCURRENCY);
    return { outcomes, workingHelpers: params.readWorkingHelpers?.() };
}

/** Address the same resource again only after an explicit retry and a current owner lookup. */
export function retrySelectedWorkStopTargets(
    outcomes: readonly SelectedWorkStopOutcome[],
    resolveCurrentTarget: (target: SelectedWorkStopTarget) => SelectedWorkStopTarget | null | undefined,
): SelectedWorkStopTarget[] {
    // A Session-only Stop can reach a later turn. Only a fresh selection may do that.
    return selectRetryTargets(outcomes, target => target.kind === 'session'
        ? undefined : resolveCurrentWorkStopTarget(target, resolveCurrentTarget(target)));
}

/** Use the current owner address only when it still refers to the same selected effect. */
export function resolveCurrentWorkStopTarget(
    target: SelectedWorkStopTarget,
    current: SelectedWorkStopTarget | null | undefined,
): SelectedWorkStopTarget | undefined {
    if (!current || current.kind !== target.kind || current.key !== target.key
        || current.serverId !== target.serverId || current.expectedAccountId !== target.expectedAccountId) return undefined;
    switch (target.kind) {
        case 'session':
            return current.kind === target.kind && current.sessionId === target.sessionId ? current : undefined;
        case 'background_run':
            if (current.kind !== target.kind || current.runId !== target.runId) return undefined;
            if (target.sessionId === null) {
                return current.sessionId === null && current.machineId === target.machineId ? current : undefined;
            }
            return current.sessionId === target.sessionId && current.sideQuestion === target.sideQuestion ? current : undefined;
        case 'workflow_run':
            return current.kind === target.kind && current.runId === target.runId ? current : undefined;
    }
}

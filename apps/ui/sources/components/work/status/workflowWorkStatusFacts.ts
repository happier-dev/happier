import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import {
    isWorkflowNotSetUpCodeV1, WORKFLOW_RUN_MACHINE_START_CAPACITY_WAIT_V1, WORKFLOW_TESTS_FAILED,
    type WorkflowInvocationLifecycleV1, type WorkflowRunSummaryV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';

import { t } from '@/text';
import type { WorkStatusInput } from './resolveWorkStatusTone';

export type WorkflowRunWorkStatusSummary = Pick<WorkflowRunSummaryV1, 'state'> & Partial<Pick<WorkflowRunSummaryV1,
    'workflowCustodyState' | 'attentionRequired' | 'failureUnseen' | 'invocationAttentionRequired' | 'startWaitReason' | 'heldStep' | 'hasFailedSteps' | 'errorCode' | 'origin' | 'wasTaken'>>;
/** The date a schedule started this Run for. */
export function readScheduleDate(summary: Partial<Pick<WorkflowRunSummaryV1, 'origin'>>): number | null {
    const cause = summary.origin?.kind === 'automation' ? summary.origin.cause : undefined;
    return cause?.kind === 'trigger' && cause.triggerKind === 'schedule' ? cause.evidence.scheduledFor : null;
}

/** A schedule date a person stopped before a computer took it. */
export function isSkippedScheduleDate(summary: WorkflowRunWorkStatusSummary): boolean {
    return summary.state === 'cancelled' && readScheduleDate(summary) !== null
        && summary.wasTaken === false && summary.errorCode == null;
}

export type WorkflowRunWorkStatusFacts = Extract<WorkStatusInput, { kind: 'workflow_run' }>['facts'];

export type WorkflowRunWorkStatusContext = Pick<WorkflowRunWorkStatusFacts,
    'machineReachable' | 'machineName' | 'machineStatus' | 'cancelRequested' | 'inAttentionWindow' | 'outcome' | 'workflowCustodyState' | 'viewerCanAct'>
    & Readonly<{ word?: string; machineNamePending?: boolean; approvalOnly?: boolean;
        /** What happens to the cloud computer being made for a waiting Run (`useWorkflowRunComputerStart`). */
        computerStart?: string | null }>;

/**
 * Render a worker-reported capacity wait, the cloud computer being made for a queued Run, or its known offline Machine.
 * A Run its Machine took but never started waits for that Machine the same way: only it can start the Run.
 */
export function presentWorkflowRunMachineWait(state: WorkflowRunWorkStatusSummary['state'],
    machine: Readonly<{ reachable?: boolean; name?: string | null; namePending?: boolean; start?: string | null }>,
    startWaitReason?: WorkflowRunSummaryV1['startWaitReason']): string | null {
    if (state === 'running' && startWaitReason === WORKFLOW_RUN_MACHINE_START_CAPACITY_WAIT_V1 && machine.name) {
        return t('workflows.run.waitsForMachineStartSlot', { machine: machine.name });
    }
    if (state === 'queued' && machine.start) return machine.start;
    if ((state !== 'queued' && state !== 'claimed') || machine.reachable !== false) return null;
    return machine.namePending ? t('workflows.run.waitsForMachineOnlineUnknown')
        : machine.name ? t('workflows.run.waitsForMachineOnline', { machine: machine.name }) : null;
}

/** A Run that ended without failing itself, done or with nothing to do, still says that some of its steps failed. */
export function workflowRunEndShowsFailedSteps(state: WorkflowRunSummaryV1['state']): boolean {
    return state === 'succeeded' || state === 'skipped';
}

export function isWorkflowRunReviewWait(
    summary: WorkflowRunWorkStatusSummary,
    inAttentionWindow = summary.attentionRequired,
): boolean {
    return inAttentionWindow === false && (summary.state === 'waiting_for_review'
        || (summary.state === 'running' && summary.invocationAttentionRequired === true));
}

export function workflowRunWaitingWord(): string {
    return t('workStatus.words.waiting');
}

export function workflowLifecycleAwaitsDecision(lifecycle: WorkflowInvocationLifecycleV1): boolean {
    return lifecycle === 'waiting_for_review' || lifecycle === 'waiting_for_approval';
}

/** Normalize already-admitted Run facts; failure identity and attention stay with the Run owner. */
export function readWorkflowRunWorkStatusFacts(
    summary: WorkflowRunWorkStatusSummary,
    context: WorkflowRunWorkStatusContext = {},
): WorkflowRunWorkStatusFacts {
    const { state } = summary;
    const inAttentionWindow = context.viewerCanAct === false ? false
        : context.inAttentionWindow ?? (context.approvalOnly === true || summary.attentionRequired);
    const invocationAttentionRequired = context.approvalOnly === true ? true : summary.invocationAttentionRequired;
    // Running work in the attention window names the hold. Terminal and explicitly
    // interrupted Runs keep the outcome word, even when there is still a decision.
    const needsYou = (state === 'waiting_for_review' && inAttentionWindow !== false) || (inAttentionWindow === true && !isTerminalAutomationRunStateV3(state)
        && state !== 'interrupted' && state !== 'paused' && state !== 'pause_requested');
    const attentionWord = needsYou ? (summary.heldStep?.kind === 'child_session_permission' ? t('workStatus.buckets.needs_you')
        : context.approvalOnly ? t('approvals.waitingForYou')
        : state === 'waiting_for_review' || summary.heldStep
            ? t('workflows.runState.waiting_for_review') : t('workStatus.buckets.needs_you')) : undefined;
    // A test Run says what its tests know: nothing yet when their setup stopped them, never that the Run broke.
    const outcome = summary.hasFailedSteps && workflowRunEndShowsFailedSteps(state) ? 'completed_with_failures'
        : state === 'failed' && isWorkflowNotSetUpCodeV1(summary.errorCode) ? 'not_set_up' : context.outcome;
    const testWord = state !== 'failed' ? undefined : outcome === 'not_set_up' ? t('workflowSuites.word.notSetUp')
        : summary.errorCode === WORKFLOW_TESTS_FAILED ? t('workflowSuites.word.testsFailed') : undefined;
    return {
        workflowCustodyState: summary.workflowCustodyState,
        ...context,
        state,
        failureUnseen: summary.failureUnseen,
        invocationAttentionRequired,
        heldStep: summary.heldStep,
        startWaitReason: summary.startWaitReason,
        inAttentionWindow,
        outcome,
        word: context.word ?? (isSkippedScheduleDate(summary) ? t('workflows.runState.skipped') : undefined) ?? (outcome === 'completed_with_failures' ? t('workflows.runState.completed_with_failures') : undefined) ?? testWord ?? attentionWord
            ?? presentWorkflowRunMachineWait(state, { reachable: context.machineReachable, name: context.machineName,
                namePending: context.machineNamePending, start: context.computerStart }, summary.startWaitReason)
            ?? (isWorkflowRunReviewWait({ state, invocationAttentionRequired }, inAttentionWindow) || (state === 'running' && summary.startWaitReason)
                ? workflowRunWaitingWord() : t(`workflows.runState.${state}`)),
    };
}

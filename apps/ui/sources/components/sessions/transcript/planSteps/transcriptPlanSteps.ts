import type { ToolCallMessage } from '@happier-dev/session-core/messages';

import { SESSION_TASKS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { normalizeToolNameForView, resolveToolStatusIndicatorKind } from '@happier-dev/session-core/tools';
import {
    createHappierActionToolNameIndex,
    readHappierActionExecuteActionId,
    readHappierActionId,
} from '@/components/sessions/transcript/references/happierActionToolResult';
import { selectSessionPlanItems } from '@/sync/domains/session/workState/selectSessionPlanItems';
import type {
    SessionWorkStateSnapshot,
    SessionWorkStateStatus,
} from '@/sync/domains/session/workState/sessionWorkStateTypes';

/**
 * One step of the agent's plan as the transcript groups it: a task/todo item of the Session's work state that has
 * started, with the transcript span the CLI work-state owner stamped on it. Rows with
 * `startedSeq < seq <= completedSeq` (open-ended while the step runs) belong to the step.
 */
export type TranscriptPlanStep = Readonly<{
    id: string;
    title: string;
    status: SessionWorkStateStatus;
    /** 1-based position among the plan's task/todo items ("3 of 4"). */
    position: number;
    total: number;
    startedSeq: number;
    completedSeq: number | null;
}>;

export function isTranscriptPlanStepActive(step: TranscriptPlanStep): boolean {
    return step.status !== 'complete' && step.status !== 'cancelled';
}

export type TranscriptPlanSteps = Readonly<{
    /** Started steps, in plan order. */
    steps: readonly TranscriptPlanStep[];
    byId: ReadonlyMap<string, TranscriptPlanStep>;
    /** Changes exactly when a fact a step row or the pin draws changes; equal plans keep one projection. */
    signature: string;
}>;

/** The started steps of the Session's plan, or null when no step carries a transcript span. */
export function projectTranscriptPlanSteps(
    snapshot: SessionWorkStateSnapshot | null | undefined,
    previous?: TranscriptPlanSteps | null,
): TranscriptPlanSteps | null {
    if (!snapshot) return null;
    const planItems = selectSessionPlanItems(snapshot);
    const steps: TranscriptPlanStep[] = [];
    planItems.forEach((item, index) => {
        if (typeof item.startedSeq !== 'number') return;
        steps.push({
            id: item.id,
            title: item.title,
            status: item.status,
            position: index + 1,
            total: planItems.length,
            startedSeq: item.startedSeq,
            completedSeq: typeof item.completedSeq === 'number' ? item.completedSeq : null,
        });
    });
    if (steps.length === 0) return null;
    const signature = JSON.stringify(steps);
    if (previous && previous.signature === signature) return previous;
    return { steps, byId: new Map(steps.map((step) => [step.id, step])), signature };
}

/**
 * The step a transcript row belongs to. Spans can overlap when an agent keeps two steps in progress; the row belongs
 * to the most recently started one.
 */
export function resolveTranscriptPlanStepIdForSeq(
    planSteps: TranscriptPlanSteps | null | undefined,
    seq: number | null | undefined,
): string | null {
    if (!planSteps || typeof seq !== 'number' || !Number.isFinite(seq)) return null;
    let owner: TranscriptPlanStep | null = null;
    for (const step of planSteps.steps) {
        if (seq <= step.startedSeq) continue;
        if (step.completedSeq !== null && seq > step.completedSeq) continue;
        if (!owner || step.startedSeq >= owner.startedSeq) owner = step;
    }
    return owner?.id ?? null;
}

const PLAN_WRITE_ACTION_IDS = [SESSION_TASKS_SET_ACTION_ID_V1] as const;
const PLAN_WRITE_ACTION_INDEX = createHappierActionToolNameIndex(PLAN_WRITE_ACTION_IDS);
const isPlanWriteActionId = (id: string): id is typeof SESSION_TASKS_SET_ACTION_ID_V1 => id === SESSION_TASKS_SET_ACTION_ID_V1;

/**
 * The agent writing its plan: a checklist write (`TodoWrite`, which Claude calls and the ACP plan row is
 * normalized to) or Happier's `session.tasks.set`. Under `by_plan_step` the steps are that plan, so the write
 * draws no row of its own once it completes successfully.
 */
export function isTranscriptPlanWriteToolCall(message: ToolCallMessage): boolean {
    let planWrite = planWriteByMessage.get(message);
    if (planWrite === undefined) {
        const name = message.tool.name;
        planWrite = (normalizeToolNameForView(name) === 'TodoWrite'
            || readHappierActionId(name, PLAN_WRITE_ACTION_INDEX) !== null
            || readHappierActionExecuteActionId(name, message.tool.input, isPlanWriteActionId) !== null)
            && resolveToolStatusIndicatorKind(message.tool) === 'completed';
        planWriteByMessage.set(message, planWrite);
    }
    return planWrite;
}

// A pure function of the message, whose identity the store keeps while it is unchanged: every rebuild of a long
// planned transcript classifies each call once, as its grouping key does (`buildTranscriptTurns.ts`).
const planWriteByMessage = new WeakMap<ToolCallMessage, boolean>();

/** A call waiting for the person's approval: its step cannot fold and needs the person. */
export function toolMessageAwaitsApproval(message: ToolCallMessage): boolean {
    return resolveToolStatusIndicatorKind(message.tool) === 'permission_pending';
}

/** What a step's leading mark says; one slot, cross-faded when it changes. */
export type TranscriptPlanStepMark = 'running' | 'done' | 'failed' | 'stopped' | 'needsYou';

/**
 * The state a step shows, from its work-state status, its turn and its calls' live outcomes. Done is quiet; a step
 * whose turn ended while it was still open waits for the person; a call waiting for approval makes the step need
 * the person even while the turn runs.
 */
export function resolveTranscriptPlanStepMark(input: Readonly<{
    status: SessionWorkStateStatus;
    turnRunning: boolean;
    awaitsApproval: boolean;
    failed: boolean;
}>): TranscriptPlanStepMark {
    if (input.awaitsApproval) return 'needsYou';
    if (input.status === 'complete') return input.failed ? 'failed' : 'done';
    if (input.status === 'cancelled') return 'stopped';
    if (input.status === 'active' && input.turnRunning) return 'running';
    return 'needsYou';
}

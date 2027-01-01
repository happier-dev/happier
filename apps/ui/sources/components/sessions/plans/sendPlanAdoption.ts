import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionPlanOfferV1 } from '@happier-dev/protocol/messages/structured/sessionPlanOfferV1';
import { parsePlanOutputV1, type PlanOutputV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

import { readConflictingSessionMessageArrival } from '@/sync/api/session/sessionMessageInvocationApi';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SubmitSessionUserMessageOptions } from '@/sync/domains/session/input/types';
import { sync } from '@/sync/sync';
import type { usePlanTaskSave } from './usePlanTaskSave';

type SavedTasks = NonNullable<Awaited<ReturnType<ReturnType<typeof usePlanTaskSave>['save']>>>;

type PlanInput = Readonly<{
    sessionId: string;
    serverId?: string | null;
    accountLifetime?: ServerAccountScopeLifetime;
    localId?: string;
    requestedAction?: SubmitSessionUserMessageOptions['requestedAction'];
}>;

export type PlanAdoption = PlanInput & Readonly<{
    plan: Pick<PlanOutputV1, 'summary'> & Partial<PlanOutputV1>;
    saved: SavedTasks | null;
    included?: ReadonlySet<string>;
    opening?: string;
    begunParts?: SessionPlanOfferV1['begunParts'];
    /** What the conversation shows for this message. */
    displayText: string;
}>;

type PlanInputSurface = 'plan_output_start' | 'plan_output_adopt';

function submitPlanInput({ sessionId, serverId, accountLifetime, localId, requestedAction }: PlanInput,
    text: string, label: string, callerSurface: PlanInputSurface) {
    return sync.submitMessage(sessionId, text, label, undefined, {
        callerSurface,
        ...(requestedAction ? { requestedAction } : {}),
        ...(localId ? { localId } : {}),
        ...(serverId ? { serverId } : {}),
        ...(accountLifetime ? { accountLifetime } : {}),
    });
}

export function sendPlanInput(target: PlanInput, text: string, label: string) {
    return submitPlanInput(target, text, label, 'plan_output_adopt');
}

const planAdoptionPrefix = '@happier/plan.adopt\n';

export function readAdoptedRunPlan(text: string | undefined) {
    if (!text?.startsWith(planAdoptionPrefix)) return null;
    try {
        return parsePlanOutputV1(JSON.parse(text.slice(planAdoptionPrefix.length)));
    } catch {
        return null;
    }
}

function planAdoptionMessage({ plan, saved, opening, begunParts, included, displayText }: PlanAdoption): string {
    const committed = new Map(saved?.tasks.map(task => [task.planTaskId, task]));
    const tasks = (included ? plan.tasks?.filter(({ id }) => included.has(id)) : plan.tasks)?.map(task => {
        const savedTask = committed.get(task.id);
        return savedTask ? { ...task, agent: savedTask.agent } : task;
    });
    // Free-form plan words can describe work that was given to another person or Bot.
    const committedPlan = included ? {
        summary: displayText,
        sections: [],
        milestones: plan.milestones?.flatMap(({ id, title }) =>
            id !== undefined && tasks?.some(task => task.milestoneId === id) ? [{ id, title }] : []),
        runRef: plan.runRef,
        generatedAtMs: plan.generatedAtMs,
    } : plan;
    const taskInstructions = [
        included ? 'Do only the steps listed here. Leave all other steps in the original plan alone.' : undefined,
        saved?.tasks.length
            ? 'Read the linked Tasks with tasks.internal.read. Use the returned scope and todo.version as expectedVersion for tasks.internal.transition. Take each ready Task (state started, claim.kind take) unless this Session already holds it. After each Task, read its current version and mark it completed (claim.kind result). Take newly ready Tasks in order.'
            : undefined,
    ].filter(Boolean).join(' ');
    const wire = {
        ...committedPlan,
        tasks,
        kind: 'plan_output.v1',
        risks: 'risks' in committedPlan ? committedPlan.risks ?? [] : [],
        milestones: committedPlan.milestones ?? [],
        begunParts,
        taskIds: saved?.tasks.map(({ planTaskId, taskId }) => ({ planTaskId, taskId })),
        jobTaskId: saved?.jobTaskId,
        taskInstructions: taskInstructions || undefined,
    };
    const text = `${planAdoptionPrefix}${JSON.stringify(wire)}`;
    return opening ? `${opening}\n\n${text}` : text;
}

export function sendPlanAdoption(adoption: PlanAdoption) {
    return submitPlanInput(adoption, planAdoptionMessage(adoption), adoption.displayText, 'plan_output_start');
}

type RetainedPlanInput = PlanInput & Readonly<{ localId: string; accountLifetime: ServerAccountScopeLifetime }>;

export function sendConfirmedPlanAdoption(adoption: PlanAdoption & RetainedPlanInput): Promise<void> {
    return submitConfirmedPlanInput(adoption, planAdoptionMessage(adoption), adoption.displayText, 'plan_output_start');
}

export function sendConfirmedPlanInput(target: RetainedPlanInput, message: string, label: string): Promise<void> {
    return submitConfirmedPlanInput(target, message, label, 'plan_output_adopt');
}

async function submitConfirmedPlanInput(target: RetainedPlanInput, message: string, label: string,
    callerSurface: PlanInputSurface): Promise<void> {
    try {
        await submitPlanInput(target, message, label, callerSurface);
    } catch (error) {
        if (readActionErrorCodeV1(error) !== 'session_input_idempotency_conflict') throw error;
        const { sessionId, localId, accountLifetime } = target;
        const arrival = await readConflictingSessionMessageArrival({
            scope: accountLifetime.scope, sessionId, localId, message, requireDelivered: true, isCurrent: accountLifetime.isCurrent,
        }).catch(() => undefined);
        if (arrival !== 'arrived') throw error;
    }
}

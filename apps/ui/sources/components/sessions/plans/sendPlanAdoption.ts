import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PlanOutputV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

import { readConflictingSessionMessageArrival } from '@/sync/api/session/sessionMessageInvocationApi';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { sync } from '@/sync/sync';
import type { usePlanTaskSave } from './usePlanTaskSave';

type SavedTasks = NonNullable<Awaited<ReturnType<ReturnType<typeof usePlanTaskSave>['save']>>>;

export type PlanAdoption = Readonly<{
    sessionId: string;
    serverId?: string | null;
    accountLifetime?: ServerAccountScopeLifetime;
    localId?: string;
    plan: Pick<PlanOutputV1, 'summary'> & Partial<PlanOutputV1>;
    saved: SavedTasks | null;
    /** What the conversation shows for this message. */
    displayText: string;
}>;

function planAdoptionMessage({ plan, saved }: PlanAdoption): string {
    const wire = {
        ...plan,
        kind: 'plan_output.v1',
        risks: plan.risks ?? [],
        milestones: plan.milestones ?? [],
        taskIds: saved?.tasks,
        jobTaskId: saved?.jobTaskId,
        taskInstructions: saved?.tasks.length
            ? 'Read the linked Tasks with tasks.internal.read. Use the returned scope and todo.version as expectedVersion for tasks.internal.transition. Take each ready Task (state started, claim.kind take) unless this Session already holds it. After each Task, read its current version and mark it completed (claim.kind result). Take newly ready Tasks in order.'
            : undefined,
    };
    return `@happier/plan.adopt\n${JSON.stringify(wire)}`;
}

function submitPlanAdoption({ sessionId, serverId, accountLifetime, localId, displayText }: PlanAdoption, message: string) {
    return sync.submitMessage(sessionId, message, displayText, undefined, {
        callerSurface: 'plan_output_adopt',
        ...(localId ? { localId } : {}),
        ...(serverId ? { serverId } : {}),
        ...(accountLifetime ? { accountLifetime } : {}),
    });
}

export function sendPlanAdoption(adoption: PlanAdoption) {
    return submitPlanAdoption(adoption, planAdoptionMessage(adoption));
}

export async function sendNativePlanTaskLinks(
    adoption: PlanAdoption & Readonly<{ localId: string; accountLifetime: ServerAccountScopeLifetime }>,
): Promise<void> {
    const message = planAdoptionMessage(adoption);
    try {
        await submitPlanAdoption(adoption, message);
    } catch (error) {
        if (readActionErrorCodeV1(error) !== 'session_input_idempotency_conflict') throw error;
        const { sessionId, localId, accountLifetime } = adoption;
        const arrival = await readConflictingSessionMessageArrival({
            scope: accountLifetime.scope, sessionId, localId, message, requireDelivered: true, isCurrent: accountLifetime.isCurrent,
        }).catch(() => undefined);
        if (arrival !== 'arrived') throw error;
    }
}

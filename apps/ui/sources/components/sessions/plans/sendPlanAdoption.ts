import type { PlanOutputV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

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

export function sendPlanAdoption({ sessionId, serverId, accountLifetime, localId, plan, saved, displayText }: PlanAdoption) {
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
    return sync.submitMessage(sessionId, `@happier/plan.adopt\n${JSON.stringify(wire)}`, displayText, undefined, {
        callerSurface: 'plan_output_adopt',
        ...(localId ? { localId } : {}),
        ...(serverId ? { serverId } : {}),
        ...(accountLifetime ? { accountLifetime } : {}),
    });
}

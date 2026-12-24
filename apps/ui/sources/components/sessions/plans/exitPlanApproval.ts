import * as React from 'react';
import { PlanOutputTasksV1Schema, type PlanOutputTaskV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

import { knownTools } from '@/components/tools/catalog';
import { Modal } from '@/modal';
import { t } from '@/text';
import { getErrorMessage } from '@/utils/errors/getErrorMessage';
import { useAdoptStructuredPlanTasks } from './useAdoptStructuredPlanTasks';

export type ExitPlanInput = Readonly<{ plan: string | null; tasks: PlanOutputTaskV1[] | null; invalidTasks: boolean }>;

/** What an Agent's plan request carries: its text when it sent one, and the Tasks it proposes. */
export function readExitPlanInput(input: unknown): ExitPlanInput {
    const parsed = knownTools.ExitPlanMode.input.safeParse(input);
    const plan = parsed.success ? parsed.data.plan : null;
    const tasks = typeof input === 'object' && input !== null && Object.hasOwn(input, 'tasks')
        ? PlanOutputTasksV1Schema.safeParse(parsed.success ? parsed.data.tasks : undefined)
        : null;
    return {
        plan: typeof plan === 'string' && plan.trim().length > 0 ? plan : null,
        tasks: tasks?.success && tasks.data.length > 0 ? tasks.data : null,
        invalidTasks: tasks?.success === false,
    };
}

export type ExitPlanApproval = Readonly<{
    /** Says so and keeps the request open when the proposed Tasks can't be read. */
    admit: () => boolean;
    /** Writes the proposed Tasks of a plan the person has approved. */
    adopt: (requestId: string) => Promise<void>;
}>;

/** What approving a plan does besides answering its request, for whichever row asks. */
export function useExitPlanApproval(params: Readonly<{ sessionId: string; serverId?: string | null } & Pick<ExitPlanInput, 'tasks' | 'invalidTasks'>>): ExitPlanApproval {
    const { tasks, invalidTasks } = params;
    const adoptTasks = useAdoptStructuredPlanTasks(params.sessionId, params.serverId);
    return React.useMemo(() => ({
        admit: () => {
            if (!invalidTasks) return true;
            Modal.alert(t('tools.names.todoList'), t('errors.invalidFormat'));
            return false;
        },
        adopt: async requestId => {
            if (!tasks) return;
            try {
                await adoptTasks({ kind: 'native_exit_plan', id: requestId }, tasks);
            } catch (error) {
                Modal.alert(t('common.error'), getErrorMessage(error));
            }
        },
    }), [adoptTasks, invalidTasks, tasks]);
}

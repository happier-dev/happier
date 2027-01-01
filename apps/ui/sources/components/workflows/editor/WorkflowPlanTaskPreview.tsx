import { INTERNAL_TASK_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskPlanCreateInputSchema, InternalTaskWorkflowPlanCreateInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { PlanOutputV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { View } from 'react-native';
import { PlanSteps } from '@/components/sessions/plans/PlanCard';
import type { PlanStepAssignments } from '@/components/sessions/plans/planStepAssignments';
import { usePlanStepAgents } from '@/components/sessions/plans/usePlanStepAgents';

type PlanTasks = NonNullable<PlanOutputV1['tasks']>;

/** The Tasks a step saves, as the plan card lists them. Changing them stays with the step's own fields. */
export function WorkflowPlanTaskPreview({ block, serverId }: Readonly<{ block: WorkflowActionLeafV1; serverId?: string | null }>) {
    if (block.actionId !== INTERNAL_TASK_CREATE_ACTION_ID_V1 || block.input.plan?.kind !== 'literal') return null;
    const input = { plan: block.input.plan.value };
    const workflow = InternalTaskWorkflowPlanCreateInputSchema.safeParse(input);
    const parsed = workflow.success ? workflow : InternalTaskPlanCreateInputSchema.safeParse(input);
    return parsed.success ? <PlanTaskList tasks={parsed.data.plan.tasks} serverId={serverId} /> : null;
}

// The list stands between the step's head and its fields, as far from each as its own rows from one another.
const ROOM = { paddingVertical: 8 } as const;
const stepIdOf = (taskId: string) => taskId;
const NO_ASSIGNMENTS: PlanStepAssignments = new Map();

function PlanTaskList({ tasks, serverId }: Readonly<{ tasks: PlanTasks; serverId?: string | null }>) {
    const { decorate } = usePlanStepAgents(tasks, serverId, undefined, undefined, stepIdOf, tasks, '', NO_ASSIGNMENTS, null);
    return <View style={ROOM}><PlanSteps numbered steps={decorate(tasks.map(({ id, title, howTested }) => ({
        id, title, ...(howTested === undefined ? {} : { howTested }),
    })))} /></View>;
}

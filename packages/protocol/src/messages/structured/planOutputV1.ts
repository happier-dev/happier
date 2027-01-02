import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { isInternalTaskReferenceV1, TriageEntryRefV1Schema, TriageTaskCreationDestinationV1Schema } from '../../tasks/entryRefV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { PersistedBackendTargetRefV2Schema } from '../../backends/targets/backendTargetRefV2.js';
import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';
import { ExecutionRunStructuredRunRefSchema } from './executionRunStructuredRunRef.js';

/**
 * Structured payload emitted by execution runs with `intent='plan'`.
 *
 * Transport:
 * - Stored on the session transcript message under `meta.happier`.
 * - Reducer propagates tool-result meta onto the originating tool-call message,
 *   so the card renders on the tool-call line in the transcript.
 */

export const PlanOutputSectionV1Schema = lazyZodSchema(() => z.looseObject({
  title: z.string().check(z.minLength(1), z.maxLength(200)),
  items: z.array(z.string().check(z.minLength(1), z.maxLength(2_000))).check(z.maxLength(50)),
}));
export type PlanOutputSectionV1 = z.infer<typeof PlanOutputSectionV1Schema>;

export const PlanOutputMilestoneV1Schema = lazyZodSchema(() => z.looseObject({
  title: z.string().check(z.minLength(1), z.maxLength(200)),
  details: z.optional(z.string().check(z.maxLength(2_000))),
  id: z.optional(z.string().check(z.minLength(1))),
}));
export type PlanOutputMilestoneV1 = z.infer<typeof PlanOutputMilestoneV1Schema>;

export const PlanOutputMilestonesV1Schema = lazyZodSchema(() => z.array(PlanOutputMilestoneV1Schema).check(z.maxLength(30)));

export function validPlanMilestoneReferences(plan: {
  milestones?: readonly { id?: string }[];
  tasks?: readonly { milestoneId?: string }[];
}): boolean {
  const ids = plan.milestones?.flatMap(({ id }) => id === undefined ? [] : [id]) ?? [];
  const unique = new Set(ids);
  return unique.size === ids.length && (plan.tasks?.every(task => task.milestoneId === undefined || unique.has(task.milestoneId)) ?? true);
}

/** An absent choice is resolved when the Task starts. */
export const PlanStepAgentV1Schema = lazyZodSchema(() => z.union([
  z.literal('lead'), z.literal('at_start'), PersistedBackendTargetRefV2Schema,
]));

export type PlanStepAgentV1 = z.infer<typeof PlanStepAgentV1Schema>;

const planTaskId = () => z.string().check(z.minLength(1));
export const PlanOutputTasksV1Schema = lazyZodSchema(() => z.array(z.strictObject({
  id: planTaskId(),
  title: z.string().check(z.minLength(1)),
  details: z.optional(z.string()),
  about: z.optional(asProtocolZod(TriageEntryRefV1Schema).check(z.refine(ref => !isInternalTaskReferenceV1(ref)))),
  howTested: z.optional(z.string().check(z.trim())),
  parts: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
  agent: z.optional(PlanStepAgentV1Schema),
  blockedBy: z.optional(z.array(planTaskId())),
  baseFromTaskId: z.optional(planTaskId()),
  milestoneId: z.optional(planTaskId()),
})).check(z.superRefine((tasks, ctx) => {
  // What isn't placed yet. A Task is placed once nothing it waits for is left, wherever the plan lists it.
  const left = new Map<string, number>();
  for (const [index, task] of tasks.entries()) {
    if (left.has(task.id)) {
      ctx.addIssue({ code: 'custom', path: [index, 'id'], message: 'Task IDs must be unique in the plan' });
    }
    left.set(task.id, index);
    if (task.baseFromTaskId !== undefined && !task.blockedBy?.includes(task.baseFromTaskId)) {
      ctx.addIssue({ code: 'custom', path: [index, 'baseFromTaskId'], message: 'The branch predecessor must be a blocker' });
    }
  }
  for (const [index, task] of tasks.entries()) {
    if (task.blockedBy?.some(id => !left.has(id))) {
      ctx.addIssue({ code: 'custom', path: [index, 'blockedBy'], message: 'Blockers must name tasks in the plan' });
    }
  }
  let before: number;
  do {
    before = left.size;
    for (const [id, index] of left) {
      if (!tasks[index]!.blockedBy?.some(blocker => left.has(blocker))) left.delete(id);
    }
  } while (left.size > 0 && left.size < before);
  for (const index of left.values()) {
    ctx.addIssue({ code: 'custom', path: [index, 'blockedBy'], message: 'Tasks in the plan cannot wait for each other' });
  }
})));
export type PlanOutputTaskV1 = z.infer<typeof PlanOutputTasksV1Schema>[number];

export const PlanOutputChecksV1Schema = lazyZodSchema(() => z.array(z.looseObject({
  name: z.string().check(z.minLength(1)),
  measure: z.optional(z.string()),
})));
export type PlanOutputCheckV1 = z.infer<typeof PlanOutputChecksV1Schema>[number];

const authoredPlanShape = () => ({
  summary: z.string().check(z.minLength(1), z.maxLength(20_000)),
  sections: z.array(PlanOutputSectionV1Schema).check(z.maxLength(20)),
  risks: z.optional(z.array(z.string().check(z.minLength(1), z.maxLength(2_000))).check(z.maxLength(30))),
  milestones: z.optional(PlanOutputMilestonesV1Schema),
  tasks: z.optional(PlanOutputTasksV1Schema),
  checks: z.optional(PlanOutputChecksV1Schema),
  recommendedBackendId: z.optional(z.string().check(z.minLength(1), z.maxLength(200))),
});

export const PLAN_SHARED_WORKFLOW_PIECES_INPUT_V1 = 'pieces';

export const AuthoredPlanV1Schema = lazyZodSchema(() => z.strictObject({
  ...authoredPlanShape(),
  trackerDestination: z.optional(asProtocolZod(TriageTaskCreationDestinationV1Schema)),
  sharedWorkflow: z.optional(WorkflowDefinitionV1Schema),
}).check(z.refine(validPlanMilestoneReferences)));
export type AuthoredPlanV1 = z.infer<typeof AuthoredPlanV1Schema>;

export const PlanOutputV1Schema = lazyZodSchema(() => z.looseObject({
  ...authoredPlanShape(),
  runRef: ExecutionRunStructuredRunRefSchema,
  generatedAtMs: z.number().check(z.int(), z.nonnegative()),
}).check(z.refine(validPlanMilestoneReferences)));
export type PlanOutputV1 = z.infer<typeof PlanOutputV1Schema>;

export function parsePlanOutputV1(input: unknown): PlanOutputV1 | null {
  const parsed = PlanOutputV1Schema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

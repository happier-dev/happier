import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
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

const planTaskId = () => z.string().check(z.minLength(1));
export const PlanOutputTasksV1Schema = lazyZodSchema(() => z.array(z.strictObject({
  id: planTaskId(),
  title: z.string().check(z.minLength(1)),
  details: z.optional(z.string()),
  howTested: z.optional(z.string().check(z.trim())),
  blockedBy: z.optional(z.array(planTaskId())),
  baseFromTaskId: z.optional(planTaskId()),
  milestoneId: z.optional(planTaskId()),
})).check(z.superRefine((tasks, ctx) => {
  const earlierTasks = new Set<string>();
  for (const [index, task] of tasks.entries()) {
    if (earlierTasks.has(task.id)) {
      ctx.addIssue({ code: 'custom', path: [index, 'id'], message: 'Task IDs must be unique in the plan' });
    }
    const blockers = new Set(task.blockedBy);
    if ([...blockers].some(id => !earlierTasks.has(id))) {
      ctx.addIssue({ code: 'custom', path: [index, 'blockedBy'], message: 'Blockers must name earlier tasks in the plan' });
    }
    if (task.baseFromTaskId !== undefined && !blockers.has(task.baseFromTaskId)) {
      ctx.addIssue({ code: 'custom', path: [index, 'baseFromTaskId'], message: 'The branch predecessor must be a blocker' });
    }
    earlierTasks.add(task.id);
  }
})));
export type PlanOutputTaskV1 = z.infer<typeof PlanOutputTasksV1Schema>[number];

export const PlanOutputChecksV1Schema = lazyZodSchema(() => z.array(z.looseObject({
  name: z.string().check(z.minLength(1)),
  measure: z.optional(z.string()),
})));
export type PlanOutputCheckV1 = z.infer<typeof PlanOutputChecksV1Schema>[number];

export const PlanOutputV1Schema = lazyZodSchema(() => z.looseObject({
  runRef: ExecutionRunStructuredRunRefSchema,
  summary: z.string().check(z.minLength(1), z.maxLength(20_000)),
  sections: z.array(PlanOutputSectionV1Schema).check(z.maxLength(20)),
  risks: z.optional(z.array(z.string().check(z.minLength(1), z.maxLength(2_000))).check(z.maxLength(30))),
  milestones: z.optional(PlanOutputMilestonesV1Schema),
  tasks: z.optional(PlanOutputTasksV1Schema),
  checks: z.optional(PlanOutputChecksV1Schema),
  recommendedBackendId: z.optional(z.string().check(z.minLength(1), z.maxLength(200))),
  generatedAtMs: z.number().check(z.int(), z.nonnegative()),
}).check(z.refine(validPlanMilestoneReferences)));
export type PlanOutputV1 = z.infer<typeof PlanOutputV1Schema>;

export function parsePlanOutputV1(input: unknown): PlanOutputV1 | null {
  const parsed = PlanOutputV1Schema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

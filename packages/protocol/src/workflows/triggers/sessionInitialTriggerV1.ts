import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import * as zMini from '../../zodRuntimePolicy.js';
import {
  AutomationAuthoredPullRequestTriggerSchema,
  AutomationSessionLifecycleAuthoredTriggerInputSchema,
  AutomationPluginEventDefinitionTriggerInputSchema,
  AutomationScheduleTriggerInputSchema,
} from '../../automations/automationTriggerDefinition.js';
import { AutomationWorkflowTriggerContextV1Schema } from '../../automations/automationWorkflowTriggerContextV1.js';
import { AutomationPullRequestTriggerSchema } from '../../automations/pullRequestTrigger.js';
import { AutomationRunLifecycleTriggerInputSchema } from '../../automations/automationRunLifecycle.js';
import { AutomationSessionLifecyclePolicySchema } from '../../automations/automationSessionLifecycle.js';
import { WorkflowRunsOnTargetV1Schema } from '../workflowWorkspaceV1.js';
import { TriggerTargetV1Schema } from './triggerTargetSchemaV1.js';

export const SessionContextFields = lazyZodSchema(() => zMini.partial(AutomationWorkflowTriggerContextV1Schema));
export const SessionPullRequestTriggerSchema = lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(AutomationAuthoredPullRequestTriggerSchema, {
  pullRequest: zMini.optional(AutomationPullRequestTriggerSchema.shape.pullRequest),
})));

/** Birth owns the source Session identity; a turn cannot exist before birth. */
export const SessionInitialTriggerDefinitionV1Schema = lazyZodSchema(() => z.union([
  AutomationScheduleTriggerInputSchema,
  AutomationPluginEventDefinitionTriggerInputSchema,
  z.strictObject({
    ...zMini.omit(AutomationSessionLifecycleAuthoredTriggerInputSchema, { subject: true }).shape,
    policy: z.union(AutomationSessionLifecyclePolicySchema._zod.def.options.filter(policy => policy.shape.kind._zod.def.values[0] !== 'currentTurn')),
  }),
  AutomationRunLifecycleTriggerInputSchema,
  (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(SessionPullRequestTriggerSchema, { enabled: z.boolean() })),
]));
export type SessionInitialTriggerDefinitionV1 = z.infer<typeof SessionInitialTriggerDefinitionV1Schema>;
export const SessionInitialTriggerV1Schema = lazyZodSchema(() => z.strictObject({
  target: TriggerTargetV1Schema,
  project: z.optional(WorkflowRunsOnTargetV1Schema).check(z.describe('Required for a Home start. Machine starts use the selected computer’s Project even if this field is set.')),
  ...SessionContextFields.shape,
  trigger: SessionInitialTriggerDefinitionV1Schema,
}).check(z.superRefine((value, ctx) => {
  if (value.target.kind === 'inline' && value.visibleTeamId !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['visibleTeamId'], message: 'Inline triggers are private' });
  }
})));
export type SessionInitialTriggerV1 = z.infer<typeof SessionInitialTriggerV1Schema>;

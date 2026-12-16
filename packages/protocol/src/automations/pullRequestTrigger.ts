import { ApprovalProfileIdV1Schema } from '../actions/approvalProfileIdV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/** The private PR selector shared by comment and failed-check triggers. */
export const AutomationPullRequestTriggerSchema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(['prComment', 'ciFailed']),
  defaultApprovalProfileId: z.optional(z.nullable(ApprovalProfileIdV1Schema)),
  pullRequest: z.strictObject({
    repository: z.string().check(z.minLength(1)),
    number: z.number().check(z.int(), z.positive(), z.int()),
  }),
}));
export type AutomationPullRequestTrigger = z.infer<typeof AutomationPullRequestTriggerSchema>;

/** The private definition an authored PR trigger stores; its enabled state and deadline stay on the row. */
export function projectAutomationPullRequestTriggerDefinitionV1(trigger: AutomationPullRequestTrigger): AutomationPullRequestTrigger {
  return {
    kind: trigger.kind,
    ...(trigger.defaultApprovalProfileId === undefined ? {} : { defaultApprovalProfileId: trigger.defaultApprovalProfileId }),
    pullRequest: trigger.pullRequest,
  };
}

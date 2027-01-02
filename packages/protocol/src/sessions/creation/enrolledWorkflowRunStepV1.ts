import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ProviderAgentTargetKeySchema, ProviderModelIdSchema } from '../../providers/ids.js';

export const BrokeredWorkflowTeamModelSelectionV1Schema = lazyZodSchema(() =>
  z.strictObject({
    kind: z.literal('team_credential_provider_model'),
    resourceId: z.string().check(z.minLength(1), z.maxLength(256)),
    teamId: z.nullable(z.string().check(z.minLength(1))),
    agentTargetKey: ProviderAgentTargetKeySchema,
    modelId: ProviderModelIdSchema,
    deliveryMode: z.literal('brokered'),
  }),
);
export type BrokeredWorkflowTeamModelSelectionV1 = z.infer<typeof BrokeredWorkflowTeamModelSelectionV1Schema>;

/**
 * A model a guest's start names for the steps of its Workflow. A Direct one is the exact selection the guest's device
 * opened: its key belongs to one revision of the share, so the revision is part of the name.
 */
export const WorkflowTeamModelSelectionV1Schema = lazyZodSchema(() => z.discriminatedUnion('deliveryMode', [
  BrokeredWorkflowTeamModelSelectionV1Schema,
  z.strictObject({
    kind: z.literal('team_credential_provider_model'),
    resourceId: z.string().check(z.minLength(1), z.maxLength(256)),
    teamId: z.string().check(z.minLength(1)),
    expectedResourceRevision: z.number().check(z.int(), z.nonnegative()),
    agentTargetKey: ProviderAgentTargetKeySchema,
    modelId: ProviderModelIdSchema,
    deliveryMode: z.literal('direct'),
  }),
]));
export type WorkflowTeamModelSelectionV1 = z.infer<typeof WorkflowTeamModelSelectionV1Schema>;
export type DirectWorkflowTeamModelSelectionV1 = Extract<WorkflowTeamModelSelectionV1, { deliveryMode: 'direct' }>;

/** One step of the one Run a cold computer was enrolled for. The start's request carries the same creation key. */
export const EnrolledWorkflowRunStepV1Schema = lazyZodSchema(() => z.strictObject({
  runId: z.string().check(z.minLength(1)),
  creationKey: z.string().check(z.minLength(1)),
  teamModel: z.optional(WorkflowTeamModelSelectionV1Schema),
}));
export type EnrolledWorkflowRunStepV1 = z.infer<typeof EnrolledWorkflowRunStepV1Schema>;

/**
 * Whether a Session start goes to an installation that doesn't hold the requester's Account key: another person's
 * computer, the person's own Restricted one, or one of theirs that starts a step of its enrolled Run.
 */
export function startsWithoutRequesterAccountKeyV1(binding: Readonly<{
  accountId: string;
  custodianAccountId: string;
  restrictedTarget?: true;
  enrolledWorkflowRunStep?: EnrolledWorkflowRunStepV1;
}>): boolean {
  return binding.accountId !== binding.custodianAccountId || binding.restrictedTarget === true || binding.enrolledWorkflowRunStep !== undefined;
}

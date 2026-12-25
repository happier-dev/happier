import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

/** One step of the one Run a cold computer was enrolled for. The start's request carries the same creation key. */
export const EnrolledWorkflowRunStepV1Schema = lazyZodSchema(() => z.strictObject({
  runId: z.string().check(z.minLength(1)),
  creationKey: z.string().check(z.minLength(1)),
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

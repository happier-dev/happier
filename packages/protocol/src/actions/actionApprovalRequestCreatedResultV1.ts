import { AccountErasureReviewV1Schema } from '../auth/accountErasureReviewBindingV1.js';
import { BrowserReviewedFormV1Schema } from '../browser/automation/reviewedForm.js';
import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { z } from '../zodRuntimePolicy.js';
import { ApprovalProfileResolutionV1Schema } from './approvalProfileIdV1.js';

/** A policy-deferred Action has not failed or executed; the present user owns the next step. */
export const ActionApprovalRequestCreatedResultSchema = lazyZodSchema(() => z.strictObject({
  // Approval and reviewed content must match the presented decision.
  approvalProfile: z.optional(exactAnswerPart(ApprovalProfileResolutionV1Schema)),
  accountErasure: z.optional(exactAnswerPart(AccountErasureReviewV1Schema)),
  /** The draft a Voice Browser submit is waiting on, as the page holds it. */
  browserForm: z.optional(exactAnswerPart(BrowserReviewedFormV1Schema)),
  kind: z.literal('approval_request_created'),
  artifactId: z.string().check(z.trim(), z.minLength(1)),
  actionId: z.string().check(z.trim(), z.minLength(1)),
}));
export const ActionApprovalRequestCreatedResultAnswerSchema: typeof ActionApprovalRequestCreatedResultSchema =
  createAnswerReadSchema(ActionApprovalRequestCreatedResultSchema);

export type ActionApprovalRequestCreatedResult = Readonly<
  z.infer<typeof ActionApprovalRequestCreatedResultSchema>
>;
export const ActionApprovalRequestCreatedResultProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(ActionApprovalRequestCreatedResultSchema));

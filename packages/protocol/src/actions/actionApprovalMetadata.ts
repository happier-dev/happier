import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { ActionSurfaceSchema } from './metadata.js';
import { ApprovalProfileResolutionV1Schema } from './approvalProfileIdV1.js';

/** Host-only confirmation ownership; result custody remains in ActionApproval. */
export const ActionApprovalPolicySchema = lazyZodSchema(() => z.strictObject({
  /** Agent/MCP proposals that need the requester's own App to confirm and originate the effect. */
  requesterAppReview: z.optional(z.union([z.literal(true),
    z.custom<(input: unknown, caller: Readonly<{ kind: string }> | undefined) => boolean>(value => typeof value === 'function')])),
  uiConfirmation: z.optional(z.enum(['policy', 'direct'])),
  uiConfirmationForInput: z.optional(z.custom<(input: unknown) => boolean>((value) => typeof value === 'function')),
  /** Skip default approval for a host-admitted effect of the plugin's own mounted UI. */
  mountedHostedUiDirect: z.optional(z.union([z.literal(true),
    z.custom<(input: unknown) => boolean>(value => typeof value === 'function')])),
  /** A present-user Action whose use here changes nothing for anyone else: in the person's own Workflow step it runs as their other steps do. */
  ownWorkflowStepDirect: z.optional(z.custom<(input: unknown) => boolean>(value => typeof value === 'function')),
  /** The admitted input requires a decision by a person, including when standing consent allows it. */
  deciderRequirementForInput: z.optional(z.custom<(input: unknown) => ApprovalRequestV2['deciderRequirement']>(
    (value) => typeof value === 'function')),
  agentDefault: z.optional(z.enum(['egress', 'authority'])),
  /** Classifies the consequence when only some inputs trigger Agent Ask. True is an unclassified Ask. */
  agentDefaultForInput: z.optional(z.custom<(input: unknown) => boolean | 'egress' | 'authority'>((value) => typeof value === 'function')),
  requiredSurfaces: z.optional(z.readonly(z.array(z.keyof(ActionSurfaceSchema)))),
  /**
   * The danger and Agent defaults do not require approval on these surfaces. Other approval requirements still apply.
   * `mcp`: what a connected assistant can change and undo. What deletes for good, costs money, reaches other people,
   * changes access or hands over a screen or clipboard keeps its question.
   */
  directSurfaces: z.optional(z.readonly(z.array(z.keyof(ActionSurfaceSchema)))),
  /** Only host-stamped Run cleanup retains consent; public Session callers keep the danger default. */
  scopeAdmissionOwnsConfirmation: z.optional(z.literal(true)),
  pluginCaptureWaiver: z.optional(z.literal(true)),
  /** The person's allowed share of this exact target answers the default Ask; an Ask they saved still wins. */
  shareConsent: z.optional(z.literal(true)),
  control: z.optional(z.literal(true)),
  rpcConfirmation: z.optional(z.literal(true)),
  retainUiFieldIntent: z.optional(z.literal(true)),
}));

export const ActionApprovalFlowSchema = lazyZodSchema(() => z.enum(['blocking', 'deferred']));
export type ActionApprovalFlow = z.infer<typeof ActionApprovalFlowSchema>;

export const ActionApprovalResultSchema = lazyZodSchema(() => z.enum(['required', 'optional', 'none']));
export type ActionApprovalResult = z.infer<typeof ActionApprovalResultSchema>;

export const ActionApprovalSchema = lazyZodSchema(() => z.strictObject({
    profile: z.optional(ApprovalProfileResolutionV1Schema),
    flow: z.optional(ActionApprovalFlowSchema),
    result: ActionApprovalResultSchema,
  }).check(z.superRefine((value, ctx) => {
    if (value.result === 'optional' && value.flow == null) {
      ctx.addIssue({
        code: "custom",
        path: ['flow'],
        message: 'optional approval results require an explicit flow',
      });
    }
  })));
export type ActionApproval = z.infer<typeof ActionApprovalSchema>;

export function resolveActionApprovalFlow(approval: ActionApproval): ActionApprovalFlow {
  if (approval.flow) return approval.flow;
  return approval.result === 'required' ? 'blocking' : 'deferred';
}

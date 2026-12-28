import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { TurnIdSchema } from './idsV1.js';
import { FollowEventV1Schema } from './follow/sessionFollowPolicyV1.js';
import { NativePermissionChoicesV1Schema } from './permissions/nativeChoicesV1.js';

export const SessionUserActionRequiredRequestKindV1Schema = lazyZodSchema(() => z.enum([
  'permission',
  'user_action',
]));
export type SessionUserActionRequiredRequestKindV1 = z.infer<
  typeof SessionUserActionRequiredRequestKindV1Schema
>;

export const SessionNewAgentRequestV1Schema = lazyZodSchema(() => z.strictObject({
  requestId: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
  sourceTurnId: TurnIdSchema,
  requestKind: SessionUserActionRequiredRequestKindV1Schema,
}));
export type SessionNewAgentRequestV1 = z.infer<typeof SessionNewAgentRequestV1Schema>;

/** Content-free occurrence for one newly pending main-turn request. */
export const SessionUserActionRequiredOccurrenceV1Schema = lazyZodSchema(() => z.strictObject({
  ...SessionNewAgentRequestV1Schema.shape,
  occurredAt: z.number().check(z.int(), z.nonnegative()),
  /** Opaque identity of this native offer when the Agent can reuse the request ID. */
  permissionRequirementId: z.optional(NativePermissionChoicesV1Schema.shape.requirementId),
  /** Non-content operational intent projected by the request owner. */
  followEvent: z.optional(FollowEventV1Schema),
  /** The request asks to approve a plan; the plan itself stays in the Agent state. */
  planProposed: z.optional(z.literal(true)),
}).check(z.superRefine((value, context) => {
  if (value.followEvent && (value.followEvent.kind !== 'needs_you'
    || value.requestKind === 'permission' && value.followEvent.type !== 'approval')) {
    context.addIssue({ code: 'custom', path: ['followEvent'], message: 'Request delivery intent must match its source kind.' });
  }
})));
export type SessionUserActionRequiredOccurrenceV1 = z.infer<
  typeof SessionUserActionRequiredOccurrenceV1Schema
>;

import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1 } from '../messages/sessionMessageDeliveryResolutionV1.js';
import { PendingMessageWithdrawOutcomeV1Schema } from '../pending/pendingActivationAuthorizationV1.js';

const id = () => z.string().check(z.trim(), z.minLength(1));
/** Names one waiting message of a Session. */
export const SessionPendingMessageInputV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: id(), localId: id(), serverId: z.optional(id()), targetExecutionRunId: z.optional(id()),
}));
/** What the Session's transcript says about a withdrawn message it already shows. */
export const SessionPendingWithdrawReasonV1Schema = lazyZodSchema(() => z.literal(SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1));
export type SessionPendingWithdrawReasonV1 = z.infer<typeof SessionPendingWithdrawReasonV1Schema>;
export const SessionPendingWithdrawInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...SessionPendingMessageInputV1Schema.shape, reason: z.optional(SessionPendingWithdrawReasonV1Schema),
}));
export const SessionPendingWithdrawResultV1Schema = lazyZodSchema(() => z.strictObject({
  outcome: PendingMessageWithdrawOutcomeV1Schema,
}));
export type SessionPendingWithdrawInputV1 = z.infer<typeof SessionPendingWithdrawInputV1Schema>;

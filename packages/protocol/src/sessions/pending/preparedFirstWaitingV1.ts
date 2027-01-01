import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const SessionPendingTargetMachineIdV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));

/** The Home holds the authored first message for this computer. */
export const SessionPendingPreparedFirstWaitingV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: SessionPendingTargetMachineIdV1Schema,
}));
export const SessionPendingPreparedFirstWaitingV1AnswerSchema: typeof SessionPendingPreparedFirstWaitingV1Schema =
  createAnswerReadSchema(SessionPendingPreparedFirstWaitingV1Schema);
export type SessionPendingPreparedFirstWaitingV1 = z.infer<typeof SessionPendingPreparedFirstWaitingV1Schema>;


/** The exact prepared receipt still holds the first input, which needs a fresh send. */
export const SESSION_PENDING_PREPARED_FIRST_RESEND_REQUIRED_REASONS_V1 = ['computer_unavailable', 'account_encryption_changed'] as const;
export const SessionPendingPreparedFirstResendRequiredV1Schema = lazyZodSchema(() => z.enum(
  SESSION_PENDING_PREPARED_FIRST_RESEND_REQUIRED_REASONS_V1,
));
export type SessionPendingPreparedFirstResendRequiredV1 = z.infer<typeof SessionPendingPreparedFirstResendRequiredV1Schema>;

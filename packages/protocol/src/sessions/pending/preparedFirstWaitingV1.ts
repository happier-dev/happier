import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const SessionPendingTargetMachineIdV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));

/** The Home holds the authored first message for this computer. */
export const SessionPendingPreparedFirstWaitingV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: SessionPendingTargetMachineIdV1Schema,
}));
export type SessionPendingPreparedFirstWaitingV1 = z.infer<typeof SessionPendingPreparedFirstWaitingV1Schema>;

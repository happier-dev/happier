import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const OperationUpdateRequiredV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('update_required'),
  operation: z.string().check(z.minLength(1)),
  component: z.enum(['server', 'daemon', 'client']),
  reason: z.string().check(z.minLength(1)),
}));
export const OperationUpdateRequiredV1AnswerSchema: typeof OperationUpdateRequiredV1Schema =
  createAnswerReadSchema(OperationUpdateRequiredV1Schema);
export type OperationUpdateRequiredV1 = z.infer<typeof OperationUpdateRequiredV1Schema>;

import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

export const LocalServiceActionKindV1Schema = lazyZodSchema(() => z.enum([
  'copy_url',
  'open_preview',
  'forget',
  'stop_managed',
  'restart_managed',
  'terminate_detected',
]));
export type LocalServiceActionKindV1 = z.infer<typeof LocalServiceActionKindV1Schema>;

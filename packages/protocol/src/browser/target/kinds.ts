import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const BrowserViewTargetKindV1Schema = lazyZodSchema(() => z.enum([
  'localServicePreview',
  'hostedPluginWeb',
  'externalUrl',
  'streamedBrowser',
  'simulatorPreview',
]));
export type BrowserViewTargetKindV1 = z.infer<typeof BrowserViewTargetKindV1Schema>;

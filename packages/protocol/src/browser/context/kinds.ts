import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const BrowserContextKindV1Schema = lazyZodSchema(() => z.enum([
  'browserPageReference',
  'browserScreenshot',
  'browserTextSelection',
  'browserPageTextSummary',
  'browserDomSnapshotSummary',
  'browserSelectedElement',
  'browserAnnotation',
  'browserRecordingEvidence',
  'browserNetworkSummary',
  'browserConsoleSummary',
]));
export type BrowserContextKindV1 = z.infer<typeof BrowserContextKindV1Schema>;

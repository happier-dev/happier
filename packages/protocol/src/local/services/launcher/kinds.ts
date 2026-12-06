import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

export const LocalServiceLaunchTargetSourceV1Schema = lazyZodSchema(() => z.enum([
  'package_script',
  'managed_service',
  'inventory_entry',
  'registered_preview',
  'terminal_url',
  'workspace_file_asset',
  'recent',
]));
export type LocalServiceLaunchTargetSourceV1 = z.infer<typeof LocalServiceLaunchTargetSourceV1Schema>;

import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { ManagedWorkspaceAddressV2Schema } from '../../workspaces/workspaceRefV1.js';
import { SessionDirectoryPathIntentV1Schema } from './sessionDirectoryIntentV1.js';
import { SessionExecutionTargetV1Schema } from './sessionExecutionTargetV1.js';

/** The selected folder's origin survives acquisition replacing execution placement. */
export const SessionProjectFilesSourceV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    target: SessionExecutionTargetV1Schema,
    directory: SessionDirectoryPathIntentV1Schema,
  }),
  z.strictObject({ kind: z.literal('managed'), workspace: ManagedWorkspaceAddressV2Schema }),
]));
export type SessionProjectFilesSourceV1 = z.infer<typeof SessionProjectFilesSourceV1Schema>;

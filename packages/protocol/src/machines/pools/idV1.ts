import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

/** The stable pool identity. The authoring host mints it once and reuses it for retry. */
export const MachinePoolIdV1Schema = lazyZodSchema(() => z.string().check(z.uuid()));
export type MachinePoolIdV1 = z.infer<typeof MachinePoolIdV1Schema>;

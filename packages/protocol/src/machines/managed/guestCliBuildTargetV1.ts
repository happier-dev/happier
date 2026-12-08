import * as z from '../../zodRuntimePolicy.js';
import { lazyDefinition } from '../../lazyZodSchema.js';

/** Exact image target supported by the managed guest CLI supplier. */
export const ManagedGuestCliBuildTargetV1Schema = lazyDefinition(() => z.strictObject({
  os: z.enum(['linux', 'darwin']), arch: z.enum(['x64', 'arm64']),
}));
export type ManagedGuestCliBuildTargetV1 = z.infer<typeof ManagedGuestCliBuildTargetV1Schema>;

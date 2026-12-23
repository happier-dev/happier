import { z } from '../../zodRuntimePolicy.js';

import { lazyZodSchema } from '../../lazyZodSchema.js';
import { refineCloudSessionSpawn, SessionSpawnNewInputV2BaseSchema } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import { refineSessionDirectoryIntentCheckoutV1 } from '../../sessions/creation/sessionDirectoryIntentV1.js';

/**
 * Ordinary Session authoring held until this acquisition enrolls a Machine.
 * Only the managed owner may bind the resulting execution target; callers
 * cannot claim an existing Machine or supply host admission facts here.
 */
export const ManagedAcquireAgentStartV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.partial(z.omit(SessionSpawnNewInputV2BaseSchema, { executionTarget: true, environmentVariables: true }), {
  agentTarget: true,
})).check(z.superRefine(refineSessionDirectoryIntentCheckoutV1), z.superRefine(refineCloudSessionSpawn)));

export type ManagedAcquireAgentStartV1 = z.infer<typeof ManagedAcquireAgentStartV1Schema>;

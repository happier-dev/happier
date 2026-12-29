import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

/** The exact Team and resource identity of a credential share on a Home. */
export const TeamCredentialResourceRefV1Schema = lazyZodSchema(() => z.strictObject({
  teamId: z.nullable(z.string().check(z.minLength(1))),
  resourceId: z.string().check(z.minLength(1), z.maxLength(256)),
}));

export type TeamCredentialResourceRefV1 = z.infer<typeof TeamCredentialResourceRefV1Schema>;

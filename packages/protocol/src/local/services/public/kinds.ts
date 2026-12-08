import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

/**
 * `people`: signed-in Happier Accounts in the exposure's audience (resource-grant principals),
 * admitted once when their browser exchanges a one-use admission URL. No Machine admission.
 * `secret_link`: anyone holding the link. `public`: anyone.
 */
export const LocalServicePublicExposureModeV1Schema = lazyZodSchema(() => z.enum(['people', 'secret_link', 'public']));
export type LocalServicePublicExposureModeV1 = z.infer<typeof LocalServicePublicExposureModeV1Schema>;

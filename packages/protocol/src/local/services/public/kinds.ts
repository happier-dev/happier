import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

/**
 * What a Happier Home serves.
 * `people`: signed-in Happier Accounts in the exposure's audience (resource-grant principals),
 * admitted once when their browser exchanges a one-use admission URL. No Machine admission.
 * `secret_link`: anyone holding the link.
 */
export const LOCAL_SERVICE_HOME_EXPOSURE_MODES_V1 = ['people', 'secret_link'] as const;
export const LocalServiceHomeExposureModeV1Schema = lazyZodSchema(() => z.enum(LOCAL_SERVICE_HOME_EXPOSURE_MODES_V1));
export type LocalServiceHomeExposureModeV1 = z.infer<typeof LocalServiceHomeExposureModeV1Schema>;

/** A share is a Home mode, or `tailnet`: the sharing Machine's own Tailscale Serve route. */
export const LocalServicePublicExposureModeV1Schema = lazyZodSchema(() => z.enum([...LOCAL_SERVICE_HOME_EXPOSURE_MODES_V1, 'tailnet']));
export type LocalServicePublicExposureModeV1 = z.infer<typeof LocalServicePublicExposureModeV1Schema>;

/** The longest a tailnet share lasts when the Home configures no maximum: what its admission allows and the sheet offers. */
export const DEFAULT_LOCAL_SERVICE_TAILNET_SHARE_MAX_TTL_MS_V1 = 24 * 60 * 60 * 1000;

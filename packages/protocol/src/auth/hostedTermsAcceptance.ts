import { z } from '../zodRuntimePolicy.js';

/** Version of the published Happier Cloud Terms of Service accepted during signup. */
export const HAPPIER_CLOUD_TERMS_VERSION = '2026-12-06' as const;

export const HostedTermsAcceptanceSchema = z.strictObject({
  version: z.literal(HAPPIER_CLOUD_TERMS_VERSION),
});

export type HostedTermsAcceptance = z.infer<typeof HostedTermsAcceptanceSchema>;

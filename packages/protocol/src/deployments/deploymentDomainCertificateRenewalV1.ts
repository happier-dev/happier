import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentTimestampV1Schema as timestamp } from './deploymentIdentifiersV1.js';

/** The selected TLS Machine exposes finite facts. Native log bytes stay local. */
export const DeploymentDomainCertificateRenewalObservationV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('unknown'), errorCode: z.optional(z.string()) }),
    z.strictObject({ kind: z.literal('observed'), observedAt: timestamp, lastAttemptAt: z.nullable(timestamp),
        failureCode: z.nullable(z.literal('certificate_renewal_failed')),
        currentLeaf: z.nullable(z.strictObject({ fingerprint256: z.string(), notBefore: timestamp, notAfter: timestamp })) }),
]));
export type DeploymentDomainCertificateRenewalObservationV1 = z.infer<typeof DeploymentDomainCertificateRenewalObservationV1Schema>;

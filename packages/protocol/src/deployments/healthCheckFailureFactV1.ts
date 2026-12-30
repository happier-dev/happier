import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import type { HealthCheckCauseV1 } from './healthCheckV1.js';

const endpointReason = lazyZodSchema(() => z.enum([
    'timeout', 'connection', 'connection_failed', 'connection_reset', 'tls',
    'dns', 'dns_missing', 'dns_mismatch', 'http_port_blocked', 'certificate_renewal_failed',
]));

/** The part of a failed observation suitable for an Inbox or remote alert. */
export const HealthCheckFailureFactV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('http'), httpStatus: z.number().check(z.int()), expectStatus: z.number().check(z.int()) }),
    z.strictObject({ kind: z.literal('keyword') }),
    z.strictObject({ kind: z.literal('certificate'), notAfter: z.number(), notBefore: z.optional(z.number()) }),
    z.strictObject({ kind: z.literal('endpoint'), reason: endpointReason }),
]));
export type HealthCheckFailureFactV1 = z.infer<typeof HealthCheckFailureFactV1Schema>;

/** Never copy arbitrary cause strings, request details, or response evidence. */
export function projectHealthCheckFailureFactV1(
    cause: HealthCheckCauseV1 | undefined,
): HealthCheckFailureFactV1 | undefined {
    if (!cause) return;
    const { httpStatus, expectStatus, keywordMatched, notAfter, notBefore } = cause;
    if (httpStatus !== undefined && expectStatus !== undefined && httpStatus !== expectStatus) {
        return { kind: 'http', httpStatus, expectStatus };
    }
    if (keywordMatched === false) return { kind: 'keyword' };
    if (cause.kind === 'certificate' && notAfter !== undefined) {
        return { kind: 'certificate', notAfter, ...(notBefore === undefined ? {} : { notBefore }) };
    }
    const reason = endpointReason.safeParse(cause.reason);
    if (reason.success) return { kind: 'endpoint', reason: reason.data };
}

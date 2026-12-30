import { HomeApplicationOriginV1Schema } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { HomeEnrollmentCarrierFailureV1Schema } from '@happier-dev/protocol/ssh/commandFailure';
import { z } from 'zod/mini';

const featuresFailureSchema = z.strictObject({
  status: z.literal('error'),
  reason: z.enum(['network', 'timeout', 'response_status']),
  httpStatus: z.optional(z.int()),
  transportCategory: z.optional(z.literal('tls_error')),
});

const gatewayUrlSchema = z.pipe(HomeApplicationOriginV1Schema, z.string().check(z.refine((url) =>
  url.startsWith('https://') && new URL(url).href.replace(/\/+$/u, '') === url
)));

const directHomeQrResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('carrier_failed'),
    reason: z.enum(['unavailable', 'fail_closed']),
    carrierFailure: HomeEnrollmentCarrierFailureV1Schema,
    cause: z.optional(featuresFailureSchema),
    gatewayUrl: z.optional(gatewayUrlSchema),
  }),
  z.strictObject({ kind: z.literal('features_failed'), cause: featuresFailureSchema }),
  z.strictObject({ kind: z.literal('completed'), requestedDeviceLabel: z.nullable(z.string()) }),
  z.strictObject({ kind: z.enum(['cancelled', 'expired', 'invalid_request', 'update_required', PAIRING_CONTENT_RELINK_REQUIRED]) }),
  z.strictObject({ kind: z.literal('failed'), status: z.number().check(z.refine((status) => Number.isInteger(status) && status >= 0)) }),
]);

export type DirectHomeQrResult = Readonly<z.infer<typeof directHomeQrResultSchema>>;

export function parseDirectHomeQrResult(value: unknown): DirectHomeQrResult | null {
  const result = directHomeQrResultSchema.safeParse(value);
  return result.success ? result.data : null;
}

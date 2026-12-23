import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';

import {
  normalizeServerIdentityIdCapability,
  SERVER_IDENTITY_ID_PATTERN,
} from '../features/payload/capabilities/serverIdentityCapabilities.js';
import { HomeApplicationOriginV1Schema } from './homeApplicationOriginV1.js';
import {
  IrohEndpointDescriptorV1Schema,
  IrohRelayUrlsV1Schema,
} from '../connectivity/iroh/endpointDescriptorV1.js';

export const ACCOUNT_DIRECTORY_MAX_ENDPOINTS = 16;
export { ACCOUNT_DIRECTORY_MAX_LABEL_UTF8_BYTES } from './accountDirectoryLimits.js';

const ServerIdentityIdSchema = lazyZodSchema(() => (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform(normalizeServerIdentityIdCapability), z.string().check(z.trim(), z.minLength(1), z.maxLength(64), z.regex(SERVER_IDENTITY_ID_PATTERN))));
const PositiveRevisionSchema = lazyZodSchema(() => z.number().check(z.int(), z.positive(), z.maximum(Number.MAX_SAFE_INTEGER)));

// The Iroh endpoint sub-descriptor is owned by the shared connectivity module
// (`connectivity/iroh/endpointDescriptorV1.ts`); the union variant below
// composes it without redefining the wire shape.
const HttpsEndpointDescriptorV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('https'),
  url: HomeApplicationOriginV1Schema,
}));

export const HomeConnectionEndpointV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  HttpsEndpointDescriptorV1Schema,
  // Extend keeps the canonical schema's strict/unknown-field rejection while
  // adding the outer endpoint-union discriminant.
  z.extend(IrohEndpointDescriptorV1Schema, { kind: z.literal('iroh') }),
]));
export type HomeConnectionEndpointV1 = z.infer<typeof HomeConnectionEndpointV1Schema>;

export const HomeConnectionDescriptorV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  homeServerIdentityId: ServerIdentityIdSchema,
  canonicalServerUrl: HomeApplicationOriginV1Schema,
  revision: PositiveRevisionSchema,
  endpoints: z.array(HomeConnectionEndpointV1Schema).check(z.minLength(1), z.maxLength(ACCOUNT_DIRECTORY_MAX_ENDPOINTS)),
  machineRelayUrls: z.optional(IrohRelayUrlsV1Schema),
}));
export type HomeConnectionDescriptorV1 = z.infer<typeof HomeConnectionDescriptorV1Schema>;

/** Device-persisted read projection only; live descriptor admission remains strict. */
export const StoredHomeConnectionDescriptorV1Schema = createStoredReadSchema(HomeConnectionDescriptorV1Schema);

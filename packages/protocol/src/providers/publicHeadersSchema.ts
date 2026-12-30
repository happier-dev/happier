import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { normalizeProviderPublicHeaders, providerPublicHeaderValuesAreSendable, PROVIDER_PUBLIC_HEADER_VALUE_ENCODING_ERROR } from './safety/headers.js';

export const ProviderPublicHeadersV1Schema = lazyZodSchema(() => {
  const headers = z.record(z.string(), z.string());
  function parse(value: Record<string, string>, context: z.core.ParsePayload<Record<string, string>>): Record<string, string> {
    try {
      return normalizeProviderPublicHeaders(value);
    } catch (error) {
      context.issues.push({ code: 'custom', message: error instanceof Error ? error.message : 'Invalid public headers', input: value });
      return z.NEVER;
    }
  }
  return z.codec(headers, headers, { decode: parse, encode: parse });
});

export const ProviderSendablePublicHeadersV1Schema = lazyZodSchema(() =>
  ProviderPublicHeadersV1Schema.check(z.refine(
    providerPublicHeaderValuesAreSendable,
    PROVIDER_PUBLIC_HEADER_VALUE_ENCODING_ERROR,
  )));

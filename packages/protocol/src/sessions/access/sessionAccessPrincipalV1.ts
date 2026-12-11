import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { AccountDisplayProfileV1BaseSchema, readAccountNameFromLegacyProfileV1 } from '../../account/accountDisplayProfileV1.js';

/** An authorized Session projection's neutral Account identity, never a social profile. */
export const SessionAccessAccountSummaryV1Schema = lazyZodSchema(() => {
  const input = z.strictObject({
    ...AccountDisplayProfileV1BaseSchema.shape,
    kind: z.literal('account'),
    accountId: z.string().check(z.minLength(1)),
  });
  const normalize = (profile: z.output<typeof input>) => ({
    ...profile,
    name: readAccountNameFromLegacyProfileV1(profile),
  });
  return z.codec(
    input,
    z.strictObject({
      ...AccountDisplayProfileV1BaseSchema.shape,
      name: z.nullable(z.string()),
      kind: z.literal('account'),
      accountId: z.string().check(z.minLength(1)),
    }),
    { decode: normalize, encode: normalize },
  );
});
export type SessionAccessAccountSummaryV1 = z.infer<typeof SessionAccessAccountSummaryV1Schema>;

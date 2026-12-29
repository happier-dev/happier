import { FEATURES_RESPONSE_MAX_UTF8_BYTES_V1 } from '../features/payload/responseLimits.js';
import { TeamIdentityProviderKindV1Schema } from '../teams/identity/connection.js';
import { z } from '../zodRuntimePolicy.js';

/** The shared public pre-auth metadata resource ceiling. */
export const AUTH_ENTRY_RESPONSE_MAX_UTF8_BYTES_V1 = FEATURES_RESPONSE_MAX_UTF8_BYTES_V1;
const AUTH_ENTRY_UTF8_ENCODER = new TextEncoder();

export function boundedAuthEntryString(schema: z.ZodMiniString): z.ZodMiniType<string> {
  return schema.check(z.maxLength(AUTH_ENTRY_RESPONSE_MAX_UTF8_BYTES_V1), z.superRefine((value, context) => {
      if (AUTH_ENTRY_UTF8_ENCODER.encode(value).byteLength > AUTH_ENTRY_RESPONSE_MAX_UTF8_BYTES_V1) {
        context.addIssue({ code: "custom", message: 'Auth entry string exceeds response byte budget' });
      }
    }));
}

/**
 * The safe public descriptor of one provider choice (teams-lane-03/01 §10.2).
 * These are the Home's own projected values: a client renders them and never
 * recreates or discards them for a dynamic provider. Internal catalog source,
 * ownership, revisions, secret health and permissions are never carried.
 */
export const AuthEntryProviderPresentationV1Schema = z.strictObject({
  displayName: boundedAuthEntryString(z.string().check(z.trim(), z.minLength(1))),
  iconHint: z.optional(z.nullable(boundedAuthEntryString(z.string().check(z.trim(), z.minLength(1))))),
  /** Present only for an identity provider from the catalog; native methods have none. */
  providerKind: z.optional(TeamIdentityProviderKindV1Schema),
  connectButtonColor: z.optional(z.nullable(boundedAuthEntryString(z.string().check(z.trim(), z.minLength(1))))),
  supportsProfileBadge: z.optional(z.boolean()),
});
export type AuthEntryProviderPresentationV1 = z.infer<typeof AuthEntryProviderPresentationV1Schema>;

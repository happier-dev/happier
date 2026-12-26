import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { HostedTermsAcceptanceSchema } from '../../auth/hostedTermsAcceptance.js';
import { SavedSecretResourceIdV1Schema as ResourceIdSchema } from './savedSecretReferenceV1.js';
import { SavedSecretResourceStoredContentV1Schema } from './savedSecretResourceContentSchemaV1.js';
import { SavedSecretResourceRecipientEnvelopeInputV1Schema } from './savedSecretResourceUpdateInputV1.js';

export const GrantIdSchema = lazyZodSchema(() => z.string().check(z.minLength(1)));

export const SharedSavedSecretCreateInputV1Schema = lazyZodSchema(() => z.strictObject({
  resourceId: ResourceIdSchema,
  displayName: z.string().check(z.minLength(1), z.maxLength(100)),
  kind: z.enum(['apiKey', 'token', 'password', 'other']),
  encryptionMode: z.enum(['plain', 'e2ee']),
  storedContent: SavedSecretResourceStoredContentV1Schema,
  accountGrants: z.optional(z.array(GrantIdSchema)),
  teamGrants: z.optional(z.array(GrantIdSchema)),
  groupGrants: z.optional(z.array(GrantIdSchema)),
  keyEnvelopes: z.optional(z.array(SavedSecretResourceRecipientEnvelopeInputV1Schema)),
  termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
}));

export type SharedSavedSecretCreateInputV1 = z.infer<typeof SharedSavedSecretCreateInputV1Schema>;

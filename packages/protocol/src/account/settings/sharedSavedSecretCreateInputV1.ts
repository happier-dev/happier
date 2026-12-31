import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { QualifiedConnectedAccountCredentialUpdateV4Schema } from '../../connect/qualifiedConnectedAccountCredentialMutationV4.js';
import { HostedTermsAcceptanceSchema } from '../../auth/hostedTermsAcceptance.js';
import { SavedSecretResourceIdV1Schema as ResourceIdSchema } from './savedSecretReferenceV1.js';
import { SavedSecretResourceStoredContentV1Schema } from './savedSecretResourceContentSchemaV1.js';
import { SavedSecretDisplayNameV1Schema, SavedSecretResourceRecipientEnvelopeInputV1Schema } from './savedSecretResourceUpdateInputV1.js';

export const GrantIdSchema = lazyZodSchema(() => z.string().check(z.minLength(1)));

export const SharedSavedSecretCreateInputV1Schema = lazyZodSchema(() => z.strictObject({
  resourceId: ResourceIdSchema,
  displayName: z.optional(SavedSecretDisplayNameV1Schema),
  kind: z.enum(['apiKey', 'token', 'password', 'other']),
  encryptionMode: z.enum(['plain', 'e2ee']),
  storedContent: SavedSecretResourceStoredContentV1Schema,
  accountGrants: z.optional(z.array(GrantIdSchema)),
  teamGrants: z.optional(z.array(GrantIdSchema)),
  groupGrants: z.optional(z.array(GrantIdSchema)),
  keyEnvelopes: z.optional(z.array(SavedSecretResourceRecipientEnvelopeInputV1Schema)),
  termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
}).check(z.refine(input => (input.encryptionMode === 'e2ee' && input.storedContent.t === 'encrypted') || input.displayName !== undefined, {
  path: ['displayName'],
  message: 'A plain Saved Secret requires a display name',
})));

export const SharedSavedSecretCreateActionInputV1Schema = lazyZodSchema(() => z.safeExtend(SharedSavedSecretCreateInputV1Schema, {
  brokerCredentialTransfer: z.optional(z.pick(QualifiedConnectedAccountCredentialUpdateV4Schema, {
    ref: true, authenticationModeId: true, content: true, metadata: true,
    expectedCredentialRevision: true, expectedConfigurationRevision: true,
  })),
}));

export type CloudSessionBrokerCredentialTransferV1 =
  NonNullable<z.infer<typeof SharedSavedSecretCreateActionInputV1Schema>['brokerCredentialTransfer']>;

export type SharedSavedSecretCreateInputV1 = z.infer<typeof SharedSavedSecretCreateInputV1Schema>;

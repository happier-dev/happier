import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SignedBrokerWithdrawalV1Schema } from '../../broker/brokerJobV1.js';
import { HostedTermsAcceptanceSchema } from '../../auth/hostedTermsAcceptance.js';
import { SavedSecretResourceRecipientEnvelopeV1Schema } from './savedSecretCatalogV1.js';
import { SavedSecretResourceExistingEnvelopeV1Schema } from './savedSecretResourceContentSchemaV1.js';
import { SavedSecretResourceIdV1Schema as ResourceIdSchema } from './savedSecretReferenceV1.js';

export const SavedSecretResourceRecipientEnvelopeInputV1Schema = lazyZodSchema(() => z.strictObject({
  recipientAccountId: z.string().check(z.minLength(1)),
  ...SavedSecretResourceRecipientEnvelopeV1Schema.shape,
}));

export const SAVED_SECRET_DISPLAY_NAME_MAX_LENGTH_V1 = 100;
export const SavedSecretDisplayNameV1Schema = lazyZodSchema(() =>
  z.string().check(z.minLength(1), z.maxLength(SAVED_SECRET_DISPLAY_NAME_MAX_LENGTH_V1)));

const savedSecretUpdateShape = () => ({
  resourceId: ResourceIdSchema,
  expectedRevision: z.number().check(z.int(), z.nonnegative()),
  displayName: z.optional(SavedSecretDisplayNameV1Schema),
  kind: z.enum(['apiKey', 'token', 'password', 'other']),
  storedContent: SavedSecretResourceExistingEnvelopeV1Schema,
  /**
   * Explicit owner mode conversion (plan 10.08 §10.5/§11.0). Absent keeps the
   * resource's current mode, so rename and value rotation are unchanged; the
   * submitted `storedContent` must always match the resulting mode.
   */
  toMode: z.optional(z.enum(['plain', 'e2ee'])),
  /** Owner and current-recipient envelopes for a Plain to E2EE conversion. */
  keyEnvelopes: z.optional(z.array(SavedSecretResourceRecipientEnvelopeInputV1Schema)),
  termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
});
const requirePlainDisplayName = z.refine<Readonly<{ storedContent: { t: string }; displayName?: string }>>(input =>
  input.storedContent.t === 'encrypted' || input.displayName !== undefined, {
  path: ['displayName'],
  message: 'A plain Saved Secret requires a display name',
});
export const SavedSecretContentUpdateInputV1Schema = lazyZodSchema(() => z.strictObject(
  savedSecretUpdateShape(),
).check(requirePlainDisplayName));
export const SharedSavedSecretUpdateInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...savedSecretUpdateShape(),
  brokerWithdrawal: z.optional(SignedBrokerWithdrawalV1Schema),
}).check(requirePlainDisplayName));
export type SharedSavedSecretUpdateInputV1 = z.infer<typeof SharedSavedSecretUpdateInputV1Schema>;

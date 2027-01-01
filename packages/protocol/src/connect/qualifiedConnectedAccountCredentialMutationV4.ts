import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';

import { StoredJsonContentEnvelopeSchema } from '../storage/storedJsonContentEnvelope.js';
import { SavedSecretContentUpdateInputV1Schema } from '../account/settings/savedSecretResourceUpdateInputV1.js';
import { ConnectedAccountDirectExportContractV1Schema } from './pluginConnectedAccountAuthenticationV2.js';
import { ConnectedServiceCredentialRevisionV1Schema } from './connectedServiceSchemas.js';
import { QualifiedConnectedAccountRefSchema } from './qualifiedConnectedAccountPersistence.js';
import {
  QualifiedConnectedAccountConfigurationRevisionV4Schema,
  QualifiedConnectedAccountCredentialMetadataV4Schema,
  QualifiedConnectedAccountModeIdV4Schema,
} from './qualifiedConnectedAccountProjectionsV4.js';

const RevisionSchema =
  QualifiedConnectedAccountConfigurationRevisionV4Schema;
const ModeIdSchema = QualifiedConnectedAccountModeIdV4Schema;
const ModeIdZodSchema = asProtocolZod(ModeIdSchema);

const QualifiedConnectedAccountCredentialMutationCommonV4Shape = {
  ref: asProtocolZod(QualifiedConnectedAccountRefSchema),
  authenticationModeId: ModeIdZodSchema,
  content: StoredJsonContentEnvelopeSchema,
  metadata: QualifiedConnectedAccountCredentialMetadataV4Schema,
  directExportContract: z.optional(z.nullable(ConnectedAccountDirectExportContractV1Schema)),
  /**
   * Server-visible custody fact (ids only, no material): the Saved Secret
   * resources this credential references. Omission on an update retains the
   * stored set; legacy readers refuse a referencing credential with their
   * released typed unsupported-format result.
   */
  savedSecretResourceIds: z.optional(z.array(z.string().check(z.minLength(1), z.maxLength(128))).check(z.maxLength(64),
    z.refine(ids => new Set(ids).size === ids.length, 'Saved Secret resource ids must be unique'))),
  /** Selected-reference admission operands for this write; never persisted. */
  savedSecretRevisions: z.optional(z.array(z.strictObject({ resourceId: z.string().check(z.minLength(1)),
    expectedRevision: z.number().check(z.int(), z.positive()) }))),
  contributionContractVersion: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(512))),
  reconnect: z.optional(z.strictObject({
    allowProviderIdentityChange: z._default(z.optional(z.boolean()), false),
  })),
  refreshLeaseOwnerId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
} as const;

export const QualifiedConnectedAccountCredentialCreateV4Schema = lazyZodSchema(() => z.strictObject({
  ...QualifiedConnectedAccountCredentialMutationCommonV4Shape,
  expectedCredentialRevision: z.null(),
  initialConfiguration: z.optional(z.strictObject({
    expectedConfigurationRevision: z.null(),
    replacementContentEnvelope: StoredJsonContentEnvelopeSchema,
  })),
}));

export const QualifiedConnectedAccountCredentialUpdateV4Schema = lazyZodSchema(() => z.strictObject({
  ...QualifiedConnectedAccountCredentialMutationCommonV4Shape,
  expectedCredentialRevision: ConnectedServiceCredentialRevisionV1Schema,
  expectedConfigurationRevision: z.nullable(RevisionSchema),
  /**
   * New content for Saved Secret resources this credential already holds. The
   * Home applies them in the credential's own transaction, so an edit that loses
   * the credential revision CAS leaves the held keys unchanged; never persisted.
   */
  savedSecretResourceUpdates: z.optional(z.array(SavedSecretContentUpdateInputV1Schema).check(z.minLength(1), z.maxLength(64),
    z.refine(updates => new Set(updates.map(update => update.resourceId)).size === updates.length,
      'Saved Secret resource updates must be unique'))),
}));

export const QualifiedConnectedAccountCredentialMutationV4Schema = lazyZodSchema(() => z.union([
  QualifiedConnectedAccountCredentialCreateV4Schema,
  QualifiedConnectedAccountCredentialUpdateV4Schema,
]));

/** Only the selected Account re-seal uses the released ciphertext as its first revision fence. */
export const QualifiedConnectedAccountCredentialResealV4Schema = lazyZodSchema(() => z.strictObject({
  ref: QualifiedConnectedAccountCredentialMutationCommonV4Shape.ref,
  authenticationModeId: ModeIdZodSchema,
  content: StoredJsonContentEnvelopeSchema,
  metadata: QualifiedConnectedAccountCredentialMetadataV4Schema,
  expectedCredentialRevision: z.null(),
  expectedConfigurationRevision: z.nullable(RevisionSchema),
  expectedLegacyCiphertext: z.string().check(z.minLength(1)),
}));

export const QualifiedConnectedAccountCredentialWriteV4Schema = lazyZodSchema(() => z.union([
  QualifiedConnectedAccountCredentialMutationV4Schema,
  QualifiedConnectedAccountCredentialResealV4Schema,
]));

export const QualifiedConnectedAccountCredentialMutationSuccessV4Schema =
  createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    success: z.literal(true),
    credentialRevision: ConnectedServiceCredentialRevisionV1Schema,
    configurationRevision: z.nullable(RevisionSchema),
  })));

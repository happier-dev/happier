import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { WorkflowRunReportFileIdV1Schema } from '../workflows/workflowRunStorageV1.js';
import { AccountPqCurrentBindingProofSchema } from '../crypto/accountPqCurrentBinding.js';
import {
  AccountEncryptionMigrateRequestBindingDigestV1Schema,
  type AccountEncryptionMigrateRequestBindingDigestV1,
} from './encryptionMigrateBindingDigestV1.js';
export {
  AccountEncryptionMigrateRequestBindingDigestV1Schema,
  type AccountEncryptionMigrateRequestBindingDigestV1,
};
import { AccountEncryptionOffCiphertextSchema } from './encryptionMode.js';
import { BROKER_SIGNER_CHANGE_UNDELIVERED_V1, BrokerSignerChangeDeliveryV1Schema, SignedBrokerSignerChangeV1Schema } from '../broker/brokerJobV1.js';
import { maxCodeUnits } from '../strings/maxCodeUnits.js';
import { AccountEncryptionMigrateDiscussionsDirectiveV1Schema } from '../discussions/accountEncryptionMigration.js';
import {
  ArtifactActionTriggerDefinitionsAccountEncryptionMigrationReplacementV1Schema,
  ArtifactDesignBuildAccountEncryptionMigrationReplacementV1Schema,
  ArtifactReviewGraphAccountEncryptionMigrationReplacementV1Schema,
} from '../artifacts/artifactAccountEncryptionMigrationV1.js';
import { ArtifactKeyHandoffRequiredResponseV1Schema } from '../artifacts/artifactOwnerV1.js';
import * as zMini from '../zodRuntimePolicy.js';
import { zodSchemaToJsonSchemaObject } from '../actions/actionInputJsonSchema.js';
import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';
import { AccountEncryptionMigrateConnectedConfigurationsDirectiveV1Schema, AccountEncryptionMigrateConnectedPurposesDirectiveV1Schema,
  AccountEncryptionMigrateConnectedConfigurationsResultV1Schema, AccountEncryptionMigrateConnectedPurposesResultV1Schema,
  type AccountEncryptionMigrateConnectedConfigurationsDirectiveV1, type AccountEncryptionMigrateConnectedPurposesDirectiveV1,
} from '../connect/connectedAccountCatalogSchemasV1.js';
import { z } from '../zodRuntimePolicy.js';
import { ArtifactBlobAccountEncryptionStageV1Schema } from '../artifacts/artifactBinaryV1.js';
import { classifyAccountJsonKvModeKey } from './accountJsonKv.js';
import { AuthoringMemoryContentV1Schema, AuthoringMemoryKeyV1Schema, AuthoringMemoryRowV1Schema, assertAuthoringMemoryValueForKeyV1 } from './authoringMemory.js';
import { AccountEncryptionMigratePromptLibraryDirectiveV1Schema, AccountEncryptionMigratePromptLibraryResultV1Schema, type AccountEncryptionMigratePromptLibraryDirectiveV1 } from '../prompts/library/promptLibraryRowsV1.js';
import { AccountEncryptionMigrateSessionFollowRulesDirectiveV1Schema, AccountEncryptionMigrateSessionFollowRulesResultV1Schema,
  type AccountEncryptionMigrateSessionFollowRulesDirectiveV1 } from '../sessions/follow/sessionFollowRuleV1.js';
import { AccountEncryptionMigrateRemoteHostsDirectiveV1Schema, AccountEncryptionMigrateRemoteHostsResultV1Schema,
  type AccountEncryptionMigrateRemoteHostsDirectiveV1 } from '../remoteHosts/remoteHostSchemasV1.js';
import { AccountEncryptionMigrateNotificationChannelsDirectiveV1Schema, AccountEncryptionMigrateNotificationChannelsResultV1Schema,
  type AccountEncryptionMigrateNotificationChannelsDirectiveV1 } from './settings/notificationChannelRecordV1.js';
import { AccountEncryptionMigrateConnectedPresentationDirectiveV1Schema, AccountEncryptionMigrateConnectedPresentationResultV1Schema,
  AccountEncryptionMigrateConnectedAcknowledgementsDirectiveV1Schema, AccountEncryptionMigrateConnectedAcknowledgementsResultV1Schema,
  type AccountEncryptionMigrateConnectedPresentationDirectiveV1, type AccountEncryptionMigrateConnectedAcknowledgementsDirectiveV1,
} from '../connect/connectedAccountPresentationSchemasV1.js';
import { ProviderConnectionsMigrationContentV1Schema } from '../providers/connections/catalogSchemasV1.js';
import { AccountEncryptionMigrateMcpServerCatalogDirectiveV1Schema, AccountEncryptionMigrateMcpServerCatalogResultV1Schema,
  type AccountEncryptionMigrateMcpServerCatalogDirectiveV1 } from '../mcp/servers/catalogSchemasV1.js';
import { AccountEncryptionMigrateAcpCatalogDirectiveV1Schema, AccountEncryptionMigrateAcpCatalogResultV1Schema, type AccountEncryptionMigrateAcpCatalogDirectiveV1 } from '../acp/catalog/catalogSchemasV1.js';
import { WorkspaceExecutionConfigContentV1Schema, WorkspaceExecutionConfigRowIdV1Schema, WorkspaceExecutionConfigRowV1Schema } from '../workspaces/workspaceExecutionConfigRowV1.js';
import { ProjectAccountRowContentV1Schema, ProjectAccountRowKeyV1Schema, ProjectAccountRowV1Schema, buildProjectAccountRowPhysicalKeyV1 } from '../projects/projectAccountRowsV1.js';
import { AccountEncryptionMigrateProfileRowsDirectiveSchema, AccountEncryptionMigrateProfileRowsResultSchema } from '../profiles/profileRecordSchemaV1.js';
import { PROJECT_WORKFLOW_TRUST_PURPOSE_V1, ProjectTrustContentV1Schema, ProjectTrustInventoryRowV1Schema,
  ProjectWorkflowTrustContentV1Schema, QualifiedProjectTrustProjectV1Schema } from '../workspaces/projectSetup/projectTrustRowV1.js';
import { ArtifactRecipientKeyEnvelopesV1Schema } from '../artifacts/artifactAccessV1.js';
import { ItemShareAudienceV1Schema } from '../teams/itemShareRecordV1.js';
import { ResourceAccessRecipientCensusV1Schema, ResourceRecipientKeyEnvelopesV1Schema } from '../teams/resourceGrantAccessV1.js';
import { ArtifactQuotaExceededV1Schema } from '../artifacts/artifactActionsV1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';

import { AccountEncryptionModeSchema } from '../features/payload/capabilities/encryptionCapabilities.js';
import { AccountPasswordCredentialV1Schema } from '../auth/accountPasswordCredential.js';
import { KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH, type KeyChallengeContinuationV1 } from '../auth/keyChallenge.js';
import { PasswordMutationChallengeProofV1Schema } from '../auth/passwordMutationChallenge.js';
import { AccountExternalAuthProofV1Schema } from '../auth/accountExternalAuthProof.js';
import {
  ConnectedServiceCredentialRecordV1Schema,
  ConnectedServiceCredentialRevisionV1Schema,
  ConnectedServiceIdSchema,
  ConnectedServiceProfileIdSchema,
  SealedConnectedServiceCredentialV1Schema,
} from '../connect/connectedServiceSchemas.js';
import {
  QualifiedConnectedAccountRefSchema,
} from '../connect/qualifiedConnectedAccountPersistence.js';
import {
  QualifiedConnectedAccountCredentialMetadataV4Schema,
} from '../connect/qualifiedConnectedAccountProjectionsV4.js';
import { PluginContributionLocalIdSchema } from '../plugins/contributionIdentity.js';
import { PluginIdSchema } from '../plugins/pluginId.js';
import { PluginAccountStorageEnvelopeV1Schema } from '../plugins/data/accountKvV1.js';
import { PluginAccountSettingsContentV1Schema } from '../plugins/settings/accountSettingsV1.js';
import {
  PluginCollectionContentEnvelopeV1Schema,
  PluginCollectionContractDigestV1Schema,
  PluginCollectionProjectionV1Schema,
  PluginCollectionRevisionV1Schema,
  PluginCollectionRowIdV1Schema,
  PluginCollectionSchemaVersionV1Schema,
} from '../plugins/data/collectionsV1.js';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from './encryptionKeyFingerprintV1.js';
import { StoredJsonContentEnvelopeSchema } from '../storage/storedJsonContentEnvelope.js';
import { SessionOwnerDisplayEnvelopeV1Schema, validateSessionOwnerDisplayEnvelopeForAccountModeV1 } from '../sessions/metadata/sessionDisplaySchemasV1.js';
import {
  SESSION_METADATA_LAYOUT_VERSION_V1,
  SessionOwnerMetadataEnvelopeV1Schema,
} from '../sessions/metadata/sessionMetadataSchemasV1.js';
import { SESSION_ORGANIZATION_MAX_ID_LENGTH, SESSION_ORGANIZATION_MAX_KEY_LENGTH } from '../sessions/organization/constants.js';
import { SessionOrganizationContentEnvelopeSchema } from '../sessions/organization/contentSchemas.js';
import { SessionOrganizationLabelKindSchema } from '../sessions/organization/ordering.js';
import {
  BoundReviewCommentEventSensitiveEnvelopeV1Schema,
  ReviewCommentSensitiveMigrationSourceV1Schema,
} from '../reviews/comments/content.js';
import {
  AutomationOccurrenceEvidenceEqualityTagV1Schema,
} from '../automations/automationOccurrenceV1.js';
import {
  WorkflowInvocationRecordIdSchema,
} from '../workflows/workflowIdsV1.js';
import {
  WorkflowRunDestinationWriteV1Schema,
  WorkflowRunInvocationIndexV1Schema,
  WorkflowRunStoredEnvelopeStringSchema,
} from '../workflows/workflowProgressV1.js';
import { BinaryBlobAccountEncryptionStageV1Schema, BinaryBlobReferenceV1Schema } from '../storage/binaryBlobV1.js';
import { WorkflowRunRecipientCensusResponseV1Schema, WorkflowRunRecipientKeyEnvelopesV1Schema } from '../workflows/workflowRunKeyV1.js';
import { SessionDataKeyEnvelopeBytesV1Schema } from '../sessions/encryption/sessionDataKeyEnvelopes.js';
import {
  AutomationTriggerIdSchema,
  AutomationTriggerRevisionSchema,
} from '../automations/automationTriggerIdentity.js';
import {
  MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES,
} from '../automations/automationStoredContentEnvelopeV1.js';
import { AccountSettingsStoredContentEnvelopeSchema } from './settings/accountSettingsStoredContentEnvelope.js';
import { AccountEncryptionMigrateSavedSecretResourcesDirectiveV1Schema, type AccountEncryptionMigrateSavedSecretResourcesDirectiveV1 } from './settings/savedSecretResourceActionsV1.js';
import { AccountEncryptionMigrateManagedMachinePresetsDirectiveV1Schema, type AccountEncryptionMigrateManagedMachinePresetsDirectiveV1 } from '../machines/managed/managedMachinePresetV1.js';
import { PrivateLabelReadV1Schema, PrivateLabelStoredV1Schema } from '../crypto/privateLabelSchemaV1.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { asProtocolZod, type ProtocolZodSchema } from "../plugins/actions/internalProtocolZodAdapter.js";
import { createProtocolComposableSchema, ProtocolValidationError } from '../plugins/actions/protocolComposableSchema.js';
import {
  SessionDraftRecordV1Schema,
  SessionDraftStoredContentEnvelopeV1Schema,
} from '../drafts/sessionDrafts.js';
import {
  AccountOwnedDraftAddressV2Schema,
  canonicalSessionDraftAddressV2,
  SessionDraftRecordV2Schema,
  SessionDraftStoredContentEnvelopeV2Schema,
} from '../drafts/sessionDraftsV2.js';

export {
  computeAccountEncryptionMigrateKeyFingerprintV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
} from './encryptionKeyFingerprintV1.js';

const NonNegativeSafeIntegerSchema =
  lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));

/** Project the incumbent catalog parser through the existing neutral composition seam. */
function accountEncryptionCatalogProtocolSchema<TSchema extends z.core.$ZodType>(
  schema: TSchema & { safeParse(value: unknown): z.core.util.SafeParseResult<z.output<TSchema>> },
) {
  return lazyDefinition(() => createProtocolComposableSchema<z.input<TSchema>, z.output<TSchema>>(
    zodSchemaToJsonSchemaObject(schema, { target: 'draft-7' }),
    input => {
      const parsed = schema.safeParse(input);
      return parsed.success ? { success: true, data: parsed.data } : {
        success: false,
        error: new ProtocolValidationError(parsed.error.issues.map(issue => ({
          code: issue.code, message: issue.message,
          path: issue.path.filter(part => typeof part === 'string' || typeof part === 'number'),
        }))),
      };
    },
  ));
}

export const AccountEncryptionMigrateProviderConnectionsDirectiveV1Schema = lazyZodSchema(() => z.strictObject({
  expectedRevision: NonNegativeSafeIntegerSchema,
  content: zMini.nullable(ProviderConnectionsMigrationContentV1Schema),
}));
export type AccountEncryptionMigrateProviderConnectionsDirectiveV1 = z.infer<typeof AccountEncryptionMigrateProviderConnectionsDirectiveV1Schema>;
export const AccountEncryptionMigrateProviderConnectionsResultV1Schema = lazyZodSchema(() => z.strictObject({
  row: z.nullable(z.strictObject({ revision: NonNegativeSafeIntegerSchema, content: zMini.nullable(ProviderConnectionsMigrationContentV1Schema) })),
}));
export type AccountEncryptionMigrateProviderConnectionsResultV1 = z.infer<typeof AccountEncryptionMigrateProviderConnectionsResultV1Schema>;

export const AccountEncryptionMigrateToModeSchema = AccountEncryptionModeSchema;
export type AccountEncryptionMigrateToMode = z.infer<
  typeof AccountEncryptionMigrateToModeSchema
>;

const AccountEncryptionMigrateUnsignedKeyProofShape = {
  v: z.literal(1),
  publicKey: z.string().check(z.minLength(1), z.maxLength(4096)),
  contentPublicKey: z.optional(z.string().check(z.minLength(1), z.maxLength(4096))),
  contentPublicKeySig: z.optional(z.string().check(z.minLength(1), z.maxLength(4096))),
} as const;

function refineAccountEncryptionMigrateContentKeyBinding(
  value: {
    contentPublicKey?: string;
    contentPublicKeySig?: string;
  },
  ctx: z.core.$RefinementCtx,
): void {
    const hasContentKey = typeof value.contentPublicKey === 'string';
    const hasContentSig = typeof value.contentPublicKeySig === 'string';
    if (hasContentKey !== hasContentSig) {
      ctx.addIssue({
        code: "custom",
        message:
          'contentPublicKey and contentPublicKeySig must be provided together',
      });
    }
}

export const AccountEncryptionMigrateUnsignedKeyProofSchema = lazyZodSchema(() => z.strictObject(AccountEncryptionMigrateUnsignedKeyProofShape).check(z.superRefine(refineAccountEncryptionMigrateContentKeyBinding)));
export type AccountEncryptionMigrateUnsignedKeyProof = z.infer<
  typeof AccountEncryptionMigrateUnsignedKeyProofSchema
>;

export const AccountEncryptionMigrateKeyProofSchema = lazyZodSchema(() => z.union([
  z.strictObject({
    ...AccountEncryptionMigrateUnsignedKeyProofShape,
    signature: z.string().check(z.minLength(1), z.maxLength(4096)),
  }).check(z.superRefine(refineAccountEncryptionMigrateContentKeyBinding)),
  z.strictObject({
    ...AccountEncryptionMigrateUnsignedKeyProofShape,
    proofSuite: z.literal('ml-dsa-65'),
    challengeId: z.string().check(z.minLength(1), z.maxLength(128)),
    signature: z.string().check(z.length(KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH)),
  }).check(z.superRefine(refineAccountEncryptionMigrateContentKeyBinding)),
]));

export function createAccountEncryptionMigrationContinuationV1(digest: string): KeyChallengeContinuationV1 {
  return {
    kind: 'account_encryption_migration',
    digest: AccountEncryptionMigrateRequestBindingDigestV1Schema.parse(digest)
      .slice(ACCOUNT_ENCRYPTION_MIGRATE_REQUEST_BINDING_DIGEST_V1_PREFIX.length),
  };
}

export type AccountEncryptionMigrateKeyProof = z.infer<
  typeof AccountEncryptionMigrateKeyProofSchema
>;

const ConnectedServiceCredentialMetadataSchema = lazyZodSchema(() => z.strictObject({
    kind: z.enum(['oauth', 'token']),
    providerEmail: z.optional(z.nullable(z.string().check(z.minLength(1)))),
    providerAccountId: z.optional(z.nullable(z.string().check(z.minLength(1)))),
    expiresAt: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative()))),
  }));

const ConnectedServiceCredentialMigrationItemShape = {
  serviceId: ConnectedServiceIdSchema,
  profileId: ConnectedServiceProfileIdSchema,
  kind: z.enum(['plain', 'sealed']),
  record: zMini.optional(ConnectedServiceCredentialRecordV1Schema),
  sealed: zMini.optional(SealedConnectedServiceCredentialV1Schema),
  metadata: z.optional(ConnectedServiceCredentialMetadataSchema),
} as const;

function refineConnectedServiceCredentialMigrationItem(
  value: z.infer<
    z.ZodMiniObject<typeof ConnectedServiceCredentialMigrationItemShape>
  >,
  ctx: z.core.$RefinementCtx,
): void {
    if (value.kind === 'plain') {
      if (!value.record) {
        ctx.addIssue({
          code: "custom",
          message: 'record is required for plain migrations',
        });
      }
      if (value.sealed) {
        ctx.addIssue({
          code: "custom",
          message: 'sealed must not be provided for plain migrations',
        });
      }
    } else {
      if (!value.sealed) {
        ctx.addIssue({
          code: "custom",
          message: 'sealed is required for sealed migrations',
        });
      }
      if (value.record) {
        ctx.addIssue({
          code: "custom",
          message: 'record must not be provided for sealed migrations',
        });
      }
    }
}

const ConnectedServiceCredentialMigrationItemSchema = lazyZodSchema(() => z.strictObject({
    ...ConnectedServiceCredentialMigrationItemShape,
    expectedCredentialRevision:
      ConnectedServiceCredentialRevisionV1Schema,
  }).check(z.superRefine(refineConnectedServiceCredentialMigrationItem)));

const QualifiedConnectedAccountCredentialMigrationItemSchema = lazyZodSchema(() => z.strictObject({
  ref: asProtocolZod(QualifiedConnectedAccountRefSchema),
  expectedCredentialRevision: ConnectedServiceCredentialRevisionV1Schema,
  expectedConfigurationRevision:
    z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(128))),
  authenticationModeId: asProtocolZod(PluginContributionLocalIdSchema),
  replacementCredentialContentEnvelope: StoredJsonContentEnvelopeSchema,
  replacementConfigurationContentEnvelope:
    zMini.optional(StoredJsonContentEnvelopeSchema),
  metadata: QualifiedConnectedAccountCredentialMetadataV4Schema,
}).check(z.superRefine((item, context) => {
  if (
    (item.expectedConfigurationRevision === null)
    !== (item.replacementConfigurationContentEnvelope === undefined)
  ) {
    context.addIssue({
      code: 'custom',
      path: ['replacementConfigurationContentEnvelope'],
      message:
        'Qualified configuration replacement must exactly match the existing sidecar',
    });
  }
})));

export const AccountEncryptionMigrateConnectedServicesDirectiveSchema =
  lazyZodSchema(() => z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('assert_empty') }),
    z.strictObject({ action: z.literal('clear') }),
    z.strictObject({
        action: z.literal('migrate'),
        credentials:
          z._default(z.array(ConnectedServiceCredentialMigrationItemSchema), []),
        qualifiedCredentials:
          z._default(z.array(QualifiedConnectedAccountCredentialMigrationItemSchema), []),
      }),
  ]));
export type AccountEncryptionMigrateConnectedServicesDirective = z.infer<
  typeof AccountEncryptionMigrateConnectedServicesDirectiveSchema
>;

/**
 * The one declaration of how large each retained Automation private-content
 * field may be. Every reader of the same persisted field binds here — the
 * migrate wire below, and the Account transition's durable staging rows, which
 * re-parse these exact fields out of their own stored JSON. A second local
 * ceiling would make a validly persisted envelope unmigratable.
 */
export const ACCOUNT_ENCRYPTION_MIGRATE_AUTOMATION_CONTENT_FIELDS = {
  templateCiphertext: z.string().check(z.minLength(1), maxCodeUnits(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES)),
  triggerDefinitionEnvelope: z.string().check(z.minLength(1), maxCodeUnits(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES)),
  triggerEvidenceEnvelope: z.string().check(z.minLength(1), maxCodeUnits(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES)),
  occurrenceEvidenceEqualityTag: AutomationOccurrenceEvidenceEqualityTagV1Schema,
  executionInputEnvelope: z.string().check(z.minLength(1), maxCodeUnits(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES)),
  resultEnvelope: z.string().check(z.minLength(1), maxCodeUnits(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES)),
  replyContextEnvelope: z.string().check(z.minLength(1), maxCodeUnits(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES)),
  failureDetailEnvelope: z.string().check(z.minLength(1), maxCodeUnits(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES)),
  summaryCiphertext: z.string().check(z.minLength(1), z.maxLength(220_000)),
} as const;

const AutomationsMigrationItemShape = {
  automationId: z.string().check(z.minLength(1), z.maxLength(256)),
  templateCiphertext: ACCOUNT_ENCRYPTION_MIGRATE_AUTOMATION_CONTENT_FIELDS.templateCiphertext,
} as const;

const AutomationTriggerDefinitionEnvelopeMigrationItemSchema = lazyZodSchema(() => z.strictObject({
  triggerId: AutomationTriggerIdSchema,
  triggerRevision: AutomationTriggerRevisionSchema,
  envelope: ACCOUNT_ENCRYPTION_MIGRATE_AUTOMATION_CONTENT_FIELDS.triggerDefinitionEnvelope,
}));
const AutomationTriggerDefinitionEnvelopesMigrationSchema = lazyZodSchema(() => z.array(
  AutomationTriggerDefinitionEnvelopeMigrationItemSchema,
).check(z.superRefine((items, context) => {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.triggerId)) {
      context.addIssue({
        code: "custom",
        path: [index, 'triggerId'],
        message: 'Automation migration cannot replace one trigger definition twice',
      });
    }
    seen.add(item.triggerId);
  });
})));

const AutomationsMigrationItemSchema = lazyZodSchema(() => z.strictObject({
    ...AutomationsMigrationItemShape,
    expectedTemplateVersion: NonNegativeSafeIntegerSchema,
    triggerDefinitionEnvelopes: AutomationTriggerDefinitionEnvelopesMigrationSchema,
  }));

const WorkflowDestinationMigrationEnvelopesSchema = lazyZodSchema(() =>
  z.array(WorkflowRunDestinationWriteV1Schema.shape.contentEnvelope));

function workflowRunFileMigrationSchema(fileId: typeof WorkflowRunReportFileIdV1Schema | typeof BinaryBlobReferenceV1Schema.shape.blobId) {
  return z.strictObject({
    fileId,
    expectedContentSha256: BinaryBlobReferenceV1Schema.shape.sha256,
    content: BinaryBlobAccountEncryptionStageV1Schema,
  });
}

/**
 * One immutable retained-Run private-content transition. Run
 * revision is the canonical monotonic Run-row currentness boundary;
 * Automation owns the coupled envelope/tag validation and CAS while the
 * Account coordinator owns mode activation.
 */
export const AccountEncryptionMigrateWorkflowRunDirectiveSchema = lazyZodSchema(() => z.strictObject({
  sourceAcceptedSnapshotEnvelope: WorkflowRunStoredEnvelopeStringSchema,
  acceptedSnapshotEnvelope: WorkflowRunStoredEnvelopeStringSchema,
  displaySummaryEnvelope: WorkflowRunStoredEnvelopeStringSchema,
  sourceCheckpointEnvelope: z.nullable(WorkflowRunStoredEnvelopeStringSchema),
  checkpointEnvelope: z.nullable(WorkflowRunStoredEnvelopeStringSchema),
  resultRecipient: z.optional(z.strictObject({
    sourceEnvelope: WorkflowRunStoredEnvelopeStringSchema,
    envelope: WorkflowRunStoredEnvelopeStringSchema,
  })),
  expectedDataEncryptionKey: zMini.nullable(SessionDataKeyEnvelopeBytesV1Schema),
  recipientKeyEnvelopes: WorkflowRunRecipientKeyEnvelopesV1Schema,
  invocations: z.array(z.strictObject({
    id: WorkflowInvocationRecordIdSchema,
    expectedContentRevision: WorkflowRunInvocationIndexV1Schema.shape.contentRevision,
    sourceContentEnvelope: WorkflowRunStoredEnvelopeStringSchema,
    contentEnvelope: WorkflowRunStoredEnvelopeStringSchema,
    reportFile: z.optional(workflowRunFileMigrationSchema(WorkflowRunReportFileIdV1Schema)),
    film: z.optional(z.strictObject({
      sourceEnvelope: WorkflowRunStoredEnvelopeStringSchema,
      envelope: WorkflowRunStoredEnvelopeStringSchema,
      file: z.optional(workflowRunFileMigrationSchema(BinaryBlobReferenceV1Schema.shape.blobId)),
    })),
    destinationEnvelopes: z.optional(WorkflowDestinationMigrationEnvelopesSchema),
  })),
}));
export type AccountEncryptionMigrateWorkflowRunDirective = z.infer<typeof AccountEncryptionMigrateWorkflowRunDirectiveSchema>;

// The result column serves both Run kinds. Workflow Runs reuse their storage
// schema while other Automation Runs retain the existing result budget.
const checkAutomationMigrationRunResult = z.superRefine<{
  resultEnvelope: string | null;
  workflow?: unknown;
}>((row, context) => {
  if (row.workflow !== undefined || row.resultEnvelope === null) return;
  const result = ACCOUNT_ENCRYPTION_MIGRATE_AUTOMATION_CONTENT_FIELDS.resultEnvelope.safeParse(row.resultEnvelope);
  if (!result.success) {
    for (const issue of result.error.issues) {
      context.addIssue({ ...issue, path: ['resultEnvelope', ...issue.path] });
    }
  }
});

const AutomationRunMigrationItemShape = {
    runId: z.string().check(z.minLength(1), z.maxLength(256)),
    expectedRunRevision: NonNegativeSafeIntegerSchema,
    triggerDefinitionEnvelope: z.optional(ACCOUNT_ENCRYPTION_MIGRATE_AUTOMATION_CONTENT_FIELDS.triggerDefinitionEnvelope),
    triggerEvidenceEnvelope:
      z.nullable(ACCOUNT_ENCRYPTION_MIGRATE_AUTOMATION_CONTENT_FIELDS.triggerEvidenceEnvelope),
    occurrenceEvidenceEqualityTag:
      zMini.nullable(ACCOUNT_ENCRYPTION_MIGRATE_AUTOMATION_CONTENT_FIELDS.occurrenceEvidenceEqualityTag),
    executionInputEnvelope:
      z.nullable(ACCOUNT_ENCRYPTION_MIGRATE_AUTOMATION_CONTENT_FIELDS.executionInputEnvelope),
    resultEnvelope:
      z.nullable(WorkflowRunStoredEnvelopeStringSchema),
    replyContextEnvelope:
      z.nullable(ACCOUNT_ENCRYPTION_MIGRATE_AUTOMATION_CONTENT_FIELDS.replyContextEnvelope),
    failureDetailEnvelope:
      z.nullable(ACCOUNT_ENCRYPTION_MIGRATE_AUTOMATION_CONTENT_FIELDS.failureDetailEnvelope),
} as const;

const AutomationRunMigrationItemSchema = lazyZodSchema(() => z.strictObject({
    ...AutomationRunMigrationItemShape,
    workflow: z.optional(AccountEncryptionMigrateWorkflowRunDirectiveSchema),
  }).check(checkAutomationMigrationRunResult));

export const AccountEncryptionMigrateAutomationsDirectiveSchema =
  lazyZodSchema(() => z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('assert_empty') }),
    z.strictObject({ action: z.literal('clear') }),
    z.strictObject({
        action: z.literal('migrate'),
        templates: z.array(AutomationsMigrationItemSchema),
        runs: z.array(AutomationRunMigrationItemSchema),
        retainedFinishedRuns: z.optional(z.strictObject({
          afterRunId: z.nullable(AutomationRunMigrationItemSchema.shape.runId),
          count: NonNegativeSafeIntegerSchema,
        })),
      }),
  ]));
export type AccountEncryptionMigrateAutomationsDirective = z.infer<
  typeof AccountEncryptionMigrateAutomationsDirectiveSchema
>;
/** Accepted complete Automation-migration input. */
export type AccountEncryptionMigrateAutomationsDirectiveInput = z.input<
  typeof AccountEncryptionMigrateAutomationsDirectiveSchema
>;

const AutomationRunMigrationInventoryItemSchema = lazyZodSchema(() =>
  z.strictObject({
    ...AutomationRunMigrationItemShape,
    automationId: z.nullable(z.string().check(z.minLength(1))),
    occurrenceKey: z.nullable(z.string().check(z.minLength(1))),
    triggerId: z.nullable(z.string().check(z.minLength(1))),
    summaryCiphertext: z.nullable(ACCOUNT_ENCRYPTION_MIGRATE_AUTOMATION_CONTENT_FIELDS.summaryCiphertext),
    workflow: z.optional(z.strictObject({
      acceptedSnapshotEnvelope: WorkflowRunStoredEnvelopeStringSchema,
      checkpointEnvelope: z.nullable(WorkflowRunStoredEnvelopeStringSchema),
      resultRecipientEnvelope: z.optional(WorkflowRunStoredEnvelopeStringSchema),
      keyCensus: WorkflowRunRecipientCensusResponseV1Schema,
      invocations: z.array(z.strictObject({
        index: WorkflowRunInvocationIndexV1Schema,
        contentEnvelope: WorkflowRunStoredEnvelopeStringSchema,
        filmEnvelope: z.optional(WorkflowRunStoredEnvelopeStringSchema),
        reportFile: z.optional(WorkflowRunReportFileIdV1Schema),
        destinationEnvelopes: z.optional(WorkflowDestinationMigrationEnvelopesSchema),
      })),
    })),
  }).check(checkAutomationMigrationRunResult));

export const AccountEncryptionMigrateAutomationsInventoryResponseSchema = lazyZodSchema(() => z.strictObject({
  templates: z.array(AutomationsMigrationItemSchema),
  runs: z.array(AutomationRunMigrationInventoryItemSchema),
  finishedRuns: z.optional(z.strictObject({
    total: NonNegativeSafeIntegerSchema,
    items: z.array(AutomationRunMigrationInventoryItemSchema),
    nextBeforeRunId: z.optional(AutomationRunMigrationItemSchema.shape.runId),
  })),
}));
export type AccountEncryptionMigrateAutomationsInventoryResponse = z.infer<typeof AccountEncryptionMigrateAutomationsInventoryResponseSchema>;

const AccountEncryptionMigrateMachineItemSchema = lazyZodSchema(() => z.strictObject({
    expectedDataEncryptionKey: z.nullable(z.string().check(z.minLength(1), z.maxLength(16_384))),
    machineId: z.string().check(z.minLength(1), z.maxLength(256)),
    expectedMetadataVersion: NonNegativeSafeIntegerSchema,
    expectedDaemonStateVersion: NonNegativeSafeIntegerSchema,
    metadata: z.string().check(z.minLength(1), z.maxLength(2_000_000)),
    daemonState: z.nullable(z.string().check(z.minLength(1), z.maxLength(2_000_000))),
    dataEncryptionKey: z.nullable(z.string().check(z.minLength(1), z.maxLength(16_384))),
    contentPublicKeyFingerprint: z.nullable(z.string().check(z.minLength(1), z.maxLength(256))),
  }));

export const AccountEncryptionMigrateMachinesDirectiveSchema =
  lazyZodSchema(() => z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('assert_empty') }),
    z.strictObject({
        action: z.literal('migrate'),
        items: z.array(AccountEncryptionMigrateMachineItemSchema),
      }),
  ]));
export type AccountEncryptionMigrateMachinesDirective = z.infer<
  typeof AccountEncryptionMigrateMachinesDirectiveSchema
>;

const AccountEncryptionMigrateJsonKvItemSchema = lazyZodSchema(() => z.strictObject({
    key: z
      .string().check(z.minLength(1), z.maxLength(512), z.refine((key) => classifyAccountJsonKvModeKey(key) === 'todo', { message: 'Todo migration keys must belong to the Todo inventory' })),
    expectedVersion: NonNegativeSafeIntegerSchema,
    value: z.string().check(z.minLength(1), z.maxLength(2_000_000)),
  }));
const AccountEncryptionMigrateTodoItemSchema = lazyZodSchema(() => z.strictObject({
  ...AccountEncryptionMigrateJsonKvItemSchema.shape,
  // Resource-managed tasks include their owner in the complete target key census.
  recipientKeyEnvelopes: z.optional(ResourceRecipientKeyEnvelopesV1Schema),
}));

export const AccountEncryptionMigrateTodosDirectiveSchema =
  lazyZodSchema(() => z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('assert_empty') }),
    z.strictObject({
        action: z.literal('migrate'),
        items: z.array(AccountEncryptionMigrateTodoItemSchema),
      }),
  ]));
export type AccountEncryptionMigrateTodosDirective = z.infer<
  typeof AccountEncryptionMigrateTodosDirectiveSchema
>;

/** Complete owner-only Todo census; raw bytes retain legacy and invalid rows. */
export const AccountEncryptionMigrateTodosInventoryResponseSchema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({
    key: z.string().check(z.minLength(1)),
    version: NonNegativeSafeIntegerSchema,
    value: z.string(),
    resource: z.optional(ResourceAccessRecipientCensusV1Schema),
    /** Whom a Plain Account shares this Task with. `resource` lists people only and would lose a named Team. */
    audience: z.optional(ItemShareAudienceV1Schema),
  })),
}));
export type AccountEncryptionMigrateTodosInventoryResponse = z.infer<typeof AccountEncryptionMigrateTodosInventoryResponseSchema>;

/** Account JSON KV replacements share the KV CAS and whole-request transport bound. */
export const AccountEncryptionMigrateWorkspaceDirectiveSchema = lazyZodSchema(() => z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('assert_empty') }),
    z.strictObject({
      action: z.literal('migrate'),
      items: z.array((<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AccountEncryptionMigrateJsonKvItemSchema, {
        key: z.string().check(z.minLength(1), z.maxLength(512), z.refine(key => classifyAccountJsonKvModeKey(key) === 'workspace', { message: 'Migration keys must use the declared Account JSON KV namespace' })),
      }))),
    }),
  ]));
export type AccountEncryptionMigrateWorkspaceDirective = z.infer<typeof AccountEncryptionMigrateWorkspaceDirectiveSchema>;

const AccountEncryptionMigrateArtifactItemSchema = lazyZodSchema(() => z.strictObject({
    artifactId: z.string().check(z.uuid()),
    reviewGraph: z.optional(ArtifactReviewGraphAccountEncryptionMigrationReplacementV1Schema),
    actionTriggerDefinitions: z.optional(ArtifactActionTriggerDefinitionsAccountEncryptionMigrationReplacementV1Schema),
    designBuilds: z.optional(ArtifactDesignBuildAccountEncryptionMigrationReplacementV1Schema),
    expectedHeaderVersion: NonNegativeSafeIntegerSchema,
    expectedBodyVersion: NonNegativeSafeIntegerSchema,
    header: z.string().check(z.minLength(1), z.maxLength(4_000_000)),
    body: z.string().check(z.minLength(1), z.maxLength(4_000_000)),
    dataEncryptionKey: z.string().check(z.minLength(1), z.maxLength(16_384)),
    expectedDataEncryptionKey: z.string().check(z.minLength(1), z.maxLength(16_384)),
    // Absent private metadata is unknown attribution for legacy documents.
    expectedProvenance: z.optional(z.nullable(z.string().check(z.minLength(1)))),
    expectedProvenanceDataEncryptionKey: z.optional(z.nullable(z.string().check(z.minLength(1), z.maxLength(16_384)))),
    provenance: z.optional(z.nullable(z.string().check(z.minLength(1)))),
    provenanceDataEncryptionKey: z.optional(z.nullable(z.string().check(z.minLength(1), z.maxLength(16_384)))),
    recipientKeyEnvelopes: ArtifactRecipientKeyEnvelopesV1Schema,
    blobs: z.array(z.strictObject({
      blobId: z.string().check(z.uuid()), expectedContentSha256: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
      content: ArtifactBlobAccountEncryptionStageV1Schema,
    })).check(z.superRefine((blobs, ctx) => {
      if (new Set(blobs.map(blob => blob.blobId)).size !== blobs.length) {
        ctx.addIssue({ code: "custom", message: 'Artifact blob ids must be unique' });
      }
    })),
    revisions: z.array(z.strictObject({
      bodyVersion: NonNegativeSafeIntegerSchema.check(z.minimum(1)),
      expectedBody: z.string().check(z.minLength(1)),
      body: z.string().check(z.minLength(1)),
      expectedProvenance: z.optional(z.nullable(z.string().check(z.minLength(1)))),
      provenance: z.optional(z.nullable(z.string().check(z.minLength(1)))),
    })).check(z.superRefine((revisions, ctx) => {
      if (new Set(revisions.map(revision => revision.bodyVersion)).size !== revisions.length) {
        ctx.addIssue({ code: "custom", message: 'Artifact revision body versions must be unique' });
      }
    })),
  }));

export const AccountEncryptionMigrateArtifactsDirectiveSchema =
  lazyZodSchema(() => z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('assert_empty') }),
    z.strictObject({
        action: z.literal('migrate'),
        // Complete owner census is governed by the signed whole-request byte budget, not a list page.
        items: z.array(AccountEncryptionMigrateArtifactItemSchema),
      }),
  ]));
export type AccountEncryptionMigrateArtifactsDirective = z.infer<
  typeof AccountEncryptionMigrateArtifactsDirectiveSchema
>;

/** Items 0.2 left stored under the Account key of a Plain Account, opened by the owner's App. The Account mode stays Plain. */
export const AccountReleasedContentConversionRequestV1Schema = lazyZodSchema(() => z.strictObject({
  artifacts: z.array(z.strictObject({
    artifactId: z.string().check(z.uuid()),
    expectedHeaderVersion: NonNegativeSafeIntegerSchema,
    expectedBodyVersion: NonNegativeSafeIntegerSchema,
    expectedDataEncryptionKey: z.string().check(z.minLength(1), z.maxLength(16_384)),
    header: z.string().check(z.minLength(1)),
    body: z.string().check(z.minLength(1)),
  })),
  todos: z.array(AccountEncryptionMigrateJsonKvItemSchema),
  /** Folder, tag, label and Session display values written before the Account became Plain. */
  sessionOrganization: z.optional(z.strictObject(sessionOrganizationMigrationRowsShape())),
}));
export type AccountReleasedContentConversionRequestV1 = z.infer<typeof AccountReleasedContentConversionRequestV1Schema>;
export const AccountReleasedContentConversionResponseV1Schema = lazyZodSchema(() => z.strictObject({ success: z.literal(true) }));

export const AccountEncryptionMigrateSessionItemSchema = lazyZodSchema(() => z.strictObject({
    sessionId: z.string().check(z.minLength(1), z.maxLength(256)),
    expectedMetadataLayoutVersion:
      z.literal(SESSION_METADATA_LAYOUT_VERSION_V1),
    expectedOwnerMetadata: SessionOwnerMetadataEnvelopeV1Schema,
    expectedOwnerDisplay: z.optional(SessionOwnerDisplayEnvelopeV1Schema),
    ownerMetadata: SessionOwnerMetadataEnvelopeV1Schema,
    ownerDisplay: z.optional(SessionOwnerDisplayEnvelopeV1Schema),
  }));
export type AccountEncryptionMigrateSessionItem = z.infer<
  typeof AccountEncryptionMigrateSessionItemSchema
>;

/** Request shape for preserving an opaque owner tuple. The Session owner admits it against the stored row. */
export function isAccountEncryptionMigrateRetainedSessionItem(item: Pick<
    AccountEncryptionMigrateSessionItem, 'expectedOwnerMetadata' | 'ownerMetadata' | 'ownerDisplay'
>): boolean {
    return item.expectedOwnerMetadata.t === 'encrypted'
        && item.ownerMetadata.t === 'encrypted'
        && item.expectedOwnerMetadata.c === item.ownerMetadata.c
        && item.ownerDisplay === undefined;
}

export const AccountEncryptionMigrateSessionsDirectiveSchema =
  lazyZodSchema(() => z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('assert_empty') }),
    z.strictObject({
        // The Account transition is one atomic census. Its real transport
        // ceiling is the Home’s HTTP request body limit enforced at ingress;
        // an item-count ceiling rejects otherwise valid complete inventories.
        action: z.literal('migrate'),
        items: z.array(AccountEncryptionMigrateSessionItemSchema),
      }),
  ]));
export type AccountEncryptionMigrateSessionsDirective = z.infer<
  typeof AccountEncryptionMigrateSessionsDirectiveSchema
>;

const AccountEncryptionMigrateReviewCommentEventItemSchema = lazyZodSchema(() => z.strictObject({
    eventId: z.string().check(z.minLength(1), z.maxLength(256)),
    expectedSensitiveEnvelope:
      BoundReviewCommentEventSensitiveEnvelopeV1Schema,
    targetSensitiveEnvelope:
      BoundReviewCommentEventSensitiveEnvelopeV1Schema,
  }));

const AccountEncryptionMigrateReviewCommentItemSchema = lazyZodSchema(() => z.strictObject({
    commentId: z.string().check(z.minLength(1), z.maxLength(256)),
    expectedServerRevision: NonNegativeSafeIntegerSchema,
    expectedBodyVersion: NonNegativeSafeIntegerSchema,
    expectedSensitiveSource:
      ReviewCommentSensitiveMigrationSourceV1Schema,
    targetSensitiveEnvelope: StoredJsonContentEnvelopeSchema,
    events: z.array(AccountEncryptionMigrateReviewCommentEventItemSchema),
  }));

export const AccountEncryptionMigrateReviewCommentsDirectiveSchema =
  lazyZodSchema(() => z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('assert_empty') }),
    z.strictObject({
        action: z.literal('migrate'),
        // The complete Account transition shares its aggregate request-byte
        // boundary; comment/event counts impose no additional transport bound.
        items: z.array(AccountEncryptionMigrateReviewCommentItemSchema),
      }),
  ]));
export type AccountEncryptionMigrateReviewCommentsDirective = z.infer<
  typeof AccountEncryptionMigrateReviewCommentsDirectiveSchema
>;

const AccountEncryptionMigrateSessionOrganizationDisplayItemShape = {
  expectedDisplay: SessionOrganizationContentEnvelopeSchema,
  display: SessionOrganizationContentEnvelopeSchema,
} as const;

function sessionOrganizationMigrationRowsShape() {
  return {
    // Retained rows, archived ones included, share the aggregate request-byte boundary, not the visible write quota.
    sessionAppearances: z.optional(z.array(z.strictObject({
      sessionId: z.string().check(z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_ID_LENGTH)),
      ...AccountEncryptionMigrateSessionOrganizationDisplayItemShape,
    }))),
    folders: z.array(z.strictObject({
      folderId:
        z.string().check(z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_ID_LENGTH)),
      ...AccountEncryptionMigrateSessionOrganizationDisplayItemShape,
    })),
    tags: z.array(z.strictObject({
      tagId:
        z.string().check(z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_ID_LENGTH)),
      ...AccountEncryptionMigrateSessionOrganizationDisplayItemShape,
    })),
    labels: z.array(z.strictObject({
      labelKind: SessionOrganizationLabelKindSchema,
      scopeKey:
        z.string().check(z.minLength(1), z.maxLength(SESSION_ORGANIZATION_MAX_KEY_LENGTH)),
      ...AccountEncryptionMigrateSessionOrganizationDisplayItemShape,
    })),
  };
}

export const AccountEncryptionMigrateSessionOrganizationDirectiveSchema =
  lazyZodSchema(() => z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('assert_empty') }),
    z.strictObject({
        action: z.literal('migrate'),
        expectedVersion: NonNegativeSafeIntegerSchema,
        ...sessionOrganizationMigrationRowsShape(),
      }),
  ]));
export type AccountEncryptionMigrateSessionOrganizationDirective = z.infer<
  typeof AccountEncryptionMigrateSessionOrganizationDirectiveSchema
>;

export const AccountEncryptionMigratePetsDirectiveSchema =
  lazyZodSchema(() => z.strictObject({ action: z.literal('assert_empty') }));
export type AccountEncryptionMigratePetsDirective = z.infer<
  typeof AccountEncryptionMigratePetsDirectiveSchema
>;

/** One Account-owned new-session draft replacement in the atomic V4 migration. */
export const AccountEncryptionMigrateSessionDraftItemSchema = lazyZodSchema(() => z.strictObject({
  address: z.strictObject({
    kind: z.literal('newSession'),
    draftId: z.string().check(z.uuid()),
  }),
  expectedRevision: NonNegativeSafeIntegerSchema,
  content: SessionDraftStoredContentEnvelopeV1Schema,
}));
export type AccountEncryptionMigrateSessionDraftItem = z.infer<
  typeof AccountEncryptionMigrateSessionDraftItemSchema
>;

function refineAccountEncryptionMigrateRequest(
  request: {
    toMode: 'plain' | 'e2ee';
    targetAccountRecipient?: z.infer<typeof AccountPqCurrentBindingProofSchema>;
    keyProof?: {
      contentPublicKey?: string;
      contentPublicKeySig?: string;
    };
    connectedServices: {
      action: string;
      qualifiedCredentials?: Array<{
        replacementCredentialContentEnvelope: { t: string };
        replacementConfigurationContentEnvelope?: { t: string };
      }>;
    };
    sessions?: {
      action: string;
      items?: Array<Pick<AccountEncryptionMigrateSessionItem, 'expectedOwnerMetadata' | 'ownerMetadata' | 'ownerDisplay'>>;
    };
    artifacts?: {
      action: string;
      items?: Array<{
        blobs: Array<{ content: { t: string } }>;
        designBuilds?: z.infer<typeof ArtifactDesignBuildAccountEncryptionMigrationReplacementV1Schema>;
      }>;
    };
    promptLibrary?: AccountEncryptionMigratePromptLibraryDirectiveV1;
    sessionFollowRules?: AccountEncryptionMigrateSessionFollowRulesDirectiveV1;
    remoteHosts?: AccountEncryptionMigrateRemoteHostsDirectiveV1;
    notificationChannels?: AccountEncryptionMigrateNotificationChannelsDirectiveV1;
    connectedPresentation?: AccountEncryptionMigrateConnectedPresentationDirectiveV1;
    connectedAcknowledgements?: AccountEncryptionMigrateConnectedAcknowledgementsDirectiveV1;
    providerConnections?: AccountEncryptionMigrateProviderConnectionsDirectiveV1;
    mcpServerCatalog?: AccountEncryptionMigrateMcpServerCatalogDirectiveV1;
    acpCatalog?: AccountEncryptionMigrateAcpCatalogDirectiveV1;
    connectedConfigurations?: AccountEncryptionMigrateConnectedConfigurationsDirectiveV1;
    connectedPurposes?: AccountEncryptionMigrateConnectedPurposesDirectiveV1;
    savedSecretResources?: AccountEncryptionMigrateSavedSecretResourcesDirectiveV1;
    managedMachinePresets?: AccountEncryptionMigrateManagedMachinePresetsDirectiveV1;
    privateLabels?: AccountEncryptionMigratePrivateLabelsDirectiveV1;
    reviewComments?: {
      action: string;
      items?: Array<{
        expectedSensitiveSource:
          | {
              layout: 'canonical_v1';
              envelope: { t: string };
            }
          | {
              layout: 'legacy_split_v1';
              sourceMode: 'plain' | 'e2ee';
            };
        targetSensitiveEnvelope: { t: string };
        events: Array<{
          expectedSensitiveEnvelope: { sensitive: { t: string } };
          targetSensitiveEnvelope: { sensitive: { t: string } };
        }>;
      }>;
    };
    sessionOrganization?: {
      action: string;
      sessionAppearances?: Array<{
        expectedDisplay: { t: string };
        display: { t: string };
      }>;
      folders?: Array<{
        expectedDisplay: { t: string };
        display: { t: string };
      }>;
      tags?: Array<{
        expectedDisplay: { t: string };
        display: { t: string };
      }>;
      labels?: Array<{
        expectedDisplay: { t: string };
        display: { t: string };
      }>;
    };
  },
  context: z.core.$RefinementCtx,
  options: Readonly<{
    requireE2eeKeyProof: boolean;
  }>,
): void {
    if (
      request.toMode === 'e2ee'
      && (
        (options.requireE2eeKeyProof && !request.keyProof)
        || (
          request.keyProof
          && (
            !request.keyProof.contentPublicKey
            || !request.keyProof.contentPublicKeySig
          )
        )
      )
    ) {
      context.addIssue({
        code: 'custom',
        path: ['keyProof', 'contentPublicKey'],
        message:
          'e2ee migrations require a complete signed content-key binding',
      });
    }
    if (request.toMode === 'plain' && request.targetAccountRecipient) {
      context.addIssue({ code: 'custom', path: ['targetAccountRecipient'],
        message: 'A target Account recipient requires E2EE mode' });
    }
    const targetEnvelopeKind =
      request.toMode === 'plain' ? 'plain' : 'encrypted';
    request.sessionFollowRules?.items.forEach((item, index) => {
      if (item.content.t !== targetEnvelopeKind) context.addIssue({ code: 'custom', path: ['sessionFollowRules', 'items', index, 'content'],
        message: 'Follow rule replacement must match the target Account mode' });
    });
    for (const key of ['remoteHosts', 'notificationChannels', 'connectedPresentation', 'connectedAcknowledgements'] as const) {
      const content = request[key]?.content;
      if (content && content.t !== targetEnvelopeKind) context.addIssue({ code: 'custom',
        path: [key, 'content'], message: 'Catalog replacement must match the target Account mode' });
    }
    if (request.providerConnections?.content && request.providerConnections.content.t !== targetEnvelopeKind) {
      context.addIssue({ code: 'custom', path: ['providerConnections', 'content'], message: 'Provider catalog replacement must match the target Account mode' });
    }
    if (request.mcpServerCatalog?.content && request.mcpServerCatalog.content.t !== targetEnvelopeKind) {
      context.addIssue({ code: 'custom', path: ['mcpServerCatalog', 'content'],
        message: 'MCP catalog replacement must match the target Account mode' });
    }
    if (request.acpCatalog?.content && request.acpCatalog.content.t !== targetEnvelopeKind) {
      context.addIssue({ code: 'custom', path: ['acpCatalog', 'content'],
        message: 'ACP catalog replacement must match the target Account mode' });
    }
    for (const key of ['connectedConfigurations', 'connectedPurposes'] as const) {
      const content = request[key]?.content;
      if (content && content.t !== targetEnvelopeKind) context.addIssue({ code: 'custom',
        path: [key, 'content'], message: 'Connected catalog replacement must match the target Account mode' });
    }
    request.promptLibrary?.items.forEach((item, index) => {
      if (item.content.t !== targetEnvelopeKind) context.addIssue({ code: 'custom',
        path: ['promptLibrary', 'items', index, 'content'], message: 'Prompt catalog replacement must match the target Account mode' });
    });
    request.savedSecretResources?.items.forEach((item, index) => {
      if (item.storedContent.t !== targetEnvelopeKind) context.addIssue({ code: 'custom',
        path: ['savedSecretResources', 'items', index, 'storedContent'], message: 'Saved Secret reseal must match the target Account mode' });
    });
    request.managedMachinePresets?.presets.forEach((item, index) => {
      if (item.replacement.content.t !== targetEnvelopeKind) context.addIssue({ code: 'custom',
        path: ['managedMachinePresets', 'presets', index, 'replacement', 'content'], message: 'Managed Preset replacement must match the target Account mode' });
    });
    request.managedMachinePresets?.snapshots.forEach((item, index) => {
      if (item.replacement.content.t !== targetEnvelopeKind) context.addIssue({ code: 'custom',
        path: ['managedMachinePresets', 'snapshots', index, 'replacement', 'content'], message: 'Managed Preset retained snapshot replacement must match the target Account mode' });
    });
    const sourceEnvelopeKind = targetEnvelopeKind === 'plain' ? 'encrypted' : 'plain';
    request.privateLabels?.items.forEach((item, index) => {
      if (item.expectedLabel.content.t !== sourceEnvelopeKind) {
        context.addIssue({
          code: 'custom',
          path: ['privateLabels', 'items', index, 'expectedLabel', 'content'],
          message: 'Private-label source projection must match the source Account mode',
        });
      }
      if (item.label.content.t !== targetEnvelopeKind) {
        context.addIssue({
          code: 'custom',
          path: ['privateLabels', 'items', index, 'label', 'content'],
          message: 'Private-label replacement must match the target Account mode',
        });
      }
    });
    if (request.artifacts?.action === 'migrate' && request.artifacts.items) {
      request.artifacts.items.forEach((item, index) => {
        item.blobs.forEach((blob, blobIndex) => {
          if (blob.content.t !== targetEnvelopeKind) context.addIssue({ code: 'custom',
            path: ['artifacts', 'items', index, 'blobs', blobIndex, 'content'],
            message: 'Artifact blob replacement must match the target account encryption mode' });
        });
        item.designBuilds?.forEach((build, buildIndex) => {
          if (build.expectedManifest.t !== sourceEnvelopeKind) context.addIssue({ code: 'custom',
            path: ['artifacts', 'items', index, 'designBuilds', buildIndex, 'expectedManifest'],
            message: 'Artifact Design Build manifest must match the source Account mode' });
          if (build.manifest.t !== targetEnvelopeKind) context.addIssue({ code: 'custom',
            path: ['artifacts', 'items', index, 'designBuilds', buildIndex, 'manifest'],
            message: 'Artifact Design Build replacement must match the target Account mode' });
        });
      });
    }
    if (
      request.connectedServices.action === 'migrate'
      && request.connectedServices.qualifiedCredentials
    ) {
      request.connectedServices.qualifiedCredentials.forEach((item, index) => {
        if (
          item.replacementCredentialContentEnvelope.t !== targetEnvelopeKind
        ) {
          context.addIssue({
            code: 'custom',
            path: [
              'connectedServices',
              'qualifiedCredentials',
              index,
              'replacementCredentialContentEnvelope',
            ],
            message:
              'Qualified credential replacement must match the target account encryption mode',
          });
        }
        if (
          item.replacementConfigurationContentEnvelope
          && item.replacementConfigurationContentEnvelope.t
            !== targetEnvelopeKind
        ) {
          context.addIssue({
            code: 'custom',
            path: [
              'connectedServices',
              'qualifiedCredentials',
              index,
              'replacementConfigurationContentEnvelope',
            ],
            message:
              'Qualified configuration replacement must match the target account encryption mode',
          });
        }
      });
    }
    if (request.sessions?.action === 'migrate' && request.sessions.items) {
      request.sessions.items.forEach((item, index) => {
        if (isAccountEncryptionMigrateRetainedSessionItem(item)) return;
        if (item.expectedOwnerMetadata.t !== sourceEnvelopeKind) {
          context.addIssue({
            code: 'custom',
            path: ['sessions', 'items', index, 'expectedOwnerMetadata'],
            message:
              'Session source owner metadata must match the source account encryption mode',
          });
        }
        if (item.ownerMetadata.t !== targetEnvelopeKind) {
          context.addIssue({
            code: 'custom',
            path: ['sessions', 'items', index, 'ownerMetadata'],
            message:
              'Session target owner metadata must match the target account encryption mode',
          });
        }
        if (item.ownerDisplay && !validateSessionOwnerDisplayEnvelopeForAccountModeV1({ envelope: item.ownerDisplay, accountMode: request.toMode }).ok) {
          context.addIssue({
            code: 'custom', path: ['sessions', 'items', index, 'ownerDisplay'],
            message: 'Session target owner display must match the target account encryption mode',
          });
        }
      });
    }
    if (
      request.reviewComments?.action === 'migrate'
      && request.reviewComments.items
    ) {
      request.reviewComments.items.forEach((item, commentIndex) => {
        const expectedSourceMode =
          item.expectedSensitiveSource.layout === 'canonical_v1'
            ? (
              item.expectedSensitiveSource.envelope.t === 'encrypted'
                ? 'e2ee'
                : 'plain'
            )
            : item.expectedSensitiveSource.sourceMode;
        if (
          expectedSourceMode !== (
            sourceEnvelopeKind === 'encrypted' ? 'e2ee' : 'plain'
          )
        ) {
          context.addIssue({
            code: 'custom',
            path: [
              'reviewComments',
              'items',
              commentIndex,
              'expectedSensitiveSource',
            ],
            message:
              'Review Comment source content must match the source account encryption mode',
          });
        }
        if (item.targetSensitiveEnvelope.t !== targetEnvelopeKind) {
          context.addIssue({
            code: 'custom',
            path: [
              'reviewComments',
              'items',
              commentIndex,
              'targetSensitiveEnvelope',
            ],
            message:
              'Review Comment target content must match the target account encryption mode',
          });
        }
        item.events.forEach((event, eventIndex) => {
          if (
            event.expectedSensitiveEnvelope.sensitive.t
            !== sourceEnvelopeKind
          ) {
            context.addIssue({
              code: 'custom',
              path: [
                'reviewComments',
                'items',
                commentIndex,
                'events',
                eventIndex,
                'expectedSensitiveEnvelope',
              ],
              message:
                'Review Comment event source content must match the source account encryption mode',
            });
          }
          if (
            event.targetSensitiveEnvelope.sensitive.t
            !== targetEnvelopeKind
          ) {
            context.addIssue({
              code: 'custom',
              path: [
                'reviewComments',
                'items',
                commentIndex,
                'events',
                eventIndex,
                'targetSensitiveEnvelope',
              ],
              message:
                'Review Comment event target content must match the target account encryption mode',
            });
          }
        });
      });
    }
    if (
      request.sessionOrganization?.action === 'migrate'
      && request.sessionOrganization.folders
      && request.sessionOrganization.tags
      && request.sessionOrganization.labels
    ) {
      const organizationItems = [
        ...(request.sessionOrganization.sessionAppearances ?? []).map((item, index) => ({
          item,
          path: ['sessionAppearances', index] as const,
        })),
        ...request.sessionOrganization.folders.map((item, index) => ({
          item,
          path: ['folders', index] as const,
        })),
        ...request.sessionOrganization.tags.map((item, index) => ({
          item,
          path: ['tags', index] as const,
        })),
        ...request.sessionOrganization.labels.map((item, index) => ({
          item,
          path: ['labels', index] as const,
        })),
      ];
      organizationItems.forEach(({ item, path }) => {
        if (item.expectedDisplay.t !== sourceEnvelopeKind) {
          context.addIssue({
            code: 'custom',
            path: [
              'sessionOrganization',
              ...path,
              'expectedDisplay',
            ],
            message:
              'Session Organization source display must match the source account encryption mode',
          });
        }
        if (item.display.t !== targetEnvelopeKind) {
          context.addIssue({
            code: 'custom',
            path: ['sessionOrganization', ...path, 'display'],
            message:
              'Session Organization target display must match the target account encryption mode',
          });
        }
      });
    }
}

export const AccountEncryptionMigrateExternalAuthProofSchema = AccountExternalAuthProofV1Schema;
export type AccountEncryptionMigrateExternalAuthProof = z.infer<
  typeof AccountEncryptionMigrateExternalAuthProofSchema
>;

export const ACCOUNT_ENCRYPTION_MIGRATE_TRANSITION_COLLECTION_PAGE_MAX_ITEMS =
  500;

const AccountEncryptionMigrateCollectionIdentityShape = {
  pluginId: asProtocolZod(PluginIdSchema),
  collectionId: asProtocolZod(PluginContributionLocalIdSchema),
  rowId: PluginCollectionRowIdV1Schema,
} as const;

const AccountEncryptionMigrateCollectionSourceShape = {
  ...AccountEncryptionMigrateCollectionIdentityShape,
  // The Collection owner defines this ceiling from its persisted `Int`
  // currentness columns; the transition never carries a wider revision.
  revision: PluginCollectionRevisionV1Schema,
  sourceEnvelope: PluginCollectionContentEnvelopeV1Schema,
  schemaVersion: PluginCollectionSchemaVersionV1Schema,
  contractDigest: PluginCollectionContractDigestV1Schema,
  resource: z.optional(ResourceAccessRecipientCensusV1Schema),
} as const;

const AccountEncryptionMigratePluginRecordShape = {
  pluginId: asProtocolZod(PluginIdSchema),
  revision: NonNegativeSafeIntegerSchema,
} as const;

/** Live plugin Settings and KV use the same envelopes for inventory and replacement. */
export const AccountEncryptionMigratePluginRecordsSchema = lazyZodSchema(() => z.strictObject({
  settings: z.array(z.strictObject({
    ...AccountEncryptionMigratePluginRecordShape,
    envelope: PluginAccountSettingsContentV1Schema,
  })),
  storage: z.array(z.strictObject({
    ...AccountEncryptionMigratePluginRecordShape,
    envelope: PluginAccountStorageEnvelopeV1Schema,
  })),
}));
export type AccountEncryptionMigratePluginRecords = z.infer<typeof AccountEncryptionMigratePluginRecordsSchema>;

export const AccountEncryptionMigrateCollectionRowInventoryItemSchema = lazyZodSchema(() => z.strictObject({
  ...AccountEncryptionMigrateCollectionSourceShape,
  sourceEnvelope: z.nullable(PluginCollectionContentEnvelopeV1Schema),
  projection: PluginCollectionProjectionV1Schema,
}));
export type AccountEncryptionMigrateCollectionRowInventoryItem = z.infer<typeof AccountEncryptionMigrateCollectionRowInventoryItemSchema>;

export const AccountEncryptionMigrateCollectionRowInventorySchema = lazyZodSchema(() => z.strictObject({
  items: z.array(AccountEncryptionMigrateCollectionRowInventoryItemSchema),
}));

export const AccountEncryptionMigrateCollectionRowReplacementSchema = lazyZodSchema(() => z.strictObject({
  ...AccountEncryptionMigrateCollectionIdentityShape,
  schemaVersion: PluginCollectionSchemaVersionV1Schema,
  contractDigest: PluginCollectionContractDigestV1Schema,
  expectedRevision: PluginCollectionRevisionV1Schema,
  targetEnvelope: z.nullable(PluginCollectionContentEnvelopeV1Schema),
  targetRowId: z.optional(PluginCollectionRowIdV1Schema),
  targetProjection: z.optional(PluginCollectionProjectionV1Schema),
  recipientKeyEnvelopes: z.optional(ResourceRecipientKeyEnvelopesV1Schema),
}));
export type AccountEncryptionMigrateCollectionRowReplacement = z.infer<typeof AccountEncryptionMigrateCollectionRowReplacementSchema>;
const AccountEncryptionMigrateCollectionRowReplacementsSchema = lazyZodSchema(() => z.array(AccountEncryptionMigrateCollectionRowReplacementSchema));

/**
 * A prepared replacement password credential for an Account that has one
 * enrolled. Changing the Account's mode changes which credential kind is valid,
 * so the replacement is authorized and committed by the same
 * Account mode flip — the Account is never published in one mode beside a
 * credential of the other.
 *
 * `proof` carries the purpose-bound Key Challenge the E2EE credential's own
 * signing key produced (02.05 §5.3). It is required whenever the source
 * credential is an E2EE envelope, because replacing that material must present
 * the proof the Account's current state can supply rather than relying on the
 * bearer token that authorized the transition. A Plain source credential
 * instead proves the current password through the first-key external-auth
 * proof, which already binds this whole request.
 */
export const AccountEncryptionMigrateTransitionPasswordCredentialSchema = lazyZodSchema(() => z.strictObject({
    expectedRevision: z.number().check(z.int(), z.minimum(1), z.maximum(2_147_483_647)),
    credential: AccountPasswordCredentialV1Schema,
    proof: zMini.optional(PasswordMutationChallengeProofV1Schema),
  }));
export type AccountEncryptionMigrateTransitionPasswordCredential = z.infer<
  typeof AccountEncryptionMigrateTransitionPasswordCredentialSchema
>;

export const AccountEncryptionMigrateSessionDraftsDirectiveSchema: z.ZodMiniUnion<readonly [
  z.ZodMiniObject<{ items: z.ZodMiniArray<typeof AccountEncryptionMigrateSessionDraftItemSchema> }, z.core.$strict>,
  z.ZodMiniObject<{
    v: z.ZodMiniLiteral<2>;
    items: z.ZodMiniArray<z.ZodMiniObject<
      Omit<(typeof AccountEncryptionMigrateSessionDraftItemSchema)['shape'], 'address' | 'content'> & {
        address: typeof AccountOwnedDraftAddressV2Schema;
        content: typeof SessionDraftStoredContentEnvelopeV2Schema;
      },
      z.core.$strict
    >>;
  }, z.core.$strict>,
]> = lazyZodSchema(() => z.union([
  z.strictObject({
    items: z.array(AccountEncryptionMigrateSessionDraftItemSchema),
  }),
  z.strictObject({
    v: z.literal(2),
    items: z.array(z.extend(AccountEncryptionMigrateSessionDraftItemSchema, {
      address: AccountOwnedDraftAddressV2Schema,
      content: SessionDraftStoredContentEnvelopeV2Schema,
    })),
  }),
]).check(z.superRefine((value, context) => {
  const seen = new Set<string>();
  value.items.forEach((item, index) => {
    const key = canonicalSessionDraftAddressV2(item.address);
    if (seen.has(key)) {
      context.addIssue({
        code: "custom",
        path: ['items', index, 'address', 'draftId'],
        message: 'Account migration cannot replace the same Account-owned draft twice',
      });
    }
    seen.add(key);
  });
})));
export type AccountEncryptionMigrateSessionDraftsDirective = z.infer<
  typeof AccountEncryptionMigrateSessionDraftsDirectiveSchema
>;

/** Account-owned remembered rows travel through the existing atomic switch. */
export const AccountEncryptionMigrateAuthoringMemoryDirectiveSchema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({
    key: AuthoringMemoryKeyV1Schema,
    expectedRevision: NonNegativeSafeIntegerSchema,
    content: AuthoringMemoryContentV1Schema,
  })),
}).check(z.superRefine((value, context) => {
  const seen = new Set<string>();
  value.items.forEach((item, index) => {
    if (seen.has(item.key)) context.addIssue({
      code: "custom", path: ['items', index, 'key'],
      message: 'Account migration cannot replace the same authoring memory row twice',
    });
    seen.add(item.key);
    if (item.content.t === 'plain') {
      try { assertAuthoringMemoryValueForKeyV1(item.key, item.content.v); }
      catch { context.addIssue({ code: "custom", path: ['items', index, 'content'], message: 'Invalid authoring memory value for row key' }); }
    }
  });
})));
export type AccountEncryptionMigrateAuthoringMemoryDirective = z.infer<typeof AccountEncryptionMigrateAuthoringMemoryDirectiveSchema>;

export const AccountEncryptionMigrateWorkspaceExecutionConfigDirectiveSchema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({ rowId: WorkspaceExecutionConfigRowIdV1Schema, expectedRevision: NonNegativeSafeIntegerSchema, content: WorkspaceExecutionConfigContentV1Schema })),
}).check(z.superRefine((value, context) => {
  const seen = new Set<string>();
  value.items.forEach((item, index) => {
    if (seen.has(item.rowId)) context.addIssue({ code: "custom", path: ['items', index, 'rowId'], message: 'Workspace config migration row ids must be unique' });
    seen.add(item.rowId);
  });
})));
export type AccountEncryptionMigrateWorkspaceExecutionConfigDirective = z.infer<typeof AccountEncryptionMigrateWorkspaceExecutionConfigDirectiveSchema>;

/** Complete replacements for the explicitly registered private Project row grammar. */
export const AccountEncryptionMigrateProjectRowsDirectiveSchema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({
    key: ProjectAccountRowKeyV1Schema,
    expectedRevision: NonNegativeSafeIntegerSchema,
    content: ProjectAccountRowContentV1Schema,
  })),
}).check(z.superRefine((value, context) => {
  const seen = new Set<string>();
  value.items.forEach((item, index) => {
    const identity = buildProjectAccountRowPhysicalKeyV1(item.key);
    if (seen.has(identity)) context.addIssue({
      code: "custom", path: ['items', index, 'key'],
      message: 'Account migration cannot replace the same Project row twice',
    });
    seen.add(identity);
  });
})));
export type AccountEncryptionMigrateProjectRowsDirective = z.infer<typeof AccountEncryptionMigrateProjectRowsDirectiveSchema>;

export const AccountEncryptionMigrateProjectTrustDirectiveSchema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.union([
    z.strictObject({ project: QualifiedProjectTrustProjectV1Schema, expectedRevision: NonNegativeSafeIntegerSchema, content: ProjectTrustContentV1Schema }),
    z.strictObject({ purpose: z.literal(PROJECT_WORKFLOW_TRUST_PURPOSE_V1), project: QualifiedProjectTrustProjectV1Schema,
      expectedRevision: NonNegativeSafeIntegerSchema, content: ProjectWorkflowTrustContentV1Schema }),
  ])),
}).check(z.superRefine((value, context) => {
  const seen = new Set<string>();
  value.items.forEach((item, index) => {
    const identity = JSON.stringify([item.project.serverId, item.project.projectId, 'purpose' in item ? item.purpose : null]);
    if (seen.has(identity)) context.addIssue({ code: "custom", path: ['items', index, 'project'], message: 'Account migration cannot replace the same Project Trust row twice' });
    seen.add(identity);
  });
})));
export type AccountEncryptionMigrateProjectTrustDirective = z.infer<typeof AccountEncryptionMigrateProjectTrustDirectiveSchema>;

/** Historical Settings use the same atomic request and Account cipher as current Settings. */
export const AccountEncryptionMigrateSettingsHistoryDirectiveSchema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({
    version: NonNegativeSafeIntegerSchema,
    expectedContent: zMini.nullable(AccountSettingsStoredContentEnvelopeSchema),
    content: zMini.nullable(AccountSettingsStoredContentEnvelopeSchema),
  })),
}).check(z.superRefine((value, context) => {
  const versions = new Set<number>();
  value.items.forEach((item, index) => {
    if (versions.has(item.version)) context.addIssue({
      code: 'custom', path: ['items', index, 'version'],
      message: 'Account migration cannot replace the same Settings snapshot twice',
    });
    versions.add(item.version);
  });
})));
export type AccountEncryptionMigrateSettingsHistoryDirective = z.infer<typeof AccountEncryptionMigrateSettingsHistoryDirectiveSchema>;

const AccountEncryptionMigrateApiTokenLabelSourceV1Schema = lazyZodSchema(() => z.strictObject({
    entity: z.literal('account_api_token'),
    field: z.literal('label'),
    id: z.string().check(z.minLength(1), z.trim()),
    label: PrivateLabelReadV1Schema,
}));
const AccountEncryptionMigrateHomeLabelSourceV1Schema = lazyZodSchema(() => z.strictObject({
    entity: z.literal('account_directory_home'),
    field: z.literal('label'),
    id: z.string().check(z.minLength(1), z.trim()),
    label: PrivateLabelReadV1Schema,
}));
const AccountEncryptionMigratePoolLabelSourceV1Schema = lazyZodSchema(() => z.strictObject({
    entity: z.literal('machine_pool'),
    field: z.union([z.literal('name'), z.literal('description')]),
    id: z.string().check(z.minLength(1), z.trim()),
    label: PrivateLabelReadV1Schema,
}));

/** The Home's complete source census for an Account-private-label transition. */
export const AccountEncryptionMigratePrivateLabelSourceV1Schema = lazyZodSchema(() => z.union([
  AccountEncryptionMigrateApiTokenLabelSourceV1Schema,
  AccountEncryptionMigrateHomeLabelSourceV1Schema,
  AccountEncryptionMigratePoolLabelSourceV1Schema,
]));
export type AccountEncryptionMigratePrivateLabelSourceV1 = Readonly<z.infer<
  typeof AccountEncryptionMigratePrivateLabelSourceV1Schema
>>;
export const AccountEncryptionMigratePrivateLabelInventoryV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(AccountEncryptionMigratePrivateLabelSourceV1Schema),
}));
export type AccountEncryptionMigratePrivateLabelInventoryV1 = Readonly<z.infer<
  typeof AccountEncryptionMigratePrivateLabelInventoryV1Schema
>>;

/** Exact replacement binds the source projection without disclosing other recipient envelopes. */
export const AccountEncryptionMigratePrivateLabelItemV1Schema = lazyZodSchema(() => z.union([
  z.extend(AccountEncryptionMigrateApiTokenLabelSourceV1Schema, {
    expectedLabel: PrivateLabelReadV1Schema,
    label: PrivateLabelStoredV1Schema,
  }),
  z.extend(AccountEncryptionMigrateHomeLabelSourceV1Schema, {
    expectedLabel: PrivateLabelReadV1Schema,
    label: PrivateLabelStoredV1Schema,
  }),
  z.extend(AccountEncryptionMigratePoolLabelSourceV1Schema, {
    expectedLabel: PrivateLabelReadV1Schema,
    label: PrivateLabelStoredV1Schema,
  }),
]));
export type AccountEncryptionMigratePrivateLabelItemV1 = Readonly<z.infer<
  typeof AccountEncryptionMigratePrivateLabelItemV1Schema
>>;

/** Complete Account-private-label conversion inventory for one atomic mode transition. */
export const AccountEncryptionMigratePrivateLabelsDirectiveV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(AccountEncryptionMigratePrivateLabelItemV1Schema),
}).check(z.superRefine((value, context) => {
  const identities = new Set<string>();
  value.items.forEach((item, index) => {
    const identity = `${item.entity}:${item.field}:${item.id}`;
    if (identities.has(identity)) {
      context.addIssue({
        code: 'custom',
        path: ['items', index],
        message: 'Account migration cannot replace the same private label twice',
      });
    }
    identities.add(identity);
  });
})));
export type AccountEncryptionMigratePrivateLabelsDirectiveV1 = Readonly<z.infer<
  typeof AccountEncryptionMigratePrivateLabelsDirectiveV1Schema
>>;

export const AccountEncryptionMigrateSettingsHistoryInventoryPageSchema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({
    version: NonNegativeSafeIntegerSchema,
    createdAt: z.string().check(z.iso.datetime()),
    encryptionMode: AccountEncryptionMigrateToModeSchema,
    content: zMini.nullable(AccountSettingsStoredContentEnvelopeSchema),
  })).check(z.maxLength(ACCOUNT_ENCRYPTION_MIGRATE_TRANSITION_COLLECTION_PAGE_MAX_ITEMS)),
  nextBeforeVersion: z.nullable(NonNegativeSafeIntegerSchema),
}));
export type AccountEncryptionMigrateSettingsHistoryInventoryPage = z.infer<typeof AccountEncryptionMigrateSettingsHistoryInventoryPageSchema>;

const AccountEncryptionMigrateCurrentRequestShape: {
  readonly toMode: typeof AccountEncryptionMigrateToModeSchema;
  readonly encryptionOffStatement: z.ZodMiniOptional<typeof AccountEncryptionOffCiphertextSchema>;
  readonly brokerSignerChange: z.ZodMiniOptional<typeof SignedBrokerSignerChangeV1Schema>;
  readonly targetAccountRecipient: z.ZodMiniOptional<typeof AccountPqCurrentBindingProofSchema>;
  readonly expectedAccountVersion: typeof NonNegativeSafeIntegerSchema;
  readonly expectedSigningKeyFingerprint: z.ZodMiniNullable<z.ZodMiniString<string>>;
  readonly expectedContentKeyFingerprint: z.ZodMiniNullable<z.ZodMiniString<string>>;
  readonly expectedSettingsVersion: typeof NonNegativeSafeIntegerSchema;
  readonly settingsContent: zMini.ZodMiniNullable<typeof AccountSettingsStoredContentEnvelopeSchema>;
  readonly settingsHistory: z.ZodMiniOptional<typeof AccountEncryptionMigrateSettingsHistoryDirectiveSchema>;
  readonly connectedServices: typeof AccountEncryptionMigrateConnectedServicesDirectiveSchema;
  readonly automations: typeof AccountEncryptionMigrateAutomationsDirectiveSchema;
  readonly machines: typeof AccountEncryptionMigrateMachinesDirectiveSchema;
  readonly todos: typeof AccountEncryptionMigrateTodosDirectiveSchema;
  readonly workspace: z.ZodMiniOptional<typeof AccountEncryptionMigrateWorkspaceDirectiveSchema>;
  readonly artifacts: typeof AccountEncryptionMigrateArtifactsDirectiveSchema;
  readonly discussions: z.ZodMiniOptional<typeof AccountEncryptionMigrateDiscussionsDirectiveV1Schema>;
  readonly sessions: typeof AccountEncryptionMigrateSessionsDirectiveSchema;
  readonly reviewComments: typeof AccountEncryptionMigrateReviewCommentsDirectiveSchema;
  readonly sessionOrganization: typeof AccountEncryptionMigrateSessionOrganizationDirectiveSchema;
  readonly pets: typeof AccountEncryptionMigratePetsDirectiveSchema;
  readonly pluginRecords: z.ZodMiniOptional<typeof AccountEncryptionMigratePluginRecordsSchema>;
  readonly collections: z.ZodMiniOptional<typeof AccountEncryptionMigrateCollectionRowReplacementsSchema>;
  readonly sessionDrafts: z.ZodMiniOptional<typeof AccountEncryptionMigrateSessionDraftsDirectiveSchema>;
  readonly authoringMemory: z.ZodMiniOptional<typeof AccountEncryptionMigrateAuthoringMemoryDirectiveSchema>;
  readonly promptLibrary: zMini.ZodMiniOptional<typeof AccountEncryptionMigratePromptLibraryDirectiveV1Schema>;
  readonly sessionFollowRules: zMini.ZodMiniOptional<typeof AccountEncryptionMigrateSessionFollowRulesDirectiveV1Schema>;
  readonly remoteHosts: z.ZodMiniOptional<ProtocolZodSchema<z.output<typeof AccountEncryptionMigrateRemoteHostsDirectiveV1Schema>, z.input<typeof AccountEncryptionMigrateRemoteHostsDirectiveV1Schema>>>;
  readonly notificationChannels: z.ZodMiniOptional<ProtocolZodSchema<z.output<typeof AccountEncryptionMigrateNotificationChannelsDirectiveV1Schema>, z.input<typeof AccountEncryptionMigrateNotificationChannelsDirectiveV1Schema>>>;
  readonly connectedPresentation: z.ZodMiniOptional<ProtocolZodSchema<z.output<typeof AccountEncryptionMigrateConnectedPresentationDirectiveV1Schema>, z.input<typeof AccountEncryptionMigrateConnectedPresentationDirectiveV1Schema>>>;
  readonly connectedAcknowledgements: z.ZodMiniOptional<ProtocolZodSchema<z.output<typeof AccountEncryptionMigrateConnectedAcknowledgementsDirectiveV1Schema>, z.input<typeof AccountEncryptionMigrateConnectedAcknowledgementsDirectiveV1Schema>>>;
  readonly providerConnections: z.ZodMiniOptional<typeof AccountEncryptionMigrateProviderConnectionsDirectiveV1Schema>;
  readonly mcpServerCatalog: zMini.ZodMiniOptional<typeof AccountEncryptionMigrateMcpServerCatalogDirectiveV1Schema>;
  readonly acpCatalog: zMini.ZodMiniOptional<typeof AccountEncryptionMigrateAcpCatalogDirectiveV1Schema>;
  readonly connectedConfigurations: zMini.ZodMiniOptional<typeof AccountEncryptionMigrateConnectedConfigurationsDirectiveV1Schema>;
  readonly connectedPurposes: zMini.ZodMiniOptional<typeof AccountEncryptionMigrateConnectedPurposesDirectiveV1Schema>;
  readonly savedSecretResources: zMini.ZodMiniOptional<typeof AccountEncryptionMigrateSavedSecretResourcesDirectiveV1Schema>;
  readonly managedMachinePresets: zMini.ZodMiniOptional<typeof AccountEncryptionMigrateManagedMachinePresetsDirectiveV1Schema>;
  readonly privateLabels: zMini.ZodMiniOptional<typeof AccountEncryptionMigratePrivateLabelsDirectiveV1Schema>;
  readonly profileRows: zMini.ZodMiniOptional<typeof AccountEncryptionMigrateProfileRowsDirectiveSchema>;
  readonly workspaceExecutionConfig: z.ZodMiniOptional<typeof AccountEncryptionMigrateWorkspaceExecutionConfigDirectiveSchema>;
  readonly projectRows: z.ZodMiniOptional<typeof AccountEncryptionMigrateProjectRowsDirectiveSchema>;
  readonly projectTrust: z.ZodMiniOptional<typeof AccountEncryptionMigrateProjectTrustDirectiveSchema>;
  readonly externalAuthProof: zMini.ZodMiniOptional<typeof AccountEncryptionMigrateExternalAuthProofSchema>;
  readonly passwordCredential: z.ZodMiniOptional<typeof AccountEncryptionMigrateTransitionPasswordCredentialSchema>;
} = {
  toMode: AccountEncryptionMigrateToModeSchema,
  /** The person's choice to turn encryption off, sealed for their other devices. */
  encryptionOffStatement: z.optional(AccountEncryptionOffCiphertextSchema),
  /** Hands over what the Broker holds under the former signing key. Left out when it holds nothing or that key is not here. */
  brokerSignerChange: z.optional(SignedBrokerSignerChangeV1Schema),
  targetAccountRecipient: z.optional(AccountPqCurrentBindingProofSchema),
  expectedAccountVersion: NonNegativeSafeIntegerSchema,
  expectedSigningKeyFingerprint:
    z.nullable(z.string().check(z.minLength(1), z.maxLength(256))),
  expectedContentKeyFingerprint:
    z.nullable(z.string().check(z.minLength(1), z.maxLength(256))),
  expectedSettingsVersion: NonNegativeSafeIntegerSchema,
  settingsContent:
    zMini.nullable(AccountSettingsStoredContentEnvelopeSchema),
  settingsHistory: z.optional(AccountEncryptionMigrateSettingsHistoryDirectiveSchema),
  connectedServices:
    AccountEncryptionMigrateConnectedServicesDirectiveSchema,
  automations: AccountEncryptionMigrateAutomationsDirectiveSchema,
  machines: AccountEncryptionMigrateMachinesDirectiveSchema,
  todos: AccountEncryptionMigrateTodosDirectiveSchema,
  workspace: z.optional(AccountEncryptionMigrateWorkspaceDirectiveSchema),
  artifacts: AccountEncryptionMigrateArtifactsDirectiveSchema,
  discussions: z.optional(AccountEncryptionMigrateDiscussionsDirectiveV1Schema),
  sessions: AccountEncryptionMigrateSessionsDirectiveSchema,
  reviewComments: AccountEncryptionMigrateReviewCommentsDirectiveSchema,
  sessionOrganization:
    AccountEncryptionMigrateSessionOrganizationDirectiveSchema,
  pets: AccountEncryptionMigratePetsDirectiveSchema,
  pluginRecords: z.optional(AccountEncryptionMigratePluginRecordsSchema),
  collections: z.optional(AccountEncryptionMigrateCollectionRowReplacementsSchema),
  sessionDrafts: z.optional(AccountEncryptionMigrateSessionDraftsDirectiveSchema),
  authoringMemory: z.optional(AccountEncryptionMigrateAuthoringMemoryDirectiveSchema),
  promptLibrary: zMini.optional(AccountEncryptionMigratePromptLibraryDirectiveV1Schema),
  sessionFollowRules: zMini.optional(AccountEncryptionMigrateSessionFollowRulesDirectiveV1Schema),
  remoteHosts: z.optional(asProtocolZod(accountEncryptionCatalogProtocolSchema(AccountEncryptionMigrateRemoteHostsDirectiveV1Schema))),
  notificationChannels: z.optional(asProtocolZod(accountEncryptionCatalogProtocolSchema(AccountEncryptionMigrateNotificationChannelsDirectiveV1Schema))),
  connectedPresentation: z.optional(asProtocolZod(accountEncryptionCatalogProtocolSchema(AccountEncryptionMigrateConnectedPresentationDirectiveV1Schema))),
  connectedAcknowledgements: z.optional(asProtocolZod(accountEncryptionCatalogProtocolSchema(AccountEncryptionMigrateConnectedAcknowledgementsDirectiveV1Schema))),
  providerConnections: z.optional(AccountEncryptionMigrateProviderConnectionsDirectiveV1Schema),
  mcpServerCatalog: zMini.optional(AccountEncryptionMigrateMcpServerCatalogDirectiveV1Schema),
  acpCatalog: zMini.optional(AccountEncryptionMigrateAcpCatalogDirectiveV1Schema),
  connectedConfigurations: zMini.optional(AccountEncryptionMigrateConnectedConfigurationsDirectiveV1Schema),
  connectedPurposes: zMini.optional(AccountEncryptionMigrateConnectedPurposesDirectiveV1Schema),
  savedSecretResources: zMini.optional(AccountEncryptionMigrateSavedSecretResourcesDirectiveV1Schema),
  managedMachinePresets: zMini.optional(AccountEncryptionMigrateManagedMachinePresetsDirectiveV1Schema),
  privateLabels: zMini.optional(AccountEncryptionMigratePrivateLabelsDirectiveV1Schema),
  profileRows: zMini.optional(AccountEncryptionMigrateProfileRowsDirectiveSchema),
  workspaceExecutionConfig: z.optional(AccountEncryptionMigrateWorkspaceExecutionConfigDirectiveSchema),
  projectRows: z.optional(AccountEncryptionMigrateProjectRowsDirectiveSchema),
  projectTrust: z.optional(AccountEncryptionMigrateProjectTrustDirectiveSchema),
  externalAuthProof:
    zMini.optional(AccountEncryptionMigrateExternalAuthProofSchema),
  passwordCredential:
    z.optional(AccountEncryptionMigrateTransitionPasswordCredentialSchema),
} as const;

export const AccountEncryptionMigrateUnsignedRequestSchema: z.ZodMiniObject<
  typeof AccountEncryptionMigrateCurrentRequestShape & {
    keyProof: z.ZodMiniOptional<typeof AccountEncryptionMigrateUnsignedKeyProofSchema>;
  },
  z.core.$strict
> = lazyZodSchema(() => z.strictObject({
    ...AccountEncryptionMigrateCurrentRequestShape,
    keyProof: z.optional(AccountEncryptionMigrateUnsignedKeyProofSchema),
  }).check(z.superRefine((request, context) => {
    refineAccountEncryptionMigrateRequest(request, context, {
      requireE2eeKeyProof: true,
    });
  })));
export type AccountEncryptionMigrateUnsignedRequest = z.infer<
  typeof AccountEncryptionMigrateUnsignedRequestSchema
>;

export const AccountEncryptionMigrateRequestSchema: z.ZodMiniObject<
  typeof AccountEncryptionMigrateCurrentRequestShape & {
    keyProof: z.ZodMiniOptional<typeof AccountEncryptionMigrateKeyProofSchema>;
  },
  z.core.$strict
> = lazyZodSchema(() => z.strictObject({
    ...AccountEncryptionMigrateCurrentRequestShape,
    keyProof: z.optional(AccountEncryptionMigrateKeyProofSchema),
  }).check(z.superRefine((request, context) => {
    refineAccountEncryptionMigrateRequest(request, context, {
      requireE2eeKeyProof: false,
    });
  })));
export type AccountEncryptionMigrateRequest = z.infer<
  typeof AccountEncryptionMigrateRequestSchema
>;

const ACCOUNT_ENCRYPTION_MIGRATE_REQUEST_BINDING_DIGEST_V1_PREFIX =
  'aemrb1_';
const ACCOUNT_ENCRYPTION_MIGRATE_PROOF_SIGNING_DOMAIN_V1 =
  'happier.account-encryption-migrate-proof.v1';

type AccountEncryptionMigrateRequestBindingParamsV1 = Readonly<{
  request: (
    | AccountEncryptionMigrateUnsignedRequest
    | AccountEncryptionMigrateRequest
  ) & Readonly<{
    externalAuthProof?: unknown;
  }>;
  accountId: string;
  sourceMode: 'plain' | 'e2ee';
}>;

function normalizeAccountEncryptionMigrateRequestBindingV1(
  params: AccountEncryptionMigrateRequestBindingParamsV1,
) {
  const accountId = z.string().check(z.trim(), z.minLength(1), z.maxLength(256)).parse(
    params.accountId,
  );
  const sourceMode = AccountEncryptionMigrateToModeSchema.parse(
    params.sourceMode,
  );
  // The fresh external-auth artifact authorizes the already-bound digest, so it
  // is excluded before the migration request's strict schema is parsed. Its
  // strict shape remains auth-owned; every other unknown request field still
  // reaches and fails the strict migration schema below.
  const {
    externalAuthProof: _externalAuthProof,
    ...requestWithoutExternalAuthProof
  } = params.request;
  const signedRequest = AccountEncryptionMigrateRequestSchema.safeParse(
    requestWithoutExternalAuthProof,
  );
  const request = signedRequest.success
    ? AccountEncryptionMigrateUnsignedRequestSchema.parse({
        ...signedRequest.data,
        // This is the only unstable outer signature in the current request
        // schema. Future outer authorization artifacts must be excluded here
        // explicitly rather than acquiring a second request serializer.
        ...(signedRequest.data.keyProof
          ? {
              keyProof: {
                v: signedRequest.data.keyProof.v,
                publicKey: signedRequest.data.keyProof.publicKey,
                contentPublicKey:
                  signedRequest.data.keyProof.contentPublicKey,
                contentPublicKeySig:
                  signedRequest.data.keyProof.contentPublicKeySig,
              },
            }
          : {}),
      })
    : AccountEncryptionMigrateUnsignedRequestSchema.parse(
        requestWithoutExternalAuthProof,
      );
  if (sourceMode === request.toMode) {
    throw new Error(
      'Account encryption migration request binding requires distinct source and target modes',
    );
  }

  let proposedSigningKeyFingerprint =
    request.expectedSigningKeyFingerprint;
  let proposedContentKeyFingerprint =
    request.expectedContentKeyFingerprint;
  if (request.toMode === 'e2ee') {
    const keyProof = request.keyProof;
    if (!keyProof) {
      throw new Error(
        'Account encryption migration request binding requires an e2ee key proof',
      );
    }
    proposedSigningKeyFingerprint =
      computeAccountEncryptionMigrateKeyFingerprintV1(
        decodeBase64(keyProof.publicKey),
      );
    proposedContentKeyFingerprint = keyProof.contentPublicKey
      ? computeAccountEncryptionMigrateKeyFingerprintV1(
          decodeBase64(keyProof.contentPublicKey),
        )
      : null;
  }

  return {
    domain: ACCOUNT_ENCRYPTION_MIGRATE_PROOF_SIGNING_DOMAIN_V1,
    accountId,
    sourceMode,
    targetMode: request.toMode,
    expectedAccountVersion: request.expectedAccountVersion,
    expectedSettingsVersion: request.expectedSettingsVersion,
    currentSigningKeyFingerprint:
      request.expectedSigningKeyFingerprint,
    currentContentKeyFingerprint:
      request.expectedContentKeyFingerprint,
    proposedSigningKeyFingerprint,
    proposedContentKeyFingerprint,
    request,
  } as const;
}

function serializeAccountEncryptionMigrateRequestBindingV1(
  params: AccountEncryptionMigrateRequestBindingParamsV1,
): string {
  return createCanonicalJsonSigningInput(
    normalizeAccountEncryptionMigrateRequestBindingV1(params),
  );
}

function createAccountEncryptionMigrateRequestBindingDigestBytesV1(
  params: AccountEncryptionMigrateRequestBindingParamsV1,
): Uint8Array {
  return sha256(
    utf8ToBytes(
      serializeAccountEncryptionMigrateRequestBindingV1(params),
    ),
  );
}

export function createAccountEncryptionMigrateRequestBindingDigestV1(
  params: AccountEncryptionMigrateRequestBindingParamsV1,
): AccountEncryptionMigrateRequestBindingDigestV1 {
  return AccountEncryptionMigrateRequestBindingDigestV1Schema.parse(
    `${
      ACCOUNT_ENCRYPTION_MIGRATE_REQUEST_BINDING_DIGEST_V1_PREFIX
    }${
      encodeBase64(
        createAccountEncryptionMigrateRequestBindingDigestBytesV1(
          params,
        ),
        'base64url',
      )
    }`,
  );
}

export function createAccountEncryptionMigrateProofSigningInputV1(
  params: Readonly<{
    request:
      | AccountEncryptionMigrateUnsignedRequest
      | AccountEncryptionMigrateRequest;
    accountId: string;
    sourceMode: 'plain' | 'e2ee';
  }>,
): Uint8Array {
  if (params.request.toMode !== 'e2ee' || !params.request.keyProof) {
    throw new Error(
      'Account encryption migration proof requires an e2ee request',
    );
  }
  return utf8ToBytes(
    `${ACCOUNT_ENCRYPTION_MIGRATE_PROOF_SIGNING_DOMAIN_V1}\u0000${
      encodeBase64(
        createAccountEncryptionMigrateRequestBindingDigestBytesV1(
          params,
        ),
        'base64url',
      )
    }`,
  );
}

export function attachAccountEncryptionMigrateProofSignatureV1(
  params: Readonly<{
    request: AccountEncryptionMigrateUnsignedRequest;
    signature: string;
  }>,
): AccountEncryptionMigrateRequest {
  const request = AccountEncryptionMigrateUnsignedRequestSchema.parse(
    params.request,
  );
  if (request.toMode !== 'e2ee' || !request.keyProof) {
    throw new Error(
      'Account encryption migration proof requires an e2ee request',
    );
  }
  return AccountEncryptionMigrateRequestSchema.parse({
    ...request,
    keyProof: {
      ...request.keyProof,
      signature: params.signature,
    },
  });
}

/** The external-auth handoff binds only the canonical one-request migration. */
export const AccountEncryptionMigrateExternalAuthBindingDigestV1Schema =
  AccountEncryptionMigrateRequestBindingDigestV1Schema;
export type AccountEncryptionMigrateExternalAuthBindingDigestV1 = z.infer<
  typeof AccountEncryptionMigrateExternalAuthBindingDigestV1Schema
>;

// Declarations name each part: the fully inferred response exceeds the
// compiler's serialization limit (TS7056) as its row schemas grow.
export interface AccountEncryptionMigrateSuccessResponse {
  success: true;
  mode: z.output<typeof AccountEncryptionMigrateToModeSchema>;
  accountVersion: number;
  settingsVersion: number;
  authoringMemory?: { rows: z.output<typeof AuthoringMemoryRowV1Schema>[] } | undefined;
  promptLibrary?: z.output<typeof AccountEncryptionMigratePromptLibraryResultV1Schema> | undefined;
  sessionFollowRules?: z.output<typeof AccountEncryptionMigrateSessionFollowRulesResultV1Schema> | undefined;
  remoteHosts?: z.output<typeof AccountEncryptionMigrateRemoteHostsResultV1Schema> | undefined;
  notificationChannels?: z.output<typeof AccountEncryptionMigrateNotificationChannelsResultV1Schema> | undefined;
  connectedPresentation?: z.output<typeof AccountEncryptionMigrateConnectedPresentationResultV1Schema> | undefined;
  connectedAcknowledgements?: z.output<typeof AccountEncryptionMigrateConnectedAcknowledgementsResultV1Schema> | undefined;
  providerConnections?: z.output<typeof AccountEncryptionMigrateProviderConnectionsResultV1Schema> | undefined;
  mcpServerCatalog?: z.output<typeof AccountEncryptionMigrateMcpServerCatalogResultV1Schema> | undefined;
  acpCatalog?: z.output<typeof AccountEncryptionMigrateAcpCatalogResultV1Schema> | undefined;
  connectedConfigurations?: z.output<typeof AccountEncryptionMigrateConnectedConfigurationsResultV1Schema> | undefined;
  connectedPurposes?: z.output<typeof AccountEncryptionMigrateConnectedPurposesResultV1Schema> | undefined;
  profileRows?: z.output<typeof AccountEncryptionMigrateProfileRowsResultSchema> | undefined;
  workspaceExecutionConfig?: { rows: z.output<typeof WorkspaceExecutionConfigRowV1Schema>[] } | undefined;
  projectRows?: { rows: z.output<typeof ProjectAccountRowV1Schema>[] } | undefined;
  projectTrust?: { rows: z.output<typeof ProjectTrustInventoryRowV1Schema>[] } | undefined;
  sessionDrafts?:
    | { records: z.output<typeof SessionDraftRecordV1Schema>[] }
    | { v: 2; records: z.output<typeof SessionDraftRecordV2Schema>[] }
    | undefined;
  brokerSignerChange?: z.output<typeof BrokerSignerChangeDeliveryV1Schema> | undefined;
}

export const AccountEncryptionMigrateSuccessResponseSchema: z.ZodMiniType<AccountEncryptionMigrateSuccessResponse> = lazyZodSchema(() => z.strictObject({
    success: z.literal(true),
    mode: AccountEncryptionMigrateToModeSchema,
    accountVersion: NonNegativeSafeIntegerSchema,
    settingsVersion: NonNegativeSafeIntegerSchema,
    authoringMemory: z.optional(z.strictObject({ rows: z.array(AuthoringMemoryRowV1Schema) })),
    promptLibrary: zMini.optional(AccountEncryptionMigratePromptLibraryResultV1Schema),
    sessionFollowRules: zMini.optional(AccountEncryptionMigrateSessionFollowRulesResultV1Schema),
    remoteHosts: z.optional(asProtocolZod(accountEncryptionCatalogProtocolSchema(AccountEncryptionMigrateRemoteHostsResultV1Schema))),
    notificationChannels: z.optional(asProtocolZod(accountEncryptionCatalogProtocolSchema(AccountEncryptionMigrateNotificationChannelsResultV1Schema))),
    connectedPresentation: z.optional(asProtocolZod(accountEncryptionCatalogProtocolSchema(AccountEncryptionMigrateConnectedPresentationResultV1Schema))),
    connectedAcknowledgements: z.optional(asProtocolZod(accountEncryptionCatalogProtocolSchema(AccountEncryptionMigrateConnectedAcknowledgementsResultV1Schema))),
    providerConnections: z.optional(AccountEncryptionMigrateProviderConnectionsResultV1Schema),
    mcpServerCatalog: zMini.optional(AccountEncryptionMigrateMcpServerCatalogResultV1Schema),
    acpCatalog: zMini.optional(AccountEncryptionMigrateAcpCatalogResultV1Schema),
    connectedConfigurations: zMini.optional(AccountEncryptionMigrateConnectedConfigurationsResultV1Schema),
    connectedPurposes: zMini.optional(AccountEncryptionMigrateConnectedPurposesResultV1Schema),
    profileRows: zMini.optional(AccountEncryptionMigrateProfileRowsResultSchema),
    workspaceExecutionConfig: z.optional(z.strictObject({ rows: z.array(WorkspaceExecutionConfigRowV1Schema) })),
    projectRows: z.optional(z.strictObject({ rows: z.array(ProjectAccountRowV1Schema) })),
    projectTrust: z.optional(z.strictObject({ rows: z.array(ProjectTrustInventoryRowV1Schema) })),
    sessionDrafts: z.optional(z.union([
      z.strictObject({
        records: z.array(SessionDraftRecordV1Schema),
      }),
      z.strictObject({
        v: z.literal(2),
        records: z.array(SessionDraftRecordV2Schema),
      }),
    ])),
    brokerSignerChange: z.optional(BrokerSignerChangeDeliveryV1Schema),
  }));

export const AccountEncryptionMigrateInvalidParamsReasonSchema = lazyZodSchema(() => z.enum([
  'restore_required',
  'key_proof_required',
  'recipient_key_unavailable',
  'migration_inventory_changed',
  'workflow_admission_approval_pending',
  'home_computers_present',
  'broker_operation_unavailable',
  BROKER_SIGNER_CHANGE_UNDELIVERED_V1,
]));
export type AccountEncryptionMigrateInvalidParamsReason = z.infer<
  typeof AccountEncryptionMigrateInvalidParamsReasonSchema
>;

export const AccountEncryptionMigrateBlockersResponseSchema =
  lazyZodSchema(() => z.strictObject({
    pets: z.boolean(),
    pluginWebhooks: z.boolean(),
    linkedArtifactIds: z.array(z.string()),
  }));

export const AccountEncryptionMigrateTooLargeResponseSchema =
  lazyZodSchema(() => z.strictObject({
    error: z.literal('migration_too_large'),
    reason: z.optional(z.literal('transaction_deadline')),
  }));

export const AccountEncryptionMigrateBadRequestResponseSchema =
  lazyZodSchema(() => z.discriminatedUnion('error', [
    z.strictObject({
        error: z.literal('invalid-params'),
        reason: z.optional(AccountEncryptionMigrateInvalidParamsReasonSchema),
        presetWithComputerToDelete: z.optional(z.string()),
      }),
    z.strictObject({ error: z.literal('connected_services_not_empty') }),
    z.strictObject({ error: z.literal('automations_not_empty') }),
    z.strictObject({ error: z.literal('machines_not_empty') }),
    z.strictObject({ error: z.literal('todos_not_empty') }),
    z.strictObject({ error: z.literal('artifacts_not_empty') }),
    z.strictObject({ error: z.literal('review_comments_not_empty') }),
    z.strictObject({ error: z.literal('session_organization_not_empty') }),
    z.strictObject({ error: z.literal('pets_not_empty') }),
    z.strictObject({ error: z.literal('plugin_webhooks_pending') }),
    AccountEncryptionMigrateTooLargeResponseSchema,
    z.strictObject({
      error: z.literal('metadata_privacy_upgrade_required'),
    }),
  ]));
export type AccountEncryptionMigrateBadRequestResponse = z.infer<
  typeof AccountEncryptionMigrateBadRequestResponseSchema
>;

export const AccountEncryptionMigrateForbiddenResponseSchema = lazyZodSchema(() => z.strictObject({ error: z.enum(['e2ee-required', 'plaintext-only']) }));
export type AccountEncryptionMigrateForbiddenResponse = z.infer<
  typeof AccountEncryptionMigrateForbiddenResponseSchema
>;

export const AccountEncryptionMigrateNotFoundResponseSchema = lazyZodSchema(() => z.strictObject({ error: z.literal('not_found') }));
export const AccountEncryptionMigrateNotFoundResponseAnswerSchema: typeof AccountEncryptionMigrateNotFoundResponseSchema =
  createAnswerReadSchema(AccountEncryptionMigrateNotFoundResponseSchema);
export type AccountEncryptionMigrateNotFoundResponse = z.infer<
  typeof AccountEncryptionMigrateNotFoundResponseSchema
>;

export const AccountEncryptionMigrateConflictResponseSchema = lazyZodSchema(() => z.strictObject({
    error: z.literal('version-mismatch'),
    currentVersion: NonNegativeSafeIntegerSchema,
  }));
export type AccountEncryptionMigrateConflictResponse = z.infer<
  typeof AccountEncryptionMigrateConflictResponseSchema
>;

export const AccountEncryptionMigrateInternalResponseSchema = lazyZodSchema(() => z.strictObject({ error: z.literal('internal') }));
export type AccountEncryptionMigrateInternalResponse = z.infer<
  typeof AccountEncryptionMigrateInternalResponseSchema
>;

export const AccountEncryptionMigrateAnyErrorResponseSchema = lazyZodSchema(() => z.union([
  ArtifactQuotaExceededV1Schema,
  ArtifactKeyHandoffRequiredResponseV1Schema,
  AccountEncryptionMigrateBadRequestResponseSchema,
  AccountEncryptionMigrateForbiddenResponseSchema,
  AccountEncryptionMigrateNotFoundResponseSchema,
  AccountEncryptionMigrateConflictResponseSchema,
  AccountEncryptionMigrateInternalResponseSchema,
]));
export const AccountEncryptionMigrateAnyErrorResponseAnswerSchema: typeof AccountEncryptionMigrateAnyErrorResponseSchema =
  createAnswerReadSchema(AccountEncryptionMigrateAnyErrorResponseSchema);
export type AccountEncryptionMigrateAnyErrorResponse = z.infer<
  typeof AccountEncryptionMigrateAnyErrorResponseSchema
>;

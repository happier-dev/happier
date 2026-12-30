import { SignedBrokerPermissionV1Schema } from '../../broker/brokerPermissionV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { PlannedSessionTeamCredentialContextV1Schema } from './resourceV1.js';

import {
  computeCanonicalDomainSeparatedDigest,
} from '../../crypto/canonicalDigest.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, XWING_BOX_V1_OVERHEAD_BYTES } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { openXWingBoxV1, sealXWingBoxV1, type XWingDraft11Kem, type XWingDraft11Recipient } from '../../crypto/xWingBoxV1.js';
import { ResourceCurrentAccountRecipientV1Schema } from '../resourceGrantAccessV1.js';
import {
  BOX_BUNDLE_MIN_BYTES,
  openBoxBundle,
  sealBoxBundle,
} from '../../crypto/boxBundle.js';
import {
  QualifiedConnectedAccountCredentialPayloadV1Schema,
  type QualifiedConnectedAccountCredentialPayloadV1,
} from '../../connect/qualifiedConnectedAccountContentEnvelope.js';
import { QualifiedConnectedAccountRefSchema } from '../../connect/qualifiedConnectedAccountPersistence.js';
import { StrictJsonValueSchema, type JsonValue } from '../../json/strictJsonValue.js';
import { PluginContributionIdentityV1Schema, type PluginContributionIdentityV1 } from '../../plugins/contributionIdentity.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { ProviderConnectionIdSchema, ProviderLocalIdSchema } from '../../providers/ids.js';
import { ProviderCredentialTransportV1Schema } from '../../providers/credentials/v1.js';
import { CustomProviderTemplateV1Schema } from '../../providers/connections/customTemplateV1.js';
import { ProviderManualModelV1Schema } from '../../providers/settings/v1.js';
import { ProviderEndpointUrlSyntaxSchema } from '../../providers/endpointUrlSchema.js';
import { ProviderWireProtocolSchema } from '../../providers/capabilities/v1.js';
import { ACCOUNT_SETTINGS_MAX_SAVED_SECRETS_BYTES } from '../../account/settings/catalog/accountSettingBounds.js';
import { TeamCredentialSourceBindingV1Schema } from './sourceBindingV1.js';
import { TeamCredentialDirectMaterialIdentityV1Schema } from './directMaterialCensusV1.js';
import { TeamCredentialActionOperationConsumerV1Schema } from './actionOperationV1.js';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '../../connect/pluginConnectedAccountAuthenticationV2.js';
import { MachineInstallationProofV1Schema } from '../../machines/identity/installationIdentity.js';
import { SessionTeamCredentialNativeDeliveryV1Schema } from './sessionBindingIntentV1.js';
import { TeamCredentialProviderModelCatalogEntryV1Schema } from './resourceV1.js';
import { DaemonProviderNativeSourceV1Schema } from '../../rpc/providers.js';
import { TeamCredentialProviderModelDirectMaterialUseV1Schema,
  TeamCredentialConnectedServiceDirectMaterialUseV1Schema,
  TeamCredentialSourceVersionV1Schema as SourceVersionSchema } from './directMaterialUseV1.js';
export { TeamCredentialDirectMaterialUseV1Schema, type TeamCredentialDirectMaterialUseV1 } from './directMaterialUseV1.js';
export {
  TeamCredentialDirectMaterialReconcileInputV1Schema,
  TeamCredentialDirectMaterialReconcileOutputV1Schema,
} from './directMaterialReconcileV1.js';
export type {
  TeamCredentialDirectMaterialReconcileInputV1,
  TeamCredentialDirectMaterialReconcileOutputV1,
} from './directMaterialReconcileV1.js';
export {
  TeamCredentialDirectMaterialCensusInputV1Schema,
  TeamCredentialDirectMaterialCensusOutputV1Schema,
} from './directMaterialCensusV1.js';
export type {
  TeamCredentialDirectMaterialCensusInputV1,
  TeamCredentialDirectMaterialCensusOutputV1,
} from './directMaterialCensusV1.js';

const BoundedIdentitySchema = TeamCredentialDirectMaterialIdentityV1Schema;

/** Installed-guest-only arm of the existing private binding read transport.
 * This carries a client placeholder, never the controller's source ticket. */
export const TeamCredentialNativeBindingReadBodyV1Schema = lazyZodSchema(() => z.strictObject({
  purpose: z.literal('vendor_native_binding'),
  homeId: BoundedIdentitySchema, teamId: BoundedIdentitySchema, resourceId: BoundedIdentitySchema,
  sessionId: BoundedIdentitySchema, managedId: BoundedIdentitySchema, bindingKey: BoundedIdentitySchema,
  expectedResourceRevision: z.int().check(z.gte(0)),
  expectedSourceRevision: BoundedIdentitySchema, expectedProviderTicket: BoundedIdentitySchema,
  machineId: BoundedIdentitySchema, installationId: BoundedIdentitySchema,
}));
export const TeamCredentialNativeBindingReadRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...TeamCredentialNativeBindingReadBodyV1Schema.shape, proof: MachineInstallationProofV1Schema,
}));
export type TeamCredentialNativeBindingReadRequestV1 = z.infer<typeof TeamCredentialNativeBindingReadRequestV1Schema>;
export function computeTeamCredentialNativeBindingReadDigestV1(input: z.infer<typeof TeamCredentialNativeBindingReadBodyV1Schema>): string {
  const body = TeamCredentialNativeBindingReadBodyV1Schema.parse(input);
  return computeCanonicalDomainSeparatedDigest('happier.team-credential.native-binding-read.v1', [
    body.homeId, body.teamId, body.resourceId, body.sessionId, body.managedId, body.bindingKey,
    String(body.expectedResourceRevision), body.expectedSourceRevision, body.expectedProviderTicket,
    body.machineId, body.installationId,
  ]);
}
export const TeamCredentialNativeBindingReadResponseV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('prepared'), binding: SessionTeamCredentialNativeDeliveryV1Schema }),
  z.strictObject({ status: z.literal('ready'), binding: SessionTeamCredentialNativeDeliveryV1Schema,
    model: TeamCredentialProviderModelCatalogEntryV1Schema,
    endpoint: DaemonProviderNativeSourceV1Schema.shape.endpoint,
    credentialTransport: DaemonProviderNativeSourceV1Schema.shape.credentialTransport,
    placeholder: z.string().check(z.minLength(1)),
  }),
  z.strictObject({ status: z.literal('unavailable'), reason: z.enum(['binding_unavailable', 'binding_removed', 'installation_unknown']) }),
]));
export type TeamCredentialNativeBindingReadResponseV1 = z.infer<typeof TeamCredentialNativeBindingReadResponseV1Schema>;
const MAX_DIRECT_MATERIAL_PLAINTEXT_BYTES = 4_000_000;
const RecipientContentPublicKeySchema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(512), z.refine((value) => {
  try {
    const bytes = decodeBase64(value, 'base64');
    return bytes.byteLength === 32 && encodeBase64(bytes, 'base64') === value;
  } catch {
    return false;
  }
}, 'Expected a canonical base64 X25519 public key')));
export const DirectMaterialUnavailableReasonSchema = lazyZodSchema(() => z.enum([
  'preparing',
  'source_changed',
  'recipient_binding_changed',
  'access_removed',
  'team_seat_required',
  'disabled',
  'temporarily_unavailable',
  'unsupported_direct_source',
  'invalid_material',
  'resource_corrupt',
]));

// Use a regular union here because PluginContributionIdentityV1Schema is a
// protocol-composable schema whose internal definition is intentionally not
// exposed as a Zod discriminant to callers.
export const TeamCredentialSourceMemberV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    kind: z.literal('connected_account'),
    service: asProtocolZod(PluginContributionIdentityV1Schema),
    connectedAccountId: BoundedIdentitySchema,
  }),
  z.strictObject({
    kind: z.literal('provider_credential_slot'),
    connectionId: ProviderConnectionIdSchema,
    credentialSlotId: ProviderLocalIdSchema,
  }),
]));
export type TeamCredentialSourceMemberV1 = z.infer<typeof TeamCredentialSourceMemberV1Schema>;

/**
 * The configuration is a source-resolved snapshot. It intentionally has no
 * Saved Secret ids or Account-scoped ciphertext, so a recipient cannot turn a
 * direct material row into a source configuration writer.
 */
export const TeamCredentialDirectConnectedAccountConfigurationV1Schema = lazyZodSchema(() => z.strictObject({
  values: z.record(BoundedIdentitySchema, StrictJsonValueSchema).check(z.superRefine((values, context) => {
    if (Object.keys(values).length > 64) {
      context.addIssue({ code: 'custom', message: 'Connected-account configuration values exceed the field limit' });
    }
  })),
  secretValues: z.record(BoundedIdentitySchema, z.string().check(z.minLength(1), z.maxLength(64 * 1024))).check(z.superRefine((values, context) => {
    if (Object.keys(values).length > 64) {
      context.addIssue({ code: 'custom', message: 'Connected-account configuration secrets exceed the field limit' });
    }
  })),
}));
export type TeamCredentialDirectConnectedAccountConfigurationV1 = z.infer<
  typeof TeamCredentialDirectConnectedAccountConfigurationV1Schema
>;

const ConnectedAccountMaterialSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('qualified_connected_account'),
  credential: QualifiedConnectedAccountCredentialPayloadV1Schema,
  configuration: z.nullable(TeamCredentialDirectConnectedAccountConfigurationV1Schema),
  authenticationModeId: BoundedIdentitySchema,
}));

// Every address of the shared connection this one key serves; the start takes the chosen row's.
const ProviderMaterialEndpointsSchema = lazyZodSchema(() => z.array(z.strictObject({
  endpointTemplateId: BoundedIdentitySchema,
  normalizedUrl: ProviderEndpointUrlSyntaxSchema,
  protocol: ProviderWireProtocolSchema,
  publicHeaders: z.record(z.string(), z.string()),
  credentialTransport: ProviderCredentialTransportV1Schema,
})).check(z.minLength(1)));

const ProviderMaterialSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('provider_api_key'),
  value: z.string().check(z.minLength(1), z.superRefine((value, context) => {
    if (new TextEncoder().encode(value).byteLength > ACCOUNT_SETTINGS_MAX_SAVED_SECRETS_BYTES) {
      context.addIssue({ code: 'custom', message: 'Provider credential exceeds the Saved Secret size limit' });
    }
  })),
  runtimeBinding: z.union([
    z.strictObject({
      provider: z.strictObject({
        identity: asProtocolZod(PluginContributionIdentityV1Schema),
        definitionRevision: z.number().check(z.int(), z.nonnegative()),
      }),
      custom: z.optional(z.never()),
      endpoints: ProviderMaterialEndpointsSchema,
    }),
    z.strictObject({
      provider: z.null(),
      custom: z.strictObject({
        template: CustomProviderTemplateV1Schema,
        manualModels: z.array(ProviderManualModelV1Schema),
      }),
      endpoints: ProviderMaterialEndpointsSchema,
    }),
  ]),
}));

export const TeamCredentialDirectMaterialPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  domain: z.literal('happier.team-credential-direct-material'),
  homeServerIdentityId: BoundedIdentitySchema,
  teamId: z.nullable(BoundedIdentitySchema),
  resourceId: BoundedIdentitySchema,
  resourceRevision: z.number().check(z.int(), z.nonnegative()),
  recipientAccountId: BoundedIdentitySchema,
  sourceMember: TeamCredentialSourceMemberV1Schema,
  sourceVersion: SourceVersionSchema,
  material: z.union([ConnectedAccountMaterialSchema, ProviderMaterialSchema]),
}));
export type TeamCredentialDirectMaterialPayloadV1 = z.infer<typeof TeamCredentialDirectMaterialPayloadV1Schema>;

export const TeamCredentialBrokerPermissionStoredV1Schema = lazyZodSchema(() => z.extend(SignedBrokerPermissionV1Schema, {
  t: z.literal('broker_permission'),
  ending: z.optional(z.literal(true)),
  // Home-owned pin for a verified Plain source; the upsert rejects client-supplied values.
  ownerSigningPublicKey: z.optional(z.string().check(z.minLength(1))),
}));
export type TeamCredentialBrokerPermissionStoredV1 = z.infer<typeof TeamCredentialBrokerPermissionStoredV1Schema>;

export const TeamCredentialDirectMaterialStoredV1Schema = lazyZodSchema(() => z.discriminatedUnion('t', [
  z.strictObject({
    t: z.literal('plain'),
    v: TeamCredentialDirectMaterialPayloadV1Schema,
  }),
  z.strictObject({
    t: z.literal('encrypted'),
    c: z.string().check(z.minLength(1), z.maxLength(5_500_000), z.refine((value) => {
      try {
        const bytes = decodeBase64(value, 'base64');
        return bytes.byteLength >= BOX_BUNDLE_MIN_BYTES
          && bytes.byteLength <= MAX_DIRECT_MATERIAL_PLAINTEXT_BYTES + BOX_BUNDLE_MIN_BYTES
          && encodeBase64(bytes, 'base64') === value;
      } catch {
        return false;
      }
    }, 'Expected canonical padded base64 box bundle')),
  }),
  z.strictObject({
    t: z.literal('encrypted-other'),
    c: z.string().check(z.minLength(1), z.maxLength(5_500_000), z.refine((value) => {
      try {
        const bytes = decodeBase64(value, 'base64');
        return bytes[0] === ENCRYPTED_DATA_KEY_OTHER_TAG
          && bytes.byteLength > XWING_BOX_V1_OVERHEAD_BYTES
          && bytes.byteLength <= MAX_DIRECT_MATERIAL_PLAINTEXT_BYTES + XWING_BOX_V1_OVERHEAD_BYTES
          && encodeBase64(bytes, 'base64') === value;
      } catch {
        return false;
      }
    }, 'Expected a canonical X-Wing box')),
  }),
  TeamCredentialBrokerPermissionStoredV1Schema,
]).check(z.refine(stored => stored.t !== 'broker_permission' || stored.permission.subject.kind === 'person')));
export type TeamCredentialDirectMaterialStoredV1 = z.infer<typeof TeamCredentialDirectMaterialStoredV1Schema>;

export const TEAM_CREDENTIAL_DIRECT_MATERIAL_HTTP_PATH_V1 = '/v2/teams/:teamId/credential-resources/:resourceId/direct-material';
export const ACCOUNT_CREDENTIAL_DIRECT_MATERIAL_HTTP_PATH_V1 = '/v2/credential-resources/:resourceId/direct-material';

export const TeamCredentialDirectMaterialRouteParamsV1Schema = lazyZodSchema(() => z.strictObject({
  teamId: BoundedIdentitySchema,
  resourceId: BoundedIdentitySchema,
}));

export const AccountCredentialDirectMaterialRouteParamsV1Schema = lazyZodSchema(() => z.strictObject({
  resourceId: BoundedIdentitySchema,
}));

export function teamCredentialDirectMaterialPathV1(params: Readonly<{ teamId: string | null; resourceId: string }>): string {
  const resourceId = encodeURIComponent(params.resourceId);
  return params.teamId === null
    ? ACCOUNT_CREDENTIAL_DIRECT_MATERIAL_HTTP_PATH_V1.replace(':resourceId', resourceId)
    : TEAM_CREDENTIAL_DIRECT_MATERIAL_HTTP_PATH_V1.replace(':resourceId', resourceId).replace(':teamId', encodeURIComponent(params.teamId));
}

export const TeamCredentialDirectMaterialReadQueryV1Schema = lazyZodSchema(() => z.discriminatedUnion('view', [
  z.strictObject({ view: z.literal('readiness') }),
  z.strictObject({
    view: z.literal('broker-permission-preparation'),
    cursor: z.optional(BoundedIdentitySchema),
  }),
  z.strictObject({ view: z.literal('broker-permission') }),
  z.strictObject({
    view: z.literal('preparation'),
    sourceMemberKey: SourceVersionSchema,
    cursor: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(512))),
  }),
  z.strictObject({
    view: z.literal('census'),
    cursor: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(512))),
  }),
]));

export const TeamCredentialBrokerPermissionPreparationV1Schema = lazyZodSchema(() => z.strictObject({
  resourceRevision: z.number().check(z.int(), z.nonnegative()),
  sourceMemberKey: SourceVersionSchema,
  sourceVersion: SourceVersionSchema,
  recipients: z.array(z.strictObject({
    accountId: BoundedIdentitySchema,
    signingPublicKey: z.string().check(z.minLength(1)),
    fingerprint: SourceVersionSchema,
    recipientMode: z.enum(['plain', 'e2ee']),
    previous: z.nullable(TeamCredentialBrokerPermissionStoredV1Schema),
    storedSourceVersion: z.nullable(SourceVersionSchema),
  })),
  nextCursor: z.nullable(BoundedIdentitySchema),
}));

export const TeamCredentialBrokerPermissionReadV1Schema = lazyZodSchema(() => z.strictObject({
  account: asProtocolZod(QualifiedConnectedAccountRefSchema),
  ownerSigningPublicKey: z.string().check(z.minLength(1)),
  stored: TeamCredentialBrokerPermissionStoredV1Schema,
}));

export const TeamCredentialDirectMaterialConsumerV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  TeamCredentialActionOperationConsumerV1Schema,
  z.strictObject({ kind: z.literal('platform_operation'), deploymentId: BoundedIdentitySchema,
    environmentId: BoundedIdentitySchema, operationId: BoundedIdentitySchema }),
  z.strictObject({ kind: z.literal('session'), sessionId: BoundedIdentitySchema }),
  z.strictObject({
    kind: z.literal('provider_model_catalog'),
    machineId: BoundedIdentitySchema,
    expectedResourceRevision: z.number().check(z.int(), z.nonnegative()),
    plannedSession: z.optional(PlannedSessionTeamCredentialContextV1Schema),
    sessionId: z.optional(BoundedIdentitySchema),
  }),
  z.strictObject({
    kind: z.literal('execution_run'),
    executionRunId: BoundedIdentitySchema,
    workerMachineId: BoundedIdentitySchema,
  }),
]));
export type TeamCredentialDirectMaterialConsumerV1 = z.infer<
  typeof TeamCredentialDirectMaterialConsumerV1Schema
>;

export const TeamCredentialDirectMaterialOpenRequestV1Schema = lazyZodSchema(() => z.union([
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(TeamCredentialProviderModelDirectMaterialUseV1Schema, {
    consumer: TeamCredentialDirectMaterialConsumerV1Schema,
  })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(TeamCredentialConnectedServiceDirectMaterialUseV1Schema, {
    consumer: TeamCredentialDirectMaterialConsumerV1Schema,
    requesterRunStart: z.optional(z.strictObject({
      token: z.string().check(z.minLength(1)),
      installationId: BoundedIdentitySchema,
    })),
  })),
]).check(z.refine(value => !('requesterRunStart' in value) || !value.requesterRunStart
  || value.consumer.kind === 'execution_run'),
  z.refine(value => value.consumer.kind !== 'provider_model_catalog' || value.slot.kind === 'provider_model'),
  z.refine(value => value.consumer.kind !== 'action_operation'
  || value.slot.kind === 'connected_service_purpose'
    && value.slot.purpose.consumer.pluginId === value.consumer.purpose.consumer.pluginId
    && value.slot.purpose.consumer.localId === value.consumer.purpose.consumer.localId
    && value.slot.purpose.purpose === value.consumer.purpose.purpose,
  { message: 'Finite Action material must name its exact Connected Account purpose' })));
export type TeamCredentialDirectMaterialOpenRequestV1 = z.infer<
  typeof TeamCredentialDirectMaterialOpenRequestV1Schema
>;

const TeamCredentialDirectMaterialExpectedV1Schema = lazyZodSchema(() => z.strictObject({
  homeServerIdentityId: BoundedIdentitySchema,
  teamId: z.nullable(BoundedIdentitySchema),
  resourceId: BoundedIdentitySchema,
  resourceRevision: z.number().check(z.int(), z.nonnegative()),
  recipientAccountId: BoundedIdentitySchema,
  sourceMemberKey: SourceVersionSchema,
  sourceVersion: SourceVersionSchema,
}));

export const TeamCredentialDirectMaterialMineResponseV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ready'),
    recipientMode: z.enum(['plain', 'e2ee']),
    stored: createStoredReadSchema(TeamCredentialDirectMaterialStoredV1Schema),
    expected: TeamCredentialDirectMaterialExpectedV1Schema,
    /** Admission-owned structural identity only; private labels never enter direct-material delivery. */
    admittedResource: z.optional(z.strictObject({
      teamId: z.nullable(BoundedIdentitySchema),
    })),
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: DirectMaterialUnavailableReasonSchema,
  }),
]));
export type TeamCredentialDirectMaterialMineResponseV1 = z.infer<
  typeof TeamCredentialDirectMaterialMineResponseV1Schema
>;

export const TeamCredentialDirectMaterialPreparationRecipientV1Schema = lazyZodSchema(() => z.strictObject({
  recipientAccountId: BoundedIdentitySchema,
  recipientMode: z.enum(['plain', 'e2ee']),
  recipientContentPublicKeyFingerprint: z.nullable(SourceVersionSchema),
  recipientContentPublicKey: z.nullable(RecipientContentPublicKeySchema),
  signedXWingRecipient: z.optional(ResourceCurrentAccountRecipientV1Schema.shape.signedXWingRecipient),
  recipientEd25519Pk: z.optional(ResourceCurrentAccountRecipientV1Schema.shape.recipientEd25519Pk),
  expectedStoredSourceVersion: z.nullable(SourceVersionSchema),
  /**
   * The Home's census answer for the stored tuple: bound to the published
   * source version and to the recipient's current encryption binding. The
   * source adapter alone knows whether its own version moved on, so it
   * prepares a recipient only when this is false or the version changed.
   */
  storedTupleCurrent: z.boolean(),
}));

export const TeamCredentialDirectMaterialPreparationResponseV1Schema = lazyZodSchema(() => z.strictObject({
  homeServerIdentityId: BoundedIdentitySchema,
  teamId: z.nullable(BoundedIdentitySchema),
  resourceId: BoundedIdentitySchema,
  resourceRevision: z.number().check(z.int(), z.nonnegative()),
  source: TeamCredentialSourceBindingV1Schema,
  sourceMember: TeamCredentialSourceMemberV1Schema,
  /** Home-owned credential-row lifetime for Connected Account material. */
  sourceCredentialIncarnation: z.nullable(BoundedIdentitySchema),
  publishedSourceVersion: z.nullable(SourceVersionSchema),
  recipients: z.array(TeamCredentialDirectMaterialPreparationRecipientV1Schema).check(z.maxLength(100)),
  nextCursor: z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(512))),
}));
export type TeamCredentialDirectMaterialPreparationResponseV1 = z.infer<
  typeof TeamCredentialDirectMaterialPreparationResponseV1Schema
>;

export const TeamCredentialDirectMaterialUpsertRequestV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({
    recipientAccountId: BoundedIdentitySchema,
    sourceMemberKey: SourceVersionSchema,
    sourceVersion: SourceVersionSchema,
    expectedPublishedSourceVersion: z.nullable(SourceVersionSchema),
    recipientMode: z.enum(['plain', 'e2ee']),
    recipientContentPublicKeyFingerprint: z.nullable(SourceVersionSchema),
    stored: TeamCredentialDirectMaterialStoredV1Schema,
    expectedResourceRevision: z.number().check(z.int(), z.nonnegative()),
    expectedStoredSourceVersion: z.nullable(SourceVersionSchema),
  })).check(z.minLength(1), z.maxLength(100)),
}));
export type TeamCredentialDirectMaterialUpsertRequestV1 = z.infer<
  typeof TeamCredentialDirectMaterialUpsertRequestV1Schema
>;

export const TeamCredentialDirectMaterialWithdrawRequestV1Schema = lazyZodSchema(() => z.strictObject({
  sourceMemberKey: SourceVersionSchema,
  expectedResourceRevision: z.number().check(z.int(), z.nonnegative()),
  expectedPublishedSourceVersion: SourceVersionSchema,
}));
export type TeamCredentialDirectMaterialWithdrawRequestV1 = z.infer<
  typeof TeamCredentialDirectMaterialWithdrawRequestV1Schema
>;
export const TeamCredentialDirectMaterialWithdrawResponseV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.literal('withdrawn'),
}));
export type TeamCredentialDirectMaterialWithdrawResponseV1 = z.infer<
  typeof TeamCredentialDirectMaterialWithdrawResponseV1Schema
>;

export const TeamCredentialDirectMaterialUpsertResponseV1Schema = lazyZodSchema(() => z.strictObject({
  results: z.array(z.discriminatedUnion('status', [
    z.strictObject({
      status: z.literal('stored'),
      recipientAccountId: BoundedIdentitySchema,
      sourceMemberKey: SourceVersionSchema,
      sourceVersion: SourceVersionSchema,
    }),
    z.strictObject({
      status: z.literal('unavailable'),
      recipientAccountId: BoundedIdentitySchema,
      sourceMemberKey: SourceVersionSchema,
      reason: z.union([DirectMaterialUnavailableReasonSchema, z.literal('broker_operation_unavailable')]),
    }),
  ])).check(z.maxLength(100)),
}));
export type TeamCredentialDirectMaterialUpsertResponseV1 = z.infer<
  typeof TeamCredentialDirectMaterialUpsertResponseV1Schema
>;

type TeamCredentialDirectMaterialExpectedFields = Pick<
  TeamCredentialDirectMaterialPayloadV1,
  'homeServerIdentityId' | 'teamId' | 'resourceId' | 'resourceRevision' | 'recipientAccountId' | 'sourceVersion'
>;
export type TeamCredentialDirectMaterialExpected = Readonly<
  TeamCredentialDirectMaterialExpectedFields & { sourceMemberKey: string }
>;

function encodePayload(payload: TeamCredentialDirectMaterialPayloadV1): Uint8Array {
  const parsed = TeamCredentialDirectMaterialPayloadV1Schema.parse(payload);
  const bytes = new TextEncoder().encode(JSON.stringify(parsed));
  if (bytes.byteLength > MAX_DIRECT_MATERIAL_PLAINTEXT_BYTES) {
    throw new Error('Team credential direct material exceeds the bounded payload size');
  }
  return bytes;
}

function sourceMemberParts(member: TeamCredentialSourceMemberV1): readonly string[] {
  return member.kind === 'connected_account'
    ? ['connected_account', member.service.pluginId, member.service.localId, member.connectedAccountId]
    : ['provider_credential_slot', member.connectionId, member.credentialSlotId];
}

/**
 * The first direct-delivery capability is deliberately narrow: a manual
 * Connected Account is a read-only snapshot and never grants the recipient a
 * refresh or mutation owner. Both the source daemon and Home use this closed
 * contract identity when deriving currentness.
 */
export const TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1 =
  CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1;

/** Stable tuple identity; mutable pool rows and display names never participate. */
export function computeTeamCredentialSourceMemberKeyV1(member: TeamCredentialSourceMemberV1): string {
  const parsed = TeamCredentialSourceMemberV1Schema.parse(member);
  return computeCanonicalDomainSeparatedDigest(
    'happier.team-credential-source-member.v1',
    sourceMemberParts(parsed),
  );
}

const CompoundSourceVersionPrefix = 'v1:';
const CompoundSourceVersionPartsSchema = lazyZodSchema(() => z.tuple([SourceVersionSchema, SourceVersionSchema]));

/** Home verifies the basis; only the source materializer can verify private configuration. */
export function composeTeamCredentialSourceVersionV1(input: Readonly<{
  sourceBasisVersion: string;
  privateConfigurationFingerprint?: string | null;
}>): string {
  const basis = SourceVersionSchema.parse(input.sourceBasisVersion);
  if (input.privateConfigurationFingerprint == null) return basis;
  return SourceVersionSchema.parse(CompoundSourceVersionPrefix + JSON.stringify(
    CompoundSourceVersionPartsSchema.parse([basis, input.privateConfigurationFingerprint]),
  ));
}

export function parseTeamCredentialSourceVersionV1(version: string): Readonly<{
  sourceBasisVersion: string;
  privateConfigurationFingerprint: string | null;
}> {
  const parsed = SourceVersionSchema.parse(version);
  if (!parsed.startsWith(CompoundSourceVersionPrefix)) {
    return { sourceBasisVersion: parsed, privateConfigurationFingerprint: null };
  }
  const [sourceBasisVersion, privateConfigurationFingerprint] = CompoundSourceVersionPartsSchema.parse(
    JSON.parse(parsed.slice(CompoundSourceVersionPrefix.length)),
  );
  if (composeTeamCredentialSourceVersionV1({ sourceBasisVersion, privateConfigurationFingerprint }) !== parsed) {
    throw new Error('Noncanonical Team credential source version');
  }
  return { sourceBasisVersion, privateConfigurationFingerprint };
}

export function matchesTeamCredentialSourceVersionBasisV1(version: string, sourceBasisVersion: string): boolean {
  try {
    return parseTeamCredentialSourceVersionV1(version).sourceBasisVersion === sourceBasisVersion;
  } catch {
    return false;
  }
}

/**
 * Complete currentness for one Connected Account snapshot. Configuration
 * and authentication-only changes deliberately invalidate material even when
 * credential bytes retain their revision.
 */
export function computeTeamCredentialConnectedAccountSourceVersionV1(input: Readonly<{
  sourceAccountId: string;
  credentialIncarnation: string;
  sourceMember: Extract<TeamCredentialSourceMemberV1, { kind: 'connected_account' }>;
  credentialRevision: string;
  configurationRevision: string | null;
  authenticationModeId: string;
  contributionContractVersion: string;
  privateConfigurationFingerprint?: string | null;
}>): string {
  const member = TeamCredentialSourceMemberV1Schema.parse(input.sourceMember);
  if (member.kind !== 'connected_account') throw new Error('Expected a Connected Account source member');
  const sourceBasisVersion = computeCanonicalDomainSeparatedDigest(
    'happier.team-credential-connected-account-source-version.v1',
    [
      input.sourceAccountId,
      input.credentialIncarnation,
      computeTeamCredentialSourceMemberKeyV1(member),
      input.credentialRevision,
      input.configurationRevision ?? 'no-configuration',
      input.authenticationModeId,
      input.contributionContractVersion,
    ],
  );
  return composeTeamCredentialSourceVersionV1({ sourceBasisVersion, privateConfigurationFingerprint: input.privateConfigurationFingerprint });
}

export function computeTeamCredentialPoolMemberSourceVersionV1(input: Readonly<{
  connectedAccountSourceVersion: string;
  poolIncarnation: string;
  memberEnabled: boolean;
}>): string {
  const connected = parseTeamCredentialSourceVersionV1(input.connectedAccountSourceVersion);
  const sourceBasisVersion = computeCanonicalDomainSeparatedDigest(
    'happier.team-credential-pool-member-source-version.v1',
    [
      connected.sourceBasisVersion,
      BoundedIdentitySchema.parse(input.poolIncarnation),
      input.memberEnabled ? 'enabled' : 'disabled',
    ],
  );
  return composeTeamCredentialSourceVersionV1({ sourceBasisVersion, privateConfigurationFingerprint: connected.privateConfigurationFingerprint });
}

export function computeTeamCredentialProviderCredentialSlotSourceVersionV1(input: Readonly<{
  sourceAccountId: string;
  sourceMember: Extract<TeamCredentialSourceMemberV1, { kind: 'provider_credential_slot' }>;
  providerConnectionRevision: string;
  machineBinding: string;
  savedSecretFingerprint: string;
  credentialTransport: 'api_key';
}>): string {
  const member = TeamCredentialSourceMemberV1Schema.parse(input.sourceMember);
  if (member.kind !== 'provider_credential_slot') throw new Error('Expected a Provider credential slot source member');
  return computeCanonicalDomainSeparatedDigest(
    'happier.team-credential-provider-slot-source-version.v1',
    [
      BoundedIdentitySchema.parse(input.sourceAccountId),
      computeTeamCredentialSourceMemberKeyV1(member),
      SourceVersionSchema.parse(input.providerConnectionRevision),
      BoundedIdentitySchema.parse(input.machineBinding),
      SourceVersionSchema.parse(input.savedSecretFingerprint),
      input.credentialTransport,
    ],
  );
}


function expectedMatches(payload: TeamCredentialDirectMaterialPayloadV1, expected: TeamCredentialDirectMaterialExpected): boolean {
  if (!expected || typeof expected !== 'object') return false;
  // What makes prepared material current is the identity of what it carries:
  // the Home, the Team, the resource, the recipient and the exact source
  // member and version it was produced from. `resourceRevision` is the
  // resource's whole authority revision, which a policy-only edit advances
  // without invalidating any material — the Home keeps the rows and its
  // readiness census keeps reporting them ready, so requiring equality here
  // would make an opener the only party that disagrees. It stays in the
  // payload and the expectation as the preparation's provenance, and the
  // upload CAS still uses it.
  for (const key of ['homeServerIdentityId', 'teamId', 'resourceId', 'recipientAccountId', 'sourceVersion'] as const) {
    if (payload[key] !== expected[key]) return false;
  }
  return computeTeamCredentialSourceMemberKeyV1(payload.sourceMember) === expected.sourceMemberKey;
}

export function sealTeamCredentialDirectMaterialV1(params: Readonly<{
  payload: TeamCredentialDirectMaterialPayloadV1;
  recipientContentPublicKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): string {
  return encodeBase64(sealBoxBundle({
    plaintext: encodePayload(params.payload),
    recipientPublicKey: params.recipientContentPublicKey,
    randomBytes: params.randomBytes,
  }));
}

export function openTeamCredentialDirectMaterialV1(params: Readonly<{
  envelope: string;
  recipientSecretKeyOrSeed: Uint8Array;
  expected: TeamCredentialDirectMaterialExpected;
}>): TeamCredentialDirectMaterialPayloadV1 | null {
  let bundle: Uint8Array;
  try {
    bundle = decodeBase64(params.envelope, 'base64');
  } catch {
    return null;
  }
  const opened = openBoxBundle({ bundle, recipientSecretKeyOrSeed: params.recipientSecretKeyOrSeed });
  return parseOpenedDirectMaterial(opened, params.expected);
}

function parseOpenedDirectMaterial(opened: Uint8Array | null, expected: TeamCredentialDirectMaterialExpected) {
  if (!opened || opened.byteLength > MAX_DIRECT_MATERIAL_PLAINTEXT_BYTES) return null;
  try {
    const parsed = createStoredReadSchema(TeamCredentialDirectMaterialPayloadV1Schema).parse(JSON.parse(new TextDecoder().decode(opened)));
    return expectedMatches(parsed, expected) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseTeamCredentialDirectMaterialStoredV1(input: unknown): TeamCredentialDirectMaterialStoredV1 {
  return createStoredReadSchema(TeamCredentialDirectMaterialStoredV1Schema).parse(input);
}

function directMaterialOtherContext(expected: Omit<TeamCredentialDirectMaterialExpected, 'resourceRevision'>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify([
    expected.homeServerIdentityId, expected.teamId, expected.resourceId, expected.recipientAccountId,
    expected.sourceMemberKey, expected.sourceVersion,
  ]));
}

export function createTeamCredentialDirectMaterialOtherV1(params: Readonly<{
  payload: TeamCredentialDirectMaterialPayloadV1;
  recipientPublicKey: Uint8Array;
  kem: XWingDraft11Kem;
  randomBytes: (length: number) => Uint8Array;
}>): Extract<TeamCredentialDirectMaterialStoredV1, { t: 'encrypted-other' }> {
  return {
    t: 'encrypted-other',
    c: encodeBase64(sealXWingBoxV1({
      ...params, plaintext: encodePayload(params.payload), purpose: 'team-credential',
      context: directMaterialOtherContext({
        ...params.payload, sourceMemberKey: computeTeamCredentialSourceMemberKeyV1(params.payload.sourceMember),
      }),
    })),
  };
}

export function materializeTeamCredentialDirectMaterialV1(params: Readonly<{
  stored: unknown;
  recipientMode: 'plain' | 'e2ee';
  recipientSecretKeyOrSeed?: Uint8Array;
  other?: Readonly<{ recipient: XWingDraft11Recipient; kem: XWingDraft11Kem }>;
  expected: TeamCredentialDirectMaterialExpected;
}>): TeamCredentialDirectMaterialPayloadV1 | null {
  let stored: TeamCredentialDirectMaterialStoredV1;
  try {
    stored = parseTeamCredentialDirectMaterialStoredV1(params.stored);
  } catch {
    return null;
  }
  if (params.recipientMode === 'plain') {
    if (stored.t !== 'plain' || !expectedMatches(stored.v, params.expected)) return null;
    return stored.v;
  }
  if (stored.t === 'encrypted-other') {
    if (!params.other) return null;
    const opened = openXWingBoxV1({
      ...params.other, envelope: decodeBase64(stored.c, 'base64'),
      purpose: 'team-credential', context: directMaterialOtherContext(params.expected),
    });
    try {
      return parseOpenedDirectMaterial(opened, params.expected);
    } finally {
      opened?.fill(0);
    }
  }
  if (stored.t !== 'encrypted' || params.recipientSecretKeyOrSeed === undefined) return null;
  return openTeamCredentialDirectMaterialV1({
    envelope: stored.c,
    recipientSecretKeyOrSeed: params.recipientSecretKeyOrSeed,
    expected: params.expected,
  });
}

export function createTeamCredentialDirectMaterialStoredV1(params: Readonly<{
  payload: TeamCredentialDirectMaterialPayloadV1;
  recipientMode: 'plain' | 'e2ee';
  recipientContentPublicKey?: Uint8Array;
  randomBytes?: (length: number) => Uint8Array;
}>): TeamCredentialDirectMaterialStoredV1 {
  const payload = TeamCredentialDirectMaterialPayloadV1Schema.parse(params.payload);
  if (params.recipientMode === 'plain') return { t: 'plain', v: payload };
  if (!params.recipientContentPublicKey || !params.randomBytes) {
    throw new Error('E2EE direct material requires recipient content key and randomness');
  }
  return {
    t: 'encrypted',
    c: sealTeamCredentialDirectMaterialV1({
      payload,
      recipientContentPublicKey: params.recipientContentPublicKey,
      randomBytes: params.randomBytes,
    }),
  };
}

export type { JsonValue, PluginContributionIdentityV1, QualifiedConnectedAccountCredentialPayloadV1 };

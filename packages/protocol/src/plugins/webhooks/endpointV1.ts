import { answerReader, createAnswerReadSchema, exactAnswerPart } from '../../json/storedReadSchema.js';
import { StoredWebhookEventPermissionV1Schema } from '../../broker/brokerPermissionReferenceV1.js';
import { brokerDigestSchemaV1, SignedBrokerEntryV1Schema } from '../../broker/brokerEntryV1.js';
import { PLUGIN_WEBHOOK_ACTION_IDS_V1, PLUGIN_WEBHOOK_PLUGIN_SURFACE_ACTION_IDS_V1 } from './endpointActionIdsV1.js';
export { PLUGIN_WEBHOOK_ACTION_IDS_V1, PLUGIN_WEBHOOK_PLUGIN_SURFACE_ACTION_IDS_V1 } from './endpointActionIdsV1.js';
import { lazyDefinition, lazyZodSchema } from '../../lazyZodSchema.js';
import { DeploymentIdentifierV1Schema } from '../../deployments/deploymentIdentifiersV1.js';
import { SavedSecretResourceIdV1Schema } from '../../account/settings/savedSecretReferenceV1.js';
import { z } from '../../zodRuntimePolicy.js';

import { encodeBase64 } from '../../crypto/base64.js';
import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { isLoopbackHostname } from '../../server/urls/loopbackHostname.js';
import { SERVER_IDENTITY_ID_PATTERN } from '../../features/payload/capabilities/serverIdentityCapabilities.js';
import { PluginMachineMaterializationMachineIdV1Schema, PluginMachineMaterializationRefV1Schema } from '../availability/materializationRefV1.js';
import type { PluginJsonSchemaV2 } from '../contributions/publicTypes.js';
import { PluginContributionIdentityV1Schema } from '../contributionIdentity.js';
import { PLUGIN_WEBHOOK_SENDER_POLICY_KINDS_V1, PluginWebhookSignedVerifierKindV1Schema } from '../contributions/webhooks.js';
import { asProtocolZod, projectZodProtocolSchema } from '../actions/internalProtocolZodAdapter.js';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '../actions/protocolComposableSchema.js';
import type { ProtocolComposableSchema } from '../actions/protocolComposableSchema.js';

export const PLUGIN_WEBHOOK_ENDPOINT_ID_V1_PREFIX = 'wh_ep_' as const;

const PLUGIN_WEBHOOK_ENDPOINT_ID_V1_JSON_SCHEMA_PATTERN = '^wh_ep_[A-Za-z0-9_-]{21}[AQgw]$(?![\\s\\S])';
const PLUGIN_WEBHOOK_ENDPOINT_ID_V1_PATTERN = new RegExp(
  PLUGIN_WEBHOOK_ENDPOINT_ID_V1_JSON_SCHEMA_PATTERN,
  'u',
);

export const PluginWebhookEndpointIdV1Schema = lazyZodSchema(() => z.string().check(z.regex(PLUGIN_WEBHOOK_ENDPOINT_ID_V1_PATTERN)));

export type PluginWebhookEndpointIdV1 = z.infer<typeof PluginWebhookEndpointIdV1Schema>;

/**
 * Exact public JSON-schema projection for the canonical 128-bit endpoint
 * identity. The final base64url character has only two payload bits, so the
 * pattern admits only its four canonical encodings.
 */
export const PluginWebhookEndpointIdV1JsonSchema = {
  type: 'string',
  minLength: 28,
  maxLength: 28,
  pattern: PLUGIN_WEBHOOK_ENDPOINT_ID_V1_JSON_SCHEMA_PATTERN,
} satisfies PluginJsonSchemaV2;

export function formatPluginWebhookEndpointIdV1(randomBytes: Uint8Array): PluginWebhookEndpointIdV1 {
  if (randomBytes.byteLength !== 16) {
    throw new TypeError('Webhook endpoint identity requires exactly 16 random bytes');
  }
  return PluginWebhookEndpointIdV1Schema.parse(
    `${PLUGIN_WEBHOOK_ENDPOINT_ID_V1_PREFIX}${encodeBase64(randomBytes, 'base64url')}`,
  );
}

export const PluginWebhookSourceInstanceIdV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[A-Za-z0-9._:-]{1,128}$/u)));
const PluginWebhookIdempotencyKeyV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[A-Za-z0-9._:-]{16,128}$/u)));
const PluginWebhookRevisionV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.positive(), z.maximum(Number.MAX_SAFE_INTEGER)));
/**
 * The controller-owned ordering of one endpoint's target intent.
 *
 * It is supplied by the feature owner that already holds a monotonic authority
 * for the source instance this endpoint is bound to — for Channels, the
 * connection replacement authority epoch. The webhook owner never mints it; it
 * only records the highest intent an authorized controller has converged, so a
 * late retry of a superseded intent cannot move delivery backwards.
 */
const PluginWebhookTargetIntentEpochV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.positive(), z.maximum(Number.MAX_SAFE_INTEGER)));
const PluginWebhookTimestampMsV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));
export const PluginWebhookPublicUrlV1Schema = lazyZodSchema(() => z.string().check(z.url(), z.maxLength(2_048), z.refine((value) => {
  const url = new URL(value);
  if (url.protocol === 'https:') return true;
  if (url.protocol !== 'http:') return false;
  return isLoopbackHostname(url.hostname);
}, {
  message: 'Webhook public URLs require HTTPS except for an explicit loopback development URL',
})));
const PluginWebhookCredentialVersionIdV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(128)));

export const PluginWebhookEndpointReadinessV1Schema = lazyZodSchema(() => z.enum([
  'ready',
  'providerConfirmationRequired',
  'credentialDisclosureLost',
  'targetUnavailable',
  'routeUnavailable',
]));

const capabilityUrlKindV1 = lazyDefinition(() => defineProtocolLiteral('capabilityUrlV1'));
const capabilityUrlCheckIdV1: ProtocolComposableSchema<string, string> = lazyDefinition(() =>
  projectZodProtocolSchema(DeploymentIdentifierV1Schema));
const capabilityUrlSetupV1 = lazyDefinition(() => defineProtocolObject({
  kind: capabilityUrlKindV1,
  checkId: capabilityUrlCheckIdV1,
}, { policy: 'closed' }));
const accountEndpointSetupFieldsV1 = lazyDefinition(() => ({
  kind: defineProtocolLiteral('accountEndpointV1'),
  credential: defineProtocolLiteral('serverGenerated'),
}));
const eventAccountEndpointSetupV1 = lazyDefinition(() => defineProtocolObject(accountEndpointSetupFieldsV1, { policy: 'closed' }));

const providerNumericIdV1 = lazyDefinition(() => defineProtocolString({ pattern: '^[1-9][0-9]{0,19}$' }));
const telegramStatusNoticeResourceIdV1: ProtocolComposableSchema<string, string> = lazyDefinition(() =>
  projectZodProtocolSchema(SavedSecretResourceIdV1Schema));
const telegramStatusNoticeSecretFieldsV1 = lazyDefinition(() => ({
  resourceId: telegramStatusNoticeResourceIdV1,
  resourceRevision: defineProtocolNumber({ integer: true, minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
}));
export const PluginWebhookTelegramStatusNoticeSecretV1ProtocolSchema = lazyDefinition(() => defineProtocolObject(
  telegramStatusNoticeSecretFieldsV1,
  { policy: 'closed' },
));
const telegramStatusNoticeBindingV1 = lazyDefinition(() => defineProtocolObject({
  ...telegramStatusNoticeSecretFieldsV1,
  botId: providerNumericIdV1,
}, { policy: 'closed' }));
export const PluginWebhookTelegramStatusNoticeBindingV1Schema = lazyZodSchema(() => asProtocolZod(telegramStatusNoticeBindingV1));
export type PluginWebhookTelegramStatusNoticeBindingV1 = z.infer<typeof PluginWebhookTelegramStatusNoticeBindingV1Schema>;

const telegramChatIdV1 = lazyDefinition(() => defineProtocolString({ pattern: '^-?[1-9][0-9]*$(?![\\s\\S])' }));
const telegramGroupChatIdV1 = lazyDefinition(() => defineProtocolString({ pattern: '^-[1-9][0-9]*$(?![\\s\\S])' }));
const telegramThreadIdV1 = lazyDefinition(() => providerNumericIdV1.nullable());
const telegramBotUsernameV1 = lazyDefinition(() => defineProtocolString({ pattern: '^[A-Za-z0-9_]{5,32}$(?![\\s\\S])' }));
const telegramSenderListFieldsV1 = lazyDefinition(() => ({
  kind: defineProtocolLiteral('telegramSenderAllowListV1'),
  allowedSenderIds: defineProtocolArray(providerNumericIdV1),
}));
const telegramRoutingPolicyV1 = lazyDefinition(() => defineProtocolObject({
  ...telegramSenderListFieldsV1,
  chatId: telegramChatIdV1,
  messageThreadId: telegramThreadIdV1,
}, { policy: 'closed' }));
const telegramSenderListEditV1 = lazyDefinition(() => defineProtocolObject(telegramSenderListFieldsV1, { policy: 'closed' }));
/**
 * A Telegram endpoint whose chat is chosen by the pairing message instead of a typed number. Until then it admits
 * nothing but that one message, which carries the code the person was offered; the Home keeps only its digest.
 */
const telegramPairingKindV1 = lazyDefinition(() => defineProtocolLiteral('telegramSenderPairingV1'));
const pairingCodeDigestV1 = lazyDefinition(() => defineProtocolString({ pattern: '^[A-Za-z0-9_-]{43}$(?![\\s\\S])' }));
const pairingCodeExpiryV1 = lazyDefinition(() => defineProtocolNumber({ integer: true, minimum: 1, maximum: Number.MAX_SAFE_INTEGER }));
const telegramPrivateChatIdV1 = lazyDefinition(() => defineProtocolString({ pattern: '^[1-9][0-9]*$(?![\\s\\S])' }));
/** Setup starts a pairing endpoint empty: only the person's later update offers a code. */
const telegramPairingStartPolicyV1 = lazyDefinition(() => defineProtocolObject({ kind: telegramPairingKindV1 }, { policy: 'closed' }));
const telegramPairingWaitingPolicyV1 = lazyDefinition(() => defineProtocolObject({
  kind: telegramPairingKindV1,
  code: defineProtocolObject({ digest: pairingCodeDigestV1, expiresAtMs: pairingCodeExpiryV1, botUsername: telegramBotUsernameV1.optional() }, { policy: 'closed' }).optional(),
}, { policy: 'closed' }));
/** The message chose this private chat; the person has not confirmed who it is yet. */
const telegramPairedPolicyV1 = lazyDefinition(() => defineProtocolObject({
  kind: telegramPairingKindV1,
  pairedChatId: telegramPrivateChatIdV1,
}, { policy: 'closed' }));
/** The offered proof has selected a group place and sender for the person's confirmation. */
const telegramSharedPairedPolicyV1 = lazyDefinition(() => defineProtocolObject({
  kind: telegramPairingKindV1,
  pairedChatId: telegramGroupChatIdV1,
  pairedMessageThreadId: telegramThreadIdV1,
  pairedSenderId: providerNumericIdV1,
}, { policy: 'closed' }));
const slackRoutingPolicyV1 = lazyDefinition(() => defineProtocolObject({
  kind: defineProtocolLiteral('slackSenderAllowListV1'),
  allowedSenderIds: defineProtocolArray(defineProtocolString({ pattern: '^[UW][A-Z0-9]+$(?![\\s\\S])' })),
}, { policy: 'closed' }));
const discordRoutingPolicyV1 = lazyDefinition(() => defineProtocolObject({
  kind: defineProtocolLiteral('discordSenderAllowListV1'),
  allowedSenderIds: defineProtocolArray(providerNumericIdV1),
}, { policy: 'closed' }));
const emailRoutingPolicyV1 = lazyDefinition(() => defineProtocolObject({
  kind: defineProtocolLiteral('emailSenderAllowListV1'),
  allowedSenderIds: defineProtocolArray(defineProtocolString({ pattern: '^[^\\s<>@*]+@[^\\s<>@*]+$(?![\\s\\S])' })),
}, { policy: 'closed' }));
const linearRoutingPolicyV1 = lazyDefinition(() => defineProtocolObject({
  kind: defineProtocolLiteral('linearActorAllowListV1'),
  allowedSenderIds: defineProtocolArray(defineProtocolString({ pattern: '^[0-9a-fA-F-]{36}$(?![\\s\\S])' })),
}, { policy: 'closed' }));
export const PluginWebhookRoutingPolicyV1Schema = lazyZodSchema(() => asProtocolZod(defineProtocolUnion([
  telegramRoutingPolicyV1, telegramPairingWaitingPolicyV1, telegramPairedPolicyV1, telegramSharedPairedPolicyV1,
  slackRoutingPolicyV1, discordRoutingPolicyV1, emailRoutingPolicyV1, linearRoutingPolicyV1,
])));
export type PluginWebhookRoutingPolicyV1 = z.infer<typeof PluginWebhookRoutingPolicyV1Schema>;

/** The chat or thread a Telegram endpoint admits, or null if there is no Telegram chat yet. */
export function readTelegramAdmittedChatV1(
    policy: PluginWebhookRoutingPolicyV1,
): Readonly<{ chatId: string; messageThreadId: string | null; allowedSenderIds: readonly string[] }> | null {
    if (policy.kind === "telegramSenderAllowListV1") return policy;
    if (policy.kind !== "telegramSenderPairingV1" || !("pairedChatId" in policy) || "pairedSenderId" in policy) return null;
    // In a private chat the person has the chat's own id.
    return { chatId: policy.pairedChatId, messageThreadId: null, allowedSenderIds: [policy.pairedChatId] };
}

export const PluginWebhookEditableRoutingPolicyV1Schema = lazyZodSchema(() => asProtocolZod(defineProtocolUnion([
  telegramSenderListEditV1, slackRoutingPolicyV1, discordRoutingPolicyV1, emailRoutingPolicyV1, linearRoutingPolicyV1,
])));

const accountEndpointBindingFieldsV1 = lazyDefinition(() => ({
  ...accountEndpointSetupFieldsV1,
  telegramStatusNoticeBinding: telegramStatusNoticeBindingV1.optional(),
  routingPolicy: defineProtocolUnion([telegramRoutingPolicyV1, telegramPairingStartPolicyV1, emailRoutingPolicyV1, linearRoutingPolicyV1]).optional(),
}));
const accountEndpointBindingV1 = lazyDefinition(() => defineProtocolObject(accountEndpointBindingFieldsV1, { policy: 'closed' }));

const discordGuildChannelTargetFieldsV1 = lazyDefinition(() => ({
  kind: defineProtocolLiteral('guildChannel'),
  guildId: providerNumericIdV1,
  channelId: providerNumericIdV1,
}));
const discordGuildChannelTargetV1 = lazyDefinition(() => defineProtocolObject(discordGuildChannelTargetFieldsV1, { policy: 'closed' }));
const discordGuildChannelScopeV1 = lazyDefinition(() => defineProtocolObject({
  ...discordGuildChannelTargetFieldsV1,
  guildJoinedAtMs: defineProtocolNumber({ integer: true, minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
}, { policy: 'closed' }));
const discordInstallationScopeV1 = lazyDefinition(() => defineProtocolUnion([
  discordGuildChannelScopeV1,
  defineProtocolObject({
    kind: defineProtocolLiteral('directMessage'),
    userId: providerNumericIdV1,
  }, { policy: 'closed' }),
]));
export const PluginWebhookDiscordGuildChannelScopeV1Schema = lazyZodSchema(() => asProtocolZod(discordGuildChannelScopeV1));
export const PluginWebhookDiscordGuildChannelTargetV1Schema = lazyZodSchema(() => asProtocolZod(discordGuildChannelTargetV1));
export const PluginWebhookDiscordInstallationTargetV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('directMessage') }),
  PluginWebhookDiscordGuildChannelTargetV1Schema,
]));
export const PluginWebhookDiscordInstallationScopeV1Schema = lazyZodSchema(() => asProtocolZod(discordInstallationScopeV1));
/** An approved place for the Home's Discord bot, as its approval returns it to the app. */
export const DiscordHomeBotInstallationV1Schema = lazyZodSchema(() => z.strictObject({
  applicationId: z.string(),
  scope: PluginWebhookDiscordInstallationScopeV1Schema,
  installationAuthorizationRef: z.string(),
}));
export type PluginWebhookDiscordInstallationScopeV1 = z.infer<typeof PluginWebhookDiscordInstallationScopeV1Schema>;

export const PluginWebhookDiscordBrokerInstallationV1Schema = lazyZodSchema(() => z.strictObject({
    applicationId: z.string(),
    scope: PluginWebhookDiscordInstallationScopeV1Schema,
    installerUserId: z.string(),
}));

/** Without a receiving materialization, only look up this Account's existing connection. */
export const GithubHomeAppInstallInputV1Schema = lazyZodSchema(() => z.strictObject({
  repository: z.string().check(z.regex(/^[^/\s]+\/[^/\s]+$/u)),
  targetMaterialization: z.optional(PluginMachineMaterializationRefV1Schema),
}));
/** The repository already reaches this Account through the app, or where the person approves it. */
export const GithubHomeAppInstallResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ connected: z.strictObject({
    webhookEndpointId: PluginWebhookEndpointIdV1Schema, sourceInstanceId: PluginWebhookSourceInstanceIdV1Schema,
    installationId: z.optional(z.string()), targetMaterialization: z.optional(PluginMachineMaterializationRefV1Schema),
  }) }),
  z.strictObject({ authorizeUrl: z.string() }),
]));
/** What that approval returns to the app. One GitHub installation covers all its repositories. */
export const GithubHomeAppInstallationV1Schema = lazyZodSchema(() => z.strictObject({
  installationId: z.string(),
  installationAuthorizationRef: z.string(),
  targetMaterialization: PluginMachineMaterializationRefV1Schema,
}));

/** Setup the generic Event author can complete without installation authorization. */
export const PluginWebhookEndpointAuthoringSetupV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: asProtocolZod(capabilityUrlKindV1) }),
  asProtocolZod(eventAccountEndpointSetupV1),
]));
export type PluginWebhookEndpointAuthoringSetupV1 = z.infer<typeof PluginWebhookEndpointAuthoringSetupV1Schema>;

/** The configured Event source supplies the capability endpoint's existing check identity. */
export function resolvePluginWebhookEndpointAuthoringSetupV1(
  setup: PluginWebhookEndpointAuthoringSetupV1 | undefined,
  sourceInstanceId: string,
): PluginWebhookEndpointSetupV1 | null {
  if (!setup) return null;
  return setup.kind === 'capabilityUrlV1' ? { ...setup, checkId: sourceInstanceId } : setup;
}

const githubInstallationBindingV1 = lazyDefinition(() => ({
  kind: defineProtocolLiteral('githubSharedInstallationV1'),
  installationId: providerNumericIdV1,
}));
const slackInstallationBindingV1 = lazyDefinition(() => ({
  kind: defineProtocolLiteral('slackSharedInstallationV1'),
  teamId: defineProtocolString({ pattern: '^T[A-Z0-9]+$' }),
  appId: defineProtocolString({ pattern: '^A[A-Z0-9]+$' }),
  routingPolicy: slackRoutingPolicyV1.optional(),
}));
const discordInstallationBindingV1 = lazyDefinition(() => ({
  kind: defineProtocolLiteral('discordSharedInstallationV1'),
  applicationId: providerNumericIdV1,
  scope: discordInstallationScopeV1,
  routingPolicy: discordRoutingPolicyV1.optional(),
}));
export const PluginWebhookInstallationAuthorizationRefV1ProtocolSchema: ProtocolComposableSchema<string, string> = lazyDefinition(() => projectZodProtocolSchema(
  z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
));

export const PluginWebhookEndpointBindingV1ProtocolSchema = lazyDefinition(() => defineProtocolUnion([
  capabilityUrlSetupV1,
  accountEndpointBindingV1,
  defineProtocolObject(githubInstallationBindingV1, { policy: 'closed' }),
  defineProtocolObject(slackInstallationBindingV1, { policy: 'closed' }),
  defineProtocolObject(discordInstallationBindingV1, { policy: 'closed' }),
]));

const installationAuthorizedEndpointSetupsV1 = lazyDefinition(() => {
  const authorization = { installationAuthorizationRef: PluginWebhookInstallationAuthorizationRefV1ProtocolSchema };
  return [
    defineProtocolObject({ ...githubInstallationBindingV1, ...authorization }, { policy: 'closed' }),
    defineProtocolObject({ ...slackInstallationBindingV1, ...authorization }, { policy: 'closed' }),
    defineProtocolObject({ ...discordInstallationBindingV1, ...authorization }, { policy: 'closed' }),
  ] as const;
});

export const PluginWebhookEndpointSetupV1ProtocolSchema = lazyDefinition(() => defineProtocolUnion([
  capabilityUrlSetupV1,
  accountEndpointBindingV1,
  ...installationAuthorizedEndpointSetupsV1,
]));

/** An Event observation carries the endpoint routing and installation fields. */
export const PluginWebhookEventEndpointSetupV1Schema = lazyZodSchema(() => asProtocolZod(defineProtocolUnion([
  capabilityUrlSetupV1,
  eventAccountEndpointSetupV1,
  ...installationAuthorizedEndpointSetupsV1,
])));

export const PluginWebhookEndpointBindingV1Schema = lazyZodSchema(() => asProtocolZod(PluginWebhookEndpointBindingV1ProtocolSchema));
export const PluginWebhookEndpointSetupV1Schema = lazyZodSchema(() => asProtocolZod(PluginWebhookEndpointSetupV1ProtocolSchema));

export const PluginWebhookEndpointEnsureInputV1Schema = lazyZodSchema(() => z.strictObject({
  webhookContribution: asProtocolZod(PluginContributionIdentityV1Schema),
  targetMaterialization: PluginMachineMaterializationRefV1Schema,
  sourceInstanceId: PluginWebhookSourceInstanceIdV1Schema,
  setup: PluginWebhookEndpointSetupV1Schema,
  idempotencyKey: PluginWebhookIdempotencyKeyV1Schema,
}));

export const PluginWebhookEndpointEnsureResultV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  revision: PluginWebhookRevisionV1Schema,
  publicUrl: PluginWebhookPublicUrlV1Schema,
  readiness: PluginWebhookEndpointReadinessV1Schema,
  oneTimeGeneratedSecret: z.optional(z.string().check(z.minLength(1), z.maxLength(512))),
}));
export const pluginWebhookEndpointEnsureResultV1Answer = answerReader(PluginWebhookEndpointEnsureResultV1Schema);

export const PluginWebhookEndpointReadInputV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  includeBrokerVerifier: z.optional(z.literal(true)),
}));

/** Host-only finite read; deliberately carries neither endpoint content nor its secret URL. */
export const PluginWebhookHeartbeatReadInputV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  sourceInstanceId: PluginWebhookSourceInstanceIdV1Schema,
  checkId: DeploymentIdentifierV1Schema,
}));
export const PluginWebhookHeartbeatReadResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('ready'), lastAcceptedAt: z.nullable(PluginWebhookTimestampMsV1Schema) }),
  z.strictObject({ kind: z.literal('unavailable'), code: z.literal('endpoint_unavailable') }),
])));
export type PluginWebhookHeartbeatReadInputV1 = z.infer<typeof PluginWebhookHeartbeatReadInputV1Schema>;
export type PluginWebhookHeartbeatReadResultV1 = z.infer<typeof PluginWebhookHeartbeatReadResultV1Schema>;
export const PLUGIN_WEBHOOK_HEARTBEAT_READ_PATH_V1 = '/v1/daemon/plugins/webhooks/heartbeat/read' as const;
export const PLUGIN_WEBHOOK_HEARTBEAT_ENSURE_PATH_V1 = '/v1/daemon/plugins/webhooks/heartbeat/ensure' as const;
export const PLUGIN_WEBHOOK_HEARTBEAT_ENROLL_FAILURE_PHASE_V1 = 'heartbeat.endpoint.enroll';
export const PLUGIN_WEBHOOK_HEARTBEAT_DISABLED_V1 = { error: 'feature_unavailable' } as const;
export const PluginWebhookHeartbeatDisabledV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.literal(PLUGIN_WEBHOOK_HEARTBEAT_DISABLED_V1.error),
}));

/** Exact record-only endpoint administration; capability URLs never cross this service seam. */
export const PluginWebhookHeartbeatManageInputV1Schema = lazyZodSchema(() => {
  const identity = { webhookEndpointId: PluginWebhookEndpointIdV1Schema,
    sourceInstanceId: PluginWebhookSourceInstanceIdV1Schema, checkId: DeploymentIdentifierV1Schema };
  return z.union([
    z.strictObject({ ...identity, operation: z.literal('status') }),
    z.strictObject({ ...identity, operation: z.enum(['rotate', 'revoke']),
      expectedRevision: PluginWebhookRevisionV1Schema, idempotencyKey: PluginWebhookIdempotencyKeyV1Schema }),
  ]);
});
export const PluginWebhookHeartbeatManageResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.enum(['ready', 'rotated', 'revoked', 'alreadyRevoked']),
    webhookEndpointId: PluginWebhookEndpointIdV1Schema, revision: PluginWebhookRevisionV1Schema }),
  z.strictObject({ kind: z.literal('unavailable'), code: z.enum(['endpoint_unavailable', 'idempotency_conflict']) }),
])));
export type PluginWebhookHeartbeatManageInputV1 = z.infer<typeof PluginWebhookHeartbeatManageInputV1Schema>;
export type PluginWebhookHeartbeatManageResultV1 = z.infer<typeof PluginWebhookHeartbeatManageResultV1Schema>;
export const PluginWebhookHeartbeatManageInputV1ProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(PluginWebhookHeartbeatManageInputV1Schema));
export const PluginWebhookHeartbeatManageResultV1ProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(PluginWebhookHeartbeatManageResultV1Schema));
export const PLUGIN_WEBHOOK_HEARTBEAT_MANAGE_PATH_V1 = '/v1/daemon/plugins/webhooks/heartbeat/manage' as const;

export const PluginWebhookHeartbeatReceiptHintV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  sourceInstanceId: PluginWebhookSourceInstanceIdV1Schema,
  checkId: DeploymentIdentifierV1Schema,
  lastAcceptedAt: PluginWebhookTimestampMsV1Schema,
}));
export type PluginWebhookHeartbeatReceiptHintV1 = z.infer<typeof PluginWebhookHeartbeatReceiptHintV1Schema>;
export const PluginWebhookHeartbeatReceiptEphemeralV1Schema = lazyZodSchema(() => z.extend(PluginWebhookHeartbeatReceiptHintV1Schema,
  { type: z.literal('health-check-heartbeat-received') }));

const BrokerWebhookVerifierConfigurationV1Schema = lazyZodSchema(() => z.strictObject({
  routeId: DeploymentIdentifierV1Schema,
  kind: PluginWebhookSignedVerifierKindV1Schema,
  githubInstallationId: z.optional(DeploymentIdentifierV1Schema),
  hostedRepository: z.optional(z.literal(true)),
  current: z.optional(z.strictObject({
    entryDigest: brokerDigestSchemaV1,
    signedEntry: z.optional(exactAnswerPart(SignedBrokerEntryV1Schema)),
    eventPermissions: z.optional(z.array(StoredWebhookEventPermissionV1Schema)),
  })),
}));

export const PluginWebhookEndpointReadResultV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  revision: PluginWebhookRevisionV1Schema,
  contribution: asProtocolZod(PluginContributionIdentityV1Schema),
  /** Absent for the address of a check the Home runs by itself: no Machine keeps it. */
  targetMaterialization: z.optional(PluginMachineMaterializationRefV1Schema),
  sourceInstanceId: PluginWebhookSourceInstanceIdV1Schema,
  routing: z.enum(['accountEndpoint', 'providerInstallation']),
  readiness: PluginWebhookEndpointReadinessV1Schema,
  routingPolicy: z.optional(PluginWebhookRoutingPolicyV1Schema),
  brokerVerifier: z.optional(BrokerWebhookVerifierConfigurationV1Schema),
  /** The sender allow-list this endpoint admits through, present even before any sender is stored. */
  senderPolicyKind: z.optional(z.enum(PLUGIN_WEBHOOK_SENDER_POLICY_KINDS_V1)),
  publicUrl: PluginWebhookPublicUrlV1Schema,
  createdAt: PluginWebhookTimestampMsV1Schema,
  revokedAt: z.optional(PluginWebhookTimestampMsV1Schema),
}));
export const pluginWebhookEndpointReadResultV1Answer = answerReader(PluginWebhookEndpointReadResultV1Schema);

export const PluginWebhookEndpointRevokeInputV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  expectedRevision: PluginWebhookRevisionV1Schema,
  idempotencyKey: PluginWebhookIdempotencyKeyV1Schema,
  /** Leaves the endpoint alone (`inUse`) while a trigger still receives its events through it. */
  onlyIfUnused: z.optional(z.literal(true)),
}));

export const PluginWebhookEndpointRevokeResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  kind: z.enum(['revoked', 'alreadyRevoked', 'inUse']),
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  revision: PluginWebhookRevisionV1Schema,
})));

export const PluginWebhookEndpointRetargetInputV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  expectedRevision: PluginWebhookRevisionV1Schema,
  targetMaterialization: PluginMachineMaterializationRefV1Schema,
  idempotencyKey: PluginWebhookIdempotencyKeyV1Schema,
}));

export const PluginWebhookEndpointRetargetResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({
    kind: z.enum(['retargeted', 'alreadyRetargeted']),
    webhookEndpointId: PluginWebhookEndpointIdV1Schema,
    revision: PluginWebhookRevisionV1Schema,
    previousTargetMaterialization: PluginMachineMaterializationRefV1Schema,
    targetMaterialization: PluginMachineMaterializationRefV1Schema,
  }),
  z.strictObject({
    kind: z.enum(['revisionConflict', 'targetUnavailable', 'incompatible']),
    currentRevision: z.optional(PluginWebhookRevisionV1Schema),
  }),
])));

/** The Home stores and compares this fingerprint of a pairing code, never the code itself. */
export function computePluginWebhookPairingCodeDigestV1(code: string): string {
  return computeCanonicalDomainSeparatedDigest('happier.webhook.pairingCode.v1', [code]);
}
/** What the person at the App may do with a pairing endpoint. `replacePairedSender` is their explicit "not this person". */
export const PluginWebhookPairingUpdateV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    kind: z.literal('offerCode'),
    codeDigest: asProtocolZod(pairingCodeDigestV1),
    expiresAtMs: asProtocolZod(pairingCodeExpiryV1),
    replacePairedSender: z.optional(z.literal(true)),
    botUsername: z.optional(asProtocolZod(telegramBotUsernameV1)),
  }),
  z.strictObject({ kind: z.literal('confirm'), chatId: asProtocolZod(telegramPrivateChatIdV1) }),
  z.strictObject({
    kind: z.literal('confirm'),
    endpointId: z.string().check(z.regex(/^-[1-9][0-9]*(?::[1-9][0-9]*)?$/u)),
    senderId: asProtocolZod(providerNumericIdV1),
  }),
]));
export type PluginWebhookPairingUpdateV1 = z.infer<typeof PluginWebhookPairingUpdateV1Schema>;
export const PluginWebhookEndpointRoutingPolicyUpdateInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    webhookEndpointId: PluginWebhookEndpointIdV1Schema,
    expectedRevision: PluginWebhookRevisionV1Schema,
    routingPolicy: PluginWebhookEditableRoutingPolicyV1Schema,
  }),
  z.strictObject({
    // No revision: each step says itself what it needs the stored rule to be.
    webhookEndpointId: PluginWebhookEndpointIdV1Schema,
    pairing: PluginWebhookPairingUpdateV1Schema,
  }),
]));
export const PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  revision: PluginWebhookRevisionV1Schema,
  routingPolicy: PluginWebhookRoutingPolicyV1Schema,
}));
export const pluginWebhookEndpointRoutingPolicyUpdateResultV1Answer = answerReader(PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema);

export const PluginWebhookEndpointCheckCorrespondenceInputV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  webhookContribution: asProtocolZod(PluginContributionIdentityV1Schema),
  targetMaterialization: PluginMachineMaterializationRefV1Schema,
  sourceInstanceId: PluginWebhookSourceInstanceIdV1Schema,
  setup: PluginWebhookEndpointBindingV1Schema,
  includePublicUrl: z.optional(z.literal(true)),
}));

export const PluginWebhookEndpointCheckCorrespondenceResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    kind: z.literal('ready'),
    webhookEndpointId: PluginWebhookEndpointIdV1Schema,
    revision: PluginWebhookRevisionV1Schema,
    /** Attachment is valid before provider setup; omission is unverified. */
    readiness: z.optional(PluginWebhookEndpointReadinessV1Schema),
    /** Nonsecret observations retain the caller's exact binding checks. */
    contribution: z.optional(asProtocolZod(PluginContributionIdentityV1Schema)),
    targetMaterialization: z.optional(PluginMachineMaterializationRefV1Schema),
    sourceInstanceId: z.optional(PluginWebhookSourceInstanceIdV1Schema),
    revokedAt: z.optional(PluginWebhookTimestampMsV1Schema),
    publicUrl: z.optional(PluginWebhookPublicUrlV1Schema),
  }),
  z.strictObject({
    kind: z.literal('unavailable'),
    code: z.string().check(z.regex(/^[a-z0-9._-]{1,64}$/u)),
  }),
]));

/**
 * The one plugin-surface endpoint-target mutation.
 *
 * `checkCorrespondence` answers "is this endpoint still mine?" and cannot move
 * anything; present-user `retarget` moves an endpoint to any compatible target
 * under revision CAS and remains the authoritative administration operation.
 * Neither can serve a feature owner that must converge an endpoint it already
 * owns onto the target its own committed intent names, because a daemon-side
 * feature caller is never a present user and a read → retarget chain conflicts
 * whenever an unrelated operation moved the endpoint revision.
 *
 * This operation closes exactly that gap: the caller names the endpoint
 * correspondence facts it can already prove, the target it desires, and the
 * ordering epoch of the intent that desires it. No expected revision is
 * accepted, because the endpoint revision is not this caller's authority.
 */
export const PluginWebhookEndpointConvergeTargetInputV1Schema = lazyZodSchema(() => {
  const fields = {
    webhookEndpointId: PluginWebhookEndpointIdV1Schema,
    webhookContribution: asProtocolZod(PluginContributionIdentityV1Schema),
    sourceInstanceId: PluginWebhookSourceInstanceIdV1Schema,
    setup: z.optional(PluginWebhookEndpointBindingV1Schema),
    targetIntentEpoch: PluginWebhookTargetIntentEpochV1Schema,
  };
  return z.union([
    z.strictObject({
      ...fields,
      desiredTargetMaterialization: PluginMachineMaterializationRefV1Schema,
    }),
    z.strictObject({
      ...fields,
      /** The host resolves the current installation; the controller owns only placement. */
      desiredTargetRouting: z.strictObject({
        serverIdentityId: z.string().check(z.trim(), z.regex(SERVER_IDENTITY_ID_PATTERN)),
        machineId: PluginMachineMaterializationMachineIdV1Schema,
      }),
    }),
  ]);
});

export const PluginWebhookEndpointConvergeTargetResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    kind: z.literal('converged'),
    webhookEndpointId: PluginWebhookEndpointIdV1Schema,
    revision: PluginWebhookRevisionV1Schema,
    targetMaterialization: PluginMachineMaterializationRefV1Schema,
    targetIntentEpoch: PluginWebhookTargetIntentEpochV1Schema,
  }),
  z.strictObject({
    kind: z.literal('superseded'),
    webhookEndpointId: PluginWebhookEndpointIdV1Schema,
    currentTargetIntentEpoch: PluginWebhookTargetIntentEpochV1Schema,
  }),
  z.strictObject({
    kind: z.literal('unavailable'),
    code: z.string().check(z.regex(/^[a-z0-9._-]{1,64}$/u)),
  }),
]));

const discordIdV1 = lazyZodSchema(() => z.string().check(z.regex(/^[1-9][0-9]{0,19}$/u)));
const discordAttachmentUploadV1 = lazyZodSchema(() => z.strictObject({
  filename: z.string().check(z.minLength(1)), mime: z.string(), base64: z.string(),
}));

/**
 * What a connection through the Home's own Discord bot may ask Discord. Each request names its target; the Home
 * holds the bot token and answers only for the channel or person of the endpoint's installation. A message is spelled
 * out field by field: a free Discord message can forward one from any channel the shared bot sees.
 */
const discordBotRequestV1 = lazyZodSchema(() => z.strictObject({ name: z.enum(['readApplication', 'readBot']) }));
const discordTargetRequestV1 = lazyZodSchema(() => z.union([
  z.strictObject({ name: z.literal('listGuilds') }),
  z.strictObject({ name: z.enum(['readGuildChannels', 'readGuildThreads', 'readGuildRoles']), guildId: discordIdV1 }),
  z.strictObject({ name: z.literal('readGuildMember'), guildId: discordIdV1, userId: discordIdV1 }),
  z.strictObject({ name: z.literal('readChannel'), channelId: discordIdV1 }),
  z.strictObject({ name: z.literal('readMessage'), channelId: discordIdV1, messageId: discordIdV1 }),
  z.strictObject({ name: z.literal('readAttachment'), channelId: discordIdV1, messageId: discordIdV1, attachmentId: discordIdV1 }),
  z.strictObject({ name: z.literal('createThread'), channelId: discordIdV1, threadName: z.string().check(z.minLength(1)) }),
  z.strictObject({
    name: z.literal('sendMessage'),
    channelId: discordIdV1,
    message: z.strictObject({
      content: z.string(),
      allowed_mentions: z.strictObject({ parse: z.tuple([]) }),
      flags: z.optional(z.number().check(z.int(), z.nonnegative())),
      message_reference: z.optional(z.strictObject({ message_id: discordIdV1, fail_if_not_exists: z.literal(false) })),
      nonce: z.optional(z.string()),
      enforce_nonce: z.optional(z.literal(true)),
    }),
    attachments: z.optional(z.array(discordAttachmentUploadV1)),
  }),
]));
export type PluginWebhookDiscordRequestV1 = z.infer<typeof discordBotRequestV1> | z.infer<typeof discordTargetRequestV1>;

export const PluginWebhookEndpointDiscordRequestInputV1Schema = lazyZodSchema(() => z.union([
  /** Who the Home's bot is. Asked before a connection has its endpoint, so it names no installation. */
  z.strictObject({ applicationId: discordIdV1, request: discordBotRequestV1 }),
  z.strictObject({
    applicationId: discordIdV1,
    sourceInstanceId: PluginWebhookSourceInstanceIdV1Schema,
    scope: PluginWebhookDiscordInstallationScopeV1Schema,
    request: discordTargetRequestV1,
  }),
]));
export const PluginWebhookEndpointDiscordRequestResultV1Schema = lazyZodSchema(() => z.union([
  /** Discord's own answer, unchanged: its refusals and its "retry after" stay the provider's. */
  z.strictObject({ kind: z.literal('answered'), status: z.number().check(z.int()), body: z.unknown() }),
  z.strictObject({ kind: z.literal('attachment'), base64: z.string() }),
  /** No answer came back. A message or thread may exist. */
  z.strictObject({ kind: z.literal('unanswered') }),
  /** Refused by the Home before anything reached Discord. */
  z.strictObject({ kind: z.literal('unavailable'), code: z.string().check(z.regex(/^[a-z0-9._-]{1,64}$/u)) }),
]));
export type PluginWebhookEndpointDiscordRequestInputV1 = z.infer<typeof PluginWebhookEndpointDiscordRequestInputV1Schema>;
export type PluginWebhookEndpointDiscordRequestResultV1 = z.infer<typeof PluginWebhookEndpointDiscordRequestResultV1Schema>;

/**
 * `targetMaterialization` is the endpoint's current target at
 * `endpointRevision`; every movable row frozen anywhere else moves to it. The
 * operation names no predecessor: an endpoint that moved A -> B -> C still owns
 * rows frozen to A, and naming one predecessor would strand them.
 */
export const PluginWebhookDeliveryMovePendingInputV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  endpointRevision: PluginWebhookRevisionV1Schema,
  targetMaterialization: PluginMachineMaterializationRefV1Schema,
  cursor: z.optional(z.string().check(z.minLength(1), z.maxLength(512))),
  pageSize: z._default(z.number().check(z.int(), z.minimum(1), z.maximum(500)), 500),
}));

export const PluginWebhookDeliveryMovePendingResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({
    moved: z.number().check(z.int(), z.nonnegative(), z.maximum(500)),
    skippedClaimed: z.number().check(z.int(), z.nonnegative()),
    nextCursor: z.nullable(z.string().check(z.minLength(1), z.maxLength(512))),
    done: z.boolean(),
  }),
  z.strictObject({
    kind: z.enum(['revisionConflict', 'targetMismatch', 'incompatible', 'unavailable']),
  }),
])));

export const PluginWebhookEndpointCredentialConfigureInputV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  expectedRevision: PluginWebhookRevisionV1Schema,
  providerSigningSecret: z.optional(z.string().check(z.minLength(1), z.maxLength(512))),
}));

export const PluginWebhookEndpointCredentialConfigureResultV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(['configured', 'alreadyConfigured']),
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  revision: PluginWebhookRevisionV1Schema,
  credentialVersionId: PluginWebhookCredentialVersionIdV1Schema,
  oneTimeGeneratedSecret: z.optional(z.string().check(z.minLength(1), z.maxLength(512))),
}));
export const pluginWebhookEndpointCredentialConfigureResultV1Answer = answerReader(PluginWebhookEndpointCredentialConfigureResultV1Schema);

export const PluginWebhookEndpointCredentialRotateInputV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  expectedRevision: PluginWebhookRevisionV1Schema,
  providerSigningSecret: z.optional(z.string().check(z.minLength(1), z.maxLength(512))),
}));

export const PluginWebhookEndpointCredentialRotateResultV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(['rotated', 'alreadyRotated']),
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  revision: PluginWebhookRevisionV1Schema,
  credentialVersionId: PluginWebhookCredentialVersionIdV1Schema,
  previousCredentialVersionId: PluginWebhookCredentialVersionIdV1Schema,
  previousAcceptUntilMs: PluginWebhookTimestampMsV1Schema,
  oneTimeGeneratedSecret: z.optional(z.string().check(z.minLength(1), z.maxLength(512))),
}));
export const pluginWebhookEndpointCredentialRotateResultV1Answer = answerReader(PluginWebhookEndpointCredentialRotateResultV1Schema);

export const PluginWebhookEndpointCredentialFinishRotationInputV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  expectedRevision: PluginWebhookRevisionV1Schema,
  expectedPreviousCredentialVersionId: PluginWebhookCredentialVersionIdV1Schema,
}));

export const PluginWebhookEndpointCredentialFinishRotationResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({
    kind: z.enum(['retired', 'alreadyRetired']),
    webhookEndpointId: PluginWebhookEndpointIdV1Schema,
    revision: PluginWebhookRevisionV1Schema,
  }),
  z.strictObject({
    kind: z.enum(['credentialChanged', 'revisionConflict', 'unavailable']),
    currentRevision: z.optional(PluginWebhookRevisionV1Schema),
  }),
])));

export const PLUGIN_WEBHOOK_DELIVERY_REPLAY_HTTP_PATH_V1 = '/v1/plugins/webhooks/deliveries/replay';
export const PLUGIN_WEBHOOK_DELIVERY_DISCARD_HTTP_PATH_V1 = '/v1/plugins/webhooks/deliveries/discard';

export const PluginWebhookDeliveryIdV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[A-Za-z0-9._:-]{1,128}$/u)));
export const PluginWebhookDeliveryReplayInputV1Schema = lazyZodSchema(() => z.strictObject({
  deliveryId: PluginWebhookDeliveryIdV1Schema,
  expectedRevision: z.number().check(z.int(), z.nonnegative(), z.int()),
}));
export const PluginWebhookDeliveryReplayResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('requeued'), revision: z.number().check(z.int(), z.nonnegative(), z.int()) }),
  z.strictObject({ kind: z.enum(['revisionConflict', 'unavailable', 'endpointUnavailable', 'replayLimit']) }),
])));

export const PluginWebhookDeliveryDiscardInputV1Schema = PluginWebhookDeliveryReplayInputV1Schema;
export const PluginWebhookDeliveryDiscardResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('discarded'), revision: z.number().check(z.int(), z.nonnegative(), z.int()) }),
  z.strictObject({ kind: z.enum(['revisionConflict', 'unavailable']) }),
])));
export const PluginWebhookActionIdV1Schema = lazyZodSchema(() => z.enum(PLUGIN_WEBHOOK_ACTION_IDS_V1));
export type PluginWebhookActionIdV1 = z.infer<typeof PluginWebhookActionIdV1Schema>;
export type PluginWebhookPluginSurfaceActionIdV1 =
  (typeof PLUGIN_WEBHOOK_PLUGIN_SURFACE_ACTION_IDS_V1)[number];
const PLUGIN_WEBHOOK_PLUGIN_SURFACE_ACTION_ID_SET_V1: ReadonlySet<string> = new Set(
  PLUGIN_WEBHOOK_PLUGIN_SURFACE_ACTION_IDS_V1,
);
export function isPluginWebhookPluginSurfaceActionIdV1(
  actionId: PluginWebhookActionIdV1,
): actionId is PluginWebhookPluginSurfaceActionIdV1 {
  return PLUGIN_WEBHOOK_PLUGIN_SURFACE_ACTION_ID_SET_V1.has(actionId);
}

export type PluginWebhookPresentUserActionIdV1 = Exclude<
  PluginWebhookActionIdV1,
  PluginWebhookPluginSurfaceActionIdV1
>;

export const PluginWebhookPluginSurfaceActionHttpPathsV1 = Object.freeze({
  'plugin.webhook.endpoint.checkCorrespondence': '/v1/plugins/webhooks/endpoints/check-correspondence',
  'plugin.webhook.endpoint.convergeTarget': '/v1/plugins/webhooks/endpoints/converge-target',
  'plugin.webhook.endpoint.discordRequest': '/v1/plugins/webhooks/endpoints/discord-request',
} as const satisfies Readonly<Record<PluginWebhookPluginSurfaceActionIdV1, string>>);

export const PluginWebhookActionHttpPathsV1 = Object.freeze({
  'plugin.webhook.endpoint.ensure': '/v1/plugins/webhooks/endpoints/ensure',
  'plugin.webhook.endpoint.read': '/v1/plugins/webhooks/endpoints/read',
  'plugin.webhook.endpoint.revoke': '/v1/plugins/webhooks/endpoints/revoke',
  'plugin.webhook.endpoint.retarget': '/v1/plugins/webhooks/endpoints/retarget',
  'plugin.webhook.endpoint.routingPolicy.update': '/v1/plugins/webhooks/endpoints/routing-policy/update',
  'plugin.webhook.delivery.movePending': '/v1/plugins/webhooks/deliveries/move-pending',
  'plugin.webhook.delivery.replay': PLUGIN_WEBHOOK_DELIVERY_REPLAY_HTTP_PATH_V1,
  'plugin.webhook.delivery.discard': PLUGIN_WEBHOOK_DELIVERY_DISCARD_HTTP_PATH_V1,
  'plugin.webhook.endpoint.credential.configure': '/v1/plugins/webhooks/endpoints/credentials/configure',
  'plugin.webhook.endpoint.credential.rotate': '/v1/plugins/webhooks/endpoints/credentials/rotate',
  'plugin.webhook.endpoint.credential.finishRotation': '/v1/plugins/webhooks/endpoints/credentials/finish-rotation',
} as const satisfies Readonly<Record<PluginWebhookPresentUserActionIdV1, string>>);

export const PluginWebhookActionInputSchemasV1 = Object.freeze({
  'plugin.webhook.endpoint.ensure': PluginWebhookEndpointEnsureInputV1Schema,
  'plugin.webhook.endpoint.read': PluginWebhookEndpointReadInputV1Schema,
  'plugin.webhook.endpoint.revoke': PluginWebhookEndpointRevokeInputV1Schema,
  'plugin.webhook.endpoint.retarget': PluginWebhookEndpointRetargetInputV1Schema,
  'plugin.webhook.endpoint.routingPolicy.update': PluginWebhookEndpointRoutingPolicyUpdateInputV1Schema,
  'plugin.webhook.endpoint.checkCorrespondence': PluginWebhookEndpointCheckCorrespondenceInputV1Schema,
  'plugin.webhook.endpoint.convergeTarget': PluginWebhookEndpointConvergeTargetInputV1Schema,
  'plugin.webhook.endpoint.discordRequest': PluginWebhookEndpointDiscordRequestInputV1Schema,
  'plugin.webhook.delivery.movePending': PluginWebhookDeliveryMovePendingInputV1Schema,
  'plugin.webhook.delivery.replay': PluginWebhookDeliveryReplayInputV1Schema,
  'plugin.webhook.delivery.discard': PluginWebhookDeliveryDiscardInputV1Schema,
  'plugin.webhook.endpoint.credential.configure': PluginWebhookEndpointCredentialConfigureInputV1Schema,
  'plugin.webhook.endpoint.credential.rotate': PluginWebhookEndpointCredentialRotateInputV1Schema,
  'plugin.webhook.endpoint.credential.finishRotation': PluginWebhookEndpointCredentialFinishRotationInputV1Schema,
} as const satisfies Readonly<Record<PluginWebhookActionIdV1, z.ZodMiniType>>);

export const PluginWebhookActionOutputSchemasV1 = Object.freeze({
  'plugin.webhook.endpoint.ensure': PluginWebhookEndpointEnsureResultV1Schema,
  'plugin.webhook.endpoint.read': PluginWebhookEndpointReadResultV1Schema,
  'plugin.webhook.endpoint.revoke': PluginWebhookEndpointRevokeResultV1Schema,
  'plugin.webhook.endpoint.retarget': PluginWebhookEndpointRetargetResultV1Schema,
  'plugin.webhook.endpoint.routingPolicy.update': PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema,
  'plugin.webhook.endpoint.checkCorrespondence': PluginWebhookEndpointCheckCorrespondenceResultV1Schema,
  'plugin.webhook.endpoint.convergeTarget': PluginWebhookEndpointConvergeTargetResultV1Schema,
  'plugin.webhook.endpoint.discordRequest': PluginWebhookEndpointDiscordRequestResultV1Schema,
  'plugin.webhook.delivery.movePending': PluginWebhookDeliveryMovePendingResultV1Schema,
  'plugin.webhook.delivery.replay': PluginWebhookDeliveryReplayResultV1Schema,
  'plugin.webhook.delivery.discard': PluginWebhookDeliveryDiscardResultV1Schema,
  'plugin.webhook.endpoint.credential.configure': PluginWebhookEndpointCredentialConfigureResultV1Schema,
  'plugin.webhook.endpoint.credential.rotate': PluginWebhookEndpointCredentialRotateResultV1Schema,
  'plugin.webhook.endpoint.credential.finishRotation': PluginWebhookEndpointCredentialFinishRotationResultV1Schema,
} as const satisfies Readonly<Record<PluginWebhookActionIdV1, z.ZodMiniType>>);

export type PluginWebhookEndpointReadinessV1 = z.infer<typeof PluginWebhookEndpointReadinessV1Schema>;
export type PluginWebhookEndpointBindingV1 = z.infer<typeof PluginWebhookEndpointBindingV1Schema>;
export type PluginWebhookEndpointSetupV1 = z.infer<typeof PluginWebhookEndpointSetupV1Schema>;
export type PluginWebhookEndpointEnsureInputV1 = z.infer<typeof PluginWebhookEndpointEnsureInputV1Schema>;
export type PluginWebhookEndpointEnsureResultV1 = z.infer<typeof PluginWebhookEndpointEnsureResultV1Schema>;
export type PluginWebhookEndpointReadInputV1 = z.infer<typeof PluginWebhookEndpointReadInputV1Schema>;
export type PluginWebhookEndpointReadResultV1 = z.infer<typeof PluginWebhookEndpointReadResultV1Schema>;
export type PluginWebhookEndpointRevokeInputV1 = z.infer<typeof PluginWebhookEndpointRevokeInputV1Schema>;
export type PluginWebhookEndpointRevokeResultV1 = z.infer<typeof PluginWebhookEndpointRevokeResultV1Schema>;
export type PluginWebhookEndpointRetargetInputV1 = z.infer<typeof PluginWebhookEndpointRetargetInputV1Schema>;
export type PluginWebhookEndpointRetargetResultV1 = z.infer<typeof PluginWebhookEndpointRetargetResultV1Schema>;
export type PluginWebhookEndpointRoutingPolicyUpdateInputV1 = z.infer<typeof PluginWebhookEndpointRoutingPolicyUpdateInputV1Schema>;
export type PluginWebhookEndpointRoutingPolicyUpdateResultV1 = z.infer<typeof PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema>;
export type PluginWebhookEndpointCheckCorrespondenceInputV1 = z.infer<typeof PluginWebhookEndpointCheckCorrespondenceInputV1Schema>;
export type PluginWebhookEndpointCheckCorrespondenceResultV1 = z.infer<typeof PluginWebhookEndpointCheckCorrespondenceResultV1Schema>;
export type PluginWebhookEndpointConvergeTargetInputV1 = z.infer<typeof PluginWebhookEndpointConvergeTargetInputV1Schema>;
export type PluginWebhookEndpointConvergeTargetResultV1 = z.infer<typeof PluginWebhookEndpointConvergeTargetResultV1Schema>;
export type PluginWebhookDeliveryMovePendingInputV1 = z.infer<typeof PluginWebhookDeliveryMovePendingInputV1Schema>;
export type PluginWebhookDeliveryMovePendingResultV1 = z.infer<typeof PluginWebhookDeliveryMovePendingResultV1Schema>;
export type PluginWebhookEndpointCredentialConfigureInputV1 = z.infer<typeof PluginWebhookEndpointCredentialConfigureInputV1Schema>;
export type PluginWebhookEndpointCredentialConfigureResultV1 = z.infer<typeof PluginWebhookEndpointCredentialConfigureResultV1Schema>;
export type PluginWebhookEndpointCredentialRotateInputV1 = z.infer<typeof PluginWebhookEndpointCredentialRotateInputV1Schema>;
export type PluginWebhookEndpointCredentialRotateResultV1 = z.infer<typeof PluginWebhookEndpointCredentialRotateResultV1Schema>;
export type PluginWebhookEndpointCredentialFinishRotationInputV1 = z.infer<typeof PluginWebhookEndpointCredentialFinishRotationInputV1Schema>;
export type PluginWebhookEndpointCredentialFinishRotationResultV1 = z.infer<typeof PluginWebhookEndpointCredentialFinishRotationResultV1Schema>;

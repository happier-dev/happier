import { AutomationStoredContentEnvelopeV1Schema } from '../../automations/automationEventV1.js';
import { AutomationTriggerDefinitionBindingV1Schema } from '../../automations/automationTriggerDefinitionStoredContent.js';
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from '../../rpc/socket.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { MCP_2026_ARGUMENT_HEADER_NAME_PATTERN_V1, McpEventsSubscribeResultSchema, Sep3415ManagedWebhookSourceInstanceIdV1Schema } from '../../mcp/protocol2026V1.js';
import { PluginWebhookEndpointIdV1Schema, PluginWebhookPublicUrlV1Schema } from './endpointV1.js';
import { BrokerSealedSecretV1Schema, brokerCanonicalBytesV1 } from '../../broker/brokerEntryV1.js';
import { QualifiedPluginActionIdSchema, type QualifiedPluginActionId } from '../actions/qualifiedActionId.js';
import { PluginContributionIdentityV1Schema } from '../contributionIdentity.js';
import { asProtocolZod } from '../actions/internalProtocolZodAdapter.js';
import type { PluginWebhookSignedVerifierKindV1 } from '../contributions/webhooks.js';
import { PluginWebhookSignedVerifierKindV1Schema } from '../contributions/webhooks.js';
import { BrokerJobV1Schema } from '../../broker/brokerJobV1.js';

/** Reserved authenticated Home socket. The private operation is not part of the Action interface. */
export const MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1 = 'plugin.webhook.managed';

const managedWebhookOperationCoordinatesV1 = {
  endpointId: PluginWebhookEndpointIdV1Schema,
  operationId: z.string().check(z.minLength(1)),
};
export const ManagedPluginWebhookOriginV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal(SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.MANAGED_PLUGIN_WEBHOOK_SERVER_ORIGIN),
  accountId: z.string().check(z.minLength(1)),
  machineId: z.string().check(z.minLength(1)),
}));
export type ManagedPluginWebhookOriginV1 = z.infer<typeof ManagedPluginWebhookOriginV1Schema>;

const boundWebhookOperands = () => ({
  ...managedWebhookOperationCoordinatesV1,
  materializationId: z.string().check(z.minLength(1)),
  binding: AutomationTriggerDefinitionBindingV1Schema,
  storedDefinitionEnvelope: AutomationStoredContentEnvelopeV1Schema,
});
const githubWebhookOperands = () => ({
  ...boundWebhookOperands(),
  repositoryId: z.string().check(z.regex(/^[1-9][0-9]*$/u)),
});
const webhookCallback = () => ({
  publicUrl: PluginWebhookPublicUrlV1Schema,
  signingSecret: z.string().check(z.minLength(1)),
});
const githubWebhookId = () => z.string().check(z.regex(/^[1-9][0-9]*$/u));

/** Operands shared by the App sealing a signing secret and the hosted registration that opens it. */
export const HostedRepositoryWebhookTargetV1Schema = lazyZodSchema(() => z.strictObject({
  repositoryId: githubWebhookId(),
}));
export const HostedRepositoryWebhookSetupV1Schema = lazyZodSchema(() => z.strictObject({
  repositoryId: githubWebhookId(),
  publicUrl: PluginWebhookPublicUrlV1Schema,
  repositoryOrigin: z.optional(PluginWebhookPublicUrlV1Schema),
  signingSecret: BrokerSealedSecretV1Schema,
  homeToken: z.optional(z.literal(true)),
}));
export type HostedRepositoryWebhookSetupV1 = z.output<typeof HostedRepositoryWebhookSetupV1Schema>;
export const HOME_HOSTED_REPOSITORY_WEBHOOK_STAGE_PATH_V1 = '/v1/broker/repository-webhooks/stage';
export const HOME_HOSTED_REPOSITORY_WEBHOOK_REGISTER_PATH_V1 = '/v1/broker/repository-webhooks/register';
export const HOME_HOSTED_REPOSITORY_WEBHOOK_RETIRE_PATH_V1 = '/v1/broker/repository-webhooks/retire';
export const HostedRepositoryWebhookStageV1Schema = lazyZodSchema(() => z.strictObject({
  actionId: QualifiedPluginActionIdSchema,
  repositoryId: githubWebhookId(),
  homeToken: z.optional(z.literal(true)),
}));
export const HostedRepositoryWebhookStageResultV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  routeId: z.string().check(z.minLength(1)),
  revision: z.int().check(z.positive()),
  kind: PluginWebhookSignedVerifierKindV1Schema,
  contribution: asProtocolZod(PluginContributionIdentityV1Schema),
  event: asProtocolZod(PluginContributionIdentityV1Schema),
  sourceInstanceId: z.string().check(z.minLength(1)),
  publicUrl: PluginWebhookPublicUrlV1Schema,
}));
export const HostedRepositoryWebhookRegisterV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  job: BrokerJobV1Schema,
  homeVerificationToken: z.optional(z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u))),
}));
export type HostedRepositoryWebhookRegisterV1 = z.output<typeof HostedRepositoryWebhookRegisterV1Schema>;
export type HostedRepositoryWebhookStageV1 = z.output<typeof HostedRepositoryWebhookStageV1Schema>;

export type HostedRepositoryWebhookDeclarationV1 = Readonly<{
  contributionLocalId: string;
  handlerActionId: string;
  eventLocalId: string;
  verifierKind: PluginWebhookSignedVerifierKindV1;
  homeTokenVerifierKind?: PluginWebhookSignedVerifierKindV1;
  projectEvent?(input: Readonly<{ rawBody: Uint8Array; occurrenceId: string; verifiedAt: number; signedAt?: number; repositoryOrigin?: string }>):
    Readonly<{ kind: string; facts: Readonly<Record<string, unknown>> }> | null;
}>;
export const HostedWebhookSecretV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1)));

export function createHostedRepositoryWebhookSealContextV1(input: {
  actionId: QualifiedPluginActionId;
  repositoryId: string;
  publicUrl: string;
  repositoryOrigin?: string;
  homeToken?: true;
  keyId: string;
}): Uint8Array {
  const { actionId, repositoryId, publicUrl, repositoryOrigin, keyId, homeToken } = input;
  return brokerCanonicalBytesV1({ domain: 'happier:broker:managed-webhook-secret:v1', actionId, repositoryId, publicUrl, keyId,
    ...(repositoryOrigin ? { repositoryOrigin } : {}), ...(homeToken ? { homeToken } : {}) });
}
export const ManagedPluginWebhookRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('register'), ...githubWebhookOperands(), ...webhookCallback() }),
  z.strictObject({ kind: z.literal('subscribeSep3415'), ...boundWebhookOperands(),
    publicUrl: PluginWebhookPublicUrlV1Schema, signingSecret: z.optional(webhookCallback().signingSecret),
    sourceInstanceId: z.optional(Sep3415ManagedWebhookSourceInstanceIdV1Schema),
    cursor: z.optional(z.string()), ttlMs: z.optional(z.number()) }),
  z.strictObject({ kind: z.literal('unsubscribeSep3415'), ...boundWebhookOperands(),
    publicUrl: PluginWebhookPublicUrlV1Schema, sourceInstanceId: Sep3415ManagedWebhookSourceInstanceIdV1Schema }),
  z.strictObject({ kind: z.literal('subscribePullRequests'), ...githubWebhookOperands(), hookId: githubWebhookId() }),
  z.strictObject({ kind: z.literal('unsubscribePullRequests'), ...githubWebhookOperands(), hookId: githubWebhookId() }),
  z.strictObject({ kind: z.literal('remove'), ...githubWebhookOperands(), hookId: githubWebhookId() }),
]));
export type ManagedPluginWebhookRequestV1 = z.infer<typeof ManagedPluginWebhookRequestV1Schema>;
export const Sep3415HomeRenewalV1Schema = lazyZodSchema(() => z.strictObject({
  url: z.url(),
  argumentHeaders: z.record(
    z.string().check(z.regex(MCP_2026_ARGUMENT_HEADER_NAME_PATTERN_V1)),
    z.string().check(z.regex(/^[\x09\x20-\x7e]*$/u)),
  ),
}));
export type Sep3415HomeRenewalV1 = z.infer<typeof Sep3415HomeRenewalV1Schema>;

export const ManagedPluginWebhookResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('registered'), hookId: githubWebhookId() }),
  z.strictObject({ kind: z.literal('subscribedSep3415'), subscription: z.extend(McpEventsSubscribeResultSchema, { homeRenewal: z.optional(Sep3415HomeRenewalV1Schema) }),
    requiresMachineOnlySecret: z.boolean(),
    homeRenewalUrl: z.optional(z.url()) }),
  z.strictObject({ kind: z.literal('removed') }),
  z.strictObject({ kind: z.literal('unavailable'), code: z.string().check(z.regex(/^[a-z][a-z0-9_]*$/u)) }),
]));
export type ManagedPluginWebhookResultV1 = z.infer<typeof ManagedPluginWebhookResultV1Schema>;
export type ManagedSep3415SubscriptionV1 = Extract<ManagedPluginWebhookResultV1, { kind: 'subscribedSep3415' }>;

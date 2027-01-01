/** @moduleRealm any */
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { PluginWebhookEndpointIdV1Schema as canonicalPluginWebhookEndpointIdV1Schema, PluginWebhookEndpointIdV1JsonSchema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import type { PluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { PluginWebhookActionInputV1DeclarationSchema as canonicalPluginWebhookActionInputV1Schema, PluginWebhookActionResultV1DeclarationSchema as canonicalPluginWebhookActionResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/deliveryV1';
import type { PluginWebhookActionInputV1, PluginWebhookActionResultV1 } from '@happier-dev/protocol/plugins/webhooks/deliveryV1';
import type { PluginJsonSchema } from './protocol/protocolFacade.js';

export {
  createHostedRepositoryWebhookSealContextV1,
  HostedRepositoryWebhookSetupV1Schema,
  HostedRepositoryWebhookTargetV1Schema,
  HostedWebhookSecretV1Schema,
} from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
export type { HostedRepositoryWebhookSetupV1 } from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';

export { discordProviderInstallationIdV1 } from '@happier-dev/protocol/plugins/webhooks/installationIdentityV1';
export const PluginWebhookActionInputSchema: Readonly<{
  jsonSchema: PluginJsonSchema;
  parse(value: unknown): PluginWebhookActionInputV1;
  safeParse(value: unknown):
    | Readonly<{ success: true; data: PluginWebhookActionInputV1 }>
    | Readonly<{ success: false; error: unknown }>;
}> = canonicalPluginWebhookActionInputV1Schema;
export const PluginWebhookActionResultSchema: Readonly<{
  jsonSchema: PluginJsonSchema;
  parse(value: unknown): PluginWebhookActionResultV1;
  safeParse(value: unknown):
    | Readonly<{ success: true; data: PluginWebhookActionResultV1 }>
    | Readonly<{ success: false; error: unknown }>;
}> = canonicalPluginWebhookActionResultV1Schema;
export const PluginWebhookEndpointIdV1Schema: Readonly<{
  parse(value: unknown): PluginWebhookEndpointIdV1;
  safeParse(value: unknown):
    | Readonly<{ success: true; data: PluginWebhookEndpointIdV1 }>
    | Readonly<{ success: false; error: unknown }>;
}> = canonicalPluginWebhookEndpointIdV1Schema;
export { PluginWebhookEndpointIdV1JsonSchema };
export { PluginWebhookConversationOriginV1Schema } from '@happier-dev/protocol/plugins/webhooks/deliveryV1';

export {
  PluginWebhookDiscordBrokerInstallationV1Schema,
  PluginWebhookDiscordInstallationTargetV1Schema,
  PluginWebhookDiscordInstallationScopeV1Schema,
  PluginWebhookEndpointBindingV1ProtocolSchema,
  PluginWebhookEndpointBindingV1Schema,
  PluginWebhookEndpointDiscordRequestInputV1Schema,
  PluginWebhookEndpointSetupV1ProtocolSchema,
  PluginWebhookEndpointSetupV1Schema,
  PluginWebhookInstallationAuthorizationRefV1ProtocolSchema,
  PluginWebhookTelegramStatusNoticeSecretV1ProtocolSchema,
  computePluginWebhookPairingCodeDigestV1,
} from '@happier-dev/protocol/plugins/webhooks/endpointV1';

export type {
  PluginWebhookContributionV1 as PluginWebhookContribution,
  PluginWebhookVerifierV1 as PluginWebhookVerifier,
} from '@happier-dev/protocol/plugins/contributions/webhooks';
export {
  DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1,
  HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1,
  GITHUB_APP_WEBHOOK_CONTRIBUTION_V1,
  SLACK_APP_WEBHOOK_CONTRIBUTION_V1,
  SLACK_HOME_APP_INSTALLATION_V1,
} from '@happier-dev/protocol/plugins/contributions/webhooks';

export type {
  PluginWebhookActionInputV1 as PluginWebhookActionInput,
  PluginWebhookActionResultV1 as PluginWebhookActionResult,
  PluginWebhookEndpointIdV1,
};

export type {
  PluginWebhookDiscordRequestV1,
  PluginWebhookDiscordInstallationScopeV1,
  PluginWebhookEndpointDiscordRequestInputV1,
  PluginWebhookEndpointDiscordRequestResultV1,
  PluginWebhookEndpointBindingV1,
  PluginWebhookEndpointSetupV1,
} from '@happier-dev/protocol/plugins/webhooks/endpointV1';

/** Author test fixture for exercising the same JSON input/result contract used by webhook dispatch. */
export type PluginWebhookTestFixture = Readonly<{
  webhookEndpointId: PluginWebhookEndpointIdV1;
  input: PluginWebhookActionInputV1;
  result: PluginWebhookActionResultV1;
}>;

/**
 * Decodes the bounded raw body only after the caller has admitted the complete
 * webhook Action input through `PluginWebhookActionInputSchema`.
 */
export function decodePluginWebhookActionRawBody(
  input: PluginWebhookActionInputV1,
): Uint8Array {
  return decodeBase64(input.request.rawBodyBase64, 'base64');
}

/**
 * Validates an author fixture through the canonical Protocol schemas. This is
 * deliberately test-only vocabulary; webhook endpoints, secrets, queues, and
 * handler registration remain host-owned.
 */
export function definePluginWebhookTestFixture(input: PluginWebhookTestFixture): PluginWebhookTestFixture {
  return Object.freeze({
    webhookEndpointId: PluginWebhookEndpointIdV1Schema.parse(input.webhookEndpointId),
    input: PluginWebhookActionInputSchema.parse(input.input),
    result: PluginWebhookActionResultSchema.parse(input.result),
  });
}

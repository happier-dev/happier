import { createDiscordAutomationEventCandidate } from './discordAutomationEvent.js';
import { readDiscordConnectionConfiguration } from './discordActions.js';
import {
  CONVERSATION_CORE_PLUGIN_ID_V1,
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  ConversationNormalizedIngressV1Schema,
  ConversationProviderConnectionReadResultV1Schema,
  parseConversationConnectionWebhookSourceInstanceIdV1,
} from '@happier-dev/channels-protocol/v1';
import { isPluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
  decodePluginWebhookActionRawBody,
  DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1,
  PluginWebhookActionInputSchema,
  type PluginWebhookActionResult,
} from '@happier-dev/plugin-sdk/webhooks';

import { DISCORD_HOME_GATEWAY_WEBHOOK_ID, DISCORD_PLUGIN_ID } from './discordPluginConstants.js';

const HOME_GATEWAY_UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });

export async function receiveDiscordHomeGatewayDelivery(rawInput: unknown, context: PluginInvocationContext): Promise<PluginWebhookActionResult> {
  const caller = context.caller;
  if (context.surface !== 'plugin' || caller?.kind !== 'host' || caller.domain !== 'ingress' || caller.originSurface !== 'webhook'
    || caller.contribution.id !== DISCORD_HOME_GATEWAY_WEBHOOK_ID
    || caller.contribution.qualifiedId !== `${DISCORD_PLUGIN_ID}/${DISCORD_HOME_GATEWAY_WEBHOOK_ID}`) {
    return { kind: 'deadLetter', code: 'discord_home_gateway_caller_invalid' };
  }
  const input = PluginWebhookActionInputSchema.parse(rawInput);
  const { webhookContribution, webhookEndpointId, sourceInstanceId } = input.endpoint;
  const ignored = { kind: 'settled', disposition: 'ignored' } as const;
  if (input.verified.verifier !== DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1 || webhookContribution.pluginId !== DISCORD_PLUGIN_ID
    || webhookContribution.localId !== DISCORD_HOME_GATEWAY_WEBHOOK_ID || webhookEndpointId === undefined) return ignored;
  const connectionId = parseConversationConnectionWebhookSourceInstanceIdV1(sourceInstanceId);
  if (connectionId === null) return ignored;

  let observation: ReturnType<typeof ConversationNormalizedIngressV1Schema.parse>;
  try {
    observation = ConversationNormalizedIngressV1Schema.parse(
      JSON.parse(HOME_GATEWAY_UTF8_FATAL_DECODER.decode(decodePluginWebhookActionRawBody(input))),
    );
  } catch {
    return { kind: 'deadLetter', code: 'discord_home_gateway_payload_invalid' };
  }
  const { signal, services } = context;
  const snapshots = ConversationProviderConnectionReadResultV1Schema.parse(await services.actions.execute({
    pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead,
  }, { connectionId, webhookEndpointId }, { signal }));
  const connection = snapshots[connectionId];
  if (!connection?.enabled) return ignored;
  const configuration = readDiscordConnectionConfiguration(connection);
  if ('kind' in configuration) return { kind: 'deadLetter', code: configuration.reason };
  try {
    await services.actions.execute({
      pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest,
    }, { connectionId, authorityEpoch: connection.authorityEpoch, entry: { observation, eventCandidate: createDiscordAutomationEventCandidate({ applicationId: configuration.applicationId, observation }) } }, { signal });
  } catch (error) {
    if (signal.aborted || !isPluginError(error)) throw error;
    return error.retryable || error.code === 'channels_ingress_stale_authority'
      ? { kind: 'retry', code: error.code } : { kind: 'deadLetter', code: error.code };
  }
  signal.throwIfAborted();
  return { kind: 'settled', disposition: 'accepted' };
}

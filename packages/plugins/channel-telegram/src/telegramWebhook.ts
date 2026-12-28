import {
  CONVERSATION_CORE_PLUGIN_ID_V1,
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  ConversationProviderConnectionReadResultV1Schema,
  parseConversationConnectionWebhookSourceInstanceIdV1,
} from '@happier-dev/channels-protocol/v1';
import { isPluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { admitDurablePushPluginEventObservationV1 } from '@happier-dev/plugin-sdk/events';
import {
  decodePluginWebhookActionRawBody,
  PluginWebhookActionInputSchema,
  type PluginWebhookActionResult,
} from '@happier-dev/plugin-sdk/webhooks';

import { readTelegramWebhookObservation } from './channelActions.js';
import { TELEGRAM_CHANNEL_PLUGIN_ID, TELEGRAM_UPDATES_WEBHOOK_ID, TELEGRAM_UPDATES_WEBHOOK_VERIFIER } from './constants.js';
import { readTelegramUpdate } from './telegramBotApi.js';

const ignored = { kind: 'settled', disposition: 'ignored' } as const;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

function isAdmissibleTelegramWebhookUpdate(update: NonNullable<ReturnType<typeof readTelegramUpdate>>): boolean {
  const message = update.message;
  if (message === null) return false;
  if (message.chatType !== 'private' && message.chatType !== 'group' && message.chatType !== 'supergroup') return false;
  if (update.kind === 'editedMessage' && message.editedAtMs === null) return false;
  return true;
}

/** The daemon host delivers verified content and stamps this Action's exact caller. */
export async function receiveTelegramWebhook(rawInput: unknown, context: PluginInvocationContext): Promise<PluginWebhookActionResult> {
  const { caller, signal, services } = context;
  signal.throwIfAborted();
  if (context.surface !== 'plugin' || caller?.kind !== 'host' || caller.domain !== 'ingress'
    || caller.originSurface !== 'webhook'
    || caller.contribution.qualifiedId !== `${TELEGRAM_CHANNEL_PLUGIN_ID}/${TELEGRAM_UPDATES_WEBHOOK_ID}`) {
    return { kind: 'deadLetter', code: 'telegram_webhook_caller_invalid' };
  }
  const parsed = PluginWebhookActionInputSchema.safeParse(rawInput);
  if (!parsed.success) return { kind: 'deadLetter', code: 'telegram_webhook_payload_invalid' };
  const input = parsed.data;
  const { webhookContribution, webhookEndpointId, sourceInstanceId } = input.endpoint;
  if (input.verified.verifier !== TELEGRAM_UPDATES_WEBHOOK_VERIFIER
    || webhookContribution.pluginId !== TELEGRAM_CHANNEL_PLUGIN_ID || webhookContribution.localId !== TELEGRAM_UPDATES_WEBHOOK_ID
    || webhookEndpointId === undefined) return { kind: 'deadLetter', code: 'telegram_webhook_endpoint_invalid' };
  const connectionId = parseConversationConnectionWebhookSourceInstanceIdV1(sourceInstanceId);
  if (connectionId === null) return { kind: 'deadLetter', code: 'telegram_webhook_endpoint_invalid' };
  let update: ReturnType<typeof readTelegramUpdate>;
  try {
    const body = UTF8_DECODER.decode(decodePluginWebhookActionRawBody(input));
    update = readTelegramUpdate(JSON.parse(body));
  } catch {
    return { kind: 'deadLetter', code: 'telegram_webhook_payload_invalid' };
  }
  if (update === null || update.updateId !== input.delivery.providerDeliveryId) {
    return { kind: 'deadLetter', code: 'telegram_webhook_payload_invalid' };
  }
  if (!isAdmissibleTelegramWebhookUpdate(update)) return ignored;

  const snapshots = ConversationProviderConnectionReadResultV1Schema.parse(await services.actions.execute(
    { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead },
    { connectionId, webhookEndpointId }, { signal }));
  const connection = snapshots[connectionId];
  if (!connection?.enabled) return ignored;
  const entry = readTelegramWebhookObservation(update, connection);
  if (entry === null) return ignored;
  const { observation, eventCandidate } = entry;
  const retainedEntry = observation.kind === 'fullText' ? {
    ...entry,
    observation: {
      ...observation,
      observation: {
        ...observation.observation,
        transport: {
          ...observation.observation.transport,
          durableWebhook: { deliveryId: input.delivery.deliveryId, endpointId: webhookEndpointId },
        },
      },
    },
  } : entry;
  try {
    await services.actions.execute(
      { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest },
      { connectionId, authorityEpoch: connection.authorityEpoch, entry: { ...retainedEntry, eventCandidate: null } }, { signal });
  } catch (error) {
    if (signal.aborted || !isPluginError(error)) throw error;
    return { kind: error.retryable || error.code === 'channels_ingress_stale_authority' ? 'retry' : 'deadLetter', code: error.code };
  }
  // Workflow admission uses the daemon's active webhook claim.
  if (observation.kind === 'fullText' && eventCandidate !== null) {
    const { occurrenceId, occurredAt } = observation.observation;
    const { receivedAtMs, attempt, replay } = input.delivery;
    const admitted = await admitDurablePushPluginEventObservationV1({
      ...eventCandidate,
      occurrenceId,
      occurredAt,
      observationReceivedAt: receivedAtMs,
      observedDelta: attempt === 1 && replay === 0 ? 1 : 0,
    }, context, webhookEndpointId);
    if (admitted.kind === 'unsettled') {
      return { kind: 'retry', code: 'telegram_automation_event_unavailable' };
    }
  }
  return { kind: 'settled', disposition: 'accepted' };
}

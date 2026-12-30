import {
  CONVERSATION_CORE_PLUGIN_ID_V1,
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  ConversationIngressAutomationEventCandidateV1Schema,
  ConversationProviderConnectionReadResultV1Schema,
  ConversationProviderConnectionReconciliationSnapshotV1Schema,
  parseConversationConnectionWebhookSourceInstanceIdV1,
  type ConversationProviderFailureV1,
} from '@happier-dev/channels-protocol/v1';
import { isPluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { admitDurablePushPluginEventObservationV1 } from '@happier-dev/plugin-sdk/events';
import { defineProtocolJsonValue, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import {
  decodePluginWebhookActionRawBody,
  PluginWebhookActionInputSchema,
  PluginWebhookActionResultSchema,
  type PluginWebhookActionResult,
} from '@happier-dev/plugin-sdk/webhooks';
import { materializeExactSlackCredentials, readSlackConnectionConfiguration } from './slackActions.js';
import { createSlackApi } from './slackApi.js';
import { createSlackAutomationEventCandidate, mapSlackMessageCallbackToIngress, readSlackMessageCallback } from './slackObservation.js';
import {
  SLACK_EVENTS_OBSERVE_ACTION_ID,
  SLACK_EVENTS_WEBHOOK_ACTION_ID,
  SLACK_EVENTS_WEBHOOK_ID,
  SLACK_EVENTS_WEBHOOK_VERIFIER,
  SLACK_PLUGIN_ID,
} from './slackPluginConstants.js';

const ignored = { kind: 'settled', disposition: 'ignored' } as const;
export const slackWebhookObservationInput = defineProtocolObject({
  connection: ConversationProviderConnectionReconciliationSnapshotV1Schema,
  payload: defineProtocolJsonValue(),
  providerDeliveryId: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });

const slackWebhookEvent = defineProtocolObject({
  kind: defineProtocolLiteral('event'),
  candidate: ConversationIngressAutomationEventCandidateV1Schema,
  occurrenceId: defineProtocolString({ minLength: 1 }),
  occurredAt: defineProtocolNumber({ integer: true, minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
}, { policy: 'closed' });
type SlackWebhookObservationResult = PluginWebhookActionResult | ReturnType<typeof slackWebhookEvent.parse>;
export const slackWebhookObservationResultJsonSchema = {
  anyOf: [PluginWebhookActionResultSchema.jsonSchema, slackWebhookEvent.jsonSchema],
};

function settleSlackFailure(failure: ConversationProviderFailureV1): PluginWebhookActionResult {
  const code = `slack_webhook_${failure.reason.replace(/[A-Z]/g, character => `_${character.toLowerCase()}`)}`;
  return failure.reason === 'network' || failure.reason === 'rateLimited'
    ? { kind: 'retry', code }
    : { kind: 'deadLetter', code };
}

/** Consumes a delivery already verified and opened by the webhook host. */
export async function receiveSlackWebhook(rawInput: unknown, context: PluginInvocationContext): Promise<PluginWebhookActionResult> {
  const caller = context.caller;
  if (context.surface !== 'plugin' || caller?.kind !== 'host' || caller.domain !== 'ingress' || caller.originSurface !== 'webhook'
    || caller.contribution.id !== SLACK_EVENTS_WEBHOOK_ID || caller.contribution.qualifiedId !== `${SLACK_PLUGIN_ID}/${SLACK_EVENTS_WEBHOOK_ID}`) {
    return { kind: 'deadLetter', code: 'slack_webhook_caller_invalid' };
  }
  const input = PluginWebhookActionInputSchema.parse(rawInput);
  const { webhookContribution, webhookEndpointId, sourceInstanceId } = input.endpoint;
  if (input.verified.verifier !== SLACK_EVENTS_WEBHOOK_VERIFIER || webhookContribution.pluginId !== SLACK_PLUGIN_ID
    || webhookContribution.localId !== SLACK_EVENTS_WEBHOOK_ID || webhookEndpointId === undefined) return ignored;

  const connectionId = parseConversationConnectionWebhookSourceInstanceIdV1(sourceInstanceId);
  if (connectionId === null) return ignored;
  let payload: ReturnType<typeof slackWebhookObservationInput.parse>['payload'];
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decodePluginWebhookActionRawBody(input)));
  } catch {
    return { kind: 'deadLetter', code: 'slack_webhook_payload_invalid' };
  }

  const { signal, services } = context;
  signal.throwIfAborted();
  const snapshots = ConversationProviderConnectionReadResultV1Schema.parse(await services.actions.execute({
    pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead,
  }, { connectionId, webhookEndpointId }, { signal }));
  const connection = snapshots[connectionId];
  if (connection === undefined || !connection.enabled) return ignored;
  const observed = await services.actions.execute({
    pluginId: SLACK_PLUGIN_ID, localId: SLACK_EVENTS_OBSERVE_ACTION_ID,
  }, { connection, payload, providerDeliveryId: input.delivery.providerDeliveryId }, { signal });
  const result = slackWebhookEvent.safeParse(observed);
  if (!result.success) return PluginWebhookActionResultSchema.parse(observed);

  // The host stamps the active claim on this webhook invocation.
  const { candidate, occurrenceId, occurredAt } = result.data;
  const { receivedAtMs, attempt, replay } = input.delivery;
  const admitted = await admitDurablePushPluginEventObservationV1({
    ...candidate, occurrenceId, occurredAt, observationReceivedAt: receivedAtMs,
    observedDelta: attempt === 1 && replay === 0 ? 1 : 0,
  }, context, webhookEndpointId);
  return admitted.kind === 'unsettled'
    ? { kind: 'retry', code: 'slack_automation_event_unavailable' }
    : { kind: 'settled', disposition: 'accepted' };
}

/** The handler's exact Connected Account selection is admitted by the Action host. */
export async function observeSlackWebhook(
  { connection, payload, providerDeliveryId }: ReturnType<typeof slackWebhookObservationInput.parse>,
  context: PluginInvocationContext,
): Promise<SlackWebhookObservationResult> {
  const caller = context.caller;
  if (context.surface !== 'plugin' || caller?.kind !== 'plugin' || caller.pluginId !== SLACK_PLUGIN_ID
    || caller.contribution.qualifiedId !== `${SLACK_PLUGIN_ID}/actions/${SLACK_EVENTS_WEBHOOK_ACTION_ID}`) {
    return { kind: 'deadLetter', code: 'slack_webhook_caller_invalid' };
  }
  const identity = readSlackConnectionConfiguration(connection);
  if ('kind' in identity) return settleSlackFailure(identity);
  const callback = readSlackMessageCallback(payload, identity);
  if (callback === null || callback.eventId !== providerDeliveryId) return ignored;
  if (connection.credentialRef === null) return { kind: 'deadLetter', code: 'slack_webhook_credential_invalid' };
  const { signal, services } = context;
  const credentials = await materializeExactSlackCredentials(context, connection.credentialRef);
  if ('kind' in credentials) return settleSlackFailure(credentials);
  const api = createSlackApi({ credentials, http: services.http, logger: services.logger });
  const channel = await api.getChannel(callback.channelId, { signal });
  signal.throwIfAborted();
  if ('kind' in channel) return settleSlackFailure(channel);
  const observation = mapSlackMessageCallbackToIngress({ callback, identity, channel, transport: 'webhook' });
  if (observation === null) return ignored;

  try {
    await services.actions.execute({
      pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest,
    }, { connectionId: connection.connectionId, authorityEpoch: connection.authorityEpoch, entry: { observation, eventCandidate: null } }, { signal });
  } catch (error) {
    if (signal.aborted || !isPluginError(error)) throw error;
    if (error.code === 'channels_ingress_stale_authority') return { kind: 'retry', code: error.code };
    return error.retryable ? { kind: 'retry', code: error.code } : { kind: 'deadLetter', code: error.code };
  }
  signal.throwIfAborted();
  if (observation.kind === 'fullText') {
    const candidate = createSlackAutomationEventCandidate({
      identity, observation, originalText: typeof callback.event.text === 'string' ? callback.event.text : undefined,
    });
    if (candidate !== null) {
      const { occurrenceId, occurredAt } = observation.observation;
      return { kind: 'event', candidate, occurrenceId, occurredAt };
    }
  }
  return { kind: 'settled', disposition: 'accepted' };
}

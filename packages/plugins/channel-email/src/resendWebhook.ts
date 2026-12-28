import { isPluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
  decodePluginWebhookActionRawBody, PluginWebhookActionInputSchema, type PluginWebhookActionResult,
} from '@happier-dev/plugin-sdk/webhooks';
import {
  CONVERSATION_CORE_PLUGIN_ID_V1,
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1, ConversationProviderConnectionsSnapshotV1Schema,
  parseConversationConnectionWebhookSourceInstanceIdV1, type ConversationProviderFailureV1,
} from '@happier-dev/channels-protocol/v1';

import { fetchMail, inboundEmailContentOptions, parseInboundEmail, readEmailConnectionConfig } from './channelActions.js';
import { EMAIL_CHANNEL_ACTION_IDS, EMAIL_CHANNEL_PLUGIN_ID, EMAIL_RESEND_WEBHOOK_ID } from './constants.js';
import { normalizeEmailAddress } from './email/address.js';
import { emptyParsedEmail } from './email/parse.js';
import { projectEmailObservation } from './email/observation.js';
import { evaluateEmailTrust } from './email/trust.js';
import { readEmailTransport } from './transportInvocation.js';
import { RESEND_RECEIPT_READ_RESULT, SignedResendReceipt } from './transports/resend/client.js';

const RESEND_WEBHOOK_UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });

function providerFailure(failure: ConversationProviderFailureV1): PluginWebhookActionResult {
  const code = `email_resend_${failure.reason.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)}`;
  return { kind: failure.reason === 'network' || failure.reason === 'rateLimited' ? 'retry' : 'deadLetter', code };
}

/** Bridges a provider-verified webhook to the ordinary Channels ingress owner. */
export async function receiveResendEmail(
  rawInput: unknown, context: PluginInvocationContext,
): Promise<PluginWebhookActionResult> {
  context.signal.throwIfAborted();
  const caller = context.caller;
  if (context.surface !== 'plugin' || caller?.kind !== 'host' || caller.domain !== 'ingress'
    || caller.originSurface !== 'webhook'
    || caller.contribution.qualifiedId !== `${EMAIL_CHANNEL_PLUGIN_ID}/${EMAIL_RESEND_WEBHOOK_ID}`) {
    return { kind: 'deadLetter', code: 'email_resend_caller_invalid' };
  }
  const parsed = PluginWebhookActionInputSchema.safeParse(rawInput);
  if (!parsed.success || parsed.data.verified.verifier !== 'inbound_email_webhook_v1'
    || parsed.data.endpoint.webhookContribution.pluginId !== EMAIL_CHANNEL_PLUGIN_ID
    || parsed.data.endpoint.webhookContribution.localId !== EMAIL_RESEND_WEBHOOK_ID) {
    return { kind: 'deadLetter', code: 'email_resend_payload_invalid' };
  }
  const input = parsed.data;
  const { sourceInstanceId, webhookEndpointId } = input.endpoint;
  if (webhookEndpointId === undefined) return { kind: 'deadLetter', code: 'email_resend_payload_invalid' };
  const connectionId = parseConversationConnectionWebhookSourceInstanceIdV1(sourceInstanceId);
  if (connectionId === null) return { kind: 'deadLetter', code: 'email_resend_source_invalid' };
  let receipt: ReturnType<typeof SignedResendReceipt.safeParse>;
  try {
    receipt = SignedResendReceipt.safeParse(JSON.parse(RESEND_WEBHOOK_UTF8_FATAL_DECODER.decode(decodePluginWebhookActionRawBody(input))));
  } catch {
    return { kind: 'deadLetter', code: 'email_resend_payload_invalid' };
  }
  if (!receipt.success) return { kind: 'deadLetter', code: 'email_resend_payload_invalid' };

  const snapshot = ConversationProviderConnectionsSnapshotV1Schema.parse(await context.services.actions.execute(
    { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead },
    { connectionId, webhookEndpointId, includeObservationBindings: true }, { signal: context.signal }));
  const connection = snapshot[connectionId];
  if (!connection?.enabled) return { kind: 'settled', disposition: 'ignored' };
  const config = readEmailConnectionConfig(connection);
  if ('kind' in config) return providerFailure(config);
  if (!config.resendInbound) return { kind: 'settled', disposition: 'ignored' };

  if (connection.credentialRef === null) return providerFailure({ kind: 'notReady', reason: 'credentialInvalid' });
  const { email_id: emailId, message_id: messageId } = receipt.data.data;
  const verified = RESEND_RECEIPT_READ_RESULT.parse(await context.services.actions.execute(
    { pluginId: EMAIL_CHANNEL_PLUGIN_ID, localId: EMAIL_CHANNEL_ACTION_IDS.resendReceiptRead },
    { kind: 'verify', credentialRef: connection.credentialRef, emailId, messageId, recipient: config.resendReceivingAddress ?? config.mailbox },
    { signal: context.signal }));
  if (verified.kind === 'notReady') return providerFailure(verified);
  if (verified.kind !== 'verified') return { kind: 'settled', disposition: 'ignored' };

  const transport = await readEmailTransport(config.transport, context);
  // The receiving mailbox retains the same original that reply and attachment Actions address.
  const raw = await fetchMail(messageId, config, connection, transport, context);
  if (raw.kind !== 'raw') return providerFailure(raw);
  const parsedMail = await parseInboundEmail(Buffer.from(raw.mimeBase64, 'base64'), inboundEmailContentOptions(config, connection.bindings), context);
  if (isPluginError(parsedMail)) return { kind: parsedMail.retryable ? 'retry' : 'deadLetter', code: parsedMail.code };
  if (parsedMail.messageId !== null
    && (parsedMail.messageId !== messageId || parsedMail.from === null || normalizeEmailAddress(parsedMail.from) !== verified.from)) {
    return { kind: 'settled', disposition: 'ignored' };
  }
  // With no Message-ID, mailbox headers cannot be correlated to the verified receipt.
  const mail = parsedMail.messageId === null ? emptyParsedEmail() : parsedMail;
  // Resend attests its own copy. A matching Message-ID does not confer that trust on independently fetched mailbox bytes.
  const trust = evaluateEmailTrust({ ...mail, strategy: config.trustStrategy });
  const { entry, actor, endpointId } = projectEmailObservation({
    mail, mailbox: config.mailbox, trust, receivedAtMs: input.delivery.receivedAtMs,
    fallbackMessageId: messageId, transport: { kind: 'webhook', providerDeliveryId: input.delivery.providerDeliveryId },
  });
  const candidate = mail.from === null ? null : normalizeEmailAddress(mail.from);
  try {
    await context.services.actions.execute(
      { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest },
      { connectionId, authorityEpoch: connection.authorityEpoch, entry }, { signal: context.signal });
    if (candidate !== null && actor.kind === 'unknown' && !actor.isIntegrationSelf && trust.markersMissing) {
      await context.services.actions.execute(
        { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.transportFactReport },
        {
          connectionId,
          authorityEpoch: connection.authorityEpoch,
          senderEligibility: {
            endpoint: { kind: 'thread', audience: 'direct', id: endpointId, parentId: config.mailbox },
            principalId: candidate,
          },
          fact: {
            kind: 'providerReadiness',
            status: 'attention',
            code: 'providerPermissionMissing',
            diagnostic: 'Inbound mail lacks the authentication markers required by this connection’s trust strategy.',
          },
        },
        { signal: context.signal },
      );
    }
  } catch (error) {
    if (context.signal.aborted || !isPluginError(error)) throw error;
    return { kind: error.retryable || error.code === 'channels_ingress_stale_authority' ? 'retry' : 'deadLetter', code: error.code };
  }
  context.signal.throwIfAborted();
  return { kind: 'settled', disposition: 'accepted' };
}

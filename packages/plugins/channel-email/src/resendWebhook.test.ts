import {
  CONVERSATION_CORE_PLUGIN_ID_V1,
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  conversationConnectionWebhookSourceInstanceIdV1,
} from '@happier-dev/channels-protocol/v1';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';

import { EMAIL_CHANNEL_ACTION_IDS, EMAIL_CHANNEL_PLUGIN_ID, EMAIL_RESEND_WEBHOOK_ID } from './constants.js';
import { EMAIL_TRANSPORT_POINT_REF } from './plugin.js';
import { receiveResendEmail } from './resendWebhook.js';
import { IMAP_SMTP_CONNECTED_ACCOUNT_ID } from './transports/imapSmtp/connectedAccount.js';

const CONNECTION_ID = 'conn-email-1';
const WEBHOOK_ENDPOINT_ID = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
const MESSAGE_ID = '<msg-1@example.test>';
const EMAIL_ID = '11111111-2222-3333-4444-555555555555';
const CREDENTIAL_REF = {
  accountId: 'cred-1',
  service: { pluginId: EMAIL_CHANNEL_PLUGIN_ID, localId: IMAP_SMTP_CONNECTED_ACCOUNT_ID },
};

function makeWebhookInput() {
  const body = Buffer.from(JSON.stringify({
    type: 'email.received',
    data: { email_id: EMAIL_ID, message_id: MESSAGE_ID },
  }), 'utf8');
  return {
    v: 1,
    endpoint: {
      webhookContribution: { pluginId: EMAIL_CHANNEL_PLUGIN_ID, localId: EMAIL_RESEND_WEBHOOK_ID },
      sourceInstanceId: conversationConnectionWebhookSourceInstanceIdV1(CONNECTION_ID),
      webhookEndpointId: WEBHOOK_ENDPOINT_ID,
    },
    delivery: {
      deliveryId: 'delivery-resend-1',
      attempt: 1,
      replay: 0,
      receivedAtMs: 1_700_000_000_000,
      providerDeliveryId: EMAIL_ID,
    },
    request: {
      contentType: 'application/json',
      headers: [],
      rawBodyBytes: body.byteLength,
      rawBodyBase64: body.toString('base64'),
    },
    verified: { verifier: 'inbound_email_webhook_v1' },
  };
}

function makeRawMime(options: Readonly<{ authenticated: boolean }>): string {
  const headers = [
    ...(options.authenticated
      ? ['Authentication-Results: mx.example.test; dmarc=pass header.from=sender.test']
      : []),
    'From: Alice <alice@sender.test>',
    'To: mailbox@example.test',
    'Subject: Hello',
    `Message-ID: ${MESSAGE_ID}`,
    'Date: Tue, 14 Nov 2023 22:13:20 +0000',
    'Content-Type: text/plain; charset=utf-8',
  ];
  return Buffer.from(`${headers.join('\r\n')}\r\n\r\nHello from Resend.\r\n`, 'utf8').toString('base64');
}

function makeContext(options: Readonly<{
  authenticated: boolean;
  onObservationIngest?: (input: unknown) => Promise<unknown>;
  onTransportFactReport?: (input: unknown) => Promise<unknown>;
}>) {
  const observedIngests: unknown[] = [];
  const reportedFacts: unknown[] = [];
  const execute = vi.fn(async (ref: { pluginId: string; localId: string }, input: unknown) => {
    if (ref.pluginId === CONVERSATION_CORE_PLUGIN_ID_V1
      && ref.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead) {
      return {
        [CONNECTION_ID]: {
          v: 1,
          connectionId: CONNECTION_ID,
          providerConnectionKey: 'email:mailbox@example.test',
          providerConfigVersion: 1,
          providerConfig: {
            mailbox: 'mailbox@example.test',
            trustStrategy: { kind: 'authenticationResults', authservId: 'mx.example.test' },
            resendInbound: true,
            transport: { pluginId: EMAIL_CHANNEL_PLUGIN_ID, contributionId: 'imap-smtp' },
            transportConfig: {},
          },
          credentialRef: CREDENTIAL_REF,
          authorityEpoch: 7,
          requiresFullSharedMessageContent: false,
          enabled: true,
          deletionState: 'none',
        },
      };
    }
    if (ref.pluginId === EMAIL_CHANNEL_PLUGIN_ID && ref.localId === EMAIL_CHANNEL_ACTION_IDS.resendReceiptRead) {
      return { kind: 'verified', from: 'alice@sender.test' };
    }
    if (ref.pluginId === CONVERSATION_CORE_PLUGIN_ID_V1
      && ref.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest) {
      observedIngests.push(input);
      if (options.onObservationIngest) return await options.onObservationIngest(input);
      return { kind: 'accepted' };
    }
    if (ref.pluginId === CONVERSATION_CORE_PLUGIN_ID_V1
      && ref.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.transportFactReport) {
      reportedFacts.push(input);
      if (options.onTransportFactReport) return await options.onTransportFactReport(input);
      return { kind: 'recorded' };
    }
    throw new Error(`Unexpected action: ${ref.pluginId}/${ref.localId}`);
  });

  const executeAdmittedTargetedOperationWithExecutionOrigin = vi.fn(async () => ({
    result: { kind: 'raw', mimeBase64: makeRawMime({ authenticated: options.authenticated }), receivedAtMs: 1_700_000_000_000 },
  }));

  const context = {
    plugin: { id: EMAIL_CHANNEL_PLUGIN_ID, version: '0.0.0' },
    contribution: { id: EMAIL_RESEND_WEBHOOK_ID, qualifiedId: `${EMAIL_CHANNEL_PLUGIN_ID}/${EMAIL_RESEND_WEBHOOK_ID}` },
    surface: 'plugin',
    invokedAtMs: 1_700_000_000_000,
    signal: new AbortController().signal,
    caller: {
      kind: 'host',
      domain: 'ingress',
      originSurface: 'webhook',
      contribution: { qualifiedId: `${EMAIL_CHANNEL_PLUGIN_ID}/${EMAIL_RESEND_WEBHOOK_ID}` },
    },
    services: {
      actions: { execute, executeAdmittedTargetedOperationWithExecutionOrigin },
      targetedContributions: {
        observeForSelf: () => ({
          dispose() {},
          readCurrent: async () => ({
            contributions: [{
              protocol: EMAIL_TRANSPORT_POINT_REF.protocol,
              contributor: { pluginId: EMAIL_CHANNEL_PLUGIN_ID, contributionId: 'imap-smtp' },
              operations: { fetchRaw: { id: 'fetchRaw' } },
            }],
          }),
        }),
      },
    },
  } as unknown as PluginInvocationContext;

  return { context, execute, observedIngests, reportedFacts };
}

describe('receiveResendEmail', () => {
  it('maps PluginError from observationIngest to retry/deadLetter instead of throwing', async () => {
    const stale = makeContext({
      authenticated: true,
      onObservationIngest: async () => {
        throw new PluginError({
          code: 'channels_ingress_stale_authority',
          message: 'Authority epoch is stale.',
          retryable: false,
        });
      },
    });
    await expect(receiveResendEmail(makeWebhookInput(), stale.context)).resolves.toEqual({
      kind: 'retry',
      code: 'channels_ingress_stale_authority',
    });

    const transient = makeContext({
      authenticated: true,
      onObservationIngest: async () => {
        throw new PluginError({
          code: 'channels_storage_unavailable',
          message: 'Temporary storage error.',
          retryable: true,
        });
      },
    });
    await expect(receiveResendEmail(makeWebhookInput(), transient.context)).resolves.toEqual({
      kind: 'retry',
      code: 'channels_storage_unavailable',
    });

    const permanent = makeContext({
      authenticated: true,
      onObservationIngest: async () => {
        throw new PluginError({
          code: 'channels_ingress_invalid_entry',
          message: 'Rejected entry.',
          retryable: false,
        });
      },
    });
    await expect(receiveResendEmail(makeWebhookInput(), permanent.context)).resolves.toEqual({
      kind: 'deadLetter',
      code: 'channels_ingress_invalid_entry',
    });
  });

  it('ingests untrusted missing-marker mail as unknown sender and reports trust diagnostics', async () => {
    const missingMarkers = makeContext({ authenticated: false });
    await expect(receiveResendEmail(makeWebhookInput(), missingMarkers.context)).resolves.toEqual({
      kind: 'settled',
      disposition: 'accepted',
    });

    expect(missingMarkers.observedIngests).toHaveLength(1);
    expect(missingMarkers.observedIngests[0]).toMatchObject({
      connectionId: CONNECTION_ID,
      authorityEpoch: 7,
      entry: {
        observation: {
          kind: 'fullText',
          observation: {
            actor: { principalId: null, kind: 'unknown', isIntegrationSelf: false },
          },
        },
      },
    });

    expect(missingMarkers.reportedFacts).toHaveLength(1);
    expect(missingMarkers.reportedFacts[0]).toMatchObject({
      connectionId: CONNECTION_ID,
      authorityEpoch: 7,
      senderEligibility: {
        endpoint: { kind: 'thread', audience: 'direct', id: MESSAGE_ID, parentId: 'mailbox@example.test' },
        principalId: 'alice@sender.test',
      },
      fact: {
        kind: 'providerReadiness',
        status: 'attention',
        code: 'providerPermissionMissing',
      },
    });
  });
});

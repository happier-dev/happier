import { describe, expect, it, vi } from 'vitest';
import type { JsonValue, PluginInvocationContext, PluginServices } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import {
  CONVERSATION_CORE_PLUGIN_ID_V1,
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  ConversationProviderConnectionReadInputV1Schema,
  ConversationProviderObservationIngestInputV1Schema,
  conversationConnectionWebhookSourceInstanceIdV1,
} from '@happier-dev/channels-protocol/v1';
import { CHANNEL_STATE_COLLECTION } from '../../channels/src/collections.js';
import { ingestConversationProviderObservationForInvocation } from '../../channels/src/ingress.js';
import { readConversationProviderConnectionForInvocation } from '../../channels/src/reconciliation.js';
import { createCurrentConversationConnectionFixture } from '../../channels/src/testkit/currentConnectionFixture.js';
import { MemoryCollection } from '../../channels/src/testkit/memoryCollection.js';
import { channelsProviderDescriptorFixture } from '../../channels/src/testkit/operationOnlyTargetedContributionsFixture.js';
import { EMAIL_CHANNEL_ACTION_IDS, EMAIL_CHANNEL_PLUGIN_ID, EMAIL_RESEND_WEBHOOK_ID } from './constants.js';
import { EMAIL_TRANSPORT_POINT_REF, emailPlugin } from './plugin.js';
import { receiveResendEmail } from './resendWebhook.js';
import { IMAP_SMTP_CONNECTED_ACCOUNT_ID } from './transports/imapSmtp/connectedAccount.js';
import { connection, config, createEmailTransportFixture, incoming, mailbox, thread } from '../testkit/emailTransportFixture.js';

const contributionId = 'resend-inbound';
const actionId = 'channel/receive-resend-v1';
const readActionId = 'channel/read-resend-receipt-v1';
const emailId = '56761188-7520-42d8-8898-ff6fc54ce618';
const messageId = '<incoming@example.com>';
const credentialRef = { service: { pluginId: emailPlugin.manifest.id, localId: 'email-imap-smtp' }, accountId: mailbox };
const resendAddress = 'always-on@account.resend.app';
const otherAddress = 'another@example.com';

function payload(sourceMessageId = messageId) {
  const body = new TextEncoder().encode(JSON.stringify({
    type: 'email.received', data: { email_id: emailId, message_id: sourceMessageId },
  }));
  return {
    v: 1,
    endpoint: {
      webhookContribution: { pluginId: emailPlugin.manifest.id, localId: contributionId },
      sourceInstanceId: conversationConnectionWebhookSourceInstanceIdV1(connection.connectionId),
      webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
    },
    delivery: { deliveryId: 'delivery-1', attempt: 1, replay: 0, receivedAtMs: 1_798_000_000_000, providerDeliveryId: 'signed-message-id-digest' },
    request: { contentType: 'application/json', headers: [], rawBodyBytes: body.byteLength, rawBodyBase64: encodeBase64(body, 'base64') },
    verified: { verifier: 'inbound_email_webhook_v1' },
  };
}

describe('Resend inbound webhook', () => {
  it('offers the registered durable webhook when Resend is selected and keeps IMAP as the default', async () => {
    const fixture = await createEmailTransportFixture();
    try {
      await expect(fixture.invoke(EMAIL_CHANNEL_ACTION_IDS.setup, {
        ...config, credentialRef, resendInbound: true, resendReceivingAddress: resendAddress,
      })).resolves.toMatchObject({
        supportedTransports: ['durablePush'], recommendedTransport: 'durablePush',
        webhookContributionRef: { pluginId: emailPlugin.manifest.id, localId: contributionId },
        providerConfig: { resendInbound: true, resendReceivingAddress: resendAddress },
      });
      await expect(fixture.invoke(EMAIL_CHANNEL_ACTION_IDS.setup, { ...config, credentialRef })).resolves.toMatchObject({
        supportedTransports: ['checkpointedPull'], recommendedTransport: 'checkpointedPull',
      });
    } finally { await fixture.dispose(); }
  });

  it.each(['', '  '])('uses the mailbox for a cleared Resend address (%j)', async resendReceivingAddress => {
    const fixture = await createEmailTransportFixture();
    try {
      const setup = { ...config, credentialRef, resendInbound: true };
      const omittedAddress = await fixture.invoke(EMAIL_CHANNEL_ACTION_IDS.setup, setup);
      expect(omittedAddress).toMatchObject({ recommendedTransport: 'durablePush' });
      await expect(fixture.invoke(EMAIL_CHANNEL_ACTION_IDS.setup, { ...setup, resendReceivingAddress }))
        .resolves.toEqual(omittedAddress);
    } finally { await fixture.dispose(); }
  });

  it('rejects a malformed nonblank Resend receiving address', async () => {
    const fixture = await createEmailTransportFixture();
    try {
      await expect(fixture.invoke(EMAIL_CHANNEL_ACTION_IDS.setup, {
        ...config, credentialRef, resendInbound: true, resendReceivingAddress: 'not an address',
      })).rejects.toMatchObject({ code: 'email_configuration_invalid' });
    } finally { await fixture.dispose(); }
  });

  it.each([
    { to: mailbox, dmarc: 'pass', currentEndpoint: true, acknowledged: true, admitted: true },
    { to: mailbox, dmarc: 'pass', currentEndpoint: true, acknowledged: true, admitted: true, birthMessage: true },
    { to: mailbox, dmarc: 'pass', currentEndpoint: true, acknowledged: true, admitted: false, unsupported: 'longId' },
    { to: mailbox, dmarc: 'pass', currentEndpoint: true, acknowledged: true, admitted: false, unsupported: 'unreadable' },
    { to: resendAddress, receivedFor: otherAddress, recipient: resendAddress, dmarc: 'pass', currentEndpoint: true, acknowledged: true, admitted: true },
    { to: mailbox, receivedFor: resendAddress.toUpperCase(), recipient: resendAddress, dmarc: 'pass', currentEndpoint: true, acknowledged: true, admitted: true },
    { to: mailbox, receivedFor: resendAddress, recipient: resendAddress, dmarc: 'fail', currentEndpoint: true, acknowledged: false, admitted: false },
    { to: mailbox, dmarc: null, currentEndpoint: true, acknowledged: false, admitted: false },
    { to: mailbox, dmarc: 'pass', mismatchedReceipt: true, currentEndpoint: true, acknowledged: false, admitted: false },
    { to: mailbox, receivedFor: resendAddress, recipient: resendAddress, dmarc: 'pass', trustedMailbox: false, currentEndpoint: true, acknowledged: true, admitted: false },
    { to: mailbox, receivedFor: otherAddress, recipient: resendAddress, dmarc: 'pass', currentEndpoint: true, acknowledged: false, admitted: false },
    { to: mailbox, dmarc: 'pass', currentEndpoint: false, acknowledged: false, admitted: false },
  ])('settles transport and Channels admission separately ($to, $receivedFor, $dmarc, $currentEndpoint, mismatchedReceipt=$mismatchedReceipt, birth=$birthMessage, unsupported=$unsupported)', async ({ to, receivedFor, recipient, dmarc, mismatchedReceipt = false, trustedMailbox = true, currentEndpoint, acknowledged, admitted, birthMessage = false, unsupported }) => {
    const kit = await createPluginTestkit({ manifest: emailPlugin.manifest, module: emailPlugin });
    try {
      const sourceMessageId = unsupported === 'longId' ? `<${'a'.repeat(501)}@example.com>` : messageId;
      const requestPayload = payload(sourceMessageId);
      const state = new MemoryCollection<Record<string, JsonValue>>();
      const providerConfig = { ...config, resendInbound: true, ...(recipient === undefined ? {} : { resendReceivingAddress: recipient }) };
      const materializationRef = { pluginId: emailPlugin.manifest.id, machineId: 'fixture-machine', materializationId: 'fixture-email' };
      const transportOrigin = { serverIdentityId: 'srv_plugin_testkit', materializationRef };
      await state.put(createCurrentConversationConnectionFixture({ connectionId: connection.connectionId, authority: {
        providerPluginId: emailPlugin.manifest.id, providerContributionSelection: { contributionId: 'email-provider' },
        providerSetupInput: { ...providerConfig, credentialRef }, credentialRef, providerConfig,
        providerConnectionKey: connection.providerConnectionKey, routingIdentityKey: 'e'.repeat(43),
        transportOrigin, integrationPrincipal: { id: mailbox }, authorityEpoch: 1,
      }, transport: {
        kind: 'durablePush', webhookContributionRef: requestPayload.endpoint.webhookContribution,
        webhookSourceInstanceId: requestPayload.endpoint.sourceInstanceId,
        webhookEndpointId: currentEndpoint ? requestPayload.endpoint.webhookEndpointId : 'wh_ep_EAECAwQFBgcICQoLDA0ODw',
      } }), { expectedRevision: 'absent' });
      await state.put({ id: 'fixture-binding', 'record-kind': 'binding', 'binding-id': 'fixture-binding', 'connection-id': connection.connectionId,
        v: 1, 'created-at': 1, 'updated-at': 1, payload: { endpoint: thread,
          target: { kind: 'session', sessionId: 'fixture-session', policy: { deliveryMode: 'repliesOnly', permissionCeiling: 'read-only',
            approvals: { kind: 'off' }, newSession: { kind: 'off' } },
          }, allowedPrincipalIds: ['alice@example.com'], allowBotSenders: false, inputMode: 'allAllowedMessages',
          inboundDebounceMs: trustedMailbox ? 750 : 0,
          linkPreviewPolicy: 'suppress', senderFeedback: 'off', authorityEpoch: 1, enabled: true, deletionState: 'none',
          ...(birthMessage ? { inboundBirthMessageId: messageId } : {}),
        } }, { expectedRevision: 'absent' });
      const channelsContext = {
        signal: new AbortController().signal, surface: 'plugin',
        caller: { kind: 'plugin', pluginId: emailPlugin.manifest.id,
          contribution: { id: actionId, qualifiedId: `${emailPlugin.manifest.id}/${actionId}` },
          occurrenceId: 'fixture-email-occurrence', sourceCustody: { kind: 'development', registeredRootId: 'fixture-email-root' },
          executionOrigin: transportOrigin, materialization: materializationRef,
        }, services: {
          storage: { account: { collection(definition: { id: string }) {
            expect(definition.id).toBe(CHANNEL_STATE_COLLECTION.id);
            return state;
          } } },
          targetedContributions: channelsProviderDescriptorFixture(emailPlugin.manifest),
          notifications: { send: async () => ({ status: 'sent' }) },
        },
      } as unknown as PluginInvocationContext;
      const receive = kit.registration('actions', actionId);
      expect(receive).toBeTypeOf('function');
      if (!receive) throw new Error('Missing registered email ingress.');
      const captured: unknown[] = [];
      const readReceipt = kit.registration('actions', readActionId);
      expect(emailPlugin.manifest.contributes.actions).toContainEqual(expect.objectContaining({ id: readActionId,
        connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'email-mailbox' }],
      }));
      const execute = vi.fn(async (ref: { localId: string }, input: JsonValue) => {
        switch (ref.localId) {
          case CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead:
            return await readConversationProviderConnectionForInvocation(ConversationProviderConnectionReadInputV1Schema.parse(input), channelsContext);
          case CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest:
            captured.push(input);
            await ingestConversationProviderObservationForInvocation(ConversationProviderObservationIngestInputV1Schema.parse(input), channelsContext);
            return null;
          case readActionId:
            expect(input).toMatchObject({ credentialRef });
            if (!readReceipt) throw new Error('Missing declared Resend credential operation.');
            return await readReceipt(input, { ...context, caller: { kind: 'plugin', pluginId: emailPlugin.manifest.id } } as unknown as PluginInvocationContext);
          default: throw new Error(`Unexpected host Action: ${ref.localId}`);
        }
      });
      const request = vi.fn(async () => ({
        status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
          object: 'email', id: mismatchedReceipt ? '99999999-2222-3333-4444-555555555555' : emailId,
          from: 'alice@example.com', to: [to], message_id: sourceMessageId,
          ...(receivedFor === undefined ? {} : { received_for: [receivedFor] }),
          authentication: dmarc === null ? null : { dmarc }, headers: { 'authentication-results': 'forged; dmarc=pass' },
        })),
      }));
      const materialize = vi.fn(async (..._args: unknown[]) => ({ kind: 'environment', env: { HAPPIER_EMAIL_RESEND_API_KEY: 're_test' } }));
      const original = incoming.toString('utf8').replace(messageId, sourceMessageId);
      const raw = unsupported === 'unreadable' ? Buffer.from(`X-Oversized: ${'A'.repeat(1024 * 1024)}\r\n\r\nbody`)
        : Buffer.from(trustedMailbox ? original : original.replace('dmarc=pass', 'dmarc=fail'));
      const fetchRaw = vi.fn(async () => ({
        result: { kind: 'raw', mimeBase64: raw.toString('base64'), receivedAtMs: 1_797_000_000_000 },
      }));
      const catalog = {
        contributor: config.transport, protocol: emailPlugin.contributionPoints.transports.protocol,
        operations: { fetchRaw: {} },
      };
      const context = {
        signal: new AbortController().signal, surface: 'plugin',
        caller: { kind: 'host', domain: 'ingress', originSurface: 'webhook',
          contribution: { id: contributionId, qualifiedId: `${emailPlugin.manifest.id}/${contributionId}` } },
        // Host Actions, credential custody, and the provider HTTP request are service boundaries.
        services: {
          actions: { execute, executeAdmittedTargetedOperationWithExecutionOrigin: fetchRaw },
          connectedAccounts: { materialize }, http: { request },
          targetedContributions: {
            observeForSelf() { return { readCurrent: async () => ({ contributions: [catalog] }), dispose() {} }; },
          },
        } as unknown as PluginServices,
      } as PluginInvocationContext;
      const result = await receive(requestPayload, context);
      if (mismatchedReceipt) {
        expect(result).toEqual({ kind: 'deadLetter', code: 'email_resend_invalid_configuration' });
      } else {
        expect(result).toEqual({ kind: 'settled', disposition: acknowledged ? 'accepted' : 'ignored' });
      }
      expect(request).toHaveBeenCalledTimes(currentEndpoint ? 1 : 0);
      const obligations = [...state.rows.values()].filter(row => row.value['record-kind'] === 'ingress-obligation');
      if (currentEndpoint) expect(request).toHaveBeenCalledWith(expect.objectContaining({
        url: `https://api.resend.com/emails/receiving/${emailId}?html_format=cid`,
        headers: { Authorization: 'Bearer re_test' },
      }), expect.anything());
      if (currentEndpoint) expect(materialize).toHaveBeenCalledWith('email-mailbox', expect.anything(),
        expect.objectContaining({ expectedAccount: credentialRef }));
      expect(fetchRaw).toHaveBeenCalledTimes(acknowledged ? 1 : 0);
      if (unsupported !== undefined) {
        expect(captured).toMatchObject([{ entry: { observation: {
          kind: 'routableNonAdmission', reason: 'unsupportedContent',
          shell: unsupported === 'longId' ? { endpoint: thread } : { actor: { principalId: null } },
        } } }]);
        if (unsupported === 'longId') {
          expect(obligations.map(row => row.value)).toMatchObject([{
            'binding-id': 'fixture-binding', terminal: true,
            payload: { nonAdmission: { reason: 'unsupportedContent' } },
          }]);
        } else {
          expect(obligations).toEqual([]);
        }
        return;
      }
      if (acknowledged) {
        expect(captured).toEqual([expect.objectContaining({ connectionId: connection.connectionId, authorityEpoch: 1,
          entry: { eventCandidate: null, observation: { kind: 'fullText', observation: expect.objectContaining({
            occurredAt: requestPayload.delivery.receivedAtMs, transport: { kind: 'webhook', providerDeliveryId: 'signed-message-id-digest' },
            actor: admitted
              ? { kind: 'human', principalId: 'alice@example.com', isIntegrationSelf: false, label: 'Alice (alice@example.com)' }
              : { kind: 'unknown', principalId: null, isIntegrationSelf: false },
            message: expect.objectContaining({
              id: messageId,
              text: birthMessage ? expect.stringContaining('HISTORY') : 'ANSWER',
            }),
          }) } },
        })]);
      } else {
        expect(captured).toEqual([]);
      }
      if (admitted) {
        expect(obligations).toHaveLength(1);
        expect(obligations[0]?.value).toMatchObject({ 'binding-id': 'fixture-binding', payload: { lifecycle: { phase: 'debounceDue' } } });
      } else if (acknowledged) {
        expect(obligations).toHaveLength(1);
        expect(obligations[0]?.value).toMatchObject({
          'binding-id': 'fixture-binding', terminal: true,
          payload: { lifecycle: { phase: 'terminal' }, nonAdmission: { reason: 'actorUnattributable' } },
        });
      } else {
        expect(obligations).toEqual([]);
      }
    } finally { await kit.dispose(); }
  });
});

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

describe('Resend ingress diagnostics and retry', () => {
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

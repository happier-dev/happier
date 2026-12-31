import { simpleParser } from 'mailparser';
import { expect, it, vi } from 'vitest';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import type { SessionSendRequest, SessionSummary } from '@happier-dev/plugin-sdk/sessions';

import { emailPlugin } from '../../channel-email/src/plugin.js';
import { config, createEmailTransportFixture, mailbox } from '../../channel-email/testkit/emailTransportFixture.js';
import { withChannelStateSessionIdentity } from './collectionMigrations.js';
import { boundSessionIngressFixture, createChannelsJourneyFixture } from './testkit/channelsJourney.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';

it('answers the email that started a pending turn, including choices, without mailing App turns', async () => {
  const email = await createEmailTransportFixture();
  const sessionId = 'approval-session';
  const bindingId = 'approval-binding';
  const connectionId = 'approval-connection';
  const sender = 'alice@example.com';
  const placement = { serverIdentityId: 'srv_plugin_testkit', materializationRef: email.materializationRef };
  const connection = createCurrentConversationConnectionFixture({ connectionId, authority: {
    providerPluginId: emailPlugin.manifest.id, providerContributionSelection: { contributionId: 'email-provider' },
    providerSetupInput: { ...config, credentialRef: null }, credentialRef: null, transportOrigin: placement,
    providerConnectionKey: `email:${mailbox}`, providerConfig: config, integrationPrincipal: { id: mailbox },
    routingIdentityKey: 'r'.repeat(43), authorityEpoch: 1,
  } });
  const target = { kind: 'session', sessionId, policy: { deliveryMode: 'repliesOnly', permissionCeiling: 'default',
    approvals: { kind: 'enabled', maximumScope: 'request' }, newSession: { kind: 'off' } } } as const;
  const binding = withChannelStateSessionIdentity({ id: bindingId, v: 1, 'record-kind': 'binding',
    'binding-id': bindingId, 'connection-id': connectionId, 'created-at': 1, 'updated-at': 1,
    payload: { target, endpoint: { kind: 'direct', audience: 'direct', id: mailbox }, authorityEpoch: 1,
      enabled: true, deletionState: 'none', allowedPrincipalIds: [sender], allowBotSenders: false,
      inputMode: 'allAllowedMessages', inboundDebounceMs: 0, linkPreviewPolicy: 'suppress', senderFeedback: 'off' },
  }, target);
  const summary = { id: sessionId, machineId: email.materializationRef.machineId, state: 'idle',
    runtimeAvailability: { status: 'available' }, storagePolicy: 'optional', encryptionMode: 'plain',
    updatedAtMs: 1 } satisfies SessionSummary;
  const admitted: string[] = [];
  const sessions = { async get(id: string) {
    if (id !== sessionId) return null;
    return { async summary() { return summary; }, async send(request: SessionSendRequest) {
      if (request.kind !== 'userText') throw new Error('Expected email text');
      admitted.push(request.text);
      return { status: 'accepted', localId: `input-${admitted.length}` };
    } };
  } } as unknown as PluginServices['sessions'];
  sessions.forChannelIngress = boundSessionIngressFixture(sessions.get);
  const pending = [
    { kind: 'permission', turnId: 'mail-turn', startingInputId: 'input-1', requestId: 'approval-1', createdAtMs: 1,
      allowedScopes: ['request'], agentRequestSummary: { kind: 'permission', toolLabel: 'Edit', title: 'Edit file', detail: 'Allow the proposed edit?' } },
    { kind: 'user_action', turnId: 'mail-turn', startingInputId: 'input-1', requestId: 'choice-1', createdAtMs: 2,
      agentRequestSummary: { kind: 'user_action', questions: [
        { question: 'Which branch?', selection: 'single', required: true, allowCustom: false, choices: ['main', 'release'] },
      ] } },
    { kind: 'permission', turnId: 'app-turn', requestId: 'app-approval', createdAtMs: 3,
      allowedScopes: ['request'], agentRequestSummary: { kind: 'permission', toolLabel: 'Edit', title: 'App only', detail: 'App initiated' } },
  ];
  const actions = { async execute(action: string) {
    if (action === 'session.permission.remote.pending.list') return { requests: pending, nextCursor: null, truncated: false };
    if (action === 'session.transcript.get') return { ok: true, projection: 'externalShareableV1', sessionId,
      items: [], scannedThroughSeq: 0, nextCursor: '0', hasMore: false };
    throw new Error(`Unexpected host Action ${action}`);
  } } as unknown as PluginServices['actions'];
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(email.receivedAtMs);
  email.setInvocationTime(email.receivedAtMs);
  const journey = await createChannelsJourneyFixture({ provider: email.email, providerManifest: emailPlugin.manifest,
    connection, binding, sessions, actions, resolveCurrentProviderExecutionOrigin: () => placement });
  async function receive(id: string, text: string) {
    const messageId = `<${id}@example.com>`;
    const mime = Buffer.from([`From: ${sender}`, `To: ${mailbox}`, `Message-ID: ${messageId}`,
      `References: <thread-${id}@example.com>`, 'Reply-To: other@example.com', 'Cc: copied@example.com',
      'Authentication-Results: mx.example.com; dmarc=pass header.from=example.com',
      'Subject: Work request', 'Content-Type: text/plain; charset=utf-8', '', text].join('\r\n'));
    email.setMessages([[id, mime]]);
    email.addMessage(messageId, mime);
    await journey.poll();
  }
  try {
    email.setMessages([]);
    await journey.poll();
    await receive('original', 'Start the turn');
    await receive('newer', 'Different thread');
    expect(admitted).toEqual(['Start the turn', 'Different thread']);

    await journey.outward();
    await journey.outward();
    const replies = await Promise.all(email.submissions.map(async submission => ({
      envelope: submission.envelope,
      mime: await simpleParser(Buffer.from(submission.mimeBase64, 'base64')),
    })));
    expect(replies).toHaveLength(2);
    for (const { envelope, mime } of replies) {
      expect(envelope.to).toEqual([sender]);
      expect(mime.inReplyTo).toBe('<original@example.com>');
    }
    const bodies = replies.map(({ mime }) => mime.text);
    expect(bodies).toEqual(expect.arrayContaining([
      expect.stringContaining('/allow approval-1'),
      expect.stringContaining('/answer choice-1'),
    ]));
  } finally {
    await journey.dispose();
    await email.dispose();
    vi.useRealTimers();
  }
});

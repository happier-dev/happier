import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { ActionsService, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';
import { MemoryCollection } from './testkit/memoryCollection.js';
import { withChannelStateSessionIdentity } from './collectionMigrations.js';
import {
  createConversationDiscussionProjectionFrontierRow,
  projectConversationDiscussionPage,
} from './discussionProjection.js';

type DiscussionMessage = PluginActionResultById['discussion.read']['messages'][number];

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeMessage(
  id: string,
  seq: number,
  text: string,
  options: Readonly<{ localId?: string; replyTo?: string }> = {},
): DiscussionMessage {
  return {
    id,
    discussionId: 'discussion-1',
    seq,
    localId: options.localId ?? null,
    authorAccountId: 'human-1',
    accountActor: null,
    producerV1: null,
    mentionedAccountIds: [],
    createdAt: seq,
    messageRef: { kind: 'discussion', discussion: { serverId: 'srv_test', discussionId: 'discussion-1' }, messageId: id },
    content: { v: 1, parts: [{ t: 'text', text }] },
    ...(options.replyTo === undefined ? {} : { replyTarget: { kind: 'message', messageId: options.replyTo } }),
  };
}

async function seedFixture() {
  const state = new MemoryCollection<Record<string, JsonValue>>();
  const connection = createCurrentConversationConnectionFixture({
    connectionId: 'connection-1',
    authority: {
      providerPluginId: 'example.channel.provider',
      providerContributionSelection: { contributionId: 'example' },
      providerSetupInput: {},
      credentialRef: null,
      transportOrigin: { serverIdentityId: 'srv_test', machineId: 'machine-1' },
      providerConnectionKey: 'example:conn-1',
      providerConfig: {},
      routingIdentityKey: 'f'.repeat(43),
      integrationPrincipal: { id: 'bot-1', label: 'Bot' },
      authorityEpoch: 1,
    },
  });
  await state.put(connection, { expectedRevision: 'absent' });
  const target = { kind: 'discussion' as const, discussionId: 'discussion-1', policy: { deliveryMode: 'repliesOnly' as const } };
  const bindingRow = await state.put(withChannelStateSessionIdentity({
    id: 'binding-1',
    'record-kind': 'binding',
    v: 1,
    'connection-id': 'connection-1',
    'binding-id': 'binding-1',
    'created-at': 1,
    'updated-at': 1,
    payload: {
      endpoint: { kind: 'direct', audience: 'direct', id: 'ext-1', label: 'General' },
      target,
      allowedPrincipalIds: ['person'],
      allowBotSenders: false,
      inputMode: 'allAllowedMessages',
      inboundDebounceMs: 0,
      linkPreviewPolicy: 'suppress',
      senderFeedback: 'off',
      authorityEpoch: 1,
      enabled: true,
      deletionState: 'none',
    },
  }, target), { expectedRevision: 'absent' });

  await state.put(createConversationDiscussionProjectionFrontierRow({
    bindingId: 'binding-1',
    targetDiscussionId: 'discussion-1',
    lastScannedSeq: 2,
    now: 1,
  }), { expectedRevision: 'absent' });

  const obligation1 = 'a'.repeat(43);
  const obligation2 = 'b'.repeat(43);
  for (const [obligationId, extMsgId] of [[obligation1, 'ext-msg-1'], [obligation2, 'ext-msg-2']] as const) {
    await state.put({
      id: obligationId,
      'record-kind': 'ingress-obligation',
      v: 1,
      'created-at': 0,
      'updated-at': 0,
      attention: false,
      'connection-id': 'connection-1',
      'binding-id': 'binding-1',
      terminal: true,
      payload: {
        occurrenceIds: [`occ-${extMsgId}`],
        normalizedIngress: null,
        eventCandidate: null,
        observationShell: {
          v: 1,
          occurrenceId: `occ-${extMsgId}`,
          occurredAt: 0,
          transport: { kind: 'poll' },
          endpoint: { kind: 'direct', audience: 'direct', id: 'ext-1', label: 'General' },
          actor: { principalId: 'principal-1', kind: 'human', isIntegrationSelf: false },
          message: { id: extMsgId, providerTimestamp: 0, addressingEvidence: 'none', contentProvenance: 'original' },
        },
        target: {
          kind: 'discussion',
          discussionId: 'discussion-1',
          localId: `channels:9:binding-1:${obligationId}`,
          providerPluginId: 'example.channel.provider',
        },
        sourceAuthority: { connectionAuthorityEpoch: 1 },
        lifecycle: { phase: 'terminal', attemptCount: 1, dueAt: null },
        disposition: 'admitted',
        nonAdmission: null,
      },
    }, { expectedRevision: 'absent' });
  }
  return { state, bindingRow, obligation1, obligation2 };
}

describe('projectConversationDiscussionPage reply-context batching & deduplication', () => {
  it('batches distinct ancestor reads concurrently and deduplicates shared origin stateCollection.get reads per pass', async () => {
    const { state, bindingRow, obligation1, obligation2 } = await seedFixture();
    const getSpy = vi.spyOn(state, 'get');

    const origin1 = makeMessage('origin-1', 1, 'Origin 1', { localId: `channels:9:binding-1:${obligation1}` });
    const origin2 = makeMessage('origin-2', 2, 'Origin 2', { localId: `channels:9:binding-1:${obligation2}` });
    const pageMessages = [
      makeMessage('reply-1a', 3, 'Reply 1A', { replyTo: origin1.id }),
      makeMessage('reply-1b', 4, 'Reply 1B', { replyTo: origin1.id }),
      makeMessage('reply-2a', 5, 'Reply 2A', { replyTo: origin2.id }),
    ];

    const origin1Deferred = createDeferred<PluginActionResultById['discussion.read']>();
    const origin2Deferred = createDeferred<PluginActionResultById['discussion.read']>();
    const requestedAncestorIds: string[] = [];

    const execute = vi.fn(async (actionId: string, input: { afterSeq?: number; messageId?: string }) => {
      if (actionId !== 'discussion.read') throw new Error(`Unexpected action ${actionId}`);
      if (input.afterSeq !== undefined) {
        return {
          v: 1,
          serverId: 'srv_test',
          discussionId: 'discussion-1',
          messages: pageMessages,
          messageSeq: 5,
          incomplete: false,
          hasMoreOlder: false,
        };
      }
      if (input.messageId) {
        requestedAncestorIds.push(input.messageId);
        if (input.messageId === 'origin-1') return origin1Deferred.promise;
        if (input.messageId === 'origin-2') return origin2Deferred.promise;
      }
      throw new Error(`Unexpected discussion.read input: ${JSON.stringify(input)}`);
    });

    const deliveredIds: string[] = [];
    const deliver = vi.fn(async (input: { source: { semanticItemId: string } }) => {
      deliveredIds.push(input.source.semanticItemId);
      return { kind: 'settled' as const, custody: { state: 'delivered' as const } } as never;
    });

    const projectionPromise = projectConversationDiscussionPage({
      actions: { execute } as unknown as ActionsService,
      stateCollection: state as never,
      bindingRow: bindingRow as never,
      bindingId: 'binding-1',
      signal: new AbortController().signal,
      now: () => 10,
      deliver,
    });

    // Both distinct missing ancestors must be requested concurrently before either resolves.
    await vi.waitFor(() => {
      expect(requestedAncestorIds).toContain('origin-1');
      expect(requestedAncestorIds).toContain('origin-2');
    }, { timeout: 250 });

    origin2Deferred.resolve({
      v: 1,
      serverId: 'srv_test',
      discussionId: 'discussion-1',
      messages: [origin2],
      messageSeq: 5,
      incomplete: false,
      hasMoreOlder: false,
    });
    origin1Deferred.resolve({
      v: 1,
      serverId: 'srv_test',
      discussionId: 'discussion-1',
      messages: [origin1],
      messageSeq: 5,
      incomplete: false,
      hasMoreOlder: false,
    });

    const result = await projectionPromise;
    expect(result).toEqual({ kind: 'advanced', hasMore: false, deliveredItemCount: 3 });

    // Delivery order stays strictly sequential in page order.
    expect(deliveredIds).toEqual(['reply-1a', 'reply-1b', 'reply-2a']);

    // Deduplicated reads: origin-1 read once, obligation1 read once (not twice for reply-1a & reply-1b).
    expect(requestedAncestorIds.filter(id => id === 'origin-1')).toHaveLength(1);
    expect(requestedAncestorIds.filter(id => id === 'origin-2')).toHaveLength(1);
    expect(getSpy.mock.calls.filter(([rowId]) => rowId === obligation1)).toHaveLength(1);
    expect(getSpy.mock.calls.filter(([rowId]) => rowId === obligation2)).toHaveLength(1);
  });
});

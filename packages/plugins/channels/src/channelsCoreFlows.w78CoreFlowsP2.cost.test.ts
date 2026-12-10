import { describe, expect, it } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { GITHUB_PLUGIN } from '../../scm-github/src/manifest.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';
import { MemoryCollection } from './testkit/memoryCollection.js';
import { channelsProviderDescriptorFixture } from './testkit/operationOnlyTargetedContributionsFixture.js';
import { withChannelStateSessionIdentity } from './collectionMigrations.js';
import { createConversationDiscussionProjectionFrontierRow, projectConversationDiscussionPage } from './discussionProjection.js';
import { selectSessionPullRequestRelations } from './sessionPullRequestRelations.js';

describe('Channels core flows W78 cost contracts', () => {
  it('overlaps binding parent eligibility read and frontier lookup in projectConversationDiscussionPage', async () => {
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
    const parentTarget = {
      kind: 'threadRouter' as const,
      principalGroups: [{ id: 'owner', principalIds: ['person'] }],
      routes: [{
        id: 'owner-route',
        when: { group: 'owner', forwarded: 'any' as const },
        recipe: { agentId: 'codex' },
        policy: {
          deliveryMode: 'repliesOnly' as const,
          permissionCeiling: 'read-only' as const,
          approvals: { kind: 'off' as const },
          newSession: { kind: 'off' as const },
        },
      }],
    };
    await state.put(withChannelStateSessionIdentity({
      id: 'parent-binding-1',
      'record-kind': 'binding',
      v: 1,
      'connection-id': 'connection-1',
      'binding-id': 'parent-binding-1',
      'created-at': 1,
      'updated-at': 1,
      payload: {
        endpoint: { kind: 'direct', audience: 'direct', id: 'ext-parent', label: 'Parent' },
        target: parentTarget,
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
    }, parentTarget), { expectedRevision: 'absent' });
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
        parentBindingId: 'parent-binding-1',
        endpoint: { kind: 'direct', audience: 'direct', id: 'ext-1', label: 'Thread' },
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

    let inFlight = 0;
    let maxInFlight = 0;
    const delayedCollection = {
      get: async (rowId: string, opts?: { signal?: AbortSignal }) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 25));
        try {
          return await state.get(rowId, opts);
        } finally {
          inFlight -= 1;
        }
      },
      batch: state.batch.bind(state),
    };
    const actions: ActionsService = {
      execute: async () => ({
        v: 1,
        serverId: 'srv_test',
        discussionId: 'discussion-1',
        messages: [],
        hasMoreOlder: false,
        messageSeq: 2,
        incomplete: false,
      }),
    } as unknown as ActionsService;

    const result = await projectConversationDiscussionPage({
      actions,
      stateCollection: delayedCollection as unknown as Parameters<typeof projectConversationDiscussionPage>[0]['stateCollection'],
      bindingRow,
      bindingId: 'binding-1',
      signal: new AbortController().signal,
      now: () => 100,
      deliver: async () => { throw new Error('unexpected deliver'); },
    });
    expect(result).toEqual({ kind: 'idle', deliveredItemCount: 0 });
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
  });

  it('overlaps PR provider discovery and connection row loading in selectSessionPullRequestRelations', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    const credentialRef = { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: '99' };
    const connection = createCurrentConversationConnectionFixture({
      connectionId: 'conn-pr-1',
      authority: {
        providerPluginId: 'happier.scm.forge.github',
        providerContributionSelection: { contributionId: 'github' },
        providerSetupInput: { repository: 'acme/widgets', credentialRef },
        credentialRef,
        transportOrigin: { serverIdentityId: 'srv_test', machineId: 'machine-1' },
        providerConnectionKey: 'github:repository:77',
        providerConfig: {
          v: 1,
          repository: { v: 1, repositoryId: '77', owner: 'acme', name: 'widgets', nameWithOwner: 'acme/widgets' },
          integrationPrincipal: { id: '99', label: 'Account user' },
        },
        routingIdentityKey: 'f'.repeat(43),
        integrationPrincipal: { id: '99' },
        authorityEpoch: 1,
      },
    });
    await state.put(connection, { expectedRevision: 'absent' });
    const target = {
      kind: 'session' as const,
      sessionId: 'sess-1',
      pullRequestLink: { repository: 'acme/widgets', number: 12 },
      policy: {
        deliveryMode: 'repliesOnly' as const,
        permissionCeiling: 'read-only' as const,
        approvals: { kind: 'off' as const },
        newSession: { kind: 'off' as const },
      },
    };
    await state.put(withChannelStateSessionIdentity({
      id: 'binding-pr-1',
      'record-kind': 'binding',
      v: 1,
      'connection-id': 'conn-pr-1',
      'binding-id': 'binding-pr-1',
      'created-at': 10,
      'updated-at': 10,
      payload: {
        endpoint: {
          kind: 'githubPullRequest',
          audience: 'shared',
          id: 'github:repository:77:issue:300:number:12',
          parentId: '77',
          pullRequest: { repository: 'acme/widgets', number: 12 },
        },
        target,
        allowedPrincipalIds: ['99'],
        allowBotSenders: false,
        inputMode: 'allAllowedMessages',
        inboundDebounceMs: 0,
        linkPreviewPolicy: 'suppress',
        senderFeedback: 'off',
        authorityEpoch: 1,
        enabled: false,
        deletionState: 'none',
      },
    }, target), { expectedRevision: 'absent' });

    let inFlight = 0;
    let maxInFlight = 0;
    const track = async <T>(fn: () => Promise<T>): Promise<T> => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 25));
      try {
        return await fn();
      } finally {
        inFlight -= 1;
      }
    };

    const baseTargeted = channelsProviderDescriptorFixture(GITHUB_PLUGIN.manifest);
    const wrappedTargeted = {
      ...baseTargeted,
      observeForSelf: (...args: Parameters<typeof baseTargeted.observeForSelf>) => {
        const obs = baseTargeted.observeForSelf(...args);
        return {
          ...obs,
          readCurrent: (...readArgs: Parameters<typeof obs.readCurrent>) => track(() => obs.readCurrent(...readArgs)),
        };
      },
    };
    const wrappedCollection = {
      get: (rowId: string, opts?: { signal?: AbortSignal }) => track(() => state.get(rowId, opts)),
      query: state.query.bind(state),
    };
    const context = {
      signal: new AbortController().signal,
      services: {
        storage: {
          account: {
            collection: () => wrappedCollection,
          },
        },
        targetedContributions: wrappedTargeted,
      },
    } as unknown as Parameters<typeof selectSessionPullRequestRelations>[1];

    const res = await selectSessionPullRequestRelations(
      {
        kind: 'readRelations',
        credentialRef,
        sessionIds: ['sess-1'],
      },
      context,
    );
    expect(res.result.links).toHaveLength(1);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
  });
});

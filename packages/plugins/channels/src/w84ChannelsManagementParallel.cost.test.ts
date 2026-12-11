import { describe, expect, it, vi } from 'vitest';
import type { JsonValue, PluginInvocationContext, TargetedContributionsService } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { ConversationEndpointResolveInputV1Schema, SESSION_PULL_REQUEST_LINK_COMPLETIONS_CONTRIBUTION_POINT_REF_V1 } from '@happier-dev/channels-protocol/v1';
import { CHANNEL_STATE_COLLECTION, CHANNEL_STATE_FIELD, CHANNEL_STATE_FIXED_ROW_ID, CHANNEL_STATE_RECORD_KIND } from './collections.js';
import { withChannelStateSessionIdentity } from './collectionMigrations.js';
import { MemoryCollection } from './testkit/memoryCollection.js';
import { sessionPullRequestBindingFixture } from './testkit/sessionPullRequestBindingFixture.js';
import { GITHUB_CHANNEL_PULL_REQUESTS } from '../../scm-github/src/githubChannelContribution.js';
import { manageSessionPullRequestBindingForInvocation } from './management.js';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const contributor = {
  pluginId: 'happier.scm.forge.github',
  contributionId: 'github-channels',
  occurrenceId: 'provider-generation-a',
  sourceCustody: { kind: 'managed', immutableGenerationId: 'provider-generation-a', installSource: 'npm' } as const,
};

function admittedOp(pointId: string, protocolId: string, pluginId: string, contributionId: string, role: string) {
  return Object.freeze({
    identity: Object.freeze({
      target: Object.freeze({ pluginId: 'happier.channels' }),
      point: Object.freeze({
        pointId,
        protocol: Object.freeze({ id: protocolId, version: 1 }),
      }),
      contributor: Object.freeze({
        pluginId,
        contributionId,
        occurrenceId: `${contributionId}-occ`,
      }),
      role,
    }),
  });
}

describe('W84 channels management parallel PR binding & completion cost contracts', () => {
  it('parallelizes multi-PR endpoint/principal resolution and completion contributors in manageSessionPullRequestBindingForInvocation', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    await state.put({
      [CHANNEL_STATE_FIELD.id]: CHANNEL_STATE_FIXED_ROW_ID.connectionIdentityKey,
      [CHANNEL_STATE_FIELD.recordKind]: CHANNEL_STATE_RECORD_KIND.connectionIdentityKey,
      [CHANNEL_STATE_FIELD.version]: 1,
      payload: { connectionIdentityKey: 'A'.repeat(43) },
    } as Record<string, JsonValue>, { expectedRevision: 'absent' });



    const roles = ['setup', 'connectionTest', 'observationsPoll', 'endpointResolve', 'principalResolve'] as const;
    const providerOps = Object.fromEntries(
      roles.map((role) => [role, admittedOp('providers', 'happier.channels/providers', contributor.pluginId, contributor.contributionId, role)]),
    );
    const completionOps = Array.from({ length: 5 }, (_, i) =>
      admittedOp('sessionPullRequestLinkCompletions', 'happier.channels/session-pull-request-link-completions', `example.completion.${i}`, `comp-${i}`, 'complete'),
    );

    const credentialRef = { service: { pluginId: contributor.pluginId, localId: 'github' }, accountId: 'native-account' };
    const origin = {
      serverIdentityId: 'srv_example',
      materializationRef: { pluginId: contributor.pluginId, machineId: 'machine-example', materializationId: 'materialization-example' },
    };
    const setup = {
      v: 1,
      credentialRef,
      providerConnectionKey: 'github:repository:77',
      providerConfigVersion: 1,
      providerConfig: { repository: 'acme/widgets' },
      integrationPrincipal: { id: '99', label: 'native-user' },
      supportedTransports: ['checkpointedPull'],
      recommendedTransport: 'checkpointedPull',
      overlapSafety: 'safe',
      replayContinuity: 'checkpointed',
      outboundTextLimit: { maximum: 65_536, unit: 'unicodeCodePoints' },
      sharedEndpointInputModes: ['allAllowedMessages'],
    };

    let endpointActive = 0;
    let endpointPeak = 0;
    let principalActive = 0;
    let principalPeak = 0;
    let completionActive = 0;
    let completionPeak = 0;


    const targetedContributions: TargetedContributionsService = {
      observeForSelf(pointRef: { id: string }) {
        return {
          dispose() {},
          async readCurrent() {
            if (pointRef.id === SESSION_PULL_REQUEST_LINK_COMPLETIONS_CONTRIBUTION_POINT_REF_V1.id) {
              return {
                occurrenceId: 'channels-occ',
                sourceCustody: { kind: 'development', registeredRootId: 'channels-root-a' },
                contributions: completionOps.map((op, i) => ({
                  contributor: {
                    pluginId: `example.completion.${i}`,
                    contributionId: `comp-${i}`,
                    occurrenceId: `comp-${i}-occ`,
                    sourceCustody: { kind: 'managed', immutableGenerationId: `gen-${i}`, installSource: 'npm' },
                  },
                  protocol: { id: 'happier.channels/session-pull-request-link-completions', version: 1 },
                  operations: { complete: op },
                })),
              } as never;
            }
            return {
              occurrenceId: 'channels-occ',
              sourceCustody: { kind: 'development', registeredRootId: 'channels-root-a' },
              contributions: [{
                contributor,
                protocol: { id: 'happier.channels/providers', version: 1 },
                descriptor: { v: 1, displayName: 'GitHub', pullRequests: GITHUB_CHANNEL_PULL_REQUESTS },
                operations: providerOps,
              }],
            } as never;
          },
        };
      },
    } as unknown as TargetedContributionsService;

    const actions = {
      execute: vi.fn(async (actionId: string) => {
        if (actionId === 'automation.conversation.target.verify') return { kind: 'verified' };
        if (actionId === 'session.transcript.get') return { ok: true, projection: 'externalShareableV1', sessionId: 'session-w84', items: [], scannedThroughSeq: 0, hasMore: false };
        if (actionId === 'session.status.get') {
          return {
            session: { id: 'session-w84' },
            acceptedWorkspace: {
              checkout: { serverId: 'srv_example', workspaceId: 'workspace-1', machineId: 'machine-example', rootPath: '/repo' },
              repository: { kind: 'github', deployment: 'https://github.com/', repository: 'Acme/Widgets' },
            },
          };
        }
        return { ok: true };
      }),
      executeAdmittedTargetedOperation: vi.fn(async (op: { identity: { role: string } }) => {
        if (op.identity.role === 'complete') {
          completionActive += 1;
          completionPeak = Math.max(completionPeak, completionActive);
          await delay(20);
          completionActive -= 1;
          return { kind: 'completed' };
        }
        throw new Error(`Unexpected targeted op ${op.identity.role}`);
      }),
      executeAdmittedTargetedOperationWithExecutionOrigin: vi.fn(async (action: unknown, input: unknown) => {
        if (action === providerOps.setup) return { result: setup, executionOrigin: origin };
        if (action === providerOps.connectionTest) {
          return { result: { kind: 'ready', integrationPrincipal: setup.integrationPrincipal, providerConnectionKey: setup.providerConnectionKey }, executionOrigin: origin };
        }
        if (action === providerOps.endpointResolve) {
          endpointActive += 1;
          endpointPeak = Math.max(endpointPeak, endpointActive);
          await delay(20);
          const query = ConversationEndpointResolveInputV1Schema.parse(input).query;
          const number = Number(query.split('/').pop());
          endpointActive -= 1;
          return {
            result: {
              kind: 'resolved',
              candidates: [{
                kind: 'githubPullRequest',
                audience: 'shared',
                id: `github:repository:77:issue:300:number:${number}`,
                parentId: '77',
                pullRequest: { repository: 'acme/widgets', number },
              }],
            },
            executionOrigin: origin,
          };
        }
        if (action === providerOps.principalResolve) {
          principalActive += 1;
          principalPeak = Math.max(principalPeak, principalActive);
          await delay(20);
          principalActive -= 1;
          return {
            result: { kind: 'resolved', candidates: [{ id: '99', label: 'native-user', kind: 'human' }] },
            executionOrigin: origin,
          };
        }
        throw new Error('Unexpected provider effect');
      }),
    } as unknown as ActionsService;

    const context = {
      signal: new AbortController().signal,
      invokedAtMs: Date.now(),
      services: {
        logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
        targetedContributions,
        storage: { account: { collection: () => state } },
        actions,
      },
    } as unknown as PluginInvocationContext;

    const prNumbers = [101, 102, 103, 104, 105];
    const res = await manageSessionPullRequestBindingForInvocation({
      kind: 'attach',
      sessionId: 'session-w84',
      pullRequests: prNumbers.map((number) => ({ repository: 'acme/widgets', number })),
    }, context);

    expect(res.kind).toBe('links');
    expect(endpointPeak).toBeGreaterThanOrEqual(4);
    expect(principalPeak).toBeGreaterThanOrEqual(4);
    expect(completionPeak).toBeGreaterThanOrEqual(4);

    const queryResult = await state.query({});
    const connectionRow = queryResult.rows.find((row) => row.value[CHANNEL_STATE_FIELD.recordKind] === CHANNEL_STATE_RECORD_KIND.connection)!;
    const realConnectionId = String(connectionRow.value[CHANNEL_STATE_FIELD.id]);
    for (let i = 0; i < 5; i += 1) {
      const fixture = sessionPullRequestBindingFixture(`old-pr-bind-${i}`, 'session-w84', 500 + i, 'open');
      const oldTarget = {
        kind: 'automation' as const,
        automationId: 'auto-w84',
        policy: { resultDelivery: 'none' as const },
        scopedTrigger: {
          sessionId: 'session-w84',
          triggerId: 'trig-w84',
          triggerRevision: 1,
          triggerKind: 'prComment' as const,
          principalPolicy: 'repositoryWriters' as const,
          pullRequest: { repository: 'acme/widgets', number: 500 + i },
        },
      };
      await state.put(
        withChannelStateSessionIdentity(
          {
            ...fixture,
            'connection-id': realConnectionId,
            payload: { ...fixture.payload, connectionId: realConnectionId, enabled: true, target: oldTarget },
          },
          oldTarget,
        ),
        { expectedRevision: 'absent' },
      );
    }

    const removed = await manageSessionPullRequestBindingForInvocation({
      kind: 'removeTrigger',
      sessionId: 'session-w84',
      triggerId: 'trig-w84',
    }, context);
    expect(removed.kind).toBe('removed');
    for (let i = 0; i < 5; i += 1) {
      const disabledRow = await state.get(`old-pr-bind-${i}`);
      expect((disabledRow?.value.payload as Record<string, unknown>)?.enabled).toBe(false);
    }
  });
});

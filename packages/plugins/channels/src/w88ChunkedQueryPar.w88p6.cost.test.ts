import { describe, expect, it, vi } from 'vitest';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from '@happier-dev/plugin-sdk/collections';
import { CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1 } from '@happier-dev/channels-protocol/v1';
import { selectSessionPullRequestRelations } from './sessionPullRequestRelations.js';
import { CHANNEL_STATE_FIELD, CHANNEL_STATE_RECORD_KIND } from './collections.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('Channels chunked connection query concurrency cost contract (W88-P6 W10)', () => {
  it('queries multi-chunk connection batches concurrently in selectSessionPullRequestRelations', async () => {
    const totalConnections = PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 * 3;
    const bindingRows = Array.from({ length: totalConnections }, (_, i) => {
      const bindingId = `binding-${i}`;
      const connectionId = `connection-${i}`;
      return {
        rowId: bindingId,
        revision: 1,
        value: {
          id: bindingId,
          [CHANNEL_STATE_FIELD.recordKind]: CHANNEL_STATE_RECORD_KIND.binding,
          v: 1,
          [CHANNEL_STATE_FIELD.connectionId]: connectionId,
          [CHANNEL_STATE_FIELD.bindingId]: bindingId,
          'pr-binding': true,
          'created-at': 1000,
          'updated-at': 1000,
          payload: {
            endpoint: { kind: 'githubPullRequest', audience: 'shared', id: `pr-${i}`, parentId: String(1000 + i), pullRequest: { repository: 'acme/app', number: i + 1 } },
            target: {
              kind: 'session',
              sessionId: `sess-${i}`,
              pullRequestLink: {
                repository: 'acme/app',
                number: i + 1,
              },
              policy: {
                deliveryMode: 'repliesOnly',
                permissionCeiling: 'read-only',
                approvals: { kind: 'off' },
                newSession: { kind: 'off' },
              },
            },
            allowedPrincipalIds: ['person-1'],
            allowBotSenders: false,
            defaultApprovalProfileId: null,
            inputMode: 'allAllowedMessages',
            inboundDebounceMs: 750,
            linkPreviewPolicy: 'suppress',
            senderFeedback: 'off',
            authorityEpoch: 1,
            enabled: true,
            deletionState: 'none',
          },
        },
      };
    });

    let inFlightConnQuery = 0;
    let maxInFlightConnQuery = 0;
    let connQueryChunks = 0;

    const collection = {
      get: vi.fn(async () => null),
      query: vi.fn(async (req: { prefixes?: unknown[][]; index: string }) => {
        const firstPrefix = req.prefixes?.[0];
        if (firstPrefix && firstPrefix[0] === CHANNEL_STATE_RECORD_KIND.connection) {
          connQueryChunks += 1;
          inFlightConnQuery += 1;
          maxInFlightConnQuery = Math.max(maxInFlightConnQuery, inFlightConnQuery);
          await delay(20);
          inFlightConnQuery -= 1;
          return {
            rows: req.prefixes!.map((prefix) => {
              const cid = String(prefix[1]);
              const idx = Number(cid.slice('connection-'.length));
              return {
                rowId: cid,
                revision: 1,
                value: createCurrentConversationConnectionFixture({
                  connectionId: cid,
                  configurationRevision: 1,
                  createdAt: 1000,
                  updatedAt: 1000,
                  transport: { kind: 'socket' },
                  overlapSafety: 'safe',
                  replayContinuity: 'none',
                  outboundTextLimit: { maximum: 4000, unit: 'unicodeCodePoints' },
                  authority: {
                    providerPluginId: 'happier.scm.github',
                    providerContributionSelection: { contributionId: 'github-channel' },
                    providerSetupInput: { source: 'test' },
                    credentialRef: null,
                    transportOrigin: {
                      serverIdentityId: 'srv_1',
                      materializationRef: {
                        machineId: 'machine-1',
                        materializationId: 'materialization-1',
                        pluginId: 'happier.scm.github',
                      },
                    },
                    providerConnectionKey: `github:repo:${1000 + idx}`,
                    providerConfig: {},
                    routingIdentityKey: 'r'.repeat(43),
                    integrationPrincipal: { id: 'bot-1', label: 'Bot' },
                    authorityEpoch: 1,
                  },
                }),
              };
            }),
          };
        }
        return { rows: bindingRows };
      }),
    };

    const context = {
      signal: new AbortController().signal,
      requestId: 'req-w88',
      services: {
        storage: {
          account: {
            collection: () => collection,
          },
        },
        targetedContributions: {
          observeForSelf: () => ({
            readCurrent: async () => ({
              contributions: [{
                contributor: { pluginId: 'happier.scm.github', contributionId: 'github-channel' },
                protocol: CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1.protocol,
                descriptor: {
                  providerId: 'github',
                  displayName: 'GitHub',
                  endpointKinds: ['shared'],
                  transportModes: ['checkpointedPull'],
                  supportsReplies: true,
                  supportsReactions: false,
                  supportsTypingIndicator: false,
                  pullRequests: {
                    repositoryConnectionKeyPrefix: 'github:repo:',
                    urlTemplate: 'https://github.com/{repository}/pull/{number}',
                  },
                },
              }],
            }),
            dispose: () => {},
          }),
        },
      },
    };

    const res = await selectSessionPullRequestRelations({ kind: 'readRelations', credentialRef: null }, context as never);
    expect(res.result.kind).toBe('relations');
    expect(connQueryChunks).toBe(3);
    expect(maxInFlightConnQuery).toBeGreaterThanOrEqual(3);
  });
});

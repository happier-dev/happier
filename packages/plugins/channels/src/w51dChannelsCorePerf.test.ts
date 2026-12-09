import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1 } from '@happier-dev/channels-protocol/v1';
import {
  ConversationConnectionTransportOriginV1Schema,
  getConversationConnectionExecutionRouting,
} from './connectionLifecycle.js';
import {
  CHANNEL_FILE_ATTACHMENT_RUNTIME,
  readChannelFileInputs,
} from './channelAttachmentRuntime.js';
import { CHANNEL_STATE_RECORD_KIND } from './collections.js';

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeConnectionRow(connectionId: string, epoch = 1) {
  return {
    rowId: connectionId,
    revision: 1,
    value: {
      'record-kind': CHANNEL_STATE_RECORD_KIND.connection,
      id: connectionId,
      'connection-id': connectionId,
      v: 1,
      payload: {
        configurationRevision: 1,
        providerPluginId: 'happier.channel.slack',
        providerContributionSelection: {
          pluginId: 'happier.channel.slack',
          contributionId: 'channels-provider',
        },
        providerSetupInput: {},
        routingIdentityKey: `slack:team:${connectionId}`,
        providerConnectionKey: `slack:team:${connectionId}`,
        providerConfigVersion: 1,
        providerConfig: { teamId: 'T1' },
        credentialRef: {
          service: { pluginId: 'happier.channel.slack', localId: 'slack-bot' },
          accountId: 'bot:1',
        },
        authorityEpoch: epoch,
        enabled: true,
        deletionState: 'none',
        overlapSafety: 'safe',
        historyGap: null,
        providerReadiness: null,
        pollFailure: null,
        transport: { kind: 'socket' },
        transportOrigin: {
          serverIdentityId: 'srv_account_one',
          machineId: 'machine-1',
        },
      },
    },
  };
}

describe('W51-D Channels core performance contracts', () => {
  it('avoids schema/Object.keys overhead on canonical execution routing while staying fail-closed on invalid inputs', () => {
    const origin = {
      serverIdentityId: 'srv_account_one',
      machineId: 'machine-1',
    };
    const keysSpy = vi.spyOn(Object, 'keys');
    try {
      const routing = getConversationConnectionExecutionRouting(origin, 'happier.channel.slack');
      expect(routing).toEqual({
        serverIdentityId: 'srv_account_one',
        machineId: 'machine-1',
        pluginId: 'happier.channel.slack',
      });
      const routingKeysCalls = keysSpy.mock.calls.length;
      keysSpy.mockClear();
      expect(ConversationConnectionTransportOriginV1Schema.parse(origin)).toEqual(origin);
      const originKeysCalls = keysSpy.mock.calls.length;
      console.log(`[W51-D METRIC] connectionLifecycle Object.keys calls: routing=${routingKeysCalls} origin=${originKeysCalls}`);
      expect(routingKeysCalls).toBe(0);
      expect(originKeysCalls).toBe(0);

      // Fail-closed: invalid inputs must still throw identically.
      expect(() => getConversationConnectionExecutionRouting(origin, 'bad')).toThrow();
      expect(() => getConversationConnectionExecutionRouting({ ...origin, machineId: '' }, 'happier.channel.slack')).toThrow();
      expect(() => getConversationConnectionExecutionRouting({ ...origin, extra: 1 } as never, 'happier.channel.slack')).toThrow();
      expect(() => ConversationConnectionTransportOriginV1Schema.parse({ ...origin, extra: true })).toThrow();
      expect(() => ConversationConnectionTransportOriginV1Schema.parse({ serverIdentityId: 'not-valid', machineId: 'm1' })).toThrow();
    } finally {
      keysSpy.mockRestore();
    }
  });

  it('overlaps distinct message attachment fetches in readChannelFileInputs and preserves order', async () => {
    const controller = new AbortController();
    let inFlight = 0;
    let maxInFlight = 0;
    const gates = [createDeferred(), createDeferred(), createDeferred(), createDeferred()];
    let started = 0;

    const context = {
      signal: controller.signal,
      services: {
        storage: {
          account: {
            collection: () => ({
              get: async (id: string) => makeConnectionRow(id, 1),
            }),
          },
        },
        targetedContributions: {
          observeForSelf: () => ({
            readCurrent: async () => ({
              contributions: [{
                protocol: CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1.protocol,
                contributor: { pluginId: 'happier.channel.slack', contributionId: 'channels-provider' },
                operations: {
                  attachmentFetch: { pluginId: 'happier.channel.slack', localId: 'channels/attachment-fetch-v1' },
                },
              }],
            }),
            dispose: () => {},
          }),
        },
        actions: {
          executeAdmittedTargetedOperationWithExecutionOrigin: async (_op: unknown, input: { messageId: string; attachmentIds: string[] }) => {
            const idx = Number(input.messageId.replace('msg-', ''));
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            started += 1;
            if (started >= 3) {
              for (const g of gates) g.resolve();
            }
            await Promise.race([gates[idx]!.promise, new Promise((r) => setTimeout(r, 25))]);
            inFlight -= 1;
            return {
              result: {
                kind: 'fetched',
                attachments: input.attachmentIds.map((attachmentId) => ({
                  attachmentId,
                  base64: Buffer.from(`bytes-${idx}`).toString('base64'),
                })),
              },
            };
          },
        },
      },
    } as unknown as PluginInvocationContext;

    const attachments = [0, 1, 2, 3].map((i) => ({
      value: {
        key: `k-${i}`,
        value: {
          connectionId: 'conn-1',
          connectionAuthorityEpoch: 1,
          messageId: `msg-${i}`,
          contentProvenance: 'original',
          descriptor: {
            attachmentId: `att-${i}`,
            name: `file-${i}.bin`,
            mediaType: 'application/octet-stream',
          },
        },
      },
    }));

    const files = await readChannelFileInputs(attachments as never, context);
    console.log(`[W51-D METRIC] readChannelFileInputs maxInFlight=${maxInFlight}`);
    expect(files.map((f) => new TextDecoder().decode(f.bytes))).toEqual(['bytes-0', 'bytes-1', 'bytes-2', 'bytes-3']);
    expect(maxInFlight).toBeGreaterThanOrEqual(3);
  });

  it('overlaps connection read and session summary read in resolveChannelFiles', async () => {
    const controller = new AbortController();
    let inFlight = 0;
    let maxInFlight = 0;
    const bothStarted = createDeferred();

    const bump = async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (inFlight >= 2) bothStarted.resolve();
      await Promise.race([bothStarted.promise, new Promise((r) => setTimeout(r, 25))]);
      inFlight -= 1;
    };

    const context = {
      session: { id: 'sess-1' },
      signal: controller.signal,
      services: {
        storage: {
          account: {
            collection: () => ({
              get: async (id: string) => {
                await bump();
                return makeConnectionRow(id, 1);
              },
            }),
          },
        },
        sessions: {
          get: async () => {
            await bump();
            return {
              summary: async () => ({ machineId: 'other-machine' }),
            };
          },
        },
      },
    } as unknown as PluginInvocationContext;

    const result = await CHANNEL_FILE_ATTACHMENT_RUNTIME.resolveForDispatch({
      sessionId: 'sess-1',
      localId: 'local-1',
      attachments: [{
        instanceId: 'inst-1',
        value: {
          connectionId: 'conn-1',
          connectionAuthorityEpoch: 1,
          messageId: 'msg-1',
          contentProvenance: 'original',
          descriptor: {
            attachmentId: 'att-1',
            name: 'notes.txt',
            mediaType: 'text/plain',
          },
        },
      }],
    } as never, context);

    console.log(`[W51-D METRIC] resolveChannelFiles connection+session maxInFlight=${maxInFlight}`);
    expect(result.attachments[0]?.status).toBe('ready');
    expect(maxInFlight).toBe(2);
  });
});

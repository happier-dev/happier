import { describe, expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1 } from '@happier-dev/channels-protocol/v1';
import { CHANNEL_FILE_ATTACHMENT_RUNTIME } from './channelAttachmentRuntime.js';
import { CHANNEL_STATE_RECORD_KIND } from './collections.js';

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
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
        providerContributionSelection: { pluginId: 'happier.channel.slack', contributionId: 'channels-provider' },
        providerSetupInput: {},
        routingIdentityKey: `slack:team:${connectionId}`,
        providerConnectionKey: `slack:team:${connectionId}`,
        providerConfigVersion: 1,
        providerConfig: { teamId: 'T1' },
        credentialRef: { service: { pluginId: 'happier.channel.slack', localId: 'slack-bot' }, accountId: 'bot:1' },
        authorityEpoch: epoch,
        enabled: true,
        deletionState: 'none',
        overlapSafety: 'safe',
        historyGap: null,
        providerReadiness: null,
        pollFailure: null,
        transport: { kind: 'socket' },
        transportOrigin: { serverIdentityId: 'srv_account_one', machineId: 'machine-1' },
      },
    },
  };
}

describe('W71 channelAttachmentRuntime resolveForDispatch concurrency cost contract', () => {
  it('overlaps attachment materialization across multiple attachments while preserving order', async () => {
    const controller = new AbortController();
    let inFlight = 0;
    let maxInFlight = 0;
    const reachedConcurrent = createDeferred();

    const context = {
      session: { id: 'sess-1' },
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
          executeAdmittedTargetedOperationWithExecutionOrigin: async (_op: unknown, input: { attachmentIds: string[] }) => ({
            result: {
              kind: 'fetched',
              attachments: input.attachmentIds.map((attachmentId) => ({
                attachmentId,
                base64: Buffer.from(`content-of-${attachmentId}`).toString('base64'),
              })),
            },
          }),
        },
        sessions: {
          get: async () => ({
            summary: async () => ({ machineId: 'machine-1' }),
            materializeAttachment: async (req: { name: string }) => {
              inFlight += 1;
              maxInFlight = Math.max(maxInFlight, inFlight);
              if (inFlight >= 3) reachedConcurrent.resolve();
              await Promise.race([reachedConcurrent.promise, new Promise((r) => setTimeout(r, 30))]);
              inFlight -= 1;
              return { path: `/materialized/${req.name}` };
            },
          }),
        },
      },
    } as unknown as PluginInvocationContext;

    const attachments = Array.from({ length: 4 }, (_, index) => ({
      instanceId: `inst-${index}`,
      value: {
        connectionId: 'conn-1',
        connectionAuthorityEpoch: 1,
        messageId: `msg-${index}`,
        contentProvenance: 'original',
        descriptor: {
          attachmentId: `att-${index}`,
          name: `file-${index}.txt`,
          mediaType: 'text/plain',
        },
      },
    }));

    const result = await CHANNEL_FILE_ATTACHMENT_RUNTIME.resolveForDispatch({
      sessionId: 'sess-1',
      localId: 'local-1',
      attachments,
    } as never, context);

    expect(result.attachments.map((entry) => entry.instanceId)).toEqual(['inst-0', 'inst-1', 'inst-2', 'inst-3']);
    expect(result.attachments.every((entry) => entry.status === 'ready')).toBe(true);
    expect(maxInFlight).toBeGreaterThanOrEqual(3);
  });
});

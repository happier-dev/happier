import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';

import { createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import {
  type ApiSessionSocketStub,
  createApiSessionSocketStub,
  createSessionTurnMutationAppliedSocketAck,
} from '@/testkit/backends/apiSessionSocketHarness';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { FeaturesResponseSchema, type SessionTurnMutationV1 } from '@happier-dev/protocol';
import { deriveExternalSessionAttentionHasUnread } from '@happier-dev/protocol/sessions/external/linked-metadata';

type Ack = { ok: true; id: string; seq: number; localId: string };

type DelayedSocketStub = ApiSessionSocketStub & {
  state: {
    maxInFlight: number;
    inFlight: number;
    pendingResolvers: Array<(ack: Ack) => void>;
  };
  resolveNext: (ack: Ack) => void;
};

type Deferred<T> = Readonly<{
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}>;

function createDelayedSocketStub(): DelayedSocketStub {
  const state = {
    maxInFlight: 0,
    inFlight: 0,
    pendingResolvers: [] as Array<(ack: Ack) => void>,
  };

  return Object.assign(
    createApiSessionSocketStub({
      connected: true,
      emitWithAck: async (event: string) => {
        if (event !== 'message') {
          return { ok: true };
        }

        state.inFlight += 1;
        state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);

        return new Promise((resolve) => {
          state.pendingResolvers.push((ack) => {
            state.inFlight -= 1;
            resolve(ack);
          });
        });
      },
    }),
    {
      state,
      resolveNext: (ack: Ack) => {
        const next = state.pendingResolvers.shift();
        if (!next) {
          throw new Error('No pending socket ack resolver');
        }
        next(ack);
      },
    },
  );
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(count = 5): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve();
  }
}

let sessionSocketStub: ApiSessionSocketStub | null = null;
let userSocketStub: ApiSessionSocketStub | null = null;
const supervisorStartMock = vi.hoisted(() => vi.fn());
const openClients: Array<{ close: () => Promise<void> }> = [];

function trackClient<T extends { close: () => Promise<void> }>(client: T): T {
  openClients.push(client);
  return client;
}

vi.mock('./sockets', () => ({
  createUserScopedSocket: () => {
    if (!userSocketStub) throw new Error('Missing user socket stub');
    return userSocketStub as any;
  },
}));

vi.mock('./connection/createSessionSocketTransport', () => ({
  createSessionSocketTransport: () => {
    if (!sessionSocketStub) throw new Error('Missing session socket stub');
    return {
      socket: sessionSocketStub as any,
      transport: {
        connect: async () => {},
        disconnect: async () => {},
        destroy: async () => {},
        isConnected: () => sessionSocketStub?.connected === true,
        onConnected: () => () => {},
        onDisconnected: () => () => {},
        onError: () => () => {},
      },
    };
  },
}));

vi.mock('@happier-dev/connection-supervisor', () => ({
  DEFAULT_MANAGED_CONNECTION_POLICY: {},
  createManagedConnectionSupervisor: (params: { createTransport: () => unknown; onConnected?: () => Promise<void> | void }) => ({
    start: async () => {
      supervisorStartMock();
      params.createTransport();
      await params.onConnected?.();
    },
    getState: () => ({ phase: 'online' }),
    stop: async () => {},
  }),
}));

describe('ApiSessionClient message commit queue', () => {
  afterEach(async () => {
    const clients = openClients.splice(0);
    await Promise.allSettled(clients.map((client) => client.close()));
    sessionSocketStub = null;
    userSocketStub = null;
    vi.clearAllMocks();
  });

  it('records committed user message seqs by local id from transcript echoes', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    // A committed user echo is admitted only once the Session's Home identity is known.
    const client = trackClient(createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({ id: 's1' }), {
      getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: 'srv_commit_queue_home' } } }) }),
    }));

    sessionSocketStub.trigger('update', {
      id: 'update-1',
      createdAt: Date.now(),
      body: {
        t: 'new-message', delivery: 'full' as const,
        sid: 's1',
        message: {
          id: 'msg-echo-1',
          seq: 57,
          localId: 'echo-local-1',
          messageRole: 'user',
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'echo' },
              meta: { sentFrom: 'cli' },
            },
          },
        },
      },
    });

    expect((client as any).getCommittedUserMessageSeq('echo-local-1')).toBe(57);
  });

  it('shows output live and stores none of it when the Home keeps no conversation', async () => {
    vi.resetModules();
    const sent: Array<Readonly<{ event: string; body: string }>> = [];
    const record = (event: string, body: unknown) => { sent.push({ event, body: JSON.stringify(body) ?? '' }); };
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emit: record,
      emitWithAck: async (event: string, payload: unknown) => { record(event, payload); return { ok: false, error: 'internal' }; } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const { ApiSessionClient } = await import('./sessionClient');
    const client = trackClient(createTestApiSessionClient(ApiSessionClient, 'tok',
      createPlainSessionFixture({ id: 's1', currentStorageState: 'machine_only' })));
    const options = { provenance: { kind: 'non_dependent', source: 'external' }, awaitDelivery: false } as const;
    let added = 0;
    const stop = client.observeOutsideConversationContent(() => { added += 1; });

    const results = [
      await client.enqueueAgentMessageCommitted('codex', { type: 'message', message: 'AGENT_WORDS' }, { ...options, localId: 'reply' }),
      await client.enqueueUserTextMessageCommitted('PERSON_WORDS', { ...options, localId: 'asked' }),
      await client.enqueueSessionEventCommitted({ type: 'ready' }, 'ready-event', { awaitDelivery: false }),
      await client.enqueueVoiceAgentTranscriptTurnCommitted('codex', { turnId: 'voice',
        user: { text: 'PERSON_WORDS', localId: 'voice-asked', meta: {} }, assistant: { text: 'AGENT_WORDS', localId: 'voice-reply', meta: {} } }),
    ];
    // Nothing is owed, and nothing has a place in a stored conversation.
    for (const result of results) {
      expect(result).toMatchObject({ persisted: true, delivered: true });
      expect(result).not.toHaveProperty('committedSequence');
    }
    expect(client.isTranscriptKeptOutsideHome()).toBe(true);
    // Whoever looks at the conversation learns of each new part, though the Home doesn't.
    expect(added).toBeGreaterThan(0);
    stop();
    expect(sent.filter(({ body }) => /AGENT_WORDS|PERSON_WORDS|ready-event/.test(body))).toEqual([]);

    await client.sendAgentMessageEphemeral('codex', { type: 'message', message: 'LIVE_WORDS' }, { localId: 'reply', createdAt: 1 });
    expect(sent.filter(({ body }) => body.includes('LIVE_WORDS')).map(({ event }) => event)).toEqual(['transcript-stream-segment']);
  });

  it.each([
    { kept: 'with its Agent', currentStorageState: 'machine_only' as const, opened: true, recorded: true },
    { kept: 'with its Agent, before anybody opened it', currentStorageState: 'machine_only' as const, opened: false, recorded: true },
    { kept: 'on the Home', currentStorageState: 'hosted' as const, opened: true, recorded: false },
  ])('records a finished answer as new content for a conversation kept $kept: $recorded', async ({ currentStorageState, opened, recorded }) => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: false, error: 'internal' } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const { ApiSessionClient } = await import('./sessionClient');
    const address = { machineId: 'machine-1', remoteSessionId: 'remote-1', source: { kind: 'codexHome', home: 'user' } };
    const session = createPlainSessionFixture({ id: 's1', currentStorageState });
    const client = trackClient(createTestApiSessionClient(ApiSessionClient, 'tok', { ...session, metadata: { ...session.metadata,
      ...(opened ? { externalSessionV1: { v: 1, agentId: 'codex', ...address, linkedAtMs: 100 } }
        : { machineId: 'machine-1', codexSessionId: 'remote-1', runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {}, nativeExternalTranscriptSource: address } }) } }));
    let metadata: any = client.getMetadataSnapshot();
    vi.spyOn(client, 'updateMetadata').mockImplementation(async (update) => { metadata = update(metadata); });

    void client.enqueueSessionEventCommitted({ type: 'message', message: 'note' }, 'note', { awaitDelivery: false });
    expect(metadata.externalSessionAttentionV1).toBeUndefined();
    void client.enqueueSessionEventCommitted({ type: 'ready' }, 'ready-1', { awaitDelivery: false });
    expect(deriveExternalSessionAttentionHasUnread(metadata.externalSessionAttentionV1) === true).toBe(recorded);
    // The App counts new content by the link that opening writes, so the first answer has to leave the same one.
    if (recorded) expect(metadata.externalSessionV1).toMatchObject({ agentId: 'codex', ...address });
    if (opened) expect(metadata.externalSessionV1.linkedAtMs).toBe(100);
  });

  it('flush waits for queued session turn mutation writes', async () => {
    vi.resetModules();
    const originalSocketAckTimeoutMs = process.env.HAPPIER_SESSION_SOCKET_ACK_TIMEOUT_MS;
    process.env.HAPPIER_SESSION_SOCKET_ACK_TIMEOUT_MS = '50';

    const mutationAck = createDeferred<unknown>();
    let sessionTurnMutationPayload: unknown = null;
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emit: (event: string, args: unknown[]) => {
        if (event === 'ping') {
          const callback = args[0];
          if (typeof callback === 'function') callback();
        }
      },
      emitWithAck: async (event: string, payload: any) => {
        if (event === 'session-turn-mutation') {
          sessionTurnMutationPayload = payload;
          return await mutationAck.promise;
        }
        return { ok: true, id: 'm1', seq: 1, localId: payload?.localId ?? 'l1' };
      },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    try {
      const { ApiSessionClient } = await import('./sessionClient');
      const { AgentStateRequestStore } = await import('@/agent/permissions/agentStateRequestStore');
      const client = trackClient(createTestApiSessionClient(ApiSessionClient, 'tok', createPlainSessionFixture({
        id: 's1',
        agentState: { completedRequests: {
          'approval-1': { tool: 'Bash', arguments: { command: 'private' }, createdAt: 20,
            completedAt: 80, status: 'approved', turnId: 'turn-1' },
          'other-approval': { tool: 'Bash', arguments: {}, createdAt: 10,
            completedAt: 60, status: 'approved', turnId: 'another-turn' },
        } },
      })));
      client.bindAgentStateRequestStore(new AgentStateRequestStore({ logPrefix: '[Turn waits]', session: client }));
      await flushMicrotasks();

      const enqueuePromise = client.enqueueSessionTurnMutation({
        v: 1,
        sessionId: 's1',
        mutationId: 'mutation-complete',
        action: 'complete',
        turnId: 'turn-1',
        agentId: 'codex',
        agentTurnId: 'turn-1',
        observedAt: 123,
      });

      await vi.waitFor(() => {
        expect(sessionTurnMutationPayload).not.toBeNull();
      }, { timeout: 5_000 });

      let didFlush = false;
      const flushPromise = client.flush().then(() => {
        didFlush = true;
      });

      expect(sessionTurnMutationPayload).toEqual(expect.objectContaining({
        v: 1,
        sessionId: 's1',
        mutationId: 'mutation-complete',
        action: 'complete',
        turnId: 'turn-1',
        agentId: 'codex',
        agentTurnId: 'turn-1',
        usageWaits: [{ requestId: 'approval-1', kind: 'permission', requestedAt: 20, decidedAt: 80 }],
      }));
      expect(didFlush).toBe(false);

      mutationAck.resolve(createSessionTurnMutationAppliedSocketAck(
        sessionTurnMutationPayload as SessionTurnMutationV1,
      ));
      await Promise.all([enqueuePromise, flushPromise]);
      expect(didFlush).toBe(true);
    } finally {
      mutationAck.resolve(createSessionTurnMutationAppliedSocketAck(
        sessionTurnMutationPayload as SessionTurnMutationV1,
      ));
      if (originalSocketAckTimeoutMs === undefined) {
        delete process.env.HAPPIER_SESSION_SOCKET_ACK_TIMEOUT_MS;
      } else {
        process.env.HAPPIER_SESSION_SOCKET_ACK_TIMEOUT_MS = originalSocketAckTimeoutMs;
      }
    }
  });
});

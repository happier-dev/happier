import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1, SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { runAddedHostedSession, readHostedSessionScope, saveHostedSessionForHandover,
  type HostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createApiSessionSocketStub, createSessionTranscriptHomeStub, createSessionRuntimeActivityHomeStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createAccountEncryptionCurrentnessFixture, createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { resetSessionClientDurableMutationOutboxStateForTests } from './client/transport/mutations/createSessionClientDurableMutationOutbox';
import { ApiSessionClient } from './sessionClient';

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
// Only Home's HTTP and Socket.IO are substituted; the stored rows and their delivery stay real.
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, ...http } };
});

type Home = 'answers' | 'is silent' | 'is away';
beforeEach(() => {
  http.post.mockResolvedValue({ status: 404, data: {} });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: {}, capabilities: { session: {
    pendingInput: { protocolVersion: 1 }, runtimeActivity: { protocolVersion: 2 }, publisherAuthority: { protocolVersion: 1 },
  } } }), { status: 200 })));
});
afterEach(() => {
  resetSessionClientDurableMutationOutboxStateForTests();
  vi.unstubAllGlobals();
});

function openHost(sessionId: string, home: Home, received: string[]) {
  http.get.mockImplementation(async (url: string) => url.endsWith('/v1/auth/ping') ? { status: 200, data: {} }
    : url.endsWith('/v1/account/encryption/currentness') ? { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) }
    : url.endsWith(`/v2/sessions/${sessionId}`) ? { status: 200, data: { session: createSessionRecordFixture({
      id: sessionId, encryptionMode: 'plain', metadata: '{}', dataEncryptionKey: null, agentState: null }) } }
    : { status: 404, data: {} });
  const fallback = createApiSessionSocketStub();
  const transcriptHome = createSessionTranscriptHomeStub();
  const runtimeHome = createSessionRuntimeActivityHomeStub({ machineId: 'handover-machine' });
  const socket = createApiSessionSocketStub({ connected: home !== 'is away', emitWithAck: (event, payload) => {
    if (event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1 || event === SESSION_TRANSCRIPT_OBSERVATION_BATCH_EVENT_V1) {
      const rows = event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1 ? [payload] : (payload as { observations: unknown[] }).observations;
      received.push(...rows.map(row => (row as { localId: string }).localId));
      if (home === 'is silent') return new Promise(() => {});
    }
    return transcriptHome.answer(event, payload) ?? runtimeHome.answer(event, payload) ?? fallback.emitWithAck(event, payload);
  } });
  if (home === 'is away') socket.connect.mockImplementation(() => socket);
  return runAddedHostedSession({ environment: { ...process.env }, workingDirectory: '/repo', end() {} }, () => {
    const client = new ApiSessionClient('editor-token', createPlainSessionFixture({ id: sessionId }), {
      metadataAuthority: { kind: 'shared_editor' }, runtimePrincipalAccountId: 'editor-account', localMachineId: 'handover-machine',
      transport: { serverId: 'handover-home', serverUrl: 'https://handover-home.test',
        createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
    });
    return { client, scope: readHostedSessionScope() as HostedSessionScope };
  });
}

it('gives a message the Agent never got back to the Home at a hand-over, and never one it may have got', async () => {
  const sessionId = 'c3'.padEnd(25, '0');
  const { client, scope } = openHost(sessionId, 'answers', []);
  const claims = client as unknown as { materializationRuntime: { markPendingQueueMaterializedLocalId(localId: string): void } };
  claims.materializationRuntime.markPendingQueueMaterializedLocalId('waits-for-preparation');
  claims.materializationRuntime.markPendingQueueMaterializedLocalId('given-to-the-agent');
  client.markPendingProviderInputDispatched(['given-to-the-agent']);
  let homeStoredIt = false;
  http.post.mockImplementation(async (url: string) => {
    if (!url.endsWith('/delivery/block')) return { status: 404, data: {} };
    await new Promise(resolve => setTimeout(resolve, 100));
    homeStoredIt = true;
    return { status: 200, data: { ok: true } };
  });

  await saveHostedSessionForHandover(scope);

  // The host's process ends right after this.
  expect(homeStoredIt).toBe(true);
  expect(http.post.mock.calls.filter(([url]) => String(url).endsWith('/delivery/block')).map(([url, body]) => [String(url).includes('waits-for-preparation'), body]))
    .toEqual([[true, expect.objectContaining({ reason: 'host_retired_before_dispatch' })]]);
  expect(() => client.markPendingProviderInputDispatched(['waits-for-preparation'])).toThrow('retired before native dispatch');
}, 60_000);

it('holds only messages the Agent never got until one of them is given to it', async () => {
  const { client } = openHost('c4'.padEnd(25, '0'), 'answers', []);
  const claims = client as unknown as { materializationRuntime: { markPendingQueueMaterializedLocalId(localId: string): void } };
  expect(client.holdsOnlyUndispatchedProviderInput(['no-claim'])).toBe(false);
  claims.materializationRuntime.markPendingQueueMaterializedLocalId('first');
  claims.materializationRuntime.markPendingQueueMaterializedLocalId('second');
  expect(client.holdsOnlyUndispatchedProviderInput(['first'])).toBe(true);
  expect(client.holdsOnlyUndispatchedProviderInput([])).toBe(false);
  client.markPendingProviderInputDispatched(['second']);
  expect(client.holdsOnlyUndispatchedProviderInput(['first'])).toBe(false);
}, 60_000);

it.each(['is silent', 'is away'] as const)('keeps every finished answer for the next host when Home %s during a hand-over', async home => {
  const sessionId = `c${home === 'is silent' ? '1' : '2'}`.padEnd(25, '0');
  const unanswered: string[] = [];
  const stored: boolean[] = [];
  const first = openHost(sessionId, home, unanswered);
  // The Session writes its rows one after another, as its transcript projection does.
  const answers = ['answer-1', 'answer-2', 'answer-3'].reduce((before, localId) => before.then(async () => {
    const row = await first.client.enqueueAgentMessageCommitted('claude', { type: 'message', message: localId },
      { localId, provenance: { kind: 'non_dependent', source: 'external' } });
    stored.push(row.persisted);
  }), Promise.resolve());
  if (home === 'is silent') await vi.waitFor(() => expect(unanswered).toEqual(['answer-1']), { timeout: 20_000 });
  first.scope.handoverSaves ??= new Set();
  first.scope.handoverSaves.add(() => answers);
  const startedAt = Date.now();
  await saveHostedSessionForHandover(first.scope);
  expect(unanswered).toEqual(home === 'is silent' ? ['answer-1'] : []);

  // Well inside the host's 10 s to end.
  expect(Date.now() - startedAt).toBeLessThan(5_000);

  // Each row was stored before its write returned, so the next process finds it here.
  expect(stored).toEqual([true, true, true]);
  resetSessionClientDurableMutationOutboxStateForTests();
  const received: string[] = [];
  const next = openHost(sessionId, 'answers', received);
  await vi.waitFor(async () => {
    await next.client.flush();
    expect(received).toHaveLength(3);
  }, { timeout: 20_000 });
  expect(received).toEqual(['answer-1', 'answer-2', 'answer-3']);
}, 60_000);

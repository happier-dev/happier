import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { createSessionScopedSocketConnection } from '@/api/session/sockets';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createInitialHostRuntimeActivityMutation } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import type { Session } from '@/api/types';
import { FeaturesResponseSchema } from '@happier-dev/protocol';

vi.mock('axios');
const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

const serverUrl = 'https://acp-socket-proof.example.test';

type Deferred<T> = { promise: Promise<T>; resolve(value: T): void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => { resolve = res; });
  return { promise, resolve };
}

describe('Home-away pending input socket composition', () => {
  const clients: ApiSessionClient[] = [];
  afterEach(async () => {
    await Promise.all(clients.splice(0).map(client => client.close()));
    vi.resetAllMocks();
  });

  it('opens the Session socket after birth commits and delivers one pending App message', async () => {
    const slug = 'home-away';
    const session = createPlainSessionFixture({ id: `${slug}-home-away-proof` });
    const row = createSessionRecordFixture({ id: session.id, encryptionMode: 'plain', metadataLayoutVersion: 0,
      metadata: JSON.stringify(session.metadata), metadataVersion: session.metadataVersion, share: null });
    vi.mocked(axios.get).mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/auth/ping') return { status: 200, data: {} };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', status: 'current' } };
      if (path === `/v2/sessions/${row.id}`) return { status: 200, data: { session: row } };
      return { status: 404, data: {} };
    });
    const socket = createApiSessionSocketStub({ connected: false });
    mockIo.mockImplementation(() => socket);
    const birth = deferred<boolean>();
    const client = new ApiSessionClient('tok', session, {
      localMachineId: 'machine-1',
      metadataAuthority: { kind: 'owner', credentials: { token: 'tok', encryption: null } },
      initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
        sessionId: session.id, agentRuntimeApplicability: 'supported',
      })],
      sessionBirth: { ready: birth.promise, cancel: vi.fn() },
      getServerFeaturesSnapshot: () => ({ status: 'ready' as const, features: FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: `${slug}-socket-proof-home` } } }) }),
      transport: {
        serverId: `${slug}-socket-proof-home`, serverUrl,
        createSessionSocketTransport: ({ sessionId, machineId }) => {
          const connection = createSessionScopedSocketConnection({ token: 'tok', serverUrl, sessionId, machineId });
          return connection;
        },
      },
    });
    clients.push(client);
    const received: string[] = [];
    client.on('user-message', message => {
      if (message.content.type === 'text') received.push(message.content.text);
    });

    // Home initially refuses. The Agent is open locally, but the Session socket
    // remains behind the birth gate until Home answers and birth commits.
    await Promise.resolve();
    expect(socket.connect).not.toHaveBeenCalled();
    birth.resolve(true);
    await vi.waitFor(() => expect(socket.connect).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(socket.getHandlers('update')).toHaveLength(1));

    socket.trigger('update', {
      id: 'pending-update-1', seq: 1, createdAt: 1,
      body: { t: 'new-message', delivery: 'full', sid: session.id,
        message: { id: 'pending-message-1', seq: 1, localId: 'pending-local-1',
          messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'one pending App message' } } },
          createdAt: 1, updatedAt: 1 } },
    });
    await vi.waitFor(() => expect(received).toEqual(['one pending App message']));
  });
});

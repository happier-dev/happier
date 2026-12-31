import axios from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { configuration } from '@/configuration';
import { bindApiSessionSocketPairMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createMockSession } from '@/testkit/backends/sessionFixtures';
import { removeTestServerProfile, seedTestServerProfile } from '@/testkit/serverProfiles';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';

import { ApiClient } from './api';
import type { ApiSessionClient } from './session/sessionClient';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));
vi.mock('@/api/connection/createLoopbackReadinessProbe', () => ({
  createLoopbackReadinessProbe: () => async () => ({ status: 'ready' as const }),
  createLoopbackHomeIdentityProbe: () => async () => ({ status: 'ready' as const }),
}));

let client: ApiSessionClient | null = null;
beforeEach(() => {
  mockIo.mockReset();
  bindApiSessionSocketPairMock(mockIo, { userSocket: createApiSessionSocketStub({ id: 'user' }),
    sessionSocket: createApiSessionSocketStub({ id: 'session' }) });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
});
afterEach(async () => {
  await client?.close();
  client = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('finds the shared Project and Team of a running Session whose Home this computer saved under its own name', async () => {
  const homeId = 'srv_shared_project_home';
  const profile = await seedTestServerProfile({ id: configuration.activeServerId, homeId, serverUrl: configuration.serverUrl });
  try {
    // Folders name the Home by its identity, not by the name this computer gave it.
    expect(homeId).not.toBe(configuration.activeServerId);
    const rows = [createPlainProjectAccountRefRow({ id: 'folder', serverId: homeId, machineId: 'machine', rootPath: '/repo', createdAtMs: 1,
      projectKey: 'project', source: { sourceId: 'source', revision: 1 } })];
    vi.spyOn(axios, 'get').mockImplementation(async url => String(url).endsWith('/v1/account/encryption')
      ? { status: 200, data: { mode: 'plain', updatedAt: 0 } } : { status: 404, data: {} });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => /\/(list|read)$/u.test(url)
      ? projectAccountRowsReadHttpResponse(rows, url, body) : { status: 404, data: {} });
    vi.spyOn(axios, 'request').mockImplementation(async request => String(request.url).includes('/v1/projects/sources/source')
      ? { status: 200, data: { ok: true, canManage: false,
        source: { id: 'source', revision: 1, name: 'Shared', owner: { kind: 'team', teamId: 'team' }, audience: [], createdByAccountId: null },
        sessionDefaults: { revision: 1, defaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 2 } } } } } }
      : { status: 404, data: {} });

    const api = await ApiClient.create({ token: 'ordinary-account-token', encryption: null, credentialProvenance: 'stored_session' });
    client = await api.sessionSyncClient(createMockSession({ id: 'lead', encryptionMode: 'plain', projectKey: 'project',
      metadataLayoutVersion: 1, metadata: { v: 1, machineId: 'machine', path: '/repo' }, agentState: null }),
    { durableMutationDeliveryInitiallyActive: false });

    await new Promise(resolve => setImmediate(resolve));
    // Starting the Session reads nothing for these choices; the first use does.
    expect(vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).endsWith('/v1/account/encryption'))).toHaveLength(0);
    expect(await client.readCurrentManagedDefaults()).toMatchObject({
      primaryTeamId: 'team',
      projectDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 2 } } },
    });
  } finally {
    await removeTestServerProfile(profile);
  }
});

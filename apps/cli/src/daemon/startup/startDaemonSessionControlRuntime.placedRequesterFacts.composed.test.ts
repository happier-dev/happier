import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { createSessionSocketTransport } from '@/api/session/connection/createSessionSocketTransport';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests }
  from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null, io: vi.fn() }));
vi.mock('socket.io-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('socket.io-client')>();
  return { ...actual, io: (...args: Parameters<typeof actual.io>) =>
    boundary.io.getMockImplementation() ? boundary.io(...args) : actual.io(...args) };
});
vi.mock('@/api/connection/createLoopbackReadinessProbe', () => ({
  createLoopbackReadinessProbe: () => async () => ({ status: 'ready' as const }),
}));
// Only Home HTTP and the control listener are substituted. Signed requester
// custody recovery, the daemon dispatcher and capability preparation stay real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; boundary.io.mockReset(); });

it('gives a placed runner its requester’s selected MCP and Pending check-in, holds input while its Home Settings lag, and refuses another person’s Session', async () => {
  const homeServerIdentityId = 'srv_placed_requester';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    homeServerIdentityId,
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeServerIdentityId }),
    accountSettings: { coordinationAutonomousCheckIn: { afterTurns: 9 } },
  });
  const credentials = h.requester.bootstrap.credentials;
  expect(h.requester.bootstrap.attribution.accountId).toBe('requester');
  expect(credentials.token).not.toBe('custodian-token');
  expect(h.tracked.hostedSession).toBeUndefined();
  const localId = 'placed-causal-input';
  const content = { role: 'user', content: { type: 'text', text: 'Reply to the sender' }, meta: {
    happierProvenanceV1: { v: 1, kind: 'host', producer: 'sessionAction' },
    happierInputRequestV1: { v: 1, producer: 'sessionAction', caller: { kind: 'host' },
      sourceSession: { sourceSessionId: 'sender', sourceTurnId: 'turn', via: 'action' },
      replyIntent: { mode: 'wait' }, permission: {} },
  } };
  const readHome = vi.mocked(axios.get).getMockImplementation()!;
  let foreignOwner = false;
  const catalogReaders: unknown[] = [];
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path === `/v2/sessions/${h.sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
      id: h.sessionId, encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine' }),
      dataEncryptionKey: null, share: foreignOwner ? { accessLevel: 'view', canApprovePermissions: false } : null,
    }) } };
    if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
      catalogReaders.push(config?.headers?.Authorization);
      return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } } } };
    }
    if (path.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    if (path.includes('/messages/by-local-id/')) return { status: 200, data: { message: {
      id: 'placed-causal-message', seq: 9, localId, messageRole: 'user', createdAt: 1000, updatedAt: 1000,
      content: { t: 'plain', v: content }, inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
    } } };
    return await readHome(url, config);
  });
  const readDaemonSettings = async (minimumVersion: number | null) => {
    const response = await h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_settings', minimumVersion } });
    if (!response.ok) throw new PluginError(response.error);
    if (response.result.kind !== 'admitted_facts' || response.result.facts.kind !== 'session_settings') {
      throw new Error('Expected the daemon Session settings result');
    }
    return response.result.facts.settings;
  };
  // Observe the response at the actual daemon boundary before asserting the consumer.
  const settingsReads: ReturnType<typeof readDaemonSettings>[] = [];
  const readSettings = (minimumVersion: number | null) => {
    const read = readDaemonSettings(minimumVersion);
    settingsReads.push(read);
    void read.catch(() => undefined);
    return read;
  };
  const readMcp = () => h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'selected_mcp' } });
  expect(await h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_home' } }))
    .toMatchObject({ ok: true, result: { facts: { homeServerIdentityId } } });
  expect(await readMcp()).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
    kind: 'selected_mcp', mcpServers: {}, mcpServerIdentities: {}, mcpToolApprovalSettings: {},
  } } });
  expect(catalogReaders).toEqual([`Bearer ${credentials.token}`]);
  const initialProtectedSessionSettings = await readSettings(null);
  const sessionSocket = createApiSessionSocketStub({ connected: true });
  const userSocket = createApiSessionSocketStub({ connected: true });
  bindApiSessionSocketMock(boundary.io, sessionSocket);
  const serverUrl = h.requester.bootstrap.serverHttpBaseUrl;
  const features = FeaturesResponseSchema.parse({
    features: { sessions: { enabled: true, autonomousExchange: { enabled: true } } },
    capabilities: { session: { pendingInput: { protocolVersion: 1 } } },
  });
  const fetchHome = globalThis.fetch;
  vi.stubGlobal('fetch', async (request: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') return Response.json(features);
    return await fetchHome(request, init);
  });
  resetActiveAccountSettingsSnapshotForTests();
  onTestFinished(() => resetActiveAccountSettingsSnapshotForTests());
  const client = new ApiSessionClient(credentials.token, createPlainSessionFixture({ id: h.sessionId,
    pendingCount: 1, pendingVersion: 3, latestTurnStatus: 'in_progress' }), {
    localMachineId: 'machine', authenticatedAccountId: 'requester',
    metadataAuthority: { kind: 'owner', credentials, readCurrentCredentials: async () => credentials },
    initialProtectedSessionSettings, readProtectedSessionSettings: readSettings,
    getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
    transport: { serverId: h.requester.bootstrap.attribution.serverId, serverUrl,
      createAccountUpdatesSocket: () => userSocket,
      createSessionSocketTransport: binding => createSessionSocketTransport({ ...binding, token: credentials.token,
        serverUrl, accessKeyBinding: 'preestablished' }) },
  });
  onTestFinished(() => client.close());
  const settleEvent = 'session-pending-admission-settlement-v1';
  sessionSocket.emitWithAck.mockImplementation(async (event: string) => {
    if (event === settleEvent) return { v: 1, result: { status: 'alreadyAccepted', localId } };
    throw new Error('Unexpected protected runner socket event');
  });
  expect(getActiveAccountSettingsSnapshot()).toBeNull();
  expect(initialProtectedSessionSettings).toMatchObject({ coordinationAutonomousCheckIn: { afterTurns: 9 } });
  const reconcile = () => client.reconcileSessionInputForProviderDispatch({ localId, signal: h.signal });
  await vi.waitFor(async () => await expect(reconcile()).resolves.toBe('admitted'));
  expect(sessionSocket.emitWithAck).toHaveBeenCalledWith(settleEvent, expect.objectContaining({
    decision: expect.objectContaining({ kind: 'admit', validation: expect.objectContaining({ autonomousCheckIn: { afterTurns: 9 } }) }),
  }));

  // Home announces a newer Settings version than it serves yet: the daemon's
  // read must refuse with its typed cause, never an untyped stale failure.
  const settingsVersion = initialProtectedSessionSettings.settingsVersion + 1;
  sessionSocket.emitWithAck.mockClear();
  const readsBefore = settingsReads.length;
  userSocket.trigger('update', { id: 'foreign-settings', seq: 1, createdAt: 1,
    body: { t: 'account-settings-changed', settingsVersion } });
  await vi.waitFor(() => expect(settingsReads.length).toBeGreaterThan(readsBefore));
  await expect(settingsReads[readsBefore]).rejects.toMatchObject({ code: 'requester_admitted_facts_unavailable' });
  await vi.waitFor(async () => await expect(reconcile()).rejects.toMatchObject({
    code: 'requester_admitted_facts_unavailable', retryable: true,
  }));
  expect(sessionSocket.emitWithAck).not.toHaveBeenCalledWith(settleEvent, expect.anything());
  // Selected MCP reads the Session row on each read and refuses another person's Session.
  foreignOwner = true;
  expect(await readMcp()).toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  expect(catalogReaders).toHaveLength(1);
}, 60_000);

import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// Only Home HTTP and the control listener are substituted. Signed requester
// custody recovery, the daemon dispatcher and capability preparation stay real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; });

it('produces requester facts for a separate placed Session runner and refuses another person’s Session', async () => {
  const homeServerIdentityId = 'srv_placed_requester';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    homeServerIdentityId,
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeServerIdentityId }),
  });
  expect(h.requester.bootstrap.attribution.accountId).toBe('requester');
  expect(h.tracked.hostedSession).toBeUndefined();
  expect(h.requester.bootstrap.credentials.token).not.toBe('custodian-token');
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
    return await readHome(url, config);
  });
  const read = () => h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'selected_mcp' } });
  // Control: this very runner already holds the admitted requester/Home binding.
  expect(await h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_home' } }))
    .toMatchObject({ ok: true, result: { facts: { homeServerIdentityId } } });
  const facts = await read();
  expect(facts).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
    kind: 'selected_mcp', mcpServers: {}, mcpServerIdentities: {}, mcpToolApprovalSettings: {},
  } } });
  expect(catalogReaders).toEqual([`Bearer ${h.requester.bootstrap.credentials.token}`]);
  foreignOwner = true;
  expect(await read()).toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  expect(catalogReaders).toHaveLength(1);
});

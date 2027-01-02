import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { isHomeReconnectInterruption } from '@/api/client/retryHomeOperation';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// Only Home HTTP and the control listener are substituted. Signed requester
// custody recovery, the daemon dispatcher and capability preparation stay real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; });


it('reads a selected Role using only the tracked Session requester and refuses a shared Session view', async () => {
  const homeServerIdentityId = 'srv_placed_roles';
  const roleId = 'requester-role';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    homeServerIdentityId,
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeServerIdentityId }),
  });
  const readHome = vi.mocked(axios.get).getMockImplementation()!;
  const readers: unknown[] = [];
  let shared = false;
  let away = false;
  const role = { ...BUILT_IN_ROLES_V1.builder, instructions: 'Requester instructions' };
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (away) throw new axios.AxiosError('read ECONNRESET', 'ECONNRESET');
    if (path === `/v2/sessions/${h.sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
      id: h.sessionId, encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine' }),
      dataEncryptionKey: null, share: shared ? { accessLevel: 'view', canApprovePermissions: false } : null,
    }) } };
    if (path === `/v1/artifacts/${roleId}`) {
      readers.push(config?.headers?.Authorization);
      return { status: 200, data: { id: roleId, ownerAccountId: 'requester', access: 'owner', encryptionMode: 'plain',
        publicAudience: 'none', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ kind: 'role.v1' }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(role) }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      } };
    }
    return await readHome(url, config);
  });
  const demand = { kind: 'role_sources' as const, roleIds: [roleId] };
  const read = () => h.dispatch({ kind: 'admitted_facts.read', demand });
  expect(h.requester.bootstrap.credentials.token).not.toBe('custodian-token');
  expect(await read()).toMatchObject({ ok: true, result: { facts: { kind: 'role_sources', inventory: {
    // A Role saved with plain text is read as one inline part.
    status: 'ready', entries: [{ roleId, role: { ...role,
      instructions: [{ id: 'inline', kind: 'inline', scope: 'session', text: role.instructions }] } }], diagnostics: [],
  } } } });
  expect(readers).toEqual([`Bearer ${h.requester.bootstrap.credentials.token}`]);
  // A Home that is away for a moment has refused nothing: the runner asks again when it is back.
  away = true;
  await expect(read()).rejects.toSatisfy(isHomeReconnectInterruption);
  away = false;
  expect(await read()).toMatchObject({ ok: true });
  expect(readers).toHaveLength(2);
  shared = true;
  expect(await read()).toMatchObject({ ok: false, error: { code: 'requester_admitted_facts_unavailable' } });
  expect(readers).toHaveLength(2);
});

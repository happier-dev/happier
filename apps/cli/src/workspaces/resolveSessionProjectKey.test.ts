import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { withdrawActiveProjectAccountRowsSnapshot } from './projectAccountRows';
import { createSessionBirthProjectLookup, resolveSessionProjectKey } from './resolveSessionProjectKey';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { reloadConfiguration } from '@/configuration';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { mergeSessionMetadataForStartup } from '@/agent/runtime/mergeSessionMetadataForStartup';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createPlainProjectAccountRefRow, mockProjectAccountRowsHttpBoundary } from './projectAccountRows.testkit';

import { accountSettingsParse, createScmCapabilities } from '@happier-dev/protocol';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

const serverId = 'association-home';
const input = { credentials: { token: 'association-token', encryption: null }, serverId, machineId: 'machine', directory: '/repo',
  metadata: { workspaceId: 'checkout', projectId: 'project', path: '/repo' } };
const workspaceRef = { id: 'checkout', serverId, machineId: 'machine', rootPath: '/repo', projectKey: 'project', createdAtMs: 1 };
function readRows(refs = [workspaceRef]) {
  return mockProjectAccountRowsHttpBoundary(refs.map(ref => createPlainProjectAccountRefRow(ref, 1)));
}
afterEach(() => { vi.restoreAllMocks(); withdrawActiveProjectAccountRowsSnapshot(); });
it('resolves the exact Account workspace reference and Project key', async () => {
  readRows();
  await expect(resolveSessionProjectKey(input)).resolves.toMatchObject({ kind: 'resolved', projectKey: 'project', workspaceRef });
});
it('retains an explicit accepted checkout for subdirectory births and changed sandbox paths', async () => {
  readRows();
  await expect(resolveSessionProjectKey({ ...input, machineId: 'sandbox', directory: '/container/subdir' }))
    .resolves.toMatchObject({ kind: 'resolved', projectKey: 'project', workspaceRef });
});
it('checks a legacy Project marker against the accepted exact-directory ref instead of treating the marker as authority', async () => {
  readRows();
  await expect(resolveSessionProjectKey({ ...input, metadata: { projectId: 'project' } }))
    .resolves.toMatchObject({ kind: 'resolved', projectKey: 'project', workspaceRef });
  await expect(resolveSessionProjectKey({ ...input, directory: undefined, metadata: { projectId: 'project' } }))
    .resolves.toEqual({ kind: 'pending', reason: 'project_association_unavailable' });
});
it('resolves a directory-only Session through its exact Account checkout', async () => {
  readRows();
  const metadata = buildCommittedLaunchMetadata({ directory: '/repo', options: { machineId: 'machine', memoryEnabled: true } });
  expect(metadata).not.toHaveProperty('workspaceId');
  expect(metadata).not.toHaveProperty('projectId');
  await expect(resolveSessionProjectKey({ ...input, metadata })).resolves.toMatchObject({
    kind: 'resolved', projectKey: 'project', workspaceRef,
  });
});
it('resolves the local Home profile to the portable Account checkout identity', async () => {
  await withTempDir('happier-session-project-home-', async home => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
    env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
    reloadConfiguration();
    try {
      const profile = await addServerProfile({ name: 'local-project-profile', serverUrl: 'https://project-home.example.test',
        webappUrl: 'https://project-home.example.test', use: true });
      const homeId = 'srv_sessionctx_home';
      await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact', descriptor: {
        v: 1, homeServerIdentityId: homeId, canonicalServerUrl: profile.serverUrl, revision: 1,
        endpoints: [{ kind: 'https', url: profile.serverUrl }],
      } });
      const ref = { ...workspaceRef, serverId: homeId };
      readRows([ref]);
      for (const metadata of [input.metadata, { path: '/repo' }]) {
        await expect(resolveSessionProjectKey({ ...input, serverId: profile.id, metadata })).resolves.toMatchObject({
          kind: 'resolved', projectKey: 'project', workspaceRef: ref,
        });
      }
    } finally { env.restore(); reloadConfiguration(); }
  });
});
it.each(['/repo/child', '/repo-sibling', '/outside'])('does not invent an association by containment: %s', async directory => {
  readRows();
  await expect(resolveSessionProjectKey({ ...input, directory, metadata: {} })).resolves.toEqual({ kind: 'none' });
});
it('uses the platform-aware exact-root owner for Windows spelling and rejects sibling prefixes', async () => {
  readRows([{ ...workspaceRef, rootPath: 'C:\\Work\\Repo' }]);
  await expect(resolveSessionProjectKey({ ...input, directory: 'c:/work/repo/', metadata: {} })).resolves.toMatchObject({
    kind: 'resolved', projectKey: 'project',
  });
  await expect(resolveSessionProjectKey({ ...input, directory: 'c:/work/repo2', metadata: {} })).resolves.toEqual({ kind: 'none' });
});
it('returns none without a directory or association without reading the Account', async () => {
  const request = readRows();
  await expect(resolveSessionProjectKey({ ...input, directory: undefined, metadata: {} })).resolves.toEqual({ kind: 'none' });
  expect(request).not.toHaveBeenCalled();
});
it('keeps an ambiguous exact-checkout association pending', async () => {
  readRows([workspaceRef, { ...workspaceRef, id: 'second-checkout' }]);
  await expect(resolveSessionProjectKey({ ...input, metadata: {} })).resolves.toEqual({
    kind: 'pending', reason: 'project_association_unavailable',
  });
});
it('reads the Project of the folder a moved Session starts in while Home still names the one it left', async () => {
  const moved = mergeSessionMetadataForStartup({ mode: 'attach', nowMs: 2, attachMetadataIdentityPolicy: 'replace_with_runtime_identity',
    current: createTestMetadata({ path: '/repo', machineId: 'machine', workspaceId: 'checkout', projectId: 'project' }),
    next: createTestMetadata({ path: '/moved', machineId: 'machine-2' }) });
  const start = { ...input, machineId: 'machine-2', directory: '/moved', metadata: moved, admittedProjectKey: 'project' };
  const target = { ...workspaceRef, id: 'moved-checkout', machineId: 'machine-2', rootPath: '/moved', projectKey: 'other-project' };
  readRows([workspaceRef, target]);
  await expect(resolveSessionProjectKey(start)).resolves.toMatchObject({
    kind: 'resolved', projectKey: 'other-project', workspaceRef: target,
  });
  withdrawActiveProjectAccountRowsSnapshot();
  readRows();
  await expect(resolveSessionProjectKey(start)).resolves.toEqual({ kind: 'none' });
});
it('keeps an accepted checkout pending when Home names another Project for it', async () => {
  readRows();
  await expect(resolveSessionProjectKey({ ...input, admittedProjectKey: 'other-project' }))
    .resolves.toEqual({ kind: 'pending', reason: 'project_association_unavailable' });
});
it.each([{ workspaceId: 'checkout', projectId: 'other' },
  { workspaceId: 'missing', projectId: 'project' }])('keeps incomplete or mismatched association pending: %j', async metadata => {
  readRows();
  await expect(resolveSessionProjectKey({ ...input, metadata })).resolves.toEqual({ kind: 'pending', reason: 'project_association_unavailable' });
});
it('does not treat an unreadable Account association as none', async () => {
  readRows().mockRejectedValue(new Error('network_unavailable'));
  await expect(resolveSessionProjectKey(input)).resolves.toEqual({ kind: 'pending', reason: 'project_association_unavailable' });
});
it.each([
  [503, 'preparation_pending', 'unavailable', true],
  [403, 'attachment_unavailable', 'locked', false],
] as const)('preserves Home read classification instead of hiding HTTP %s as association ambiguity', async (status, code, reason, retryable) => {
  readRows().mockResolvedValue({ status, data: { error: 'PRIVATE_RESPONSE' } });
  await expect(resolveSessionProjectKey(input)).rejects.toMatchObject({
    code, reason, cause: { classification: { statusCode: status, retryable } },
  });
});
it('keeps a timed-out Home association read in the existing retryable preparation path', async () => {
  readRows().mockRejectedValue(Object.assign(new Error('private HTTP request'), { code: 'ECONNABORTED' }));
  await expect(resolveSessionProjectKey(input)).rejects.toMatchObject({
    code: 'preparation_pending', reason: 'unavailable', cause: { classification: { retryable: true } },
  });
});
it('uses the admitted absence only while the birth is pending and Home is away', async () => {
  const request = readRows();
  let pending = true;
  const startup = {
    ...input,
    readPendingBirthProjectPlacement: () => pending ? { projectKey: null } : undefined,
  };
  const away = Object.assign(new Error('Home away'), { code: 'ECONNREFUSED' });
  request.mockRejectedValueOnce(away);
  await expect(resolveSessionProjectKey(startup)).resolves.toEqual({ kind: 'none' });
  await expect(resolveSessionProjectKey(startup)).resolves.toMatchObject({ kind: 'resolved', projectKey: 'project' });
  pending = false;
  request.mockRejectedValueOnce(away);
  await expect(resolveSessionProjectKey(startup)).rejects.toMatchObject({ code: 'preparation_pending' });
});

it('keeps required Project context pending when Home is away and identifies the Project', async () => {
  readRows().mockRejectedValue(Object.assign(new Error('Home away'), { code: 'ECONNREFUSED' }));
  await expect(resolveSessionProjectKey({
    ...input,
    readPendingBirthProjectPlacement: () => ({ projectKey: 'required-project', workspaceId: 'checkout' }),
  })).rejects.toMatchObject({ code: 'preparation_pending', message: expect.stringContaining('required-project') });
});

it('does not use a pending birth decision to override Home authorization', async () => {
  readRows().mockResolvedValue({ status: 403, data: {} });
  await expect(resolveSessionProjectKey({
    ...input, readPendingBirthProjectPlacement: () => ({ projectKey: null }),
  })).rejects.toMatchObject({ code: 'attachment_unavailable', reason: 'locked' });
});
it('preserves cancellation rather than converting it to pending', async () => {
  const controller = new AbortController();
  const reason = new Error('cancelled');
  readRows().mockImplementation(async () => { controller.abort(reason); throw reason; });
  await expect(resolveSessionProjectKey({ ...input, signal: controller.signal })).rejects.toBe(reason);
});

function birthLookup(isCurrent = async () => true) {
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`;
  const serverHttpBaseUrl = 'https://requester.example.test';
  const credentials = { token, encryption: null, requesterSessionCredentialScope: { serverId, serverHttpBaseUrl } };
  const operationContext = createInvocationSavedSecretOperationContextV1({
    credentials, serverHttpBaseUrl, isCurrent,
    snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
  });
  const lookup = createSessionBirthProjectLookup({ credentials, operationContext, serverId, machineId: 'machine' });
  return { lookup, credentials, operationContext };
}

it('shares the exact requester checkout lookup with plugin admission and withholds a stale placement', async () => {
  const requests = readRows();
  let current = true;
  const { lookup } = birthLookup(async () => current);
  await expect(lookup.readAssociation('/repo')).resolves.toMatchObject({ kind: 'resolved', projectKey: 'project', workspaceRef });
  await expect(lookup.readPlacement('/repo', async () => ({ kind: 'not_a_repository' }))).resolves.toEqual({
    projectKey: 'project', workspaceId: 'checkout',
  });
  expect(requests).toHaveBeenCalledTimes(1);
  expect(requests.mock.calls[0]?.[0]).toBe('https://requester.example.test/v1/account/project-rows/list');
  current = false;
  await expect(lookup.readPlacement('/repo', async () => ({ kind: 'not_a_repository' }))).resolves.toBeUndefined();
});

it('uses the retained exact SCM root for birth from a subdirectory without a second Project read', async () => {
  const requests = readRows();
  const { lookup } = birthLookup();
  await expect(lookup.readAssociation('/repo/child')).resolves.toEqual({ kind: 'none' });
  await expect(lookup.readPlacement('/repo/child', async () => ({
    kind: 'inspected',
    location: {
      backendId: 'git', mode: '.git', capabilities: createScmCapabilities(),
      inspection: { rootPath: '/repo' }, checkoutDiscovery: [], checkoutProviderKinds: [],
    },
  }))).resolves.toEqual({ projectKey: 'project', workspaceId: 'checkout' });
  expect(requests).toHaveBeenCalledTimes(1);
});

it('admits no Project for an unmatched directory or an inspected, unregistered repository', async () => {
  const requests = readRows();
  const { lookup } = birthLookup();
  await expect(lookup.readPlacement('/other', async () => ({ kind: 'not_a_repository' }))).resolves.toBeUndefined();
  expect(requests).not.toHaveBeenCalled();
  await expect(lookup.readAssociation('/other')).resolves.toEqual({ kind: 'none' });
  await expect(lookup.readPlacement('/other', async () => ({ kind: 'undetermined' }))).resolves.toBeUndefined();
  await expect(lookup.readPlacement('/other', async () => ({
    kind: 'inspected',
    location: {
      backendId: 'git', mode: '.git', capabilities: createScmCapabilities(),
      inspection: { rootPath: '/other' }, checkoutDiscovery: [], checkoutProviderKinds: [],
    },
  }))).resolves.toEqual({ projectKey: null });
  await expect(lookup.readPlacement('/other', async () => ({ kind: 'not_a_repository' }))).resolves.toEqual({ projectKey: null });
});

it('admits no Project without asking for the repository when the Account has no checkouts', async () => {
  readRows([]);
  let current = true;
  const { lookup } = birthLookup(async () => current);
  await expect(lookup.readAssociation('/repo/child')).resolves.toEqual({ kind: 'none' });
  const undetermined = async () => ({ kind: 'undetermined' as const });
  await expect(lookup.readPlacement('/repo/child', undetermined)).resolves.toEqual({ projectKey: null });
  current = false;
  await expect(lookup.readPlacement('/repo/child', undetermined)).resolves.toBeUndefined();
});

it('does not borrow a lookup from a different bearer or Home', async () => {
  const requests = readRows();
  const { credentials, operationContext } = birthLookup();
  for (const mismatch of [{ credentials: { ...credentials, token: input.credentials.token }, serverId },
    { credentials, serverId: 'other-home' }]) {
    const lookup = createSessionBirthProjectLookup({ ...mismatch, operationContext, machineId: 'machine' });
    await expect(lookup.readPlacement('/repo', async () => ({ kind: 'not_a_repository' }))).resolves.toBeUndefined();
  }
  expect(requests).not.toHaveBeenCalled();
});

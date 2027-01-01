import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import type { ManagedConnectionState } from '@happier-dev/connection-supervisor';
import { currentWorkspaceSource, runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { openProjectRequestSetupsV1, readProjectRequestRowsScopeV1, selectProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { PROJECT_SETUP_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/projects/projectSetupV1';
import { withTempDir } from '@/testkit/fs/tempDir';
import { mockProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { prepareProjectAgentLaunch } from './projectAgentLaunch';

afterEach(() => { vi.restoreAllMocks(); });

const row = (id: string, machineId: string, rootPath: string) => ({ id, serverId: 'home-a', machineId, rootPath, createdAtMs: 1, projectKey: `project-${id}` });

function startupHome(token: string) {
  const rows = mockProjectAccountRowsHttpBoundary([]);
  let state: ManagedConnectionState = { phase: 'online', reason: null, attempt: 0, nextRetryAt: null,
    lastConnectedAt: 1, lastDisconnectedAt: null, lastErrorMessage: null };
  const listeners = new Set<(value: ManagedConnectionState) => void>();
  const setState = (next: ManagedConnectionState) => {
    state = next;
    for (const listener of listeners) listener(next);
  };
  const controller = new AbortController();
  const input = { cwd: '/work/start', machineId: 'machine-a', serverId: 'home-a', serverHttpBaseUrl: 'https://home.example',
    account: { credentials: { token, encryption: null } }, signal: controller.signal,
    homeConnection: {
      read: () => state,
      subscribe(listener: (value: ManagedConnectionState) => void) {
        listeners.add(listener);
        listener(state);
        return () => { listeners.delete(listener); };
      },
    } };
  return { rows, input, controller,
    disconnect: () => setState({ ...state, phase: 'offline', reason: 'transport_disconnect', lastDisconnectedAt: 2 }),
    reconnect: () => setState({ ...state, phase: 'online', reason: null, lastConnectedAt: 3 }),
  };
}

it.each(['Project rows', 'Account encryption mode'] as const)('continues a start after losing Home during %s', async cut => {
  const home = startupHome(`startup-${cut}`);
  const disconnected = Promise.withResolvers<void>();
  const request = cut === 'Project rows' ? home.rows : vi.mocked(axios.get);
  request.mockImplementationOnce(async () => {
    home.disconnect();
    disconnected.resolve();
    throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  });
  const launched = prepareProjectAgentLaunch(home.input);
  await Promise.race([disconnected.promise, launched.then(outcome => { throw new Error(JSON.stringify(outcome)); })]);
  home.reconnect();
  await expect(launched).resolves.toEqual({ kind: 'notAssociated' });
});

it.each(['Project rows', 'Account encryption mode'] as const)('continues a start after an unnamed HTTP 503 from %s', async cut => {
  const home = startupHome(`startup-proxy-${cut}`);
  const disconnected = Promise.withResolvers<void>();
  const request = cut === 'Project rows' ? home.rows : vi.mocked(axios.get);
  request.mockImplementationOnce(async () => {
    home.disconnect();
    disconnected.resolve();
    return { status: 503, data: {} };
  });
  const launched = prepareProjectAgentLaunch(home.input);
  try {
    await Promise.race([disconnected.promise, launched]);
    home.reconnect();
    await expect(launched).resolves.toEqual({ kind: 'notAssociated' });
  } finally { home.controller.abort(); }
});

it.each(['Project rows', 'Account encryption mode'] as const)('returns a named HTTP 503 from %s without waiting', async cut => {
  const home = startupHome(`startup-named-refusal-${cut}`);
  const request = cut === 'Project rows' ? home.rows : vi.mocked(axios.get);
  request.mockResolvedValueOnce({ status: 503, data: { error: 'guest_admission_unavailable' } });
  try {
    await expect(prepareProjectAgentLaunch(home.input)).resolves.toMatchObject({
      kind: 'refused', code: 'guest_admission_unavailable',
    });
    expect(request).toHaveBeenCalledOnce();
  } finally { home.controller.abort(); }
});

it('returns the original Home refusal when Project rows are denied', async () => {
  const home = startupHome('startup-refusal');
  home.rows.mockResolvedValueOnce({ status: 403, data: { error: 'credential_scope_denied', authorizationRefusal: 'verification_purpose' } });
  await expect(prepareProjectAgentLaunch(home.input)).resolves.toMatchObject({ kind: 'refused', code: 'credential_scope_denied',
    failureCause: { phase: 'project_rows.read', httpStatus: 403, errorCode: 'credential_scope_denied', nativeErrorReason: 'verification_purpose' } });
});

it('keeps the start pending while Home is away and settles on Stop', async () => {
  const home = startupHome('startup-stopped');
  const disconnected = Promise.withResolvers<void>();
  home.rows.mockImplementationOnce(async () => {
    home.disconnect();
    disconnected.resolve();
    throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  });
  const launched = prepareProjectAgentLaunch(home.input);
  await Promise.race([disconnected.promise, launched.then(outcome => { throw new Error(JSON.stringify(outcome)); })]);
  await new Promise<void>(resolve => setImmediate(resolve));
  home.controller.abort();
  await expect(launched).resolves.toEqual({ kind: 'refused', code: 'cancelled' });
  expect(home.rows).toHaveBeenCalledTimes(1);
});

it.each(['a folder of its own', 'a folder they set up themselves', 'a folder whose setup their device couldn\'t open', 'a folder that is no Project of theirs'] as const)('starts a background Run of an encrypted guest on a shared computer in %s', async folder => {
  await withTempDir('guest-run-project-', async rootPath => {
    const refs = [row('elsewhere', 'machine-other', '/work/elsewhere'), ...(folder === 'a folder that is no Project of theirs' ? [] : [row('here', 'machine-a', rootPath)])];
    const setsUp = folder === 'a folder they set up themselves' || folder === 'a folder whose setup their device couldn\'t open';
    const organizations = setsUp ? [{ key: { kind: 'project-organization' as const, serverId: 'home-a', projectKey: 'project-here' },
      value: { setupContent: { artifactId: 'own-setup', headerVersion: 1, bodyVersion: 2 } } }] : [];
    // The Home holds the guest's rows sealed; this computer has no key for them.
    const home = mockProjectAccountRowsHttpBoundary(refs.map(ref => ({ key: { kind: 'workspace-ref', serverId: ref.serverId, id: ref.id },
      revision: 0, content: { t: 'encrypted', c: 'c2VhbGVk' } })));
    const actionId = 'execution.run.start';
    const sent = readProjectRequestRowsScopeV1(actionId, {}, 'machine-a')?.kind === 'projects' ? await openProjectRequestSetupsV1(actionId, selectProjectRequestRowsV1({ workspaceRefs: refs, organizations }, 'machine-a'),
      async artifactId => folder === 'a folder they set up themselves' ? { artifactId, header: { kind: PROJECT_SETUP_ARTIFACT_KIND_V1 }, revision: { headerVersion: 1, bodyVersion: 2 },
        body: JSON.stringify({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1, setupOverrides: { version: 1, environmentVariables: [{ name: 'REGION', kind: 'config', required: true }] } }) } : null) : null;
    const requester = { accountId: 'guest', serverId: 'home-a', accountEncryptionMode: 'e2ee' as const, isCurrent: async () => true };
    const authorization = { ...ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-root', binding: { accountId: 'guest',
      authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: 'home-identity', machineId: 'machine-a', custodianAccountId: 'owner',
      installationId: 'installation-a', actionId, requestId: 'guest-run', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine-a' }, accountEncryptionMode: 'e2ee' } }),
      requesterAccountProjection: { ...requester, projectRequestRows: sent && { sent, current: sent.workspaceRefs }, readArtifact: async () => null,
        projectAccountRowCipher: { open: () => { throw Object.assign(new Error('closed on this computer'), { code: 'requester_account_material_unavailable' }); } } },
      requesterHttpProjection: { ...requester, serverIdentityId: 'home-identity', serverHttpBaseUrl: 'https://home.example',
        createRequestHeaders: async () => ({}) } } satisfies ExternalActionExecutionAuthorizationV1;

    const source = currentWorkspaceSource();
    const manifestReads: string[] = [];
    const prepared = await runWithWorkspaceSource({ ...source, readFile: path => {
      if (path.endsWith(join('.happier', 'project.json'))) manifestReads.push(path);
      return source.readFile(path);
    } }, () => prepareProjectAgentLaunch({ cwd: rootPath, machineId: 'machine-a', serverId: 'home-a', successHomeDir: rootPath,
      serverHttpBaseUrl: 'https://home.example', account: { authorization, effectActionId: actionId }, configEnvironment: { REGION: 'eu' } }));
    if (prepared.kind === 'prepared') expect.soft(manifestReads).toHaveLength(1);

    // What the guest saved for their Project holds here too, and a setup that didn't come along starts nothing.
    expect(prepared).toMatchObject(folder === 'a folder they set up themselves'
      ? { kind: 'prepared', outcome: { plan: { manifest: { environmentVariables: [{ name: 'REGION' }] } } } }
      : folder === 'a folder whose setup their device couldn\'t open' ? { kind: 'refused' } : folder === 'a folder of its own'
      ? { kind: 'prepared', outcome: { plan: { project: { projectId: 'project-here' } } } } : { kind: 'notAssociated' });
    expect(home).not.toHaveBeenCalled();
  });
});

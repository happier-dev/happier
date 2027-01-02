import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios, { AxiosHeaders } from 'axios';
import type { ManagedConnectionState } from '@happier-dev/connection-supervisor';
import { currentWorkspaceSource, runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { openProjectRequestSetupsV1, readProjectRequestRowsScopeV1, selectProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { PROJECT_SETUP_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/projects/projectSetupV1';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createPlainProjectAccountRefRow, mockProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { withAdmissionHomeWait } from '@/api/client/silentHomeWait';
import { prepareProjectAgentLaunch } from './projectAgentLaunch';

afterEach(() => { vi.restoreAllMocks(); });

const row = (id: string, machineId: string, rootPath: string) => ({ id, serverId: 'home-a', machineId, rootPath, createdAtMs: 1, projectKey: `project-${id}` });

function startupHome(token: string, stored: unknown[] = []) {
  const rows = mockProjectAccountRowsHttpBoundary(stored);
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

/** Every Home read a start makes once it knows its Project. */
const PROJECT_READS = ['the saved Project', 'its setup', 'its secret references', 'the remembered consent'] as const;
const SETUP_ID = '11111111-1111-4111-8111-111111111111';
type HomeAnswer = () => Promise<unknown>;

/** A start in a folder of a Project. Its chosen Home read gets `answers` first and then the real one. */
async function startInProject(name: string, rootPath: string, cut: typeof PROJECT_READS[number], answers: HomeAnswer[]) {
  await mkdir(join(rootPath, '.happier'), { recursive: true });
  await writeFile(join(rootPath, '.happier/project.json'), JSON.stringify({ version: 1, toolchain: { kind: 'host' },
    environmentVariables: [{ name: 'TOKEN', kind: 'secret', required: false }], workspace: { setup: [{ kind: 'command', command: 'printf setup' }] } }));
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const key = { kind: 'project-organization', serverId: 'home-a', projectKey: 'project-here' };
  const home = startupHome(name, [createPlainProjectAccountRefRow(row('here', 'machine-a', rootPath)), { key, revision: 1,
    content: { t: 'plain', v: { key, value: { setupContent: { artifactId: SETUP_ID, ...revision } } } } }]);
  let calls = 0;
  let projectRowReads = 0;
  const answer = async (read: typeof cut | undefined, real: () => unknown) => {
    if (read !== cut) return await real();
    calls++;
    return await (answers.shift() ?? real)();
  };
  const readRows = home.rows.getMockImplementation()!;
  home.rows.mockImplementation((url, body, config) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/project-trust/read')) return answer('the remembered consent', () => ({ status: 200, data: { status: 'absent' } }));
    // The Project's own row is read twice: for its setup, then for the references of its secrets.
    const read = !path.endsWith('/project-rows/read') ? undefined
      : cut === 'its secret references' && projectRowReads++ === 0 ? 'the saved Project'
      : cut === 'its secret references' ? cut : 'the saved Project';
    return answer(read, () => readRows(url, body, config));
  });
  const readMode = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, headers: {}, data: { mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path !== `/v1/artifacts/${SETUP_ID}`) return await readMode(url, config);
    return await answer('its setup', () => ({ status: 200, data: { id: SETUP_ID, ownerAccountId: 'account-a', access: 'owner', publicAudience: 'none',
      encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ...revision, seq: 1, createdAt: 1, updatedAt: 1,
      header: encodePlainArtifactStoredContent({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1 }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1, setupOverrides: { version: 1, environmentVariables: [{ name: 'TOKEN', kind: 'secret', required: false }] } }) }) } }));
  });
  return { ...home, calls: () => calls, input: { ...home.input, cwd: rootPath, successHomeDir: rootPath, originalEnvironment: {},
    allowMissingProjectInputsForAgent: true as const } };
}
/** The fixture's Project holds steps nobody agreed to yet: its preparation ends with that question. */
const READY = { kind: 'prepared', outcome: { kind: 'pendingApproval', code: 'project_setup_consent_required' } };
const refuseConnection: HomeAnswer = async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); };
const status = (code: number, data: unknown): HomeAnswer => async () => ({ status: code, data });
/** What stands in for a Home while it restarts. */
const restarting: HomeAnswer = async () => ({ status: 503, data: 'Server reload in progress\n', headers: new AxiosHeaders({
  'Content-Type': 'text/plain; charset=utf-8', 'X-Happier-Retry-Reason': 'server_restarting', 'Retry-After': '1' }) });

it.each(['server_restarting', 'database_connection_unavailable'])('goes on after the Home answers its setup with a passing HTTP 503 (%s)', async error => {
  await withTempDir('start-setup-503-', async rootPath => {
    const gone = Promise.withResolvers<void>();
    const home = await startInProject(`setup-${error}`, rootPath, 'its setup', [async () => {
      home.disconnect();
      gone.resolve();
      return { status: 503, data: { error, statusCode: 503 } };
    }]);
    try {
      const launched = prepareProjectAgentLaunch(home.input);
      await Promise.race([gone.promise, launched.then(outcome => { throw new Error(JSON.stringify(outcome)); })]);
      home.reconnect();
      await expect(launched).resolves.toMatchObject(READY);
      expect(home.calls()).toBe(2);
    } finally { home.controller.abort(); }
  });
});

describe.each(PROJECT_READS)('a start whose Home goes away while it reads %s', cut => {
  const inProject = (name: string, answers: HomeAnswer[], run: (home: Awaited<ReturnType<typeof startInProject>>) => Promise<void>) =>
    withTempDir('start-home-away-', async rootPath => {
      const home = await startInProject(`${name}-${cut}`, rootPath, cut, answers);
      try { await run(home); } finally { home.controller.abort(); }
    });
  /** Leaves with the failing read, so a start that only asked again at once would fail too. */
  const leave = (gone: PromiseWithResolvers<void>, home: () => { disconnect(): void }, failure: HomeAnswer): HomeAnswer => async () => {
    home().disconnect();
    gone.resolve();
    return await failure();
  };

  it.each([['a refused connection', refuseConnection], ['HTTP 502', status(502, '<html>')], ['HTTP 503', restarting],
    ['HTTP 504', status(504, '<html>')]] as const)('goes on after %s', async (label, failure) => {
    const gone = Promise.withResolvers<void>();
    let current!: { disconnect(): void };
    await inProject(`away-${label}`, [leave(gone, () => current, failure)], async home => {
      current = home;
      const launched = prepareProjectAgentLaunch(home.input);
      await Promise.race([gone.promise, launched.then(outcome => { throw new Error(JSON.stringify(outcome)); })]);
      home.reconnect();
      await expect(launched).resolves.toMatchObject(READY);
      // Once more after the reconnect; the start then reads the Project's row again for its secret references.
      expect(home.calls()).toBe(cut === 'the saved Project' ? 3 : 2);
    });
  });

  it.each([[401, 'not_authenticated'], [403, 'credential_scope_denied'], [409, 'revision_conflict'], [422, 'invalid_request'],
    // The Artifact's owner names only content that can't be given as final; its other 503s pass.
    [503, cut === 'its setup' ? 'artifact_content_unavailable' : 'guest_admission_unavailable']])('keeps a refusal with HTTP %i final', async (code, error) => {
    await inProject(`refused-${code}`, [status(code, { error })], async home => {
      await expect(prepareProjectAgentLaunch(home.input)).resolves.toMatchObject({ kind: 'refused' });
      expect(home.calls()).toBe(1);
    });
  });

  it('refuses access withdrawn while the Home was away', async () => {
    const gone = Promise.withResolvers<void>();
    let current!: { disconnect(): void };
    await inProject('withdrawn', [leave(gone, () => current, refuseConnection), status(403, { error: 'credential_scope_denied' })], async home => {
      current = home;
      const launched = prepareProjectAgentLaunch(home.input);
      await Promise.race([gone.promise, launched.then(outcome => { throw new Error(JSON.stringify(outcome)); })]);
      home.reconnect();
      // The saved setup's owner names every refusal of its read the same way.
      await expect(launched).resolves.toMatchObject({ kind: 'refused',
        code: cut === 'its setup' ? 'artifact_read_unavailable' : 'credential_scope_denied' });
      expect(home.calls()).toBe(2);
    });
  });

  it('ends at once when the person stops it', async () => {
    const gone = Promise.withResolvers<void>();
    let current!: { disconnect(): void };
    await inProject('stopped', [leave(gone, () => current, refuseConnection)], async home => {
      current = home;
      const launched = prepareProjectAgentLaunch(home.input);
      await Promise.race([gone.promise, launched.then(outcome => { throw new Error(JSON.stringify(outcome)); })]);
      await new Promise<void>(resolve => setImmediate(resolve));
      home.controller.abort();
      await expect(launched).resolves.toEqual({ kind: 'refused', code: 'cancelled' });
      home.reconnect();
      expect(home.calls()).toBe(1);
    });
  });

  it('does not wait without the connection of this Home', async () => {
    await inProject('other-home', [refuseConnection], async home => {
      home.disconnect();
      await expect(prepareProjectAgentLaunch({ ...home.input, homeConnection: undefined })).resolves.toMatchObject({ kind: 'refused' });
      expect(home.calls()).toBe(1);
    });
  });

  it('does not wait when it was typed in a terminal', async () => {
    await inProject('terminal', [refuseConnection], async home => {
      await expect(withAdmissionHomeWait(() => undefined, () => prepareProjectAgentLaunch(home.input))).resolves.toMatchObject({ kind: 'refused' });
      expect(home.calls()).toBe(1);
    });
  });
});

it('starts outside a Project from a terminal without waiting for a Home that is away', async () => {
  const home = startupHome('terminal-outside-project');
  home.disconnect();
  home.rows.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
  await expect(withAdmissionHomeWait(() => undefined, () => prepareProjectAgentLaunch({ ...home.input,
    readAdmittedProjectPlacement: () => ({ projectKey: null }) }))).resolves.toEqual({ kind: 'notAssociated' });
  expect(home.rows).toHaveBeenCalledOnce();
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

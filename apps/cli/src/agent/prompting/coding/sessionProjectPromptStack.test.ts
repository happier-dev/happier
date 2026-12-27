import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { configuration } from '@/configuration';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { createSessionProjectPromptStackPreparation, readCliProjectPromptStackContext, readSessionProjectDesignPrompt, resolveSessionProjectPromptStack } from './sessionProjectPromptStack';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { createPlainProjectAccountRefRow, mockProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { isCurrentDefiniteSessionStartupFailure } from '@/daemon/processSupervision/sessionRunnerRespawn';
import type { ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

const endpointReleases: Array<() => void> = [];

it('reads only same-Home checkout refs and the selected current Project context, even with 1024 unrelated organizations', async () => {
  const serverId = 'remember-home';
  const key = { kind: 'workspace-ref' as const, serverId, id: 'checkout' };
  const organizationKey = { kind: 'project-organization' as const, serverId, projectKey: 'project' };
  const entry = { id: 'project.memory', ref: { kind: 'doc' as const, artifactId: 'memory' }, enabled: true, placement: 'system_append' as const };
  const rows: ProjectAccountRowV1[] = [
    { key, revision: 1, content: { t: 'plain', v: { key, value: { id: 'checkout', serverId, machineId: 'machine',
      rootPath: '/repo', createdAtMs: 1, projectKey: 'project' } } } },
    { key: organizationKey, revision: 3, content: { t: 'plain', v: { key: organizationKey, value: { promptStack: [entry] } } } },
  ];
  for (let index = 0; index < 1024; index++) {
    const unrelated = { kind: 'project-organization' as const, serverId, projectKey: `other-${index}` };
    rows.push({ key: unrelated, revision: 1, content: { t: 'plain', v: { key: unrelated, value: { label: `Other ${index}` } } } });
  }
  rows.push(createPlainProjectAccountRefRow({ id: 'foreign', serverId: 'foreign-home', machineId: 'machine',
    rootPath: '/repo', createdAtMs: 1, projectKey: 'foreign' }));
  rows.push({ key: { kind: 'relationship-graph' }, revision: 1,
    content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { relationships: [] } } } });
  const transport = mockProjectAccountRowsHttpBoundary(rows);
  const input = { serverId, credentials: { token: 'project-token', encryption: null },
    metadata: { workspaceId: 'checkout', projectId: 'project', path: '/repo' }, machineId: 'machine',
  };
  await expect(resolveSessionProjectPromptStack(input)).resolves.toMatchObject({ entries: [{ id: 'project.memory', ref: { serverId } }] });
  expect(transport.mock.calls.map(([, body]) => body)).toEqual([
    { kinds: ['workspace-ref'], serverId }, { key: organizationKey },
  ]);
  rows[1] = { key: organizationKey, revision: 4, content: { t: 'plain', v: { key: organizationKey,
    value: { promptStack: [{ ...entry, id: 'changed-context' }] } } } };
  await expect(resolveSessionProjectPromptStack(input)).resolves.toMatchObject({ entries: [{ id: 'changed-context' }] });
  expect(transport.mock.calls.map(([, body]) => body)).toEqual([
    { kinds: ['workspace-ref'], serverId }, { key: organizationKey },
    { kinds: ['workspace-ref'], serverId }, { key: organizationKey },
  ]);
});

afterEach(() => { vi.restoreAllMocks(); withdrawActiveProjectAccountRowsSnapshot();
  for (const release of endpointReleases.splice(0)) release(); });

it('inherits the selected Project Design System after the Artifact head advances', async () => {
  const serverId = configuration.activeServerId;
  const home = 'http://design-project-home.invalid';
  endpointReleases.push(publishServerHttpRuntimeOrigin(home, 'https'));
  const workspace = { id: 'checkout', serverId, machineId: 'machine', rootPath: '/repo', createdAtMs: 1,
    projectKey: 'project', source: { sourceId: 'source', revision: 1 } };
  mockProjectAccountRowsHttpBoundary([createPlainProjectAccountRefRow(workspace)]);
  const attachment = { purpose: 'design_system', ref: { kind: 'design_system', artifactId: 'system', serverId },
    revision: { kind: 'published', bodyVersion: 1 } };
  vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { ok: true, canManage: false, source: {
    id: 'source', revision: 2, name: 'Design Source', owner: { kind: 'account', accountId: 'publisher' }, audience: [], createdByAccountId: 'publisher', attachments: [attachment],
    repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'owner/repo', cloneUrl: 'https://github.com/owner/repo.git', visibility: 'public' }, protocol: 'https' },
  } } });
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'reader' })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null, requesterSessionCredentialScope: { serverId, serverHttpBaseUrl: home } };
  const body = (designMarkdown: string) => encodePlainArtifactStoredContent({ body: JSON.stringify({
    v: 1, kind: 'design_system.v1', designMarkdown, tokenModes: [], provenance: [], specimens: [], assets: [],
  }) });
  const read = vi.mocked(axios.get).mockImplementation(async (url: string, config) => {
    const address = new URL(url);
    if (address.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
    expect(address.origin).toBe(home);
    expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
    if (address.pathname === '/v1/artifacts/system') return { status: 200, data: {
      id: 'system', ownerAccountId: 'publisher', access: 'view', publicAudience: 'none', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ kind: 'design_system.v1', title: 'System' }),
      headerVersion: 2, bodyVersion: 2, body: body('New head'), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      seq: 2, createdAt: 1, updatedAt: 2,
    } };
    if (address.pathname === '/v1/artifacts/system/revisions/1') return { status: 200,
      data: { bodyVersion: 1, body: body('Published design guidance'), createdAt: 1, sizeBytes: 120 } };
    throw new Error(`Unexpected Project Design request: ${address.pathname}`);
  });
  const result = await resolveSessionProjectPromptStack({ credentials, serverId, machineId: 'machine',
    metadata: { workspaceId: 'checkout', projectId: 'project', path: '/repo' } });
  expect(result.designSystem).toBeDefined();
  await expect(readSessionProjectDesignPrompt({ credentials, serverId, designSystem: result.designSystem! }))
    .resolves.toContain('Published design guidance');
  expect(read.mock.calls.map(([url]) => url).filter(url => url.includes('/v1/artifacts/'))).toEqual([
    `${home}/v1/artifacts/system?projectSourceId=source`,
    `${home}/v1/artifacts/system/revisions/1`,
  ]);
});
it('shares one finite checkout observation while reading each selected Project context exactly once', async () => {
  const serverId = 'finite-context-home';
  const rows: ProjectAccountRowV1[] = [];
  for (const projectKey of ['one', 'two']) {
    rows.push(createPlainProjectAccountRefRow({ id: projectKey, serverId, machineId: 'machine',
      rootPath: `/${projectKey}`, projectKey, createdAtMs: 1 }));
    const key = { kind: 'project-organization' as const, serverId, projectKey };
    rows.push({ key, revision: 1, content: { t: 'plain', v: { key, value: { promptStack: [{ id: projectKey,
      ref: { kind: 'doc', artifactId: projectKey }, enabled: true, placement: 'system_append' }] } } } });
  }
  const transport = mockProjectAccountRowsHttpBoundary(rows);
  const preparation = createSessionProjectPromptStackPreparation({ credentials: { token: 'project-token', encryption: null }, serverId });
  for (const projectKey of ['one', 'two', 'one']) {
    await expect(preparation.resolve({ metadata: { workspaceId: projectKey, projectId: projectKey },
      machineId: 'machine', directory: `/${projectKey}` })).resolves.toMatchObject({ entries: [{ id: projectKey }] });
  }
  await preparation.assertCurrent();
  expect(transport.mock.calls.map(([, body]) => body)).toEqual([
    { kinds: ['workspace-ref'], serverId },
    { key: { kind: 'project-organization', serverId, projectKey: 'one' } },
    { key: { kind: 'project-organization', serverId, projectKey: 'two' } },
  ]);
});
it('refuses personal context if Account mode changes after checkout resolution', async () => {
  const serverId = 'mode-context-home';
  const transport = mockProjectAccountRowsHttpBoundary([createPlainProjectAccountRefRow({ id: 'checkout', serverId,
    machineId: 'machine', rootPath: '/repo', projectKey: 'project', createdAtMs: 1 })]);
  const boundary = transport.getMockImplementation()!;
  transport.mockImplementation(async (...args) => {
    const response = await boundary(...args);
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { mode: 'e2ee', updatedAt: 1 } });
    return response;
  });
  await expect(resolveSessionProjectPromptStack({ credentials: { token: 'project-token', encryption: null }, serverId,
    metadata: { workspaceId: 'checkout', projectId: 'project' }, machineId: 'machine', directory: '/repo' }))
    .rejects.toMatchObject({ code: 'ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE' });
  expect(transport.mock.calls.map(([, body]) => body)).toEqual([{ kinds: ['workspace-ref'], serverId }]);
});
it.each([false, true])('keeps named Project context selection without unrelated rows (source=%s)', async sourced => {
  const serverId = 'named-context-home';
  const key = { kind: 'project-organization' as const, serverId, projectKey: 'project' };
  const rows: ProjectAccountRowV1[] = [createPlainProjectAccountRefRow({ id: 'checkout', serverId,
    machineId: 'machine', rootPath: '/repo', projectKey: 'project', createdAtMs: 1,
    ...(sourced ? { source: { sourceId: 'source', revision: 1 } } : {}) }),
    { key, revision: 1, content: { t: 'plain', v: { key, value: { label: 'Project', promptStack: [
      { id: 'named-context', ref: { kind: 'doc', artifactId: 'named-context' }, enabled: true, placement: 'system_append' },
    ] } } } },
  ];
  for (let index = 0; index < 1024; index++) {
    const unrelated = { kind: 'project-organization' as const, serverId, projectKey: `other-${index}` };
    rows.push({ key: unrelated, revision: 1, content: { t: 'plain', v: { key: unrelated, value: {} } } });
  }
  rows.push({ key: { kind: 'relationship-graph' }, revision: 1,
    content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { relationships: [] } } } });
  const transport = mockProjectAccountRowsHttpBoundary(rows);
  vi.spyOn(axios, 'request').mockResolvedValue({ status: 503, data: { ok: false, error: 'source_backend_unavailable' } });
  const context = readCliProjectPromptStackContext({ credentials: { token: 'project-token', encryption: null },
    projectRef: { serverId, projectKey: 'project' } });
  if (sourced) await expect(context).rejects.toMatchObject({ code: 'source_backend_unavailable' });
  else await expect(context).resolves.toMatchObject({ entries: [{ id: 'named-context', ref: { serverId } }] });
  expect(transport.mock.calls.map(([, body]) => body)).toEqual([
    { kinds: ['workspace-ref'], serverId }, ...(sourced ? [] : [{ key }]),
  ]);
});
it.each([false, true])('keeps the Source read on the captured Home endpoint during Project discovery (shared=%s)', async shared => {
  const serverId = configuration.activeServerId;
  endpointReleases.push(publishServerHttpRuntimeOrigin('http://captured-home.invalid', 'https'));
  const workspaceKey = { kind: 'workspace-ref', serverId, id: 'checkout' };
  const workspace = { id: 'checkout', serverId, machineId: 'machine', rootPath: '/repo', createdAtMs: 1,
    projectKey: 'project', source: { sourceId: 'source', revision: 1 } };
  vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 0 } });
  vi.spyOn(axios, 'post').mockImplementation(async () => {
    endpointReleases.push(publishServerHttpRuntimeOrigin('http://replacement-home.invalid', 'https'));
    return { status: 200, data: { status: 'listed', coverage: 'complete', rows: [
      { key: workspaceKey, revision: 1, content: { t: 'plain', v: { key: workspaceKey, value: workspace } } },
    ] } };
  });
  const sourceRead = vi.spyOn(axios, 'request').mockResolvedValue({ status: 503,
    data: { ok: false, error: 'source_backend_unavailable' } });
  const input = { credentials: { token: 'project-token', encryption: null },
    metadata: { workspaceId: 'checkout', projectId: 'project', path: '/repo' }, machineId: 'machine', directory: '/repo' };
  const preparation = shared ? createSessionProjectPromptStackPreparation({ credentials: input.credentials, serverId }) : null;
  await expect(preparation ? preparation.resolve(input) : resolveSessionProjectPromptStack(input))
    .rejects.toMatchObject({ code: 'preparation_pending', status: 'preparation_pending', reason: 'project_source_unavailable' });
  expect(sourceRead.mock.calls[0]?.[0]).toMatchObject({
    url: `http://captured-home.invalid/v1/projects/sources/source?serverId=${encodeURIComponent(serverId)}`,
  });
});
it('uses only current Source context for a Source-backed Project and retains the personal row without projecting it', async () => {
  const serverId = configuration.activeServerId;
  const workspace = { id: 'checkout', serverId, machineId: 'machine', rootPath: '/repo', createdAtMs: 1,
    projectKey: 'project', source: { sourceId: 'source', revision: 1 } };
  const workspaceKey = { kind: 'workspace-ref', serverId, id: workspace.id };
  const { source: _link, ...checkout } = workspace;
  const grouped = { ...checkout, id: 'grouped', rootPath: '/grouped' };
  const organizationKey = { kind: 'project-organization', serverId, projectKey: 'project' };
  const entry = (id: string) => ({ id, ref: { kind: 'doc', artifactId: id }, enabled: true, placement: 'system_append' });
  mockProjectAccountRowsHttpBoundary([
    { key: workspaceKey, revision: 1, content: { t: 'plain', v: { key: workspaceKey, value: workspace } } },
    createPlainProjectAccountRefRow(grouped),
    { key: organizationKey, revision: 1, content: { t: 'plain', v: { key: organizationKey, value: { promptStack: [entry('personal')] } } } },
  ]);
  const source = { id: 'source', revision: 2, name: 'Current Source', owner: { kind: 'account', accountId: 'account' }, createdByAccountId: 'account', audience: [],
    repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'owner/repo', cloneUrl: 'https://github.com/owner/repo.git', visibility: 'public' }, protocol: 'https' } };
  const sourceRead = vi.spyOn(axios, 'request').mockResolvedValueOnce({ status: 200, data: { ok: true, canManage: false, source: {
    ...source, attachments: [{ purpose: 'context', entry: entry('shared') }, { purpose: 'dashboard', ref: { kind: 'doc', artifactId: 'dashboard' } }],
  } } }).mockResolvedValueOnce({ status: 200, data: { ok: true, canManage: false, source: {
    ...source, revision: 3, attachments: [{ purpose: 'context', entry: entry('shared-new') }],
  } } });
  const input = { credentials: { token: 'project-token', encryption: null }, machineId: 'machine', directory: '/container',
    metadata: { workspaceId: 'checkout', projectId: 'project', path: '/container', work: { promptStack: [entry('lead')] },
      sessionWorkspaceLocationV1: { v: 1, machineId: 'machine', agentPath: '/container', machinePath: '/repo' } } };
  expect((await resolveSessionProjectPromptStack(input)).entries).toMatchObject([
    { id: 'shared', ref: { serverId } },
  ]);
  const admitted = { ...input, admittedProjectKey: 'project', directory: grouped.rootPath,
    metadata: { workspaceId: grouped.id, projectId: 'project', path: grouped.rootPath } };
  expect(await resolveSessionProjectPromptStack(admitted)).toMatchObject({
    entries: [{ id: 'shared-new' }], workspaceRef: { id: grouped.id },
  });
  sourceRead.mockResolvedValue({ status: 200, data: { ok: true, canManage: false, source: {
    ...source, revision: 4, attachments: [{ purpose: 'context', entry: entry('shared-current') }],
  } } });
  const before = sourceRead.mock.calls.length;
  const rowsBefore = vi.mocked(axios.post).mock.calls.length;
  const preparation = createSessionProjectPromptStackPreparation({ credentials: input.credentials, serverId });
  for (const session of [input, admitted, input]) {
    expect((await preparation.resolve(session)).entries.map(value => value.id)).toEqual(['shared-current']);
  }
  await preparation.assertCurrent();
  // Same finite union, one authenticated refs read and one Source read. A later
  // preparation must reobserve access rather than borrowing this result.
  expect(sourceRead.mock.calls.length - before).toBe(1);
  expect(vi.mocked(axios.post).mock.calls.length - rowsBefore).toBe(1);
  expect(vi.mocked(axios.post).mock.calls.map(([, body]) => body)).toEqual([
    { kinds: ['workspace-ref'], serverId }, { kinds: ['workspace-ref'], serverId }, { kinds: ['workspace-ref'], serverId },
  ]);
  sourceRead.mockResolvedValue({ status: 403, data: { ok: false, error: 'permission_denied' } });
  const next = createSessionProjectPromptStackPreparation({ credentials: input.credentials, serverId });
  await expect(next.resolve(input)).rejects.toMatchObject({ code: 'project_source_unavailable', status: 'preparation_pending' });
});
it.each(['linked', 'unlinked', 'shared preparation'] as const)('starts with the right prompts beside competing Project Sources (%s)', async mode => {
  const serverId = configuration.activeServerId;
  const entry = (id: string) => ({ id, ref: { kind: 'doc', artifactId: id }, enabled: true, placement: 'system_append' });
  const key = { kind: 'project-organization' as const, serverId, projectKey: 'project' };
  const rows = mockProjectAccountRowsHttpBoundary([
    ...['alpha', 'beta', 'personal'].map(id => createPlainProjectAccountRefRow({
      id, serverId, machineId: 'machine', rootPath: `/${id}`, projectKey: 'project', createdAtMs: 1,
      ...(id === 'personal' ? {} : { source: { sourceId: id, revision: 1 } }),
    })),
    { key, revision: 1, content: { t: 'plain', v: { key, value: { promptStack: [entry('personal')] } } } },
  ]);
  const sourceRead = vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
    const id = new URL(url!).pathname.split('/').at(-1)!;
    return { status: 200, data: { ok: true, canManage: false, source: {
      id, revision: 1, name: id, owner: { kind: 'team', teamId: `team-${id}` }, createdByAccountId: null,
      audience: [], attachments: [{ purpose: 'context', entry: entry(id) }],
    } } };
  });
  const credentials = { token: 'project-token', encryption: null };
  const session = (id: string) => ({ metadata: { workspaceId: id, projectId: 'project', path: `/${id}` },
    machineId: 'machine', directory: `/${id}` });
  if (mode === 'shared preparation') {
    const preparation = createSessionProjectPromptStackPreparation({ credentials, serverId });
    for (const id of ['alpha', 'beta', 'alpha']) {
      await expect(preparation.resolve(session(id))).resolves.toMatchObject({ entries: [{ id }], workspaceRef: { id } });
    }
    await preparation.assertCurrent();
    expect(rows).toHaveBeenCalledTimes(1);
    expect(sourceRead.mock.calls.map(([request]) => new URL(request.url!).pathname)).toEqual([
      '/v1/projects/sources/alpha', '/v1/projects/sources/beta',
    ]);
  } else {
    const id = mode === 'linked' ? 'alpha' : 'personal';
    await expect(resolveSessionProjectPromptStack({ credentials, serverId, admittedProjectKey: 'project', ...session(id) }))
      .resolves.toMatchObject({ entries: [{ id }], workspaceRef: { id } });
    if (mode === 'unlinked') expect(sourceRead).not.toHaveBeenCalled();
  }
});

it.each(['busy', 'network', 'access refused'] as const)('settles a Project Source read at client start when Home is %s', async reason => {
  const serverId = configuration.activeServerId;
  const workspace = { id: 'checkout', serverId, machineId: 'machine', rootPath: '/repo', createdAtMs: 1,
    projectKey: 'project', source: { sourceId: 'source', revision: 1 } };
  mockProjectAccountRowsHttpBoundary([createPlainProjectAccountRefRow(workspace)]);
  const sourceRead = vi.spyOn(axios, 'request');
  if (reason === 'network') sourceRead.mockRejectedValue(new axios.AxiosError('Connection reset', 'ECONNRESET'));
  else if (reason === 'busy') sourceRead.mockResolvedValue({ status: 503, data: { ok: false, error: 'source_backend_unavailable' } });
  else sourceRead.mockResolvedValue({ status: 403, data: { ok: false, error: 'source_access_denied' } });
  const preparation = resolveSessionProjectPromptStack({ credentials: { token: 'project-token', encryption: null },
    metadata: { workspaceId: 'checkout', projectId: 'project', path: '/repo' }, machineId: 'machine', directory: '/repo',
  });
  const refused = reason === 'access refused';
  await expect(preparation).rejects.toMatchObject({
    code: refused ? 'project_source_unavailable' : 'preparation_pending', status: 'preparation_pending',
    retryable: !refused,
  });
  const error = await preparation.then(() => null, (failure: unknown) => failure);
  const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error });
  expect(issue).toMatchObject({ code: refused ? 'project_source_unavailable' : 'preparation_pending',
    source: 'dependency_failure', failureCause: { phase: 'client_start' } });
  expect(isCurrentDefiniteSessionStartupFailure(issue, 0)).toBe(refused);
  expect(sourceRead.mock.calls[0]?.[0]).toMatchObject({ method: 'GET' });
});

it('preserves a definite failure for an unavailable Project association at client start', async () => {
  mockProjectAccountRowsHttpBoundary([]);
  const missingAssociation = await resolveSessionProjectPromptStack({ credentials: { token: 'project-token', encryption: null },
    metadata: { projectId: 'project', path: '/different' }, machineId: 'machine', directory: '/different',
  }).then(() => null, (error: unknown) => error);
  expect(missingAssociation).toMatchObject({ code: 'project_association_unavailable', retryable: false });
  expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', startupPhase: 'client_start', error: missingAssociation }))
    .toMatchObject({ code: 'project_association_unavailable', source: 'dependency_failure',
      failureCause: { phase: 'client_start' } });
});

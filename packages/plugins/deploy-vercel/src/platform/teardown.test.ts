import { expect, it } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import * as entry from '../index.js';
import { activateAccount } from '../account.js';
import { runVercelHostedDeployment } from './hostedDeployment.js';

const account = { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'fixture' };
const input = { v: 1, serverId: 'home', environmentId: 'environment', expectedRevision: 1,
  targetLinkId: 'link', expectedTargetLinkRevision: 1, deploymentId: 'receipt', expectedDeploymentRevision: 1,
  actionOperationId: 'operation', credentialRef: account,
  credentialPrincipal: { kind: 'account', accountId: 'owner', purpose: {
    consumer: { pluginId: entry.manifest.id, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' }, target: { kind: 'account', account } },
  providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
  providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, operation: 'teardown', providerDeploymentId: 'dpl_retained' };
const response = (status: number, body?: unknown) => ({ status, headers: {},
  body: body === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(body)) });

// Constructed boundary vectors from Vercel's delete-a-project (DELETE v9, 204)
// and find-a-project-by-id-or-name (GET v9, 404), inspected 2026-11-15.
it('deletes only the recorded project with the bound account and proves its absence before success', async () => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return request.method === 'DELETE' ? response(204) : response(404, { error: { code: 'not_found' } });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: { ...entry, activateAccount }, services: { http } });
  try {
    await expect(kit.invokeAction('teardown', input)).resolves.toMatchObject({ v: 1, state: 'succeeded',
      providerResourceAbsent: true, providerDeploymentId: 'dpl_retained' });
    expect(requests.map(request => [request.method, request.url])).toEqual([
      ['DELETE', 'https://api.vercel.com/v9/projects/prj_exact?teamId=team_exact'],
      ['GET', 'https://api.vercel.com/v9/projects/prj_exact?teamId=team_exact'],
    ]);
    expect(requests.every(request => request.credentialBinding?.kind === 'connectedAccountPurpose'
      && request.credentialBinding.purpose === 'deploy.manage' && request.credentialBinding.method === request.method)).toBe(true);
    expect(entry.manifest.contributes.deploymentTargets?.[0]).toMatchObject({ actions: { teardown: 'teardown' } });
  } finally { await kit.dispose(); }
});

it('settles an already absent project without requiring a deployment or repeating the delete', async () => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return response(404, { error: { code: 'not_found' } });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    const { providerDeploymentId: _deployment, ...withoutDeployment } = input;
    await expect(kit.invokeAction('teardown', withoutDeployment)).resolves.toMatchObject({ state: 'succeeded', providerResourceAbsent: true });
    expect(requests.map(request => request.method)).toEqual(['DELETE']);
  } finally { await kit.dispose(); }
});

it('recovers teardown by reading the exact project rather than the retained deployment', async () => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) { requests.push(request); return response(404); } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    await expect(kit.invokeAction('observe', input)).resolves.toMatchObject({ state: 'succeeded', providerResourceAbsent: true });
    expect(requests.map(request => [request.method, new URL(request.url).pathname])).toEqual([['GET', '/v9/projects/prj_exact']]);
  } finally { await kit.dispose(); }
});

it('returns the native refusal from observe-only teardown without sending a DELETE', async () => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return response(503, { error: { code: 'service_unavailable' } });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    await expect(kit.invokeAction('observe', input)).rejects.toMatchObject({ code: 'provider_request_failed',
      data: { failureCause: { httpStatus: 503, errorCode: 'service_unavailable' } } });
    expect(requests.map(request => [request.method, new URL(request.url).pathname])).toEqual([['GET', '/v9/projects/prj_exact']]);
  } finally { await kit.dispose(); }
});

it.each(['delete', 'observe'] as const)('retains the native timeout as unknown during %s without replaying the mutation', async phase => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    if (phase === 'observe' && request.method === 'DELETE') return response(204);
    throw Object.assign(new Error('provider timed out'), { code: 'ETIMEDOUT' });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    await expect(kit.invokeAction('teardown', input)).rejects.toMatchObject({ code: 'outcome_unknown',
      data: { failureCause: { errorCode: 'ETIMEDOUT' } } });
    expect(requests.map(request => request.method)).toEqual(phase === 'delete' ? ['DELETE'] : ['DELETE', 'GET']);
  } finally { await kit.dispose(); }
});

it.each(['delete', 'observe'] as const)('retains HTTP 503 and native code as unknown during %s', async phase => {
  const http = createPluginHttpFixture({ async request(request) {
    return phase === 'observe' && request.method === 'DELETE' ? response(204)
      : response(503, { error: { code: 'service_unavailable' } });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    await expect(kit.invokeAction('teardown', input)).rejects.toMatchObject({ code: 'outcome_unknown',
      data: { failureCause: { httpStatus: 503, errorCode: 'service_unavailable' } } });
  } finally { await kit.dispose(); }
});

it('keeps a project that still exists unconfirmed after DELETE acknowledgement', async () => {
  const http = createPluginHttpFixture({ async request(request) {
    return request.method === 'DELETE' ? response(204) : response(200, { id: 'prj_exact', accountId: 'team_exact' });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try { await expect(kit.invokeAction('teardown', input)).rejects.toMatchObject({ code: 'outcome_unknown' }); }
  finally { await kit.dispose(); }
});

it('preserves a denied deletion and never claims absence or reads another resource', async () => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return response(403, { error: { code: 'forbidden' } });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    await expect(kit.invokeAction('teardown', input)).rejects.toMatchObject({ code: 'deployment_platform_key_refused',
      data: { failureCause: { httpStatus: 403, errorCode: 'forbidden' } } });
    expect(requests.map(request => request.method)).toEqual(['DELETE']);
  } finally { await kit.dispose(); }
});


const gitBranch = 'topic/reused';
const previewInput = {
  ...input, environmentId: 'old-pr-environment',
  providerIdentity: { ...input.providerIdentity, providerEnvironment: 'preview:"topic/reused"' },
  providerEnvironment: { kind: 'native', selection: { kind: 'preview', gitBranch } },
  previewCleanup: { environmentId: 'old-pr-environment' },
};

function withHostedCredential<T extends typeof input>({ credentialRef: _credentialRef, ...request }: T) {
  return { ...request, credentialPrincipal: { ...request.credentialPrincipal, target: {
    kind: 'hosted', hostedCredential: { resourceId: 'credential-fixture', resourceRevision: 1 },
  } } };
}

it('removes old PR deployments and marked variables while preserving new PR rows on the same branch', async () => {
  const requests: HttpRequest[] = [];
  const deployment = (uid: string, environmentId?: string, projectId = 'prj_exact', ref = gitBranch) => ({
    uid, projectId, target: null, gitSource: { type: 'github', ref },
    meta: environmentId ? { happierPreviewEnvironmentId: environmentId } : {},
  });
  const own = previewInput.previewCleanup.environmentId;
  const variable = (key: string, id: string, owner?: string) =>
    ({ id, key, target: ['preview'], gitBranch, ...(owner ? { comment: `happierPreviewEnvironmentId:${owner}` } : {}) });
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    const url = new URL(request.url);
    if (url.pathname === '/v7/deployments') {
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        projectId: 'prj_exact', branch: gitBranch, target: 'preview', 'meta-happierPreviewEnvironmentId': own,
      });
      return url.searchParams.get('until') === '100'
        ? response(200, { deployments: [deployment('dpl_recovered', own), deployment('dpl_another_branch', own, 'prj_exact', 'another/branch')],
          pagination: { count: 2, next: null, prev: 100 } })
        : response(200, { deployments: [
          deployment('dpl_owned', own), deployment('dpl_native'), deployment('dpl_new_pr', 'later-pr-environment'),
          deployment('dpl_another_project', own, 'prj_other'),
        ], pagination: { count: 4, next: 100, prev: null } });
    }
    if (request.method === 'DELETE' && url.pathname.startsWith('/v13/deployments/')) {
      return response(200, { state: 'DELETED', uid: url.pathname.split('/').pop() });
    }
    if (url.pathname === '/v10/projects/prj_exact/env') {
      expect(url.searchParams.get('gitBranch')).toBe(gitBranch);
      return response(200, { envs: [
        variable('OWNED', 'env_owned', own), variable('FOREIGN', 'env_foreign'), variable('REUSED', 'env_new', 'later-pr-environment'),
      ] });
    }
    if (url.pathname === '/v9/projects/prj_exact/env/env_owned') return response(200);
    throw new Error('Unexpected Vercel request');
  } });
  const io = { http, signal: new AbortController().signal, now: () => 100 };
  await expect(runVercelHostedDeployment('teardown', withHostedCredential(previewInput), io)).resolves.toMatchObject({
    state: 'succeeded', providerResourceAbsent: true,
  });
  expect(requests.map(request => [request.method, new URL(request.url).pathname])).toEqual([
    ['GET', '/v7/deployments'], ['GET', '/v7/deployments'],
    ['DELETE', '/v13/deployments/dpl_owned'], ['DELETE', '/v13/deployments/dpl_recovered'],
    ['GET', '/v10/projects/prj_exact/env'], ['DELETE', '/v9/projects/prj_exact/env/env_owned'],
  ]);
});


it('closes preview variables rediscovered at Vercel without saved variable rows', async () => {
  const owner = previewInput.previewCleanup.environmentId;
  const deleted: string[] = [];
  const variable = (id: string, comment?: string, branch = gitBranch, target = ['preview']) =>
    ({ id, key: id.toUpperCase(), comment, gitBranch: branch, target });
  const ownComment = `happierPreviewEnvironmentId:${owner}`;
  const http = createPluginHttpFixture({ async request(request) {
    const url = new URL(request.url);
    if (url.pathname === '/v7/deployments') return response(200, {
      deployments: [], pagination: { count: 0, next: null, prev: null },
    });
    if (request.method === 'GET') return response(200, { envs: [
      variable('lost-create', ownComment), variable('lost-update', ownComment),
      variable('newer', 'happierPreviewEnvironmentId:newer-preview'),
      variable('foreign'), variable('other-branch', ownComment, 'topic/other'),
      variable('shared', ownComment, gitBranch, ['preview', 'production']),
    ] });
    expect(request.method).toBe('DELETE');
    deleted.push(url.pathname.split('/').at(-1)!);
    return response(200);
  } });
  const io = { http, signal: new AbortController().signal, now: () => 100 };
  await expect(runVercelHostedDeployment('teardown', withHostedCredential({
    ...previewInput, previewCleanup: { environmentId: owner },
  }), io)).resolves.toMatchObject({ state: 'succeeded', providerResourceAbsent: true });
  expect(deleted).toEqual(['lost-create', 'lost-update']);
});

it('refuses managed teardown without the exact preview branch before calling Vercel', async () => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) { requests.push(request); return response(404); } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  try {
    await expect(kit.invokeAction('teardown', { ...previewInput,
      providerEnvironment: { kind: 'native', selection: { kind: 'preview' } },
    })).rejects.toMatchObject({ code: 'unsupported_action' });
    expect(requests).toEqual([]);
  } finally { await kit.dispose(); }
});


it('observes hosted Preview cleanup while leaving native deployments and an unmarked variable', async () => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return new URL(request.url).pathname === '/v7/deployments'
      ? response(200, { deployments: [{ uid: 'dpl_native', projectId: 'prj_exact', target: null, meta: {} }],
        pagination: { count: 1, next: null, prev: null } })
      : response(200, { envs: [{ id: 'env_revised', key: 'REVISED', updatedAt: 25, target: ['preview'], gitBranch }] });
  } });
  const io = { http, signal: new AbortController().signal, now: () => 100 };
  await expect(runVercelHostedDeployment('observe', withHostedCredential(previewInput), io)).resolves.toMatchObject({
    state: 'succeeded', providerResourceAbsent: true,
  });
  expect(requests.map(request => request.method)).toEqual(['GET', 'GET']);
  await expect(runVercelHostedDeployment('teardown', withHostedCredential(input), io)).rejects.toMatchObject({
    code: 'unsupported_action',
  });
  expect(requests.map(request => request.method)).toEqual(['GET', 'GET']);
});

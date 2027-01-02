import { describe, expect, it } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { DeploymentTargetRoleResultV1ProtocolSchema as DeploymentTargetRoleResultV1Schema, PluginError } from '@happier-dev/plugin-sdk';
import * as entry from '../index.js';
import { vercelHostedDeploymentSupportsRole } from './hostedDeployment.js';
import * as provider from './operations.js';

// Constructed boundary vectors from the official REST schemas (2026-10-30),
// not tenant captures: /v9/projects, /v13/deployments, /v12/deployments/id/cancel.
const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'example/app' };
const project = { id: 'prj_exact', accountId: 'team_exact', name: 'example-app',
  link: { type: 'github', org: 'example', repo: 'app', repoId: 123 }, additiveVendorField: true };
const serving = { ...project, targets: { production: { id: 'dpl_exact', aliasAssigned: true } } };
const gitAccess = { gitAccount: { provider: 'github', namespaceId: 456 },
  repos: [{ id: 123, provider: 'github', namespace: 'example', slug: 'app', defaultBranch: 'main' }] };
const environment = { kind: 'native', selection: { kind: 'production' } } as const;
const identity = { providerAccountId: project.accountId, providerResourceId: project.id, providerEnvironment: 'production' };
const selection = { providerIdentity: identity, providerEnvironment: environment, repository, purpose: 'publish' as const };
const preparation = { providerIdentity: identity, providerEnvironment: environment,
  repositoryAccess: { status: 'ready' as const, repository }, projectName: project.name,
  gitSource: { type: 'github' as const, repoId: '123' } };
const source = { kind: 'repository' as const, sha: 'a'.repeat(40), projectSourceId: 'source', sourceRevision: 1,
  compose: { path: 'compose.yaml', profiles: [], services: [] } };

function boundary(responses: readonly { status?: number; body?: unknown; failure?: boolean | PluginError; abort?: boolean }[]) {
  const requests: HttpRequest[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const controller = new AbortController();
  const http = createPluginHttpFixture({ async request(request, options) {
    requests.push(request); signals.push(options?.signal);
    const response = responses[requests.length - 1];
    if (response?.abort) controller.abort();
    if (response?.failure instanceof PluginError) throw response.failure;
    if (!response || response.failure) throw new Error('vendor transport secret must not escape');
    return { status: response.status ?? 200, finalUrl: request.url, headers: {},
      body: new TextEncoder().encode(JSON.stringify(response.body)) };
  } });
  return { context: { http, signal: controller.signal, now: () => 1000 }, controller, requests, signals };
}

describe('Vercel internal platform producer', () => {
  it.each(['production', undefined])('publishes the assigned production alias when Vercel reports target %s', async target => {
    const deployment = { id: 'dpl_exact', readyState: 'READY', target, url: 'app-exact.vercel.app',
      aliasAssigned: true, aliasError: null, alias: ['app.vercel.app', 'app-exact.vercel.app', 'custom.example.test',
        'app.vercel.app.evil.test', 'person@app.vercel.app', 'app.vercel.app/path'] };
    const h = boundary([{ body: deployment }, { body: { ...project, targets: { production: deployment } } }]);
    const result = await provider.observeVercelDeployment({ ...selection, providerDeploymentId: 'dpl_exact' }, h.context);
    expect(DeploymentTargetRoleResultV1Schema.parse(result)).toMatchObject({
      urls: ['https://app.vercel.app'], builtInUrls: ['https://app.vercel.app'] });
    expect(h.requests).toHaveLength(2);
  });

  it('publishes the assigned Production alias that shares the deployment hostname', async () => {
    const deployment = { id: 'dpl_exact', readyState: 'READY', target: 'production',
      url: 'app.vercel.app', aliasAssigned: true, alias: ['app.vercel.app'],
      gitSource: { type: 'github', ref: 'main', sha: source.sha } };
    const h = boundary([{ body: deployment }, { body: { ...project, targets: { production: deployment } } }]);
    const result = await provider.observeVercelDeployment({ ...selection, providerDeploymentId: deployment.id }, h.context);
    expect.soft(new URL(h.requests[0]!.url).searchParams.get('withGitRepoInfo')).toBe('true');
    const observed = DeploymentTargetRoleResultV1Schema.parse(result);
    expect.soft(observed.urls).toEqual(['https://app.vercel.app']);
    expect(observed.builtSha).toBe(source.sha);
  });

  it.each([
    { aliasState: { aliasAssigned: true, aliasError: { code: 'assignment_failed' } }, state: 'failed' },
    { aliasState: {}, state: 'running' },
  ])('reports Production as $state without publishing unconfirmed aliases', async ({ aliasState, state }) => {
    const h = boundary([{ body: { id: 'dpl_exact', readyState: 'READY', target: 'production', url: 'app-exact.vercel.app',
      alias: ['app.vercel.app'], ...aliasState } }, ...(state === 'running' ? [{ body: project }] : [])]);
    const result = await provider.observeVercelDeployment({ ...selection, providerDeploymentId: 'dpl_exact' }, h.context);
    expect(result).toMatchObject({ state, providerDeploymentId: 'dpl_exact' });
    expect(result).not.toHaveProperty('builtInUrls');
    expect(result).not.toHaveProperty('urls');
  });

  it('keeps a ready Production deployment observable until Vercel finishes assigning its aliases', async () => {
    const deployment = { id: 'dpl_exact', readyState: 'READY', target: 'production', url: 'app-exact.vercel.app' };
    const h = boundary([
      { body: { ...deployment, aliasAssigned: false, aliasError: null, alias: [] } },
      { body: project },
      { body: { ...deployment, aliasAssigned: 1001, aliasError: null, alias: ['app.vercel.app'] } },
      { body: serving },
    ]);
    const input = { ...selection, providerDeploymentId: deployment.id };
    const pending = await provider.observeVercelDeployment(input, h.context);
    expect(pending).toMatchObject({ state: 'running', providerDeploymentId: deployment.id });
    expect(pending).not.toHaveProperty('urls');
    expect(await provider.observeVercelDeployment(input, h.context)).toMatchObject({
      state: 'succeeded', providerDeploymentId: deployment.id, urls: ['https://app.vercel.app'],
    });
  });

  it('keeps the unique address on a ready Preview whose branch alias failed', async () => {
    const h = boundary([{ body: { id: 'dpl_exact', readyState: 'READY', target: null, url: 'app-exact.vercel.app',
      aliasAssigned: false, aliasError: { code: 'assignment_failed' }, alias: ['app-branch.vercel.app'] } }]);
    const result = await provider.observeVercelDeployment({ providerDeploymentId: 'dpl_exact',
      providerIdentity: { ...identity, providerEnvironment: 'preview' } }, h.context);
    expect(result).toMatchObject({ state: 'succeeded', urls: ['https://app-exact.vercel.app'] });
  });

  it.each([
    { status: 401, body: {}, code: 'deployment_platform_key_refused' },
    { status: 200, body: {}, code: 'provider_response_invalid' },
  ])('does not infer first Production from an unreadable production list ($code)', async sample => {
    const h = boundary([{ body: project }, sample]);
    expect(await provider.prepareVercelProject({ ...selection,
      providerEnvironment: { kind: 'native', selection: { kind: 'preview', gitBranch: 'feature/qa' } } }, h.context))
      .toMatchObject({ code: sample.code, phase: 'link' });
    expect(h.requests.every(request => request.method === 'GET')).toBe(true);
  });

  it('prepares only the exact existing project and publishes canonical scope and repository facts', async () => {
    const h = boundary([{ body: project }, { body: gitAccess }]);
    const prepared = await provider.prepareVercelProject(selection, h.context);
    expect(prepared).toMatchObject({ providerIdentity: identity, providerEnvironment: environment,
      repositoryAccess: { status: 'ready', repository } });
    expect(h.requests.map(r => [r.method, r.url])).toEqual([
      ['GET', 'https://api.vercel.com/v9/projects/prj_exact?teamId=team_exact'],
      ['GET', 'https://api.vercel.com/v1/integrations/search-repo?teamId=team_exact&provider=github&query=app'],
    ]);
    expect(h.requests[0].credentialBinding).toMatchObject({ kind: 'connectedAccountPurpose', purpose: 'deploy.manage', method: 'GET' });
  });

  it('does not deploy a different or disconnected repository found during preparation', async () => {
    const h = boundary([{ body: { ...project, link: { ...project.link, repo: 'different' } } }]);
    const prepared = await provider.prepareVercelProject(selection, h.context);
    if ('code' in prepared) throw new Error('Expected project observation');
    expect(await provider.deployVercelCommit({ ...prepared, sourceIntent: source }, h.context))
      .toMatchObject({ v: 1, code: 'needsGitAccess', retryable: false });
    expect(h.requests.map(r => r.method)).toEqual(['GET']);
  });

  it('sends the reviewed immutable SHA once and keeps accepted deployment pending', async () => {
    const h = boundary([{ body: project }, { body: gitAccess }, { body: project }, { body: { id: 'dpl_exact', readyState: 'QUEUED', url: 'example.vercel.app' } }]);
    const prepared = await provider.prepareVercelProject(selection, h.context);
    if ('code' in prepared) throw new Error('Expected project preparation');
    const result = await provider.deployVercelCommit({ ...prepared, sourceIntent: source }, h.context);
    expect(DeploymentTargetRoleResultV1Schema.parse(result)).toEqual({ v: 1, state: 'queued',
      providerDeploymentId: 'dpl_exact', observedAtMs: 1000 });
    expect(JSON.parse(new TextDecoder().decode(h.requests[3].body))).toEqual({ name: project.name,
      project: project.id, target: 'production', gitSource: { type: 'github', repoId: '123', ref: source.sha, sha: source.sha } });
    expect(h.requests.map(r => r.method)).toEqual(['GET', 'GET', 'GET', 'POST']);
  });

  it.each([['INITIALIZING', 'running'], ['BUILDING', 'running'], ['READY', 'succeeded'], ['ERROR', 'failed'], ['BLOCKED', 'failed'], ['CANCELED', 'cancelled']])(
    'observes exact retained deployment %s as %s without a write or retry', async (readyState, state) => {
      const h = boundary([{ body: { id: 'dpl_exact', projectId: project.id, readyState } },
        ...(readyState === 'READY' ? [{ body: serving }] : [])]);
      const result = await provider.observeVercelDeployment({ ...selection, providerDeploymentId: 'dpl_exact' }, h.context);
      expect(DeploymentTargetRoleResultV1Schema.parse(result)).toMatchObject({ state, providerDeploymentId: 'dpl_exact' });
      expect(h.requests.map(r => r.url)).toEqual(['https://api.vercel.com/v13/deployments/dpl_exact?teamId=team_exact&withGitRepoInfo=true',
        ...(readyState === 'READY' ? ['https://api.vercel.com/v9/projects/prj_exact?teamId=team_exact&rollbackInfo=true'] : [])]);
    });

  it.each([
    [{ readyState: 'ERROR', errorCode: 'BUILD_UTILS_SPAWN_1', errorMessage: 'Command "yarn build" exited with 1' }, 'BUILD_UTILS_SPAWN_1'],
    [{ readyState: 'BLOCKED' }, 'BLOCKED'],
    [{ readyState: 'READY', target: 'production', aliasError: { code: 'cert_missing', message: 'No certificate' } }, 'cert_missing'],
  ])('records why Vercel failed a deployment (%j)', async (native, nativeErrorCode) => {
    const h = boundary([{ body: { id: 'dpl_exact', projectId: project.id, ...native } }]);
    const result = await provider.observeVercelDeployment({ ...selection, providerDeploymentId: 'dpl_exact' }, h.context);
    expect(DeploymentTargetRoleResultV1Schema.parse(result)).toMatchObject({ state: 'failed', failureCause: {
      phase: 'deployment.vercel.observe', errorClass: 'Error', errorCode: 'deployment_failed', httpStatus: null, nativeErrorCode } });
  });

  it('does not replay an ambiguous create and cannot invent an id for recovery', async () => {
    const h = boundary([{ body: project }, { failure: true }]);
    expect(await provider.deployVercelCommit({ ...preparation, sourceIntent: source }, h.context))
      .toMatchObject({ v: 1, code: 'outcome_unknown', phase: 'send', retryable: false });
    expect(h.requests.map(r => r.method)).toEqual(['GET', 'POST']);
    expect(await provider.observeVercelDeployment(selection, h.context))
      .toMatchObject({ code: 'outcome_unknown', retryable: false });
    expect(h.requests).toHaveLength(2);
  });

  it.each(['ready', 'absent', 'duplicate', 'failed'] as const)(
    'reconciles an accepted Vercel create with a lost answer when the marked deployment is %s', async mode => {
      const actionOperationId = 'accepted-operation';
      let sends = 0;
      let mark: unknown;
      const http = createPluginHttpFixture({ async request(request) {
        const url = new URL(request.url);
        let value: unknown;
        if (request.method === 'POST' && url.pathname === '/v13/deployments') {
          sends++;
          mark = JSON.parse(new TextDecoder().decode(request.body)).meta?.happierDeploymentOperationId;
          throw new Error('answer was lost');
        } else if (url.pathname === '/v7/deployments') {
          expect(url.searchParams.get('teamId')).toBe(project.accountId);
          expect(url.searchParams.get('projectId')).toBe(project.id);
          const match = { uid: 'dpl_exact', projectId: project.id, meta: { happierDeploymentOperationId: mark } };
          const matches = mark === url.searchParams.get('meta-happierDeploymentOperationId') && mode !== 'absent'
            ? mode === 'duplicate' ? [match, { ...match, uid: 'dpl_duplicate' }] : [match] : [];
          value = { deployments: [...matches, { uid: 'dpl_legacy', projectId: project.id, meta: {} }],
            pagination: { next: null } };
        } else if (url.pathname === '/v13/deployments/dpl_exact') {
          value = { id: 'dpl_exact', projectId: project.id, target: 'production',
            ...(mode === 'failed' ? { readyState: 'ERROR', errorCode: 'BUILD_FAILED' } : { readyState: 'READY' }) };
        } else if (url.pathname === '/v9/projects/prj_exact') {
          value = mark ? { ...project, targets: { production: {
            ...serving.targets.production, alias: ['app.vercel.app'], url: 'app-exact.vercel.app',
          } } } : project;
        } else {
          throw new Error(`Unexpected request ${request.url}`);
        }
        return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(value)) };
      } });
      const context = { http, signal: new AbortController().signal, now: () => 1000 };
      const deploy = { ...preparation, sourceIntent: source, actionOperationId };
      await expect(provider.deployVercelCommit(deploy, context)).resolves.toMatchObject({ code: 'outcome_unknown' });
      const result = await provider.observeVercelDeployment({ ...deploy }, context);
      expect(result).toMatchObject(mode === 'ready'
        ? { state: 'succeeded', providerDeploymentId: 'dpl_exact', urls: ['https://app.vercel.app'] }
        : mode === 'failed'
          ? { state: 'failed', providerDeploymentId: 'dpl_exact', failureCause: { nativeErrorCode: 'BUILD_FAILED' } }
          : { code: 'outcome_unknown' });
      expect(mark).toBe(actionOperationId);
      expect(sends).toBe(1);
    });

  it('ends as a plain failure when the traffic read before the create gets no answer', async () => {
    const h = boundary([{ failure: true }]);
    expect(await provider.deployVercelCommit({ ...preparation, sourceIntent: source }, h.context))
      .toMatchObject({ v: 1, code: 'deployment_unavailable', phase: 'source' });
    expect(h.requests.map(r => r.method)).toEqual(['GET']);
  });

  it('keeps an accepted finished build pending when its address cannot be read yet', async () => {
    const deploymentId = 'dpl_new_after_rename';
    const renamed = { ...project, name: 'renamed-app' };
    const h = boundary([{ body: renamed }, { body: gitAccess }, { body: renamed },
      { body: { id: deploymentId, projectId: project.id, readyState: 'READY', target: 'production', url: 'app-exact.vercel.app' } },
      { status: 502, body: {} },
      { body: { id: deploymentId, projectId: project.id, readyState: 'READY', target: 'production', aliasAssigned: true, alias: ['app.vercel.app'] } },
      { body: { ...renamed, targets: { production: { id: deploymentId, aliasAssigned: true } } } }]);
    const prepared = await provider.prepareVercelProject(selection, h.context);
    if ('code' in prepared) throw new Error('Expected renamed project preparation');
    const accepted = DeploymentTargetRoleResultV1Schema.parse(await provider.deployVercelCommit({ ...prepared, sourceIntent: source }, h.context));
    expect(accepted).toMatchObject({ state: 'running', providerDeploymentId: deploymentId });
    expect(accepted).not.toHaveProperty('urls');
    expect(await provider.observeVercelDeployment({ ...prepared, providerDeploymentId: accepted.providerDeploymentId }, h.context))
      .toMatchObject({ state: 'succeeded', providerDeploymentId: deploymentId, urls: ['https://app.vercel.app'] });
    const writes = h.requests.filter(request => request.method === 'POST');
    expect(writes).toHaveLength(1);
    expect(JSON.parse(new TextDecoder().decode(writes[0].body))).toMatchObject({ name: renamed.name, project: project.id });
  });

  it('settles a structured create 503 by exact observation once the deployment id is known', async () => {
    const h = boundary([
      { body: project },
      { status: 503, body: { error: { code: 'service_unavailable' } } },
      { body: { id: 'dpl_exact', projectId: project.id, readyState: 'READY', target: 'production',
        aliasAssigned: true, alias: ['app.vercel.app'] } },
      { body: serving },
    ]);
    const input = { ...preparation, sourceIntent: source };
    await expect(provider.deployVercelCommit(input, h.context)).resolves.toMatchObject({
      code: 'outcome_unknown', phase: 'send', retryable: false,
      failureCause: { errorCode: 'service_unavailable', httpStatus: 503 },
    });
    await expect(provider.deployVercelCommit({ ...input, providerDeploymentId: 'dpl_exact' }, h.context)).resolves.toMatchObject({
      state: 'succeeded', providerDeploymentId: 'dpl_exact',
    });
    expect(h.requests.map(request => [request.method, new URL(request.url).pathname])).toEqual([
      ['GET', '/v9/projects/prj_exact'], ['POST', '/v13/deployments'], ['GET', '/v13/deployments/dpl_exact'], ['GET', '/v9/projects/prj_exact'],
    ]);
  });

  it('recovers an already retained deployment by observation instead of another deploy', async () => {
    const h = boundary([{ body: { id: 'dpl_exact', readyState: 'READY' } }, { body: serving }]);
    expect(await provider.deployVercelCommit({ ...preparation, sourceIntent: source, providerDeploymentId: 'dpl_exact' }, h.context))
      .toMatchObject({ state: 'succeeded', providerDeploymentId: 'dpl_exact' });
    expect(h.requests.map(r => r.method)).toEqual(['GET', 'GET']);
  });

  it('cancels exact in-progress work and reconciles a terminal-400 with one exact read', async () => {
    const h = boundary([{ status: 400, body: { error: { message: 'private vendor error' } } },
      { body: { id: 'dpl_exact', readyState: 'READY' } }, { body: serving }]);
    expect(await provider.cancelVercelDeployment({ ...selection, providerDeploymentId: 'dpl_exact' }, h.context))
      .toMatchObject({ state: 'succeeded' });
    expect(h.requests.map(r => [r.method, new URL(r.url).pathname])).toEqual([
      ['PATCH', '/v12/deployments/dpl_exact/cancel'], ['GET', '/v13/deployments/dpl_exact'], ['GET', '/v9/projects/prj_exact'],
    ]);
  });

  it('keeps malformed successful writes unknown and read failures typed without echoing payloads', async () => {
    const h = boundary([{ body: project }, { body: { id: 'dpl_exact', readyState: 'NEW_VENDOR_STATE', secret: 'private' } }]);
    expect(await provider.deployVercelCommit({ ...preparation, sourceIntent: source }, h.context))
      .toEqual({ v: 1, state: 'outcome_unknown', providerDeploymentId: 'dpl_exact', observedAtMs: 1000 });
    const denied = boundary([{ status: 403, body: { error: { message: 'private' } } }]);
    await expect(provider.observeVercelDeployment({ ...selection, providerDeploymentId: 'dpl_exact' }, denied.context))
      .rejects.toMatchObject({ code: 'deployment_platform_key_refused',
        data: { failureCause: { errorCode: null, httpStatus: 403 } } });
  });

  it('keeps a missing-id write unknown without replaying it', async () => {
    for (const response of [{ body: { readyState: 'QUEUED' } }]) {
      const h = boundary([{ body: project }, response]);
      expect(await provider.deployVercelCommit({ ...preparation, sourceIntent: source }, h.context))
        .toEqual({ v: 1, code: 'outcome_unknown', phase: 'send', retryable: false });
      expect(h.requests.map(r => r.method)).toEqual(['GET', 'POST']);
    }
  });

  it('refuses to create a Preview from a saved scope when Vercel would make it the first Production deploy', async () => {
    const h = boundary([{ body: { deployments: [] } }]);
    const preview = { ...preparation,
      providerIdentity: { ...identity, providerEnvironment: 'preview:"feature/exact"' },
      providerEnvironment: { kind: 'native', selection: { kind: 'preview', gitBranch: 'feature/exact' } } as const };
    await expect(provider.deployVercelCommit({ ...preview, sourceIntent: source }, h.context))
      .rejects.toMatchObject({ code: 'unsupported_action', retryable: false, details: { reason: 'preview_requires_first_production' } });
    expect(h.requests.map(r => [r.method, r.url])).toEqual([
      ['GET', 'https://api.vercel.com/v7/deployments?teamId=team_exact&projectId=prj_exact&target=production&limit=1'],
    ]);
  });

  it('keeps production, branch preview and custom payloads isolated', async () => {
    const cases = [
      { providerEnvironment: { kind: 'native' as const, selection: { kind: 'preview' as const, gitBranch: 'feature/exact' } }, fields: {} },
      { providerEnvironment: { kind: 'native' as const, selection: { kind: 'custom' as const, id: 'env_exact' } }, fields: { customEnvironmentSlugOrId: 'env_exact' } },
    ];
    for (const sample of cases) {
      const h = boundary([
        ...(sample.providerEnvironment.selection.kind === 'preview' ? [{ body: { deployments: [{ uid: 'dpl_first', target: 'production' }] } }] : []),
        { body: { id: 'dpl_exact', readyState: 'BUILDING' } },
      ]);
      await provider.deployVercelCommit({ ...preparation, providerEnvironment: sample.providerEnvironment, sourceIntent: source }, h.context);
      const sent = JSON.parse(new TextDecoder().decode(h.requests.find(request => request.method === 'POST')?.body));
      expect(sent).toEqual({ name: project.name, project: project.id, ...sample.fields,
        gitSource: { type: 'github', repoId: '123', ref: sample.providerEnvironment.selection.kind === 'preview' ? 'feature/exact' : source.sha, sha: source.sha } });
      expect(sent).not.toHaveProperty('target');
    }
  });

  it('normalizes confirmed cancellation and observes response loss without repeating cancel', async () => {
    const confirmed = boundary([{ body: { id: 'dpl_exact', readyState: 'CANCELED' } }]);
    expect(await provider.cancelVercelDeployment({ ...selection, providerDeploymentId: 'dpl_exact' }, confirmed.context))
      .toMatchObject({ state: 'cancelled' });
    const lost = boundary([{ failure: true }, { body: { id: 'dpl_exact', readyState: 'BUILDING' } }]);
    expect(await provider.cancelVercelDeployment({ ...selection, providerDeploymentId: 'dpl_exact' }, lost.context))
      .toMatchObject({ state: 'running', providerDeploymentId: 'dpl_exact' });
    expect(lost.requests.map(r => r.method)).toEqual(['PATCH', 'GET']);
  });

  it.each([
    { failure: new PluginError({ code: 'plugin_fetch_response_too_large' }) },
    { status: 503, body: { error: { code: 'service_unavailable' } } },
  ])('settles an uncertain cancel with one exact read (%j)', async response => {
    const h = boundary([response, { body: { id: 'dpl_exact', readyState: 'CANCELED' } }]);
    await expect(provider.cancelVercelDeployment({ ...selection, providerDeploymentId: 'dpl_exact' }, h.context))
      .resolves.toMatchObject({ state: 'cancelled', providerDeploymentId: 'dpl_exact' });
    expect(h.requests.map(r => [r.method, new URL(r.url).pathname])).toEqual([
      ['PATCH', '/v12/deployments/dpl_exact/cancel'], ['GET', '/v13/deployments/dpl_exact'],
    ]);
  });

  it.each([
    { response: { status: 403, body: { error: { code: 'forbidden' } } }, code: 'deployment_platform_key_refused' },
    { response: { abort: true, failure: new PluginError({ code: 'plugin_fetch_response_too_large' }) }, code: 'outcome_unknown' },
  ])('preserves $code and stops after PATCH when cancel cannot be observed', async ({ response, code }) => {
    const h = boundary([response]);
    await expect(provider.cancelVercelDeployment({ ...selection, providerDeploymentId: 'dpl_exact' }, h.context))
      .rejects.toMatchObject({ code });
    expect(h.requests.map(r => r.method)).toEqual(['PATCH']);
  });

  it('stops a cancelled local operation before HTTP and forwards cancellation to body completion', async () => {
    const h = boundary([{ body: project }]);
    h.controller.abort();
    await expect(provider.prepareVercelProject(selection, h.context)).rejects.toMatchObject({ name: 'AbortError' });
    expect(h.requests).toHaveLength(0);
    const live = boundary([{ body: project }, { body: gitAccess }]);
    await provider.prepareVercelProject(selection, live.context);
    expect(live.signals).toEqual([live.context.signal, live.context.signal]);
  });

  it.each([
    { error: { code: 'installation_not_found', message: 'private' } }, { repos: [] },
    { repos: [{ id: 123, provider: 'github', namespace: 'another-owner', slug: 'app' }] },
    { repos: [{ id: 456, provider: 'github', namespace: 'example', slug: 'app' }] },
  ])(
    'offers the documented GitHub grant when the retained link has no repository access: %j', async searchResult => {
    const h = boundary([{ body: project }, { body: searchResult }]);
    expect(await provider.prepareVercelProject(selection, h.context))
      .toMatchObject({ repositoryAccess: { status: 'needsGitAccess', repository,
        grantUrl: 'https://github.com/apps/vercel/installations/new' } });
    expect(h.requests.map(r => r.method)).toEqual(['GET', 'GET']);
  });

  it.each([
    { ...repository, deployment: 'https://github.example.test' },
    { kind: 'gitlab' as const, deployment: 'https://gitlab.example.test', repository: 'example/app' },
    { kind: 'bitbucket' as const, deployment: 'https://bitbucket.example.test', repository: 'example/app' },
  ])('returns a typed refusal instead of an empty Git grant for unsupported repository %j', async repository => {
    const h = boundary([{ body: project }]);
    expect(await provider.prepareVercelProject({ ...selection, repository }, h.context))
      .toMatchObject({ code: 'unsupported_action', phase: 'link', retryable: false });
  });

  it.each([
    ['structured 404', { status: 404, body: { error: { code: 'not_found', message: 'Not Found' } } }],
    ['empty 404', { status: 404, body: {} }],
  ] as const)('reuses authoritative project.link when project-scoped search-repo returns %s', async (_label, searchResponse) => {
    const h = boundary([{ body: project }, searchResponse]);
    await expect(provider.prepareVercelProject(selection, h.context)).resolves.toMatchObject({
      providerIdentity: identity,
      providerEnvironment: environment,
      projectName: project.name,
      repositoryAccess: { status: 'ready', repository },
      gitSource: { type: 'github', repoId: '123' },
    });
    expect(h.requests.map(r => [r.method, new URL(r.url).pathname])).toEqual([
      ['GET', '/v9/projects/prj_exact'],
      ['GET', '/v1/integrations/search-repo'],
    ]);
  });

  it('preserves a structured installation_not_found 404 as needsGitAccess instead of falling back to project.link', async () => {
    const h = boundary([
      { body: project },
      { status: 404, body: { error: { code: 'installation_not_found', message: 'private' } } },
    ]);
    await expect(provider.prepareVercelProject(selection, h.context)).rejects.toMatchObject({
      code: 'needsGitAccess',
      data: {
        details: {
          phase: 'link',
          reason: 'vercel_github_app_required',
          grantUrl: 'https://github.com/apps/vercel/installations/new',
        },
        failureCause: { errorCode: 'installation_not_found', httpStatus: 404 },
      },
    });
    expect(h.requests.map(r => [r.method, new URL(r.url).pathname])).toEqual([
      ['GET', '/v9/projects/prj_exact'],
      ['GET', '/v1/integrations/search-repo'],
    ]);
  });

  it('passes namespaceId and installationId from project.link to search-repo when present', async () => {
    const orgRepo = { kind: 'github' as const, deployment: 'https://github.com', repository: 'hapier-qa/qa-delta-deploy-core-a-1211-public' };
    const orgProject = {
      id: 'prj_exact', accountId: 'team_exact', name: 'qa-delta',
      link: { type: 'github', org: 'hapier-qa', repo: 'qa-delta-deploy-core-a-1211-public', repoId: 999, repoOwnerId: 777, installationId: 888 },
    };
    const h = boundary([
      { body: orgProject },
      { body: { repos: [{ id: 999, provider: 'github', namespace: 'hapier-qa', slug: 'qa-delta-deploy-core-a-1211-public' }] } },
    ]);
    const prepared = await provider.prepareVercelProject({ ...selection, repository: orgRepo }, h.context);
    expect(prepared).toMatchObject({
      repositoryAccess: { status: 'ready', repository: orgRepo },
      gitSource: { type: 'github', repoId: '999' },
    });
    const searchUrl = new URL(h.requests[1]!.url);
    expect(searchUrl.searchParams.get('query')).toBe('qa-delta-deploy-core-a-1211-public');
    expect(searchUrl.searchParams.get('namespaceId')).toBe('777');
    expect(searchUrl.searchParams.get('installationId')).toBe('888');
  });

  it('resolves the Vercel GitHub namespace via git-namespaces without teamId when search-repo returns installation_not_found for project.link.repoOwnerId', async () => {
    const orgRepo = { kind: 'github' as const, deployment: 'https://github.com', repository: 'hapier-qa/platforms-qa-1210-fork-133454' };
    const orgProject = {
      id: 'prj_exact', accountId: 'team_exact', name: 'qa-fork',
      link: { type: 'github', org: 'hapier-qa', repo: 'platforms-qa-1210-fork-133454', repoId: 1491350774, repoOwnerId: 21000001 },
    };
    const requests: HttpRequest[] = [];
    const responses = [
      { body: orgProject },
      { status: 400, body: { error: { code: 'installation_not_found', message: 'Installation not found' } } },
      { body: [
        { id: 99000001, provider: 'github', slug: 'other-org', name: 'Other Org', ownerType: 'team' },
        { id: 88000002, provider: 'github', slug: 'Hapier-QA', name: 'Hapier QA', ownerType: 'team' },
      ] },
      { body: { repos: [{ id: 1491350774, provider: 'github', namespace: 'hapier-qa', slug: 'platforms-qa-1210-fork-133454' }] } },
    ];
    const http = createPluginHttpFixture({ async request(request) {
      requests.push(request);
      const parsed = new URL(request.url);
      if (parsed.pathname === '/v1/integrations/git-namespaces' && parsed.searchParams.has('teamId')) {
        return { status: 400, finalUrl: request.url, headers: {},
          body: new TextEncoder().encode(JSON.stringify({ error: { code: 'bad_request', message: 'Invalid query parameter teamId' } })) };
      }
      const response = responses[requests.length - 1]!;
      return { status: response.status ?? 200, finalUrl: request.url, headers: {},
        body: new TextEncoder().encode(JSON.stringify(response.body)) };
    } });
    const prepared = await provider.prepareVercelProject({ ...selection, repository: orgRepo },
      { http, signal: new AbortController().signal, now: () => 1000 });
    expect(prepared).toMatchObject({
      repositoryAccess: { status: 'ready', repository: orgRepo },
      gitSource: { type: 'github', repoId: '1491350774' },
    });
    expect(requests.map(r => [r.method, r.url])).toEqual([
      ['GET', 'https://api.vercel.com/v9/projects/prj_exact?teamId=team_exact'],
      ['GET', 'https://api.vercel.com/v1/integrations/search-repo?teamId=team_exact&provider=github&query=platforms-qa-1210-fork-133454&namespaceId=21000001'],
      ['GET', 'https://api.vercel.com/v1/integrations/git-namespaces?provider=github'],
      ['GET', 'https://api.vercel.com/v1/integrations/search-repo?teamId=team_exact&provider=github&query=platforms-qa-1210-fork-133454&namespaceId=88000002'],
    ]);
    expect(new URL(requests[2]!.url).searchParams.has('teamId')).toBe(false);
    expect(new URL(requests[3]!.url).searchParams.get('teamId')).toBe('team_exact');
  });

  it('fails closed with installation_not_found when git-namespaces has no matching namespace or the retried search-repo also fails', async () => {
    const orgRepo = { kind: 'github' as const, deployment: 'https://github.com', repository: 'hapier-qa/platforms-qa-1210-fork-133454' };
    const orgProject = {
      id: 'prj_exact', accountId: 'team_exact', name: 'qa-fork',
      link: { type: 'github', org: 'hapier-qa', repo: 'platforms-qa-1210-fork-133454', repoId: 1491350774, repoOwnerId: 21000001 },
    };
    const noMatch = boundary([
      { body: orgProject },
      { status: 400, body: { error: { code: 'installation_not_found', message: 'Installation not found' } } },
      { body: [
        { id: 99000001, provider: 'github', slug: 'other-org', name: 'Other Org', ownerType: 'team' },
        { id: 21000001, provider: 'github', slug: 'hapier-qa', name: 'Hapier QA', ownerType: 'team' },
      ] },
    ]);
    await expect(provider.prepareVercelProject({ ...selection, repository: orgRepo }, noMatch.context)).rejects.toMatchObject({
      code: 'needsGitAccess',
      data: {
        details: { phase: 'link', reason: 'vercel_github_app_required', grantUrl: 'https://github.com/apps/vercel/installations/new' },
        failureCause: { errorCode: 'installation_not_found', httpStatus: 400 },
      },
    });
    expect(noMatch.requests.map(r => [r.method, new URL(r.url).pathname])).toEqual([
      ['GET', '/v9/projects/prj_exact'],
      ['GET', '/v1/integrations/search-repo'],
      ['GET', '/v1/integrations/git-namespaces'],
    ]);

    const retryFailed = boundary([
      { body: orgProject },
      { status: 400, body: { error: { code: 'installation_not_found', message: 'Installation not found' } } },
      { body: [{ id: 88000002, provider: 'github', slug: 'hapier-qa', name: 'Hapier QA', ownerType: 'team' }] },
      { status: 400, body: { error: { code: 'installation_not_found', message: 'Installation not found' } } },
    ]);
    await expect(provider.prepareVercelProject({ ...selection, repository: orgRepo }, retryFailed.context)).rejects.toMatchObject({
      code: 'needsGitAccess',
      data: {
        details: { phase: 'link', reason: 'vercel_github_app_required', grantUrl: 'https://github.com/apps/vercel/installations/new' },
        failureCause: { errorCode: 'installation_not_found', httpStatus: 400 },
      },
    });
    expect(retryFailed.requests.map(r => [r.method, new URL(r.url).pathname])).toEqual([
      ['GET', '/v9/projects/prj_exact'],
      ['GET', '/v1/integrations/search-repo'],
      ['GET', '/v1/integrations/git-namespaces'],
      ['GET', '/v1/integrations/search-repo'],
    ]);
  });

  it('does not call git-namespaces when the initial search-repo succeeds with project.link.repoOwnerId', async () => {
    const orgRepo = { kind: 'github' as const, deployment: 'https://github.com', repository: 'hapier-qa/platforms-qa-1210-fork-133454' };
    const orgProject = {
      id: 'prj_exact', accountId: 'team_exact', name: 'qa-fork',
      link: { type: 'github', org: 'hapier-qa', repo: 'platforms-qa-1210-fork-133454', repoId: 1491350774, repoOwnerId: 21000001 },
    };
    const h = boundary([
      { body: orgProject },
      { body: { repos: [{ id: 1491350774, provider: 'github', namespace: 'hapier-qa', slug: 'platforms-qa-1210-fork-133454' }] } },
    ]);
    const prepared = await provider.prepareVercelProject({ ...selection, repository: orgRepo }, h.context);
    expect(prepared).toMatchObject({
      repositoryAccess: { status: 'ready', repository: orgRepo },
      gitSource: { type: 'github', repoId: '1491350774' },
    });
    expect(h.requests.map(r => [r.method, new URL(r.url).pathname])).toEqual([
      ['GET', '/v9/projects/prj_exact'],
      ['GET', '/v1/integrations/search-repo'],
    ]);
  });

  it('rejects a retried search-repo response whose repo id does not match project.link.repoId', async () => {
    const orgRepo = { kind: 'github' as const, deployment: 'https://github.com', repository: 'hapier-qa/platforms-qa-1210-fork-133454' };
    const orgProject = {
      id: 'prj_exact', accountId: 'team_exact', name: 'qa-fork',
      link: { type: 'github', org: 'hapier-qa', repo: 'platforms-qa-1210-fork-133454', repoId: 1491350774, repoOwnerId: 21000001 },
    };
    const h = boundary([
      { body: orgProject },
      { status: 400, body: { error: { code: 'installation_not_found', message: 'Installation not found' } } },
      { body: [{ id: 88000002, provider: 'github', slug: 'hapier-qa', name: 'Hapier QA', ownerType: 'team' }] },
      { body: { repos: [{ id: 999999999, provider: 'github', namespace: 'hapier-qa', slug: 'platforms-qa-1210-fork-133454' }] } },
    ]);
    const prepared = await provider.prepareVercelProject({ ...selection, repository: orgRepo }, h.context);
    expect(prepared).toMatchObject({
      repositoryAccess: { status: 'needsGitAccess', repository: orgRepo, grantUrl: 'https://github.com/apps/vercel/installations/new' },
    });
    expect(prepared).not.toHaveProperty('gitSource');
    expect(h.requests.map(r => [r.method, new URL(r.url).pathname])).toEqual([
      ['GET', '/v9/projects/prj_exact'],
      ['GET', '/v1/integrations/search-repo'],
      ['GET', '/v1/integrations/git-namespaces'],
      ['GET', '/v1/integrations/search-repo'],
    ]);
  });

  it.each([
    { status: 400, errorCode: 'bad_request', expectedCode: 'provider_request_failed' },
    { status: 403, errorCode: 'forbidden', expectedCode: 'deployment_platform_key_refused' },
    { status: 403, errorCode: 'forbidden', expectedCode: 'vercel_permissions_update_required',
      message: 'Not authorized: Trying to access resource under scope "team_exact". You must re-authenticate to this scope.' },
  ])('surfaces typed provider refusal ($status $errorCode as $expectedCode) from git-namespaces instead of swallowing it as needsGitAccess', async sample => {
    const orgRepo = { kind: 'github' as const, deployment: 'https://github.com', repository: 'hapier-qa/platforms-qa-1210-fork-133454' };
    const orgProject = {
      id: 'prj_exact', accountId: 'team_exact', name: 'qa-fork',
      link: { type: 'github', org: 'hapier-qa', repo: 'platforms-qa-1210-fork-133454', repoId: 1491350774, repoOwnerId: 21000001 },
    };
    const h = boundary([
      { body: orgProject },
      { status: 400, body: { error: { code: 'installation_not_found', message: 'Installation not found' } } },
      { status: sample.status, body: { error: { code: sample.errorCode, message: 'message' in sample ? sample.message : 'Provider refusal' } } },
    ]);
    await expect(provider.prepareVercelProject({ ...selection, repository: orgRepo }, h.context)).rejects.toMatchObject({
      code: sample.expectedCode,
      data: {
        failureCause: { errorCode: sample.errorCode, httpStatus: sample.status },
      },
    });
    expect(h.requests.map(r => [r.method, new URL(r.url).pathname])).toEqual([
      ['GET', '/v9/projects/prj_exact'],
      ['GET', '/v1/integrations/search-repo'],
      ['GET', '/v1/integrations/git-namespaces'],
    ]);
  });

  it('refuses cleanly with typed causes when project.link is unlinked or search-repo returns an explicit refusal', async () => {
    const unlinked = boundary([{ body: { id: project.id, accountId: project.accountId, name: project.name } }, { status: 404, body: {} }]);
    const unlinkedPrepared = await provider.prepareVercelProject(selection, unlinked.context);
    expect(unlinkedPrepared).toMatchObject({
      repositoryAccess: { status: 'needsGitAccess', repository, grantUrl: 'https://github.com/apps/vercel/installations/new' },
    });
    expect(unlinkedPrepared).not.toHaveProperty('gitSource');

    const repoNotFound = boundary([
      { body: project },
      { status: 404, body: { error: { code: 'repo_not_found', message: 'Repository not found' } } },
    ]);
    await expect(provider.prepareVercelProject(selection, repoNotFound.context)).rejects.toMatchObject({
      code: 'needsGitAccess',
      data: { failureCause: { errorCode: 'repo_not_found', httpStatus: 404 } },
    });

    const forbidden = boundary([
      { body: project },
      { status: 403, body: { error: { code: 'forbidden', message: 'Forbidden' } } },
    ]);
    await expect(provider.prepareVercelProject(selection, forbidden.context)).rejects.toMatchObject({
      code: 'deployment_platform_key_refused',
      data: { failureCause: { errorCode: 'forbidden', httpStatus: 403 } },
    });
  });
});


it('retains an acknowledged native response when cancellation arrives with it', async () => {
  const controller = new AbortController();
  const response = { status: 200, headers: {}, body: new TextEncoder().encode('{"id":"prj_ack"}') };
  const http = createPluginHttpFixture({ async request() { controller.abort(); return response; } });
  expect(await provider.vercelRequest({ http, signal: controller.signal, now: Date.now },
    'https://api.vercel.com/v11/projects', ['write', 'POST'])).toMatchObject(response);
});


it.each(['service_unavailable', undefined])('retains the structured provider diagnostic on a project write with unknown outcome (%s)', async code => {
  const http = createPluginHttpFixture({ async request() {
    return { status: 503, headers: {}, body: new TextEncoder().encode(JSON.stringify({ error: code ? { code } : { message: 'private' } })) };
  } });
  await expect(provider.vercelRequest({ http, signal: new AbortController().signal, now: Date.now },
    'https://api.vercel.com/v11/projects', ['write', 'POST'], undefined, 'link')).rejects.toMatchObject({ code: 'outcome_unknown',
      data: { failureCause: { httpStatus: 503, errorCode: code ?? null } } });
});

describe('Vercel findPreview role (PF-02)', () => {
  const headSha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
  const findPreviewInput = {
    providerIdentity: { ...identity, providerEnvironment: 'preview' },
    repository,
    pullRequestNumber: 42,
    headBranch: 'feat/preview-lookup',
    headSha,
  };

  it('matches an exact single PR + SHA preview deployment and normalizes https URL', async () => {
    const h = boundary([{
      body: {
        deployments: [
          {
            uid: 'dpl_wrong_pr',
            url: 'app-wrong-pr.vercel.app',
            state: 'READY',
            target: 'preview',
            meta: { githubPrId: '99', githubCommitSha: headSha },
          },
          {
            uid: 'dpl_wrong_sha',
            url: 'app-wrong-sha.vercel.app',
            state: 'READY',
            target: 'preview',
            meta: { githubPrId: '42', githubCommitSha: 'f'.repeat(40) },
          },
          {
            uid: 'dpl_pr42_exact',
            url: 'app-pr42-exact.vercel.app',
            readyState: 'READY',
            target: 'preview',
            meta: { githubPrId: '42', githubCommitSha: headSha.toUpperCase() },
          },
        ],
      },
    }]);
    const result = await provider.findVercelPreviewDeployment(findPreviewInput, h.context);
    expect(result).toEqual({
      v: 1,
      kind: 'matched',
      providerDeploymentId: 'dpl_pr42_exact',
      url: 'https://app-pr42-exact.vercel.app',
      state: 'succeeded',
    });
    expect(h.requests).toHaveLength(1);
    const reqUrl = new URL(h.requests[0].url);
    expect(h.requests[0].method).toBe('GET');
    expect(reqUrl.pathname).toBe('/v6/deployments');
    expect(reqUrl.searchParams.get('projectId')).toBe('prj_exact');
    expect(reqUrl.searchParams.get('teamId')).toBe('team_exact');
    expect(reqUrl.searchParams.get('target')).toBe('preview');
    expect(reqUrl.searchParams.get('sha')).toBe(headSha);
    expect(reqUrl.searchParams.get('limit')).toBe('10');
  });

  it('returns unmatched when 0 deployments match or only mismatched PR ID / SHA exist', async () => {
    const empty = boundary([{ body: { deployments: [] } }]);
    expect(await provider.findVercelPreviewDeployment(findPreviewInput, empty.context)).toEqual({ v: 1, kind: 'unmatched' });

    const mismatched = boundary([{
      body: {
        deployments: [
          { uid: 'dpl_other_pr', url: 'other-pr.vercel.app', state: 'READY', target: 'preview', meta: { githubPrId: '7', githubCommitSha: headSha } },
          { uid: 'dpl_other_sha', url: 'other-sha.vercel.app', state: 'READY', target: 'preview', meta: { githubPrId: '42', githubCommitSha: 'b'.repeat(40) } },
          { uid: 'dpl_prod', url: 'prod.vercel.app', state: 'READY', target: 'production', meta: { githubPrId: '42', githubCommitSha: headSha } },
        ],
      },
    }]);
    expect(await provider.findVercelPreviewDeployment(findPreviewInput, mismatched.context)).toEqual({ v: 1, kind: 'unmatched' });
  });

  it('returns unmatched when >1 deployments match (ambiguous) or pullRequestNumber is missing', async () => {
    const ambiguous = boundary([{
      body: {
        deployments: [
          { uid: 'dpl_one', url: 'one.vercel.app', state: 'READY', target: 'preview', meta: { githubPrId: '42', githubCommitSha: headSha } },
          { uid: 'dpl_two', url: 'two.vercel.app', state: 'BUILDING', target: 'preview', meta: { githubPrId: '42', githubCommitSha: headSha } },
        ],
      },
    }]);
    expect(await provider.findVercelPreviewDeployment(findPreviewInput, ambiguous.context)).toEqual({ v: 1, kind: 'unmatched' });

    const noPr = boundary([]);
    const { pullRequestNumber: _omitted, ...withoutPr } = findPreviewInput;
    expect(await provider.findVercelPreviewDeployment(withoutPr, noPr.context)).toEqual({ v: 1, kind: 'unmatched' });
    expect(noPr.requests).toHaveLength(0);
  });

  it('keeps 1 read on a terminal page, follows until=<next> on non-terminal pages, and fails closed on duplicates or malformed pagination', async () => {
    // Terminal single page -> 1 HTTP request
    const single = boundary([{
      body: {
        deployments: [{
          uid: 'dpl_single',
          url: 'single-pr42.vercel.app',
          readyState: 'READY',
          target: 'preview',
          meta: { githubPrId: '42', githubCommitSha: headSha },
        }],
        pagination: { count: 1, next: null, prev: null },
      },
    }]);
    expect(await provider.findVercelPreviewDeployment(findPreviewInput, single.context)).toEqual({
      v: 1, kind: 'matched', providerDeploymentId: 'dpl_single', url: 'https://single-pr42.vercel.app', state: 'succeeded',
    });
    expect(single.requests).toHaveLength(1);

    // Non-terminal page 1 with 1 match + hidden duplicate on page 2 -> unmatched (early exit)
    const hiddenDup = boundary([
      {
        body: {
          deployments: [{
            uid: 'dpl_page1',
            url: 'page1-pr42.vercel.app',
            readyState: 'READY',
            target: 'preview',
            meta: { githubPrId: '42', githubCommitSha: headSha },
          }],
          pagination: { count: 10, next: 1700000100, prev: null },
        },
      },
      {
        body: {
          deployments: [{
            uid: 'dpl_page2_dup',
            url: 'page2-pr42.vercel.app',
            readyState: 'READY',
            target: 'preview',
            meta: { githubPrId: '42', githubCommitSha: headSha },
          }],
          pagination: { count: 10, next: 1700000000, prev: 1700000100 },
        },
      },
    ]);
    expect(await provider.findVercelPreviewDeployment(findPreviewInput, hiddenDup.context)).toEqual({ v: 1, kind: 'unmatched' });
    expect(hiddenDup.requests).toHaveLength(2);
    expect(new URL(hiddenDup.requests[1].url).searchParams.get('until')).toBe('1700000100');

    // Non-terminal page 1 with 1 match + no duplicate on terminal page 2 -> matched
    const continuedUnique = boundary([
      {
        body: {
          deployments: [{
            uid: 'dpl_unique_p1',
            url: 'unique-p1.vercel.app',
            readyState: 'READY',
            target: 'preview',
            meta: { githubPrId: '42', githubCommitSha: headSha },
          }],
          pagination: { count: 10, next: 1700000200, prev: null },
        },
      },
      {
        body: {
          deployments: [{
            uid: 'dpl_other_p2',
            url: 'other-p2.vercel.app',
            readyState: 'READY',
            target: 'preview',
            meta: { githubPrId: '99', githubCommitSha: headSha },
          }],
          pagination: { count: 1, next: null, prev: 1700000200 },
        },
      },
    ]);
    expect(await provider.findVercelPreviewDeployment(findPreviewInput, continuedUnique.context)).toEqual({
      v: 1, kind: 'matched', providerDeploymentId: 'dpl_unique_p1', url: 'https://unique-p1.vercel.app', state: 'succeeded',
    });
    expect(continuedUnique.requests).toHaveLength(2);
    expect(new URL(continuedUnique.requests[1].url).searchParams.get('until')).toBe('1700000200');

    // Malformed pagination -> fails closed
    const malformed = boundary([{
      body: {
        deployments: [{
          uid: 'dpl_malformed',
          url: 'malformed.vercel.app',
          readyState: 'READY',
          target: 'preview',
          meta: { githubPrId: '42', githubCommitSha: headSha },
        }],
        pagination: { next: 'not-a-number' },
      },
    }]);
    expect(await provider.findVercelPreviewDeployment(findPreviewInput, malformed.context)).toEqual({ v: 1, kind: 'unmatched' });
  });

  it('batches N=4 visible PRs into exactly 1 Vercel list read and correlates each PR locally (C9)', async () => {
    const sha41 = '1'.repeat(40);
    const sha42 = '2'.repeat(40);
    const sha43 = '3'.repeat(40);
    const sha44 = '4'.repeat(40);
    const h = boundary([{
      body: {
        deployments: [
          { uid: 'dpl_41', url: 'pr41.vercel.app', readyState: 'READY', target: 'preview', meta: { githubPrId: '41', githubCommitSha: sha41 } },
          { uid: 'dpl_42', url: 'pr42.vercel.app', readyState: 'BUILDING', target: 'preview', meta: { githubPrId: '42', githubCommitSha: sha42.toUpperCase() } },
          { uid: 'dpl_43_a', url: 'pr43a.vercel.app', readyState: 'READY', target: 'preview', meta: { githubPrId: '43', githubCommitSha: sha43 } },
          { uid: 'dpl_43_b', url: 'pr43b.vercel.app', readyState: 'READY', target: 'preview', meta: { githubPrId: '43', githubCommitSha: sha43 } },
          { uid: 'dpl_44_prod', url: 'prod.vercel.app', readyState: 'READY', target: 'production', meta: { githubPrId: '44', githubCommitSha: sha44 } },
        ],
        pagination: { count: 5, next: null, prev: null },
      },
    }]);
    const result = await provider.findVercelPreviewDeployment({
      providerIdentity: findPreviewInput.providerIdentity,
      repository,
      pullRequests: [
        { key: 'pr:41', pullRequestNumber: 41, headBranch: 'feat/41', headSha: sha41 },
        { key: 'pr:42', pullRequestNumber: 42, headBranch: 'feat/42', headSha: sha42 },
        { key: 'pr:43', pullRequestNumber: 43, headBranch: 'feat/43', headSha: sha43 },
        { key: 'pr:44', pullRequestNumber: 44, headBranch: 'feat/44', headSha: sha44 },
      ],
    }, h.context);
    expect(h.requests).toHaveLength(1);
    const reqUrl = new URL(h.requests[0].url);
    expect(reqUrl.pathname).toBe('/v6/deployments');
    expect(reqUrl.searchParams.get('projectId')).toBe('prj_exact');
    expect(reqUrl.searchParams.get('target')).toBe('preview');
    expect(reqUrl.searchParams.get('sha')).toBeNull();
    expect(result).toEqual({
      v: 1,
      kind: 'batch',
      results: [
        { key: 'pr:41', result: { v: 1, kind: 'matched', providerDeploymentId: 'dpl_41', url: 'https://pr41.vercel.app', state: 'succeeded' } },
        { key: 'pr:42', result: { v: 1, kind: 'matched', providerDeploymentId: 'dpl_42', url: 'https://pr42.vercel.app', state: 'running' } },
        { key: 'pr:43', result: { v: 1, kind: 'unmatched' } },
        { key: 'pr:44', result: { v: 1, kind: 'unmatched' } },
      ],
    });
  });

  it.each([false, true])('filters a keyed lookup past unrelated history and preserves ambiguity (duplicate: %s)', async duplicate => {
    const match = {
      uid: 'dpl_exact',
      url: 'exact.vercel.app',
      state: 'READY',
      meta: { githubPrId: '42', githubCommitSha: headSha },
    };
    const history = [
      ...Array.from({ length: 2_000 }, (_, i) => ({
        ...match, uid: `dpl_unrelated_${i}`, meta: { ...match.meta, githubCommitSha: 'b'.repeat(40) },
      })),
      match,
      ...(duplicate ? [{ ...match, uid: 'dpl_duplicate' }] : []),
    ];
    const queriedShas: (string | null)[] = [];
    const http = createPluginHttpFixture({ async request(request) {
      const query = new URL(request.url).searchParams;
      const sha = query.get('sha');
      queriedShas.push(sha);
      const rows = sha ? history.filter(row => row.meta.githubCommitSha === sha) : history;
      const start = Number(query.get('until'));
      const deployments = rows.slice(start, start + Number(query.get('limit')));
      const end = start + deployments.length;
      return { status: 200, finalUrl: request.url, headers: {},
        body: new TextEncoder().encode(JSON.stringify({ deployments, pagination: { next: end < rows.length ? end : null } })),
      };
    } });
    const result = await provider.findVercelPreviewDeployment({
      providerIdentity: findPreviewInput.providerIdentity,
      repository,
      pullRequests: [{ key: 'pr:42', pullRequestNumber: 42, headBranch: findPreviewInput.headBranch, headSha }],
    }, { http, signal: new AbortController().signal, now: () => 1000 });
    expect(result).toEqual({ v: 1, kind: 'batch', results: [{
      key: 'pr:42',
      result: duplicate ? { v: 1, kind: 'unmatched' }
        : { v: 1, kind: 'matched', providerDeploymentId: 'dpl_exact', url: 'https://exact.vercel.app', state: 'succeeded' },
    }] });
    expect(queriedShas).toEqual([headSha]);
  });

  it('exposes findPreview on the Vercel manifest, action handler, and hosted deployment roles', async () => {
    const target = entry.manifest.contributes?.deploymentTargets?.find(t => t.targetKind === 'vercel');
    expect(target?.role === 'runtime' && target.actions.findPreview).toBe('find-preview');
    expect(vercelHostedDeploymentSupportsRole('findPreview')).toBe(true);

    const h = boundary([{
      body: {
        deployments: [{
          uid: 'dpl_kit_42',
          url: 'https://kit-pr42.vercel.app',
          readyState: 'BUILDING',
          target: 'preview',
          meta: { githubPrId: '42', githubCommitSha: headSha },
        }],
      },
    }]);
    const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http: h.context.http } });
    try {
      const credentialRef = { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'profile' };
      const outcome = await kit.invokeAction('find-preview', {
        v: 1, serverId: 'home', environmentId: 'env-1', expectedRevision: 1,
        targetLinkId: 'link-1', expectedTargetLinkRevision: 1,
        credentialRef,
        credentialPrincipal: {
          kind: 'account', accountId: 'owner',
          purpose: { consumer: { pluginId: entry.manifest.id, localId: 'find-preview' }, purpose: 'deploy.manage' },
          target: { kind: 'account', account: credentialRef },
        },
        providerIdentity: findPreviewInput.providerIdentity,
        providerEnvironment: { kind: 'native', selection: { kind: 'preview', gitBranch: 'feat/preview-lookup' } },
        repository,
        pullRequestNumber: 42,
        headBranch: 'feat/preview-lookup',
        headSha,
      });
      expect(outcome).toEqual({
        v: 1,
        kind: 'matched',
        providerDeploymentId: 'dpl_kit_42',
        url: 'https://kit-pr42.vercel.app',
        state: 'running',
      });
    } finally { await kit.dispose(); }
  });
});


it('creates an owned Preview at the exact reviewed branch and commit', async () => {
  const branch = 'topic/pr-one';
  const h = boundary([
    { body: { deployments: [{ uid: 'dpl_production', target: 'production' }] } },
    { body: { id: 'dpl_owned', readyState: 'QUEUED' } },
  ]);
  const input = {
    ...preparation,
    providerIdentity: { ...identity, providerEnvironment: 'preview:"topic/pr-one"' },
    providerEnvironment: { kind: 'native', selection: { kind: 'preview', gitBranch: branch } } as const,
    gitBranch: 'main', environmentId: 'environment:pr-one', managedPreviewEnvironmentId: 'environment:pr-one', sourceIntent: source,
  };
  expect(await provider.deployVercelCommit(input, h.context)).toMatchObject({
    state: 'queued', providerDeploymentId: 'dpl_owned',
  });
  const request = h.requests.find(request => request.method === 'POST');
  expect(JSON.parse(new TextDecoder().decode(request?.body))).toEqual({
    name: project.name, project: project.id,
    gitSource: { type: 'github', repoId: '123', ref: branch, sha: source.sha },
    meta: { happierPreviewEnvironmentId: 'environment:pr-one' },
  });
});

it('refuses managed Preview with a missing exact branch before making any Vercel request', async () => {
  const h = boundary([]);
  const input = {
    ...preparation,
    providerIdentity: { ...identity, providerEnvironment: 'preview' },
    providerEnvironment: { kind: 'native', selection: { kind: 'preview' } } as const,
    gitBranch: 'topic/pr-one', environmentId: 'environment:pr-one', managedPreviewEnvironmentId: 'environment:pr-one', sourceIntent: source,
  };
  await expect(provider.deployVercelCommit(input, h.context)).rejects.toMatchObject({ code: 'unsupported_action' });
  expect(h.requests).toEqual([]);
});

it('finds the native run when a managed run has the same PR number and SHA', async () => {
  const meta = { githubPrId: '42', githubCommitSha: source.sha };
  const h = boundary([{ body: { deployments: [
    { uid: 'dpl_owned', target: 'preview', url: 'owned.vercel.app', meta: { ...meta, happierPreviewEnvironmentId: 'environment' } },
    { uid: 'dpl_native', target: 'preview', url: 'native.vercel.app', meta },
  ], pagination: { count: 2, next: null, prev: null } } }]);
  expect(await provider.findVercelPreviewDeployment({
    providerIdentity: { ...identity, providerEnvironment: 'preview' }, repository,
    pullRequestNumber: 42, headSha: source.sha, headBranch: 'topic/pr-one',
  }, h.context)).toMatchObject({ kind: 'matched', providerDeploymentId: 'dpl_native' });
});

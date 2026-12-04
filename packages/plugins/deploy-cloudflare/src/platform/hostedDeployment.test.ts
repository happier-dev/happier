import { expect, it } from 'vitest';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';

import { runCloudflarePagesHostedDeployment, runCloudflareWorkersHostedDeployment } from './hostedDeployment.js';

const account = { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'fixture' };
const input = { v: 1, serverId: 'home', environmentId: 'environment', expectedRevision: 1,
  targetLinkId: 'link', expectedTargetLinkRevision: 1, deploymentId: 'receipt', expectedDeploymentRevision: 1,
  actionOperationId: 'operation', credentialRef: account,
  credentialPrincipal: { kind: 'account', accountId: 'owner', purpose: {
    consumer: { pluginId: 'happier.deploy.cloudflare', localId: 'pages-deploy' }, purpose: 'deploy.manage' }, target: { kind: 'account', account } },
  providerIdentity: { providerAccountId: 'account', providerResourceId: 'project', providerEnvironment: 'production' },
  providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
  preparedNative: { projectName: 'example-pages', pages: { projectMode: 'gitIntegration', productionBranch: 'main' } },
  sourceMethod: 'gitIntegration', sourceIntent: { kind: 'repository', projectSourceId: 'source', sourceRevision: 1, sha: 'a'.repeat(40) },
};

it('sends the configured Pages Git branch and declines uploads before upload IO', async () => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ success: true,
      result: { id: 'native', environment: 'production', latest_stage: { name: 'deploy', status: 'success' } } })) };
  } });
  const io = { http, signal: new AbortController().signal, now: () => 42 };
  await expect(runCloudflarePagesHostedDeployment('deploy', input, io)).resolves.toMatchObject({
    state: 'succeeded', providerDeploymentId: 'native', observedAtMs: 42,
  });
  await expect(runCloudflarePagesHostedDeployment('deploy', { ...input, sourceMethod: 'upload' }, io))
    .rejects.toMatchObject({ code: 'invalid_input' });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ method: 'POST',
    url: 'https://api.cloudflare.com/client/v4/accounts/account/pages/projects/example-pages/deployments',
    credentialBinding: { purpose: 'deploy.manage' },
  });
  expect(new TextDecoder().decode(requests[0]?.body)).toMatch(/name="branch"\r?\n\r?\nmain/);
});

it('uses the captured Git Workers Preview and follows its returned Build without accessing uploaded Preview deployments', async () => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ success: true,
      result: { build_uuid: 'preview-build', status: request.method === 'POST' ? 'queued' : 'running' } })) };
  } });
  const { sourceMethod, sourceIntent, ...receipt } = input;
  const selection = { ...receipt,
    providerIdentity: { providerAccountId: 'account', providerResourceId: 'worker-tag', providerEnvironment: 'preview:["app","preview"]' },
    providerEnvironment: { kind: 'native', selection: { kind: 'preview', scriptName: 'app', previewName: 'preview' } },
    preparedNative: { projectName: 'app', scriptName: 'app', workerTag: 'worker-tag', previewId: 'preview-id', gitBranch: 'review' },
    repositoryAccess: { status: 'ready', repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/app' } },
  };
  const io = { http, signal: new AbortController().signal, now: () => 42 };
  await expect(runCloudflareWorkersHostedDeployment('deploy', { ...selection, sourceMethod, sourceIntent }, io)).resolves.toMatchObject({
    state: 'queued', providerDeploymentId: 'preview-build', observedAtMs: 42,
  });
  await expect(runCloudflareWorkersHostedDeployment('observe', { ...selection, providerDeploymentId: 'preview-build' }, io))
    .resolves.toMatchObject({ state: 'running', providerDeploymentId: 'preview-build' });
  await expect(runCloudflareWorkersHostedDeployment('observe', { ...selection, providerDeploymentId: 'preview-deployment:upload' }, io))
    .rejects.toMatchObject({ code: 'unsupported_action' });
  expect(requests.map(request => [request.method, new URL(request.url).pathname])).toEqual([
    ['POST', '/client/v4/accounts/account/builds/workers/worker-tag/previews/preview-id/builds'],
    ['GET', '/client/v4/accounts/account/builds/builds/preview-build'],
  ]);
  expect(JSON.parse(new TextDecoder().decode(requests[0]?.body))).toEqual({ commit_hash: sourceIntent.sha, branch: 'review' });
});

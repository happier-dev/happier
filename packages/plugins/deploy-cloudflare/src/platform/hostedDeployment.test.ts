import { createDeploymentVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { expect, it } from 'vitest';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';

import { cloudflareWorkersHostedDeploymentSupportsRole, runCloudflarePagesHostedDeployment, runCloudflareWorkersHostedDeployment } from './hostedDeployment.js';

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

it.each([
  { environment: 'production', selection: { kind: 'production' }, branch: 'main' },
  { environment: 'preview', selection: { kind: 'preview', gitBranch: 'feature/site' }, branch: 'feature/site' },
])('sends the configured Pages Git branch for $environment and declines uploads before upload IO', async ({ environment, selection, branch }) => {
  const requestInput = { ...input, providerEnvironment: { kind: 'native', selection },
    providerIdentity: { ...input.providerIdentity, providerEnvironment: environment } };
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ success: true,
      result: { id: 'native', environment, deployment_trigger: { metadata: { branch } }, latest_stage: { name: 'deploy', status: 'success' } } })) };
  } });
  const io = { http, signal: new AbortController().signal, now: () => 42 };
  await expect(runCloudflarePagesHostedDeployment('deploy', requestInput, io)).resolves.toMatchObject({
    state: 'succeeded', providerDeploymentId: 'native', observedAtMs: 42,
  });
  await expect(runCloudflarePagesHostedDeployment('deploy', { ...requestInput, sourceMethod: 'upload' }, io))
    .rejects.toMatchObject({ code: 'invalid_input' });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ method: 'POST',
    url: 'https://api.cloudflare.com/client/v4/accounts/account/pages/projects/example-pages/deployments',
    credentialBinding: { purpose: 'deploy.manage' },
  });
  expect(new TextDecoder().decode(requests[0]?.body)).toContain(`name="branch"\r\n\r\n${branch}\r\n`);
});

it('stops a Workers Git build with one native cancel and still refuses an uploaded version', async () => {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ success: true,
      result: { build_uuid: 'native-build', build_outcome: 'cancelled' } })) };
  } });
  const { sourceMethod: _sourceMethod, sourceIntent: _sourceIntent, ...receipt } = input;
  const running = { ...receipt, operation: 'deploy', providerDeploymentId: 'native-build',
    providerIdentity: { providerAccountId: 'account', providerResourceId: 'worker-tag', providerEnvironment: 'script:app' },
    providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'app' } },
    preparedNative: { projectName: 'app', scriptName: 'app', workerTag: 'worker-tag', triggerUuid: 'trigger' } };
  const io = { http, signal: new AbortController().signal, now: () => 42 };
  expect(cloudflareWorkersHostedDeploymentSupportsRole('cancel')).toBe(true);
  await expect(runCloudflareWorkersHostedDeployment('cancel', running, io)).resolves.toMatchObject({
    state: 'cancelled', providerDeploymentId: 'native-build', observedAtMs: 42 });
  await expect(runCloudflareWorkersHostedDeployment('cancel', { ...running, providerDeploymentId: 'version:11111111-1111-4111-8111-111111111111' }, io))
    .rejects.toMatchObject({ code: 'unsupported_action' });
  expect(requests.map(request => [request.method, new URL(request.url).pathname])).toEqual([
    ['PUT', '/client/v4/accounts/account/builds/builds/native-build/cancel'],
  ]);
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

it.each([
  { platform: 'Pages', run: runCloudflarePagesHostedDeployment, method: 'PATCH',
    path: '/pages/projects/example-pages', environment: 'production',
    selection: { kind: 'production' } },
  { platform: 'Workers', run: runCloudflareWorkersHostedDeployment, method: 'PUT',
    path: '/workers/scripts/example-pages/secrets', environment: 'script:example-pages',
    selection: { kind: 'script', scriptName: 'example-pages' } },
])('writes an admitted Saved Secret through the hosted $platform variables role', async variant => {
  const name = 'API_TOKEN';
  const ref = 'happier:shared-secret:v1:token';
  const resourceRevision = 3;
  const fixtureValue = 'fixture-runtime-value';
  let wroteValue = false;
  const http = createPluginHttpFixture({ async request(request) {
    if (request.method === variant.method && new URL(request.url).pathname.endsWith(variant.path)) {
      const body = JSON.parse(new TextDecoder().decode(request.body));
      const entry = variant.platform === 'Pages'
        ? body.deployment_configs.production.env_vars[name] : body;
      wroteValue = entry.type === 'secret_text'
        && (variant.platform === 'Pages' ? entry.value === fixtureValue : entry.name === name && entry.text === fixtureValue);
    }
    const result = variant.platform === 'Pages' ? {
      id: 'project', name: 'example-pages', deployment_configs: { production: {
        env_vars: wroteValue ? { [name]: { type: 'secret_text', value: fixtureValue } } : {},
      } },
    } : { bindings: wroteValue ? [{ name, type: 'secret_text' }] : [] };
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ success: true, result })) };
  } });
  const result = await variant.run('variables.sync', {
    v: input.v, serverId: input.serverId, environmentId: input.environmentId, expectedRevision: input.expectedRevision,
    targetLinkId: input.targetLinkId, expectedTargetLinkRevision: input.expectedTargetLinkRevision,
    credentialPrincipal: { ...input.credentialPrincipal,
      target: { kind: 'hosted', hostedCredential: { resourceId: 'cloudflare-credential', resourceRevision: 1 } } },
    providerIdentity: { ...input.providerIdentity, providerAccountId: 'a'.repeat(32), providerEnvironment: variant.environment },
    providerEnvironment: { kind: 'native', selection: variant.selection },
    preparedNative: { projectName: 'example-pages' },
    desiredRevision: 2, owned: [], remove: [], useOurs: [], keepTheirs: [],
    set: [createDeploymentVariableBindingV1({ phase: 'runtime', name, source: { kind: 'secret', ref, resourceRevision } })],
  }, { http, signal: new AbortController().signal, now: () => 42,
    secrets: { async readSavedSecret(requestedRef: string, options?: { resourceRevision?: number }) {
      expect(requestedRef).toBe(ref);
      expect(options?.resourceRevision).toBe(resourceRevision);
      return fixtureValue;
    } },
  });
  expect(result).toMatchObject({ failures: [], owned: [{ key: name, providerId: name }] });
  expect(wroteValue).toBe(true);
  expect(JSON.stringify(result).includes(fixtureValue)).toBe(false);
});

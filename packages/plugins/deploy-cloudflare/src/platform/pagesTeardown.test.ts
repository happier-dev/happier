import { expect, it } from 'vitest';
import { DeploymentTargetRoleInputProtocolSchemasV1 as inputs } from '@happier-dev/plugin-sdk';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import * as entry from '../index.js';

const accountId = 'a'.repeat(32);
const projectId = 'd23b6f36-6d83-4f4e-802b-e65c7e826e85';
const name = 'qa-pages-project';
const path = `/client/v4/accounts/${accountId}/pages/projects/${name}`;
const credentialRef = { service: { pluginId: entry.manifest.id, localId: 'cloudflare' }, accountId: 'selected-profile' };
const input = inputs.teardown.parse({
  v: 1, serverId: 'home', environmentId: 'environment', expectedRevision: 1, credentialRef,
  credentialPrincipal: { kind: 'account', accountId: 'owner', purpose: { consumer: { pluginId: entry.manifest.id,
    localId: 'pages-inspect' }, purpose: 'deploy.manage' }, target: { kind: 'account', account: credentialRef } },
  providerIdentity: { providerAccountId: accountId, providerResourceId: projectId, providerEnvironment: 'production' },
  providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, preparedNative: { projectName: name },
  targetLinkId: 'link', expectedTargetLinkRevision: 1, deploymentId: 'receipt', expectedDeploymentRevision: 1,
  actionOperationId: 'operation', operation: 'teardown',
});

async function fixture(currentId: string | null) {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    if (new URL(request.url).pathname !== path) throw new Error('Expected the exact Pages project endpoint');
    if (request.method === 'DELETE') {
      currentId = null;
      return response(200, { success: true, errors: [], messages: [] });
    }
    return currentId === null ? response(404, { success: false, errors: [{ code: 8000007 }] })
      : response(200, { success: true, result: { id: currentId, name, production_branch: 'main' } });
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
  return { kit, requests };
}

function response(status: number, value: unknown) {
  return { status, headers: {}, body: new TextEncoder().encode(JSON.stringify(value)) };
}

it('deletes the linked Pages project and settles only after the provider reports absence', async () => {
  const { kit, requests } = await fixture(projectId);
  try {
    const role = entry.manifest.contributes.deploymentTargets?.find(target => target.targetKind === 'cloudflare-pages');
    const action = role?.role === 'runtime' ? role.actions.teardown : undefined;
    expect(action, 'Pages must contribute the teardown role').toBeDefined();
    await expect(kit.invokeAction(action!, input)).resolves.toMatchObject({ state: 'succeeded', providerResourceAbsent: true });
    expect(requests.map(request => request.method)).toEqual(['GET', 'DELETE', 'GET']);
  } finally { await kit.dispose(); }
});

it('leaves a new project at the same name untouched', async () => {
  const { kit, requests } = await fixture('other-project');
  try {
    await expect(kit.invokeAction('pages-teardown', input)).rejects.toMatchObject({ code: 'deployment_conflict' });
    expect(requests.map(request => request.method)).toEqual(['GET']);
  } finally { await kit.dispose(); }
});

it('observes an interrupted teardown by reading the project, never deleting it again', async () => {
  const { kit, requests } = await fixture(null);
  try {
    await expect(kit.invokeAction('pages-observe', input)).resolves.toMatchObject({ state: 'succeeded', providerResourceAbsent: true });
    expect(requests.map(request => request.method)).toEqual(['GET']);
  } finally { await kit.dispose(); }
});

it('does not delete a production project from a Preview link', async () => {
  const { kit, requests } = await fixture(projectId);
  try {
    await expect(kit.invokeAction('pages-teardown', { ...input,
      providerEnvironment: { kind: 'native', selection: { kind: 'preview', gitBranch: 'qa-preview' } },
    })).rejects.toMatchObject({ code: 'unsupported_action' });
    expect(requests).toEqual([]);
  } finally { await kit.dispose(); }
});

import { afterEach, expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { HostingProviderRepositoryCloneCapability, HostingProviderRuntimeServices, ScmHostingProviderRef } from '@happier-dev/plugin-sdk/scm/hosting';
import { azureDevopsHostingProviderAdapter } from '../detection/adapter.js';
import { AZURE_DEVOPS_PLUGIN } from '../manifest.js';

const provider: ScmHostingProviderRef = { id: 'happier.scm.forge.azure-devops/azure-devops', kind: 'azure-devops',
  displayName: 'Azure DevOps', baseUrl: 'https://dev.azure.com/acme' };
// Azure puts the organization's name into the HTTPS address it answers with.
const repository = { name: 'app', defaultBranch: 'refs/heads/main', project: { name: 'My platform', visibility: 'private' },
  webUrl: 'https://dev.azure.com/acme/My%20platform/_git/app',
  remoteUrl: 'https://acme@dev.azure.com/acme/My%20platform/_git/app', sshUrl: 'git@ssh.dev.azure.com:v3/acme/My%20platform/app' };
const runtimeServices: HostingProviderRuntimeServices = {
  resolveScmHostingBasicAuthMaterialization: async () => ({ kind: 'available', username: '', password: 'pat' }),
};
const input = { provider, repository: { nameWithOwner: 'acme/My platform/app' }, runtimeServices };
afterEach(() => vi.unstubAllGlobals());

async function withClone<T>(run: (clone: HostingProviderRepositoryCloneCapability) => Promise<T>): Promise<T> {
  const kit = await createPluginTestkit({ manifest: AZURE_DEVOPS_PLUGIN.manifest, module: { activate: AZURE_DEVOPS_PLUGIN.activate } });
  try {
    const clone = kit.registration('scmHostingProviders', 'azure-devops')?.adapter.repositoryClone;
    if (!clone) throw new Error('Azure DevOps does not describe clone addresses');
    return await run(clone);
  } finally { await kit.dispose(); }
}

it('describes the clone addresses of a repository through the connected account', async () => {
  const requests: Array<{ url: string; authorization: string | null }> = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    requests.push({ url, authorization: new Headers(init?.headers).get('authorization') });
    return Response.json(repository);
  });
  const routes = [repository.sshUrl, 'ssh://git@ssh.dev.azure.com/v3/acme/My%20platform/app', repository.webUrl]
    .map(remoteUrl => azureDevopsHostingProviderAdapter.detectRemote({ remoteName: null, remoteUrl }));
  expect(routes.map(route => route?.nameWithOwner)).toEqual(Array(3).fill(input.repository.nameWithOwner));
  const detected = routes[0];
  if (!detected?.nameWithOwner) throw new Error('Expected the SSH repository identity');
  expect(azureDevopsHostingProviderAdapter.buildCompareUrl({ provider: detected, base: 'main', head: 'topic' }))
    .toContain('/My%20platform/_git/app/');
  await withClone(async clone => {
    await expect(clone.describeCloneTargets({ ...input, provider: detected,
      repository: { nameWithOwner: detected.nameWithOwner! } })).resolves.toMatchObject({
      auth: { state: 'authenticated', profileKind: 'connected_account' },
      repository: { nameWithOwner: 'acme/My platform/app', visibility: 'private', defaultBranch: 'main' },
      targets: [{ protocol: 'https', url: 'https://dev.azure.com/acme/My%20platform/_git/app', isDefault: true },
        { protocol: 'ssh', url: repository.sshUrl }],
    });
  });
  expect(requests).toEqual([{ url: 'https://dev.azure.com/acme/My%20platform/_apis/git/repositories/app?api-version=7.1',
    authorization: `Basic ${btoa(':pat')}` }]);
});

it('describes a collection on Azure DevOps Server, which reports no visibility', async () => {
  const baseUrl = 'https://azure.example.test:8443/tfs/Collection';
  vi.stubGlobal('fetch', async () => Response.json({ name: 'app', project: { name: 'platform' },
    remoteUrl: `${baseUrl}/platform/_git/app`, sshUrl: 'ssh://azure.example.test:22/tfs/Collection/platform/_git/app' }));
  await withClone(async clone => {
    await expect(clone.describeCloneTargets({ ...input, provider: { ...provider, baseUrl },
      repository: { nameWithOwner: 'Collection/platform/app' } })).resolves.toMatchObject({
      repository: { visibility: 'private' },
      targets: [{ protocol: 'https', url: `${baseUrl}/platform/_git/app`, isDefault: true }],
    });
  });
});

it('says a missing repository, a rejected token and a missing account apart', async () => {
  const answers = [404, 401];
  vi.stubGlobal('fetch', async () => Response.json({ message: 'no' }, { status: answers.shift() ?? 500 }));
  await withClone(async clone => {
    await expect(clone.describeCloneTargets(input)).rejects.toMatchObject({ errorCode: 'REMOTE_NOT_FOUND' });
    await expect(clone.describeCloneTargets(input)).rejects.toMatchObject({ errorCode: 'REMOTE_AUTH_REQUIRED' });
    await expect(clone.describeCloneTargets({ ...input, runtimeServices: {} })).rejects.toMatchObject({ errorCode: 'REMOTE_AUTH_REQUIRED' });
  });
});

it('reads a public project without an account, and asks for one where Azure does not answer', async () => {
  const signedIn: boolean[] = [];
  const answers = [Response.json({ ...repository, project: { ...repository.project, visibility: 'public' } }),
    new Response(null, { status: 302, headers: { location: 'https://login.example.test/' } }), Response.json({ message: 'no' }, { status: 404 })];
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    signedIn.push(new Headers(init?.headers).has('authorization'));
    return answers.shift();
  });
  await withClone(async clone => {
    const describe = () => clone.describeCloneTargets({ ...input, runtimeServices: {
      resolveScmHostingBasicAuthMaterialization: async () => ({ kind: 'missing', reason: 'account_unbound' }) } });
    await expect(describe()).resolves.toMatchObject({ auth: { state: 'authenticated', profileKind: 'no_auth' },
      repository: { visibility: 'public' }, targets: [{ protocol: 'https', url: repository.webUrl }, { protocol: 'ssh' }] });
    await expect(describe()).rejects.toMatchObject({ errorCode: 'REMOTE_AUTH_REQUIRED' });
    await expect(describe()).rejects.toMatchObject({ errorCode: 'REMOTE_AUTH_REQUIRED' });
  });
  expect(signedIn).toEqual([false, false, false]);
});

it('signs Git in with the connected token', async () => {
  await withClone(async clone => {
    await expect(clone.resolveCloneAuthentication?.({ provider, runtimeServices }))
      .resolves.toEqual({ kind: 'available', authorizationHeader: `Basic ${btoa(':pat')}` });
    await expect(clone.resolveCloneAuthentication?.({ provider, runtimeServices: {} })).resolves.toEqual({ kind: 'missing' });
  });
});

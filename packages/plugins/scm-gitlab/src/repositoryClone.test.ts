import { afterEach, expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { HostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting';
import { GITLAB_PLUGIN } from './manifest.js';

const provider = { id: `${GITLAB_PLUGIN.manifest.id}/gitlab`, kind: 'gitlab' as const, displayName: 'GitLab',
  baseUrl: 'https://forge.example.test:8443/GitLab' };
const project = { path_with_namespace: 'team/nested/app', web_url: `${provider.baseUrl}/team/nested/app`,
  http_url_to_repo: `${provider.baseUrl}/team/nested/app.git`, ssh_url_to_repo: 'git@forge.example.test:team/nested/app.git',
  visibility: 'private', default_branch: 'main' };
const input = { provider, repository: { nameWithOwner: 'team/nested/app' } };
afterEach(() => vi.unstubAllGlobals());

async function withClone<T>(run: (clone: NonNullable<ReturnType<typeof cloneOf>>) => Promise<T>): Promise<T> {
  const kit = await createPluginTestkit({ manifest: GITLAB_PLUGIN.manifest, module: { activate: GITLAB_PLUGIN.activate } });
  try {
    const clone = cloneOf(kit);
    if (!clone) throw new Error('GitLab does not describe clone addresses');
    return await run(clone);
  } finally { await kit.dispose(); }
}
function cloneOf(kit: Awaited<ReturnType<typeof createPluginTestkit>>) {
  return kit.registration('scmHostingProviders', 'gitlab')?.adapter.repositoryClone;
}
function services(token: string | null) {
  const requests: unknown[] = [];
  const runtimeServices: HostingProviderRuntimeServices = {
    async resolveScmHostingTokenMaterialization(request) {
      requests.push(request);
      return token ? { kind: 'available', token } : { kind: 'missing', reason: 'account_unbound' };
    },
  };
  return { runtimeServices, requests };
}

it.each([project.ssh_url_to_repo, 'ssh://git@forge.example.test:2222/team/nested/app.git'])(
  'describes the clone addresses of a nested project with SSH address %s', async (sshUrl) => {
  vi.stubGlobal('fetch', async (url: string) => {
    expect(url).toBe(`${provider.baseUrl}/api/v4/projects/team%2Fnested%2Fapp`);
    return Response.json({ ...project, ssh_url_to_repo: sshUrl });
  });
  await withClone(async clone => {
    await expect(clone.describeCloneTargets({ ...input, runtimeServices: services('bound').runtimeServices })).resolves.toMatchObject({
      auth: { state: 'authenticated', profileKind: 'connected_account' },
      repository: { nameWithOwner: 'team/nested/app', visibility: 'private', defaultBranch: 'main' },
      targets: [{ protocol: 'https', url: project.http_url_to_repo, isDefault: true }, { protocol: 'ssh', url: sshUrl }],
    });
  });
});

it('never offers an address that leads to another repository or server', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ ...project,
    http_url_to_repo: 'https://elsewhere.example.test/team/nested/app.git', ssh_url_to_repo: 'git@forge.example.test:team/other.git' }));
  await withClone(async clone => {
    await expect(clone.describeCloneTargets({ ...input, runtimeServices: services('bound').runtimeServices }))
      .rejects.toMatchObject({ errorCode: 'FEATURE_UNSUPPORTED' });
  });
});

it('says a missing project and a missing account apart', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ message: '404 Project Not Found' }, { status: 404 }));
  await withClone(async clone => {
    await expect(clone.describeCloneTargets({ ...input, runtimeServices: services('bound').runtimeServices }))
      .rejects.toMatchObject({ errorCode: 'REMOTE_NOT_FOUND' });
    await expect(clone.describeCloneTargets({ ...input, runtimeServices: services(null).runtimeServices }))
      .rejects.toMatchObject({ errorCode: 'REMOTE_AUTH_REQUIRED' });
  });
});

it('reads a public project without an account, and asks for one where GitLab does not answer', async () => {
  const signedIn: boolean[] = [];
  const answers = [Response.json({ ...project, visibility: 'public' }), Response.json({ message: '404 Project Not Found' }, { status: 404 })];
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    signedIn.push(new Headers(init?.headers).has('authorization'));
    return answers.shift();
  });
  await withClone(async clone => {
    const describe = () => clone.describeCloneTargets({ ...input, runtimeServices: services(null).runtimeServices });
    await expect(describe()).resolves.toMatchObject({ auth: { state: 'authenticated', profileKind: 'no_auth' },
      targets: [{ protocol: 'https', url: project.http_url_to_repo }, { protocol: 'ssh' }] });
    await expect(describe()).rejects.toMatchObject({ errorCode: 'REMOTE_AUTH_REQUIRED' });
  });
  expect(signedIn).toEqual([false, false]);
});

it.each([
  { status: 429, retryAfter: '60', errorCode: 'REMOTE_RATE_LIMITED', retryInMs: 60_000 },
  { status: 429, retryAfter: undefined, errorCode: 'REMOTE_RATE_LIMITED', retryInMs: undefined },
  { status: 503, retryAfter: undefined, errorCode: 'BACKEND_UNAVAILABLE', retryInMs: undefined },
])('reports clone discovery failure evidence for HTTP $status with Retry-After $retryAfter', async ({
  status, retryAfter, errorCode, retryInMs,
}) => {
  const startedAt = Date.now();
  vi.stubGlobal('fetch', async () => Response.json({ message: 'Unavailable' }, {
    status,
    headers: retryAfter === undefined ? {} : { 'Retry-After': retryAfter },
  }));
  await withClone(async clone => {
    const error: unknown = await clone.describeCloneTargets({ ...input, runtimeServices: services('bound').runtimeServices })
      .catch((failure: unknown) => failure);
    expect(error).toMatchObject({ errorCode, effectNotApplied: status === 429 });
    const retryNotBeforeMs = error && typeof error === 'object' && 'retryNotBeforeMs' in error ? error.retryNotBeforeMs : undefined;
    if (retryInMs === undefined) {
      expect(retryNotBeforeMs).toBeUndefined();
    } else {
      expect(retryNotBeforeMs).toBeGreaterThanOrEqual(startedAt + retryInMs);
      expect(retryNotBeforeMs).toBeLessThanOrEqual(Date.now() + retryInMs);
    }
  });
});

it('gives Git the chosen account only, in the form GitLab accepts over HTTPS', async () => {
  await withClone(async clone => {
    const bound = services('bound-token');
    await expect(clone.resolveCloneAuthentication?.({ provider, runtimeServices: bound.runtimeServices }))
      .resolves.toEqual({ kind: 'available', authorizationHeader: `Basic ${btoa('oauth2:bound-token')}` });
    expect(bound.requests).toEqual([expect.objectContaining({ boundAccountOnly: true, host: 'forge.example.test:8443' })]);
    await expect(clone.resolveCloneAuthentication?.({ provider, runtimeServices: services(null).runtimeServices }))
      .resolves.toEqual({ kind: 'missing' });
  });
});

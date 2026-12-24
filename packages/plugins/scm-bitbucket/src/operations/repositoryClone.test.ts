import type { HostingProviderRuntimeServices, ScmHostingProviderRef } from '@happier-dev/plugin-sdk/scm/hosting';
import { expect, it } from 'vitest';
import { BITBUCKET_PLUGIN } from '../manifest.js';
import { readBitbucketCloneUrl } from '../bitbucketCloneUrl.js';
import { createBitbucketApiAdapter } from './bitbucketApiAdapter.js';

const provider: ScmHostingProviderRef = { id: 'happier.scm.forge.bitbucket/bitbucket', kind: 'bitbucket',
  displayName: 'Bitbucket', baseUrl: 'https://bitbucket.org' };
// Bitbucket puts the signed-in person's name into the HTTPS address it answers with.
const repository = { full_name: 'team/app', is_private: true, mainbranch: { name: 'main' }, links: {
  html: { href: 'https://bitbucket.org/team/app' },
  clone: [{ name: 'https', href: 'https://member@bitbucket.org/team/app.git' }, { name: 'ssh', href: 'git@bitbucket.org:team/app.git' }] } };
const runtimeServices: HostingProviderRuntimeServices = {
  resolveScmHostingBasicAuthMaterialization: async () => ({ kind: 'available', username: 'member@example.test', password: 'api-token' }),
};
const answer = (body: unknown, status = 200) => createBitbucketApiAdapter({ fetcher: async (url: string) => {
  expect(url).toBe('https://api.bitbucket.org/2.0/repositories/team/app');
  return { ok: status < 300, status, statusText: '', json: async () => body, text: async () => JSON.stringify(body) };
} });
const input = { provider, repository: { nameWithOwner: 'team/app' }, runtimeServices };

it('describes the clone addresses Bitbucket publishes, without the name inside them', async () => {
  await expect(answer(repository).describeCloneTargets(input)).resolves.toMatchObject({
    auth: { state: 'authenticated', profileKind: 'connected_account' },
    repository: { nameWithOwner: 'team/app', visibility: 'private', defaultBranch: 'main' },
    targets: [{ protocol: 'https', url: 'https://bitbucket.org/team/app.git', isDefault: true },
      { protocol: 'ssh', url: 'git@bitbucket.org:team/app.git' }],
  });
});

it('still refuses an address with a password or for another repository', () => {
  const withHttps = (href: string) => ({ ...repository, links: { clone: [{ name: 'https', href }] } });
  expect(readBitbucketCloneUrl(withHttps('https://member:secret@bitbucket.org/team/app.git'), 'https')).toBeNull();
  expect(readBitbucketCloneUrl(withHttps('https://member@bitbucket.org/team/other.git'), 'https')).toBeNull();
});

it('says a missing repository and a missing account apart', async () => {
  await expect(answer({ error: { message: 'Not found' } }, 404).describeCloneTargets(input))
    .rejects.toMatchObject({ errorCode: 'REMOTE_NOT_FOUND' });
  await expect(answer(repository).describeCloneTargets({ ...input, runtimeServices: {} }))
    .rejects.toMatchObject({ errorCode: 'REMOTE_AUTH_REQUIRED' });
});

it('reads a public repository without an account, and asks for one where Bitbucket does not answer', async () => {
  const unbound = { ...input, runtimeServices: {
    resolveScmHostingBasicAuthMaterialization: async () => ({ kind: 'missing' as const, reason: 'account_unbound' }) } };
  const signedIn: boolean[] = [];
  const describe = (body: unknown, status: number) => createBitbucketApiAdapter({ fetcher: async (_url: string, init?: RequestInit) => {
    signedIn.push(new Headers(init?.headers).has('authorization'));
    return { ok: status < 300, status, statusText: '', json: async () => body, text: async () => JSON.stringify(body) };
  } }).describeCloneTargets(unbound);
  await expect(describe({ ...repository, is_private: false }, 200)).resolves.toMatchObject({
    auth: { state: 'authenticated', profileKind: 'no_auth' }, repository: { visibility: 'public' },
    targets: [{ protocol: 'https', url: 'https://bitbucket.org/team/app.git' }, { protocol: 'ssh' }] });
  await expect(describe({ error: { message: 'Not found' } }, 404)).rejects.toMatchObject({ errorCode: 'REMOTE_AUTH_REQUIRED' });
  expect(signedIn).toEqual([false, false]);
});

it('signs Git in with the user name Bitbucket requires for API tokens, not the email address', async () => {
  const adapter = answer(repository);
  await expect(adapter.resolveCloneAuthentication({ provider, runtimeServices }))
    .resolves.toEqual({ kind: 'available', authorizationHeader: `Basic ${btoa('x-bitbucket-api-token-auth:api-token')}` });
  await expect(adapter.resolveCloneAuthentication({ provider, runtimeServices: {
    resolveScmHostingBasicAuthMaterialization: async () => ({ kind: 'missing', reason: 'credential_unavailable' }) } }))
    .resolves.toEqual({ kind: 'missing' });
});

it('declares the clone addresses as one of its hosting operations', () => {
  expect(BITBUCKET_PLUGIN.manifest.contributes.scmHostingProviders[0]?.operationActions?.describeCloneTargets).toEqual(expect.any(String));
});

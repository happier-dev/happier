import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { GITHUB_SCM_HOSTING_PROVIDER_ID, PLUGIN_MANIFEST } from '@happier-dev/plugins-scm-github';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { runWithAdmittedScmRequesterCredentials } from '@/scm/accountScope';
import { prepareAdmittedScmEffect } from '@/workspaces/activation/workspaceEffect';
import { executeMemberScmRead } from './memberScmRead';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const MEMBER_TOKEN = 'synthetic-member-hosting-token';
const OWNER_TOKEN = 'synthetic-owner-hosting-token';

/** The real selection owner; only its storage, Account metadata and credential source are stand-ins. */
function connectedAccountsOf(accountId: string, token: string, consulted: string[]) {
  const account = { service: { pluginId: PLUGIN_MANIFEST.id, localId: 'github-account' }, accountId };
  const bindings: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: [{
    purpose: { consumer: { pluginId: PLUGIN_MANIFEST.id, localId: 'github' }, purpose: 'authentication' },
    target: { kind: 'account', account },
  }] };
  return createConnectedAccountPurposeBindingOwner({
    store: { read: async () => { consulted.push(accountId); return bindings; },
      update: async () => { throw new Error('A read selects no Account'); }, subscribe: () => ({ dispose() {} }) },
    selectTarget: async () => { throw new Error('A read selects no Account'); },
    resolveTarget: async () => ({ displayName: accountId, account }),
    assertTargetAccountMaterializable: async () => undefined,
    materializeAccount: async () => ({ kind: 'httpHeaders', headers: { authorization: `Bearer ${token}` } }),
    projectTargetAccounts: async () => { consulted.push(accountId); return { status: 'complete', accounts: [{ account,
      displayName: accountId, state: 'connected', connectedAccountOrigins: ['https://github.com'],
      connectedAccountBases: ['https://github.com'] }] }; },
  });
}

it('reads hosting repositories in the member’s own process with only the member’s connected account', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'happier-member-hosting-read-'));
  onTestFinished(() => rm(workspaceRoot, { recursive: true, force: true }));
  const consulted: string[] = [];
  const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
    pluginIds: ['happier.scm.backend.git', PLUGIN_MANIFEST.id],
    connectedAccounts: connectedAccountsOf('owner', OWNER_TOKEN, consulted),
  } });
  onTestFinished(runtime.dispose);
  const { effect: scm } = await prepareAdmittedScmEffect({ registry: runtime.registry });
  // The member's process starts from this effect alone; the daemon's runtime is not in it.
  await runtime.dispose();
  consulted.length = 0;
  vi.stubEnv('GH_TOKEN', OWNER_TOKEN);
  vi.stubEnv('GITHUB_TOKEN', OWNER_TOKEN);
  const requests: { url: string; authorization: string | null }[] = [];
  vi.stubGlobal('fetch', async (resource: string | URL | Request, init?: RequestInit) => {
    const authorization = new Headers(init?.headers).get('authorization');
    requests.push({ url: String(resource), authorization });
    if (authorization !== `Bearer ${MEMBER_TOKEN}`) return new Response(null, { status: 404 });
    const name = new URL(String(resource)).pathname.replace(/^\/repos\//u, '');
    const visibility = name === 'member/private' ? 'private' : 'public';
    return Response.json({ full_name: name, html_url: `https://github.com/${name}`, clone_url: `https://github.com/${name}.git`,
      private: visibility === 'private', visibility, default_branch: 'trunk' });
  });
  const provider = { id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' };
  const selector = (nameWithOwner: string) => ({ provider, repository: { nameWithOwner }, protocol: 'https' });
  const read = (method: string, input: unknown, connected = true) => runWithAdmittedScmRequesterCredentials(
    connected ? connectedAccountsOf('member', MEMBER_TOKEN, consulted) : null,
    () => executeMemberScmRead({ kind: 'scm_read', workspaceRoot, method, input, scm, requesterCredentials: true },
      new AbortController().signal));

  expect(await read(RPC_METHODS.SCM_HOSTING_REPOSITORY_GET, { selector: selector('member/project') })).toEqual({
    success: true, kind: 'public', repository: { label: 'member/project', url: 'https://github.com/member/project' } });
  expect(await read(RPC_METHODS.SCM_HOSTING_REPOSITORY_GET, { selector: selector('member/private') }))
    .toEqual({ success: true, kind: 'private' });
  expect(await read(RPC_METHODS.SCM_HOSTING_REPOSITORY_RESOLVE_ADDRESS, { address: 'https://github.com/member/project' }))
    .toMatchObject({ success: true, kind: 'resolved', selector: { repository: { nameWithOwner: 'member/project', defaultBranch: 'trunk' } } });
  expect(requests.length).toBeGreaterThanOrEqual(3);
  expect(requests.every(request => request.authorization === `Bearer ${MEMBER_TOKEN}`)).toBe(true);
  expect(new Set(consulted)).toEqual(new Set(['member']));

  // Without a connected account of their own, nobody else's sign-in stands in.
  requests.length = 0;
  consulted.length = 0;
  expect(await read(RPC_METHODS.SCM_HOSTING_REPOSITORY_GET, { selector: selector('member/private') }, false))
    .toMatchObject({ success: false, kind: 'failed', code: 'repository_unavailable' });
  expect(requests.every(request => request.authorization === null)).toBe(true);
  expect(consulted).toEqual([]);
});

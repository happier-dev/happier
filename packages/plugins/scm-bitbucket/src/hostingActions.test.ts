import { afterEach, expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/plugin-sdk/scm';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';
import { BITBUCKET_PLUGIN } from './manifest.js';
import { activate as activateAccount } from './accountRuntime.js';
import { BITBUCKET_CONNECTED_ACCOUNT_PURPOSE, BITBUCKET_CONNECTED_ACCOUNT_SERVICE_ID } from './triage/source/descriptor.js';

afterEach(() => vi.restoreAllMocks());

const provider = { id: `${BITBUCKET_PLUGIN.manifest.id}/bitbucket`, kind: 'bitbucket', displayName: 'Bitbucket',
  baseUrl: 'https://bitbucket.org', nameWithOwner: 'team/project' };
const account = { service: { pluginId: BITBUCKET_PLUGIN.manifest.id, localId: BITBUCKET_CONNECTED_ACCOUNT_SERVICE_ID }, accountId: 'shared-source' };
const authorization = `Basic ${btoa('member@example.test:shared-token')}`;
const unavailable = (): never => { throw new Error('Unexpected host service'); };

it('rejects direct draft creation without a POST and creates a regular pull request once', async () => {
  // The SDK test host is the plugin's capability boundary. Activation, schema
  // admission, operation routing and provider projection below it remain real.
  const connectedAccounts: ConnectedAccountsService = {
    async getBinding(purpose) { return { purpose, account, service: account.service,
      target: { kind: 'account', displayName: 'Shared source' } }; },
    async materialize(purpose, request, options) {
      expect(purpose).toBe(BITBUCKET_CONNECTED_ACCOUNT_PURPOSE);
      expect(options?.expectedAccount).toEqual(account);
      expect(request).toEqual({ kind: 'httpHeaders', origin: 'https://bitbucket.org', headerNames: ['authorization'] });
      return { kind: 'httpHeaders', headers: { Authorization: authorization } };
    },
    listAccounts: unavailable, materializeListedAccount: unavailable, requestSelection: unavailable, watch: unavailable,
  };
  const requests: Array<{ method: string; authorization: string | null }> = [];
  const pullRequest = { id: 42, title: 'Shared credential', state: 'OPEN',
    links: { html: { href: 'https://bitbucket.org/team/project/pull-requests/42' } },
    source: { branch: { name: 'feature' }, repository: { full_name: 'team/project' } },
    destination: { branch: { name: 'main' }, repository: { full_name: 'team/project' } } };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    requests.push({ method: init?.method ?? 'GET', authorization: new Headers(init?.headers).get('authorization') });
    return Response.json(init?.method === 'POST' ? pullRequest : { values: [pullRequest] }, { status: init?.method === 'POST' ? 201 : 200 });
  });
  const kit = await createPluginTestkit({ manifest: BITBUCKET_PLUGIN.manifest,
    module: { activate: BITBUCKET_PLUGIN.activate, activateAccount }, services: { connectedAccounts } });
  try {
    const operations = BITBUCKET_PLUGIN.manifest.contributes.scmHostingProviders[0]?.operationActions;
    expect(operations).toMatchObject({ listPullRequests: expect.any(String), createPullRequest: expect.any(String) });
    if (!operations?.listPullRequests || !operations.createPullRequest) throw new Error('Missing declared hosting operations');
    expect(await kit.invokeAction(operations.listPullRequests, { provider, head: 'feature' })).toMatchObject([{ number: 42 }]);
    const creation = { provider, head: 'feature', base: 'main', title: 'Shared credential' };
    const draftResult = await kit.invokeAction(operations.createPullRequest, { ...creation, draft: true }).catch(error => error);
    expect(requests.filter(request => request.method === 'POST')).toEqual([]);
    expect(draftResult).toMatchObject({ code: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED });
    const created = await kit.invokeAction(operations.createPullRequest, creation);
    expect(created).toMatchObject({ number: 42 });
    expect(JSON.stringify(created)).not.toContain('shared-token');
    expect(requests).toEqual([{ method: 'GET', authorization }, { method: 'POST', authorization }]);
  } finally { await kit.dispose(); }
});

const cloneAction = BITBUCKET_PLUGIN.manifest.contributes.scmHostingProviders[0]?.operationActions?.describeCloneTargets;
const cloneInput = { provider, repository: { nameWithOwner: 'team/project' } };
const repository = { full_name: 'team/project', is_private: false, mainbranch: { name: 'main' }, links: {
  html: { href: 'https://bitbucket.org/team/project' },
  clone: [{ name: 'https', href: 'https://bitbucket.org/team/project.git' }],
} };

async function withCloneAction(
  credentials: Pick<ConnectedAccountsService, 'resolveSelection' | 'materialize'>,
  run: (invoke: () => Promise<unknown>) => Promise<void>,
) {
  const connectedAccounts: ConnectedAccountsService = {
    // Both hosts' nullable reads lose the distinction between absent and failed choices.
    getBinding: async () => null,
    requestSelection: unavailable, listAccounts: unavailable, materializeListedAccount: unavailable, watch: unavailable,
    ...credentials,
  };
  const kit = await createPluginTestkit({ manifest: BITBUCKET_PLUGIN.manifest,
    module: { activate: BITBUCKET_PLUGIN.activate, activateAccount }, services: { connectedAccounts } });
  try {
    if (!cloneAction) throw new Error('Missing declared clone operation');
    await run(() => kit.invokeAction(cloneAction, cloneInput));
  } finally { await kit.dispose(); }
}

it.each([
  ['native host', 'plugin_connected_account_native_unavailable'],
  ['portable host', 'plugin_connected_account_binding_out_of_scope'],
] as const)('reads public clone targets anonymously on the %s after explicit nonselection', async (_host, code) => {
  const fetcher = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json(repository))
    .mockResolvedValueOnce(Response.json({ error: { message: 'Not found' } }, { status: 404 }));
  await withCloneAction({
    resolveSelection: async () => ({ credentialSource: 'machineLogin' }),
    async materialize(_purpose, _request, options) {
      expect(options?.nativeService).toEqual(account.service);
      throw new PluginError({ code });
    },
  }, async invoke => {
    await expect(invoke()).resolves.toMatchObject({
      auth: { profileKind: 'no_auth' },
      targets: [{ url: 'https://bitbucket.org/team/project.git' }],
    });
    await expect(invoke()).rejects.toMatchObject({ code: SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED });
  });
  expect(fetcher.mock.calls.map(([url, init]) => [url, new Headers(init?.headers).get('authorization')])).toEqual([
    ['https://api.bitbucket.org/2.0/repositories/team/project', null],
    ['https://api.bitbucket.org/2.0/repositories/team/project', null],
  ]);
});

it('uses the selected Account for clone discovery', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(repository));
  await withCloneAction({
    resolveSelection: async purpose => ({ credentialSource: 'connectedAccount', binding: {
      purpose, account, service: account.service, target: { kind: 'account', displayName: 'Shared source' },
    } }),
    async materialize(_purpose, _request, options) {
      expect(options?.expectedAccount).toEqual(account);
      return { kind: 'httpHeaders', headers: { Authorization: authorization } };
    },
  }, async invoke => {
    await expect(invoke()).resolves.toMatchObject({ auth: { profileKind: 'connected_account' } });
  });
  expect(fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization'))).toEqual([authorization]);
});

it.each(['plugin_connected_account_binding_unavailable', 'plugin_connected_account_settings_unavailable'])(
  'preserves clone selection failure %s without requesting metadata',
  async code => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(repository));
    await withCloneAction({
      async resolveSelection() { throw new PluginError({ code }); },
      async materialize() { throw new PluginError({ code: 'plugin_connected_account_binding_out_of_scope' }); },
    }, async invoke => {
      await expect(invoke()).rejects.toMatchObject({ code });
    });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

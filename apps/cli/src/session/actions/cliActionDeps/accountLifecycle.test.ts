import { createServer as createHttpServer } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasureReview';
import { ManagedResourceDependencyV1Schema } from '@happier-dev/protocol/machines/managed/managedDependencyV1';
import type { StoredCredentials } from '@/persistence';
import { readConfirmedAccountErasureConsentV1 } from '@happier-dev/protocol/auth/accountErasureReviewBindingV1';
import { createCliActionApprovalPresenter } from '@/cli/actions/createCliActionApprovalPresenter';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS } from '@/settings/accountSettings/accountSettingsRequestTimeout';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createCliAccountLifecycleAction } from './accountLifecycle';
import { createCliTerminalClientActionExecutor } from './terminalClientActions';

// Home HTTP is the system boundary; the CLI effect, its admission and the
// terminal client-action routing stay real.
const tokenFor = (accountId: string) => `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
const terminalCredentials = (accountId = 'owner'): StoredCredentials => ({
  token: tokenFor(accountId), encryption: null, credentialProvenance: 'stored_session',
} as StoredCredentials);
const terminal = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } as const satisfies ActionExecutorContext;

async function home(reply: (attempt: number) => Readonly<{ status: number; body: unknown }>, profile: unknown = { id: 'owner' },
  machines: unknown[] = [], preview: unknown = { sharedEnvironments: [], managedResources: [], erasureBlocked: false }) {
  const app = Fastify();
  const bodies: unknown[] = [];
  const previewQueries: unknown[] = [];
  app.get('/v1/account/profile', async () => profile);
  app.get('/v1/machines', async () => machines);
  app.get(ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, async request => {
    previewQueries.push(request.query);
    return preview;
  });
  app.post(ACCOUNT_ERASURE_HTTP_PATH_V1, async (request, response) => {
    bodies.push(request.body);
    const next = reply(bodies.length);
    return await response.code(next.status).send(next.body);
  });
  const restore = installAxiosFastifyAdapter({ app, origin: 'https://home.test' });
  return { bodies, previewQueries, close: async () => { restore(); await app.close(); } };
}

describe('CLI Account self-deletion', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => { vi.restoreAllMocks(); for (const close of closers.splice(0)) await close(); });

  async function setup(options: Readonly<{ credentials?: StoredCredentials;
    reply?: (attempt: number) => Readonly<{ status: number; body: unknown }>; retire?: () => Promise<void>;
    profile?: unknown; machines?: unknown[]; preview?: unknown }> = {}) {
    const serverId = 'home';
    const server = await home(options.reply ?? (() => ({ status: 200, body: { status: 'deleted', unconfirmedExternalSteps: [] } })),
      options.profile, options.machines, options.preview);
    closers.push(server.close);
    const retireLocalSignIn = vi.fn(options.retire ?? (async () => undefined));
    const action = createCliAccountLifecycleAction({ credentials: options.credentials ?? terminalCredentials(),
      serverId, serverHttpBaseUrl: () => 'https://home.test', retireLocalSignIn });
    return { serverId, server, retireLocalSignIn, action };
  }

  it('deletes the signed-in person’s own Account and retires this terminal’s sign-in', async () => {
    const { serverId, server, retireLocalSignIn, action } = await setup();
    await expect(action({ actionId: 'account.delete', input: { serverId, accountId: 'owner' }, context: terminal }))
      .resolves.toEqual({ ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] } });
    expect(server.bodies).toEqual([{ confirmation: 'DELETE' }]);
    expect(retireLocalSignIn).toHaveBeenCalledOnce();
  });

  it('reports an unknown outcome once if Home accepts deletion and never replies', async () => {
    const attempts: string[] = [];
    const listener = createHttpServer((request, response) => {
      if (request.method === 'POST' && request.url === ACCOUNT_ERASURE_HTTP_PATH_V1) {
        request.resume();
        request.on('end', () => attempts.push('delete'));
        return;
      }
      response.setHeader('content-type', 'application/json');
      const body = request.url?.startsWith(ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1)
        ? { sharedEnvironments: [], managedResources: [], erasureBlocked: false }
        : request.url === '/v1/machines' ? [] : { id: 'owner' };
      response.end(JSON.stringify(body));
    });
    await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise<void>(resolve => {
      listener.close(() => resolve());
      listener.closeAllConnections();
    }));
    const { port } = listener.address() as AddressInfo;
    const retireLocalSignIn = vi.fn(async () => undefined);
    const action = createCliAccountLifecycleAction({
      credentials: terminalCredentials(), serverId: 'home', serverHttpBaseUrl: () => `http://127.0.0.1:${port}`, retireLocalSignIn,
    });
    const signal = AbortSignal.timeout(ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS * 2);
    await expect(action({ actionId: 'account.delete', input: { serverId: 'home', accountId: 'owner' }, context: { ...terminal, signal } }))
      .resolves.toEqual({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' });
    expect(attempts).toEqual(['delete']);
    expect(signal.aborted).toBe(false);
    expect(retireLocalSignIn).not.toHaveBeenCalled();
  }, ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS * 3);

  it('names the unreadable Team item before approval and sends the reviewed ID on deletion', async () => {
    const { serverId, server, action } = await setup({ preview: {
      sharedEnvironments: [], managedResources: [], erasureBlocked: false,
      teamEnvironmentsLosingContent: [{ artifactId: 'private-settings', teamName: 'Operations' }],
    } });
    const output = vi.spyOn(console, 'error').mockImplementation(() => {});
    const args = { serverId, accountId: 'owner' };
    const deps = createAccountServerActionDeps({ token: tokenFor('owner'), serverId, serverHttpBaseUrl: 'https://home.test' });
    const review = await deps.readAccountErasureReview!({ accountId: args.accountId, context: { ...terminal, runtimeAccountId: 'owner' } });
    if (!review || 'ok' in review) throw new Error(`The Home preview could not be opened: ${JSON.stringify(review)}`);
    const { sharedEnvironmentDetails, ...erasureBinding } = review;
    const preview = { accountErasure: erasureBinding, accountErasureSharedEnvironmentDetails: sharedEnvironmentDetails };
    const present = createCliActionApprovalPresenter({ actionId: 'account.delete', json: false, envelopeKind: 'actions', approve: true });
    await present('approval', new AbortController().signal, async () => {
      expect(output.mock.calls.flat().join('\n')).toContain('Operations · private-settings');
      expect(server.bodies).toEqual([]);
      return await action({ actionId: 'account.delete', input: args, context: { ...terminal,
        accountErasureConsent: readConfirmedAccountErasureConsentV1(preview),
      } });
    }, async () => preview);
    expect(server.previewQueries[0]).toMatchObject({ teamContentItems: 'v1' });
    expect(server.bodies).toEqual([{ confirmation: 'DELETE', reviewedTeamArtifactIds: ['private-settings'] }]);
  });

  it('says that the Home is unreachable when it cannot read what the deletion would affect', async () => {
    const listener = createServer();
    await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
    const { port } = listener.address() as AddressInfo;
    await new Promise<void>(resolve => listener.close(() => resolve()));
    const deps = createAccountServerActionDeps({ token: tokenFor('owner'), serverId: 'home', serverHttpBaseUrl: `http://127.0.0.1:${port}` });
    await expect(deps.readAccountErasureReview!({ accountId: 'owner', context: { ...terminal, runtimeAccountId: 'owner' } }))
      .resolves.toEqual({ ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' });
  });

  it('still erases when a connected OAuth provider cannot be reached and returns manual-revoke guidance', async () => {
    const { serverId, server, retireLocalSignIn, action } = await setup({ profile: { id: 'owner', connectedAccountsV4: [{
      ref: { service: { pluginId: 'example.oauth', localId: 'provider' }, accountId: 'work' },
      status: 'connected', authenticationModeId: null, revisionSemantics: 'revisioned',
      credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true,
      configurationRevision: '1', scopes: [], kind: 'oauth',
    }] } });
    const result = await action({ actionId: 'account.delete', input: { serverId, accountId: 'owner' }, context: terminal });
    expect(result).toMatchObject({ ok: true, result: { status: 'deleted', manualRevokeNotice: expect.stringContaining('provider') } });
    expect(server.bodies).toEqual([{ confirmation: 'DELETE' }]);
    expect(retireLocalSignIn).toHaveBeenCalledOnce();
  });

  it('asks the existing Machine owner to revoke upstream without deleting Home custody first', async () => {
    const account = { service: { pluginId: 'example.oauth', localId: 'provider' }, accountId: 'work' };
    const transport = await import('@/session/transport/rpc/machineRpc');
    const rpc = vi.spyOn(transport, 'callMachineRpc').mockResolvedValue({ status: 'remoteOnly', account,
      remoteStatus: 'remoteRevoked' });
    const { serverId, action } = await setup({ machines: [{ id: 'machine-a' }], profile: { id: 'owner', connectedAccountsV4: [{
      ref: account, status: 'connected', authenticationModeId: null, revisionSemantics: 'revisioned',
      credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true,
      configurationRevision: '1', scopes: [], kind: 'oauth',
    }] }, reply: () => { expect(rpc).toHaveBeenCalledOnce(); return { status: 200, body: { status: 'deleted', unconfirmedExternalSteps: [] } }; } });
    const result = await action({ actionId: 'account.delete', input: { serverId, accountId: 'owner' }, context: terminal });
    expect(result).toEqual({ ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] } });
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'machine-a',
      request: expect.objectContaining({ command: expect.objectContaining({ remoteOnlyForErasure: true,
        account }) }) }));
  });

  describe('upstream revocation notice', () => {
    const connectedAccount = (accountId: string, extra: Record<string, unknown> = {}) => ({
      ref: { service: { pluginId: 'example.provider', localId: 'service' }, accountId },
      status: 'connected', authenticationModeId: null, revisionSemantics: 'revisioned',
      credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true,
      configurationRevision: '1', scopes: [], ...extra,
    });
    const revokeAs = async (outcome: (account: unknown) => unknown) => {
      const transport = await import('@/session/transport/rpc/machineRpc');
      return vi.spyOn(transport, 'callMachineRpc').mockImplementation(async (call) => {
        return outcome((call.request as { command: { account: unknown } }).command.account);
      });
    };
    const erase = async (rows: unknown[], machines: unknown[] = [{ id: 'machine-a' }]) => {
      const { serverId, action } = await setup({ machines, profile: { id: 'owner', connectedAccountsV4: rows } });
      return await action({ actionId: 'account.delete', input: { serverId, accountId: 'owner' }, context: terminal });
    };

    it('stays silent for API-key and token credentials and never asks a Machine to revoke them', async () => {
      const rpc = await revokeAs(() => { throw new Error('no provider grant to revoke'); });
      const result = await erase([
        connectedAccount('cursor-key', { accessMode: 'apiKey' }),
        connectedAccount('bot-token', { kind: 'token' }),
      ], []);
      expect(result).toEqual({ ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] } });
      expect(rpc).not.toHaveBeenCalled();
    });

    it('stays silent when the only OAuth provider confirmed revocation, beside an API-key account', async () => {
      const rpc = await revokeAs(account => ({ status: 'remoteOnly', remoteStatus: 'remoteRevoked', account }));
      const result = await erase([connectedAccount('grant', { kind: 'oauth' }),
        connectedAccount('cursor-key', { accessMode: 'apiKey' })]);
      expect(result).toEqual({ ok: true, result: { status: 'deleted', unconfirmedExternalSteps: [] } });
      expect(rpc).toHaveBeenCalledOnce();
    });

    it.each([
      ['the provider cannot revoke remotely', { status: 'remoteOnly', remoteStatus: 'remoteUnsupported' }],
      ['the revocation outcome is unknown', { status: 'outcomeUnknown' }],
    ])('warns when %s for a connected OAuth grant', async (_label, outcome) => {
      await revokeAs(account => ({ ...outcome, account }));
      const result = await erase([connectedAccount('grant', { kind: 'oauth' }), connectedAccount('cursor-key', { accessMode: 'apiKey' })]);
      expect(result).toMatchObject({ ok: true, result: { status: 'deleted', manualRevokeNotice: expect.stringContaining('provider') } });
    });
  });

  it('carries unconfirmed outside cleanup even if retiring this terminal fails', async () => {
    const { serverId, action } = await setup({
      reply: () => ({ status: 200, body: { status: 'deleted', unconfirmedExternalSteps: ['billing'] } }),
      retire: async () => { throw new Error('daemon stop incomplete'); },
    });
    await expect(action({ actionId: 'account.delete', input: { serverId, accountId: 'owner' }, context: terminal }))
      .resolves.toEqual({ ok: true, result: { status: 'deleted_cleanup_pending', unconfirmedExternalSteps: ['billing'] } });
  });

  it.each([
    { failure: 'refused before it was sent', code: 'ECONNREFUSED', expected: { ok: false, errorCode: 'server_unreachable', effectAttempted: false } },
    { failure: 'lost after it was sent', code: 'ECONNRESET', expected: { ok: false, errorCode: 'outcome_unknown' } },
  ])('tells a deletion the Home never got from one it may have carried out ($failure)', async ({ code, expected }) => {
    const { serverId, retireLocalSignIn, action } = await setup();
    const { default: axios } = await import('axios');
    const answer = axios.defaults.adapter as (config: { method?: string }) => Promise<never>;
    axios.defaults.adapter = (async (config: { method?: string }) => {
      if (config.method === 'post') throw new axios.AxiosError('connection failed', code);
      return await answer(config);
    }) as never;
    try {
      const result = await action({ actionId: 'account.delete', input: { serverId, accountId: 'owner' }, context: terminal });
      expect(result).toMatchObject(expected);
      expect(retireLocalSignIn).not.toHaveBeenCalled();
    } finally {
      axios.defaults.adapter = answer as never;
    }
  });

  it('reports retained local sign-in after a confirmed deletion as cleanup pending', async () => {
    const { serverId, action } = await setup({ retire: async () => { throw new Error('daemon stop incomplete'); } });
    await expect(action({ actionId: 'account.delete', input: { serverId, accountId: 'owner' }, context: terminal }))
      .resolves.toEqual({ ok: true, result: { status: 'deleted_cleanup_pending', unconfirmedExternalSteps: [] } });
  });

  it.each([
    ['another Account', { input: { accountId: 'someone-else' } }, 'action_account_scope_changed'],
    ['an API token', { credentials: { ...terminalCredentials(), credentialProvenance: 'api_token' } }, 'present_user_required'],
    ['Account automation', { context: { ...terminal, authority: 'account_automation' } }, 'present_user_required'],
    ['an agent surface', { context: { ...terminal, surface: 'agent' } }, 'present_user_required'],
    ['a signed daemon carrier', { context: { ...terminal, externalActionExecutionAuthorization: {} } }, 'present_user_required'],
  ] as const)('refuses %s before any erasure request', async (_label, variant, errorCode) => {
    const { serverId, server, retireLocalSignIn, action } = await setup('credentials' in variant
      ? { credentials: variant.credentials as StoredCredentials } : {});
    const input = { serverId, accountId: 'owner', ...('input' in variant ? variant.input : {}) };
    const context = ('context' in variant ? variant.context : terminal) as ActionExecutorContext;
    await expect(action({ actionId: 'account.delete', input, context }))
      .resolves.toMatchObject({ ok: false, errorCode, effectAttempted: false });
    expect(server.bodies).toEqual([]);
    expect(retireLocalSignIn).not.toHaveBeenCalled();
  });

  it('returns a Home review refusal as a typed failure pointing to the app', async () => {
    const blocker = { error: 'account_erasure_managed_resources_review_required', resources: [] };
    const { serverId, retireLocalSignIn, action } = await setup({ reply: () => ({ status: 409, body: blocker }) });
    const result = await action({ actionId: 'account.delete', input: { serverId, accountId: 'owner' }, context: terminal });
    expect(result).toMatchObject({ ok: false, errorCode: 'account_erasure_managed_resources_review_required',
      effectAttempted: false, details: { home: blocker, remedy: expect.stringContaining('app') } });
    expect(retireLocalSignIn).not.toHaveBeenCalled();
  });

  it('does not revoke upstream OAuth when managed-resource review blocks erasure', async () => {
    const account = { service: { pluginId: 'example.oauth', localId: 'provider' }, accountId: 'work' };
    const transport = await import('@/session/transport/rpc/machineRpc');
    const rpc = vi.spyOn(transport, 'callMachineRpc').mockResolvedValue({ status: 'remoteOnly', account,
      remoteStatus: 'remoteRevoked' });
    const provider = { pluginId: 'example.compute', localId: 'cloud' };
    const resource = ManagedResourceDependencyV1Schema.parse({
      managedId: 'managed-1', homeId: 'home', custodianAccountId: 'owner', intentRevision: 7,
      controller: { machineId: 'machine-a', installationId: 'install-a' },
      provider,
      allocation: 'may-exist', observation: { observedAt: 1, availability: 'unavailable',
        billing: { location: 'cloud', stoppedBilling: 'unknown' } },
      resource: { contributionRef: provider, schemaVersion: 1, value: { instance: 'native-1' } },
      nativeOperationRef: { contributionRef: provider, schemaVersion: 1, value: { operation: 'delete-1' } },
      recovery: { reference: 'native-1', reason: 'response_lost', consoleUrl: 'https://compute.example/resources/native-1' },
      cleanup: { disposition: 'pending', reason: 'response_lost' },
    });
    const { serverId, action } = await setup({ machines: [{ id: 'machine-a' }],
      preview: { sharedEnvironments: [], managedResources: [resource] },
      profile: { id: 'owner', connectedAccountsV4: [{ ref: account, kind: 'oauth' }] },
      reply: () => ({ status: 409, body: { error: 'account_erasure_managed_resources_review_required', resources: [resource] } }) });
    const result = await action({ actionId: 'account.delete', input: { serverId, accountId: 'owner' }, context: terminal });
    expect(result).toMatchObject({ ok: false, errorCode: 'account_erasure_managed_resources_review_required' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('does not revoke upstream OAuth when sole Home ownership blocks erasure', async () => {
    const account = { service: { pluginId: 'example.oauth', localId: 'provider' }, accountId: 'work' };
    const transport = await import('@/session/transport/rpc/machineRpc');
    const rpc = vi.spyOn(transport, 'callMachineRpc').mockResolvedValue({ status: 'remoteOnly', account,
      remoteStatus: 'remoteRevoked' });
    const { serverId, action } = await setup({ machines: [{ id: 'machine-a' }],
      preview: { sharedEnvironments: [], managedResources: [], erasureBlocked: true },
      profile: { id: 'owner', connectedAccountsV4: [{
        ref: account, status: 'connected', authenticationModeId: null, revisionSemantics: 'revisioned',
        credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true,
        configurationRevision: '1', scopes: [], kind: 'oauth',
      }] },
      reply: () => ({ status: 409, body: { error: 'home_owner_transfer_required' } }) });
    const result = await action({ actionId: 'account.delete', input: { serverId, accountId: 'owner' }, context: terminal });
    expect(result).toMatchObject({ ok: false, errorCode: 'home_owner_transfer_required' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('runs terminal-confirmed self-deletion here and leaves every other client Action to its port', async () => {
    const execute = vi.fn(async () => ({ ok: true as const, result: 'local' }));
    const fallback = vi.fn(async () => ({ ok: true as const, result: 'fallback' }));
    const withPort = createCliTerminalClientActionExecutor(fallback, { accountLifecycle: true });
    const input = { serverId: 'home', accountId: 'owner' };
    await expect(withPort({ actionId: 'account.delete', input, context: terminal, execute }))
      .resolves.toEqual({ ok: true, result: 'local' });
    for (const [executor, actionId, context] of [
      [withPort, 'account.delete', { ...terminal, authority: 'account_automation' }],
      [withPort, 'account.signOut', { ...terminal, authority: 'account_automation' }],
      [withPort, 'account.credentials.forgetAll', { ...terminal, authority: 'account_automation' }],
      [withPort, 'account.delete', { ...terminal, externalActionExecutionAuthorization: {} }],
      [withPort, 'account.signOut', { ...terminal, surface: 'ui' }],
      [createCliTerminalClientActionExecutor(fallback, { accountLifecycle: false }), 'account.delete', terminal],
    ] as const) {
      await expect(executor({ actionId, input, context: context as Parameters<typeof withPort>[0]['context'], execute }))
        .resolves.toEqual({ ok: true, result: 'fallback' });
    }
    expect(execute).toHaveBeenCalledOnce();
  });
});

import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ProviderContributionV1Schema, type QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { resolveProviderConnectedAccountDeclarationsV1 } from '@happier-dev/protocol/providers/contributions';

import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createConnectedAccountRequestAuthService } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthService';
import { createDaemonQualifiedRequestAuthCallbacks } from '@/daemon/connectedServices/requestAuth/createDaemonQualifiedRequestAuthCallbacks';
import { createSuppliedConnectedAccountSelection } from '@/daemon/connectedServices/sessionGrants/suppliedConnectedAccountSelection';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { resolveScopedSessionCredentialRefusal } from '@/daemon/spawn/scopedSessionLaunch';
import { createProviderConnectionHttpTransport } from '@/providers/broker/providerConnectionHttpTransport';
import { createManagedRunLaunchFixture } from './managedRunLaunch.testkit';
import { prepareProviderLaunch } from './prepareLaunch';

const service = { pluginId: 'acme.shared-registry', localId: 'accounts' };
const purpose = { consumer: { pluginId: 'acme.shared-registry', localId: 'gateway' }, purpose: 'upstream' };
const revision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
const unused = async (): Promise<never> => { throw new Error('Unrelated Account operation'); };

/** One person's accounts. Both people have an account with the same service and id, so a mix-up shows as the wrong key. */
const accountsOf = (person: string) => createConnectedAccountPurposeBindingOwner({
  store: { read: async () => ({ v: 1, bindings: [] }), update: unused, subscribe: () => ({ dispose() {} }) },
  selectTarget: unused, projectTargetAccounts: unused, assertTargetAccountMaterializable: unused,
  resolveTarget: async target => target.kind === 'account' ? { account: target.account, displayName: target.account.accountId } : null,
  resolveCredentialRevision: async () => revision,
  materializeAccount: async (request: Readonly<{ account: QualifiedConnectedAccountRef; credentialRevisionBasis?: Readonly<{ captureCredentialRevision(value: string): void }> }>) => {
    request.credentialRevisionBasis?.captureCredentialRevision(revision);
    return { kind: 'httpHeaders' as const, headers: { authorization: `Bearer ${person}-${request.account.accountId}` } };
  },
});

type Route = 'managed' | 'direct';

/** Starts Sessions of the computer's owner and of a guest who both picked the account called "default". */
async function withGateway(route: Route, run: (fixture: Readonly<{
  launch(person: 'owner' | 'guest', credentialKind?: 'oauth' | 'token'): ReturnType<typeof prepareProviderLaunch>;
  start(person: 'owner' | 'guest'): Promise<Readonly<{ ask(): Promise<string>; end(): Promise<void> }>>;
  /** The key each request reached the AI service with. */
  keys: readonly (string | undefined)[];
}>) => Promise<void>): Promise<void> {
  await withConfiguredDaemonTestHome({ prefix: 'supplied-account-model-' }, async ({ homeDir }) => {
    const keys: (string | undefined)[] = [];
    const requestAuth = createConnectedAccountRequestAuthService({
      ...createDaemonQualifiedRequestAuthCallbacks({ withSessionAccountContext: async (_sessionId, operation) => await operation(null),
        assertSessionAccountCurrent: async () => {} }),
      refreshAfterAuthFailure: unused, reportQuotaFailure: unused,
    });
    const vendor = createServer(async (request, response) => {
      request.resume();
      const subject = fixture.gateway!.requestAuthRegistry.authenticate(request.headers['x-fixture-capability']);
      if (!subject) { response.writeHead(403).end(); return; }
      keys.push((await requestAuth.lookupRequestAuth({ subject, purpose })).headers.authorization);
      response.writeHead(200).end('answered');
    });
    vendor.listen(0, '127.0.0.1');
    await once(vendor, 'listening');
    const address = vendor.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP gateway');
    const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
      physicalGateway: true, sourceEnvelopeTransport: 'cpx-v1', upstreamUrl: `http://127.0.0.1:${address.port}/responses` });
    const { contributes } = fixture.lease.registry;
    // This source lists its models per account and takes only a sign-in, not a key.
    const lease = { ...fixture.lease, registry: { ...fixture.lease.registry, contributes: { ...contributes,
      providersByContributionKey: new Map([...contributes.providersByContributionKey!].map(([key, value]) => {
        const { managedRuntime, ...declared } = value.definition;
        const definition = ProviderContributionV1Schema.parse({ ...declared,
          connectedAccounts: declared.connectedAccounts?.map(({ staticModels: _models, ...account }) => ({ ...account,
            credentialKinds: ['oauth'], catalogObservation: { agent: { pluginId: 'acme.managed-run', localId: 'agent' } } })),
          ...(route === 'managed' ? { managedRuntime } : { requestAuthUses: declared.requestAuthUses?.map(use => ({ ...use,
            materialization: { ...use.materialization, origin: 'https://example.test' } })) }) });
        return [key, { ...value, definition,
          connectedAccountDeclarations: resolveProviderConnectedAccountDeclarationsV1({ identity: value.identity, definition }) }];
      })) } } };
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'acme.shared-registry/accounts': { source: 'connected' as const, selection: 'profile' as const, profileId: 'default' } } };
    const installed = accountsOf('owner');
    // The Session's accounts exist only once the Session does.
    let given: ReturnType<typeof accountsOf> | undefined;
    const launch = async (person: 'owner' | 'guest', credentialKind: 'oauth' | 'token' = 'oauth') => await prepareProviderLaunch({
      selection: { v: 2, updatedAt: 1, ref: { source: 'connected_account', purpose, endpointTemplateId: 'api',
        agentTargetKey: fixture.agentTargetKey, modelId: 'only-in-my-list' } },
      backendTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
      machineId: fixture.machineId, agentId: fixture.agentId, previousBinding: null, confirmation: null,
      connectedServices, featureEnabled: true, resolvePrerequisites: async () => ({ ok: true }), createAuthorizationAttempt: unused,
      managedPurposeContext: { lease, happyHomeDir: homeDir,
        suppliedModel: { id: 'only-in-my-list', name: 'Only in my list' },
        resolveManagedPurposeBindingIntentSelection: createSuppliedConnectedAccountSelection({ connectedServices, credentialKind }),
        purposeBindings: installed,
        ...(person === 'owner' ? { connectedAccountRequestAuth: requestAuth, accountAuthority: { readCredentials: async () => null,
          connectedAccountsOwner: installed, operationAuthority: fixture.gateway!.operationAuthority.forPurposeBindingOwner(installed) } }
          : { accountAuthority: null, readSessionAccountPorts: () => {
            if (!given) throw new Error('Read before the Session has its accounts');
            return { purposeBindings: given, connectedAccountRequestAuth: requestAuth,
              accountAuthority: { readCredentials: async () => null, connectedAccountsOwner: given,
                operationAuthority: fixture.gateway!.operationAuthority.forPurposeBindingOwner(given) } };
          } }),
        resolveProviderAddresses: async () => ['1.1.1.1'],
        providerConnectionHttpTransport: createProviderConnectionHttpTransport({ openHttp: async request => {
          keys.push(request.headers?.authorization);
          const chunks = [new TextEncoder().encode('answered')];
          return { status: 200, headers: { 'content-type': 'application/json' }, contentLength: null,
            read: async () => chunks.shift() ?? null, cancel() {} };
        } }) },
    });
    const running = new Set<() => Promise<void>>();
    try {
      await run({ keys, launch, async start(person) {
        const launched = await launch(person);
        if (!launched.ok || launched.kind !== 'managedPurpose') throw new Error(`Launch refused: ${JSON.stringify(launched)}`);
        if (person === 'guest') given = accountsOf('guest');
        const session = await launched.materialize({ kind: 'session', sessionId: `${person}-session` });
        if (!session.ok) throw new Error(JSON.stringify(session.error));
        const end = async () => { if (running.delete(end)) await session.cleanup(); };
        running.add(end);
        const environment = (name: string) => session.environmentOverlay.find(entry => entry.name === name)!.value!;
        return { end, ask: async () => await (await fetch(environment('RUN_PROVIDER_URL') + '/responses', { method: 'POST',
          headers: { authorization: 'Bearer ' + environment('RUN_PROVIDER_TOKEN'), 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'only-in-my-list', input: 'hello' }) })).text() };
      } });
    } finally {
      for (const end of running) await end();
      await fixture.cleanup();
      vendor.closeAllConnections();
      await new Promise<void>(resolve => vendor.close(() => resolve()));
    }
  });
}

it.each(['managed', 'direct'] as const)('runs a model its person sent along with the account their Session was given (%s)', async route => {
  await withGateway(route, async ({ start, keys }) => {
    await expect((await start('guest')).ask()).resolves.toBe('answered');
    expect(keys).toEqual(['Bearer guest-default']);
  });
});

it('refuses a kind of account the source does not take', async () => {
  await withGateway('direct', async ({ launch }) => {
    await expect(launch('guest', 'token')).resolves.toMatchObject({ ok: false });
  });
});

it.each([
  { route: 'managed', first: 'owner', second: 'guest' },
  { route: 'managed', first: 'guest', second: 'owner' },
  { route: 'direct', first: 'owner', second: 'guest' },
] as const)('never joins the $route gateway of the $first when the $second picks an account of the same name', async ({ route, first, second }) => {
  await withGateway(route, async ({ start, keys }) => {
    const earlier = await start(first);
    await earlier.ask();
    const later = await start(second);
    await later.ask();
    await earlier.ask();
    await earlier.end();
    await expect(later.ask()).resolves.toBe('answered');
    expect(keys).toEqual([first, second, first, second].map(person => `Bearer ${person}-default`));
  });
});

it('asks an Agent for a home of its own when the picked account only feeds the model', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'supplied-account-home-' }, async ({ homeDir }) => {
    const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir });
    try {
      const start = { agentId: fixture.agentId, registry: fixture.lease.registry, environmentVariables: {}, suppliedProvider: false, startsSession: true,
        grantedSecrets: undefined, teamCredentialBindings: undefined,
        connectedServices: { v: 2 as const, bindingsByServiceId: {
          'acme.shared-registry/accounts': { source: 'connected' as const, selection: 'profile' as const, profileId: 'default' } } } };
      await expect(resolveScopedSessionCredentialRefusal(start)).resolves.toBeNull();
      await expect(resolveScopedSessionCredentialRefusal({ ...start, modelSourceServiceId: 'acme.shared-registry/accounts' }))
        .resolves.toMatchObject({ errorDetail: { code: 'requester_agent_credential_isolation_unavailable' } });
    } finally { await fixture.cleanup(); }
  });
});

import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ProviderContributionV1Schema, type QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { QualifiedConnectedAccountGroupV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol';
import { resolveProviderConnectedAccountDeclarationsV1 } from '@happier-dev/protocol/providers/contributions';

import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { applyConnectedAccountRequestAuthRecovery } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthRecovery';
import { createConnectedAccountRequestAuthService } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthService';
import { createDaemonQualifiedRequestAuthCallbacks } from '@/daemon/connectedServices/requestAuth/createDaemonQualifiedRequestAuthCallbacks';
import { createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator } from '@/daemon/connectedServices/runtimeAuth/createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createConnectedServicesBrokerSourceMemberSelect, createConnectedServicesBrokerSourceOpen } from '@/providers/broker/connectedServicesSource';
import { createPrivateProviderBrokerStreamLifetime } from '@/providers/broker/daemonProviderBrokerRuntime';
import { createProviderConnectionHttpTransport } from '@/providers/broker/providerConnectionHttpTransport';
import { createTeamCredentialBrokerSourceOwner } from '@/providers/broker/teamCredentialBrokerSourceOwner';
import { plainShare } from '@/providers/broker/teamCredentialShareAdmission.testkit';
import { createManagedProviderExplicitStartCustody } from '@/providers/connections/publicManagedRuntimeStart';
import { createManagedRunLaunchFixture } from './managedRunLaunch.testkit';
import { prepareProviderLaunch } from './prepareLaunch';

const service = { pluginId: 'acme.shared-registry', localId: 'accounts' };
const provider = { pluginId: 'acme.shared-registry', localId: 'gateway' };
const purpose = { consumer: provider, purpose: 'upstream' };
const revisions: Readonly<Record<string, string>> = {
  first: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
  second: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
};
const spentCredit = JSON.stringify({ error: { code: 402, message: 'Insufficient credits',
  metadata: { limit_source: 'openrouter_credits', remedy_hint: 'Add credits' } } });

/** The Home's saved pool of two Accounts. Only this persistence is substituted. */
function createSavedPool() {
  let active = 'first';
  let generation = 1;
  const readGroup = async () => QualifiedConnectedAccountGroupV4Schema.parse({
    v: 1, ref: { service, groupId: 'source-pool' }, incarnation: 'pool-incarnation', displayName: 'Pool',
    policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, autoSwitch: true },
    activeConnectedAccountId: active, generation, runtimeStateRevision: generation, state: {}, createdAt: 1, updatedAt: 1,
    members: ['first', 'second'].map((connectedAccountId, index) => ({ v: 1, connectedAccountId, priority: index, enabled: true,
      state: {}, createdAt: 1, updatedAt: 1 })),
  });
  return {
    readGroup,
    active: () => ({ accountId: active, generation }),
    listAccounts: async () => QualifiedConnectedAccountListResponseV4Schema.parse({ service,
      accounts: ['first', 'second'].map(accountId => ({ ref: { service, accountId }, status: 'connected', authenticationModeId: 'manual',
        revisionSemantics: 'revisioned', credentialRevision: revisions[accountId], configurationReady: true,
        configurationRevision: null, scopes: [] })) }),
    setActiveAccount: async ({ mutation }: Readonly<{ mutation: Readonly<{ connectedAccountId: string; expectedGeneration: number }> }>) => {
      expect(mutation.expectedGeneration).toBe(generation);
      active = mutation.connectedAccountId;
      generation += 1;
      return await readGroup();
    },
  };
}

const unused = async (): Promise<never> => { throw new Error('Unrelated Account operation'); };

/** The pool owner's Machine: real purpose, request-auth and switch owners around one vendor. */
async function openPoolHost(homeDir: string) {
  const vendorKeys: (string | undefined)[] = [];
  const vendor = (authorization: string | undefined) => {
    vendorKeys.push(authorization);
    return authorization === 'Bearer key-first'
      ? { status: 402, body: spentCredit } : { status: 200, body: 'answered' };
  };
  const pool = createSavedPool();
  const owner = createConnectedAccountPurposeBindingOwner({
    store: { read: async () => ({ v: 1, bindings: [] }), update: unused, subscribe: () => ({ dispose() {} }) },
    selectTarget: unused, projectTargetAccounts: unused, assertTargetAccountMaterializable: unused,
    resolveTarget: async target => {
      if (target.kind === 'account') return { account: target.account, displayName: target.account.accountId };
      const { accountId, generation } = pool.active();
      return { account: { service, accountId }, displayName: accountId, group: { groupId: target.groupId, generation } };
    },
    resolveCredentialRevision: async (account: QualifiedConnectedAccountRef) => revisions[account.accountId]!,
    materializeAccount: async request => {
      request.credentialRevisionBasis?.captureCredentialRevision(revisions[request.account.accountId]!);
      return { kind: 'httpHeaders' as const, headers: { authorization: `Bearer key-${request.account.accountId}` } };
    },
  });
  const switching = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({ token: 'home-token', nowMs: () => 1_000,
    api: { ...pool, updateRuntimeState: unused }, applyGeneration: async () => ({ ok: true }) });
  const requestAuth = createConnectedAccountRequestAuthService({
    // The Session belongs to the Machine's own Account.
    ...createDaemonQualifiedRequestAuthCallbacks({ withSessionAccountContext: async (_sessionId, operation) => await operation(null),
      assertSessionAccountCurrent: async () => {} }),
    refreshAfterAuthFailure: unused,
    reportQuotaFailure: async ({ resolved, failure, signal }) => {
      await applyConnectedAccountRequestAuthRecovery({ resolved, failure, signal, refreshCredential: unused,
        recordTemporaryRetry: async () => ({ status: 'recorded' }),
        switchAfterClassifiedFailure: input => switching.switchAfterClassifiedFailure(input) });
      return { status: 'current_unchanged' };
    },
  });

  // The managed gateway process asks for each request's credential and reports
  // the vendor's refusal, as its own transport tests cover.
  const managedGateway = createServer(async (request, response) => {
    request.resume();
    const subject = fixture.gateway!.requestAuthRegistry.authenticate(request.headers['x-fixture-capability']);
    if (!subject) { response.writeHead(403).end(); return; }
    const material = await requestAuth.lookupRequestAuth({ subject, purpose });
    const answer = vendor(material.headers.authorization);
    if (answer.status === 402) {
      await requestAuth.reportQuotaFailure({ subject, request: { credentialContext: material.credentialContext, normalizedFailure: {
        class: 'quota', evidence: { httpStatus: 402, limitCategory: 'usage_limit', quotaScope: 'unknown',
          providerCode: 'openrouter_credits', evidenceSource: { kind: 'structured' } } } } });
    }
    response.writeHead(answer.status).end(answer.body);
  });
  managedGateway.listen(0, '127.0.0.1');
  await once(managedGateway, 'listening');
  const address = managedGateway.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP gateway');
  const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
    physicalGateway: true, sourceEnvelopeTransport: 'cpx-v1', upstreamUrl: `http://127.0.0.1:${address.port}/responses`,
    connectedAccountModels: [{ id: 'example', name: 'Example' }] });
  return { vendorKeys, vendor, owner, requestAuth, fixture,
    accountAuthority: { readCredentials: async () => ({ token: 'home-token', encryption: null }), connectedAccountsOwner: owner,
      operationAuthority: fixture.gateway!.operationAuthority.forPurposeBindingOwner(owner) },
    async close() {
      await fixture.cleanup();
      managedGateway.closeAllConnections();
      await new Promise<void>(resolve => managedGateway.close(() => resolve()));
    } };
}

it.each([
  { gateway: 'managed', kind: 'session' },
  { gateway: 'managed', kind: 'execution_run' },
  { gateway: 'direct', kind: 'session' },
  { gateway: 'direct', kind: 'execution_run' },
] as const)('moves a pool picked as the model source to its second Account once the first one\'s credit is spent ($gateway, $kind)', async ({ gateway: route, kind }) => {
  await withConfiguredDaemonTestHome({ prefix: 'pool-model-source-' }, async ({ homeDir }) => {
    const { vendorKeys, vendor, owner, requestAuth, fixture, accountAuthority, close } = await openPoolHost(homeDir);
    let lease = fixture.lease;
    if (route === 'direct') {
      const contributes = lease.registry.contributes;
      lease = { ...lease, registry: { ...lease.registry, contributes: { ...contributes,
        providersByContributionKey: new Map([...contributes.providersByContributionKey!].map(([key, value]) => {
          const { managedRuntime: _managedRuntime, ...declared } = value.definition;
          const definition = ProviderContributionV1Schema.parse({ ...declared,
            requestAuthUses: declared.requestAuthUses?.map(use => ({ ...use,
              materialization: { ...use.materialization, origin: 'https://example.test' } })) });
          return [key, { ...value, definition,
            connectedAccountDeclarations: resolveProviderConnectedAccountDeclarationsV1({ identity: value.identity, definition }) }];
        })) } } };
    }
    try {
      const launched = await prepareProviderLaunch({
        selection: { v: 2, updatedAt: 1, ref: { source: 'connected_account', purpose, endpointTemplateId: 'api',
          agentTargetKey: fixture.agentTargetKey, modelId: 'example' } },
        backendTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
        machineId: fixture.machineId, agentId: fixture.agentId, previousBinding: null, confirmation: null,
        connectedServices: { v: 2, bindingsByServiceId: {
          'acme.shared-registry/accounts': { source: 'connected', selection: 'group', groupId: 'source-pool' } } },
        featureEnabled: true, resolvePrerequisites: async () => ({ ok: true }), createAuthorizationAttempt: unused,
        managedPurposeContext: { lease, happyHomeDir: homeDir, purposeBindings: owner, connectedAccountRequestAuth: requestAuth,
          resolveManagedPurposeBindingIntentSelection: owner.resolveBindingIntentSelection,
          accountAuthority,
          resolveProviderAddresses: async () => ['1.1.1.1'],
          providerConnectionHttpTransport: createProviderConnectionHttpTransport({ openHttp: async request => {
            const answer = vendor(request.headers?.authorization);
            const chunks = [new TextEncoder().encode(answer.body)];
            return { status: answer.status, headers: { 'content-type': 'application/json' }, contentLength: null,
              read: async () => chunks.shift() ?? null, cancel() {} };
          } }) },
      });
      if (!launched.ok || launched.kind !== 'managedPurpose') throw new Error(`Launch refused: ${JSON.stringify(launched)}`);
      const running = await launched.materialize(kind === 'session'
        ? { kind, sessionId: 'pool-session' } : { kind, executionRunId: 'pool-run' });
      if (!running.ok) throw new Error(JSON.stringify(running.error));
      const environment = (name: string) => running.environmentOverlay.find(entry => entry.name === name)!.value!;
      const send = () => fetch(environment('RUN_PROVIDER_URL') + '/responses', { method: 'POST',
        headers: { authorization: 'Bearer ' + environment('RUN_PROVIDER_TOKEN'), 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'example', input: 'hello' }) });
      try {
        const refused = await send();
        expect(refused.status).toBe(402);
        expect(await refused.text()).toBe(spentCredit);
        const next = await send();
        expect(vendorKeys).toEqual(['Bearer key-first', 'Bearer key-second']);
        expect(next.status).toBe(200);
        expect(await next.text()).toBe('answered');
        expect(await running.revalidateBeforeCommit()).toEqual({ ok: true });
      } finally { await running.cleanup(); }
    } finally {
      await close();
    }
  });
});

it.each([
  { kind: 'session', sessionId: 'team-session' },
  { kind: 'execution_run', executionRunId: 'team-run' },
] as const)('moves a pool shared with a Team to its second Account once the first one\'s credit is spent ($kind)', async operation => {
  await withConfiguredDaemonTestHome({ prefix: 'team-pool-source-' }, async ({ homeDir }) => {
    const { vendorKeys, owner, fixture, accountAuthority, close } = await openPoolHost(homeDir);
    const application = { agentTargetKey: fixture.agentTargetKey, implementationIdentity: provider,
      endpointTemplateId: 'api', protocol: 'openai-responses' } as const;
    const source = { v: 1, kind: 'connected_pool', poolIncarnation: 'pool-incarnation',
      target: { kind: 'group', service, groupId: 'source-pool' } } as const;
    const signal = new AbortController().signal;
    const custody = createManagedProviderExplicitStartCustody({ machineId: fixture.machineId, happyHomeDir: homeDir,
      runtimeRegistryLease: fixture.lease, accountAuthority });
    const selection = { withRegistry: async <T>(read: (registry: typeof fixture.contributes) => T | Promise<T>) => await read(fixture.contributes),
      resolveBindingIntentSelection: owner.resolveBindingIntentSelection };
    const sourceOwner = createTeamCredentialBrokerSourceOwner({ machineId: fixture.machineId, custody,
      selectConnectedServicesSourceMember: createConnectedServicesBrokerSourceMemberSelect(selection),
      openConnectedServicesSource: createConnectedServicesBrokerSourceOpen({ ...selection, custody }),
      openProviderConnectionSource: unused });
    // An Agent opens more than one connection for the same Session or Run.
    const streams = [0, 1].map(() => createPrivateProviderBrokerStreamLifetime({ sourceOwner, application, operation }));
    // The Home admits each request against the member the sharer's Machine selected for it.
    const send = async (stream: (typeof streams)[number]) => {
      const admittedSource = await sourceOwner.selectSourceMember({ source, application, signal });
      if (!admittedSource || !('sourceMember' in admittedSource)) throw new Error('Expected an owned pool member');
      const opened = await stream.acquireSource({ share: plainShare(source), resourceId: 'shared-pool', brokerMachineId: fixture.machineId,
        operation, expectedResourceRevision: 1, application, modelId: 'example', sourceRevision: 'revision-1', admittedSource });
      if (!opened || !('access' in opened)) throw new Error(`Pool source refused: ${JSON.stringify(opened)}`);
      const answer = await opened.access.request({ method: 'POST', pathAndQuery: '/v1/responses',
        headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"model":"example","input":"hello"}') });
      return { status: answer.status, body: await new Response(answer.body).text() };
    };
    try {
      expect(await send(streams[0]!)).toEqual({ status: 402, body: spentCredit });
      expect(await send(streams[1]!)).toEqual({ status: 200, body: 'answered' });
      expect(vendorKeys).toEqual(['Bearer key-first', 'Bearer key-second']);
    } finally {
      for (const stream of streams) await stream.retire();
      await close();
    }
  });
});

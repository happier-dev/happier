import Fastify from 'fastify';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server as SocketIoServer } from 'socket.io';
import nacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import { createActionExecutor, ExecutionRunStartResponseSchema } from '@happier-dev/protocol';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { listWorkflowRunLentAccountsV1, readWorkflowRunPoolAccountsV1, type WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { lendRunProviderKeysV1, listRunProviderKeyRefsV1, readRunProvidersV1 } from '@happier-dev/protocol/workflows/workflowRunProvidersV1';

import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createExecutionRunAccountSettingsSnapshotResolver } from '@/api/machine/resolveExecutionRunAccountSettingsSnapshot';
import { configuration } from '@/configuration';
import * as daemonControl from '@/daemon/controlClient';
import { createRunLentConnectedAccountsReader } from '@/daemon/connectedServices/sessionGrants/lentConnectedAccounts';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import * as installationStore from '@/daemon/identity/store';
import { prepareRequesterAccountActionContext, readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createManagedRunLaunchFixture, MANAGED_RUN_FIXTURE_NATIVE_HOME_ENV } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { acquireExecutionRunRuntimeSnapshot } from '@/rpc/handlers/executionRuns/acquireExecutionRunRuntimeSnapshot';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createOtherComputerSignInToken } from '@/testkit/http/otherComputerSignIn';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';

vi.mock('node:dns/promises', async importOriginal => {
  const dns = await importOriginal<typeof import('node:dns/promises')>();
  return { ...dns, lookup: (hostname: string, options: { all: true }) =>
    hostname === 'example.test' ? Promise.resolve([{ address: '93.184.216.34', family: 4 }]) : dns.lookup(hostname, options) };
});

it('uses the guest’s lent Provider and prepares only the accounts sent for each detached Run', async () => {
  const accountId = 'guest';
  const custodianAccountId = 'computer-owner';
  const serverId = 'fixture-home';
  const machineId = 'worker';
  const directory = await mkdtemp(join(tmpdir(), 'happier-guest-run-provider-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const seed = vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
  onTestFinished(() => { seed.mockRestore(); });
  const installation = await installationStore.readOrCreateInstallationIdentity(join(directory, 'installation.json'));
  const fixture = await createManagedRunLaunchFixture({ directory, controller: pluginReloadController, externalProvider: true,
    connectedAccounts: [
      { purpose: 'account', service: { pluginId: 'acme.managed-run', localId: 'named-account' } },
      { purpose: 'pool', service: { pluginId: 'acme.managed-run', localId: 'named-pool' } },
    ],
    requiredProbeCredential: true, workspaceWrites: 'deny',
    materializeInNativeHome: true, materializationFiles: [{ relativePath: 'provider.json', utf8: '{}' }],
    agentIsolation: {
      requesterIdentity: { kind: 'isolated', separationRequired: true, requester: {
        accountId, serverId, machineId, installationId: installation.installationId,
      } },
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
    },
  });
  onTestFinished(fixture.cleanup);
  const homeDescriptor = Object.getOwnPropertyDescriptor(configuration, 'happyHomeDir')!;
  Object.defineProperty(configuration, 'happyHomeDir', { ...homeDescriptor, value: fixture.happyHomeDir });
  onTestFinished(() => { Object.defineProperty(configuration, 'happyHomeDir', homeDescriptor); });
  let readLentAccounts = createRunLentConnectedAccountsReader(undefined);
  const materializedAccounts: Array<Array<{ serviceId: string; accountId: string }>> = [];
  const prepareHome = vi.spyOn(daemonControl, 'requestExecutionRunConnectedServicesMaterialization')
    .mockImplementation(async request => {
      // The fixture has no native account materializer. Resolve the requested
      // accounts from the real opened grants, then return an isolated home.
      if (!request.requesterHome) {
        const lent = readLentAccounts(request.connectedServices);
        if (!lent.ok) throw new Error(lent.code);
        materializedAccounts.push([...lent.accounts].map(([serviceId, { account }]) => ({ serviceId, accountId: account.accountId })));
      }
      const requesterHome = await mkdtemp(join(directory, 'requester-home-'));
      const activationId = '11111111-1111-4111-8111-111111111111';
      return { ok: true, result: { activationId, env: { [MANAGED_RUN_FIXTURE_NATIVE_HOME_ENV]: requesterHome },
        connectedServicesBindings: request.connectedServices,
        registration: { v: 1, activationId, runKey: request.runId, agentId: request.agentId,
          materializationKey: request.runId, connectedServicesBindings: request.connectedServices,
          connectedServiceSelectionsEnv: {}, sessionDirectory: request.cwd, materializedRoot: requesterHome },
      } };
    });
  const releaseHome = vi.spyOn(daemonControl, 'releaseExecutionRunConnectedServices').mockResolvedValue({ ok: true, released: true });
  onTestFinished(() => { releaseHome.mockRestore(); prepareHome.mockRestore(); });
  expect(fixture.machineId).toBe(machineId);
  const recipient = await readOwnInstallationRecipient(installation);
  const guestSignIn = createOtherComputerSignInToken(accountId, machineId);
  const ownerSignIn = createOtherComputerSignInToken(custodianAccountId, machineId);
  let ownerRequests = 0;
  let accountRequests = 0;
  const home = Fastify();
  home.addHook('onRequest', async request => {
    if (request.headers.authorization === `Bearer ${ownerSignIn}`) ownerRequests++;
    if (request.url.startsWith('/v4/connect/qualified/') || request.url.startsWith('/v1/account/entity-rows/connected-accounts/')) accountRequests++;
  });
  home.get('/v1/account/profile', async () => ({ id: accountId }));
  home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', version: 1 }));
  const sockets = new SocketIoServer(home.server, { path: '/v1/updates/' });
  sockets.use((socket, next) => {
    if (socket.handshake.auth.token === ownerSignIn) ownerRequests++;
    next(socket.handshake.auth.token === guestSignIn ? undefined : new Error('Unexpected sign-in'));
  });
  const origin = await home.listen({ host: '127.0.0.1', port: 0 });
  onTestFinished(async () => {
    const closed = new Promise<void>(resolve => { void sockets.close(() => resolve()); });
    home.server.closeAllConnections();
    await closed;
    await home.close();
  });

  const ownerCredentials = vi.fn(async () => ({ token: ownerSignIn, encryption: null }));
  const installed = createExecutionRunAccountSettingsSnapshotResolver({
    machineId, serverHttpBaseUrl: origin, readCredentials: ownerCredentials, isOwnerCurrent: () => true, onSettings: () => {},
  });
  onTestFinished(installed.dispose);
  const bridge = new ExecutionRunHostBridge({
    parentProvider: fixture.agentId, cwd: fixture.happyHomeDir, happyHomeDir: fixture.happyHomeDir, machineId,
    sendAcp: async () => {}, runtimeAccountId: custodianAccountId, resolveProvidersFeatureEnabled: () => true,
    resolveAccountSettingsSnapshot: installed,
    resolveExecutionRunProfileCatalog: () => acquireExecutionRunRuntimeSnapshot({ sessionId: null, machineId }),
  });
  onTestFinished(() => bridge.dispose());

  const actionId = 'execution.run.start';
  const actions = createExecutionRunRpcActionExecutor({ manager: bridge, isExecutionRunsEnabled: () => true,
    policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
    context: { cwd: fixture.happyHomeDir, sessionId: null, serverId, serverUrl: origin,
      runtimeAccountId: custodianAccountId, machineId,
      resolveProjectLaunchContext: async context => context.signal ? {
        ingress: { ...context, signal: context.signal, localActionContext: { ...context } },
        isCurrent: () => !context.signal?.aborted, resolveRuntime: async () => null,
      } : null,
    },
  });
  const connectionId = ProviderConnectionIdSchema.parse('run-gateway');
  const snapshot = fixture.snapshot.providerConnectionsCatalog;
  if (snapshot?.status !== 'ready') throw new Error('Missing fixture Provider catalog');
  const keyRef = formatSharedSavedSecretRefV1('guest-provider');
  const key = 'fixture-guest-provider-value';
  const readyCatalog = snapshot;
  const catalog = { ...readyCatalog.catalog, secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: keyRef } } } };
  const endpoints: { address: boolean; guestKey: boolean; model: boolean }[] = [];
  const originalFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith('https://example.test/')) return originalFetch(input, init);
    endpoints.push({
      address: url === 'https://example.test/v1/responses',
      guestKey: new Headers(init?.headers).get('authorization') === `Bearer ${key}`,
      model: typeof init?.body === 'string' && JSON.parse(init.body).model === 'model-a',
    });
    return new Response('{}', { status: 200 });
  });
  onTestFinished(() => vi.unstubAllGlobals());

  async function start(requestId: string, enabled: boolean, connectedServices?: ConnectedServiceBindingsV2 | null) {
    const providers = readRunProvidersV1([connectionId], { definitions: [], computer: { kind: 'machine', machineId },
      snapshot: { ...readyCatalog, catalog: enabled ? catalog : { ...catalog, machineGrants: [] } } });
    const providerKeys = await lendRunProviderKeysV1(listRunProviderKeyRefsV1(providers, { machineId, own: false }),
      async refs => new Map(refs.filter(ref => ref === keyRef).map(ref => [ref, { value: key, sendable: true }])));
    const choices = connectedServices ? [connectedServices] : [];
    const { personal: pools } = await readWorkflowRunPoolAccountsV1(choices, async pool => pool.groupId === 'named-pool' ? { kind: 'personal', accountId: 'pool-member' } : null);
    const accounts = listWorkflowRunLentAccountsV1(choices, pools).map((account): WorkflowRunSignInsV1['accounts'][number] => ({
      account,
      content: { kind: 'connectedService', authenticationModeId: 'manual', credentialRevision: `csr_${'a'.repeat(22)}`,
        payload: { v: 1, values: { token: 'fixture-account-material' } } },
    }));
    const purpose = { kind: 'external_action' } as const;
    const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-admission', binding: {
      accountId, custodianAccountId, admittedMachineRole: 'use', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'e2ee', serverIdentityId: serverId, machineId, installationId: installation.installationId,
      actionId, requestId, requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId }, fullRequesterStart: true,
    } });
    const authorization = sealExternalActionRequesterAccountContextV1({ ...recipient, authorization: signed, purpose,
      credentials: { token: guestSignIn }, transportMaterial: { type: 'dataKey', machineKey: nacl.randomBytes(32) },
      invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user',
        requesterPolicy: { actionId, requestId, approvalRequired: false } },
      runSignIns: { defaultsByAgentTargetKey: {}, accounts, pools, providers, providerKeys }, randomBytes: nacl.randomBytes,
    });
    const custody = await prepareRequesterAccountActionContext({
      authorization, purpose, machineId, installationId: installation.installationId,
      installationPrivateKey: Buffer.from(installation.privateKey, 'base64url'), serverId, serverIdentityId: serverId,
      serverHttpBaseUrl: origin, isCurrent: async () => true, isCustodyCurrent: async () => true,
      isRetainedCustodyCurrent: async () => true, createExecutor: () => createActionExecutor({}),
    });
    if (!custody) throw new Error('Guest custody was not admitted');
    onTestFinished(custody.dispose);
    readLentAccounts = createRunLentConnectedAccountsReader(readRequesterAccountActionContext(custody.authorization)?.runSignIns);
    const result = await actions.execute(actionId, {
      sessionId: null, intent: 'agent', backendTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
      instructions: 'Inspect the workspace.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
      runClass: 'bounded', ioMode: 'request_response',
      ...(connectedServices === undefined ? {} : { connectedServices }),
      modelSelection: { agentTargetKey: fixture.agentTargetKey, providerConnectionId: connectionId, modelId: 'model-a' },
    }, buildActionExecutorContextForRpc({
      actionId, serverId, callerAuthority: 'present_user', callerInputAuthorization: custody.authorization,
      localActionContext: { surface: 'rpc' }, signal: new AbortController().signal,
      machineAdmission: { actorAccountId: accountId, custodianAccountId, machineId, installationId: installation.installationId,
        role: 'use', encryptionMode: 'e2ee' }, verifyMachineAdmissionCurrent: async () => true,
    }));
    if (!result.ok) return { code: result.errorCode, message: result.error };
    const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
    await bridge.waitForTerminal(runId);
    const run = bridge.getPublic(runId);
    return { code: run?.error?.code ?? run?.status, message: run?.error?.message };
  }

  const guestProviderEndpoint = { address: true, guestKey: true, model: true };

  const refusal = await start('guest-provider-refusal', false, null);
  expect(refusal.code).toBe('provider_not_enabled_on_machine');
  expect(endpoints).toEqual([]);

  const explicitNoAccounts = await start('guest-provider-start', true, null);
  expect(explicitNoAccounts.code, 'with explicit null connectedServices').toBe('succeeded');
  expect(endpoints).toEqual([guestProviderEndpoint]);

  const omittedAccounts = await start('guest-provider-omitted-accounts', true);
  expect(omittedAccounts.code, 'with connectedServices omitted').toBe('succeeded');
  expect(endpoints).toEqual([guestProviderEndpoint, guestProviderEndpoint]);
  expect(materializedAccounts).toEqual([]);
  expect(accountRequests).toBe(0);

  const namedAccounts = await start('guest-provider-with-account-and-pool', true, {
    v: 2,
    bindingsByServiceId: {
      'acme.managed-run/named-account': { source: 'connected', selection: 'profile', profileId: 'named-account' },
      'acme.managed-run/named-pool': { source: 'connected', selection: 'group', groupId: 'named-pool' },
    },
  });
  expect(namedAccounts.code, namedAccounts.message ?? 'with a named account and Pool').toBe('succeeded');
  expect(endpoints).toEqual([guestProviderEndpoint, guestProviderEndpoint, guestProviderEndpoint]);
  expect(materializedAccounts).toEqual([[
    { serviceId: 'acme.managed-run/named-account', accountId: 'named-account' },
    { serviceId: 'acme.managed-run/named-pool', accountId: 'pool-member' },
  ]]);
  expect(ownerCredentials).not.toHaveBeenCalled();
  expect(ownerRequests).toBe(0);
  expect(accountRequests).toBe(0);
}, 30_000);

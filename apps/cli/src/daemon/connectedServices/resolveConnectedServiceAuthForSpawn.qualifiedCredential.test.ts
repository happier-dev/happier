import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import axios from 'axios';
import { ConnectedServiceAuthGroupPolicyV2Schema, ConnectedServiceBindingsV2IngressSchema, SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildConnectedServiceCredentialRecord, buildProviderAccountUsageRecordId, FeaturesResponseSchema, ProviderAccountUsageSnapshotV1Schema, QualifiedConnectedAccountCredentialMutationV4Schema, QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountListResponseV4Schema, QualifiedConnectedAccountRefreshLeaseV4Schema, sealAccountScopedBlobCiphertext, sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol';
import type { ApiClient } from '@/api/api';
import { bindRequesterSessionCredentialScope } from '@/persistence';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from './qualifiedConnectedAccountEstablishedRuntimeOwner';
import { createConnectedAccountPurposeBindingOwner } from './purposeBindings/ConnectedAccountPurposeBindingOwner';
import { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } from './requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { admitConnectedServiceAuthForSpawn, resolveConnectedServiceAuthForSpawn } from './resolveConnectedServiceAuthForSpawn';
import { buildConnectedServiceCredentialSpawnErrorResult } from './diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult';
import { ConnectedServiceRefreshCoordinator, persistConnectedServiceCredentialHealthForMaterializationFailure } from './refresh/ConnectedServiceRefreshCoordinator';
import { createBuiltInQualifiedNativeRefreshHarness } from './refresh/ConnectedServiceRefreshCoordinator.qualifiedRefresh.testkit';
import { readQualifiedConnectedAccountCredentialV4, acquireQualifiedConnectedAccountRefreshLeaseV4, mutateQualifiedConnectedAccountCredentialV4, mutateQualifiedConnectedAccountCredentialHealthV4, listQualifiedConnectedAccountsV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { QualifiedConnectedAccountGroupV4Schema } from '@happier-dev/protocol';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry } from './accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { buildQualifiedConnectedAccountAuthGroupSwitchState } from './accountGroups/switching/buildConnectedServiceAuthGroupSwitchState';
import { createStablePluginConnectedAccountsHost } from '@/plugins/runtime/invocation/services/connectedAccounts';
import { GROK_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-grok/connected-account-service';
import { resolveAgentSpawnPurposeDeclarations } from './requestAuth/agentPurposeDeclarations';
import { resolveSpawnChildEnvironment } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { resolveNativeAgentLaunchEnvironment } from '@/agent/runtime/launchEnvironment';
import { CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV } from '@happier-dev/plugin-sdk/connected-accounts';
import type { AgentRuntimeContext, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { prepareOpenCodeQualifiedConnectedAccounts, type PreparedOpenCodeQualifiedConnectedAccounts } from '../../../../../packages/plugins/opencode/src/agent/auth/services/qualifiedPurposeLaunch';
import { buildOpenCodeRequestAuthMarker } from '../../../../../packages/plugins/opencode/src/agent/auth/services/requestAuth/source';
import { resolveOpenCodeRequestAuthPluginPath, resolveOpenCodeRequestAuthV2PluginDir } from '../../../../../packages/plugins/opencode/src/agent/auth/services/requestAuth/assets';
import { buildOpenCodeManagedServerSpawnSpec } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/spawnSpec';
import { prepareDaemonConnectedServices } from '@/daemon/spawn/prepareDaemonConnectedServices';
import { prepareDaemonSpawnChildEnvironment } from '@/daemon/spawn/prepareDaemonSpawnChildEnvironment';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { resolveExplicitSpawnScopedEnvironmentFromProcessEnv } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createConnectedAccountRequestAuthService } from './requestAuth/ConnectedAccountRequestAuthService';
import { createConnectedAccountRequestAuthSubjectRegistry } from './requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { createDaemonQualifiedRequestAuthCallbacks } from './requestAuth/createDaemonQualifiedRequestAuthCallbacks';
import { scopeConnectedAccountSessionPurposeBindingLease } from './purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createDaemonConnectedAccountPurposeBindingRuntime } from './purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import { assertOpenCodeManagedPrompt } from './requestAuth/openCodeManagedPrompt.test-support';
import { logger } from '@/ui/logger';
import { preparePiQualifiedConnectedAccounts } from '../../../../../packages/plugins/pi/src/agent/runtime/qualifiedConnectedAccounts';
import { createProviderAccountUsageStore } from './accountUsage/store';
import type { QualifiedConnectedAccountServiceRef } from '@happier-dev/protocol';

// Genuine HTTP boundary: Node's runtime uses the package's Undici fetch.
vi.mock('undici', async importOriginal => {
  const runtime = await importOriginal<typeof import('undici')>();
  return { ...runtime, fetch: (...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args) };
});

const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' } as const;
// Keep real loopback HTTP separate from the provider transport replaced below.
const loopbackFetch = globalThis.fetch;
const credentials = { token: 'test-token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };
const readEncryptionCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
const revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
let lease: PluginRuntimeRegistryLease;
let directory: string;
let providerRejectsRefresh = false;
let groupActiveAccount: QualifiedConnectedAccountRef | null = null;
const purposeInvalidations = new Set<() => void>();
let freshAuthorityModeReads = 0;
const established = createQualifiedConnectedAccountEstablishedRuntimeOwner({
  reloadController: pluginReloadController,
  credentials,
  // Counts fresh-authority mode reads: the Home fences mode on credential writes.
  getAccountEncryptionMode: async (_signal?: AbortSignal, options?: Readonly<{ usage?: 'fresh-authority' }>) => {
    if (options?.usage === 'fresh-authority') freshAuthorityModeReads += 1;
    return 'e2ee';
  },
  configuration: {
    read: async () => null,
    secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
  },
});
const purposeOwner = createConnectedAccountPurposeBindingOwner({
  store: { read: async () => ({ v: 1, bindings: [] }), update: async (mutate) => mutate({ v: 1, bindings: [] }), subscribe: () => ({ dispose() {} }) },
  selectTarget: async () => { throw new Error('unexpected selection'); },
  resolveTarget: async (target) => {
    const account = target.kind === 'account' ? target.account : groupActiveAccount;
    return account ? { displayName: 'QA fixture', account } : null;
  },
  resolveCredentialRevision: (account, signal) => established.readCredentialRevision({ account, signal }),
  subscribeInvalidations(listener) {
    purposeInvalidations.add(listener);
    return { dispose: () => { purposeInvalidations.delete(listener); } };
  },
  materializeAccount: async ({ account, request, signal, credentialRevisionBasis }) => {
    const invoked = await established.invokeWithReceipt({ account, operation: { kind: 'materialize', request }, signal });
    credentialRevisionBasis?.captureCredentialRevision(invoked.basis.credentialRevision);
    return invoked.result;
  },
  projectTargetAccounts: async () => { throw new Error('unexpected listing'); },
  assertTargetAccountMaterializable: async () => { throw new Error('unexpected listed materialization'); },
});

beforeEach(() => {
  // Provider responses use the same genuine HTTP boundary for Node and Bun.
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== 'https://auth.openai.com/oauth/token') throw new Error('Unexpected provider transport');
    return new Response(JSON.stringify(providerRejectsRefresh
      ? { error: 'invalid_grant' }
      : { access_token: 'refreshed-access', refresh_token: 'refreshed-refresh', id_token: 'fixture-id', expires_in: 3600 }),
    { status: providerRejectsRefresh ? 400 : 200 });
  });
});
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'happier-qualified-spawn-'));
  lease = await pluginReloadController.acquireRuntimeRegistry({
    resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({
      contributes: getResolvedContributionRegistry(),
      resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({ kind: 'development', registeredRootId: `qualified-spawn:${pluginId}`, canonicalRoot: rootPath, observedRevision: 1 }),
      connectedAccounts: purposeOwner,
      qualifiedConnectedAccountEstablishedRuntimeOwner: established,
    }),
  });
});
afterAll(async () => {
  vi.restoreAllMocks();
  await lease?.release();
  await pluginReloadController.shutdown({ timeoutMs: 5_000 });
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe('qualified first-party spawn credential authority', () => {
  it.each([
    { agentId: 'pi', selection: 'profile' },
    { agentId: 'opencode', selection: 'profile' },
    { agentId: 'fx', selection: 'profile' },
    { agentId: 'droid', selection: 'profile' },
    { agentId: 'pi', selection: 'group' },
  ] as const)('refuses an incompatible selected subscription for $agentId $selection before acquiring its credential', async ({ agentId, selection }) => {
    const service = GROK_CONNECTED_ACCOUNT_SERVICE;
    const account = { service, accountId: `${agentId}-${selection}-subscription` };
    const group = QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: { service, groupId: 'subscription-pool' }, incarnation: 'subscription-pool-1',
      displayName: 'Subscription pool', policy: { v: 2, autoSwitch: false, preTurnProbeMode: 'when_stale' },
      activeConnectedAccountId: account.accountId, generation: 1, runtimeStateRevision: 0,
      state: {}, createdAt: 1, updatedAt: 1,
      members: [{ v: 1, connectedAccountId: account.accountId, priority: 1, enabled: true,
        state: {}, createdAt: 1, updatedAt: 1 }],
    });
    const listing = QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{
      ref: account, authenticationModeId: 'device', revisionSemantics: 'revisioned',
      credentialRevision: revision, configurationReady: false, configurationRevision: null,
      status: 'connected', kind: 'oauth', scopes: [],
    }] });
    const catalogEntry = await lease.registry.acquireAgentCatalogEntry!(agentId);
    const http = vi.spyOn(axios, 'get').mockRejectedValue(new Error('Unexpected credential acquisition'));
    const outcome: { result: Awaited<ReturnType<typeof resolveConnectedServiceAuthForSpawn>> } = { result: null };
    try {
      await expect(resolveConnectedServiceAuthForSpawn({ agentId,
        connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: {
          [service.pluginId + '/' + service.localId]: selection === 'group'
            ? { source: 'connected', selection, groupId: group.ref.groupId }
            : { source: 'connected', selection, profileId: account.accountId },
        } },
        materializationKey: account.accountId, activeServerDir: directory, baseDir: directory,
        processEnv: { HOME: directory }, credentials,
        api: { getAccountEncryptionMode: async () => 'e2ee' } as ApiClient,
        connectedAccountsOwner: purposeOwner,
        qualifiedConnectedAccountApi: { listAccounts: async () => listing, readGroup: async () => group },
        resolveQualifiedPurposeBindingSnapshot: bindings => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
          agentId, bindings, contributions: lease.registry.contributes, catalogEntry }),
        activateQualifiedPurposeBindings: binding => purposeOwner.activateSessionPurposeBindings({
          sessionId: account.accountId, purposes: binding.purposes, bindings: binding.bindings }),
      }).then(value => { outcome.result = value; return value; })).rejects.toMatchObject({
        code: 'provider_incompatible_with_agent', retryable: false,
      });
      expect(http).not.toHaveBeenCalled();
    } finally {
      await outcome.result?.cleanupOnExit?.();
      http.mockRestore();
    }
  });

  it('reports a missing requester-selected profile without acquiring another Account credential', async () => {
    const listing = QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [] });
    const http = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      expect(new URL(String(url)).pathname).toBe('/v4/connect/qualified/accounts');
      expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
      return { status: 200, data: listing };
    });
    try {
      const admission = resolveConnectedServiceAuthForSpawn({ agentId: 'codex',
        connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'absent-private-profile' },
        } },
        materializationKey: 'missing-requester-profile', activeServerDir: directory, baseDir: directory,
        processEnv: { HOME: directory }, credentials,
        api: { getAccountEncryptionMode: async () => 'e2ee' } as ApiClient,
        connectedAccountsOwner: purposeOwner,
        resolveQualifiedPurposeBindingSnapshot: bindings => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
          agentId: 'codex', bindings, contributions: lease.registry.contributes }),
        activateQualifiedPurposeBindings: binding => purposeOwner.activateSessionPurposeBindings({
          sessionId: 'missing-requester-profile', purposes: binding.purposes, bindings: binding.bindings }),
      });
      const result = await admission.catch(error => {
        expect(error).toMatchObject({ name: 'ConnectedServiceCredentialResolutionError', kind: 'confirmed_missing' });
        return buildConnectedServiceCredentialSpawnErrorResult({ agentId: 'codex', error });
      });
      expect(result).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: expect.stringMatching(/select.*profile.*own Account/i),
        errorDetail: { kind: 'launch_error', code: 'connected_service_profile_missing',
          message: expect.stringMatching(/Workflow.*edit|edit.*Workflow/i) } });
      expect(JSON.stringify(result)).not.toContain('absent-private-profile');
    } finally { http.mockRestore(); }
  });

  it.each([
    { agentId: 'claude', localId: 'claude-subscription', mode: 'setup-token', selection: 'profile', ownMachine: false, refused: true },
    { agentId: 'claude', localId: 'claude-subscription', mode: 'setup-token', selection: 'group', ownMachine: false, refused: true },
    { agentId: 'claude', localId: 'claude-subscription', mode: 'setup-token', selection: 'profile', ownMachine: true, refused: false },
    { agentId: 'claude', localId: 'anthropic', mode: 'api-key', selection: 'profile', ownMachine: false, refused: false },
    { agentId: 'codex', localId: 'openai-codex', mode: 'device', selection: 'profile', ownMachine: false, refused: false },
  ] as const)('admits $localId $selection on the selected computer (own: $ownMachine)', async ({ agentId, localId, mode, selection, ownMachine, refused }) => {
    const service = { pluginId: `happier.agent.${agentId}`, localId };
    const serviceId = `${service.pluginId}/${localId}`;
    const tokenFor = (accountId: string) => `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`;
    const requesterToken = tokenFor('requester');
    const custodianToken = tokenFor('computer-owner');
    const account = { service, accountId: 'selected-profile' };
    const groupId = 'selected-pool';
    const http = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const pathname = new URL(String(url)).pathname;
      const requester = config?.headers?.Authorization === `Bearer ${requesterToken}`;
      expect([requesterToken, custodianToken]).toContain(String(config?.headers?.Authorization).replace('Bearer ', ''));
      if (pathname === '/v4/connect/qualified/group' && selection === 'group') {
        return { status: 200, data: { group: QualifiedConnectedAccountGroupV4Schema.parse({
          v: 1, ref: { service, groupId }, incarnation: 'fixture-pool', displayName: 'Subscriptions',
          policy: { v: 2, autoSwitch: false, preTurnProbeMode: 'when_stale' },
          activeConnectedAccountId: account.accountId, generation: 1, runtimeStateRevision: 0,
          state: {}, createdAt: 1, updatedAt: 1,
          members: [{ v: 1, connectedAccountId: account.accountId, priority: 1, enabled: true,
            state: {}, createdAt: 1, updatedAt: 1 }],
        }) } };
      }
      expect(pathname).toBe('/v4/connect/qualified/accounts');
      return { status: 200, data: QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{
        ref: account, authenticationModeId: requester ? mode : 'oauth', revisionSemantics: 'revisioned',
        credentialRevision: requester ? revision : 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        status: 'connected', kind: null, expiresAt: null, configurationReady: true, configurationRevision: null, scopes: [],
      }] }) };
    });
    try {
      const sessionCredentials = bindRequesterSessionCredentialScope({ ...credentials, token: requesterToken }, {
        serverId: 'home', serverHttpBaseUrl: 'http://localhost:3005', requesterSession: {
          sessionId: 'native-admission', attribution: { serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'installation' },
          machineAdmission: { custodianAccountId: ownMachine ? 'requester' : 'computer-owner' },
        },
      });
      const admission = { agentId, materializationKey: 'native-admission',
        credentials: sessionCredentials, api: {} as ApiClient,
        connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: {
          [serviceId]: selection === 'group' ? { source: 'connected', selection, groupId }
            : { source: 'connected', selection, profileId: account.accountId },
        } },
        resolveQualifiedPurposeBindingSnapshot: (bindings: import('@happier-dev/protocol').ConnectedServiceBindingsV2) =>
          resolveQualifiedPurposeBindingSnapshotForAgentSpawn({ agentId, bindings, contributions: lease.registry.contributes, catalogEntry: null }),
      };
      const result = admitConnectedServiceAuthForSpawn(admission);
      if (refused) await expect(result).rejects.toMatchObject({ code: 'connected_account_own_machine_required' });
      else expect((await result)?.credentialRevisionsByServiceId.get(serviceId)).toBe(revision);
    } finally { http.mockRestore(); }
  });

  it.each([
    { agentId: 'claude', service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, authenticationModeId: 'oauth' } as const,
    { agentId: 'codex', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, authenticationModeId: 'device' } as const,
    { agentId: 'ohMyPi', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, authenticationModeId: 'device' } as const,
    { agentId: 'ohMyPi', service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, authenticationModeId: 'oauth' } as const,
    { agentId: 'pi', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, authenticationModeId: 'device' } as const,
  ].flatMap(provider => (provider.agentId === 'ohMyPi' || provider.agentId === 'pi' ? ['healthy'] as const
    : ['healthy', 'expired', 'rejected', 'stored_rejected', 'stored_rejected_refresh_window', 'renewed_elsewhere',
      ...(provider.agentId === 'codex' ? [
        'renewed_elsewhere_unknown_expiry', 'renewed_elsewhere_expired_pool', 'renewed_elsewhere_other_account',
        'renewed_at_lease', 'renewed_at_status',
      ] as const : []),
    ] as const).map(state => ({ ...provider, state }))))('handles $state $agentId credentials through real spawn preflight', async ({ agentId, service, authenticationModeId, state }) => {
    if (agentId === 'ohMyPi' && process.platform === 'win32') return;
    const catalogEntry = await lease.registry.acquireAgentCatalogEntry!(agentId);
    const account = { service, accountId: agentId === 'ohMyPi' ? `${state}-${agentId}-${service.localId}` : `${state}-${agentId}` };
    const serviceId = `${service.pluginId}/${service.localId}`;
    const rejected = state === 'rejected' || state === 'stored_rejected' || state === 'stored_rejected_refresh_window';
    const expiredReplacement = state === 'renewed_elsewhere_expired_pool';
    const wrongReplacement = state === 'renewed_elsewhere_other_account';
    const renewedAtLease = state === 'renewed_at_lease';
    const renewedAtStatus = state === 'renewed_at_status';
    const unknownExpiry = state === 'renewed_elsewhere_unknown_expiry' || renewedAtStatus;
    const renewedElsewhere = state === 'renewed_elsewhere' || expiredReplacement || wrongReplacement || unknownExpiry || renewedAtLease;
    const storedRevision = renewedElsewhere ? 'csr_aaaaaaaaaaaaaaaaaaaaaa' : revision;
    const now = Date.now();
    const expiresAt = now + (renewedElsewhere ? 120_000 : 3_600_000);
    const admittedExpiry = now + 5_000;
    let coordinatorNow = now;
    const content = sealQualifiedConnectedAccountContentEnvelope({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'credential', accountMode: 'e2ee', material: credentials.encryption,
      payload: { v: 1, values: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh',
        idToken: 'fixture-id', providerAccountId: 'fixture-account',
        expiresAtMs: String(state === 'expired' || expiredReplacement ? now - 1 : expiresAt) } },
      randomBytes: length => new Uint8Array(length).fill(3),
    });
    let snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: account,
      authenticationModeId, revisionSemantics: 'revisioned', credentialRevision: renewedAtLease || renewedAtStatus ? revision : storedRevision,
      configurationRevision: null, content, metadata: { scopes: [] },
      health: { v: 1, status: rejected ? 'needs_reauth' : 'connected', reconnectRequired: rejected } });
    const listing = QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{ ref: account,
      authenticationModeId, revisionSemantics: 'revisioned', credentialRevision: revision,
      configurationReady: false, configurationRevision: null, status: state === 'rejected' ? 'needs_reauth' : 'connected',
      kind: null, expiresAt: renewedElsewhere && !unknownExpiry ? admittedExpiry
        : state === 'stored_rejected_refresh_window' ? Date.now() + 60_000 : null, scopes: [] }] });
    const readCurrentProfile = vi.fn(async () => ({ status: 200, data: { accounts: [{
      ...listing.accounts[0], credentialRevision: storedRevision,
      expiresAt: expiredReplacement ? now - 1 : unknownExpiry ? null : expiresAt,
      ...(wrongReplacement ? { ref: { service, accountId: 'another-account' } } : {}),
    }] } }));
    const pool = expiredReplacement ? QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: { service, groupId: 'replacement' }, incarnation: 'replacement-1', displayName: 'Replacement',
      activeConnectedAccountId: account.accountId, generation: 1, runtimeStateRevision: 0,
      policy: { v: 2, autoSwitch: false, preTurnProbeMode: 'never' }, state: {}, createdAt: now, updatedAt: now,
      members: [{ v: 1, connectedAccountId: account.accountId, priority: 1, enabled: true, state: {}, createdAt: now, updatedAt: now }],
    }) : null;
    if (pool) groupActiveAccount = account;
    // Only the HTTP/storage boundary is replaced. Exercise opaque listings and
    // the existing refresh window; health, purpose and materialization stay real.
    let credentialReads = 0;
    const http = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const request = new URL(String(url));
      const path = request.pathname;
      if (path === '/v1/account/encryption/currentness') return readEncryptionCurrentness();
      if (renewedElsewhere && path === '/v4/connect/qualified/accounts') {
        expect(request.searchParams.has('accounts')).toBe(true);
        return readCurrentProfile();
      }
      expect(path).toBe('/v4/connect/qualified/credential');
      if (renewedElsewhere) coordinatorNow = admittedExpiry + 1;
      if (++credentialReads === 2 && renewedAtStatus) snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ...snapshot, credentialRevision: storedRevision });
      return { status: 200, data: snapshot };
    });
    const exchanges: string[] = [];
    const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.endsWith('/oauth/token')) throw new Error('Unexpected provider request');
      exchanges.push(url);
      return new Response(JSON.stringify({ access_token: 'refreshed-access', refresh_token: 'refreshed-refresh',
        id_token: 'fixture-id', expires_in: 3600, account: { uuid: 'fixture-account' },
        organization: { uuid: 'fixture-organization' } }), { status: 200 });
    });
    const writes = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v4/connect/qualified/credential/refresh-lease') {
        const request = QualifiedConnectedAccountRefreshLeaseV4Schema.parse(body);
        if (renewedAtLease) snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ...snapshot, credentialRevision: storedRevision });
        if (request.expectedCredentialRevision !== snapshot.credentialRevision) {
          return { status: 200, data: { acquired: false, leaseUntil: now,
            ownerId: request.ownerId, credentialRevision: snapshot.credentialRevision } };
        }
        return { status: 200, data: { acquired: true, leaseUntil: Date.now() + request.ttlMs,
          ownerId: request.ownerId, credentialRevision: snapshot.credentialRevision } };
      }
      expect(path).toBe('/v4/connect/qualified/credential');
      const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(body);
      expect(mutation.authenticationModeId).toBe(authenticationModeId);
      expect(mutation.expectedCredentialRevision).toBe(storedRevision);
      snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ...snapshot, content: mutation.content,
        metadata: mutation.metadata, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb' });
      return { status: 200, data: { success: true, credentialRevision: snapshot.credentialRevision, configurationRevision: null } };
    });
    const healthWrites = vi.spyOn(axios, 'patch').mockImplementation(async () => ({
      status: 200, data: { success: true, credentialRevision: snapshot.credentialRevision, configurationRevision: null },
    }));
    const api = { getAccountEncryptionMode: async () => 'e2ee' } as ApiClient;
    const coordinator = new ConnectedServiceRefreshCoordinator({ credentials, api,
      machineIdProvider: () => 'test-machine', activeServerDir: directory, baseDir: directory,
      refreshWindowMs: 300_000, refreshLeaseMs: 60_000, now: () => coordinatorNow,
      qualifiedConnectedAccountRuntime: { resolvePeerClass: () => 'advertised_v4',
        establishedRuntimeOwner: established, readCredential: readQualifiedConnectedAccountCredentialV4,
        acquireRefreshLease: acquireQualifiedConnectedAccountRefreshLeaseV4,
        mutateCredential: mutateQualifiedConnectedAccountCredentialV4,
        mutateCredentialHealth: mutateQualifiedConnectedAccountCredentialHealthV4 },
    });
    let result: Awaited<ReturnType<typeof resolveConnectedServiceAuthForSpawn>> = null;
    try {
      const admission = resolveConnectedServiceAuthForSpawn({ agentId,
        connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: {
          [serviceId]: pool
            ? { source: 'connected', selection: 'group', groupId: pool.ref.groupId }
            : { source: 'connected', selection: 'profile', profileId: account.accountId } } },
        materializationKey: account.accountId, activeServerDir: directory, baseDir: directory,
        processEnv: { HOME: directory }, credentials, api, connectedAccountsOwner: purposeOwner,
        qualifiedConnectedAccountApi: { listAccounts: async () => listing, readGroup: async () => pool },
        resolveQualifiedPurposeBindingSnapshot: bindings => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
          agentId, bindings, contributions: lease.registry.contributes, catalogEntry }),
        activateQualifiedPurposeBindings: binding => purposeOwner.activateSessionPurposeBindings({
          sessionId: account.accountId, purposes: binding.purposes, bindings: binding.bindings }),
        credentialRefreshService: coordinator, nowMs: () => coordinatorNow,
      });
      if (wrongReplacement) {
        await expect(admission).rejects.toMatchObject({ kind: 'transient_refresh_failed', profileId: account.accountId });
      } else if (rejected) {
        await expect(admission.catch(error => buildConnectedServiceCredentialSpawnErrorResult({ agentId, error })))
          .resolves.toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
            errorMessage: 'connected_service_credential_reconnect_required',
            errorDetail: { uxDiagnostic: { diagnostics: {
              reconnectCause: state === 'rejected' ? 'listed_needs_reauth' : 'stored_health_rejected',
            } } } });
      } else {
        result = await admission;
        expect(JSON.parse(result!.env.HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON!)[0].credentialRevision).toBe(snapshot.credentialRevision);
        if (renewedElsewhere) {
          if (agentId === 'codex') {
            const native = JSON.parse(await readFile(join(result!.env.CODEX_HOME!, 'auth.json'), 'utf8'));
            expect(native.tokens.access_token).toBe(expiredReplacement ? 'refreshed-access' : 'fixture-access');
          } else {
            const native = JSON.parse(await readFile(join(result!.env.CLAUDE_CONFIG_DIR!, '.credentials.json'), 'utf8'));
            expect(native.claudeAiOauth.accessToken).toBe('fixture-access');
          }
        }
        if (agentId === 'pi') {
          // Pi retains the selected Account for request-time headers; spawn does not copy its credentials.
          expect(result?.requestAuthPurposeBindings).toEqual([expect.objectContaining({
            target: { kind: 'account', account },
          })]);
          expect(result?.sessionConnectedAccounts).toBeUndefined();
          const declarations = resolveAgentSpawnPurposeDeclarations({ agentId, contributions: lease.registry.contributes, catalogEntry })!;
          const controller = new AbortController();
          const host = createStablePluginConnectedAccountsHost(purposeOwner);
          const connectedAccounts = host.bind({
            plugin: { id: 'happier.agent.pi', version: '1.0.0' },
            contribution: { id: 'pi', qualifiedId: 'happier.agent.pi/agents/pi' },
            occurrenceId: account.accountId, correlationId: account.accountId, surface: 'agent', session: { id: account.accountId },
            signal: controller.signal, isOccurrenceCurrent: () => !controller.signal.aborted,
          }, declarations.snapshot.authorizedPurposes.map(scope => ({
            purpose: scope.purpose.purpose, serviceRefs: scope.serviceRefs, operations: ['use'],
            materializationKinds: declarations.declarations.find(row => row.purpose === scope.purpose.purpose)?.materializationKinds,
          })));
          try {
            const request: AgentSessionOpenRequest = { kind: 'create', sessionId: account.accountId, cwd: directory,
              configuration: { mode: { value: null, updatedAtMs: 0 },
                model: { value: 'openai-codex/gpt-6-luna', updatedAtMs: 1, selectionSource: 'explicit' },
                permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {} },
            };
            const prepared = await preparePiQualifiedConnectedAccounts({ request,
              launchEnvironment: resolveNativeAgentLaunchEnvironment({ processEnv: {}, environmentVariables: result!.env }),
              context: { signal: controller.signal, services: { connectedAccounts } },
            });
            try {
              expect(JSON.parse(await readFile(join(prepared.launchEnvironment.values.PI_CODING_AGENT_DIR!, 'auth.json'), 'utf8'))).toEqual({});
            } finally { await prepared.dispose(); }
          } finally { controller.abort(); host.retire(); }
        } else {
          expect(result?.sessionConnectedAccounts).toEqual(expect.arrayContaining([expect.objectContaining({ account })]));
        }
        if (agentId === 'ohMyPi') {
          expect(result!.env.PI_CODING_AGENT_DIR).toEqual(expect.any(String));
          await expect(access(result!.env.PI_CODING_AGENT_DIR!)).resolves.toBeUndefined();
          // The native process boundary reproduces r1109c: unprepared qualified
          // credentials produce an empty chat catalog, despite successful install.
          const key = service.pluginId === 'happier.agent.codex'
            ? 'OPENAI_CODEX_OAUTH_TOKEN' : 'ANTHROPIC_OAUTH_TOKEN';
          const command = writeExecutableShimSync({ dir: directory, fileName: `omp-${service.localId}`,
            contents: `#!/bin/sh
if [ "$${key}" = 'fixture-access' ]; then
  printf '%s\n' '{"models":[{"provider":"fixture","id":"chat-model","kind":"chat"}]}'
else
  printf '%s\n' '{"models":[]}'
fi
` });
          const withProfile = service.pluginId === 'happier.agent.claude';
          const profileEnvironmentVariables: Record<string, string> = withProfile ? { FIXTURE_PROFILE_MARKER: 'selected-profile' } : {};
          const launchInput = {
            happyHomeDir: directory, pluginRuntimeRegistry: lease.registry, resolvedAgentId: agentId,
            options: { directory, ...(withProfile ? { profileId: 'fixture-claude-profile' } : {}),
              backendTarget: { kind: 'backend', backendId: agentId, sourceKind: 'built_in' } },
            profileEnvironmentVariables,
            daemonSpawnHooks: null,
            processEnv: { PATH: '', HOME: directory, HAPPIER_HOME_DIR: directory, HAPPIER_OHMYPI_PATH: command },
            connectedServiceAuth: result, logDebug() {}, logInfo() {}, logWarn() {},
          } satisfies Parameters<typeof resolveSpawnChildEnvironment>[0];
          const launch = await resolveSpawnChildEnvironment(launchInput);
          expect(launch, JSON.stringify(launch)).toMatchObject({ ok: true,
            agentCliLaunchSpec: { resolvedPath: command }, extraEnvForChild: { [key]: 'fixture-access' } });
          expect(JSON.stringify(launch)).not.toContain('fixture-refresh');
        }
      }
      expect(exchanges).toHaveLength(state === 'expired' || expiredReplacement ? 1 : 0);
      if (renewedElsewhere) expect(readCurrentProfile).toHaveBeenCalledOnce();
      if (renewedAtLease) expect(writes).toHaveBeenCalledOnce();
      if (state !== 'expired' && !expiredReplacement && !renewedAtLease) {
        expect(writes).not.toHaveBeenCalled();
        // Preparing a launch may publish what the credential can export; its health stays as stored.
        for (const [, body] of healthWrites.mock.calls) {
          expect(body).toMatchObject({ health: snapshot.health, exportProjection: expect.any(Object) });
        }
      }
    } finally {
      await result?.cleanupOnExit?.();
      await result?.materializationPurposeLease?.dispose();
      if (pool) groupActiveAccount = null;
      http.mockRestore(); writes.mockRestore(); healthWrites.mockRestore(); provider.mockRestore();
    }
  });
  it('starts with one consistent credential when the personal Pool moves after admission', async () => {
    const harness = await createBuiltInQualifiedNativeRefreshHarness({
      groupBinding: true,
      groupPolicy: ConnectedServiceAuthGroupPolicyV2Schema.parse({ autoSwitch: true, preTurnProbeMode: 'never' }),
    });
    const start = prepareDaemonConnectedServices({
      options: { directory: harness.happyHomeDir, connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'pool' },
      } } },
      normalizedExistingSessionId: '', requestedSessionId: 'fresh-pool-start',
      effectiveResume: '', catalogAgentId: 'codex', credentials: harness.credentials,
      api: harness.api, qualifiedConnectedAccountApi: harness.qualifiedApi,
      connectedServiceRefreshCoordinator: null,
      processEnv: { HOME: harness.happyHomeDir }, activeServerDir: harness.happyHomeDir,
      connectedServicesMaterializationBaseDir: join(harness.happyHomeDir, 'materialized'),
      pluginRuntimeRegistry: harness.registry, connectedAccountsOwner: harness.purposeRuntime.owner,
      activatePurposeBindings: (input) => {
        harness.switchGroupAccount('backup');
        return harness.purposeRuntime.activatePurposeBindings(input);
      },
    });
    try {
      const prepared = await start;
      expect((await harness.qualifiedApi.readGroup()).activeConnectedAccountId).toBe('backup');
      if (!prepared.ok) throw new Error(prepared.result.errorMessage);
      const auth = prepared.auth;
      expect(auth).toBeDefined();
      const selections = JSON.parse(auth!.env.HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON!);
      expect(selections).toEqual([expect.objectContaining({ kind: 'group', groupId: 'pool' })]);
      const selectedAccount = selections[0].activeProfileId;
      expect(selectedAccount).toBe('work');
      expect(auth!.qualifiedPurposeBindingSnapshot?.bindings).toEqual([
        expect.objectContaining({ target: { kind: 'group', service, groupId: 'pool' } }),
      ]);
      expect(auth!.sessionConnectedAccounts).toEqual([
        expect.objectContaining({ account: { service, accountId: selectedAccount } }),
      ]);
      const stored = await harness.readCredential({ ref: { service, accountId: selectedAccount } });
      expect(selections[0].credentialRevision).toBe(stored.credentialRevision);
      const nativeAuth = JSON.parse(await readFile(join(auth!.env.CODEX_HOME!, 'auth.json'), 'utf8'));
      expect(nativeAuth.tokens.account_id).toBe(selectedAccount);
    } finally {
      await Promise.allSettled([start]).then(async ([settled]) => {
        if (settled.status === 'fulfilled' && settled.value.ok) {
          await settled.value.auth?.cleanupOnExit?.();
          await settled.value.auth?.materializationPurposeLease?.dispose();
        }
      }).finally(() => harness.dispose());
    }
  });

  it.each([false, true])('uses group quota freshness and reads admitted credentials only at required boundaries (retryable member: %s)', async retryableMember => {
    const account = { service, accountId: retryableMember ? 'leeroy_bat' : 'launch-freshness-primary' };
    const backup = { service, accountId: retryableMember ? 'lb_batiplus' : 'launch-freshness-backup' };
    const members = retryableMember
      ? [account, backup, ...['leeroy', 'batiplus', 'ai3_bat', 'codex3'].map(accountId => ({ service, accountId }))]
      : [account, backup];
    const now = Date.now();
    const observedAtMs = now - 120_000;
    const group = QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: { service, groupId: retryableMember ? 'happier' : 'launch-freshness' }, incarnation: 'launch-freshness-1',
      displayName: 'Launch freshness', policy: { v: 2, autoSwitch: true, preTurnProbeMode: 'when_stale' },
      activeConnectedAccountId: account.accountId, generation: 1, runtimeStateRevision: 0,
      state: {}, createdAt: now, updatedAt: now,
      members: members.map((ref, index) => ({
        v: 1, connectedAccountId: ref.accountId, priority: index + 1, enabled: true,
        state: {}, createdAt: now, updatedAt: now,
      })),
    });
    const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({ service,
      accounts: members.map(ref => ({
        ref, authenticationModeId: 'oauth', status: ref.accountId === 'codex3' ? 'refresh_failed_retryable' : 'connected', kind: 'oauth', expiresAt: now + 3_600_000,
        revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true,
        configurationRevision: null, scopes: [],
      })),
    });
    const usage = createProviderAccountUsageStore();
    for (const ref of members) {
      const recordKey = { providerId: 'openai-codex', accountSubjectId: ref.accountId,
        subjectKind: 'subscription', quotaScope: 'account' } as const;
      usage.recordSnapshot(ProviderAccountUsageSnapshotV1Schema.parse({
        v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: recordKey.providerId,
        accountSubject: { kind: 'providerSubject', id: ref.accountId }, observedAtMs, fetchedAtMs: observedAtMs,
        staleAfterMs: 300_000, source: 'runtimeSignal', confidence: 'confirmed', state: 'loaded_data',
        meters: [{ meterId: 'weekly', label: 'Weekly', remainingPct: 80, utilizationPct: 20,
          used: 20, limit: 100, remaining: 80, usedPct: 20, resetsAt: null, resetAtMs: null,
          unit: 'credits', status: 'ok', limitScope: 'account', confidence: 'exact',
          details: { limitCategory: 'usage_limit' } }],
      }), { sources: [{ serviceId: 'happier.agent.codex/openai-codex', profileId: ref.accountId,
        bindingKind: 'group_member', groupId: group.ref.groupId, groupGeneration: group.generation }] });
    }
    const content = sealQualifiedConnectedAccountContentEnvelope({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'credential', accountMode: 'e2ee', material: credentials.encryption,
      payload: { v: 1, values: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh',
        idToken: 'fixture-id', providerAccountId: 'fixture-account', expiresAtMs: String(now + 3_600_000) } },
      randomBytes: length => new Uint8Array(length).fill(3),
    });
    const snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
      ref: account, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
      credentialRevision: revision, configurationRevision: null, content, metadata: { scopes: [] },
    });
    // Only Home HTTP is replaced; group freshness, usage projection, purpose
    // admission, envelope opening and plugin materialization remain real.
    const http = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v4/connect/qualified/credential') return { status: 200, data: snapshot };
      if (path === '/v4/connect/qualified/accounts') return { status: 200, data: accounts };
      throw new Error(`Unexpected HTTP read: ${path}`);
    });
    groupActiveAccount = account;
    const prepare = (probeFreshnessMs: number) => prepareDaemonConnectedServices({
      options: { directory, connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: group.ref.groupId },
      } } },
      normalizedExistingSessionId: '', requestedSessionId: `freshness-${probeFreshnessMs}`,
      effectiveResume: '', catalogAgentId: 'codex', credentials,
      api: { getAccountEncryptionMode: async () => 'e2ee' } as ApiClient,
      qualifiedConnectedAccountApi: {
        readGroup: async () => QualifiedConnectedAccountGroupV4Schema.parse({ ...group,
          policy: { ...group.policy, probeIfSnapshotOlderThanMs: probeFreshnessMs } }),
        listAccounts: async () => accounts,
      },
      providerAccountUsageStore: usage, connectedServiceRefreshCoordinator: null,
      processEnv: { HOME: directory }, activeServerDir: directory,
      connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
      pluginRuntimeRegistry: lease.registry, connectedAccountsOwner: purposeOwner,
      activatePurposeBindings: purposeOwner.activatePurposeBindings,
    });
    let fresh: Awaited<ReturnType<typeof prepare>> | undefined;
    let stale: Awaited<ReturnType<typeof prepare>> | undefined;
    let rotated: Awaited<ReturnType<typeof prepareDaemonConnectedServices>> | undefined;
    try {
      // The parsed group owns probe freshness. With no probe coordinator, an
      // observation stale under that policy cannot silently permit launch.
      fresh = await prepare(300_000);
      expect(fresh, fresh.ok ? 'fresh launch admitted' : fresh.result.errorMessage).toMatchObject({ ok: true });
      expect(fresh.ok ? JSON.parse(fresh.auth?.env.HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON ?? 'null') : null)
        .toEqual([expect.objectContaining({ kind: 'group', groupId: group.ref.groupId, activeProfileId: account.accountId })]);
      // One admitted credential snapshot per materialization (R6): no
      // after-callback re-read. The unused pool member needs no secret read.
      expect(http.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v4/connect/qualified/credential'))
        .toHaveLength(1);
      stale = await prepare(60_000);
      expect(stale).toMatchObject({ ok: false });
      const profiles = { ...accounts, accounts: accounts.accounts.map(profile => ({ ...profile,
        status: profile.ref.accountId === account.accountId ? 'needs_reauth' as const : 'connected' as const,
        kind: null, expiresAt: null,
      })) };
      let selectedGroup = QualifiedConnectedAccountGroupV4Schema.parse({ ...group,
        policy: { ...group.policy, preTurnProbeMode: 'never' } });
      const api = { getAccountEncryptionMode: async () => 'e2ee' } as ApiClient;
      const refresh = new ConnectedServiceRefreshCoordinator({ credentials, api,
        machineIdProvider: () => 'test-machine', activeServerDir: directory, baseDir: directory,
        refreshWindowMs: 300_000, refreshLeaseMs: 60_000, now: Date.now,
        qualifiedConnectedAccountRuntime: { resolvePeerClass: () => 'advertised_v4',
          establishedRuntimeOwner: established, readCredential: readQualifiedConnectedAccountCredentialV4,
          acquireRefreshLease: acquireQualifiedConnectedAccountRefreshLeaseV4,
          mutateCredential: mutateQualifiedConnectedAccountCredentialV4,
          mutateCredentialHealth: mutateQualifiedConnectedAccountCredentialHealthV4 },
      });
      http.mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v4/connect/qualified/credential') return { status: 200, data: { ...snapshot, ref: backup,
          health: { v: 1, status: 'connected', reconnectRequired: false } } };
        if (path === '/v4/connect/qualified/accounts') return { status: 200, data: profiles };
        throw new Error(`Unexpected HTTP read: ${path}`);
      });
      http.mockClear();
      const diagnostics = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
      const state = async () => ({ ...buildQualifiedConnectedAccountAuthGroupSwitchState({
        group: selectedGroup, profiles: profiles.accounts }), serviceId: service });
      try {
        freshAuthorityModeReads = 0;
        rotated = await prepareDaemonConnectedServices({
          options: { directory, connectedServices: { v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: group.ref.groupId },
          } } }, normalizedExistingSessionId: '', requestedSessionId: 'prepared-pool-member',
          effectiveResume: '', catalogAgentId: 'codex', credentials, api,
          qualifiedConnectedAccountApi: { readGroup: async () => selectedGroup, listAccounts: async () => profiles },
          connectedServiceRefreshCoordinator: refresh, processEnv: { HOME: directory }, activeServerDir: directory,
          connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
          pluginRuntimeRegistry: lease.registry, connectedAccountsOwner: purposeOwner,
          activatePurposeBindings: purposeOwner.activatePurposeBindings,
          createConnectedServiceLaunchAuthGroupCoordinator: async selection =>
            new ConnectedServiceAuthGroupSwitchCoordinator<QualifiedConnectedAccountServiceRef>({
              leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry<QualifiedConnectedAccountServiceRef>(),
              // HEAD's legacy constructor dependency; current group policy owns freshness.
              ...{ quotaFreshnessMs: 60_000 },
              nowMs: Date.now, loadState: state, applyGeneration: selection.applyGeneration,
              // In-memory group CAS is the storage boundary; selection and
              // candidate health use the real coordinator and established runtime.
              commitSwitch: async input => {
                selectedGroup = { ...selectedGroup, activeConnectedAccountId: input.toProfileId,
                  generation: selectedGroup.generation + 1 };
                groupActiveAccount = backup;
                return state();
              },
              prepareCandidateForSwitch: selection.prepareCandidateForSwitch ?? (async () => {
                const result = await refresh.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({ profile: profiles.accounts[1]! });
                return result.status === 'ready' ? { status: 'ready' } : { status: 'ineligible',
                  memberState: { credentialHealthStatus: 'needs_reauth' } };
              }),
            }),
        });
        expect(rotated, rotated.ok ? 'prepared pool member admitted' : rotated.result.errorMessage).toMatchObject({ ok: true });
        const reads = diagnostics.mock.calls.filter(([message, fields]) => message === '[CONNECTED ACCOUNT] Materialization phase'
          && fields && typeof fields === 'object' && 'phase' in fields && fields.phase === 'established_credential_read'
          && 'status' in fields && fields.status === 'started');
        // Selected member status and material acquisition; no publication re-read (R6).
        expect(reads).toHaveLength(2);
        // The refreshed replacement is sealed with the admitted mode; the Home's
        // fenced credential write refuses a stale mode (storage_mode_mismatch).
        expect(freshAuthorityModeReads).toBe(0);
      } finally { diagnostics.mockRestore(); }
    } finally {
      for (const prepared of [fresh, stale, rotated]) {
        if (prepared?.ok) await prepared.auth?.cleanupOnExit?.();
      }
      groupActiveAccount = null;
      http.mockRestore();
    }
  });

  it.each([
    { provider: 'anthropic' as const, service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, purpose: 'anthropic-model-request' },
    { provider: 'openai' as const, service, purpose: 'openai-codex-model-request' },
  ])('prepares OpenCode $provider OAuth startup from qualified authority without pre-seeded native auth', async ({ provider, service: selectedService, purpose }) => {
    const model = provider === 'openai' ? 'gpt-5.4-mini' : 'claude-haiku-4-5';
    const sessionId = `opencode-${provider}`;
    const expiresAt = Date.now() + 3_600_000;
    const account = { service: selectedService, accountId: sessionId };
    const sealCredential = (accessToken: string) => sealQualifiedConnectedAccountContentEnvelope({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'credential', accountMode: 'e2ee', material: credentials.encryption,
      payload: { v: 1, values: { accessToken, refreshToken: 'fixture-refresh', idToken: 'fixture-id', providerAccountId: 'fixture-account', expiresAtMs: String(expiresAt) } },
      randomBytes: (length) => new Uint8Array(length).fill(3),
    });
    let snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: account, authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: revision, configurationRevision: null, content: sealCredential('fixture-access'), metadata: { scopes: [] } });
    const purposeOwner = createDaemonConnectedAccountPurposeBindingRuntime({
      establishedRuntimeOwner: established, reloadController: pluginReloadController,
      resolveQualifiedConnectedAccountV4Support: () => 'advertised',
      store: { read: async () => ({ v: 1, bindings: [] }), update: async mutate => mutate({ v: 1, bindings: [] }), subscribe: () => ({ dispose() {} }) },
      qualifiedApi: {
        listAccountsForServices: (services, signal) => listQualifiedConnectedAccountsV4({ token: credentials.token, services, signal }),
        listAccounts: (service, signal) => listQualifiedConnectedAccountsV4({ token: credentials.token, service, signal }),
        listGroups: async () => { throw new Error('Unexpected group inventory'); },
        readGroup: async () => { throw new Error('Unexpected group read'); },
      },
    });
    let holdCredentialRead: (() => Promise<void>) | undefined;
    let refuseInventory = false;
    // Credential HTTP is the system boundary. Envelope opening, current plugin
    // invocation, binding ownership, public plugin assets and native launch remain real.
    const http = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v4/connect/qualified/credential') {
        await holdCredentialRead?.();
        return { status: 200, data: snapshot };
      }
      if (path === '/v4/connect/qualified/accounts') {
        if (refuseInventory) throw new axios.AxiosError('Private transport detail must never be logged', 'ERR_BAD_RESPONSE', undefined, undefined,
          { status: 403, statusText: 'Forbidden', headers: {}, config: { headers: new axios.AxiosHeaders() }, data: {} });
        return { status: 200, data: { service: selectedService, accounts: [{
        ref: account, authenticationModeId: 'oauth', status: 'connected', kind: 'oauth', expiresAt,
        revisionSemantics: 'revisioned', credentialRevision: snapshot.credentialRevision, configurationReady: true, configurationRevision: null, scopes: [],
      }] } };
      }
      throw new Error(`Unexpected HTTP read: ${path}`);
    });
    const declarations = resolveAgentSpawnPurposeDeclarations({ agentId: 'opencode', contributions: lease.registry.contributes })!;
    const declaration = declarations.snapshot;
    const scope = declaration.authorizedPurposes.find((candidate) => candidate.purpose.purpose === purpose)!;
    const active = purposeOwner.activateSessionPurposeBindings({ sessionId, purposes: declaration.purposes, bindings: [{ purpose: scope.purpose, target: { kind: 'account', account } }] });
    const controller = new AbortController();
    const connectedAccounts = createStablePluginConnectedAccountsHost(purposeOwner.owner).bind({
      plugin: { id: 'happier.agent.opencode', version: '1.0.0' },
      contribution: { id: 'opencode', qualifiedId: 'happier.agent.opencode/agents/opencode' },
      occurrenceId: sessionId, correlationId: sessionId, surface: 'agent', session: { id: sessionId },
      signal: controller.signal, isOccurrenceCurrent: () => !controller.signal.aborted,
    }, declaration.authorizedPurposes.map((authorized) => ({
      purpose: authorized.purpose.purpose, serviceRefs: authorized.serviceRefs, operations: ['use'],
      materializationKinds: declarations.declarations.find((candidate) => candidate.purpose === authorized.purpose.purpose)?.materializationKinds,
    })));
    const preparedAuth = await prepareDaemonConnectedServices({
      options: { directory, backendTarget: { kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
        connectedServices: { v: 2, bindingsByServiceId: {
        [`${selectedService.pluginId}/${selectedService.localId}`]: { source: 'connected', selection: 'profile', profileId: account.accountId },
      } } },
      normalizedExistingSessionId: '', requestedSessionId: sessionId, effectiveResume: '', catalogAgentId: 'opencode',
      credentials, api: { getAccountEncryptionMode: async () => 'e2ee' } as ApiClient,
      qualifiedConnectedAccountApi: { readGroup: async () => null, listAccounts: async () => QualifiedConnectedAccountListResponseV4Schema.parse({ service: selectedService, accounts: [{ ref: account,
        authenticationModeId: 'oauth', status: 'connected', kind: 'oauth', expiresAt: Date.now() + 3_600_000,
        revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true,
        configurationRevision: null, scopes: [] }] }) },
      connectedServiceRefreshCoordinator: null, processEnv: {},
      activeServerDir: directory, connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
      pluginRuntimeRegistry: lease.registry,
      connectedAccountsOwner: purposeOwner.owner, activatePurposeBindings: purposeOwner.activatePurposeBindings,
    });
    expect(preparedAuth.ok).toBe(true);
    if (!preparedAuth.ok) throw new Error(preparedAuth.result.errorMessage);
    const hostMaterialization = preparedAuth.auth;
    if (!hostMaterialization) throw new Error('Expected host request-auth materialization');
    const capabilityPath = hostMaterialization.env[CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV];
    expect(capabilityPath).toBeTruthy();
    // Only the native executable is replaced. Real Agent resolution, activated
    // auth inventory parsing and daemon child preparation must all run.
    const cli = writeExecutableShimSync({ dir: directory,
      fileName: process.platform === 'win32' ? 'opencode.cmd' : 'opencode',
      contents: process.platform === 'win32'
        ? '@echo off\r\nif "%1"=="--version" (echo 1.19.0 & exit /b 0)\r\necho 0 credentials\r\nexit /b 0\r\n'
        : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.19.0; exit 0; fi\necho "0 credentials"\n',
    });
    const launchResourceScope = createProviderLaunchResourceScope();
    const redactionLease = createProviderRedactionLease({ values: [] });
    const prepareChild = (auth: typeof preparedAuth.auth) => prepareDaemonSpawnChildEnvironment({
      options: { ...preparedAuth.options, ...(auth ? {} : { connectedServices: undefined }) },
      resolvedAgentId: 'opencode', pluginRuntimeRegistry: lease.registry,
      effectiveModelSelection: undefined, terminal: undefined, profileEnvironmentVariables: {}, daemonSpawnHooks: null,
      processEnv: { PATH: '', HOME: directory, USERPROFILE: directory, HAPPIER_OPENCODE_PATH: cli,
        HAPPIER_JS_RUNTIME_PATH: process.execPath }, connectedServiceAuth: auth,
      connectedServiceMaterializationIdentity: preparedAuth.materializationIdentity,
      providerBindingAttempt: null, providerAgentTargetKey: null,
      providerDiagnosticRedactionLease: redactionLease, launchResourceScope,
    });
    let prepared: PreparedOpenCodeQualifiedConnectedAccounts<AgentSessionOpenRequest> | undefined;
    try {
      // OpenCode can start without a native login or selected Connected Account.
      // The unbound child must start without a request-auth capability.
      const unboundChild = await prepareChild(null);
      if (!unboundChild.ok) throw new Error(unboundChild.result.errorCode);
      expect(unboundChild.extraEnvForChild[CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV]).toBeUndefined();
      const child = await prepareChild(hostMaterialization);
      expect(child, child.ok ? 'Admitted bound launch' : child.result.errorCode).toMatchObject({ ok: true });
      if (!child.ok) throw new Error(child.result.errorCode);
      const scoped = resolveExplicitSpawnScopedEnvironmentFromProcessEnv(child.extraEnvForChild);
      const request: AgentSessionOpenRequest = {
        kind: 'create', sessionId, cwd: directory,
        configuration: { mode: { value: null, updatedAtMs: 0 },
          model: { value: `${provider}/${model}`, updatedAtMs: 1, selectionSource: 'explicit' },
          permissionIntent: { value: null, updatedAtMs: 0 }, options: {} },
        // The daemon marks host materialization as explicit child environment;
        // runner dispatch forwards exactly that scope to the shared launch owner.
        launchEnvironment: resolveNativeAgentLaunchEnvironment({ processEnv: child.extraEnvForChild, environmentVariables: scoped?.env }),
      };
      // The preparation leaf needs only this real scoped service; unrelated host services are unavailable.
      const context = { signal: controller.signal, services: { connectedAccounts } } as unknown as AgentRuntimeContext;
      // Prove the exact selected credential is available through the real established plugin owner.
      expect(await established.readCredentialRevision({ account })).toBe(revision);
      prepared = await prepareOpenCodeQualifiedConnectedAccounts(request, context);
      // Reconnect this selected service through the daemon's scoped invalidation
      // contract. A global source invalidation also retires unversioned native reads.
      for (const invalidate of purposeInvalidations) invalidate();
      purposeOwner.invalidate({ services: [selectedService] });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(prepared.isInvalidated()).toBe(false);
      const readRequestAuth = () => connectedAccounts.materialize(purpose, {
        kind: 'httpHeaders',
        origin: provider === 'anthropic' ? 'https://api.anthropic.com' : 'https://chatgpt.com',
        headerNames: provider === 'anthropic' ? ['authorization'] : ['authorization', 'chatgpt-account-id'],
      }, { expectedAccount: account });
      const requestAuth = await readRequestAuth();
      expect(requestAuth.kind).toBe('httpHeaders');
      if (requestAuth.kind !== 'httpHeaders') throw new Error('Expected request-scoped credential headers');
      expect(new Headers(requestAuth.headers).get('authorization')).toBe('Bearer fixture-access');
      const spec = buildOpenCodeManagedServerSpawnSpec({ id: sessionId, dialect: 'v1', systemToolId: 'opencode-cli', env: prepared.request.launchEnvironment?.values });
      if (spec.mode.kind !== 'spawn') throw new Error('Expected native OpenCode process');
      const env = spec.mode.launch.env!;
      expect(JSON.parse(env.OPENCODE_AUTH_CONTENT!)).toEqual({ [provider]: { type: 'api', key: buildOpenCodeRequestAuthMarker(provider) } });
      expect(env.HAPPIER_CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH).toBe(capabilityPath);
      expect(env.OPENAI_API_KEY).toBe('');
      expect(env.ANTHROPIC_API_KEY).toBe('');
      expect(JSON.stringify(env)).not.toContain('fixture-access');
      expect(JSON.stringify(env)).not.toContain('fixture-refresh');
      const configHome = env.XDG_CONFIG_HOME!;
      const pluginPath = resolveOpenCodeRequestAuthPluginPath(configHome, provider);
      await access(pluginPath);
      expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!).plugins).toContain(resolveOpenCodeRequestAuthV2PluginDir(configHome, provider));
      const pluginSource = await readFile(pluginPath, 'utf8');
      expect(pluginSource).not.toContain('fixture-access');
      expect(pluginSource).not.toContain('fixture-refresh');
      // Consume the actual host-issued capability from the generated native
      // leaf. HTTP and the clock are boundaries; selection, authorization,
      // materialization and the SDK transport beneath them remain real.
      const registry = createConnectedAccountRequestAuthSubjectRegistry();
      // Legacy same-Account launches activate their lease before requester
      // custody is recovered. Recovery creates another real purpose owner;
      // it cannot reconstruct the issuer's process-local lease from its id.
      const recoveredPurposes = createDaemonConnectedAccountPurposeBindingRuntime({
        establishedRuntimeOwner: established, reloadController: pluginReloadController,
        resolveQualifiedConnectedAccountV4Support: () => 'advertised',
        store: { read: async () => ({ v: 1, bindings: [] }), update: async mutate => mutate({ v: 1, bindings: [] }), subscribe: () => ({ dispose() {} }) },
        qualifiedApi: { listAccountsForServices: (services, signal) => listQualifiedConnectedAccountsV4({ token: credentials.token, services, signal }),
          listAccounts: (service, signal) => listQualifiedConnectedAccountsV4({ token: credentials.token, service, signal }),
          listGroups: async () => ({ groups: [] }), readGroup: async () => null },
      });
      let requesterCurrent = true;
      const recoveredContext = { bootstrap: { serverHttpBaseUrl: 'http://localhost:3005' },
        isCurrent: async () => requesterCurrent,
        resolveCurrentRequestAuthBinding: recoveredPurposes.resolveCurrentRequestAuthBinding,
        materializeRequestAuthBearer: recoveredPurposes.materializeRequestAuthBearer };
      const callbacks = createDaemonQualifiedRequestAuthCallbacks({
        withSessionAccountContext: async (_sessionId, operation) => await operation(recoveredContext),
        assertSessionAccountCurrent: async () => { if (!requesterCurrent) throw new Error('requester_session_not_current'); },
      });
      const requestAuthService = createConnectedAccountRequestAuthService({
        ...callbacks,
        refreshAfterAuthFailure: async () => ({ status: 'current_unchanged' }),
        reportQuotaFailure: async () => ({ status: 'current_unchanged' }),
      });
      const app = createDaemonControlApp({
        getChildren: () => [], machineId: 'machine',
        stopSession: async () => ({ status: 'not_found' }),
        spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
        requestShutdown() {}, onHappySessionWebhook() {}, controlToken: 'fixture-control',
        connectedAccountRequestAuth: { authenticate: registry.authenticate, ...requestAuthService },
      });
      const originalFetch = globalThis.fetch;
      const originalCapabilityPath = process.env[CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV];
      let releaseRead!: () => void;
      let readStarted!: () => void;
      const held = new Promise<void>(resolve => { releaseRead = resolve; });
      const started = new Promise<void>(resolve => { readStarted = resolve; });
      const requests: Array<{ authorization: string | null; accountId: string | null; model: string }> = [];
      let descriptor: Awaited<ReturnType<typeof registry.activate>> | undefined;
      let restoreTimeout: (() => void) | undefined;
      try {
        await app.listen({ host: '127.0.0.1', port: 0 });
        const address = app.server.address();
        if (!address || typeof address === 'string') throw new Error('Expected request-auth TCP address');
        const subject = scopeConnectedAccountSessionPurposeBindingLease({
          lease: active, subjectId: active.subjectId, parentSessionId: sessionId,
          uses: hostMaterialization.qualifiedPurposeBindingSnapshot?.requestAuthUses ?? [], registerRedaction() {},
        });
        if (!preparedAuth.materializationIdentity) throw new Error('Expected materialization identity');
        descriptor = await registry.activate({ subject,
          materializedRootDir: dirname(dirname(capabilityPath!)),
          materializationId: preparedAuth.materializationIdentity.id, httpPort: address.port });
        expect(descriptor.path).toBe(capabilityPath);
        process.env[CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV] = env[CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV];
        globalThis.fetch = async (input, init) => {
          if (String(input).startsWith(`http://127.0.0.1:${address.port}/`)) return await loopbackFetch(input, init);
          const headers = new Headers(init?.headers);
          requests.push({ authorization: headers.get('authorization'), accountId: headers.get('chatgpt-account-id'), model: JSON.parse(String(init?.body)).model });
          return new Response('READY', { status: 200 });
        };
        const nativePlugin = await import(pathToFileURL(pluginPath).href);
        const hooks = await nativePlugin.default();
        const loader = await hooks.auth.loader(async () => JSON.parse(env.OPENCODE_AUTH_CONTENT!)[provider]);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        // The native AbortSignal clock is a separate OS boundary from Vitest's
        // timer clock, so drive both with the same controlled timer here.
        const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
          const clock = new AbortController();
          setTimeout(() => clock.abort(new DOMException('Timed out', 'TimeoutError')), ms);
          return clock.signal;
        });
        restoreTimeout = () => timeout.mockRestore();
        holdCredentialRead = async () => { readStarted(); await held; };
        const pending = loader.fetch(provider === 'openai'
          ? 'https://chatgpt.com/backend-api/responses'
          : 'https://api.anthropic.com/v1/messages', {
            method: 'POST', signal: controller.signal, body: JSON.stringify({ model }),
          }).then((response: Response) => ({ status: response.status }), (error: unknown) => ({ error }));
        expect(await Promise.race([started.then(() => 'reading'), pending])).toBe('reading');
        // This is beyond both former hidden cutoffs, not a new product budget.
        await vi.advanceTimersByTimeAsync(31_000);
        holdCredentialRead = undefined;
        releaseRead();
        expect(await pending).toEqual({ status: 200 });
        expect(requests).toEqual([{ authorization: 'Bearer fixture-access', accountId: provider === 'openai' ? 'fixture-account' : null, model }]);
        timeout.mockRestore();
        vi.useRealTimers();
        const nativeExecutable = process.env.HAPPIER_TEST_OPENCODE_EXECUTABLE;
        if (nativeExecutable) {
          globalThis.fetch = originalFetch;
          await assertOpenCodeManagedPrompt({ executable: nativeExecutable, directory: join(directory, provider),
            configHome, spec, provider, model });
          // The next negative still consumes the generated leaf in this process.
          globalThis.fetch = async (input, init) => {
            if (String(input).startsWith(`http://127.0.0.1:${address.port}/`)) return await loopbackFetch(input, init);
            throw new Error('A refused capability reached vendor IO');
          };
        }
        const diagnostic = vi.spyOn(logger, 'debug');
        refuseInventory = true;
        await expect(requestAuthService.lookupRequestAuth({ subject, purpose: scope.purpose })).rejects.toMatchObject({
          code: 'request_auth_binding_unavailable', diagnostic: { causeCode: 'binding_http_refused', httpStatus: 403 },
        });
        expect(diagnostic).toHaveBeenCalledWith('[CONNECTED ACCOUNT] Request-auth lookup refused', {
          phase: 'binding_before', errorCode: 'request_auth_binding_unavailable', causeCode: 'binding_http_refused', httpStatus: 403, sessionId,
        });
        expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('Private transport detail');
        refuseInventory = false;
        await expect(active.requestAuth.resolveCurrentBinding({ binding: {
          purpose: scope.purpose, target: { kind: 'account', account: { ...account, accountId: 'another-account' } },
        }, signal: controller.signal })).resolves.toBeNull();
        // Account revocation still fences a cached bearer from the launch owner.
        requesterCurrent = false;
        await expect(requestAuthService.lookupRequestAuth({ subject, purpose: scope.purpose })).rejects.toMatchObject({
          code: 'request_auth_binding_unavailable', diagnostic: { causeCode: 'requester_session_not_current' },
        });
        await expect(loader.fetch(provider === 'openai'
          ? 'https://chatgpt.com/backend-api/responses' : 'https://api.anthropic.com/v1/messages',
        { method: 'POST', body: JSON.stringify({ model }) })).rejects.toMatchObject({ code: 'request_auth_unavailable' });
        requesterCurrent = true;
        // Missing issuer wiring must refuse rather than reselect from a
        // reconstructed requester runtime's same-looking subject id.
        await registry.retire(descriptor);
        descriptor = await registry.activate({ subject: { ...subject, bindingAuthority: undefined },
          materializedRootDir: dirname(dirname(capabilityPath!)),
          materializationId: preparedAuth.materializationIdentity.id, httpPort: address.port });
        await expect(loader.fetch(provider === 'openai'
          ? 'https://chatgpt.com/backend-api/responses' : 'https://api.anthropic.com/v1/messages',
        { method: 'POST', body: JSON.stringify({ model }) })).rejects.toMatchObject({ code: 'request_auth_unavailable' });
        expect(diagnostic).toHaveBeenCalledWith('[CONNECTED ACCOUNT] Request-auth lookup refused', {
          phase: 'binding_before', errorCode: 'request_auth_binding_unavailable', causeCode: 'binding_resolver_unavailable', sessionId,
        });
        // A capability issued for another purpose cannot borrow this binding.
        await registry.retire(descriptor);
        descriptor = await registry.activate({ subject: { ...subject,
          resolvePurposeUse: () => null, listPurposeUses: () => [] },
          materializedRootDir: dirname(dirname(capabilityPath!)),
          materializationId: preparedAuth.materializationIdentity.id, httpPort: address.port });
        await expect(loader.fetch(provider === 'openai'
          ? 'https://chatgpt.com/backend-api/responses' : 'https://api.anthropic.com/v1/messages',
        { method: 'POST', body: JSON.stringify({ model }) })).rejects.toMatchObject({ code: 'request_auth_purpose_forbidden' });
        expect(diagnostic).toHaveBeenCalledWith('[CONNECTED ACCOUNT] Request-auth lookup refused', {
          phase: 'binding_before', errorCode: 'request_auth_purpose_forbidden', sessionId,
        });
        diagnostic.mockRestore();
        expect(requests).toHaveLength(1);
      } finally {
        holdCredentialRead = undefined;
        releaseRead();
        restoreTimeout?.();
        vi.useRealTimers();
        globalThis.fetch = originalFetch;
        if (originalCapabilityPath === undefined) delete process.env[CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV];
        else process.env[CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV] = originalCapabilityPath;
        if (descriptor) await registry.retire(descriptor);
        await app.close();
      }
      // Renewal keeps the admitted account and the next request uses its new credential.
      snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ...snapshot, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', content: sealCredential('renewed-access'),
      });
      for (const invalidate of purposeInvalidations) invalidate();
      purposeOwner.invalidate({ services: [selectedService] });
      const renewedAuth = await readRequestAuth();
      if (renewedAuth.kind !== 'httpHeaders') throw new Error('Expected renewed request-scoped credential headers');
      expect(new Headers(renewedAuth.headers).get('authorization')).toBe('Bearer renewed-access');
      expect(prepared.isInvalidated()).toBe(false);
      await prepared.dispose();
      await expect(access(configHome)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(prepareOpenCodeQualifiedConnectedAccounts({
        ...request,
        launchEnvironment: resolveNativeAgentLaunchEnvironment({
          processEnv: hostMaterialization.env,
          environmentVariables: Object.fromEntries(Object.entries(scoped?.env ?? {})
            .filter(([key]) => key !== CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV)),
        }),
      }, context)).rejects.toThrow(/requires the host child capability/u);
    } finally {
      await prepared?.dispose();
      await launchResourceScope.release();
      redactionLease.close();
      await hostMaterialization.cleanupOnExit?.();
      await hostMaterialization.materializationPurposeLease?.dispose();
      controller.abort();
      active.dispose();
      http.mockRestore();
    }
  });
  it('does not write scalar health when materialization has no qualified snapshot basis', async () => {
    const scalarWrite = vi.fn(async () => undefined);
    // Retained caller shape must not regain scalar mutation authority.
    const input = {
      api: { updateConnectedServiceCredentialHealth: scalarWrite },
      binding: { serviceId: 'openai-codex', profileId: 'unproven' }, now: 10,
      diagnostic: { code: 'disk_failure', providerId: 'codex', serviceId: 'happier.agent.codex/openai-codex', severity: 'blocking' as const, reason: 'disk_failure' },
    } as const;
    await persistConnectedServiceCredentialHealthForMaterializationFailure(input);
    expect(scalarWrite).not.toHaveBeenCalled();
  });
  it.each([false, true])('persists qualified materialization failure health with payload-free attribution (known health=%s)', async knownHealth => {
    const account = { service, accountId: 'device-health' };
    let patch: unknown;
    const diagnostic = vi.spyOn(logger, 'debug');
    const http = vi.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe('/v4/connect/qualified/credential/health');
      patch = body;
      return { status: 200, data: { success: true, credentialRevision: revision, configurationRevision: null } };
    });
    await persistConnectedServiceCredentialHealthForMaterializationFailure({
      binding: { serviceId: 'openai-codex', profileId: account.accountId },
      qualifiedCredential: { token: credentials.token, ref: account, expectedCredentialRevision: revision, expectedConfigurationRevision: null,
        ...(knownHealth ? { previousHealth: { v: 1 as const, status: 'refresh_failed_retryable' as const,
          reconnectRequired: false, lastRefreshAttemptAt: 1, lastRefreshFailureAt: 1,
          lastRefreshFailureKind: 'unknown' as const, providerErrorCode: 'disk_failure' } }
          : { previousStatus: 'connected' as const }) },
      diagnostic: { code: 'disk_failure', providerId: 'codex', serviceId: 'happier.agent.codex/openai-codex', severity: 'blocking', reason: 'disk_failure' },
      now: 10,
    });
    expect(patch).toMatchObject({ ref: account, expectedCredentialRevision: revision, health: { status: 'refresh_failed_retryable', reconnectRequired: false } });
    expect(diagnostic.mock.calls.filter(([event]) => event === '[ConnectedServiceRefreshCoordinator] credential health write'))
      .toEqual([['[ConnectedServiceRefreshCoordinator] credential health write', {
        path: 'materialization-failure', serviceKind: service.localId,
        account, credentialRevision: revision, configurationRevision: null,
        beforeStatus: knownHealth ? 'refresh_failed_retryable' : 'connected',
        afterStatus: 'refresh_failed_retryable', substantiveChanged: knownHealth ? false : null,
      }]]);
    diagnostic.mockRestore();
    http.mockRestore();
  });
  it.each([
    { category: 'provider_401', providerStatus: 401 },
    { category: 'provider_403', providerStatus: 403 },
  ] as const)('keeps qualified $category materialization health retryable without notifying reauth', async ({ category, providerStatus }) => {
    const account = { service, accountId: 'device-health' };
    const onReauthRequired = vi.fn(async () => undefined);
    const http = vi.spyOn(axios, 'patch').mockImplementation(async () => ({
      status: 200, data: { success: true, credentialRevision: revision, configurationRevision: null },
    }));
    try {
      await persistConnectedServiceCredentialHealthForMaterializationFailure({
        binding: { serviceId: 'openai-codex', profileId: account.accountId },
        qualifiedCredential: { token: credentials.token, ref: account, expectedCredentialRevision: revision,
          expectedConfigurationRevision: null, previousStatus: 'connected' },
        diagnostic: { code: 'provider_auth_rejected', severity: 'blocking',
          credentialRefreshFailure: { category, providerStatus } },
        now: 10, onReauthRequired,
      });
      expect(http.mock.calls[0]?.[1]).toMatchObject({ ref: account, health: {
        status: 'refresh_failed_retryable', reconnectRequired: false,
        lastRefreshFailureKind: category, providerHttpStatus: providerStatus,
      } });
      expect(onReauthRequired).not.toHaveBeenCalled();
    } finally { http.mockRestore(); }
  });
  it.each(['invalid_grant', 'missing_refresh_token'] as const)('notifies once when qualified %s materialization failure enters reauth health', async category => {
    const account = { service, accountId: 'device-health' };
    const onReauthRequired = vi.fn(async () => undefined);
    const http = vi.spyOn(axios, 'patch').mockImplementation(async () => ({
      status: 200, data: { success: true, credentialRevision: revision, configurationRevision: null },
    }));
    try {
      const input = {
        binding: { serviceId: 'openai-codex', profileId: account.accountId },
        qualifiedCredential: { token: credentials.token, ref: account, expectedCredentialRevision: revision,
          expectedConfigurationRevision: null, previousStatus: 'connected' },
        diagnostic: { code: 'provider_auth_rejected', severity: 'blocking',
          credentialRefreshFailure: { category } },
        now: 10, onReauthRequired,
      } as const;
      await persistConnectedServiceCredentialHealthForMaterializationFailure(input);
      expect(http.mock.calls[0]?.[1]).toMatchObject({ ref: account, health: {
        status: 'needs_reauth', reconnectRequired: true, lastRefreshFailureKind: category,
      } });
      expect(onReauthRequired).toHaveBeenCalledExactlyOnceWith({ account, credentialRevision: revision });
      await persistConnectedServiceCredentialHealthForMaterializationFailure({ ...input,
        qualifiedCredential: { ...input.qualifiedCredential, previousStatus: 'needs_reauth' } });
      expect(onReauthRequired).toHaveBeenCalledTimes(1);
    } finally { http.mockRestore(); }
  });
  it.each([
    { authenticationModeId: 'device', refresh: false, groupRecovery: false, cachedFeatures: true },
    { authenticationModeId: 'device', refresh: false, groupRecovery: false, cachedFeatures: false },
    { authenticationModeId: 'oauth', refresh: false, groupRecovery: false, cachedFeatures: true },
    { authenticationModeId: 'device', refresh: true, groupRecovery: false, cachedFeatures: true },
    { authenticationModeId: 'device', refresh: true, groupRecovery: true, cachedFeatures: true },
  ])('materializes V4 $authenticationModeId with refresh=$refresh groupRecovery=$groupRecovery cachedFeatures=$cachedFeatures without a legacy credential read', async ({ authenticationModeId, refresh, groupRecovery, cachedFeatures }) => {
    providerRejectsRefresh = groupRecovery;
    const account = { service, accountId: `${authenticationModeId}-${refresh}-${groupRecovery}-${cachedFeatures}` };
    const backup = { service, accountId: `${account.accountId}-backup` };
    groupActiveAccount = groupRecovery ? account : null;
    const content = sealQualifiedConnectedAccountContentEnvelope({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'credential', accountMode: 'e2ee', material: credentials.encryption,
      payload: { v: 1, values: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', idToken: 'fixture-id', providerAccountId: 'fixture-account', expiresAtMs: String(Date.now() + 3_600_000) } },
      randomBytes: (length) => new Uint8Array(length).fill(3),
    });
    let currentRevision = revision;
    let expiresAt = Date.now() + (refresh ? 120_000 : 3_600_000);
    let snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: account, authenticationModeId, revisionSemantics: 'revisioned', credentialRevision: revision, configurationRevision: null, content, metadata: { scopes: [] } });
    let primaryNeedsReauth = false;
    let activeAccountId = account.accountId;
    let group = QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: { service, groupId: 'recovery' }, incarnation: 'recovery-1', displayName: 'Recovery',
      policy: { v: 2, autoSwitch: true }, activeConnectedAccountId: activeAccountId,
      generation: 1, runtimeStateRevision: 0, state: {}, createdAt: 1, updatedAt: 1,
      members: [account, backup].map((ref, index) => ({ v: 1, connectedAccountId: ref.accountId, priority: index + 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1 })),
    });
    const listAccounts = async () => QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [
      { ref: account, authenticationModeId, status: primaryNeedsReauth ? 'needs_reauth' : 'connected', kind: 'oauth', expiresAt, revisionSemantics: 'revisioned', credentialRevision: currentRevision, configurationReady: true, configurationRevision: null, scopes: [] },
      ...(groupRecovery ? [{ ref: backup, authenticationModeId, status: 'connected', kind: 'oauth', expiresAt: Date.now() + 3_600_000, revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true, configurationRevision: null, scopes: [] }] : []),
    ] });
    const loadState = async () => ({
      ...buildQualifiedConnectedAccountAuthGroupSwitchState({ group, profiles: (await listAccounts()).accounts }),
      serviceId: 'happier.agent.codex/openai-codex',
    });
    const switchCoordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry<string>(),
      nowMs: Date.now, loadState,
      // This is the persistent group CAS boundary, not a mocked selector.
      commitSwitch: async (input) => {
        expect(input.expectedGeneration).toBe(group.generation);
        activeAccountId = input.toProfileId;
        groupActiveAccount = activeAccountId === backup.accountId ? backup : account;
        group = { ...group, activeConnectedAccountId: activeAccountId, generation: group.generation + 1 };
        return loadState();
      },
      applyGeneration: async () => ({ ok: true }),
    });
    // HTTP is the genuine system boundary. Persistence, envelope opening, plugin
    // invocation, purpose authority, and launch-file materialization remain real.
    const http = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return readEncryptionCurrentness();
      if (path === '/v4/connect/qualified/credential') return { status: 200, data: activeAccountId === backup.accountId ? { ...snapshot, ref: backup } : snapshot };
      throw new Error(`Unexpected HTTP read: ${path}`);
    });
    const healthPatches: unknown[] = [];
    const healthWrites = vi.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe('/v4/connect/qualified/credential/health');
      healthPatches.push(body);
      // The boundary persists the settled health: only a reconnect-required patch makes the profile need re-auth.
      primaryNeedsReauth = (body as { health?: { status?: string } }).health?.status === 'needs_reauth';
      return { status: 200, data: { success: true, credentialRevision: currentRevision, configurationRevision: null } };
    });
    const writes = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v4/connect/qualified/credential/refresh-lease') {
        const request = QualifiedConnectedAccountRefreshLeaseV4Schema.parse(body);
        expect(request.expectedCredentialRevision).toBe(currentRevision);
        return { status: 200, data: { acquired: true, leaseUntil: Date.now() + request.ttlMs, ownerId: request.ownerId, credentialRevision: currentRevision } };
      }
      if (path === '/v4/connect/qualified/credential') {
        const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(body);
        expect(mutation.ref).toEqual(account);
        expect(mutation.authenticationModeId).toBe(authenticationModeId);
        expect(mutation.expectedCredentialRevision).toBe(currentRevision);
        currentRevision = currentRevision === revision ? 'csr_aaaaaaaaaaaaaaaaaaaaaa' : 'csr_bbbbbbbbbbbbbbbbbbbbbb';
        expiresAt = Date.now() + 3_600_000;
        snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ...snapshot, content: mutation.content, metadata: mutation.metadata, credentialRevision: currentRevision });
        return { status: 200, data: { success: true, credentialRevision: currentRevision, configurationRevision: null } };
      }
      throw new Error(`Unexpected HTTP write: ${path}`);
    });
    const forbiddenLegacyRead = vi.fn(async () => { throw new Error('V2 unsupported credential format'); });
    const refreshCoordinator = new ConnectedServiceRefreshCoordinator({
      credentials, api: { getAccountEncryptionMode: async () => 'e2ee' } as ApiClient, machineIdProvider: () => 'test-machine',
      activeServerDir: directory, baseDir: directory, refreshWindowMs: 300_000,
      refreshLeaseMs: 60_000, now: Date.now,
      resolveQualifiedPurposeBindingSnapshot: async ({ agentId, connectedServicesBindingsRaw }) => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
        agentId, bindings: ConnectedServiceBindingsV2IngressSchema.parse(connectedServicesBindingsRaw), contributions: lease.registry.contributes,
      }),
      qualifiedConnectedAccountRuntime: {
        resolvePeerClass: () => 'advertised_v4', establishedRuntimeOwner: established,
        readCredential: readQualifiedConnectedAccountCredentialV4,
        acquireRefreshLease: acquireQualifiedConnectedAccountRefreshLeaseV4,
        mutateCredential: mutateQualifiedConnectedAccountCredentialV4,
        mutateCredentialHealth: mutateQualifiedConnectedAccountCredentialHealthV4,
      },
    });
    const result = await resolveConnectedServiceAuthForSpawn({
      agentId: 'codex', connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': groupRecovery
        ? { source: 'connected', selection: 'group', groupId: group.ref.groupId, profileId: account.accountId }
        : { source: 'connected', selection: 'profile', profileId: account.accountId } } },
      materializationKey: account.accountId, activeServerDir: directory, baseDir: directory,
      processEnv: { HOME: directory }, credentials,
      api: { getServerFeaturesSnapshot: async () => cachedFeatures ? ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: { connectedServices: { enabled: true } }, capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 } } } }) }) : undefined, getConnectedServiceCredentialSealed: forbiddenLegacyRead, getConnectedServiceCredentialPlain: forbiddenLegacyRead, getAccountEncryptionMode: async () => 'e2ee' } as unknown as ApiClient,
      qualifiedConnectedAccountApi: { listAccounts, readGroup: async () => groupRecovery ? group : null },
      ...(groupRecovery ? { authGroupSwitchCoordinator: switchCoordinator } : {}),
      resolveQualifiedPurposeBindingSnapshot: (bindings) => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({ agentId: 'codex', bindings, contributions: lease.registry.contributes }),
      activateQualifiedPurposeBindings: (snapshot) => purposeOwner.activateSessionPurposeBindings({ sessionId: `qualified-${account.accountId}`, purposes: snapshot.purposes, bindings: snapshot.bindings }),
      credentialRefreshService: refreshCoordinator,
    }).catch(error => {
      if (refresh && !groupRecovery) {
        expect(healthPatches).not.toContainEqual(expect.objectContaining({
          health: expect.objectContaining({ reconnectRequired: true }),
        }));
      }
      throw error;
    });
    expect(result).not.toBeNull();
    expect(result!.targetMaterializedRoot).toBe(result!.env.CODEX_HOME);
    const auth = JSON.parse(await readFile(join(result!.targetMaterializedRoot!, 'auth.json'), 'utf8'));
    expect(auth.tokens.access_token).toBe(refresh && !groupRecovery ? 'refreshed-access' : 'fixture-access');
    const selections = JSON.parse(result!.env.HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON!);
    expect(selections[0].credentialRevision).toBe(currentRevision);
    if (refresh && !groupRecovery) {
      const bridge = refreshCoordinator.refreshOpenAiCodexChatGptTokensForBridge({
        refreshAttemptId: `health-${account.accountId}`, selection: { kind: 'profile', serviceId: 'openai-codex', profileId: account.accountId },
        expectedCredentialRevision: currentRevision, chatgptPlanType: null, forceRefresh: true,
      });
      await bridge;
      expect(healthPatches).toContainEqual(expect.objectContaining({
        ref: account, expectedCredentialRevision: currentRevision,
        expectedConfigurationRevision: null,
        health: expect.objectContaining({ status: 'connected', reconnectRequired: false }),
      }));
    }
    if (groupRecovery) {
      expect(selections[0].activeProfileId).toBe(backup.accountId);
      expect(group.generation).toBe(2);
    }
    expect(forbiddenLegacyRead).not.toHaveBeenCalled();
    await result?.cleanupOnExit?.();
    http.mockRestore();
    writes.mockRestore();
    healthWrites.mockRestore();
    vi.restoreAllMocks();
    providerRejectsRefresh = false;
    groupActiveAccount = null;
  });

  it('materializes retained released 0.2 credential data through the qualified reader', async () => {
    const record = buildConnectedServiceCredentialRecord({ now: 10, serviceId: 'openai-codex', profileId: 'legacy', kind: 'oauth', expiresAt: null, oauth: { accessToken: 'legacy-access', refreshToken: 'legacy-refresh', idToken: 'legacy-id', scope: null, tokenType: null, providerAccountId: 'legacy-account', providerEmail: null } });
    const ciphertext = sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'connected_service_credential', material: credentials.encryption, payload: record, randomBytes: (length) => new Uint8Array(length).fill(4) });
    const legacyRead = vi.fn(async () => { throw new Error('Unexpected legacy credential projection'); });
    const account = { service, accountId: 'legacy' };
    const http = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      expect(new URL(String(url)).pathname).toBe('/v4/connect/qualified/credential');
      return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: account, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
        credentialRevision: revision, configurationRevision: null,
        content: { t: 'encrypted', c: ciphertext }, metadata: { scopes: [] },
      }) };
    });
    const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{
      ref: account, authenticationModeId: 'oauth', status: 'connected',
      revisionSemantics: 'revisioned', credentialRevision: revision,
      configurationReady: true, configurationRevision: null, scopes: [],
    }] });
    const result = await resolveConnectedServiceAuthForSpawn({
      agentId: 'codex', connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'legacy' } } },
      materializationKey: 'legacy', activeServerDir: directory, baseDir: directory, processEnv: { HOME: directory }, credentials,
      api: { getAccountEncryptionMode: async () => 'e2ee', getConnectedServiceCredentialSealed: legacyRead } as unknown as ApiClient,
      qualifiedConnectedAccountApi: { listAccounts: async () => accounts, readGroup: async () => null },
      resolveQualifiedPurposeBindingSnapshot: (bindings) => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({ agentId: 'codex', bindings, contributions: lease.registry.contributes }),
      activateQualifiedPurposeBindings: (snapshot) => purposeOwner.activateSessionPurposeBindings({ sessionId: 'retained-legacy', purposes: snapshot.purposes, bindings: snapshot.bindings }),
    });
    expect(result).not.toBeNull();
    const auth = JSON.parse(await readFile(join(result!.env.CODEX_HOME!, 'auth.json'), 'utf8'));
    expect(auth.tokens.access_token).toBe('legacy-access');
    expect(legacyRead).not.toHaveBeenCalled();
    await result?.cleanupOnExit?.();
    http.mockRestore();
  });
});

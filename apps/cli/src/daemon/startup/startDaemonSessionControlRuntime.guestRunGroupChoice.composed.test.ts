import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountGroupV4Schema,
  QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol';

import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { ApiClient } from '@/api/api';
import { listQualifiedConnectedAccountGroupsV4, listQualifiedConnectedAccountsV4, readQualifiedConnectedAccountGroupV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import type { startDaemonControlServer } from '../controlServer';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '../connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { createProviderAccountUsageStore } from '../connectedServices/accountUsage/store';
import { createDaemonConnectedAccountPurposeBindingRuntime } from '../connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import { createAccountSettingsConnectedAccountSecrets, createQualifiedConnectedAccountDaemonPersistence } from '../connectedServices/qualifiedConnectedAccountDaemonPersistence';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '../connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { createSpawnBindingAccountApi } from '../connectedServices/spawnBindingAccountApi';
import type { AdmittedRequesterSessionBootstrap, RequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';

type Routes = Parameters<typeof startDaemonControlServer>[0];
const listener = vi.hoisted(() => ({ routes: null as unknown }));
// Substitute the physical listener; its routes are the ones the Run host reaches.
vi.mock('@/daemon/controlServer', () => ({
  startDaemonControlServer: async (routes: unknown) => { listener.routes = routes; return { port: 44322, stop: async () => {} }; },
}));

afterEach(() => { vi.restoreAllMocks(); });

const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
const serviceId = `${service.pluginId}/${service.localId}`;
const revision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
const serverId = 'home';
const machineId = 'machine';
const signIn = (accountId: string) => ({ token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null });

/** Owner and guest each have a login group "main"; a guest's background Run meets a short limit on theirs. */
async function recoverGuestRun(choices: Readonly<Record<'owner' | 'guest', 'standard' | 'off'>>,
  accessLost?: 'withdrawn' | 'not found' | 'not opened' | 'not known') {
  const directory = await mkdtemp(join(tmpdir(), 'happier-guest-run-choice-'));
  const groupReads: string[] = [];
  const accountOf = (authorization: unknown) => String(authorization) === `Bearer ${signIn('guest').token}` ? 'guest' as const : 'owner' as const;
  // Each person's Home answers their own sign-in with their own group.
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const requestUrl = new URL(String(url));
    const account = accountOf(config?.headers?.Authorization);
    switch (requestUrl.pathname) {
      case '/v1/account/encryption': return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      case '/v1/account/encryption/currentness': return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      case '/v4/connect/qualified/configuration': return { status: 404, data: null };
      case '/v4/connect/qualified/accounts': return { status: 200, data: QualifiedConnectedAccountListResponseV4Schema.parse({ service,
        accounts: ['work', 'backup'].map(accountId => ({ ref: { service, accountId }, status: 'connected', authenticationModeId: 'oauth',
          revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true, configurationRevision: null, scopes: [] })) }) };
      case '/v4/connect/qualified/group':
        groupReads.push(account);
        return { status: 200, data: { group: QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service, groupId: 'main' },
          incarnation: `${account}-main`, displayName: 'Main', policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, resumePromptMode: choices[account] },
          activeConnectedAccountId: 'work', generation: 7, runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 1,
          members: ['work', 'backup'].map((connectedAccountId, index) => ({ v: 1, connectedAccountId, priority: index + 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1 })) }) } };
      case '/v4/connect/qualified/credential': return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: { service, accountId: requestUrl.searchParams.get('accountId') ?? 'work' }, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
        credentialRevision: revision, configurationRevision: null, metadata: { scopes: [] },
        content: { t: 'plain', v: { v: 1, values: { accessToken: `${account}-subscription`, refreshToken: `${account}-refresh`, idToken: `${account}-id`, providerAccountId: `${account}-billing` } } } }) };
      default: throw new Error(`Unexpected Home read ${requestUrl.pathname}`);
    }
  });
  const guestCredentials = signIn('guest');
  const persistence = createQualifiedConnectedAccountDaemonPersistence({ credentials: guestCredentials, getAccountEncryptionMode: async () => 'plain',
    secrets: createAccountSettingsConnectedAccountSecrets({ expectedScopeKey: resolveAccountSettingsScopeKey(guestCredentials) }) });
  const purposes = createDaemonConnectedAccountPurposeBindingRuntime({
    establishedRuntimeOwner: createQualifiedConnectedAccountEstablishedRuntimeOwner({ credentials: guestCredentials,
      reloadController: pluginReloadController, getAccountEncryptionMode: async () => 'plain', configuration: persistence.configuration }),
    reloadController: pluginReloadController, resolveQualifiedConnectedAccountV4Support: () => 'advertised', allowNativeAccountCredentials: false,
    store: { read: async () => ({ v: 1, bindings: [] }), update: async mutate => mutate({ v: 1, bindings: [] }), subscribe: () => ({ dispose() {} }) },
    qualifiedApi: {
      listAccountsForServices: (services, signal) => listQualifiedConnectedAccountsV4({ token: guestCredentials.token, services, signal }),
      listAccounts: (ref, signal) => listQualifiedConnectedAccountsV4({ token: guestCredentials.token, service: ref, signal }),
      listGroups: (ref, signal) => listQualifiedConnectedAccountGroupsV4({ token: guestCredentials.token, service: ref, signal }),
      readGroup: (group, signal) => readQualifiedConnectedAccountGroupV4({ token: guestCredentials.token, group, signal }),
    } });
  const plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.claude'], connectedAccounts: purposes.owner } });
  const registry = new ConnectedServiceRuntimeRegistry();
  const runId = 'guest-background-run';
  let lost: typeof accessLost;
  const guestHere = () => {
    if (lost === 'not known') throw new Error('fixture_home_unreachable');
    return lost !== 'withdrawn' && lost !== 'not found';
  };
  let bootstrap: AdmittedRequesterSessionBootstrap | null = null;
  const fixture = await createRequesterSessionControlRuntimeFixture({
    happyHomeDir: join(directory, 'home'), activeServerDir: join(directory, 'home', 'servers', serverId), serverId,
    serverHttpBaseUrl: 'https://guest-run.invalid', machineId, custodianAccountId: 'owner', credentials: signIn('owner'),
    connectedServicesMaterializationBaseDir: join(directory, 'owner-services'), registry, trackedSessions: new Map(), getRequester: () => null,
    resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    // The Machine connection only hands on what the Run host holds.
    getApiMachineForSessions: () => ({ ...createApiMachineTransportFixture(), registerMachineAccessLossReceiver: () => () => {},
      registerLocalServicesRoutes: () => {}, captureExecutionRunRequester: async () => lost === 'not found' || lost === 'not known' ? null : bootstrap && { bootstrap, isCurrent: () => true },
      captureExecutionRunResumeMaterialization: () => null }) as never,
    startup: {
      resolveSessionSpawnDirectTargetTransport: async () => null as never, resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: serverId }),
      pluginRuntimeController: pluginReloadController,
      createRequesterSessionRuntimeContext: async admitted => lost === undefined ? {
        bootstrap: admitted, api: await ApiClient.create(guestCredentials), isCurrent: async () => guestHere(), dispose: async () => {},
        qualifiedConnectedAccountApi: createSpawnBindingAccountApi({ token: guestCredentials.token }),
        activatePurposeBindings: purposes.activatePurposeBindings, connectedAccountsOwner: purposes.owner,
        activeServerDir: join(directory, 'guest-server'), connectedServicesMaterializationBaseDir: join(directory, 'guest-services'),
        connectedServiceRuntimeRegistry: registry, connectedServiceRefreshCoordinator: null, connectedServiceQuotasCoordinator: null,
        providerAccountUsageStore: createProviderAccountUsageStore(), readAccountSettingsSnapshot: () => ({ settings: {} }),
      } as unknown as RequesterSessionRuntimeContext : null,
    },
  });
  try {
    const attribution = { serverId, accountId: 'guest', machineId, installationId: fixture.installation!.installationId };
    bootstrap = { attribution, credentials: guestCredentials, serverHttpBaseUrl: 'https://guest-run.invalid', getBoundSessionId: () => null,
      savedSecretOperationContext: { readSnapshot: () => ({ settings: {} }), subscribeAccountSettings: () => () => {} },
      isCurrent: async () => guestHere() } as unknown as AdmittedRequesterSessionBootstrap;
    await retainExecutionRunState({ runId, callId: 'call', sidechainId: 'side', sessionId: null, depth: 0, intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, backendId: 'claude', instructions: 'Repair the build', permissionMode: 'default',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1 }, undefined, attribution);
    const routes = listener.routes as Routes;
    const materialized = await routes.materializeConnectedServicesForExecutionRun!({ activationId: randomUUID(), runId, runnerPid: process.pid,
      agentId: 'claude', cwd: directory, connectedServices: { v: 2, bindingsByServiceId: {
        [serviceId]: { source: 'connected', selection: 'group', groupId: 'main', profileId: 'work' } } } });
    if (!materialized.ok) throw new Error(JSON.stringify(materialized));
    groupReads.length = 0;
    lost = accessLost;
    const result = await routes.recoverConnectedServiceRuntimeFailureForExecutionRun!({ runId, runnerPid: process.pid,
      activationId: materialized.activationId, nativeResumeId: 'native-conversation', interruptedOriginId: 'interrupted',
      classification: { kind: 'temporary_throttle', serviceId, profileId: 'work', groupId: 'main', groupGeneration: 7, expectedCredentialRevision: revision,
        limitCategory: 'rate_limit', retryAfterMs: 1, resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' },
    }, new AbortController().signal);
    return { result, groupReads: [...new Set(groupReads)] };
  } finally {
    await fixture.dispose();
    await plugins.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}

it("follows the guest's own choice for going on after a limit in their background Run, not the owner's", async () => {
  expect(await recoverGuestRun({ owner: 'standard', guest: 'off' })).toEqual({ groupReads: ['guest'],
    result: { status: 'failed', reason: 'continuation_disabled' } });
  expect(await recoverGuestRun({ owner: 'off', guest: 'standard' })).toEqual({ groupReads: ['guest'],
    result: { status: 'continue', input: expect.any(String), rematerialize: false } });
}, 120_000);

it.each(['withdrawn', 'not found', 'not opened'] as const)("ends a guest's Run with the reason when their access is %s and never reads the owner's group", async accessLost => {
  expect(await recoverGuestRun({ owner: 'standard', guest: 'standard' }, accessLost)).toEqual({ groupReads: [],
    result: { status: 'failed', reason: 'requester_session_not_current' } });
}, 120_000);

it("does not call a guest's access gone when their Home can't be reached", async () => {
  expect(await recoverGuestRun({ owner: 'standard', guest: 'standard' }, 'not known')).toEqual({ groupReads: [],
    result: { status: 'failed', reason: 'runtime_recovery_stale' } });
}, 120_000);

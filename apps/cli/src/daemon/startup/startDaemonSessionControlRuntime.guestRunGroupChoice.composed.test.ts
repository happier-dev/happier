import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import axios from 'axios';
import nacl from 'tweetnacl';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountGroupV4Schema,
  QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol';

import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { projectExternalActionRequesterInvocationV1, sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { WorkflowRunSignInsV1Schema } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { deriveExecutionRunIdFromActionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';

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
import { readOrCreateInstallationXWingSeed } from '../identity/store';
import { readRequesterAccountActionContext } from '../sessionEncryption/requesterAccountActionContext';
import { prepareInstalledRequesterAccountActionContext } from '../sessionEncryption/requesterAccountActionProjection';
import { prepareRequesterSessionBootstrap, type AdmittedRequesterSessionBootstrap, type RequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

type Routes = Parameters<typeof startDaemonControlServer>[0];
const listener = vi.hoisted(() => ({ routes: null as unknown }));
// Substitute the physical listener; its routes are the ones the Run host reaches.
vi.mock('@/daemon/controlServer', () => ({
  startDaemonControlServer: async (routes: unknown) => { listener.routes = routes; return { port: 44322, stop: async () => {} }; },
}));

afterEach(() => { vi.restoreAllMocks(); });

const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
const subscription = { pluginId: service.pluginId, localId: 'claude-subscription' };
const serviceId = `${service.pluginId}/${service.localId}`;
const revision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
const serverId = 'home';
const machineId = 'machine';
const homeUrl = 'https://guest-run.invalid';
const signIn = (accountId: string) => ({ token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null });
const teamAccount = { service: { pluginId: service.pluginId, localId: 'anthropic' }, accountId: 'team-account' };
const teamSelection = {
  teamId: 'team', resourceRevision: 1,
  use: { resourceId: 'shared-credential', disclosedMember: teamAccount, slot: {
    kind: 'connected_service_purpose' as const,
    purpose: { consumer: { pluginId: service.pluginId, localId: 'claude' }, purpose: 'model_upstream_api_key' },
  } },
};

/** An encrypted guest's start: their device seals its request, this computer opens it, and the Run keeps what came with it. */
async function admitEncryptedGuestStart(input: Readonly<{ happyHomeDir: string;
  team?: true;
  subscription?: true;
  installation: NonNullable<Awaited<ReturnType<typeof createRequesterSessionControlRuntimeFixture>>['installation']> }>) {
  const { installation, happyHomeDir } = input;
  const attribution = { serverId, accountId: 'guest', machineId, installationId: installation.installationId };
  const purpose = { kind: 'external_action' } as const;
  const target = { kind: 'machine', machineId } as const;
  const requestId = 'start';
  const machineAdmission = { actorAccountId: 'guest', custodianAccountId: 'owner' };
  const invocation = projectExternalActionRequesterInvocationV1({ actionId: EXECUTION_RUN_START_ACTION_ID_V1, target, account: { accountId: 'guest' },
    context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
    requesterPolicy: { requestId, input: {}, settings: { v: 1, actions: {} }, settingsVersion: 1, settingsWithheld: true } });
  const xWing = await createXWingDraft11Recipient(await readOrCreateInstallationXWingSeed(installation));
  const sealed = sealExternalActionRequesterAccountContextV1({ purpose, credentials: { token: signIn('guest').token }, invocation: invocation!,
    authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-start', binding: { custodianAccountId: 'owner',
      accountId: 'guest', admittedMachineRole: 'use', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee',
      serverIdentityId: 'fixture-home', machineId, installationId: installation.installationId, actionId: EXECUTION_RUN_START_ACTION_ID_V1,
      requestId, requestEnvelopeDigest: 'a'.repeat(43), target, fullRequesterStart: true,
      ...(input.team ? { requesterRunTeamCredential: { selection: teamSelection, expiresAt: Date.now() + 60_000 } } : {}) } }),
    runSignIns: WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, ...(input.team ? {
      accounts: [], teamConnectedAccount: { selection: teamSelection, payload: {
        v: 1, domain: 'happier.team-credential-direct-material', homeServerIdentityId: 'fixture-home',
        teamId: teamSelection.teamId, resourceRevision: teamSelection.resourceRevision, resourceId: teamSelection.use.resourceId,
        recipientAccountId: 'guest', sourceVersion: revision,
        sourceMember: { kind: 'connected_account', service: teamAccount.service, connectedAccountId: teamAccount.accountId },
        material: { kind: 'qualified_connected_account', authenticationModeId: 'api-key',
          configuration: null, credential: { v: 1, values: { token: 'synthetic-team-key' } } },
      } },
    } : { accounts: [{ account: { service: input.subscription ? subscription : service, accountId: 'work' },
      content: { kind: 'connectedService', authenticationModeId: input.subscription ? 'oauth' : 'api-key',
        credentialRevision: revision, payload: { v: 1, values: input.subscription ? { accessToken: 'lent' } : { token: 'lent' } } } }] }) }),
    transportMaterial: { type: 'dataKey', machineKey: nacl.randomBytes(32) },
    ...await readOwnInstallationRecipient(installation), randomBytes: nacl.randomBytes });
  const opened = await prepareInstalledRequesterAccountActionContext({ authorization: sealed, purpose, machineId, serverId, requesterSessionCustodyServerId: serverId,
    serverHttpBaseUrl: homeUrl, ownCredentials: signIn('owner'),
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: 'fixture-home' }),
    createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }) });
  const requester = opened && readRequesterAccountActionContext(opened.authorization);
  if (!opened || !requester) throw new Error("The guest's start was not admitted");
  // As the Run host does for a background Run.
  const prepared = await prepareRequesterSessionBootstrap({ admittedAccount: requester, credentials: requester.credentials, attribution, machineAdmission,
    homeServerIdentityId: 'fixture-home', boundary: { serverId, serverHttpBaseUrl: homeUrl, happyHomeDir },
    ownRequestEvidence: { kind: 'admitted' }, verifyMachineAdmissionCurrent: async () => true });
  if (!prepared) throw new Error("The guest's Run was not admitted");
  return { bootstrap: prepared.admitted, runSignIns: requester.runSignIns,
    dispose: async () => { await prepared.cleanupOnFailure(); await opened.dispose(); } };
}

/** Owner and guest each have a login group "main"; a guest's background Run meets a short limit on theirs. */
async function recoverGuestRun(choices: Readonly<Record<'owner' | 'guest', 'standard' | 'off'>>,
  accessLost?: 'withdrawn' | 'not found' | 'not opened' | 'not known', encryptedStart?: Readonly<{ chooses: string; team?: true; subscription?: true }>) {
  const directory = await mkdtemp(join(tmpdir(), 'happier-guest-run-choice-'));
  const groupReads: string[] = [];
  const accountOf = (authorization: unknown) => String(authorization) === `Bearer ${signIn('guest').token}` ? 'guest' as const : 'owner' as const;
  // Each person's Home answers their own sign-in with their own group.
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const requestUrl = new URL(String(url));
    const account = accountOf(config?.headers?.Authorization);
    const mode = encryptedStart && account === 'guest' ? 'e2ee' : 'plain';
    switch (requestUrl.pathname) {
      case '/v1/account/encryption': return { status: 200, data: { mode, updatedAt: 1 } };
      case '/v1/account/profile': return { status: 200, data: { id: account } };
      case '/v1/account/encryption/currentness': return { status: 200, data: { mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      case '/v4/connect/qualified/configuration': return { status: 404, data: null };
      case '/v4/connect/qualified/accounts': return { status: 200, data: QualifiedConnectedAccountListResponseV4Schema.parse({ service,
        accounts: ['work', 'backup'].map(accountId => ({ ref: { service, accountId }, status: 'connected', authenticationModeId: 'api-key',
          revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true, configurationRevision: null, scopes: [] })) }) };
      case '/v4/connect/qualified/group':
        groupReads.push(account);
        return { status: 200, data: { group: QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service, groupId: 'main' },
          incarnation: `${account}-main`, displayName: 'Main', policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, resumePromptMode: choices[account] },
          activeConnectedAccountId: 'work', generation: 7, runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 1,
          members: ['work', 'backup'].map((connectedAccountId, index) => ({ v: 1, connectedAccountId, priority: index + 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1 })) }) } };
      case '/v4/connect/qualified/credential': return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: { service, accountId: requestUrl.searchParams.get('accountId') ?? 'work' }, authenticationModeId: 'api-key', revisionSemantics: 'revisioned',
        credentialRevision: revision, configurationRevision: null, metadata: { scopes: [] },
        content: { t: 'plain', v: { v: 1, values: { token: `${account}-api-key` } } } }) };
      default: throw new Error(`Unexpected Home read ${requestUrl.pathname}`);
    }
  });
  if (encryptedStart) vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
  const channel = encryptedStart ? await createRequesterCurrentnessSocketHarness() : null;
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
  const runId = encryptedStart?.team ? deriveExecutionRunIdFromActionRequestId('start') : 'guest-background-run';
  let lost: typeof accessLost;
  const guestHere = () => {
    if (lost === 'not known') throw new Error('fixture_home_unreachable');
    return lost !== 'withdrawn' && lost !== 'not found';
  };
  let bootstrap: AdmittedRequesterSessionBootstrap | null = null;
  let encryptedRun: Awaited<ReturnType<typeof admitEncryptedGuestStart>> | null = null;
  const fixture = await createRequesterSessionControlRuntimeFixture({
    happyHomeDir: join(directory, 'home'), activeServerDir: join(directory, 'home', 'servers', serverId), serverId,
    serverHttpBaseUrl: homeUrl, machineId, custodianAccountId: 'owner', credentials: signIn('owner'),
    connectedServicesMaterializationBaseDir: join(directory, 'owner-services'), registry, trackedSessions: new Map(), getRequester: () => null,
    resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    // The Machine connection only hands on what the Run host holds.
    getApiMachineForSessions: () => ({ ...createApiMachineTransportFixture(), registerMachineAccessLossReceiver: () => () => {},
      registerLocalServicesRoutes: () => {}, captureExecutionRunRequester: async () => lost === 'not found' || lost === 'not known' ? null
        : bootstrap && { bootstrap, ...(encryptedRun ? { runSignIns: encryptedRun.runSignIns } : {}), isCurrent: () => true },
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
    bootstrap = { attribution, credentials: guestCredentials, serverHttpBaseUrl: homeUrl, getBoundSessionId: () => null,
      savedSecretOperationContext: { readSnapshot: () => ({ settings: {} }), subscribeAccountSettings: () => () => {} },
      isCurrent: async () => guestHere() } as unknown as AdmittedRequesterSessionBootstrap;
    if (encryptedStart) {
      encryptedRun = await admitEncryptedGuestStart({ installation: fixture.installation!, happyHomeDir: join(directory, 'home'), team: encryptedStart.team, subscription: encryptedStart.subscription });
      bootstrap = encryptedRun.bootstrap;
    }
    await retainExecutionRunState({ runId, callId: 'call', sidechainId: 'side', sessionId: null, depth: 0, intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, backendId: 'claude', instructions: 'Repair the build', permissionMode: 'default',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1 }, undefined, attribution);
    const routes = listener.routes as Routes;
    const materialized = await routes.materializeConnectedServicesForExecutionRun!({ activationId: randomUUID(), runId, runnerPid: process.pid,
      agentId: 'claude', cwd: directory, connectedServices: { v: 2, bindingsByServiceId: {
        ...(encryptedStart?.team ? {
          [`${teamAccount.service.pluginId}/${teamAccount.service.localId}`]: {
            source: 'team_resource', deliveryMode: 'direct', resourceId: encryptedStart.chooses, disclosedMember: teamAccount,
          },
        } : { [encryptedStart?.subscription ? `${subscription.pluginId}/${subscription.localId}` : serviceId]: encryptedStart ? { source: 'connected', selection: 'profile', profileId: encryptedStart.chooses }
          : { source: 'connected', selection: 'group', groupId: 'main', profileId: 'work' } }) } } });
    if (encryptedStart) return { result: materialized, groupReads };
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
    await encryptedRun?.dispose();
    await fixture.dispose();
    await channel?.close();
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

it("opens the account an encrypted guest lent for their background Run on somebody else's computer, and no other", async () => {
  const start = async (chooses: string) => (await recoverGuestRun({ owner: 'standard', guest: 'standard' }, undefined, { chooses })).result;
  expect(await start('work')).toMatchObject({ ok: true });
  expect(await start('backup')).toMatchObject({ ok: false, errorMessage: expect.stringMatching(/"backup".*this Run/), failureCause: { code: 'connected_account_not_lent' } });
}, 120_000);

it('refuses a previously lent subscription when the guest starts a detached Run', async () => {
  const { result } = await recoverGuestRun({ owner: 'standard', guest: 'standard' }, undefined,
    { chooses: 'work', subscription: true });
  expect(result).toMatchObject({ ok: false, failureCause: { code: 'connected_account_own_machine_required' } });
}, 120_000);

it("materializes the Team account an encrypted guest lent to their detached Run", async () => {
  const materialize = async (chooses: string) => (await recoverGuestRun({ owner: 'standard', guest: 'standard' }, undefined,
    { chooses, team: true })).result;
  expect(await materialize(teamSelection.use.resourceId)).toMatchObject({ ok: true, env: { ANTHROPIC_API_KEY: 'synthetic-team-key' } });
  expect(await materialize('unselected-credential')).toMatchObject({ ok: false, failureCause: { code: 'connected_account_not_lent' } });
}, 120_000);

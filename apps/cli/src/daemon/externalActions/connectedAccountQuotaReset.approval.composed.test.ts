import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { expect, it, onTestFinished, vi } from 'vitest';

import { API_TOKEN_FULL_GRANT_V1, accountSettingsParse, normalizeActionsSettingsV1, type ActionExecuteResult } from '@happier-dev/protocol';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { CONNECTED_SERVICES_QUOTA_RESET_ACTION_ID_V1 as actionId } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT } from '@happier-dev/protocol/sessions/runtime/activity/transport';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } from '@happier-dev/protocol/rpc/methods';
import { installationXWingSeedFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createDeploymentSocketHome } from '../../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { auth } from '../../../../server/sources/app/auth/auth';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '../../../../server/sources/testkit/machineAccessGrant.testkit';
import { preparePlainAccountApiTokenLabel } from '../../../../server/sources/testkit/privateLabelFixture';
import { resolveMachineAccess } from '../../../../server/sources/app/machines/machineAccess';
import { accessKeysRoutes } from '../../../../server/sources/app/api/routes/accessKeys/accessKeysRoutes';
import { connectRoutes } from '../../../../server/sources/app/api/routes/connect/connectRoutes';
import { mutateQualifiedConnectedServiceCredential } from '../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { sessionRoutes } from '../../../../server/sources/app/api/routes/session/sessionRoutes';
import { registerAutomationActionIndexRoutes } from '../../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes';

import { dispatchCurrentAgentRuntimeDaemonServiceRequest } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { createAgentRuntimeDaemonServiceAuthorityFixture } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthority.testkit';
import type { AgentRuntimeDaemonServiceRequestV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { projectAgentRuntimeDaemonServiceTurnWitnessV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';
import { ApiClient } from '@/api/api';
import { createSessionSocketTransport } from '@/api/session/connection/createSessionSocketTransport';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { publishServerHttpRuntimeOrigin, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { configuration, reloadConfiguration } from '@/configuration';
import { logger } from '@/ui/logger';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { updateSettings, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { type CliApprovalRequestedHandler } from '@/session/actions/approvals/deferredResult';
import { createProviderAccountUsageStore } from '../connectedServices/accountUsage/store';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { publishAgentRuntimeDaemonServiceAuthority } from '../agentRuntime/sessionBridgeAuthorization';
import { readCurrentProcessIdentity } from '../processIdentity';
import { hashProcessCommand, writeSessionMarker } from '../sessionRegistry';
import { readInstallationIdentityIfExistsSync } from '../identity/store';
import { mintSessionTrackingKey, type SessionTrackingKey } from '../sessions/sessionTrackingKey';
import { createRequesterSessionRuntimeContext } from '../sessionEncryption/createRequesterSessionRuntimeContext';
import { bindRequesterSessionRuntimeMachineAdmissionCurrentness, createRequesterSessionRuntimeContextResolver, prepareRequesterSessionBootstrap,
  releaseUnretainedRequesterSessionRuntimeContext, resolveRequesterSessionBootstrapFromCustody,
  type AdmittedRequesterSessionBootstrap, type RequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import { startDaemonSessionControlRuntime } from '../startup/startDaemonSessionControlRuntime';
import type { TrackedSession } from '../types';

const service = { pluginId: 'example.quota', localId: 'reset-fixture' };

async function createConnectedResetFixture() {
  const cleanup: Array<() => unknown | Promise<unknown>> = [];
  onTestFinished(async () => { for (const close of cleanup.reverse()) await close(); });
  const home = await createDeploymentSocketHome({ configureApp: async app => {
    accessKeysRoutes(app);
    await connectRoutes(app);
    sessionRoutes(app);
    registerAutomationActionIndexRoutes(app);
  } });
  cleanup.push(() => home.close());
  const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
  const presentGuestToken = await auth.createToken(guest.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
  const guestCredentials: StoredCredentials = { token: presentGuestToken, encryption: null, credentialProvenance: 'stored_session' };
  const custodianCredentials: StoredCredentials = { token: home.daemonToken, encryption: null, credentialProvenance: 'stored_session' };
  const pat = await auth.createApiToken({ accountId: guest.id, tokenId: randomUUID(),
    label: await preparePlainAccountApiTokenLabel(guest.id, 'Fixture quota PAT'), grant: { ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: [actionId] }, targets: { sessions: [], machines: [home.machineId] } },
  });
  const namedCredit = {
    guest: 'guest-credit', stoppedGuest: 'stopped-guest-credit', custodian: 'custodian-credit', other: 'other-credit',
  };
  expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
    actorAccountId: home.accountId, machineId: home.machineId,
    principal: { kind: 'account', accountId: guest.id }, level: 'view',
  }))).toMatchObject({ kind: 'saved' });
  expect(await resolveMachineAccess({ actorAccountId: guest.id, machineId: home.machineId }))
    .toMatchObject({ owned: false, role: 'use', accessState: 'ready' });

  const seedCredential = async (accountId: string, profileId: string, creditId: string) => {
    expect(await mutateQualifiedConnectedServiceCredential({ accountId, ref: { service, accountId: profileId },
      expectedCredentialRevision: null, authenticationModeId: 'manual', content: { t: 'plain', v: { v: 1, values: { token: creditId } } },
      metadata: { scopes: [], providerIdentity: { accountId: creditId } } })).toMatchObject({ status: 'written' });
  };
  await seedCredential(guest.id, 'work', namedCredit.guest);
  await seedCredential(guest.id, 'stopped-work', namedCredit.stoppedGuest);
  await seedCredential(home.accountId, 'work', namedCredit.custodian);
  await seedCredential(home.accountId, 'custodian-only', namedCredit.other);

  vi.stubEnv('HAPPIER_SERVER_URL', home.baseUrl);
  vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', 'quota-custody');
  vi.stubEnv('HAPPIER_HOME_DIR', join(home.baseDir, 'cli'));
  reloadConfiguration();
  cleanup.push(() => { vi.unstubAllEnvs(); reloadConfiguration(); });
  cleanup.push(publishServerHttpRuntimeOrigin(home.baseUrl, 'https'));
  const serverId = configuration.activeServerId;
  const settings = normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['cli', 'agent'] } } });
  const policy = { getActionsSettings: () => settings, getAccountSettings: () => accountSettingsParse({ actionsSettingsV1: settings }) };
  for (const token of [home.token, presentGuestToken]) {
    await axios.post(`${home.baseUrl}/v2/account/settings`, { expectedVersion: 0, content: { t: 'plain', v: { actionsSettingsV1: settings } } },
      { headers: { Authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() } });
  }
  await updateSettings(settings => ({ ...settings, machineId: home.machineId, servers: { ...settings.servers, [serverId]: {
    id: serverId, name: 'Quota custody', serverUrl: home.baseUrl, webappUrl: home.baseUrl, createdAt: 1, updatedAt: 1, lastUsedAt: 1,
    homeConnectionDescriptorAuthority: 'exact', homeConnectionDescriptor: { v: 1, homeServerIdentityId: home.serverId,
      canonicalServerUrl: home.baseUrl, revision: 1, endpoints: [{ kind: 'https', url: home.baseUrl }] },
  } } }));
  await writeStoredCredentialsForServerId(serverId, custodianCredentials);
  await mkdir(dirname(configuration.installationIdentityFile), { recursive: true });
  await writeFile(configuration.installationIdentityFile, JSON.stringify({ version: 1, installationId: home.installationId,
    createdAt: 1, publicKey: Buffer.from(home.keys.secretKey.subarray(32)).toString('base64url'),
    privateKey: Buffer.from(home.keys.secretKey).toString('base64url'),
    xWingSeed: Buffer.from(installationXWingSeedFixture(home.keys.publicKey)).toString('base64url') }), { mode: 0o600 });
  const providerCalls = join(home.baseDir, 'fake-provider.log');
  await writeFile(providerCalls, '');
  const plugin = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController, happyHomeDir: configuration.happyHomeDir,
    plugins: [{ manifest: { schemaVersion: 2, id: service.pluginId, version: '1.0.0', displayName: 'Fake quota provider',
      engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' },
      hostAccess: { required: [], optional: [] }, contributes: { connectedAccountDescriptors: [{ id: service.localId,
        title: 'Fake subscription', recoveryCredits: { supported: true }, authentication: { defaultModeId: 'manual', modes: [{
          id: 'manual', kind: 'manual', outcomeReconciliation: 'none', fields: [{ id: 'token', title: 'Test selector', schema: { type: 'string' }, secret: true }],
        }] } }] } }, files: { 'daemon.mjs': String.raw`
      import { appendFile, readFile } from 'node:fs/promises';
      const log = ${JSON.stringify(providerCalls)};
      async function credit(context) {
        const id = await context.credentials.get('token');
        if (!${JSON.stringify(Object.values(namedCredit))}.includes(id)) throw new Error('Unrecognized fixture credential');
        return { id, spent: (await readFile(log, 'utf8')).split('\n').includes('debit:' + id) };
      }
      export function activate(api) {
        api.connectedAccounts.register(${JSON.stringify(service.localId)}, {
          authentication: { modes: { manual: { kind: 'manual', async complete() { return { status: 'connected', scopes: [] }; } } } },
          async refresh() { return { status: 'unavailable' }; }, async revoke() { return { status: 'remoteUnsupported' }; },
          async status() { return { status: 'connected' }; },
          async quota(context) {
            const { id, spent } = await credit(context);
            return { observedAtMs: Date.now(), providerAccountId: id, limits: [{ id: 'weekly', used: spent ? 0 : 100, remaining: spent ? 100 : 0 }] };
          },
          recoveryCredits: {
            async read(context) {
              const { id, spent } = await credit(context);
              await appendFile(log, 'inventory:' + id + ':' + Number(!spent) + '\n');
              return { observedAtMs: Date.now(), availableCount: Number(!spent), credits: spent ? [] : [{ providerCreditId: id, status: 'available' }] };
            },
            async consume(request, context) {
              const { id, spent } = await credit(context);
              if (request.providerCreditId !== id) return { status: 'not_available' };
              if (spent) return { status: 'already_consumed' };
              await appendFile(log, 'debit:' + id + '\n');
              return { status: 'consumed' };
            },
          },
        });
      }` } }] });
  cleanup.push(() => plugin.dispose());

  const api = await runWithServerHttpBaseUrl(home.baseUrl, () => ApiClient.create(custodianCredentials));
  const row = await runWithServerHttpBaseUrl(home.baseUrl, () => api.getMachine(home.machineId));
  if (!row) throw new Error('Missing fixture Machine');
  const homeFeatures = await fetchServerFeaturesSnapshot({ serverUrl: home.baseUrl, token: home.daemonToken });
  expect(homeFeatures).toMatchObject({ status: 'ready', features: { capabilities: { machines: {
    requesterExecutionIsolation: { protocolVersions: [1] },
  } } } });
  if (homeFeatures.status !== 'ready') throw new Error('Missing fixture Home features');
  const machine = await runWithServerHttpBaseUrl(home.baseUrl, () => api.machineSyncClient(row,
    undefined, { resolveCurrentServerIdentityId: () => home.serverId, getServerFeaturesSnapshot: () => homeFeatures }));
  const registry = new ConnectedServiceRuntimeRegistry();
  const trackedSessionsByKey = new Map<SessionTrackingKey, TrackedSession>();
  let custodianRuntime: RequesterSessionRuntimeContext | null = null;
  let failNextGuestRuntimeRelease = false;
  const machineAdmissionBoundary = { machineId: home.machineId, daemonToken: home.daemonToken,
    readInstallation: readInstallationIdentityIfExistsSync, isHomeCurrent: () => configuration.activeServerId === serverId,
    getObservedServerIdentityId: () => home.serverId };
  const resolveRequesterSessionRuntimeContext = createRequesterSessionRuntimeContextResolver({ trackedSessions: trackedSessionsByKey,
    getCreateRuntime: () => createAccountRuntimeFromBootstrap,
    recoverBootstrap: ({ attribution, ...input }) => resolveRequesterSessionBootstrapFromCustody({
      ...input, happyHomeDir: configuration.happyHomeDir, serverId, serverHttpBaseUrl: home.baseUrl,
      expectedAttribution: attribution, machineAdmissionBoundary,
    }),
  });
  const runtime = await runWithServerHttpBaseUrl(home.baseUrl, () => startDaemonSessionControlRuntime({
    machineId: home.machineId, credentials: custodianCredentials, serverId, serverBaseUrl: home.baseUrl,
    requesterSessionCustodyServerId: serverId, externalActionAccountId: home.accountId, api,
    connectedServicesMaterializationBaseDir: join(home.baseDir, 'connected-services'), connectedServiceRuntimeRegistry: registry,
    daemonSessionMutationCustody: { stageTranscriptEvent: async () => { throw new Error('Unexpected Session event'); },
      stageTranscriptMessage: async () => { throw new Error('Unexpected Session message'); } },
    getConnectedServiceRefreshCoordinator: () => null,
    resolveServerFeaturesSnapshot: () => homeFeatures,
    getConnectedServiceQuotasCoordinator: () => custodianRuntime?.connectedServiceQuotasCoordinator ?? null,
    resolveRequesterSessionRuntimeContext,
    releaseRequesterSessionRuntimeContext: async context => {
      const retained = [...trackedSessionsByKey.values()].map(tracked => tracked.requesterSessionRuntimeContext);
      await releaseUnretainedRequesterSessionRuntimeContext(context, retained);
      if (failNextGuestRuntimeRelease && context.bootstrap.attribution.accountId === guest.id && !retained.includes(context)) {
        failNextGuestRuntimeRelease = false;
        throw new Error('Requester runtime close failed at the I/O boundary');
      }
    },
    trackedSessionsByKey, spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
    getApiMachineForSessions: () => machine, spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
    connectedServicesRestartRequestedSessions: new Set(), resolveCurrentMachineExecutionOriginContext:
      createCurrentMachineExecutionOriginContextResolver({ serverUrl: home.baseUrl, resolveCurrentMachineId: () => home.machineId,
        resolveCurrentServerIdentityId: () => home.serverId }),
    beforeShutdown: async () => {}, onHappySessionWebhook: async () => { throw new Error('Unexpected Session start'); },
    requestShutdown() {}, processEnv: {},
  }));
  cleanup.push(async () => { await machine.shutdown(); await runtime.stopControlServer(); });

  function createAccountRuntimeFromBootstrap(bootstrap: AdmittedRequesterSessionBootstrap, signal?: AbortSignal) {
    return createRequesterSessionRuntimeContext({ bootstrap, signal,
      providerAccountUsageStore: createProviderAccountUsageStore(), activeServerDir: configuration.activeServerDir,
      connectedServicesMaterializationBaseDir: join(home.baseDir, 'connected-services'), resolveQualifiedConnectedAccountV4Support: () => 'advertised',
      coordinatorInput: { machineId: home.machineId, machineIdProvider: () => home.machineId, runtimeId: 'quota-fixture',
        happyHomeDir: configuration.happyHomeDir, trackedSessionsByKey, connectedServiceRuntimeRegistry: registry,
        logger: { debug() {}, info() {}, warn() {} }, processEnv: { HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: '1',
          HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0' }, resolveQualifiedConnectedAccountPeerClass: () => 'advertised_v4',
        connectedServiceAuthGroupPreTurnSwitchCoordinator: runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator },
    });
  }

  const createAccountRuntime = async (accountId: string, credentials: StoredCredentials, owned: boolean) => {
    const session = await db.session.create({ data: { tag: randomUUID(), active: true, accountId, encryptionMode: 'plain',
      metadata: JSON.stringify({ machineId: home.machineId, path: home.baseDir, permissionMode: 'default' }) } });
    const verifyMachineAdmissionCurrent = async () => (await resolveMachineAccess({ actorAccountId: accountId, machineId: home.machineId }))?.accessState === 'ready';
    const bootstrap = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials, attribution: { serverId, accountId, machineId: home.machineId,
      installationId: home.installationId }, homeServerIdentityId: home.serverId, preparedSessionId: session.id, boundSessionId: session.id,
      boundary: { serverId, serverHttpBaseUrl: home.baseUrl, happyHomeDir: configuration.happyHomeDir }, verifyMachineAdmissionCurrent,
      machineAdmission: { actorAccountId: accountId, custodianAccountId: home.accountId,
        machineId: home.machineId, installationId: home.installationId, role: owned ? 'manage' : 'use', encryptionMode: 'plain' } });
    if (!bootstrap) throw new Error('Expected requester Session bootstrap');
    if (!owned) {
      bindRequesterSessionRuntimeMachineAdmissionCurrentness({ bootstrap: bootstrap.admitted, boundary: machineAdmissionBoundary });
      const custody = await bootstrap.admitted.bindExistingSession(session.id);
      if (!custody) throw new Error('Expected retained requester Session custody');
    }
    const context = await createAccountRuntimeFromBootstrap(bootstrap.admitted);
    if (!context?.connectedServiceQuotasCoordinator) throw new Error('Expected real requester quota coordinator');
    // The fixture establishes an already-running Session. Its private Account
    // ports still come from the production bootstrap and coordinator owners.
    const trackingKey = mintSessionTrackingKey();
    const tracked: TrackedSession = { trackingKey, happySessionId: session.id, pid: process.pid, startedBy: 'daemon',
      requesterWorkAttributionV1: bootstrap.admitted.attribution, requesterSessionRuntimeContext: context };
    trackedSessionsByKey.set(trackingKey, tracked);
    const retire = async () => {
      if (trackedSessionsByKey.delete(trackingKey)) await context.dispose();
    };
    cleanup.push(retire);
    return { context, retire, sessionId: session.id, tracked };
  };
  const ingress = runtime.externalActionIngressOwner;
  if (!ingress) throw new Error('Missing installed Action ingress owner');
  machine.setRPCHandlers({ spawnSession: async () => { throw new Error('Unexpected Session spawn'); }, stopSession: async () => true,
    requestShutdown() {} }, { actionsSettingsProvider: policy, externalActionIngressOwner: ingress });
  const rpc: unknown = Reflect.get(machine, 'rpcHandlerManager');
  if (!(rpc instanceof RpcHandlerManager)) throw new Error('Missing Action RPC manager');
  let phase: string | undefined;
  cleanup.push(machine.onConnectionStateChange(state => { phase = state.phase; }));
  machine.connect();
  await expect.poll(() => phase, { timeout: 10_000 }).toBe('online');
  rpc.replayUnacknowledgedHandlerRegistrations();
  expect(await rpc.waitForRegisteredHandlers([EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1], { timeoutMs: 10_000 })).toEqual({ status: 'ready' });
  // Wait for this fixture's reduced startup projection before delivering the
  // authenticated observation through the daemon's normal feature refresh port.
  await expect.poll(() => db.machine.findUnique({ where: { id: home.machineId }, select: { operationProtocolCapabilities: true } }),
    { timeout: 10_000 }).toMatchObject({ operationProtocolCapabilities: {
      externalActionExecutionAuthorization: { protocolVersions: [1] },
    } });
  await machine.refreshProviderBrokerIngressAdvertisement(homeFeatures.features);
  expect(await db.machine.findUnique({ where: { id: home.machineId }, select: { operationProtocolCapabilities: true } }))
    .toMatchObject({ operationProtocolCapabilities: {
      externalActionExecutionAuthorization: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] },
    } });
  const installed = await createAccountRuntime(home.accountId, custodianCredentials, true);
  const requester = await createAccountRuntime(guest.id, guestCredentials, false);
  custodianRuntime = installed.context;

  const approve = async (credentials: StoredCredentials, artifactId: string) => {
    const executor = createCliActionExecutorFromCredentials({ credentials, machineId: home.machineId });
    return await executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
      { surface: 'rpc', authority: 'present_user', actionCaller: { kind: 'host' }, serverIdentityId: home.serverId });
  };
  const run = async (credentials: StoredCredentials, input: Readonly<{ sessionId?: string; profileId: string; providerCreditId?: string }>,
    person = credentials, requestId = randomUUID()): Promise<{ result: ActionExecuteResult; artifactId?: string }> => {
    let artifactId: string | undefined;
    const onApprovalRequested: CliApprovalRequestedHandler = async id => { artifactId = id; return await approve(person, id); };
    const executor = createCliActionExecutorFromCredentials({ credentials, machineId: home.machineId,
      actionsSettingsProvider: policy, onApprovalRequested });
    const result = await runWithServerHttpBaseUrl(home.baseUrl, () => executor.execute(actionId,
      { ...input, machineId: home.machineId, serviceId: `${service.pluginId}/${service.localId}`, sourceSnapshotFetchedAtMs: 1 },
      { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: requestId, serverIdentityId: home.serverId }));
    return { artifactId, result };
  };
  const own = { sessionId: requester.sessionId, profileId: 'work', providerCreditId: namedCredit.guest };
  const refusal = { ok: false, errorCode: 'connected_service_quota_recovery_credit_unavailable' };
  const debits = async () => (await readFile(providerCalls, 'utf8')).split('\n').filter(line => line.startsWith('debit:'));
  const readApproval = async (artifactId: string) => {
    const result = await createCliActionExecutorFromCredentials({ credentials: guestCredentials, machineId: home.machineId })
      .execute('approval.request.get', { artifactId }, { surface: 'cli', actionCaller: { kind: 'host' } });
    if (!result.ok) throw new Error('Missing quota reset approval receipt');
    return ApprovalRequestGetResultV1Schema.parse(result.result).request;
  };
  return {
    approve, cleanup, custodianCredentials, debits, guest, guestCredentials, home, installed, namedCredit, own, pat, providerCalls,
    readApproval, refusal, requester, run, runtime,
    armReleaseFailure() { failNextGuestRuntimeRelease = true; },
    isReleaseFailureArmed: () => failNextGuestRuntimeRelease,
  };
}

it('uses the approved requester Session and spends only its exact Connected Account credit on a shared Machine', async () => {
  const { approve, armReleaseFailure, cleanup, custodianCredentials, debits, guest, guestCredentials, home, installed,
    isReleaseFailureArmed, namedCredit, own, pat, providerCalls, readApproval, refusal, requester, run } = await createConnectedResetFixture();
  for (const input of [{ ...own, profileId: 'custodian-only', providerCreditId: namedCredit.other },
    { ...own, profileId: 'missing-profile', providerCreditId: namedCredit.other }, { ...own, sessionId: undefined },
    { ...own, providerCreditId: undefined }]) {
    expect((await run(guestCredentials, input)).result).toMatchObject(refusal);
  }
  for (const sessionId of [installed.sessionId, randomUUID()]) {
    expect((await run(guestCredentials, { ...own, sessionId })).result)
      .toMatchObject({ ok: false, errorCode: 'requester_session_not_current' });
    expect(await debits()).toEqual([]);
  }
  expect((await run({ token: pat.token, encryption: null, credentialProvenance: 'api_token' }, own, guestCredentials)).result)
    .toMatchObject({ ok: false });
  expect(await readFile(providerCalls, 'utf8')).toBe('');
  const spent = await run(guestCredentials, own);
  expect(spent.artifactId).toBeDefined();
  expect(spent.result).toMatchObject({ ok: true, result: { receipt: { status: 'consumed', providerCreditId: namedCredit.guest } } });
  const firstDebitCalls = await readFile(providerCalls, 'utf8');
  expect(firstDebitCalls).toContain(`inventory:${namedCredit.guest}:1\ndebit:${namedCredit.guest}\n`);
  expect(firstDebitCalls).toContain(`inventory:${namedCredit.guest}:0\n`);
  const admittedApproval = await readApproval(spent.artifactId!);
  expect(admittedApproval).toMatchObject({ status: 'executed', actionId,
    // A finished reset still says which Account it was for and what it used.
    actionArgs: { profileId: 'work', spends: 'one', limitCreditId: namedCredit.guest },
    executionOriginV1: { accountId: guest.id, machineId: home.machineId }, execution: { ok: true } });
  await approve(guestCredentials, spent.artifactId!);
  expect((await readApproval(spent.artifactId!)).execution).toEqual(admittedApproval.execution);
  expect(await readFile(providerCalls, 'utf8')).toBe(firstDebitCalls);
  expect((await run(guestCredentials, own)).result).toMatchObject({ ok: true, result: {
    receipt: { status: 'consumed', providerCreditId: namedCredit.guest },
  } });
  expect(await debits()).toEqual([`debit:${namedCredit.guest}`]);
  const beforeStoppedReplay = await readFile(providerCalls, 'utf8');

  await requester.retire();
  await db.session.update({ where: { id: requester.sessionId }, data: { active: false } });
  await approve(guestCredentials, spent.artifactId!);
  expect((await readApproval(spent.artifactId!)).execution).toEqual(admittedApproval.execution);
  expect(await readFile(providerCalls, 'utf8')).toBe(beforeStoppedReplay);
  const stoppedRetry = await run(guestCredentials, own);
  expect(stoppedRetry.result).toMatchObject({
    ok: false, errorCode: 'connected_service_quota_recovery_credit_not_available',
  });
  expect(await readFile(providerCalls, 'utf8')).toBe(`${beforeStoppedReplay}inventory:${namedCredit.guest}:0\n`);
  expect(await debits()).toEqual([`debit:${namedCredit.guest}`]);

  const cleanupDiagnostic = vi.spyOn(logger, 'warn');
  cleanup.push(() => { cleanupDiagnostic.mockRestore(); });
  armReleaseFailure();
  const stoppedSpend = await run(guestCredentials, {
    ...own, profileId: 'stopped-work', providerCreditId: namedCredit.stoppedGuest,
  });
  expect(await debits()).toEqual([`debit:${namedCredit.guest}`, `debit:${namedCredit.stoppedGuest}`]);
  expect(isReleaseFailureArmed()).toBe(false);
  expect(stoppedSpend.result).toMatchObject({
    ok: true, result: { receipt: { status: 'consumed', providerCreditId: namedCredit.stoppedGuest } },
  });
  expect(cleanupDiagnostic).toHaveBeenCalledWith('[DAEMON] Connected Account recovery credit requester retirement incomplete');

  const ownerPerson: StoredCredentials = { ...custodianCredentials, token: home.token };
  expect((await run(custodianCredentials, { profileId: 'work', providerCreditId: namedCredit.custodian }, ownerPerson)).result)
    .toMatchObject({ ok: true, result: { receipt: { status: 'consumed', providerCreditId: namedCredit.custodian } } });
  expect(await debits()).toEqual([
    `debit:${namedCredit.guest}`, `debit:${namedCredit.stoppedGuest}`, `debit:${namedCredit.custodian}`,
  ]);
}, 60_000);

it('uses the signed guest Agent Session credit after a person approves on the shared Machine', async () => {
  const { approve, cleanup, debits, guest, guestCredentials, home, namedCredit, own, providerCalls,
    readApproval, refusal, requester, runtime } = await createConnectedResetFixture();
  const { sessionId, tracked } = requester;
  // Bring the published Session online through the same authenticated transport and
  // acknowledged activity event as the Session runner.
  const publisher = createSessionSocketTransport({ token: guestCredentials.token, serverUrl: home.baseUrl,
    machineId: home.machineId, sessionId });
  cleanup.push(() => publisher.transport.disconnect({ intentional: true }));
  await publisher.transport.connect();
  const activity = await publisher.socket.timeout(10_000).emitWithAck(SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, {
    sessionId, mutationId: randomUUID(), snapshot: { state: 'idle', activeCount: 0 },
  });
  expect(activity).toMatchObject({ status: expect.stringMatching(/^(applied|unchanged)$/) });
  await runWithServerHttpBaseUrl(home.baseUrl, () => ensureCliActionPolicySettings(guestCredentials, home.baseUrl));

  const processIdentity = await readCurrentProcessIdentity();
  if (processIdentity?.processStartTimeMs === undefined) throw new Error('Missing fixture runner process identity');
  const runner = { pid: processIdentity.pid, processStartTimeMs: processIdentity.processStartTimeMs,
    processCommandHash: hashProcessCommand(processIdentity.command), snapshotIdentity: 'snapshot:connected-quota-fixture' };
  const authority = { ...await createAgentRuntimeDaemonServiceAuthorityFixture({ happyHomeDir: configuration.happyHomeDir, runner }), sessionId };
  const published = await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: runtime.controlPort });
  Object.assign(tracked, {
    processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
    runnerAgentSourceCustodyV1: authority.retainedAgent.sourceCustody,
    runnerAgentInvocationContext: { cwd: home.baseDir, environment: {}, providerBindingActive: false },
    agentRuntimeDaemonServiceAuthorityFilePath: published.path, agentRuntimeDaemonServiceCapabilityHash: published.capabilityDigest,
  });
  await writeSessionMarker({ trackingKey: tracked.trackingKey, happySessionId: sessionId, pid: runner.pid, startedBy: 'daemon',
    processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
    runnerAgentSourceCustodyV1: authority.retainedAgent.sourceCustody, agentRuntimeDaemonServiceAuthorityFilePath: published.path });
  const witness = projectAgentRuntimeDaemonServiceTurnWitnessV1({
    turnId: randomUUID(), inputId: randomUUID(), userMessageSeq: 1, userMessageSeqs: [1], callerPermissionMode: 'default',
    agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
  });
  const dispatch = (operation: AgentRuntimeDaemonServiceRequestV1['operation']) =>
    dispatchCurrentAgentRuntimeDaemonServiceRequest({ authority, createRequest: token => ({ v: 1, context: { token, sessionId }, operation }) });
  expect(await dispatch({ kind: 'turn.admission.authorize', requestId: randomUUID(), witness }))
    .toMatchObject({ ok: true, result: { kind: 'turn.admission', status: 'admitted' } });
  const ask = async (target: typeof own) => {
    const result = await dispatch({ kind: 'action.execute', surface: 'agent', actionId, requestId: randomUUID(), witness,
      input: { ...target, machineId: home.machineId, serviceId: `${service.pluginId}/${service.localId}`, sourceSnapshotFetchedAtMs: 1 } });
    if (!result.ok || result.result.kind !== 'action.execution' || !result.result.outcome.ok) {
      throw new Error(`The signed Session could not request approval: ${JSON.stringify(result)}`);
    }
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(result.result.outcome.result);
    expect(await readApproval(artifactId)).toMatchObject({ status: 'open', actionId,
      executionOriginV1: { accountId: guest.id, machineId: home.machineId, surface: 'agent',
        caller: { kind: 'session', sessionId } } });
    return artifactId;
  };
  const foreign = await ask({ ...own, profileId: 'custodian-only', providerCreditId: namedCredit.other });
  expect(await readFile(providerCalls, 'utf8')).toBe('');
  await approve(guestCredentials, foreign);
  expect(await readApproval(foreign)).toMatchObject({ status: 'failed', execution: refusal });
  expect(await readFile(providerCalls, 'utf8')).toBe('');

  const exact = await ask(own);
  expect(await readFile(providerCalls, 'utf8')).toBe('');
  await approve(guestCredentials, exact);
  const settled = await readApproval(exact);
  expect(settled).toMatchObject({ status: 'executed', execution: {
    ok: true, result: { receipt: { status: 'consumed', providerCreditId: namedCredit.guest } },
  } });
  expect(await debits()).toEqual([`debit:${namedCredit.guest}`]);
  await approve(guestCredentials, exact);
  expect((await readApproval(exact)).execution).toEqual(settled.execution);
  expect(await debits()).toEqual([`debit:${namedCredit.guest}`]);
}, 60_000);

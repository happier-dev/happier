import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import axios from 'axios';

import { expect, it, onTestFinished, vi } from 'vitest';
import { ProviderConnectionIdSchema, ProviderSettingsV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolveProviderManagedRuntimeFromContributionV1 } from '@happier-dev/protocol/providers/contributions';
import { DaemonProviderModelProjectionRequestV1Schema } from '@happier-dev/protocol/rpc/providers';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import type { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';

import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import type { TrackedSession } from '@/daemon/types';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { createRuntimeProviderSpawnAuthorizationAttempt } from '@/providers/spawn/authorize';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { attestRetainedManagedProvider } from '@/plugins/runtime/composition/retainedProviderAssembly';
import { readRetainedFirstPartyDevelopmentManifest, resolveRetainedFirstPartyDevelopmentRoot } from '@/plugins/runtime/retainedPluginSourceAttestation';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { readPluginRegistryCommitRecord, replacePluginRegistryCommitRecord } from '@/plugins/store/registry/commitRecord';
import { persistInstallationStateRevision, readInstallationStateRevision } from '@/plugins/store/registry/generationStore';
import { createSessionBrokerApplicationEvidence } from '@/providers/broker/sessionBrokerApplicationEvidence';
import { proveManagedProviderRequestBinding } from '@/plugins/runtime/invocation/services/managedProviderRequestOutage';
import { configuration } from '@/configuration';
import { setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests,
  commitActiveProviderConnectionsCatalog, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { AgentRuntimeDaemonServiceRequestV1Schema, type AgentRuntimeDaemonServiceRequestV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { RunnerDaemonManagedProviderBootstrapV1Schema, decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { createRunnerManagedProviderConsumerAccess } from '@/agent/runtime/session/process/runnerManagedProviderConsumerAccess';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { prepareRunnerDaemonPluginServices } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { requestDaemonSelfRestart } from '@/daemon/lifecycle/requestDaemonSelfRestart';
import { adoptSessionsFromMarkers } from '@/daemon/reattach';
import { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions } from '@/daemon/processSupervision/sessionRunnerRespawnDescriptor';
import { hashProcessCommand, type DaemonSessionMarker } from '@/daemon/sessionRegistry';
import type { startDaemonControlServer } from '@/daemon/controlServer';

import { startDaemonSessionControlRuntime } from './startDaemonSessionControlRuntime';
import { brokerOpenFailureCases, openRefusedAccountConnectionBroker } from '@/providers/broker/accountConnectionClient.testkit';
import { logger } from '@/ui/logger';
import { AgentRuntimeDaemonServiceResponseV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { prepareRequesterSessionBootstrap, type RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/createRequesterSessionRuntimeContext';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';

vi.mock('node:fs/promises', { spy: true });

const boundary = vi.hoisted(() => ({
  controlInput: null as Parameters<typeof startDaemonControlServer>[0] | null,
  machineRpc: vi.fn<typeof callExactMachineRpc>(),
}));
vi.mock('@/session/transport/rpc/machineRpc', () => ({ callExactMachineRpc: boundary.machineRpc }));

// Replace only the loopback HTTP listener. The production dispatcher, runner
// authority, Provider admission, registry and connected-account custody stay real.
vi.mock('@/daemon/controlServer', () => ({
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.controlInput = input;
    return { port: 43129, stop: async () => {} };
  },
}));

it.each([
  { placement: 'local', failureReason: undefined }, { placement: 'peer', failureReason: undefined },
  { placement: 'local', failureReason: undefined, requesterAccountId: 'guest' },
  { placement: 'peer', failureReason: 'broker_open_refused', requesterAccountId: 'guest' },
  ...brokerOpenFailureCases.map(failureReason => ({ placement: 'peer', failureReason })),
] satisfies readonly { placement: 'local' | 'peer'; failureReason?: typeof brokerOpenFailureCases[number]; requesterAccountId?: string }[])(
  'prepares a titled $placement gateway (requester $requesterAccountId, refusal $failureReason) through real runner dispatch',
  async ({ placement, failureReason, requesterAccountId }) => {
  await withConfiguredDaemonTestHome({ prefix: 'runner-shared-gateway-', env: {
    HAPPIER_ACCOUNT_SETTINGS_MODE: 'never',
    HAPPIER_SERVER_URL: 'https://home.test',
    HAPPIER_LOCAL_SERVER_URL: undefined,
    HAPPIER_ACTIVE_SERVER_ID: 'provider-fixture',
  } }, async ({ homeDir }) => {
    const channel = await createRequesterCurrentnessSocketHarness();
    onTestFinished(() => channel.close());
    const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'),
      happyHomeDir: homeDir, controller: requesterAccountId ? pluginReloadController : createPluginReloadController(),
      physicalGateway: true, probeCatalog: placement === 'peer' });
    const issued = vi.spyOn(fixture.gateway!.requestAuthRegistry, 'activate');
    onTestFinished(() => issued.mockRestore());
    let runtime: Awaited<ReturnType<typeof startDaemonSessionControlRuntime>> | undefined;
    let requester: RequesterSessionRuntimeContext | null = null;
    let replacementController: ReturnType<typeof createPluginReloadController> | undefined;
    const connectedServiceRuntimeRegistry = new ConnectedServiceRuntimeRegistry();
    let brokerAttempted = false;
    let brokerRequesterSource: { homeId?: string; accountId?: string; connectionId: string } | undefined;
    let machineHomeId = 'home';
    let requesterGrantRevoked = false;
    let requesterCatalogUnreachable = false;
    let requesterCatalogReads = 0;
    const warning = vi.spyOn(logger, 'warnLocalFile');
    try {
      const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.fixture`;
      const requesterCredentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: requesterAccountId })).toString('base64url')}.fixture`, encryption: null };
      const machineId = placement === 'peer' ? 'peer-worker' : fixture.machineId;
      const base = ProviderSettingsV1Schema.parse({ ...fixture.providerSettings, machineGrants: [],
        connections: fixture.providerSettings.connections.map(connection => ({ ...connection,
          gatewayPlacement: requesterAccountId && placement === 'local'
            ? { kind: 'sessionMachine' } : { kind: 'machine', machineId: fixture.machineId } })),
      });
      const resolved = resolveProviderConnectionForMachine({ connectionId: 'run-gateway', machineId,
        providerSettings: base, registry: fixture.contributes, dnsEvidenceByEndpointUrl: new Map() });
      if (resolved.status !== 'resolved') throw new Error('Expected Gateway configuration');
      const settings = ProviderSettingsV1Schema.parse({ ...base, machineGrants: [...new Set([machineId, fixture.machineId])].map(id => ({
        v: 1, connectionId: 'run-gateway', machineId: id, confirmedAt: 1,
        connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
        endpointSetFingerprint: resolved.record.endpointSetFingerprint,
      })) });
      const snapshot = { ...fixture.snapshot, scopeKey: resolveAccountSettingsScopeKeyForToken(token),
        providerConnectionsCatalog: { status: 'ready' as const, revision: 2, catalog: splitProviderSettingsV1(settings).catalog } };
      const emptyCatalog = { status: 'ready' as const, revision: 2,
        catalog: splitProviderSettingsV1(ProviderSettingsV1Schema.parse({ ...settings, connections: [], machineGrants: [] })).catalog };
      setActiveAccountSettingsSnapshot(requesterAccountId ? { ...snapshot, providerConnectionsCatalog: emptyCatalog } : snapshot);
      const hubModels = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId,
        happyHomeDir: homeDir, featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => snapshot,
        acquireRuntimeLease: async () => {
          const lease = fixture.gateway!.controller.tryAcquireRuntimeRegistry();
          if (!lease) throw new Error('Expected real Gateway registry');
          return lease;
        },
        resolveManagedPurposeBindingIntent: fixture.gateway!.purposeBindingOwner.resolveBindingIntent,
        modelSettingsMutation: async (): Promise<never> => { throw new Error('Unexpected model mutation'); },
      });
      boundary.machineRpc.mockImplementation(async request => {
        expect(request.machineId).toBe(fixture.machineId);
        return await hubModels.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse(request.request));
      });
      // Live c22 rejected scope.operationClaimId:too_big: the producer embedded
      // source custody and shared placement in JSON. A valid Session id must not
      // make that opaque claim exceed the strict runner protocol's ID boundary.
      const sessionId = `runner-shared-gateway-${'session'.repeat(24)}`;
      // Session metadata is read through Home before Provider admission. Keep
      // that external boundary real-shaped while the admission owner stays real.
      onTestFinished(installAxiosRequestMethodAdapter());
      const home = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
        const path = new URL(String(url)).pathname;
        if (path === `/v2/sessions/${sessionId}`) {
          expect(options?.headers?.Authorization).toBe(`Bearer ${requesterAccountId ? requesterCredentials.token : token}`);
          return { status: 200, data: {
            session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', dataEncryptionKey: null,
              ...(requesterAccountId ? { ownerAccountId: requesterAccountId } : {}),
              metadata: JSON.stringify(createTestMetadata({ machineId, path: homeDir })), share: null }),
          } };
        }
        if (path === '/v1/account/profile') return { status: 200, data: { id: requesterAccountId } };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path.startsWith('/v4/connect/qualified/')) {
          expect(options?.headers?.Authorization).toBe(`Bearer ${requesterCredentials.token}`);
          const ref = fixture.gateway!.purposeBindings.bindings[0]!.target.account;
          const authentication = { authenticationModeId: 'manual', revisionSemantics: 'revisioned',
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null };
          if (path === '/v4/connect/qualified/accounts') return { status: 200, data: {
            service: ref.service, accounts: [{ ref, ...authentication, status: 'connected', configurationReady: true, scopes: [] }],
          } };
          if (path === '/v4/connect/qualified/credential') return { status: 200, data: { ref, ...authentication,
            metadata: { scopes: [] }, content: { t: 'plain', v: { v: 1, values: { token: 'requester-upstream-fixture' } } },
          } };
          if (path === '/v4/connect/qualified/configuration') return { status: 404, data: null };
        }
        if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) {
          expect(options?.headers?.Authorization).toBe(`Bearer ${requesterCredentials.token}`);
          requesterCatalogReads += 1;
          if (requesterCatalogUnreachable) throw Object.assign(new Error('Home is unreachable'), { code: 'ECONNREFUSED' });
          const observed = requesterGrantRevoked ? { ...settings, machineGrants: [] } : settings;
          return { status: 200, data: { status: 'present', revision: requesterGrantRevoked ? 4 : 2,
            content: { t: 'plain', v: splitProviderSettingsV1(observed).catalog } } };
        }
        if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
          recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
        } };
        throw new Error(`Unexpected Gateway Home read: ${path}`);
      });
      onTestFinished(() => home.mockRestore());
      const createRequesterBootstrap = async () => {
        if (!requesterAccountId) throw new Error('Expected a requester Account');
        const prepared = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials: requesterCredentials,
          attribution: { serverId: configuration.activeServerId, accountId: requesterAccountId, machineId, installationId: 'shared-gateway-installation' },
          machineAdmission: { actorAccountId: requesterAccountId, custodianAccountId: 'account', role: 'use' },
          boundary: { serverId: configuration.activeServerId, serverHttpBaseUrl: configuration.apiServerUrl, happyHomeDir: homeDir },
          homeServerIdentityId: 'home', boundSessionId: sessionId, verifyMachineAdmissionCurrent: async () => true });
        if (!prepared) throw new Error('Expected admitted requester Session');
        onTestFinished(prepared.cleanupOnFailure);
        await channel.settleTransport();
        return prepared.admitted;
      };
      const requesterBootstrap = requesterAccountId ? await createRequesterBootstrap() : null;
      if (requesterBootstrap) {
        const context = requesterBootstrap.savedSecretOperationContext;
        expect(await context.commitProviderConnectionsCatalog({ expectedSettingsVersion: context.readSnapshot()!.settingsVersion,
          catalog: snapshot.providerConnectionsCatalog })).toBe(true);
      }
      const selection = { agentTargetKey: fixture.agentTargetKey,
        providerConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), modelId: 'example' };
      const authorized = await createRuntimeProviderSpawnAuthorizationAttempt({
        selection: { v: 1, updatedAt: 1, ref: selection }, runtimeModelDescriptor: { id: 'example', name: 'Example' },
        machineId, agentTargetKey: fixture.agentTargetKey, agentId: fixture.agentId,
        readModelProjection: request => hubModels.projectModels(request),
        lease: fixture.lease, getAccountSettingsSnapshot: requesterBootstrap ? requesterBootstrap.savedSecretOperationContext.readSnapshot : () => snapshot,
        ...(requesterBootstrap ? { savedSecretOperationContext: requesterBootstrap.savedSecretOperationContext } : {}),
        materializationBaseDir: join(homeDir, 'providers'), sessionId,
        managedPurposeBindingSnapshot: fixture.gateway!.purposeBindings,
      });
      expect(authorized, JSON.stringify(authorized)).toMatchObject({ ok: true });
      if (!authorized.ok) throw new Error('Expected real Provider admission');
      const metadata = authorized.attempt.authorization.sessionBindingMetadata;
      authorized.attempt.cleanupOnFailure();
      const basis = metadata.runtimeBindingBasis;
      if (!basis || basis.deployment.kind !== 'managedLocal') throw new Error('Expected real managed runtime basis');
      const mismatched = Promise.resolve(fixture.lease.registry.createManagedProviderRuntimeInvocationServices?.({
        identity: basis.deployment.implementationIdentity,
        purposeBindings: basis.deployment.purposeBindings,
        sharedGateway: { homeId: 'home', accountId: 'account', connectionId: basis.connectionId,
          machineId: fixture.machineId, consumerId: sessionId },
        operationClaim: { kind: 'sessionDemand', sessionId,
          runtimeBindingBasis: { ...basis, deployment: { ...basis.deployment,
            managedRuntime: { ...basis.deployment.managedRuntime, requestAuthUses: [] } } },
          bindSessionCustody: async () => { throw new Error('Unexpected unshared custody'); },
        },
        signal: new AbortController().signal, isCurrent: () => true,
      }));
      onTestFinished(() => mismatched.then(services => services?.cleanup(), () => undefined));
      // Presentation-only changes are accepted below; changed request-auth
      // authority must still refuse before a gateway consumer is acquired.
      await expect(mismatched).rejects.toMatchObject({ code: 'plugin_services_managed_provider_authority_unavailable' });
      const retainedAgent = fixture.lease.registry.agentRuntimesByAgentId.get(fixture.agentId)?.sessionRunnerFactoryBinding;
      if (!retainedAgent) throw new Error('Expected the admitted Agent runner binding');
      const processCommand = `happier ${fixture.agentId} --happy-starting-mode remote --started-by daemon --existing-session ${sessionId}`;
      const runner = { pid: process.pid, processStartTimeMs: 1717171717000,
        processCommandHash: hashProcessCommand(processCommand), snapshotIdentity: 'version:fixture' };
      let tracked: TrackedSession = {
        trackingKey: legacyPidSessionTrackingKey(runner.pid), pid: runner.pid, sessionRunnerPid: runner.pid, startedBy: 'daemon', happySessionId: sessionId,
        processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
        runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
        runnerAgentInvocationContext: { cwd: homeDir, environment: {}, providerBindingActive: true },
        ...(requesterBootstrap ? { requesterWorkAttributionV1: requesterBootstrap.attribution } : {}),
        spawnOptions: { directory: homeDir,
          backendTarget: { kind: 'backend', backendId: fixture.agentId, sourceKind: 'built_in' },
          modelSelection: { v: 1, updatedAt: 1, ref: selection }, providerBindingMetadataV1: metadata },
      };
      let trackedSessionsByKey = new Map([[tracked.trackingKey, tracked]]);
      const startControl = (pluginRuntimeController: ReturnType<typeof createPluginReloadController>) =>
        startDaemonSessionControlRuntime({
        machineId, serverId: configuration.activeServerId,
        pluginRuntimeController,
        serverBaseUrl: configuration.apiServerUrl, externalActionAccountId: 'account',
        credentials: { token, encryption: null }, api: {} as never,
        daemonSessionMutationCustody: {
          stageTranscriptMessage: async () => { throw new Error('Unexpected transcript write'); },
          stageTranscriptEvent: async () => ({ persisted: true, delivered: true }),
        },
        connectedServicesMaterializationBaseDir: join(homeDir, 'connected-services'),
        getConnectedServiceRefreshCoordinator: () => null, getConnectedServiceQuotasCoordinator: () => null,
        trackedSessionsByKey, connectedServiceRuntimeRegistry,
        ...(requesterBootstrap ? { resolveRequesterSessionRuntimeContext: async () => requester,
          managedProviderOperationAuthority: fixture.gateway!.operationAuthority,
          projectProviderModelsForAccount: hubModels.projectModelsForAccount } : {}),
        spawnAwaiterByKey: new Map(),
        spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(), getApiMachineForSessions: () => null,
        spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(), connectedServicesRestartRequestedSessions: new Set(),
        beforeShutdown: () => {}, onHappySessionWebhook: async () => {}, requestShutdown: () => {}, processEnv: {},
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: machineHomeId, machineId }),
        ...(placement === 'peer' ? { openAccountConnectionProviderBrokerAccess: async (request, brokerRequester) => {
          brokerRequesterSource = { homeId: brokerRequester?.homeId, accountId: brokerRequester?.bootstrap.attribution.accountId, connectionId: request.connectionId };
          brokerAttempted = true;
          if (failureReason) return await openRefusedAccountConnectionBroker(request, failureReason);
          throw new Error('No broker effect during preparation');
        } } : {}),
      });
      runtime = await startControl(fixture.gateway!.controller);
      const startRequester = async (admitted: NonNullable<typeof requesterBootstrap>, control: typeof runtime) => {
        if (!control) throw new Error('Expected daemon runtime');
        requester = await createRequesterSessionRuntimeContext({ bootstrap: admitted,
          providerAccountUsageStore: createProviderAccountUsageStore(),
          activeServerDir: configuration.activeServerDir, connectedServicesMaterializationBaseDir: join(homeDir, 'connected-services'),
          resolveQualifiedConnectedAccountV4Support: () => 'advertised',
          coordinatorInput: { machineId, machineIdProvider: () => machineId, runtimeId: 'shared-gateway-test',
            happyHomeDir: homeDir, logger, processEnv: { HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0' },
            trackedSessionsByKey, connectedServiceRuntimeRegistry,
            connectedServiceAuthGroupPreTurnSwitchCoordinator: control.connectedServiceAuthGroupPreTurnSwitchCoordinator },
        });
        if (!requester) throw new Error('Expected requester runtime');
        tracked.requesterSessionRuntimeContext = requester;
      };
      if (requesterBootstrap) await startRequester(requesterBootstrap, runtime);
      const initialServices = boundary.controlInput?.agentRuntimeDaemonServices;
      if (!initialServices) throw new Error('Expected production runner service dispatcher');
      let services = initialServices;
      const request = AgentRuntimeDaemonServiceRequestV1Schema.parse({ v: 1,
        context: { token: 'c'.repeat(43), sessionId },
        operation: { kind: 'plugin_services.prepare_v1', requestId: 'gateway-prepare', invocationId: 'gateway-invocation' },
      });
      if (placement === 'peer') {
        // Missing the real hub forwarding must refuse preparation. A following
        // delivery uses the restored transport and must not retain that failure.
        boundary.machineRpc.mockRejectedValueOnce(Object.assign(new Error('RPC_METHOD_NOT_FOUND'), { code: 'RPC_METHOD_NOT_FOUND' }));
        const miswired = await services.dispatch(request, { sessionId, runner, retainedAgent,
          invocationContext: tracked.runnerAgentInvocationContext!, trackedSession: tracked, isCurrent: async () => true });
        expect(miswired).toMatchObject({ ok: false, error: { cause: { stage: 'managed_provider' } } });
      }
      const peerAdmissions = placement === 'peer' && requesterAccountId ? vi.spyOn(logger, 'infoFile') : undefined;
      if (peerAdmissions) onTestFinished(() => peerAdmissions.mockRestore());
      const projectionRpcCount = boundary.machineRpc.mock.calls.length;
      const prepared = await services.dispatch(request, { sessionId, runner, retainedAgent,
        invocationContext: tracked.runnerAgentInvocationContext!, trackedSession: tracked, isCurrent: async () => true });
      expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true });
      if (placement === 'local' && requesterAccountId) {
        expect(boundary.machineRpc.mock.calls.length).toBe(projectionRpcCount);
      }
      if (!prepared.ok || prepared.result.kind !== 'plugin_services.result_v1') throw new Error('Expected prepared services');
      const preparedSnapshot = decodeRunnerDaemonPluginServiceWireValueV1(prepared.result.value);
      if (!preparedSnapshot || typeof preparedSnapshot !== 'object' || Array.isArray(preparedSnapshot) || !('managedProvider' in preparedSnapshot)) throw new Error('Expected managed Provider bootstrap');
      const parsedBootstrap = RunnerDaemonManagedProviderBootstrapV1Schema.safeParse(preparedSnapshot.managedProvider);
      expect(parsedBootstrap.success, JSON.stringify(parsedBootstrap)).toBe(true);
      if (!parsedBootstrap.success) throw new Error('Expected valid managed Provider bootstrap');
      const bootstrap = parsedBootstrap.data;
      expect(bootstrap.scope.runtimeBindingBasis).toStrictEqual(basis);
      const wrongClaim = await services.dispatch(AgentRuntimeDaemonServiceRequestV1Schema.parse({
        v: 1, context: request.context,
        operation: { kind: 'plugin_services.managed_provider.start_v1', requestId: 'gateway-wrong-claim',
          invocationId: 'gateway-invocation', retained: { v: 1,
            scope: { ...bootstrap.scope, operationClaimId: 'different-claim' }, custody: bootstrap.custody,
            providerPluginHardRevocationRevisionAtAdmission: bootstrap.providerPluginHardRevocationRevisionAtAdmission } },
      }), { sessionId, runner, retainedAgent, invocationContext: tracked.runnerAgentInvocationContext!,
        trackedSession: tracked, isCurrent: async () => true });
      expect(wrongClaim).toMatchObject({ ok: false, error: {
        code: 'plugin_services_managed_provider_retention_mismatch',
        cause: { code: 'managed_provider_retention_scope_operation_claim_id', stage: 'dispatch' } } });
      if (failureReason) {
        const refused = await services.dispatch(AgentRuntimeDaemonServiceRequestV1Schema.parse({
          v: 1, context: request.context,
          operation: { kind: 'plugin_services.managed_provider.start_v1', requestId: 'gateway-start-refused',
            invocationId: 'gateway-invocation', retained: { v: 1, scope: bootstrap.scope, custody: bootstrap.custody,
              providerPluginHardRevocationRevisionAtAdmission: bootstrap.providerPluginHardRevocationRevisionAtAdmission } },
        }), { sessionId, runner, retainedAgent, invocationContext: tracked.runnerAgentInvocationContext!,
          trackedSession: tracked, isCurrent: async () => true });
        expect(refused).toMatchObject({ ok: false });
        if (peerAdmissions) {
          const attempts = peerAdmissions.mock.calls.flatMap(([label, detail]) =>
            label === '[PROVIDER] Spawn authorization phase' && detail && typeof detail === 'object' && 'authorizationId' in detail
              ? [detail.authorizationId] : []);
          expect(new Set(attempts).size).toBe(1);
        }
        if (requesterAccountId) expect(brokerRequesterSource).toEqual({ homeId: 'home', accountId: requesterAccountId, connectionId: 'run-gateway' });
        expect(AgentRuntimeDaemonServiceResponseV1Schema.parse(refused)).toEqual(refused);
        if (failureReason === 'admission_refused') {
          expect(refused).toMatchObject({ error: { cause: { code: 'session_not_active' } } });
        }
        expect(JSON.stringify(refused)).not.toContain(failureReason);
        const records = warning.mock.calls.flatMap(([label]) => {
          try { return [JSON.parse(label) as { kind?: string; reason?: string }]; } catch { return []; }
        });
        for (const kind of ['runner_managed_provider_start_refused', 'runner_plugin_services_dispatch_refused']) {
          expect.soft(records.filter(record => record.kind === kind)).toContainEqual(expect.objectContaining({ kind, reason: failureReason,
            ...(failureReason === 'admission_refused' ? { admissionReasonCode: 'session_not_active' } : {}),
            ...(failureReason === 'broker_open_refused' ? { admissionReasonCode: 'broker_unavailable' } : {}),
            ...(failureReason === 'endpoint_discovery_failed' ? { httpStatus: 403, discoveryCause: 'http_response' } : {}),
          }));
        }
        expect(warning.mock.calls.filter(([label]) => label === '[ProviderBroker] Account connection open refused')).toEqual([
          ['[ProviderBroker] Account connection open refused', { reason: failureReason,
            ...(failureReason === 'admission_refused' ? { admissionReasonCode: 'session_not_active' } : {}),
            ...(failureReason === 'broker_open_refused' ? { admissionReasonCode: 'broker_unavailable' } : {}),
            ...(failureReason === 'endpoint_discovery_failed' ? { httpStatus: 403, discoveryCause: 'http_response' } : {}),
          }],
        ]);
        expect(JSON.stringify(records)).not.toContain('do-not-log');
        return;
      }
      if (placement === 'peer') {
        expect(commitActiveProviderConnectionsCatalog({ scopeKey: snapshot.scopeKey,
          lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), catalog: {
          status: 'ready', revision: 3, catalog: splitProviderSettingsV1(ProviderSettingsV1Schema.parse({
            ...settings, machineGrants: settings.machineGrants.filter(grant => grant.machineId !== machineId),
          })).catalog,
        } })).toBe(true);
        const revoked = await services.dispatch(AgentRuntimeDaemonServiceRequestV1Schema.parse({
          v: 1, context: request.context,
          operation: { kind: 'plugin_services.managed_provider.start_v1', requestId: 'gateway-revoked',
            invocationId: 'gateway-invocation', retained: { v: 1, scope: bootstrap.scope, custody: bootstrap.custody,
              providerPluginHardRevocationRevisionAtAdmission: bootstrap.providerPluginHardRevocationRevisionAtAdmission } },
        }), { sessionId, runner, retainedAgent, invocationContext: tracked.runnerAgentInvocationContext!,
          trackedSession: tracked, isCurrent: async () => true });
        // Observe the policy effect, independently of diagnostic presentation.
        expect(revoked, JSON.stringify(revoked)).toMatchObject({ ok: false });
        expect(brokerAttempted).toBe(false);
        return;
      }
      const admissionPhases = requesterBootstrap ? vi.spyOn(logger, 'infoFile') : undefined;
      if (admissionPhases) onTestFinished(() => admissionPhases.mockRestore());
      const started = await services.dispatch(AgentRuntimeDaemonServiceRequestV1Schema.parse({
        v: 1, context: request.context,
        operation: { kind: 'plugin_services.managed_provider.start_v1', requestId: 'gateway-start',
          invocationId: 'gateway-invocation', retained: { v: 1, scope: bootstrap.scope,
            custody: bootstrap.custody,
            providerPluginHardRevocationRevisionAtAdmission: bootstrap.providerPluginHardRevocationRevisionAtAdmission } },
      }), { sessionId, runner, retainedAgent, invocationContext: tracked.runnerAgentInvocationContext!,
        trackedSession: tracked, isCurrent: async () => true });
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
      // The shared gateway reports a refusal with the capability of the Session that asked, so the daemon knows whose it was.
      const { capability } = JSON.parse(await readFile((await issued.mock.results.at(-1)!.value).path, 'utf8')) as { capability: string };
      expect(fixture.gateway!.requestAuthRegistry.authenticate(capability)).toMatchObject({ modelSourceSessionId: sessionId });
      if (admissionPhases) {
        // The isolated requester's already-admitted destination must not
        // depend on a second catalog/activation/model admission.
        expect.soft(admissionPhases.mock.calls.filter(([label]) => label === '[PROVIDER] Spawn authorization phase'))
          .toHaveLength(0);
      }
      if (requesterBootstrap) {
        const retained = { v: 1 as const, scope: bootstrap.scope, custody: bootstrap.custody,
          providerPluginHardRevocationRevisionAtAdmission: bootstrap.providerPluginHardRevocationRevisionAtAdmission };
        const dispatch = async (operation: AgentRuntimeDaemonServiceRequestV1['operation']) =>
          services.dispatch(AgentRuntimeDaemonServiceRequestV1Schema.parse({ ...request, operation }),
            { sessionId, runner, retainedAgent, invocationContext: tracked.runnerAgentInvocationContext!,
              trackedSession: tracked, isCurrent: async () => true });
        const paths = resolvePluginStorePaths({ happyHomeDir: homeDir });
        if (retained.scope.sourceCustody.kind !== 'managed') throw new Error('Expected an immutable Provider generation');
        const generationRecord = join(paths.generationsDir, retained.scope.sourceCustody.immutableGenerationId,
          'plugin-generation.v1.json');
        const retainedPrepares: { generationReads: number; registryReads: number }[] = [];
        const invoke = async (operation: AgentRuntimeDaemonServiceRequestV1['operation']) => {
          const start = vi.mocked(readFile).mock.calls.length;
          const reply = await dispatch(operation);
          if (operation.kind === 'plugin_services.prepare_v1' && operation.managedProviderRetention) {
            const reads = vi.mocked(readFile).mock.calls.slice(start);
            retainedPrepares.push({
              generationReads: reads.filter(([path]) => path === generationRecord).length,
              registryReads: reads.filter(([path]) => path === paths.registryCurrentFilePath).length,
            });
          }
          if (!reply.ok) throw new PluginError({
            code: reply.error.code, message: reply.error.code, retryable: reply.error.retryable,
            details: { cause: reply.error.cause }, failureCause: reply.error.failureCause,
          });
          if (reply.result.kind !== 'plugin_services.result_v1') throw new Error('Expected runner Provider result');
          return decodeRunnerDaemonPluginServiceWireValueV1(reply.result.value);
        };
        const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(tracked.spawnOptions!);
        if (!respawn) throw new Error('Expected the admitted Provider binding to persist');
        const marker: DaemonSessionMarker = {
          trackingKey: tracked.trackingKey, ...runner, happySessionId: sessionId, startedBy: 'daemon', cwd: homeDir,
          processCommand, respawn, createdAt: 1, updatedAt: 1, happyHomeDir: homeDir,
          agentRuntimeDaemonServiceAuthorityFilePath: join(homeDir, 'runner-authority.json'),
          runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
          requesterWorkAttributionV1: requesterBootstrap.attribution,
        };
        const replaceDaemon = async () => {
          const incumbent = runtime!;
          const incumbentRequester = requester;
          const incumbentController = replacementController;
          const ownPid = runner.pid + 1;
          const successorPid = runner.pid + 2;
          const restart = await requestDaemonSelfRestart({
            ownPid, expectedCliVersion: '', timeoutMs: 2_000, pollMs: 5, env: {},
            spawnDetachedDaemonStartSyncImpl: async (options) => {
              expect(options?.startupSource).toBe('self-restart');
              trackedSessionsByKey = new Map();
              const adopted = await adoptSessionsFromMarkers({
                markers: [marker], trackedSessionsByKey,
                happyProcesses: [{ pid: runner.pid, command: processCommand, cwd: homeDir, type: 'daemon-spawned-session' }],
                processIdentityByPid: new Map([[runner.pid, { ...runner, command: processCommand }]]),
              });
              expect(adopted.adopted).toBe(1);
              tracked = trackedSessionsByKey.get(marker.trackingKey)!;
              replacementController = createPluginReloadController();
              const lease = await replacementController.acquireRuntimeRegistry({
                resolveRuntimeRegistry: () => fixture.gateway!.createRegistry(new Set([retained.scope.pluginId, retainedAgent.pluginId])),
              });
              try {
                const installed = await lease.registry.acquireManagedProviderRuntime?.(basis.deployment.implementationIdentity);
                expect(installed?.sourceCustody).toEqual(retained.scope.sourceCustody);
                expect(installed?.activationOccurrenceId).not.toBe(retained.scope.occurrenceId);
                runtime = await startControl(replacementController);
                const admitted = await createRequesterBootstrap();
                expect(admitted.savedSecretOperationContext.readSnapshot()?.providerConnectionsCatalog).toBeUndefined();
                await startRequester(admitted, runtime);
                const replacementServices = boundary.controlInput?.agentRuntimeDaemonServices;
                if (!replacementServices) throw new Error('Expected replacement daemon PluginServices');
                services = replacementServices;
                return { detachedDaemonPid: successorPid };
              } finally {
                await lease.release();
              }
            },
            readDaemonStateImpl: async () => ({ pid: successorPid, httpPort: 43129, controlToken: 'fixture',
              startedAt: 1, startedWithCliVersion: '' }),
            confirmReplacementStateImpl: async () => true,
            retireOwnedRuntimeBeforeExit: async () => {
              await incumbent.stopControlServer();
              await incumbentController?.shutdown();
              await incumbentRequester?.dispose();
            },
            exitProcess: () => {},
          });
          expect(restart, JSON.stringify(restart)).toEqual({ status: 'exited' });
        };
        await invoke({ kind: 'plugin_services.close_v1', requestId: 'gateway-close', invocationId: 'gateway-invocation' });
        let refusedAccessCode: string | undefined;
        let refusedAccessPhase: string | undefined;
        let refusedAccessRetryable: boolean | undefined;
        const evidence = createSessionBrokerApplicationEvidence({
          sessionId, pid: runner.pid, readActiveTurnId: () => 'gateway-turn', isCurrent: () => true,
        });
        const local = createUnavailablePluginServices();
        let turn: (input: string) => Promise<Response>;
        let reportOutage: () => Promise<boolean>;
        await prepareRunnerDaemonPluginServices({
          invocationId: 'surviving-gateway-invocation',
          signal: new AbortController().signal,
          dispatch: invoke,
          local,
          bindManagedServices: () => local.managedServices,
          onManagedProviderStarted: async ({ readSharedGatewayAccess, reportSharedGatewayOutage, materialize, registerLaunchEnvironmentTransformer }) => {
            const consumer = await createRunnerManagedProviderConsumerAccess({
              signal: new AbortController().signal, credentialTransport: basis.runtimeCredentialTransport,
              beginRequest: evidence.beginManagedGatewayRequest,
              readAccess: async () => {
                try { return await readSharedGatewayAccess(); }
                catch (error) {
                  if (error instanceof PluginError) {
                    refusedAccessCode = error.code;
                    refusedAccessPhase = error.data.failureCause?.phase;
                    refusedAccessRetryable = error.retryable;
                  }
                  throw error;
                }
              },
              materialize,
            });
            onTestFinished(() => consumer.cleanup());
            registerLaunchEnvironmentTransformer(consumer.transformLaunchEnvironment);
            const env = consumer.transformLaunchEnvironment(Object.fromEntries(
              consumer.materialization.env.flatMap(entry => entry.value === null ? [] : [[entry.name, entry.value]])));
            turn = (input: string) => fetch(`${env.RUN_PROVIDER_URL}/responses`, { method: 'POST',
              headers: { authorization: `Bearer ${env.RUN_PROVIDER_TOKEN}`, 'content-type': 'application/json' },
              body: JSON.stringify({ model: selection.modelId, input }) });
            reportOutage = async () => {
              const { headers } = await readSharedGatewayAccess();
              return await reportSharedGatewayOutage({ bindingProof: proveManagedProviderRequestBinding(headers),
                reason: 'plugin_managed_server_connection_lost' });
            };
          },
        });
        const first = await turn!('before daemon self-restart');
        expect(first.status).toBe(200);
        expect(await first.text()).toBe('ok');

        const admissionCount = admissionPhases?.mock.calls.length ?? 0;
        expect(await reportOutage!()).toBe(true);
        const destinationContext = requesterBootstrap.savedSecretOperationContext;
        expect(await destinationContext.commitProviderConnectionsCatalog({ expectedSettingsVersion: destinationContext.readSnapshot()!.settingsVersion,
          catalog: { status: 'unavailable', reason: 'unreachable' } })).toBe(true);
        requesterCatalogUnreachable = true;
        const catalogUnavailable = await turn!('while the requester catalog is unreachable');
        expect.soft(catalogUnavailable.status).toBe(503);
        expect.soft(await catalogUnavailable.json()).toMatchObject({ error: { code: 'broker_unavailable',
          failureCause: { phase: 'providers.catalog', errorCode: 'unreachable' } } });
        expect.soft(refusedAccessCode).toBe('provider_catalog_unavailable');
        expect.soft(refusedAccessRetryable).toBe(true);
        requesterCatalogUnreachable = false;
        const restored = await turn!('after losing the physical gateway');
        const restoredBody = await restored.text();
        expect(restored.status, restoredBody).toBe(200);
        expect(restoredBody).toBe('ok');
        expect(requesterCatalogReads).toBe(2);
        expect.soft(admissionPhases?.mock.calls.slice(admissionCount)
          .filter(([label]) => label === '[PROVIDER] Spawn authorization phase')).toHaveLength(0);

        // The custodian can still see the connection. Only the destination
        // requester's grant can admit this consumer's replacement access.
        const withoutGrant = splitProviderSettingsV1(ProviderSettingsV1Schema.parse({ ...settings, machineGrants: [] })).catalog;
        expect(await reportOutage!()).toBe(true);
        setActiveAccountSettingsSnapshot(snapshot);
        expect(await destinationContext.commitProviderConnectionsCatalog({ expectedSettingsVersion: destinationContext.readSnapshot()!.settingsVersion,
          catalog: { status: 'ready', revision: 3, catalog: withoutGrant } })).toBe(true);
        const refusedReacquisition = await turn!('after withdrawing the destination grant');
        expect(refusedReacquisition.status).toBe(403);
        expect(await refusedReacquisition.json()).toMatchObject({ error: { code: 'resource_unavailable',
          failureCause: { phase: 'plugin_services.retained_reauthorization', errorCode: 'resource_unavailable' } } });
        expect(refusedAccessRetryable).toBe(false);
        expect(requesterCatalogReads).toBe(2);
        setActiveAccountSettingsSnapshot({ ...snapshot, providerConnectionsCatalog: emptyCatalog });

        await replaceDaemon();
        const second = await turn!('after daemon self-restart');
        expect(second.status, JSON.stringify({
          refusedAccessCode, refusedAccessPhase, requesterCatalogReads, retainedPrepares, diagnostic: warning.mock.calls.at(-1),
        })).toBe(200);
        expect(await second.text()).toBe('ok');
        expect(requesterCatalogReads).toBe(3);
        expect(retainedPrepares).toEqual([{ generationReads: 1, registryReads: 2 }]);

        // Fresh preparation still distinguishes wrong Home, an absent
        // connection, and a connection without the requester's grant.
        setActiveAccountSettingsSnapshot(snapshot);
        machineHomeId = 'different-home';
        const wrongHome = await dispatch({
          ...request.operation, requestId: 'gateway-wrong-home', invocationId: 'gateway-wrong-home',
        });
        expect(wrongHome).toMatchObject({ ok: false, error: { cause: { code: 'requester_session_not_current' } } });
        machineHomeId = 'home';

        const context = tracked.requesterSessionRuntimeContext?.bootstrap.savedSecretOperationContext;
        if (!context) throw new Error('Expected successor requester custody');
        expect(await context.commitProviderConnectionsCatalog({ expectedSettingsVersion: context.readSnapshot()!.settingsVersion,
          catalog: { ...emptyCatalog, revision: 3 } })).toBe(true);
        const missing = await dispatch({
          ...request.operation, requestId: 'gateway-missing', invocationId: 'gateway-private-catalog',
        });
        expect.soft(missing).toMatchObject({ ok: false, error: { code: 'provider_connection_not_found', retryable: false,
          cause: { code: 'provider_connection_not_found' } } });

        expect(await context.commitProviderConnectionsCatalog({ expectedSettingsVersion: context.readSnapshot()!.settingsVersion,
          catalog: { ...emptyCatalog, revision: 4, catalog: withoutGrant } })).toBe(true);
        const disabled = await dispatch({
          ...request.operation, requestId: 'gateway-disabled', invocationId: 'gateway-missing-grant',
        });
        expect.soft(disabled).toMatchObject({ ok: false, error: { code: 'provider_not_enabled_on_machine', retryable: false,
          cause: { code: 'provider_not_enabled_on_machine' } } });

        // A grant on the custodian's otherwise identical connection cannot
        // authorize the surviving requester's next turn.
        requesterGrantRevoked = true;
        await replaceDaemon();
        const revokedTurn = await turn!('after grant revocation and daemon self-restart');
        expect.soft(revokedTurn.status).toBe(403);
        expect.soft(await revokedTurn.json()).toMatchObject({
          error: { code: 'resource_unavailable', failureCause: { phase: 'plugin_services.retained_reauthorization' } },
        });
        expect.soft(retainedPrepares.slice(1)).toEqual([{ generationReads: 0, registryReads: 2 }]);
        expect.soft(await evidence.readFailureEvidence('gateway-turn')).toMatchObject({
          managedGatewayFailure: { code: 'resource_unavailable', actionCause: { phase: 'plugin_services.retained_reauthorization' } },
        });
        expect(refusedAccessCode).toBe('plugin_services_managed_provider_authority_unavailable');
        expect(warning).toHaveBeenCalledWith(expect.stringMatching(
          /"operation":"plugin_services.prepare_v1".*"refusalSite":"retained_reauthorization"/u,
        ));
        expect(requesterCatalogReads).toBe(4);

        // Advance the stored hard-revocation revision while the surviving
        // runner still holds the original claim.
        const before = await readPluginRegistryCommitRecord(paths);
        if (!before) throw new Error('Expected committed Provider registry');
        const state = await readInstallationStateRevision({ paths, reference: before.installationState });
        const revision = before.revision + 1;
        const installationState = await persistInstallationStateRevision({
          paths, state: { ...state, revisionId: `state-${randomUUID()}`,
            hardRevocationRevisions: { ...state.hardRevocationRevisions, [retained.scope.pluginId]: revision } },
        });
        await replacePluginRegistryCommitRecord({
          paths, expectedCurrent: before, next: { ...before, installationState, revision,
            baseRevision: before.revision, transactionId: `revoke-${randomUUID()}` },
        });
        const beforeHardRevocation = retainedPrepares.length;
        await expect.soft(invoke({ kind: 'plugin_services.prepare_v1', requestId: 'gateway-hard-revoked',
          invocationId: 'gateway-hard-revoked', managedProviderRetention: retained,
        })).rejects.toMatchObject({ retryable: false, data: {
          failureCause: { phase: 'plugin_services.retained_hard_revocation' },
        } });
        expect.soft(retainedPrepares.slice(beforeHardRevocation)).toEqual([{ generationReads: 0, registryReads: 2 }]);
      }
      const providerRuntime = await fixture.lease.registry.acquireManagedProviderRuntime?.(basis.deployment.implementationIdentity);
      if (!providerRuntime) throw new Error('Expected admitted gateway runtime');
      const retained = await attestRetainedManagedProvider({ paths: resolvePluginStorePaths({ happyHomeDir: homeDir }),
        sessionId, identity: basis.deployment.implementationIdentity,
        occurrenceId: providerRuntime.activationOccurrenceId, sourceCustody: providerRuntime.sourceCustody,
        manifestAuthority: 'external', runtimeBindingBasis: basis });
      expect(retained).toMatchObject({ identity: basis.deployment.implementationIdentity });

      if (requesterBootstrap) {
        const pluginId = 'happier.provider.cliproxyapi';
        const cliRoot = resolve(__dirname, '../../..');
        const pluginRoot = await resolveRetainedFirstPartyDevelopmentRoot({ pluginId, repoRoot: resolve(cliRoot, '../..') });
        if (!pluginRoot) throw new Error('Expected bundled Provider source');
        const { manifest } = readRetainedFirstPartyDevelopmentManifest({ pluginId, runtimeRoot: cliRoot });
        const provider = manifest.contributes.providers.find(candidate => candidate.managedRuntime?.kind === 'managed');
        const endpoint = provider?.endpointTemplates.find(candidate => candidate.protocol === 'openai-responses');
        if (provider?.managedRuntime?.kind !== 'managed' || !endpoint) throw new Error('Expected bundled managed Responses Provider');
        const identity = { pluginId, localId: provider.id };
        const bundled = {
          paths: resolvePluginStorePaths({ happyHomeDir: homeDir }),
          sessionId, identity, occurrenceId: 'retained-bundled-provider',
          sourceCustody: { kind: 'development', registeredRootId: pluginRoot },
          manifestAuthority: 'bundled_first_party',
          runnerSnapshotIdentity: `path:${cliRoot}`,
          runtimeBindingBasis: {
            ...basis,
            contributionKey: buildQualifiedPluginContributionKey(identity),
            deployment: {
              ...basis.deployment,
              implementationIdentity: identity,
              managedRuntime: resolveProviderManagedRuntimeFromContributionV1({
                implementationIdentity: identity,
                definition: { ...provider, managedRuntime: provider.managedRuntime },
              }),
              purposeBindings: { v: 1, bindings: [] },
            },
            endpoint: { ...basis.endpoint, endpointTemplateId: endpoint.id, protocol: endpoint.protocol },
          },
        } satisfies Parameters<typeof attestRetainedManagedProvider>[0];
        const attested = await attestRetainedManagedProvider(bundled);
        expect(attested).toMatchObject({ identity, sourceCustody: bundled.sourceCustody, manifestAuthority: 'bundled_first_party' });
        const differentRunner = { ...bundled, runnerSnapshotIdentity: `path:${join(homeDir, 'apps', 'cli')}` };
        await expect(attestRetainedManagedProvider(differentRunner)).resolves.toBeNull();
        await expect(attestRetainedManagedProvider({ ...bundled, manifestAuthority: 'external' })).resolves.toBeNull();
      }
    } finally {
      warning.mockRestore();
      await runtime?.stopControlServer();
      await replacementController?.shutdown();
      await requester?.dispose();
      resetActiveAccountSettingsSnapshotForTests();
      boundary.controlInput = null;
      boundary.machineRpc.mockReset();
      await fixture.cleanup();
    }
  });
});

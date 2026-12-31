import { withSavedSecretMaterializer } from '@/settings/secrets/savedSecretCatalog.testkit';
import axios from 'axios';
import { PluginError } from '@happier-dev/plugin-sdk';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ConnectedServiceBindingsV2Schema, ProviderCatalogRuntimeStateRecordV1Schema, ProviderConnectionIdSchema, ProviderSettingsV1Schema, SessionModelSelectionV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { applyProviderCatalogRefreshV1 } from '@happier-dev/protocol/providers/catalog/merge';
import { ProviderConnectionsRowMutationV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { DaemonProviderBindingStatusResponseV1Schema, DaemonProviderModelProjectionRequestV1Schema, DaemonProviderModelProjectionResponseV1Schema, DaemonProviderModelsResponseV1Schema, DaemonProviderProbeResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { createRpcCallError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpc/errors';
import { callSocketRpc } from '@happier-dev/sync-client/rpc/callSocketRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { describeProviderRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1, SessionPendingAdmissionSettlementRequestV1Schema, SessionPendingAdmissionSettlementResponseV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';
import { createProviderManagedProbeRequestFingerprintV1, createProviderProbeRequestFingerprintV1 } from '@happier-dev/protocol/providers/securityFingerprintsV1';
import * as persistence from '@/persistence';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createMachineSharedProviderGatewayResolver } from '@/daemon/machine/bootstrapMachineSyncRuntime';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { createRuntimeProviderConnectionServices } from '@/providers/connections/runtimeServices';
import { createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import { createAccountScopedProviderModelProjectionReader } from '@/providers/modelManagement/remoteProjection';
import { createRuntimeProviderSpawnAuthorizationAttempt } from '@/providers/spawn/authorize';
import { authorizeSessionModelTransitionProviderTargetWithLease, readRetainedSessionManagedSourceModelCatalogs } from '@/providers/sessions/authorizeSessionModelTransitionTarget';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import type { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { createRuntimeProviderServices } from './runtimeServices';
import { createProviderManagedCatalogRuntimePort } from './managedRuntime';
import { exerciseGatewayStreamJourney, startGatewayJourneyUpstream } from './gatewayJourney.testkit';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import { createMockSession, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { bindApiSessionSocketPairMock, createApiSessionSocketStub, createSessionRuntimeActivityHomeStub, createSessionTranscriptHomeStub, resolveApiSessionSocketDefaultAck } from '@/testkit/backends/apiSessionSocketHarness';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { createSessionProviderInputConsumer } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import { registerMachineProviderRpcHandlers } from '@/api/machine/rpcHandlers.providers';
import { createLegacyProfileMigrationRpcServices } from '@/providers/migrations/rpc';
import type { RpcOperationDiagnostics } from '@/api/rpc/types';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE } from '@happier-dev/protocol/rpcErrors';
import { createDaemonConnectedAccountPurposeBindingRuntime } from '@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import type { QualifiedConnectedAccountGroupV4, QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol';
import { createRuntimeProviderProbeAuthorizationPort } from '@/providers/spawn/probePort';
import { createProviderOperationLifetime } from '@/providers/operationLifetime';
import { resolveProviderSpawnAuthorization } from '@/providers/spawn/resolve';
import { createAccountConnectionModelProjectionRequest } from '@/providers/broker/applicationProjection';
import { readManagedServiceResponseJson } from '@/plugins/testkit/managedServiceResponse';
import type { ResolvedManagedProviderRuntimeInvocationServices } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { isRetainedManagedProviderSettingsGrantCurrent } from '@/providers/sessions/retainedManagedProviderPolicy';
import { readProviderSettingsForCli } from '@/providers/settings/read';

const transport = vi.hoisted(() => ({ call: vi.fn<typeof callExactMachineRpc>() }));
const socketBoundary = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: socketBoundary.io }));
// Only the authenticated inter-Machine network boundary is replaced. Both
// daemons' catalog, authorization, managed process and endpoint owners are real.
vi.mock('@/session/transport/rpc/machineRpc', () => ({ callExactMachineRpc: transport.call }));
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); transport.call.mockReset(); });

it('keeps a saved Gateway choice launchable before observation and uses current membership after refresh', () =>
  withConfiguredDaemonTestHome({ prefix: 'gateway-local-catalog-' }, async ({ homeDir }) => {
    const identity = { pluginId: 'acme.shared-registry', localId: 'gateway' };
    const purpose = { consumer: identity, purpose: 'upstream' };
    const model = { id: 'observed-only', name: 'Observed only' };
    const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
      physicalGateway: true, probeCatalog: true, observedAccountCatalog: true,
      manualModelPolicy: 'allowed', supportsFreeformModelIds: true,
      catalogModels: [{ ...model, connectedAccountPurposes: [purpose] }] });
    try {
      const gateway = fixture.gateway!;
      let snapshot = fixture.snapshot;
      setActiveAccountSettingsSnapshot(snapshot);
      const acquireLease = async () => {
        const lease = gateway.controller.tryAcquireRuntimeRegistry();
        if (!lease) throw new Error('Expected installed Gateway registry');
        return lease;
      };
      const resolveSharedGateway = createMachineSharedProviderGatewayResolver({ machineId: fixture.machineId,
        readAccountId: () => 'account', readOrigin: async () => ({ serverIdentityId: 'home', machineId: fixture.machineId }) });
      let upstreamModel = model;
      const observeUpstream = vi.fn<import('@/providers/modelManagement/connectedAccountModelObservation').InvokeConnectedAccountNativeModels>(
        async request => {
          const bindings = ConnectedServiceBindingsV2Schema.parse(request.params?.connectedServices).bindingsByServiceId;
          const availableModels = Object.values(bindings).some(binding =>
            binding.source === 'connected' && binding.profileId === 'empty-upstream-account') ? [] : [upstreamModel];
          return { ok: true, result: { availableModels, source: 'dynamic', agentId: fixture.agentId, supportsFreeform: false } };
        },
      );
      const services = createRuntimeProviderModelManagementServices({
        machineId: fixture.machineId, happyHomeDir: homeDir, getAccountSettingsSnapshot: () => snapshot,
        featureGate: { isEnabled: () => true }, registry: fixture.contributes, acquireRuntimeLease: acquireLease,
        resolveSharedGateway, managedCatalogRuntime: createProviderManagedCatalogRuntimePort({
          happyHomeDir: homeDir, acquireRegistryLease: acquireLease, resolveSharedGateway,
        }),
        resolveManagedPurposeBindingIntent: gateway.purposeBindingOwner.resolveBindingIntent,
        resolveManagedPurposeBindingIntentSelection: gateway.purposeBindingOwner.resolveBindingIntentSelection,
        invokeConnectedAccountNativeModels: observeUpstream,
        modelSettingsMutation: async () => { throw new Error('Unexpected model-settings mutation'); },
      });
      const source = { machineId: fixture.machineId, connectionId: fixture.record.connectionId };
      const projection = createAccountConnectionModelProjectionRequest({ ...source,
        expectedConnectionSecurityFingerprint: fixture.connectionSecurityFingerprint,
        agentTargetKey: fixture.agentTargetKey, refreshPolicy: 'current_only' });
      const ref = {
        agentTargetKey: fixture.agentTargetKey, providerConnectionId: fixture.record.connectionId, modelId: model.id,
      };
      const selection = SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 1, ref });
      const launch = (requestedSelection = selection) => createRuntimeProviderSpawnAuthorizationAttempt({
        selection: requestedSelection, machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey, agentId: fixture.agentId,
        lease: fixture.lease, getAccountSettingsSnapshot: () => snapshot,
        resolveManagedPurposeBindingIntent: gateway.purposeBindingOwner.resolveBindingIntent,
        readModelProjection: (request, signal) => services.projectModels(request, signal),
        materializationBaseDir: join(homeDir, 'spawn-materialization'),
      });
      const cold = await launch();
      if (cold.ok) cold.attempt.cleanupOnFailure();
      expect(cold).toMatchObject({ ok: true });
      expect(observeUpstream).not.toHaveBeenCalled();
      await expect(services.projectModels({ ...projection, sourceCatalog: true })).resolves.toMatchObject({
        status: 'success', groups: [{ catalogObserved: false }],
      });
      await expect(services.probe(source, 'manual_refresh')).resolves.toMatchObject({ status: 'success' });
      const brokerControl = await services.projectModels(projection);
      if (brokerControl.status !== 'success') throw new Error(JSON.stringify(brokerControl));
      expect(brokerControl.groups[0]?.catalogObserved).toBe(true);
      const observed = brokerControl.groups[0]?.managedSourceModelCatalogs;
      expect(observed).toEqual([
        { purpose, sourceRevision: expect.any(String), models: [model] },
        { purpose: { consumer: identity, purpose: 'empty-upstream' }, sourceRevision: expect.any(String), models: [] },
      ]);
      const absent = await launch(SessionModelSelectionV1Schema.parse({ ...selection, ref: { ...ref, modelId: 'absent' } }));
      if (absent.ok) absent.attempt.cleanupOnFailure();
      expect(absent).toMatchObject({ ok: false, error: { code: 'provider_model_not_found' } });
      const admitted = await launch();
      expect(admitted).toMatchObject({ ok: true });
      if (!admitted.ok) throw new Error(JSON.stringify(admitted));
      try {
        const binding = admitted.attempt.authorization.sessionBindingMetadata;
        const sessionId = 'local-gateway-session';
        const signal = new AbortController().signal;
        const authorize = () => authorizeSessionModelTransitionProviderTargetWithLease({
          sessionId, machineId: fixture.machineId, agentId: fixture.agentId,
          agentTargetKey: fixture.agentTargetKey, lease: fixture.lease,
          readModelProjection: (request, signal) => services.projectModels(request, signal),
          input: { selection: ref, activeSelection: ref, activeSessionBindingMetadata: binding,
            managedPurposeBindingSnapshot: binding.managedPurposeBindings },
        });
        const prepared = await authorize();
        expect(prepared).toMatchObject({ model, managedSourceModelCatalogs: observed });
        const readRetained = () => readRetainedSessionManagedSourceModelCatalogs({ selection,
          machineId: fixture.machineId, lease: fixture.lease, snapshot, runtimeBindingBasis: prepared.runtimeBindingBasis, signal });
        await expect(readRetained()).resolves.toEqual(observed);
        expect(observeUpstream).toHaveBeenCalledTimes(2);

        const sharedGateway = await resolveSharedGateway({ connectionId: source.connectionId, consumerId: sessionId, signal });
        if (!sharedGateway || !binding.managedPurposeBindings) throw new Error('Expected local Gateway authority');
        const start = async (invocation: ResolvedManagedProviderRuntimeInvocationServices | null | undefined) => {
          if (invocation?.lifetime !== 'sharedConsumer') throw new Error('Expected admitted Gateway consumer');
          return await invocation.sharedGatewayRuntime.runtime.start({
            reason: 'sessionDemand', connectionId: source.connectionId, connectionRevision: binding.connectionRevision,
            endpointTemplateIds: ['api'],
          }, { connectedAccounts: invocation.connectedAccounts, managedServices: invocation.managedServices, signal });
        };
        const fresh = await fixture.lease.registry.createManagedProviderRuntimeInvocationServices?.({
          identity, sharedGateway, purposeBindings: binding.managedPurposeBindings, modelCatalogs: prepared.managedSourceModelCatalogs,
          operationClaim: { kind: 'sessionDemand', sessionId, runtimeBindingBasis: prepared.runtimeBindingBasis,
            bindSessionCustody: async () => { throw new Error('Gateway should retain daemon custody'); } },
          signal, isCurrent: () => !signal.aborted,
        });
        if (!fresh) throw new Error('Expected fresh Gateway runtime invocation');
        const readConsumerCatalogs = async (service: Awaited<ReturnType<typeof start>>['service']) => {
          const response = await service.request({ pathAndQuery: '/fixture/model-catalogs' });
          expect(response.status).toBe(200);
          return await readManagedServiceResponseJson(response);
        };
        try {
          const first = await start(fresh);
          try {
            await expect(readConsumerCatalogs(first.service)).resolves.toEqual(observed);
            upstreamModel = { ...model, name: 'Refreshed observed model' };
            await expect(services.probe(source, 'manual_refresh')).resolves.toMatchObject({ status: 'success' });
            // An admitted consumer keeps its original catalog after another probe.
            await expect(readConsumerCatalogs(first.service)).resolves.toEqual(observed);
          } finally { await first.service.dispose(); }
        } finally { await fresh.cleanup(); }
        const refreshed = await readRetained();
        expect(refreshed).toEqual([
          { purpose, sourceRevision: expect.any(String), models: [upstreamModel] },
          { purpose: { consumer: identity, purpose: 'empty-upstream' }, sourceRevision: expect.any(String), models: [] },
        ]);
        const reopened = await fixture.lease.registry.createRetainedManagedProviderRuntimeInvocationServices?.({
          scope: { sessionId, runtimeBindingBasis: prepared.runtimeBindingBasis,
            identity: fresh.bootstrap.identity, occurrenceId: fresh.bootstrap.occurrenceId,
            sourceCustody: fresh.bootstrap.sourceCustody, manifestAuthority: fresh.bootstrap.manifestAuthority,
            operationClaimId: fresh.bootstrap.operationClaimId },
          sharedGateway, modelCatalogs: refreshed, signal, isCurrent: () => !signal.aborted,
          readAdoptedPublicOutcome: async () => { throw new Error('Gateway should retain daemon custody'); },
          revalidatePolicy: async () => isRetainedManagedProviderSettingsGrantCurrent({ machineId: source.machineId,
            providerSettings: readProviderSettingsForCli(snapshot).settings, runtimeBindingBasis: prepared.runtimeBindingBasis }),
        });
        try {
          const next = await start(reopened);
          try { await expect(readConsumerCatalogs(next.service)).resolves.toEqual(refreshed); }
          finally { await next.service.dispose(); }
        } finally { await reopened?.cleanup(); }
        expect(observeUpstream).toHaveBeenCalledTimes(4);

        await services.runtimeStore.update(state => ({ ...state, catalogs: state.catalogs.map(record => {
          if (record.key.connectionId !== source.connectionId || !record.state.snapshot) return record;
          return ProviderCatalogRuntimeStateRecordV1Schema.parse({ ...record, state: {
            ...record.state, ...applyProviderCatalogRefreshV1({
              snapshot: record.state.snapshot, staleProbeModels: record.state.staleProbeModels,
            }, { status: 'failed', failedAt: record.state.snapshot.observedAt }),
          } });
        }) }));
        await expect(readRetained()).resolves.toBeUndefined();
        const stale = await services.projectModels({ ...projection, sourceCatalog: true });
        if (stale.status !== 'success') throw new Error(JSON.stringify(stale));
        expect(stale.groups).toHaveLength(1);
        expect(stale.groups[0]).not.toHaveProperty('managedSourceModelCatalogs');

        const changed = ProviderSettingsV1Schema.parse({ ...fixture.providerSettings,
          connections: fixture.providerSettings.connections.map(connection => ({
            ...connection, revision: connection.revision + 1,
            purposeBindingDefaults: { ...connection.purposeBindingDefaults,
              upstream: { kind: 'account', account: { service: { pluginId: identity.pluginId, localId: 'accounts' },
                accountId: 'replacement-account' } } },
          })),
        });
        snapshot = { ...fixture.snapshot, settingsVersion: 2,
          providerConnectionsCatalog: { status: 'ready', revision: 2, catalog: splitProviderSettingsV1(changed).catalog } };
        setActiveAccountSettingsSnapshot(snapshot);
        await expect(services.probe(source, 'manual_refresh')).resolves.toMatchObject({ status: 'success' });
        const current = await services.projectModels({ ...projection, sourceCatalog: true });
        expect(current).toMatchObject({ status: 'success', groups: [{ managedSourceModelCatalogs: expect.arrayContaining([
          expect.objectContaining({ purpose, models: [upstreamModel] }),
        ]) }] });
        expect(await authorize()).not.toHaveProperty('managedSourceModelCatalogs');
        await expect(readRetained()).resolves.toBeUndefined();
        expect(observeUpstream).toHaveBeenCalledTimes(6);
      } finally { admitted.attempt.cleanupOnFailure(); }
    } finally { await fixture.cleanup(); }
  }));

it('retains the managed runtime startup cause through the real catalog probe', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'managed-probe-start-cause-' }, async ({ homeDir }) => {
    const controller = createPluginReloadController();
    const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
      controller, probeCatalog: true });
    try {
      const unavailable = async (): Promise<never> => { throw new Error('Startup fixture must not acquire Account material'); };
      const purposeRuntime = createDaemonConnectedAccountPurposeBindingRuntime({ reloadController: controller,
        resolveQualifiedConnectedAccountV4Support: () => 'advertised',
        establishedRuntimeOwner: { invokeWithReceipt: unavailable, invokeDirectMaterial: unavailable },
      });
      const services = createRuntimeProviderServices({ machineId: fixture.machineId, happyHomeDir: homeDir,
        registry: fixture.contributes, featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => fixture.snapshot,
        resolveManagedPurposeBindingIntent: purposeRuntime.resolveBindingIntent,
        managedCatalogRuntime: createProviderManagedCatalogRuntimePort({ happyHomeDir: homeDir, acquireRegistryLease: async () => {
          const lease = controller.tryAcquireRuntimeRegistry();
          if (!lease) throw new Error('Expected installed Provider registry');
          return lease;
        } }),
      });
      const result = DaemonProviderProbeResponseV1Schema.parse(await services.probe({
        connectionId: fixture.record.connectionId, machineId: fixture.machineId,
      }));
      expect(result).toMatchObject({ status: 'error', error: { code: 'provider_endpoint_unavailable', failureCause: {
        phase: 'providers.runtime_start', errorClass: 'Error', errorCode: null, httpStatus: null,
      } } });
      expect(JSON.stringify(result)).not.toContain('Worker must not start');
    } finally { await fixture.cleanup(); }
  });
});

it.each(['cancelled'] as const)('settles Gateway binding status during a pending purpose Home read on %s', reason =>
  withConfiguredDaemonTestHome({ prefix: 'gateway-binding-status-lifetime-' }, async ({ homeDir }) => {
    let entered = () => {};
    let release = () => {};
    const homeEntered = new Promise<void>(resolve => { entered = resolve; });
    const homeReleased = new Promise<void>(resolve => { release = resolve; });
    let homeSignal: AbortSignal | undefined;
    let holdHome = true;
    const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
      controller: createPluginReloadController(), physicalGateway: true,
      resolveAccountTarget: async (target, signal) => {
        if (holdHome) { homeSignal = signal; entered(); await homeReleased; signal.throwIfAborted(); }
        return target.kind === 'account' ? { account: target.account, displayName: 'Upstream' } : null;
      },
    });
    let pending: Promise<unknown> | undefined;
    try {
      const gateway = fixture.gateway!;
      const selection = SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 1,
        ref: { agentTargetKey: fixture.agentTargetKey, providerConnectionId: 'run-gateway', modelId: 'example' } });
      if (fixture.record.deployment.kind !== 'managedLocal') throw new Error('Expected managed Gateway');
      const managedProviderRuntime = await fixture.lease.registry.acquireManagedProviderRuntime?.(fixture.record.deployment.implementationIdentity);
      const authorization = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({ selection, machineId: fixture.machineId,
        agentTargetKey: fixture.agentTargetKey, agentId: fixture.agentId,
        accountSettings: fixture.snapshot.settings, providerSettings: fixture.providerSettings,
        registry: fixture.contributes, dnsEvidenceByEndpointUrl: new Map(), lease: fixture.lease,
        managedPurposeBindingSnapshot: gateway.purposeBindings,
        ...(managedProviderRuntime ? { managedProviderRuntime } : {}),
      }));
      if (!authorization.ok) throw new Error(`Expected launch binding: ${JSON.stringify(authorization)}`);
      const services = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId, happyHomeDir: homeDir,
        featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => fixture.snapshot,
        acquireRuntimeLease: async () => {
          const lease = gateway.controller.tryAcquireRuntimeRegistry();
          if (!lease) throw new Error('Expected Gateway registry');
          return lease;
        },
        resolveManagedPurposeBindingIntent: gateway.purposeBindingOwner.resolveBindingIntent,
        modelSettingsMutation: async () => { throw new Error('No model mutation'); },
      });
      const logs = vi.fn();
      const rpc = new RpcHandlerManager({ scopePrefix: fixture.machineId, encryptionMode: 'plain', logger: logs });
      registerMachineProviderRpcHandlers({ rpcHandlerManager: rpc, machineId: fixture.machineId,
        featureGate: { isEnabled: () => true }, services: {
          ...services,
          ...createRuntimeProviderConnectionServices({ machineId: fixture.machineId, happyHomeDir: homeDir,
            credentials: { token: 'binding-fixture-token', encryption: null }, featureGate: { isEnabled: () => true },
            runtimeSummary: services.summary }),
          ...createLegacyProfileMigrationRpcServices({ credentials: { token: 'binding-fixture-token', encryption: null } }),
          // The machine runtime projects its manual-refresh probe onto the RPC adapter.
          probe: (input, waiterLifetime) => services.probe(input, 'manual_refresh', waiterLifetime),
          probeDraft: (input, waiterLifetime) => services.probeDraft(input, waiterLifetime),
        } });
      const controller = new AbortController();
      const request = { machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey, selection,
        launchBinding: authorization.authorization.sessionBindingMetadata };
      let settled = false;
      pending = rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_BINDING_STATUS, request, { signal: controller.signal })
        .finally(() => { settled = true; });
      void pending.catch(() => {});
      await Promise.race([homeEntered, pending.then(result => { throw new Error(`Settled before Home read: ${JSON.stringify(result)}`); })]);
      const cancelled = expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
      controller.abort();
      await vi.waitFor(() => expect(settled).toBe(true));
      await cancelled;
      expect(homeSignal?.aborted).toBe(true);
      expect(logs).toHaveBeenCalledWith('[RPC] Request completed', expect.objectContaining({
        method: RPC_METHODS.DAEMON_PROVIDERS_BINDING_STATUS, failedPhase: 'purpose_bindings', causeCode: reason,
        phaseDurationsMs: expect.objectContaining({ purpose_bindings: expect.any(Number) }),
      }));
      expect(JSON.stringify(logs.mock.calls)).not.toMatch(/binding-fixture-token|upstream-account|run-gateway/);
      release(); holdHome = false; vi.useRealTimers();
      expect(DaemonProviderBindingStatusResponseV1Schema.parse(await rpc.invokeLocal(
        RPC_METHODS.DAEMON_PROVIDERS_BINDING_STATUS, request))).toEqual({ status: 'current' });
    } finally { release(); vi.useRealTimers(); await pending?.catch(() => {}); await fixture.cleanup(); }
  }));

it.each(['admission', 'pre-launch'] as const)('keeps a requester Home outage retryable at %s instead of reporting changed authorization', phase =>
  withConfiguredDaemonTestHome({ prefix: 'gateway-catalog-home-outage-' }, async ({ homeDir }) => {
    let unavailable = phase === 'admission';
    let injectOutage = true;
    const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
      controller: createPluginReloadController(), physicalGateway: true, probeCatalog: true,
      resolveAccountTarget: async target => {
        // The external Account inventory can fail at admission or at the
        // pre-effect revalidation after the initial inventory succeeded.
        if (unavailable) throw new PluginError({
          code: 'project_requester_home_unavailable', retryable: true, message: 'Requester Home unavailable',
        });
        return target.kind === 'account' ? { account: target.account, displayName: 'Upstream' } : null;
      },
    });
    try {
      const resolveSharedGateway = createMachineSharedProviderGatewayResolver({ machineId: fixture.machineId,
        readAccountId: () => 'account', readOrigin: async () => ({ serverIdentityId: 'home', machineId: fixture.machineId }) });
      const services = createRuntimeProviderServices({ machineId: fixture.machineId, happyHomeDir: homeDir,
        registry: fixture.contributes, featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => fixture.snapshot,
        resolveManagedPurposeBindingIntent: fixture.gateway!.purposeBindingOwner.resolveBindingIntent,
        resolveSharedGateway,
        managedCatalogRuntime: createProviderManagedCatalogRuntimePort({ happyHomeDir: homeDir, resolveSharedGateway, acquireRegistryLease: async () => {
          const lease = fixture.gateway!.controller.tryAcquireRuntimeRegistry();
          if (!lease) throw new Error('Expected Gateway registry');
          if (injectOutage) unavailable = true;
          return lease;
        } }),
      });
      const request = { connectionId: 'run-gateway', machineId: fixture.machineId };
      const admitted = DaemonProviderProbeResponseV1Schema.parse(await services.probe(request));
      expect(admitted).toMatchObject(phase === 'admission'
        ? { status: 'error', error: { code: 'provider_catalog_unavailable', retryable: true, action: 'retry' } }
        : { status: 'error', error: { code: 'provider_endpoint_unavailable', retryable: true, action: 'retry',
          failureCause: { phase: 'providers.runtime_start', errorCode: 'project_requester_home_unavailable' } } });
      injectOutage = false;
      unavailable = false;
      const diagnostics = vi.fn<(value: RpcOperationDiagnostics) => void>();
      const recovered = DaemonProviderProbeResponseV1Schema.parse(await services.probe(request, 'manual_refresh', {
        reportOperationDiagnostics: diagnostics,
      }));
      expect(recovered, JSON.stringify(recovered)).toMatchObject({ status: 'success' });
      const completed = diagnostics.mock.calls.at(-1)?.[0];
      expect(completed).not.toHaveProperty('failedPhase');
      expect(completed?.phaseTimingsMs).toEqual(expect.arrayContaining(
        ['catalog', 'purpose_bindings', 'pre_effect_revalidation', 'managed_runtime', 'catalog_dispatch'].map(phase =>
          expect.objectContaining({ phase, startedAtMs: expect.any(Number), finishedAtMs: expect.any(Number), durationMs: expect.any(Number) })),
      ));
      for (const timing of completed?.phaseTimingsMs ?? []) {
        expect(timing.durationMs).toBe(timing.finishedAtMs - timing.startedAtMs);
        expect(timing.durationMs).toBeGreaterThanOrEqual(0);
      }
    } finally { await fixture.cleanup(); }
  }));

it.each([
  { phase: 'purpose_bindings', local: false },
  { phase: 'pre_effect_revalidation', local: false },
  { phase: 'managed_runtime', local: false },
  { phase: 'purpose_bindings', local: true },
] as const)(
  'identifies $phase when the saved probe is cancelled on the existing RPC completion line (local=$local)', ({ phase, local }) =>
  withConfiguredDaemonTestHome({ prefix: 'gateway-catalog-deadline-' }, async ({ homeDir }) => {
    let entered = () => {};
    let release = () => {};
    const targetEntered = new Promise<void>(resolve => { entered = resolve; });
    const targetReleased = new Promise<void>(resolve => { release = resolve; });
    let targetReads = 0;
    let homeSignal: AbortSignal | undefined;
    const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
      controller: createPluginReloadController(), physicalGateway: true, probeCatalog: true,
      resolveAccountTarget: async (target, signal) => {
        targetReads += 1;
        if (phase === 'purpose_bindings' || phase === 'pre_effect_revalidation' && targetReads > 1) {
          homeSignal = signal;
          entered(); await targetReleased; signal.throwIfAborted();
        }
        return target.kind === 'account' ? { account: target.account, displayName: 'Upstream' } : null;
      },
    });
    let pending: Promise<unknown> | undefined;
    try {
      const resolveSharedGateway = createMachineSharedProviderGatewayResolver({ machineId: fixture.machineId,
        readAccountId: () => 'account', readOrigin: async () => {
          // Home descriptor transport during managed consumer establishment.
          // The real runtime, registry and pre-effect revalidation remain composed.
          if (phase === 'managed_runtime') {
            entered(); await targetReleased;
            throw new Error('Fixture Home read retired');
          }
          return { serverIdentityId: 'home', machineId: fixture.machineId };
        } });
      const services = createRuntimeProviderServices({ machineId: fixture.machineId, happyHomeDir: homeDir,
        registry: fixture.contributes, featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => fixture.snapshot,
        resolveManagedPurposeBindingIntent: fixture.gateway!.purposeBindingOwner.resolveBindingIntent,
        resolveSharedGateway,
        managedCatalogRuntime: createProviderManagedCatalogRuntimePort({ happyHomeDir: homeDir, resolveSharedGateway, acquireRegistryLease: async () => {
          const lease = fixture.gateway!.controller.tryAcquireRuntimeRegistry();
          if (!lease) throw new Error('Expected Gateway registry');
          return lease;
        } }),
      });
      const logs = vi.fn();
      const rpc = new RpcHandlerManager({ scopePrefix: fixture.machineId, encryptionMode: 'plain', logger: logs });
      registerMachineProviderRpcHandlers({ rpcHandlerManager: rpc, machineId: fixture.machineId,
        featureGate: { isEnabled: () => true }, services: {
          ...services,
          ...createRuntimeProviderConnectionServices({ machineId: fixture.machineId, happyHomeDir: homeDir,
            credentials: { token: 'fixture-token', encryption: null }, featureGate: { isEnabled: () => true },
            runtimeSummary: services.summary }),
          ...createRuntimeProviderModelManagementServices({ machineId: fixture.machineId, happyHomeDir: homeDir,
            featureGate: { isEnabled: () => true }, modelSettingsMutation: async () => { throw new Error('No model mutation'); } }),
          ...createLegacyProfileMigrationRpcServices({ credentials: { token: 'fixture-token', encryption: null } }),
          probe: (request, waiter) => services.probe(request, 'manual_refresh', waiter),
        } });
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const request = { connectionId: 'run-gateway', machineId: fixture.machineId };
      const caller = new AbortController();
      pending = local ? rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_PROBE, request, { signal: caller.signal })
        : rpc.handleRequest({ method: `${fixture.machineId}:${RPC_METHODS.DAEMON_PROVIDERS_PROBE}`, params: request, timeoutMs: 100 });
      void pending.catch(() => {});
      await Promise.race([targetEntered, pending.then(result => { throw new Error(`Probe settled before the boundary: ${JSON.stringify(result)}`); })]);
      const cancelled = local ? expect(pending).rejects.toMatchObject({ reason: 'cancelled' }) : null;
      if (local) caller.abort();
      else await vi.advanceTimersByTimeAsync(101);
      if (cancelled) await cancelled;
      else if (phase === 'purpose_bindings') expect(await pending).toMatchObject({ errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE });
      else expect(await pending).toMatchObject({ status: 'error', error: { code: 'provider_endpoint_unavailable' } });
      if (phase !== 'managed_runtime') expect(homeSignal?.aborted).toBe(true);
      expect(logs).toHaveBeenCalledWith('[RPC] Request completed', expect.objectContaining({
        method: RPC_METHODS.DAEMON_PROVIDERS_PROBE, failedPhase: phase, causeCode: 'cancelled',
        phaseDurationsMs: expect.objectContaining({ [phase]: expect.any(Number) }),
        phaseTimingsMs: expect.arrayContaining([expect.objectContaining({ phase,
          startedAtMs: expect.any(Number), finishedAtMs: expect.any(Number), durationMs: expect.any(Number) })]),
      }));
      expect(JSON.stringify(logs.mock.calls)).not.toMatch(/fixture-token|upstream-account|run-gateway/);
    } finally {
      release(); vi.useRealTimers(); await pending?.catch(() => {}); await fixture.cleanup();
    }
  }));

it.each(['deadline', 'caller cancellation'] as const)('aborts the pre-effect Home group read on %s without listing accounts afterwards', abandonment =>
  withConfiguredDaemonTestHome({ prefix: 'gateway-catalog-group-cancellation-' }, async ({ homeDir }) => {
    const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
      controller: createPluginReloadController(), physicalGateway: true, probeCatalog: true });
    let enter = () => {};
    let release = () => {};
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    let groupReads = 0;
    let homeSignal: AbortSignal | undefined;
    let pending: Promise<unknown> | undefined;
    const caller = new AbortController();
    try {
      const gateway = fixture.gateway!;
      const account = gateway.purposeBindings.bindings[0]!.target;
      if (account.kind !== 'account') throw new Error('Expected fixture Account');
      const service = account.account.service;
      const group: QualifiedConnectedAccountGroupV4 = { v: 1, ref: { service, groupId: 'pool' }, incarnation: 'group-pool',
        displayName: 'Pool', policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, activeConnectedAccountId: account.account.accountId,
        generation: 1, runtimeStateRevision: 0, state: {}, createdAt: 1, updatedAt: 1,
        members: [{ v: 1, connectedAccountId: account.account.accountId, priority: 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1 }] };
      const profile: QualifiedConnectedAccountProfileV4 = { ref: account.account, status: 'connected', authenticationModeId: 'manual',
        revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuv', configurationReady: true,
        configurationRevision: null, kind: 'token', expiresAt: null, displayName: 'Upstream', scopes: [] };
      const unavailable = async (): Promise<never> => { throw new Error('Unexpected credential or mutation effect'); };
      const listAccounts = vi.fn(async () => ({ service, accounts: [profile] }));
      const purposeRuntime = createDaemonConnectedAccountPurposeBindingRuntime({ reloadController: gateway.controller,
        resolveQualifiedConnectedAccountV4Support: () => 'advertised',
        establishedRuntimeOwner: { invokeWithReceipt: unavailable, invokeDirectMaterial: unavailable },
        store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
        qualifiedApi: { listAccountsForServices: async services => ({ services, accounts: (await listAccounts()).accounts }),
          listAccounts, listGroups: unavailable, readGroup: async (_group, signal) => {
          groupReads += 1;
          if (groupReads > 1) { homeSignal = signal; enter(); await released; }
          return group;
        } },
      });
      const base = ProviderSettingsV1Schema.parse({ ...fixture.providerSettings, connections: fixture.providerSettings.connections.map(connection => ({
        ...connection, purposeBindingDefaults: { upstream: { kind: 'group', service, groupId: group.ref.groupId } },
      })) });
      const resolved = resolveProviderConnectionForMachine({ connectionId: fixture.record.connectionId, machineId: fixture.machineId,
        providerSettings: base, registry: fixture.contributes, dnsEvidenceByEndpointUrl: new Map() });
      if (resolved.status !== 'resolved') throw new Error('Expected group Gateway connection');
      const settings = ProviderSettingsV1Schema.parse({ ...base,
        accountGrants: [{ v: 1, connectionId: fixture.record.connectionId, confirmedAt: 1, connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint }],
        machineGrants: [{ v: 1, connectionId: fixture.record.connectionId, machineId: fixture.machineId, confirmedAt: 1,
          connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, endpointSetFingerprint: resolved.record.endpointSetFingerprint }],
      });
      const snapshot = { ...fixture.snapshot,
        providerConnectionsCatalog: { status: 'ready' as const, revision: 1, catalog: splitProviderSettingsV1(settings).catalog } };
      setActiveAccountSettingsSnapshot(snapshot);
      const authorization = createRuntimeProviderProbeAuthorizationPort({ registry: fixture.contributes, getAccountSettingsSnapshot: () => snapshot,
        resolveManagedPurposeBindingIntent: purposeRuntime.resolveBindingIntent,
      });
      if (resolved.record.deployment.kind !== 'managedLocal') throw new Error('Expected managed Gateway');
      const source = { implementationIdentity: resolved.record.deployment.implementationIdentity,
        managedRuntime: resolved.record.deployment.managedRuntime, purposeBindings: resolved.record.deployment.purposeBindingIntents,
        endpointTemplateId: 'api', protocol: 'openai-responses' as const, sourceRegistryVersion: 'fixture-registry:v1' };
      const request = { deployment: 'managedLocal' as const, connectionId: fixture.record.connectionId, machineId: fixture.machineId,
        ...source, path: '/v1/models', parser: 'openai-models' as const,
        probeRequestFingerprint: createProviderManagedProbeRequestFingerprintV1({ ...source, method: 'GET', path: '/v1/models',
          parser: 'openai-models', publicHeaders: {} }),
      };
      expect(await authorization.authorize(request)).toMatchObject({ ok: true });
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      // Cancel the containing authorization operation. A public probe waiter
      // can detach without cancelling already-admitted shared scheduler work.
      pending = authorization.authorize(request, { lifetime: createProviderOperationLifetime({ signal: caller.signal,
        wallTimeMs: 100 }) });
      void pending.catch(() => {});
      await Promise.race([entered, pending.then(result => { throw new Error(`Probe settled before the Home read: ${JSON.stringify(result)}`); })]);
      const cancelled = expect(pending).rejects.toMatchObject({ reason: abandonment === 'deadline' ? 'deadline' : 'cancelled' });
      if (abandonment === 'deadline') await vi.advanceTimersByTimeAsync(101);
      else caller.abort();
      await cancelled;
      expect(homeSignal?.aborted).toBe(true);
      expect(listAccounts).toHaveBeenCalledTimes(1);
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(listAccounts).toHaveBeenCalledTimes(1);
    } finally { release(); vi.useRealTimers(); await pending?.catch(() => {}); await fixture.cleanup(); }
  }));

it('composes G1 Gateway setup, hub and peer tool turns, isolation, outage, Pending, slow auth and grant recovery', () =>
  withConfiguredDaemonTestHome({ prefix: 'gateway-catalog-peer-' }, async ({ homeDir }) => {
    let onTargetRead: () => void | Promise<void> = () => {};
    let pool = { generation: 1, policy: { autoSwitch: false } };
    const upstream = await startGatewayJourneyUpstream();
    const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
      controller: createPluginReloadController(), physicalGateway: true, probeCatalog: true,
      upstreamUrl: upstream.url, experimental: true,
      catalogModels: [{ id: 'gateway-model' }],
      resolveAccountTarget: async (target, signal) => {
        signal.throwIfAborted();
        await onTargetRead();
        return { account: target.kind === 'account' ? target.account
          : { service: target.service, accountId: 'upstream-account' }, displayName: 'Upstream',
          ...(target.kind === 'group' ? { group: { groupId: target.groupId, generation: pool.generation } } : {}) };
      },
    }).catch(async error => { await upstream.close(); throw error; });
    upstream.bind(fixture);
    try {
      const gateway = fixture.gateway;
      if (!gateway) throw new Error('Expected physical gateway');
      const peerId = 'peer-worker';
      const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.fixture`, encryption: null };
      vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
      const base = ProviderSettingsV1Schema.parse({ ...fixture.providerSettings, machineGrants: [],
        connections: fixture.providerSettings.connections.map(connection => ({ ...connection,
          gatewayPlacement: { kind: 'machine', machineId: fixture.machineId },
          purposeBindingDefaults: { upstream: { kind: 'group', groupId: 'shared-pool',
            service: { pluginId: gateway.pluginId, localId: 'accounts' } } } })),
      });
      const connection = resolveProviderConnectionForMachine({ connectionId: 'run-gateway', machineId: fixture.machineId,
        providerSettings: base, registry: fixture.contributes, dnsEvidenceByEndpointUrl: new Map() });
      if (connection.status !== 'resolved') throw new Error('Expected gateway connection');
      // On for the hub alone, so the peer still asks; an Account's one yes is ownComputersJourney's case.
      const settings = ProviderSettingsV1Schema.parse({ ...base, accountGrants: [],
        machineGrants: [{ v: 1, connectionId: 'run-gateway', machineId: fixture.machineId, confirmedAt: 1,
          connectionSecurityFingerprint: connection.record.connectionSecurityFingerprint,
          endpointSetFingerprint: connection.record.endpointSetFingerprint }],
      });
      let catalog = splitProviderSettingsV1(settings).catalog;
      let revision = 1;
      let settingsVersion = 1;
      const snapshot = () => ({ ...fixture.snapshot, settingsVersion, rawSettings: {},
        scopeKey: resolveAccountSettingsScopeKey(credentials),
        providerConnectionsCatalog: { status: 'ready' as const, revision, catalog } });
      setActiveAccountSettingsSnapshot(snapshot());
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
          mode: 'plain', version: 1, settingsVersion, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (path === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
          status: 'present', revision, content: { t: 'plain', v: catalog } } };
        if (path === '/v2/account/settings') return { status: 200, data: { version: settingsVersion, content: { t: 'plain', v: {} } } };
        if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
        if (path === '/v2/sessions/main-two') return { status: 200, data: {
          session: createSessionRecordFixture({ id: 'main-two', encryptionMode: 'plain', metadata: '{}',
            active: true, latestTurnStatus: 'completed', pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 1 }),
        } };
        // The real Session transport checks its Machine binding before connect.
        if (path === `/v1/access-keys/main-two/${encodeURIComponent(fixture.machineId)}`) {
          return { status: 200, data: { accessKey: 'journey-session-access-key' } };
        }
        if (path === '/v1/auth/ping') return { status: 200, data: {} };
        const history = emptyAccountSettingsHistoryCaptureResponse(path);
        if (history) return history;
        throw new Error(`Unexpected catalog HTTP boundary: ${path}`);
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        expect(new URL(String(url)).pathname).toBe('/v1/account/entity-rows/provider-connections');
        const mutation = ProviderConnectionsRowMutationV1Schema.parse(body);
        expect(mutation.expectedRevision).toBe(revision);
        if (mutation.content?.t !== 'plain') throw new Error('Expected Plain fixture');
        catalog = mutation.content.v;
        return { status: 200, data: { status: 'updated', revision: ++revision, cursor: revision } };
      });
      const resolveSharedGateway = createMachineSharedProviderGatewayResolver({ machineId: fixture.machineId,
        readAccountId: () => 'account', readOrigin: async () => ({ serverIdentityId: 'home', machineId: fixture.machineId }) });
      const hub = createRuntimeProviderServices({ machineId: fixture.machineId, happyHomeDir: homeDir,
        featureGate: { isEnabled: () => true }, registry: fixture.contributes, getAccountSettingsSnapshot: snapshot,
        resolveManagedPurposeBindingIntent: gateway.purposeBindingOwner.resolveBindingIntent,
        resolveSharedGateway,
        managedCatalogRuntime: createProviderManagedCatalogRuntimePort({ happyHomeDir: homeDir, resolveSharedGateway,
          acquireRegistryLease: async () => {
            const lease = gateway.controller.tryAcquireRuntimeRegistry();
            if (!lease) throw new Error('Expected hub registry');
            return lease;
          },
        }),
      });
      const hubModels = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId, happyHomeDir: homeDir,
        featureGate: { isEnabled: () => true }, registry: fixture.contributes, getAccountSettingsSnapshot: snapshot,
        resolveManagedPurposeBindingIntent: gateway.purposeBindingOwner.resolveBindingIntent,
        acquireRuntimeLease: async () => {
          const lease = gateway.controller.tryAcquireRuntimeRegistry();
          if (!lease) throw new Error('Expected hub model registry');
          return lease;
        },
        modelSettingsMutation: async (): Promise<never> => { throw new Error('No model-settings mutation'); },
      });
      const rpc = new RpcHandlerManager({ scopePrefix: fixture.machineId, localMachineId: fixture.machineId,
        encryptionMode: 'plain', logger: () => {}, authorizeRequest: request => authorizeMachineRpcRequest(request, {
          machineId: fixture.machineId, resolveCustodianAccountId: async () => 'account', resolveInstallationId: () => 'installation',
          verifyMachineAdmission: async () => true,
        }) });
      rpc.registerHandler(RPC_METHODS.DAEMON_PROVIDERS_PROBE, (request, context) => hub.probe(request, 'manual_refresh', { signal: context?.signal }));
      rpc.registerHandler('daemon.providers.models', request => hub.models(request));
      rpc.registerHandler(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
        request => hubModels.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse(request)));
      transport.call.mockImplementation(async ({ machineId, method, request, signal }) => {
        expect(machineId).toBe(fixture.machineId);
        signal?.throwIfAborted();
        const result = await rpc.handleRequest({ method: `${machineId}:${method}`, params: request,
          machineAdmission: { actorAccountId: 'account', custodianAccountId: 'account', machineId,
            installationId: 'installation', role: 'manage', encryptionMode: 'plain' } });
        signal?.throwIfAborted();
        if (method === RPC_METHODS.DAEMON_PROVIDERS_PROBE) return DaemonProviderProbeResponseV1Schema.parse(result);
        if (method === 'daemon.providers.models') return DaemonProviderModelsResponseV1Schema.parse(result);
        return DaemonProviderModelProjectionResponseV1Schema.parse(result);
      });
      const peer = createRuntimeProviderServices({ machineId: peerId, happyHomeDir: homeDir,
        featureGate: { isEnabled: () => true }, registry: fixture.contributes,
        resolveManagedPurposeBindingIntent: gateway.purposeBindingOwner.resolveBindingIntent,
      });
      const peerModels = createRuntimeProviderModelManagementServices({ machineId: peerId, happyHomeDir: homeDir,
        featureGate: { isEnabled: () => true }, registry: fixture.contributes,
        resolveManagedPurposeBindingIntent: gateway.purposeBindingOwner.resolveBindingIntent,
        acquireRuntimeLease: async () => {
          const lease = gateway.controller.tryAcquireRuntimeRegistry();
          if (!lease) throw new Error('Expected peer registry');
          return lease;
        },
        modelSettingsMutation: async (): Promise<never> => { throw new Error('No model-settings mutation'); },
      });
      const projectPeerModels = () => peerModels.projectModels({ machineId: peerId,
        agentTargetKey: fixture.agentTargetKey, sourceConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), mode: 'management' });
      const request = { connectionId: ProviderConnectionIdSchema.parse('run-gateway'), machineId: peerId };
      expect(await peer.probe(request)).toMatchObject({ status: 'error', error: { code: 'provider_not_enabled_on_machine' } });
      expect(transport.call).not.toHaveBeenCalled();
      const connections = createRuntimeProviderConnectionServices({ machineId: peerId, credentials, happyHomeDir: homeDir,
        featureGate: { isEnabled: () => true }, resolveRegistry: async () => fixture.contributes,
        resolveManagedPurposeBindingIntent: gateway.purposeBindingOwner.resolveBindingIntent,
        runtimeSummary: peer.summary,
      });
      const setEnabled = (enabled: boolean) => connections.mutateConnection({
        action: 'setEnabled', ...request, scope: 'machine', enabled,
      });
      const grant = await setEnabled(true);
      expect(grant, JSON.stringify(grant)).toMatchObject({ status: 'success' });
      expect(catalog.machineGrants.some(grant => grant.machineId === peerId)).toBe(true);
      expect(grant).toMatchObject({ status: 'success', connection: {
        authorized: true, grants: { machineState: 'valid' },
        deployment: { targetMachineId: peerId },
        gatewayPlacement: { kind: 'machine', machineId: fixture.machineId },
        runtime: { health: 'not_checked', modelCount: null },
      } });
      expect(transport.call).not.toHaveBeenCalled();
      expect(await peer.probe(request)).toMatchObject({ status: 'success', models: [{ id: 'gateway-model' }] });
      expect(await peer.models(request)).toMatchObject({ status: 'success', connectionId: request.connectionId,
        models: expect.arrayContaining([expect.objectContaining({ id: 'gateway-model' })]) });
      expect(await peer.models(request, undefined, { forceRefresh: true })).toMatchObject({ status: 'success',
        connectionId: request.connectionId,
        models: expect.arrayContaining([expect.objectContaining({ id: 'gateway-model', stale: false })]) });
      const experimental = await projectPeerModels();
      if (experimental.status !== 'success') throw new Error('Expected experimental source projection');
      const row = experimental.groups[0]!.rows.find(row => row.ref.modelId === 'gateway-model')!;
      expect(row.compatibility).toMatchObject({ result: { status: 'experimental' } });
      // Account preferences have their own version. A publication while the
      // hub resolves its upstream must not revoke an unchanged Gateway grant.
      pool = { generation: pool.generation + 1, policy: { autoSwitch: true } };
      expect(await peer.probe(request)).toMatchObject({ status: 'success', models: [{ id: 'gateway-model' }] });
      onTargetRead = () => {
        settingsVersion += 1;
        setActiveAccountSettingsSnapshot(snapshot());
      };
      const localAfterPolicyChange = await hub.probe({ connectionId: request.connectionId, machineId: fixture.machineId });
      expect(localAfterPolicyChange, JSON.stringify(localAfterPolicyChange)).toMatchObject({ status: 'success', models: [{ id: 'gateway-model' }] });
      const afterPolicyChange = await peer.probe(request);
      expect(afterPolicyChange, JSON.stringify(afterPolicyChange)).toMatchObject({ status: 'success', models: [{ id: 'gateway-model' }] });
      onTargetRead = () => {};
      const callHub = transport.call.getMockImplementation()!;
      // Spawn admission is part of Session creation, not a catalog probe. A
      // slow exact-Machine transport must not spend an unrelated probe cutoff.
      // Keep both daemons' projection/authorization owners real beneath it.
      let hubAnswered = () => {};
      let releaseReply = () => {};
      const answered = new Promise<void>(resolve => { hubAnswered = resolve; });
      const replyReleased = new Promise<void>(resolve => { releaseReply = resolve; });
      transport.call.mockClear();
      transport.call.mockImplementationOnce(async input => {
        // Delay the hub's genuine Home target-read boundary, so the test also
        // rejects a shorter cutoff hidden inside current-only hub projection.
        onTargetRead = async () => { hubAnswered(); await replyReleased; };
        const response = await callHub(input);
        onTargetRead = () => {};
        input.signal?.throwIfAborted();
        return response;
      });
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const admit = (machineId = peerId) => createRuntimeProviderSpawnAuthorizationAttempt({
        selection: SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 1, ref: {
          agentTargetKey: fixture.agentTargetKey, providerConnectionId: 'run-gateway', modelId: 'gateway-model',
        } }),
        machineId, agentTargetKey: fixture.agentTargetKey, agentId: fixture.agentId,
        lease: fixture.lease, getAccountSettingsSnapshot: snapshot,
        resolveManagedPurposeBindingIntent: gateway.purposeBindingOwner.resolveBindingIntent,
        readModelProjection: createAccountScopedProviderModelProjectionReader({
          serverUrl: 'https://home.example.test', readCredentials: async () => credentials,
          readAccountSettingsSnapshot: async () => snapshot(),
          isCurrent: () => getActiveAccountSettingsSnapshot()?.scopeKey === snapshot().scopeKey,
        }),
        materializationBaseDir: join(homeDir, 'spawn-materialization'),
      });
      const admission = admit();
      try {
        await Promise.race([answered, admission.then(result => {
          if (!result.ok) throw new Error(`Peer admission refused before its hub read: ${result.error.code}`);
        })]);
        await vi.advanceTimersByTimeAsync(35_000);
        releaseReply();
        const admitted = await admission;
        expect(admitted, JSON.stringify(admitted)).toMatchObject({ ok: true });
        expect(transport.call).toHaveBeenCalledTimes(1);
        if (admitted.ok) {
          const authorization = admitted.attempt.authorization;
          // Runner preparation reauthorizes the admitted selection through the
          // same owner as a live same-binding model change. It must reach the
          // selected hub even though the worker has no local catalog observation.
          const prepared = await authorizeSessionModelTransitionProviderTargetWithLease({
            sessionId: 'peer-session', machineId: peerId, agentId: fixture.agentId,
            agentTargetKey: fixture.agentTargetKey, lease: fixture.lease,
            input: { selection: { agentTargetKey: fixture.agentTargetKey,
              providerConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), modelId: 'gateway-model' },
              activeSelection: { agentTargetKey: fixture.agentTargetKey,
                providerConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), modelId: 'gateway-model' },
              activeSessionBindingMetadata: authorization.sessionBindingMetadata,
              managedPurposeBindingSnapshot: authorization.sessionBindingMetadata.managedPurposeBindings },
          });
          expect(prepared.runtimeBindingBasis.deployment).toMatchObject({ kind: 'managedLocal',
            gatewayPlacement: { kind: 'machine', machineId: fixture.machineId } });
          expect(prepared.model.id).toBe('gateway-model');
          expect(transport.call.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION)).toHaveLength(2);
          admitted.attempt.cleanupOnFailure();
        }
      } finally {
        releaseReply();
        await admission;
        vi.useRealTimers();
      }
      const machineUnavailable = {
        error: 'Machine unavailable',
        errorCode: RPC_ERROR_CODES.FORBIDDEN,
        failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: 403 },
      } as const;
      // Home can report a disconnected target without an admission diagnostic.
      const disconnected = { error: 'RPC target unavailable', errorCode: 'target_unavailable' } as const;
      const machineOffline = {
        ...machineUnavailable,
        machineAvailabilityDiagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
      };
      for (const acknowledgement of [disconnected, machineOffline, machineUnavailable]) {
        transport.call.mockImplementationOnce(input => {
          expect(input).toMatchObject({
            machineId: fixture.machineId,
            method: RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
            request: { sourceCatalog: true },
          });
          return callSocketRpc({
            socket: { connected: true, emit: () => undefined,
              emitWithAck: async () => ({ ok: false, effectAttempted: false, ...acknowledgement }) },
            target: { kind: 'machine', id: input.machineId },
            method: input.method, params: input.request, content: { mode: 'plain' },
          });
        });
        const refused = await admit();
        expect(refused).toMatchObject({ ok: false, error: {
          code: 'provider_gateway_machine_offline', retryable: true, action: 'retry',
          machineId: fixture.machineId, connectionId: request.connectionId,
          failureCause: 'failureCause' in acknowledgement ? acknowledgement.failureCause : { errorCode: acknowledgement.errorCode },
        } });
        if (refused.ok) throw new Error('Expected the offline Gateway to refuse admission');
        expect(describeProviderRefusalV1(refused.error)).toBe(
          'The computer this gateway runs on is offline. Start it, or choose another one for the gateway.',
        );
      }

      const otherRefusal = createProviderErrorV1('provider_connection_changed', {
        machineId: fixture.machineId, connectionId: request.connectionId,
      });
      transport.call.mockResolvedValueOnce({ status: 'error', error: otherRefusal });
      expect(await admit()).toEqual({ ok: false, error: otherRefusal });

      transport.call.mockImplementationOnce(async input => {
        expect(input).toMatchObject({ machineId: fixture.machineId, method: RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION });
        expect(input.request).not.toHaveProperty('sourceCatalog');
        throw createRpcCallError(machineOffline);
      });
      expect(await admit(fixture.machineId)).toMatchObject({ ok: false, error: {
        code: 'machine_offline', retryable: true, machineId: fixture.machineId, connectionId: request.connectionId,
        failureCause: machineUnavailable.failureCause,
      } });
      transport.call.mockImplementationOnce(async input => {
        const reply = DaemonProviderProbeResponseV1Schema.parse(await callHub(input));
        return reply.status === 'success' ? { ...reply, requestFingerprint: createProviderProbeRequestFingerprintV1({
          method: 'GET', endpointUrl: 'https://different-provider.invalid/v1', path: '/models', parser: 'openai-models', publicHeaders: {},
        }) } : reply;
      });
      expect(await peer.probe(request)).toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
      transport.call.mockImplementationOnce(async input => {
        const reply = DaemonProviderModelsResponseV1Schema.parse(await callHub(input));
        return reply.status === 'success' ? { ...reply, connectionRevision: reply.connectionRevision + 1 } : reply;
      });
      expect(await peer.models(request)).toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
      transport.call.mockImplementationOnce(async input => {
        const reply = await callHub(input);
        expect(await setEnabled(false)).toMatchObject({ status: 'success' });
        return reply;
      });
      expect(await peer.probe(request)).toMatchObject({ status: 'success', models: [{ id: 'gateway-model' }] });
      transport.call.mockClear();
      expect(await peer.probe(request)).toMatchObject({ status: 'error', error: { code: 'provider_not_enabled_on_machine' } });
      expect(transport.call).not.toHaveBeenCalled();
      expect(await setEnabled(true)).toMatchObject({ status: 'success' });
      expect(await peer.probe(request)).toMatchObject({ status: 'success', models: [{ id: 'gateway-model' }] });
      const projection = await projectPeerModels();
      expect(projection, JSON.stringify(projection)).toMatchObject({ status: 'success',
        groups: [{ connectionId: 'run-gateway', authorization: { authorized: true },
          rows: expect.arrayContaining([expect.objectContaining({ descriptor: expect.objectContaining({ id: 'gateway-model' }) })]) }],
      });
      expect(projection.status === 'success' ? projection.refreshFailures ?? [] : []).toEqual([]);
      expect(await peerModels.projectModels({ machineId: peerId, agentTargetKey: fixture.agentTargetKey }))
        .toMatchObject({ status: 'success', groups: [], hiddenSources: [{ connectionId: 'run-gateway',
          modelCount: projection.status === 'success' ? projection.groups[0]!.rows.length : 0 }] });
      expect(await peerModels.projectModels({ machineId: peerId, agentTargetKey: fixture.agentTargetKey,
        favoriteSelections: [{ agentTargetKey: fixture.agentTargetKey, providerConnectionId: request.connectionId, modelId: 'gateway-model' }] }))
        .toMatchObject({ status: 'success', groups: [{ connectionId: 'run-gateway', rows: [{ descriptor: { id: 'gateway-model' } }] }] });
      transport.call.mockImplementationOnce(async input => {
        const reply = DaemonProviderModelProjectionResponseV1Schema.parse(await callHub(input));
        return reply.status === 'success' ? { ...reply, groups: reply.groups.map(group => ({
          ...group, connectionRevision: group.connectionRevision + 1,
        })) } : reply;
      });
      expect(await projectPeerModels()).toMatchObject({ status: 'success', groups: [],
        refreshFailures: [{ error: { code: 'provider_authorization_changed' } }] });
      transport.call.mockImplementationOnce(async input => {
        const reply = await callHub(input);
        expect(await setEnabled(false)).toMatchObject({ status: 'success' });
        return reply;
      });
      expect(await projectPeerModels()).toMatchObject({ status: 'success',
        groups: [{ connectionId: 'run-gateway', authorization: { authorized: true } }] });
      transport.call.mockClear();
      expect(await projectPeerModels()).toMatchObject({ status: 'success', groups: [],
        refreshFailures: [{ error: { code: 'provider_not_enabled_on_machine' } }] });
      expect(transport.call).not.toHaveBeenCalled();
      expect(await setEnabled(true)).toMatchObject({ status: 'success' });
      expect(await projectPeerModels()).toMatchObject({ status: 'success',
        groups: [{ connectionId: 'run-gateway', authorization: { authorized: true } }] });
      const admitted = await admission;
      const bindingBasis = admitted.ok ? admitted.attempt.authorization.sessionBindingMetadata.runtimeBindingBasis : undefined;
      if (!bindingBasis) throw new Error('Expected admitted Gateway binding');
      await exerciseGatewayStreamJourney({ fixture, upstream, bindingBasis, snapshot: () => {
        const active = getActiveAccountSettingsSnapshot();
        if (!active) throw new Error('Expected current Account owner snapshot');
        return active;
      }, hubModels, peerId, setEnabled,
        deliverPending: async send => {
          const nativeFetch = globalThis.fetch;
          // Readiness observes public features; Session compatibility reads the
          // authenticated projection. Both are the same controlled Home here.
          vi.stubGlobal('fetch', ((url, init) => ['/v1/features', '/v1/features/authenticated'].includes(new URL(String(url)).pathname)
            ? Promise.resolve(new Response(JSON.stringify({ features: {}, capabilities: { session: {
              runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 1 }, publisherAuthority: { protocolVersion: 1 },
            } } }), { status: 200, headers: { 'content-type': 'application/json' } })) : nativeFetch(url, init)) satisfies typeof fetch);
          const localId = 'fresh-original';
          let claims = 0;
          const activityHome = createSessionRuntimeActivityHomeStub({ machineId: fixture.machineId });
          const transcriptHome = createSessionTranscriptHomeStub();
          const socket = createApiSessionSocketStub({ emitWithAck: async (event, payload) => {
            const homeAnswer = activityHome.answer(event, payload) ?? transcriptHome.answer(event, payload);
            if (homeAnswer !== null) return homeAnswer;
            if (event === SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1) {
              const settlement = SessionPendingAdmissionSettlementRequestV1Schema.parse(payload);
              expect(settlement).toMatchObject({ sessionId: 'main-two', localId, decision: { kind: 'admit' } });
              return SessionPendingAdmissionSettlementResponseV1Schema.parse({ v: 1, result: { status: 'accepted', localId } });
            }
            if (event !== 'pending-materialize-next') return resolveApiSessionSocketDefaultAck(event, payload);
            claims += 1;
            return { ok: true, didMaterialize: true, didWrite: false, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 2,
              deliveryState: { mode: 'provider', unresolved: true }, message: { id: null, seq: null, localId,
                messageRole: 'user', providerAction: 'send', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'pending-fresh' },
                  meta: { source: 'ui' } } }, createdAt: 1, updatedAt: 1 } };
          } });
          bindApiSessionSocketPairMock(socketBoundary.io, { sessionSocket: socket, userSocket: createApiSessionSocketStub(), fallbackSocket: socket });
          const client = createTestApiSessionClient(ApiSessionClient, credentials.token,
            createMockSession({ id: 'main-two', encryptionMode: 'plain', pendingCount: 1, pendingVersion: 1 }),
            { localMachineId: fixture.machineId, durableMutationDeliveryInitiallyActive: false });
          const queue = new MessageQueue2<{ id: string }>(() => 'mode');
          client.onUserMessage(message => queue.pushImmediate(message.content.text, { id: 'mode' }));
          const consumer = createSessionProviderInputConsumer({ messageQueue: queue, refreshBeforeQueuedBatch: false, reconcileWhenEmpty: 'skip',
            session: { waitForMetadataUpdate: signal => client.waitForMetadataUpdate(signal), getMetadataSnapshot: () => client.getMetadataSnapshot(),
              materializeNextPendingMessageSafely: options => client.materializeNextPendingMessageSafely(options),
              hasPendingProviderInput: () => client.hasPendingProviderInput(localId),
              reconcilePendingProviderInputCustodyBeforeMaterialization: options => client.reconcilePendingProviderInputCustodyBeforeMaterialization(options) } });
          const stop = new AbortController();
          try {
            if (!Reflect.get(client, 'sessionSyncPendingInputServerContractResult')) {
              await new Promise<void>(resolve => client.once('session-sync-server-contract', resolve));
            }
            expect(Reflect.get(client, 'sessionSyncPendingInputServerContractResult')).toMatchObject({ pendingInputProtocolVersion: 1 });
            const batch = await consumer.waitForNextInput({ abortSignal: stop.signal });
            expect(batch?.message).toBe('pending-fresh');
            if (!batch) throw new Error('Expected retained Pending input');
            await send(batch.message);
            expect(claims).toBe(1); expect(queue.size()).toBe(0);
            expect(client.hasPendingProviderInput(localId)).toBe(true);
          } finally { stop.abort(); await client.close(); vi.unstubAllGlobals(); }
        } });
      const ownedSnapshot = getActiveAccountSettingsSnapshot();
      resetActiveAccountSettingsSnapshotForTests();
      expect(await peerModels.projectModelsForAccount({ machineId: peerId, agentTargetKey: fixture.agentTargetKey,
        sourceConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), mode: 'management' }, {
        getAccountSettingsSnapshot: () => ownedSnapshot,
        resolveManagedPurposeBindingIntent: gateway.purposeBindingOwner.resolveBindingIntent,
        accountReadScope: { serverUrl: 'https://account-owner.test', readCredentials: async () => credentials,
          readAccountSettingsSnapshot: async () => ownedSnapshot, isCurrent: () => true },
        signal: new AbortController().signal, isCurrent: () => true,
      })).toMatchObject({ status: 'success', groups: [{ connectionId: 'run-gateway', authorization: { authorized: true } }] });
    } finally { await upstream.close(); await fixture.cleanup(); }
  }), 300_000);

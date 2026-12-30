import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createConnectedAccountPurposeMaterializer } from '@happier-dev/cli-common/connectedAccounts';
import { createPlainSessionOwnerMetadataEnvelopeV1, SessionMetadataInactiveModelIntentOwnerPatchV1Schema, SessionMetadataTuplePatchV1Schema, SessionOwnerMetadataV1Schema,
  ConnectedServiceBindingsV2Schema, V2SessionRecordSchema, type ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { ProviderBoundModelRefSchema } from '@happier-dev/protocol/providers/selection/v1';
import { createSessionActiveModelSelection, readSessionModelRefProviderConnectionId, SessionModelSelectionV2Schema, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { projectAgentSessionProviderBindingV1, readSessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { createSessionOwnerMetadataV1, projectSessionOwnerCompatibilityViewV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { DaemonProviderModelProjectionRequestV1Schema } from '@happier-dev/protocol/rpc/providers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createSessionConfigOptionEnvironmentOwner, registerMachineSessionConfigOptionRpcHandlers } from '@/api/machine/rpcHandlers.sessionConfigOptions';
import type { Metadata } from '@/api/types';
import type { RpcHandlerMap } from '@/api/rpc/types';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createSessionRuntimeModelsPublisher } from '@/agent/runtime/controls/sessionRuntimeModelsPublisher';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import { applyActiveModelFacts } from '@/providers/sessions/applyActiveModelFacts';
import { createSessionModelTransitionCoordinator } from '@/providers/sessions/sessionModelTransitionCoordinator';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { mergeSessionMetadataForStartup } from '@/agent/runtime/mergeSessionMetadataForStartup';
import { projectAgentSessionConfigurationFromMetadataSnapshot } from '@/agent/runtime/sessionConfigOptionOverrideSync';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY, parseSessionConnectedServicesBindingsJson } from '@/agent/runtime/sessionConnectedServicesBindingsEnv';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createAccountSettingsConnectedAccountSecrets, createQualifiedConnectedAccountDaemonPersistence } from '@/daemon/connectedServices/qualifiedConnectedAccountDaemonPersistence';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { createConnectedAccountRequestAuthService } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthService';
import { createDaemonQualifiedRequestAuthCallbacks } from '@/daemon/connectedServices/requestAuth/createDaemonQualifiedRequestAuthCallbacks';
import { resolveSessionRuntimeSnapshot } from '@/daemon/sessions/runtimeSnapshot/resolveSessionRuntimeSnapshot';
import { prepareDaemonProviderLaunch } from '@/daemon/spawn/prepareDaemonProviderLaunch';
import { prepareDaemonSpawnChildEnvironment } from '@/daemon/spawn/prepareDaemonSpawnChildEnvironment';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { setSessionModel } from '@/session/services/setSessionModel';
import { setSessionPermissionMode } from '@/session/services/setSessionPermissionMode';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { logger } from '@/ui/logger';
import type { ProviderBindingLaunchHandoffV1 } from '@/plugins/runtime/providerBindings/handoff';
import { createManagedRunLaunchFixture, materializeFixtureGatewaySession, materializeRunnerConnectedAccountForTest } from './managedRunLaunch.testkit';
import { prepareProviderLaunch } from './prepareLaunch';
import { createProviderLaunchResourceScope } from './resourceScope';

const service = { pluginId: 'acme.shared-registry', localId: 'accounts' };
const serviceKey = 'acme.shared-registry/accounts';
const purpose = { consumer: { pluginId: 'acme.shared-registry', localId: 'gateway' }, purpose: 'upstream' };
const sessionId = 'c123456789012345678901234';
const usual = 'usual-account';
const picked = 'picked-account';
const account = (accountId: string) => ({ purpose, target: { kind: 'account' as const, account: { service, accountId } } });
const savedAccount = (accountId: string): ConnectedServiceBindingsV2 => ({ v: 2, bindingsByServiceId: {
  [serviceKey]: { source: 'connected', selection: 'profile', profileId: accountId } } });

const pool = { purpose, target: { kind: 'group' as const, service, groupId: 'picked-pool' } };

describe('one model on two accounts of the same service', () => {
  it.each(['profile', 'pool', 'gateway'] as const)('uses the favourite %s route and edited effort when reopening after normal Stop', async source => {
    await withConfiguredDaemonTestHome({ prefix: 'picked-model-account-' }, async ({ homeDir }) => {
      const vendorSaw: { authorization: string; model: string; effort?: string }[] = [];
      let readAuthorization: (capability: unknown) => Promise<string> = async () => 'none';
      // The vendor. It is told who pays by the header the account gateway would send it.
      const vendor = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        vendorSaw.push({ authorization: await readAuthorization(request.headers['x-fixture-capability']),
          model: body.model, effort: body.reasoning?.effort });
        response.writeHead(200).end('answered');
      });
      vendor.listen(0, '127.0.0.1');
      await once(vendor, 'listening');
      const address = vendor.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP vendor');
      const favouriteModel = { id: 'other', name: 'Other', capabilities: { reasoningControls: 'supported' as const }, modelOptions: [{
        id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: 'Effort', type: 'select' as const, currentValue: 'medium',
        options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }],
      }] };
      const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
        physicalGateway: true, sourceEnvelopeTransport: 'cpx-v1', useSavedAccountToken: true, supportsReasoningEffort: true,
        ...(source === 'gateway' ? { gatewayCatalog: { source: 'static', manualModelPolicy: 'catalog-only',
          staticModels: [favouriteModel] } } : {}),
        upstreamUrl: `http://127.0.0.1:${address.port}/responses`, connectedAccountModels: [{ id: 'example', name: 'Example' }, favouriteModel],
        resolveAccountTarget: async (target, signal) => {
          signal.throwIfAborted();
          if (target.kind === 'account') return { account: target.account, displayName: 'Fixture account' };
          if (target.kind !== 'group' || target.groupId !== pool.target.groupId) throw new Error('Unexpected pool');
          return { account: { service, accountId: picked }, displayName: 'Fixture pool',
            group: { groupId: target.groupId, generation: 1 } };
        },
      });
      const gateway = fixture.gateway!;
      const credentials = { token: 'owner-token', encryption: null };
      const getAccountEncryptionMode = async () => 'plain' as const;
      const persistence = createQualifiedConnectedAccountDaemonPersistence({ credentials, getAccountEncryptionMode,
        secrets: createAccountSettingsConnectedAccountSecrets({ expectedScopeKey: resolveAccountSettingsScopeKey(credentials) }) });
      const established = createQualifiedConnectedAccountEstablishedRuntimeOwner({ credentials,
        reloadController: gateway.controller, getAccountEncryptionMode, configuration: persistence.configuration });
      const unused = async (): Promise<never> => { throw new Error('Unrelated Account operation'); };
      const accounts = createConnectedAccountPurposeBindingOwner({ credentialOwnerAccountId: 'owner',
        store: { read: async () => ({ v: 1, bindings: [] }), update: unused, subscribe: () => ({ dispose() {} }) },
        selectTarget: unused,
        resolveTarget: async (target, signal) => (await gateway.purposeBindingOwner.resolveBindingIntentSelection({
          purpose, target, serviceRefs: [service], signal })).resolved,
        resolveCredentialRevision: (ref, signal) => established.readCredentialRevision({ account: ref, signal }),
        materializeAccount: createConnectedAccountPurposeMaterializer(established),
        projectTargetAccounts: unused, assertTargetAccountMaterializable: unused });
      const requestAuth = createConnectedAccountRequestAuthService({
        ...createDaemonQualifiedRequestAuthCallbacks({ withSessionAccountContext: vi.fn(unused) }),
        refreshAfterAuthFailure: unused, reportQuotaFailure: unused });
      readAuthorization = async capability => {
        const subject = gateway.requestAuthRegistry.authenticate(capability);
        if (!subject) return 'refused';
        return String((await requestAuth.lookupRequestAuth({ subject, purpose })).headers.authorization);
      };

      // The Home: one stopped Session that ran on the usual account, and the two accounts' sign-ins.
      const ref = { source: 'connected_account' as const, purpose, endpointTemplateId: 'api', agentTargetKey: fixture.agentTargetKey, modelId: 'example' };
      const favouriteRef = source === 'gateway'
        ? { source: 'account_provider_connection' as const, agentTargetKey: fixture.agentTargetKey,
          providerConnectionId: fixture.record.connectionId, modelId: favouriteModel.id }
        : { ...ref, modelId: favouriteModel.id };
      let row = V2SessionRecordSchema.parse({ id: sessionId, seq: 3, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
        encryptionMode: 'plain', metadataVersion: 1, metadataLayoutVersion: 1, dataEncryptionKey: null, share: null,
        agentState: null, agentStateVersion: 1, metadata: JSON.stringify({ v: 1, agentPresentation: { agentId: fixture.agentId } }),
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(SessionOwnerMetadataV1Schema.parse({ v: 1,
          workspace: { flavor: fixture.agentId }, runtime: { modelSelectionIntentV2: { v: 2, updatedAt: 5, ref } },
          connectedServices: { connectedServices: savedAccount(usual), connectedServicesUpdatedAt: 5 } })) });
      const get = vi.spyOn(axios, 'get').mockImplementation(async (rawUrl) => {
        const url = new URL(String(rawUrl));
        if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (url.pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
        if (url.pathname !== '/v4/connect/qualified/credential') throw new Error(`Unexpected GET ${url.pathname}`);
        const accountId = [usual, picked].find(id => url.search.includes(id));
        if (!accountId) throw new Error('Unexpected account');
        return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: { service, accountId },
          authenticationModeId: 'manual', revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
          configurationRevision: null, metadata: { scopes: [] }, content: { t: 'plain', v: { v: 1, values: { token: accountId } } } }) };
      });
      const patch = vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
        const inactive = SessionMetadataInactiveModelIntentOwnerPatchV1Schema.safeParse(body);
        const tuple = inactive.success ? null : SessionMetadataTuplePatchV1Schema.parse(body);
        if (tuple?.mode === 'shared_editor' || tuple?.mode === 'owner_migration') throw new Error('Expected owner patch');
        const write = inactive.success ? inactive.data : tuple;
        if (!write) throw new Error('Expected metadata write');
        row = { ...row, ownerMetadata: write.ownerMetadata, metadata: write.sharedMetadata.ciphertext,
          metadataVersion: row.metadataVersion + 1,
          ...(tuple ? { agentState: tuple.agentState.ciphertext, agentStateVersion: (row.agentStateVersion ?? 0) + 1 } : {}) };
        return { status: 200, data: { success: true, metadataLayoutVersion: 1,
          sharedMetadata: { version: row.metadataVersion }, agentState: { version: row.agentStateVersion } } };
      });

      const accountAuthority = { readCredentials: async () => credentials, connectedAccountsOwner: accounts,
        operationAuthority: gateway.operationAuthority.forPurposeBindingOwner(accounts) };
      const launch = (connectedServices: ConnectedServiceBindingsV2 | null | undefined, favourited: boolean, selection: SessionModelSelection | null) => prepareProviderLaunch({
        selection: selection ?? { v: 2, updatedAt: 7, ref: favourited ? { ...ref, modelId: 'other' } : ref }, backendTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
        machineId: fixture.machineId, agentId: fixture.agentId, previousBinding: null, connectedServices: connectedServices ?? null, featureEnabled: true,
        resolvePrerequisites: async () => ({ ok: true }), createAuthorizationAttempt: unused,
        managedPurposeContext: { lease: fixture.lease, happyHomeDir: homeDir,
          resolveManagedPurposeBindingIntentSelection: accounts.resolveBindingIntentSelection, purposeBindings: accounts,
          accountAuthority,
          ...(favourited ? { restartCredentialAdmission: { operationId: 'previous-runner', joinsSavedAccounts: true,
            binding: source === 'pool' ? pool : account(picked), requestAuth } } : {}) } });
      /** Starts the Session, sends one message, and returns what the vendor saw and what the start saved. */
      const startAndAsk = async (
        connectedServices: ConnectedServiceBindingsV2 | null | undefined,
        options: { favourite?: true; reopened?: { selection: ReturnType<typeof SessionModelSelectionV2Schema.parse>; metadata: Metadata } } = {},
      ) => {
        const isGateway = source === 'gateway' && Boolean(options.favourite || options.reopened);
        const prepared = isGateway ? null : await launch(connectedServices, options.favourite === true, options.reopened?.selection ?? null);
        if (prepared && (!prepared.ok || prepared.kind !== 'managedPurpose')) throw new Error(JSON.stringify(prepared));
        const resources = createProviderLaunchResourceScope();
        const redaction = createProviderRedactionLease({ values: [] });
        try {
          const backendTarget = { kind: 'backend' as const, backendId: fixture.agentId };
          const modelSelection = options.reopened?.selection ?? SessionModelSelectionV2Schema.parse({
            v: 2, updatedAt: 7, ref: prepared?.selection ?? favouriteRef,
          });
          const favourite = options.favourite && !isGateway ? { preparedRestartReasoningEffort: 'high' } : {};
          const sessionConfigOptionOverrides = options.reopened?.metadata.sessionConfigOptionOverridesV1;
          const replacement = await prepareDaemonProviderLaunch({
            options: { directory: homeDir, backendTarget, machineId: fixture.machineId, existingSessionId: sessionId, sessionConfigOptionOverrides },
            effectiveBackendTarget: backendTarget, catalogAgentId: fixture.agentId, modelSelection, ...favourite,
            profileEnvironmentVariables: {}, daemonSpawnHooks: null, persistedProviderBinding: readSessionProviderBindingMetadataV1(options.reopened?.metadata),
            normalizedExistingSessionId: sessionId, processEnv: {}, accountSettingsSnapshot: fixture.snapshot,
            providerRuntimeHomeDir: homeDir, resolveProvidersFeatureEnabled: () => true,
            resolveManagedPurposeBindingIntentSelection: unused,
            resolveManagedPurposeBindingIntent: gateway.purposeBindingOwner.resolveBindingIntent,
            pluginRuntimeLease: { currentRegistry: fixture.lease.registry, projectRefusals: undefined,
              acquire: async () => fixture.lease, release: async () => {} },
            launchResourceScope: resources, ...(prepared ? { preparedManagedPurpose: prepared } : {}) });
          if (!replacement.ok) throw new Error(JSON.stringify(replacement.result));
          const child = await prepareDaemonSpawnChildEnvironment({ options: replacement.options,
            effectiveModelSelection: modelSelection, terminal: undefined, resolvedAgentId: fixture.agentId,
            profileEnvironmentVariables: {}, daemonSpawnHooks: null, pluginRuntimeRegistry: fixture.lease.registry, processEnv: {},
            connectedServiceAuth: null, connectedServiceMaterializationIdentity: null, providerBindingAttempt: replacement.attempt,
            admittedAgentCliLaunch: replacement.admittedAgentCliLaunch,
            providerToolPrerequisitesAdmitted: replacement.providerToolPrerequisitesAdmitted,
            managedPurpose: replacement.managedPurpose, providerAgentTargetKey: replacement.agentTargetKey,
            providerDiagnosticRedactionLease: redaction, launchResourceScope: resources });
          if (!child.ok) throw new Error(JSON.stringify(child.result));
          const { environment, handoff }: { environment: NodeJS.ProcessEnv; handoff: ProviderBindingLaunchHandoffV1 } = await (async () => {
            if (isGateway) {
              const { attempt } = replacement;
              if (!attempt || !('materializeManagedEndpoint' in attempt)) throw new Error('Expected Gateway admission');
              return materializeFixtureGatewaySession({ fixture, attempt, resources, sessionId });
            }
            return materializeRunnerConnectedAccountForTest({
              child, resources, sessionId, processEnv: {},
              provider: { agentId: fixture.agentId, machineId: fixture.machineId, lease: fixture.lease,
                happyHomeDir: homeDir, purposeBindings: accounts, accountAuthority,
                resolveManagedPurposeBindingIntentSelection: accounts.resolveBindingIntentSelection },
            });
          })();
          const providerBinding = handoff.providerBinding ?? (handoff.sessionBindingMetadata
            ? projectAgentSessionProviderBindingV1({ metadata: handoff.sessionBindingMetadata, materialization: handoff.materialization })
            : null);
          if (!providerBinding) throw new Error('Expected an admitted Provider binding');
          const selection = ProviderBoundModelRefSchema.parse({ agentTargetKey: modelSelection.ref.agentTargetKey,
            providerConnectionId: readSessionModelRefProviderConnectionId(modelSelection.ref), modelId: modelSelection.ref.modelId });
          const startup = createSessionMetadata({ flavor: fixture.agentId, machineId: fixture.machineId, directory: homeDir,
            modelSelectionIntent: modelSelection,
            launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: { ...child.extraEnvForChild } }) });
          const previous = createSessionMetadata({ flavor: fixture.agentId, machineId: fixture.machineId, directory: homeDir,
            modelSelectionIntent: { v: 2, updatedAt: 5, ref },
            launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }) }).metadata;
          const metadata = mergeSessionMetadataForStartup({ current: options.reopened?.metadata ?? previous, next: startup.metadata,
            nowMs: 8, modelOverride: modelSelection, mode: 'attach' });
          const open = projectAgentSessionConfigurationFromMetadataSnapshot({ metadata,
            modelSelection: selection,
            providerModelOptions: providerBinding.model.modelOptions ?? null,
            model: { value: modelSelection.ref.modelId, updatedAtMs: modelSelection.updatedAt },
            mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default', updatedAtMs: 0 } });
          const effort = open.options[PROVIDER_REASONING_EFFORT_OPTION_ID]?.value;
          const ask = async () => {
            const response = await fetch(`${environment.RUN_PROVIDER_URL}/responses`, { method: 'POST', headers: {
              authorization: `Bearer ${environment.RUN_PROVIDER_TOKEN}`, 'content-type': 'application/json' },
              body: JSON.stringify({ model: open.model.value, reasoning: { effort }, input: 'hello' }) });
            expect(await response.text()).toBe('answered');
          };
          if (options.favourite) {
            const runner = { pid: 123, processStartTimeMs: 1000 };
            const target = { selection, connectedAccountSelection: handoff.selection,
              providerBinding, sessionBindingMetadata: handoff.sessionBindingMetadata ?? null,
              runtimeBindingBasis: handoff.sessionBindingMetadata?.runtimeBindingBasis ?? null,
              policy: 'live' as const, revalidateBeforeEffect: async () => true };
            const publications = createNativeAgentSessionPublications({ agentId: fixture.agentId, session: null,
              signal: new AbortController().signal, isCurrent: () => true, supportsInFlightSteer: false });
            const binding = publications.services.models.bind({
              read: () => ({ models: null, currentModelId: open.model.value,
                currentModelEvidence: 'provider_observed', catalogConfidence: 'account_unverified' }),
              subscribe: () => ({ dispose() {} }),
            });
            const home = createMutableApiSessionClientFixture<Metadata>({ sessionId, metadata });
            const publisher = createSessionRuntimeModelsPublisher({
              agentId: fixture.agentId, agentTargetKey: selection.agentTargetKey, runnerProcessIdentity: runner,
              initialActiveTarget: target, session: home, source: publications.modelsSource,
            });
            const coordinator = createSessionModelTransitionCoordinator({
              runId: 'fixture-runner', agentTargetKey: target.selection.agentTargetKey,
              initialActiveTarget: target, initialActiveTargetConfirmed: false,
              readModelSelectionIntent: () => modelSelection,
              isCurrentRun: () => true, checkCurrentPublisherAuthority: async () => true,
              authorize: unused, publishIntent: unused, applyRuntime: unused,
              publishActive: async (target, evidence) => {
                const activeSelectionV1 = createSessionActiveModelSelection({ selection: target.selection,
                  source: evidence === 'runtime_apply' ? evidence : 'runtime_readback', runner,
                  connectedAccountSelection: handoff.selection, teamCredentialModel: null });
                await publisher.publishActiveSelection({ selection: target.selection, activeSelectionV1,
                  publishActive: () => home.updateMetadataAsCurrentPublisher(current =>
                    applyActiveModelFacts(current, target, fixture.agentId, activeSelectionV1)),
                });
              },
              revokeActiveSelectionProof: selection => publisher.releaseActiveSelectionAuthority({ selection }),
              fencePromptAdmission: unused, clearPromptAdmission: unused, transferPromptAdmission: unused,
              readRuntimeModelId: () => publications.modelsSource.read().currentModelId ?? null,
              subscribeRuntimeModelChanges: listener => {
                const subscription = publications.modelsSource.subscribe(snapshot => listener(snapshot.currentModelId));
                return () => subscription.dispose();
              },
            });
            const base = createLifecycleParams({ sessionId });
            const session = Object.assign(base.session, home, {
              hasOwnerMetadataAuthority: () => true,
              endSessionAndClose: async () => {
                const stored = home.getMetadataSnapshot();
                if (!stored) throw new Error('Expected ended Session metadata');
                const owner = createSessionOwnerMetadataV1({ metadata: stored });
                if (!owner.ok) throw new Error(JSON.stringify(owner));
                row = { ...row, active: false, metadataVersion: row.metadataVersion + 1,
                  ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata),
                  metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata: stored })) };
                await home.close();
              },
            });
            const runnerProcess = new EventEmitter();
            const resetOrDisposeRuntime = async () => { binding.dispose(); };
            const runtime = { ...base.runtime, resetOrDisposeRuntime };
            const hookRuntime = { ...base.hookRuntime, resetOrDisposeRuntime };
            try {
              await coordinator.reconcileRuntimeModel();
              await publisher.flush();
              expect(home.getMetadataSnapshot()?.sessionModelsV1?.activeSelectionV1)
                .toMatchObject({ selection });
              await runSessionLoopLifecycle({
                ...base, session, runtime, hookRuntime, runtimeDirectory: homeDir,
                deps: {
                  ...base.deps,
                  registerRunnerTerminationHandlersFn: params =>
                    registerRunnerTerminationHandlers({ ...params, process: runnerProcess, exit() {} }),
                  runPermissionModePromptLoopFn: async () => {
                    await ask();
                    runnerProcess.emit('SIGTERM');
                  },
                  onBeforeSessionClose: () => publisher.stopAndDrain(),
                },
              });
            } finally {
              await coordinator.dispose();
              publisher.dispose();
              binding.dispose();
              publications.dispose();
            }
          } else {
            await ask();
          }
          return { paidBy: vendorSaw.at(-1)?.authorization, prompt: vendorSaw.at(-1), saved: parseSessionConnectedServicesBindingsJson(
            child.extraEnvForChild[HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY] ?? null) };
        } finally { await resources.retire(); redaction.close(); }
      };
      /** What a start of the stopped Session reads from its saved record. */
      const readSaved = () => {
        if (row.ownerMetadata?.t !== 'plain') throw new Error('Expected plain Session record');
        const defaults = createSessionMetadata({ flavor: fixture.agentId, machineId: fixture.machineId, directory: homeDir,
          launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }) }).metadata;
        const metadata = { ...defaults, ...projectSessionOwnerCompatibilityViewV1({
          sharedMetadata: JSON.parse(row.metadata), ownerMetadata: row.ownerMetadata.v,
        }) } as Metadata;
        const { spawnOptions } = resolveSessionRuntimeSnapshot({
          incomingOptions: { directory: homeDir, existingSessionId: sessionId }, persistedMetadata: metadata });
        return { ...spawnOptions, metadata,
          connectedServices: ConnectedServiceBindingsV2Schema.parse(spawnOptions.connectedServices ?? { v: 2, bindingsByServiceId: {} }) };
      };
      try {
        expect((await startAndAsk(readSaved().connectedServices)).paidBy).toBe(`Bearer ${usual}`);

        // Picked while running: the replacement opens it, answers and stops normally.
        const restarted = await startAndAsk(savedAccount(usual), { favourite: true });
        const favouriteAuthorization = source === 'gateway' ? 'Bearer fixture-upstream' : `Bearer ${picked}`;
        expect(restarted.prompt).toEqual({
          authorization: favouriteAuthorization, model: 'other', effort: source === 'gateway' ? undefined : 'high',
        });

        const projectModels = createRuntimeProviderModelManagementServices({
          machineId: fixture.machineId, happyHomeDir: homeDir, featureGate: { isEnabled: () => true },
          acquireRuntimeLease: async () => fixture.lease,
          getAccountSettingsSnapshot: () => fixture.snapshot,
          resolveManagedPurposeBindingIntentSelection: accounts.resolveBindingIntentSelection,
          modelSettingsMutation: unused,
        }).projectModels;
        const handlers: RpcHandlerMap = new Map();
        registerMachineSessionConfigOptionRpcHandlers({
          rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
          withEnvironment: createSessionConfigOptionEnvironmentOwner({
            credentials, machineId: fixture.machineId, serverId: 'home',
            withSessionAccountContext: async (_sessionId, operation) => operation(null),
            withSessionAccountHome: unused,
            projectModels: (request, signal, context) =>
              projectModels(DaemonProviderModelProjectionRequestV1Schema.parse(request), signal, context),
          }),
        });
        const setEffort = handlers.get(RPC_METHODS.DAEMON_SESSION_CONFIG_OPTION_SET)!;
        const request = { sessionId, configId: PROVIDER_REASONING_EFFORT_OPTION_ID, valueId: 'low' };
        const savedRuntime = row.ownerMetadata?.t === 'plain' ? row.ownerMetadata.v.runtime : null;
        expect(savedRuntime?.lifecycleState).toBe('stopped');
        expect(savedRuntime?.sessionModelsV1?.activeSelectionV1).toBeUndefined();
        expect(savedRuntime?.modelSelectionIntentV2).toMatchObject({ ref: favouriteRef });
        if (source === 'gateway') {
          expect(readSessionProviderBindingMetadataV1(readSaved().metadata)).toMatchObject({
            connectionId: fixture.record.connectionId, model: { id: favouriteModel.id },
          });
        } else {
          expect(savedRuntime?.sessionModelsV1?.availableModels.find(model => model.id === favouriteModel.id)?.modelOptions)
            .toContainEqual(expect.objectContaining({ id: PROVIDER_REASONING_EFFORT_OPTION_ID,
              options: expect.arrayContaining([expect.objectContaining({ value: 'low' })]) }));
          expect(readSaved().connectedServices.bindingsByServiceId[serviceKey]).toMatchObject(source === 'pool'
            ? { selection: 'group', groupId: pool.target.groupId }
            : { selection: 'profile', profileId: picked });
        }
        const receipt = await runWithServerHttpBaseUrl('https://home.example.test', () => setEffort(request));
        expect(receipt).toEqual({ ...request, metadataVersion: row.metadataVersion });
        expect(row.ownerMetadata?.t === 'plain' ? row.ownerMetadata.v : null).toMatchObject({ runtime: { sessionConfigOptionOverridesV1: {
          overrides: { [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: 'low' } },
        } } });

        const saved = readSaved();
        expect(saved.modelSelection).toMatchObject({ ref: favouriteRef });
        const reopened = await startAndAsk(saved.connectedServices, {
          reopened: { selection: SessionModelSelectionV2Schema.parse(saved.modelSelection), metadata: saved.metadata },
        });
        expect(reopened.prompt).toEqual({ authorization: favouriteAuthorization, model: 'other', effort: 'low' });

        const log = vi.spyOn(logger, 'infoFile');
        try {
          await expect(runWithServerHttpBaseUrl('https://home.example.test', () => setEffort({
            ...request, valueId: 'unoffered',
          }))).rejects.toMatchObject({ rpcErrorCode: 'session_config_option_choice_not_offered' });
          expect(log).toHaveBeenCalledWith('[API] session_config_option_choice_not_offered', { code: 'session_config_option_choice_not_offered' });
        } finally {
          log.mockRestore();
        }

        await expect(runWithServerHttpBaseUrl('https://home.example.test', () => setSessionPermissionMode({
          credentials, idOrPrefix: sessionId, permissionMode: 'yolo',
        }))).resolves.toMatchObject({ ok: true });
        expect(row.ownerMetadata?.t === 'plain' ? row.ownerMetadata.v.runtime : null).toMatchObject({ permissionMode: 'yolo' });

        if (source === 'gateway') return;

        // Picked while stopped.
        const pickStopped = (accountId: string) => runWithServerHttpBaseUrl('https://home.example.test', () => setSessionModel({
          credentials, idOrPrefix: sessionId, modelSelection: ref, connectedAccountBinding: account(accountId) }));
        expect(await pickStopped(picked)).toMatchObject({ ok: true, status: 'intent_updated' });
        expect(readSaved().modelSelection).toMatchObject({ ref });
        const woken = await startAndAsk(readSaved().connectedServices);
        expect(woken.paidBy).toBe(`Bearer ${picked}`);
        expect((await startAndAsk(woken.saved)).paidBy).toBe(`Bearer ${picked}`);
        expect(await pickStopped(usual)).toMatchObject({ ok: true });
        expect((await startAndAsk(readSaved().connectedServices)).paidBy).toBe(`Bearer ${usual}`);
      } finally {
        get.mockRestore();
        patch.mockRestore();
        await fixture.cleanup();
        vendor.closeAllConnections();
        await new Promise<void>(resolve => vendor.close(() => resolve()));
      }
    });
  });
});

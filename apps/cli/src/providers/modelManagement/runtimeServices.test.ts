import { applySessionProviderBindingMetadataV1, SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { plainShareAdmission, recordedShareAdmission, shareEntry } from '@/providers/broker/teamCredentialShareAdmission.testkit';
import { TeamCredentialShareRecordUnavailableError } from '@/providers/broker/teamCredentialShareAdmission';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { createProviderActionExecuteV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';
import { handleActionsCommand } from '@/cli/commands/actions';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { PluginConnectedAccountAuthenticationV2Schema, PluginConnectedAccountDescriptorContributionV2Schema } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { resolveProviderConnectedAccountDeclarationsV1 } from '@happier-dev/protocol/providers/contributions';
import { createCliActionInventoryDeps } from '@/session/actions/cliActionDeps/createCliActionInventoryDeps';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { withSavedSecretMaterializer } from '@/settings/secrets/savedSecretCatalog.testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { logger } from '@/ui/logger';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as persistence from '@/persistence';
import {
  AccountSettingsSchema,
  DEFAULT_PROVIDER_SETTINGS_V1,
  ProviderConnectionIdSchema,
  ProviderConnectionSecurityFingerprintV1Schema,
  ProviderContributionV1Schema,
  ProviderEndpointRuntimeStateRecordV1Schema,
  ProviderEndpointRuntimeStateV1Schema,
  ProviderEndpointTemplateV1Schema,
  ProviderRuntimeStateFileV1Schema,
  ProviderSettingsV1Schema,
  createProviderCatalogFingerprintV1,
  createProviderEndpointFingerprintV1,
  createProviderProbeRequestFingerprintV1,
  createEmptyProviderRuntimeStateFileV1,
  splitProviderSettingsV1,
  formatSharedSavedSecretRefV1,
  sealSavedSecretResourceStoredContentV1,
  projectPrivateLabelForRecipientV1,
  sealPrivateLabelV1,
  ProviderConnectionsRowMutationV1Schema,
  type ProviderSettingsV1,
} from '@happier-dev/protocol';
import { TeamCredentialProviderModelCatalogEntryV1Schema, TeamCredentialResourceCatalogEntryV1Schema, TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams';
import { admitTeamCredentialSourceModelRowsV1, DaemonProviderModelsResponseV1Schema, DaemonProviderModelProjectionRequestV1Schema } from '@happier-dev/protocol/rpc/providers';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';

import { createProviderRuntimeStateStore } from '@/providers/runtimeState';
import type { ResolvedProviderContribution } from '@/plugins/projection/registry/types';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createBrokerProviderRegistry } from '@/providers/broker/providerBroker.testkit';
import { commitActiveProviderConnectionsCatalog, getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken, setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { refreshActiveProviderConnectionsCatalog, refreshDemandedActiveProviderConnectionsCatalog } from '@/providers/settings/hydrate';
import * as accountSnapshots from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineProviderRpcHandlers } from '@/api/machine/rpcHandlers.providers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createLegacyProfileMigrationRpcServices } from '@/providers/migrations/rpc';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { resolveProviderRuntimeCatalogSelectionObservation, type ProviderRuntimeModelProjectionReader } from '@/providers/spawn/runtimeCatalog';
import * as providerContributions from '@/providers/registry/contributions';
import {
  resolveProviderProbeAuthorization,
  resolveProviderSpawnAuthorization,
} from '@/providers/spawn/resolve';
import {
  createProviderProbeHttpClient,
  type ProviderProbeTransportRequest,
} from '@/providers/probe/client';
import { createRuntimeProviderConnectionServices } from '@/providers/connections/runtimeServices';
import { setProviderConnectionGrant } from '@/providers/connections/service/grants';
import { createRuntimeProviderServices } from '@/providers/probe/runtimeServices';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { readPersistedProviderResumeState } from '@/providers/lifecycle/readPersistedResumeSelection';
import { createRuntimeProviderSpawnAuthorizationAttempt } from '@/providers/spawn/authorize';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import type { ProviderModelSettingsMutationIntent } from '@/providers/connections';
import { ProviderModelBindingSourceV1Schema } from '@happier-dev/protocol/providers/binding-compatibility';
import { createTeamCredentialNativeProviderSourceFixture } from '@/providers/broker/teamCredentialNativeProviderSource.testkit';
import { createPurposeTargetResolver } from '@/daemon/connectedServices/purposeBindings/resolveTarget';
import { PLUGIN_MANIFEST as boatManifest } from '../../../../../packages/plugins/machine-boat/src/manifest';

import {
  createRuntimeProviderModelManagementServices,
  createProviderAccountOperationScope,
  resolveProviderManualModelCatalog,
} from './runtimeServices';

const temporaryPaths: string[] = [];

it('reads the CLI-refreshed Provider catalog through all three Machine-selected views', async () => {
  const fixture = await createManagedRunLaunchFixture({ probeCatalog: true, externalProvider: true });
  const previousExitCode = process.exitCode;
  try {
    const { machineId, happyHomeDir, agentTargetKey, contributes, record } = fixture;
    const { connectionId } = record;
    const modelId = 'newly-observed-model';
    const credentials = { token: 'run-account', encryption: null, credentialProvenance: 'stored_session' } as const;
    const featureGate = { isEnabled: () => true };
    // Like a saved public Gateway, this endpoint is granted at Account scope.
    const enabled = setProviderConnectionGrant({
      settings: fixture.providerSettings, connectionId, machineId, scope: 'account', enabled: true,
      connectionSecurityFingerprint: record.connectionSecurityFingerprint,
      endpointSetFingerprint: record.endpointSetFingerprint, now: 1,
    });
    const { catalog } = splitProviderSettingsV1(enabled);
    const settledCatalog = { status: 'ready', revision: 1, catalog } as const;
    const snapshot: ActiveAccountSettingsSnapshot = { ...fixture.snapshot, providerConnectionsCatalog: settledCatalog };
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain', logger: () => {} });
    const resolveAddresses = async () => ['93.184.216.34'];
    const services = createRuntimeProviderModelManagementServices({
      teamCredentialShareAdmission: plainShareAdmission(), machineId, happyHomeDir, featureGate, registry: contributes, getAccountSettingsSnapshot: () => snapshot,
      acquireRuntimeLease: async () => ({ ...fixture.lease, release: async () => undefined }),
      resolveAddresses, client: createProviderProbeHttpClient({ resolveAddresses, transport: async request => {
        expect(new URL(request.url).pathname).toBe('/models');
        return { status: 200, headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify({ object: 'list',
            data: [{ id: modelId, object: 'model', created: 1, owned_by: 'fixture' }],
          })) };
      } }),
      modelSettingsMutation: async () => { throw new Error('A catalog read must not mutate model settings'); },
    });
    const operationContext = createInvocationSavedSecretOperationContextV1({
      credentials, snapshot, serverHttpBaseUrl: 'https://account.example.test', isCurrent: async () => true,
    });
    const connections = createRuntimeProviderConnectionServices({
      machineId, happyHomeDir, credentials, operationContext, featureGate, runtimeSummary: services.summary,
      resolveRegistry: async () => contributes, resolveAddresses,
    });
    registerMachineProviderRpcHandlers({ rpcHandlerManager: rpc, machineId, featureGate,
      services: { ...services, ...connections, ...createLegacyProfileMigrationRpcServices({ credentials }),
        probe: (input, waiterLifetime) => services.probe(input, 'manual_refresh', waiterLifetime),
        probeDraft: (input, waiterLifetime) => services.probeDraft(input, waiterLifetime) } });

    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'providers.models.refresh': ['cli'] },
      }),
      providerActionExecute: createProviderActionExecuteV1({
        assertCurrent() {},
        account: createAccountProviderActionExecuteV1({
          assertCurrent() {}, readCatalog: async () => settledCatalog,
          readDefinitions: async () => [...contributes.providersByContributionKey].map(([contributionKey, row]) => ({
            contributionKey, definition: row.definition, provenance: row.provenance,
          })),
          writeCatalog: async () => { throw new Error('A model read must not write the Account catalog'); },
          now: () => 1,
        }),
        setDefault: async () => { throw new Error('A model read must not set the Account default'); },
        rpc: ({ method, request, context }) => rpc.invokeLocal(method, request.input, { signal: context.signal }),
      }),
    });
    const invoke = async (action: string, args: string[]) => {
      const output = captureStdoutJsonOutput<unknown>();
      try {
        await handleActionsCommand(['invoke', action, ...args, '--json'], {
          readCredentialsFn: async () => credentials,
          createExecutorFn: () => ({ ...executor, resolveSessionTarget: async () => { throw new Error('Unexpected Session lookup'); } }),
        });
        return output.json();
      } finally { output.restore(); }
    };
    const refreshed = await invoke('providers.models.refresh', ['--input-json', JSON.stringify({
      connectionId, machineId, forceRefresh: true,
    })]);
    expect(refreshed, JSON.stringify(refreshed)).toMatchObject({
      ok: true, data: { status: 'success', models: expect.arrayContaining([expect.objectContaining({ id: modelId })]) },
    });
    const selector = { agentTargetKey, refreshPolicy: 'current_only' } as const;
    const hiddenProjection = { status: 'success', groups: [], hiddenSources: [{ connectionId, modelCount: 1 }] };
    const selectedProjection = { status: 'success', groups: [{ connectionId, rows: [{ ref: { modelId } }] }] };
    const machineList = { v: 1, ok: true, data: { status: 'success', catalogObserved: true, models: [{ id: modelId }] } };
    const machineProjection = { v: 1, ok: true, data: hiddenProjection };
    const machineDescribe = { v: 1, ok: true, data: { status: 'success', connections: [{
      connectionId, authorized: true, runtime: { modelCount: 1 },
    }] } };
    const listArgs = ['--connection-id', connectionId];
    const machineFlags = ['--machine-id', machineId];
    const directProjection = await services.projectModels({ ...selector, machineId });
    const selectedSource = await services.projectModels({ ...selector, machineId, sourceConnectionId: connectionId });
    const listed = await invoke('providers.models.list', [...listArgs, ...machineFlags]);
    const projected = await invoke('providers.models.projection', ['--input-json', JSON.stringify(selector), ...machineFlags]);
    const described = await invoke('providers.connections.describe', [...listArgs, ...machineFlags]);

    // Unscoped browse reports the aggregator as hidden. Selecting it shows the exact observed row.
    expect(directProjection).toMatchObject(hiddenProjection);
    expect(selectedSource).toMatchObject(selectedProjection);
    expect(await invoke('providers.models.list', listArgs)).toMatchObject({
      ok: true, data: { status: 'success', catalogObserved: false },
    });
    expect(await invoke('providers.models.list', ['--input-json', JSON.stringify({ connectionId, machineId })]))
      .toMatchObject(machineList);
    expect.soft(listed).toMatchObject(machineList);
    expect.soft(projected).toMatchObject(machineProjection);
    expect(await invoke('providers.connections.describe', listArgs)).toMatchObject({
      ok: true, data: { status: 'success', connections: [expect.objectContaining({
        connectionId, authorized: false, runtime: expect.objectContaining({ modelCount: null }),
      })] },
    });
    expect.soft(described).toMatchObject(machineDescribe);
    expect(await invoke('providers.models.list', ['--input-json', JSON.stringify({
      connectionId, machineId: 'other-machine',
    }), ...machineFlags])).toMatchObject({
      ok: false, error: { code: 'target_unavailable' },
    });
  } finally {
    process.exitCode = previousExitCode;
    await fixture.cleanup();
  }
});

it('retains the active probe-only model for a local launch after the managed gateway becomes unavailable', async () => {
  const fixture = await createManagedRunLaunchFixture({ probeCatalog: true });
  try {
    const { machineId, agentTargetKey, record, snapshot, providerSettings, contributes } = fixture;
    const resolveManagedPurposeBindingIntent = async (): Promise<never> => {
      throw new Error('This gateway declares no Connected Account purposes');
    };
    let modelIds = ['retained', 'removed'];
    let status = 200;
    const services = createRuntimeProviderModelManagementServices({
      machineId, happyHomeDir: fixture.happyHomeDir, registry: contributes,
      featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => snapshot,
      acquireRuntimeLease: async () => ({ ...fixture.lease, release: async () => {} }),
      resolveManagedPurposeBindingIntent,
      // Simulate only the supervised gateway process and its HTTP transport.
      managedCatalogRuntime: { launch: async () => ({
        ok: true, endpointUrl: () => 'http://127.0.0.1:45123/v1', isCurrent: () => true, close: async () => {},
        access: { request: async () => ({
          status, headers: { 'content-type': 'application/json' },
          body: new Response(JSON.stringify({ object: 'list', data: modelIds.map(id => ({ id, object: 'model' })) })).body,
        }) },
      }) },
      modelSettingsMutation: async () => { throw new Error('A catalog read cannot mutate settings'); },
    });
    const connectionId = record.connectionId;
    const modelRequest = { machineId, connectionId };
    const probe = () => services.probe(modelRequest);
    const signal = new AbortController().signal;
    const select = (modelId: string) => resolveProviderRuntimeCatalogSelectionObservation(withSavedSecretMaterializer({
      selection: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: connectionId, modelId } },
      machineId, accountSettings: snapshot.settings, providerSettings, registry: contributes,
      dnsEvidenceByEndpointUrl: new Map(),
      resolveManagedPurposeBindingIntent, runtimeStateStore: services.runtimeStore,
      readModelProjection: ((request, readSignal) => services.projectModels(request, readSignal)) satisfies ProviderRuntimeModelProjectionReader,
      signal,
    }));

    const initial = await probe();
    expect(initial, JSON.stringify(initial)).toMatchObject({ status: 'success', models: expect.arrayContaining([
      expect.objectContaining({ id: 'retained' }), expect.objectContaining({ id: 'removed' }),
    ]) });
    modelIds = ['retained'];
    const refreshed = await probe();
    expect(refreshed).toMatchObject({ status: 'success', models: [expect.objectContaining({ id: 'retained' })] });
    expect((await services.runtimeStore.read()).catalogs[0]?.state.staleProbeModels).toMatchObject([{ id: 'removed' }]);
    status = 503;
    await expect(probe()).resolves.toMatchObject({ status: 'error', error: { code: 'provider_endpoint_unavailable' } });
    const saved = await services.projectModels({ machineId, agentTargetKey, mode: 'management',
      sourceConnectionId: connectionId, refreshPolicy: 'current_only' });
    expect.soft(saved).toMatchObject({ status: 'success', groups: [{
      rows: expect.arrayContaining([expect.objectContaining({
        descriptor: expect.objectContaining({ id: 'retained' }), catalog: expect.objectContaining({ stale: true }),
      })]),
    }] });
    await expect(select('retained')).resolves.toMatchObject({ model: { id: 'retained' }, loadState: 'unknown' });
    await expect(select('removed')).rejects.toMatchObject({ code: 'provider_model_not_found' });
  } finally { await fixture.cleanup(); }
});

it('reconciles an admitted binding for a credentialless external connection on this Machine', async () => {
  const fixture = await createManagedRunLaunchFixture({
    externalProvider: true, credentiallessProvider: true, probeCatalog: true,
  });
  try {
    const { machineId, agentId, agentTargetKey, record, lease } = fixture;
    const { connectionId } = record;
    const modelId = 'local-model';
    const providerSettings = setProviderConnectionGrant({
      settings: fixture.providerSettings, connectionId, machineId, scope: 'account', enabled: true,
      connectionSecurityFingerprint: record.connectionSecurityFingerprint,
      endpointSetFingerprint: record.endpointSetFingerprint, now: 1,
    });
    const { catalog } = splitProviderSettingsV1(providerSettings);
    const snapshot: ActiveAccountSettingsSnapshot = {
      ...fixture.snapshot, providerConnectionsCatalog: { status: 'ready', revision: 1, catalog },
    };
    const resolveAddresses = async () => ['93.184.216.34'];
    const services: ReturnType<typeof createRuntimeProviderModelManagementServices> = createRuntimeProviderModelManagementServices({
      teamCredentialShareAdmission: plainShareAdmission(), machineId, happyHomeDir: fixture.happyHomeDir, registry: fixture.contributes,
      featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => snapshot,
      acquireRuntimeLease: async () => ({ ...lease, release: async () => undefined }),
      modelSettingsMutation: async () => { throw new Error('Binding status is read-only'); },
      client: createProviderProbeHttpClient({ resolveAddresses, transport: async () => ({
        status: 200, headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ object: 'list',
          data: [{ id: modelId, object: 'model', created: 1, owned_by: 'fixture' }],
        })),
      }) }),
      resolveAddresses,
      // The loopback Machine RPC dispatches to the same daemon's real projector.
      readModelProjection: (request, signal) => services.projectModels(request, signal),
    });
    const probe = await services.probe({ machineId, connectionId });
    if (probe.status !== 'success') throw new Error(`Fixture catalog probe refused: ${'error' in probe ? probe.error.code : probe.status}`);
    expect(probe.models).toMatchObject([{ id: modelId }]);
    const registry = providerContributions.resolveProviderContributionRegistryView(
      lease.registry.contributes, lease.registry.generation, lease.registry.readPluginOccurrenceId,
    );
    const selection = { v: 1 as const, updatedAt: 1,
      ref: { agentTargetKey, providerConnectionId: connectionId, modelId } };
    const authorization = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection, machineId, agentTargetKey, agentId, lease, registry,
      accountSettings: snapshot.settings, savedSecretResources: snapshot.savedSecretResources,
      providerSettings,
      dnsEvidenceByEndpointUrl: new Map([['https://example.test/v1', ['93.184.216.34']]]),
      runtimeModelDescriptor: { id: modelId, name: modelId },
    }));
    if (!authorization.ok) throw new Error(authorization.error.code);
    await expect(services.resolveBindingStatus({ machineId, agentTargetKey, selection,
      launchBinding: authorization.authorization.sessionBindingMetadata,
    })).resolves.toEqual({ status: 'current' });
  } finally { await fixture.cleanup(); }
});

it('explains why a saved local OpenCode model is missing from the Machine picker', async () => {
  const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.opencode'] } });
  try {
    await runtime.registry.acquireAgentCatalogEntry?.('opencode');
    const { lease, happyHomeDir, registry: { contributes: registry } } = runtime;
    const machineId = 'machine-a';
    const agentTargetKey = 'agent:happier.agent.opencode/opencode';
    const connectionId = ProviderConnectionIdSchema.parse('pc_local_chat');
    const template = normalizeCustomProviderTemplateV1({
      name: 'Local chat', protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:1234/v1', catalog: 'manual',
    });
    let catalog = splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog;
    const save = createAccountProviderActionExecuteV1({
      assertCurrent() {}, now: () => 1, readDefinitions: async () => [],
      readCatalog: async () => ({ status: 'ready', revision: 1, catalog }),
      writeCatalog: async input => { catalog = input.catalog; return { status: 'updated' }; },
    });
    expect(await save({ actionId: 'providers.connections.create_custom', input: {
      action: 'createCustom', connectionId, template, savedSecretId: null, enable: true, manualModels: [{ id: 'local-chat' }],
    } }, { surface: 'ui' })).toMatchObject({ ok: true, result: { status: 'success',
      connection: { grants: { accountEnabled: true, enabledMachineIds: [] } },
    } });
    const snapshot: ActiveAccountSettingsSnapshot = { ...providerSnapshot(DEFAULT_PROVIDER_SETTINGS_V1),
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog },
    };
    const services = createRuntimeProviderModelManagementServices({
      machineId, happyHomeDir, registry, featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: () => snapshot,
      acquireRuntimeLease: async () => ({ ...lease, release: async () => undefined }),
      client: createProviderProbeHttpClient({ transport: async () => { throw new Error('An ungranted endpoint must not be probed'); } }),
      modelSettingsMutation: async () => { throw new Error('Unexpected model-settings effect'); },
    });

    const request = { machineId, agentTargetKey };
    const refusal = { code: 'provider_not_enabled_on_machine', connectionId, machineId };
    await expect(services.projectModels({ ...request, sourceConnectionId: connectionId, mode: 'management' }))
      .resolves.toMatchObject({ status: 'success', groups: [{ connectionId, authorization: { authorized: false, error: refusal } }] });
    for (const picker of [{ mode: 'picker' }, {}, { mode: 'picker', forceRefresh: true }] as const) {
      await expect(services.projectModels({ ...request, ...picker }))
        .resolves.toMatchObject({ status: 'success', groups: [], refreshFailures: [{ connectionId, error: refusal }] });
    }
  } finally { await runtime.dispose(); }
});

it.each(['allowed', 'catalog-only'] as const)(
  'reopens a saved Codex model after a successful empty custom catalog probe with policy %s', async manualModelPolicy => {
    const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
    try {
      const acquireAgentCatalogEntry = runtime.registry.acquireAgentCatalogEntry;
      if (!acquireAgentCatalogEntry) throw new Error('Expected the runtime fixture to support Agent catalog acquisition');
      await acquireAgentCatalogEntry('codex');
      const { lease, happyHomeDir, registry: { contributes: registry } } = runtime;
      const machineId = 'machine-a';
      const agentTargetKey = 'agent:happier.agent.codex/codex';
      const baseUrl = 'https://custom.example/v1';
      const connectionId = ProviderConnectionIdSchema.parse('pc_custom_reopen');
      const modelId = 'saved-model';
      const template = normalizeCustomProviderTemplateV1({ name: 'Custom Responses', protocol: 'openai-responses',
        baseUrl, catalog: 'probe' });
      const settings = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [{
        v: 1, id: connectionId, role: 'named', displayName: 'Custom Responses', displayNameMode: 'custom',
        source: { kind: 'custom', template: { ...template, catalog: { ...template.catalog, manualModelPolicy } } },
        revision: 1, createdAt: 1, updatedAt: 1,
      }] });
      const addresses = ['93.184.216.34'];
      const resolved = resolveProviderConnectionForMachine({ connectionId, machineId, providerSettings: settings,
        registry, dnsEvidenceByEndpointUrl: new Map([[baseUrl, addresses]]) });
      if (resolved.status !== 'resolved') throw new Error(`Custom connection: ${resolved.status}`);
      const snapshot = providerSnapshot(setProviderConnectionGrant({ settings, connectionId, machineId, scope: 'account',
        enabled: true, connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
        endpointSetFingerprint: resolved.record.endpointSetFingerprint, now: 1 }));
      const resolveAddresses = async () => addresses;
      let modelIds = [modelId];
      const services = createRuntimeProviderModelManagementServices({
        machineId, happyHomeDir, registry, featureGate: { isEnabled: () => true },
        teamCredentialShareAdmission: plainShareAdmission(), getAccountSettingsSnapshot: () => snapshot,
        acquireRuntimeLease: async () => ({ ...lease, release: async () => undefined }), resolveAddresses,
        client: createProviderProbeHttpClient({ resolveAddresses, transport: async request => {
          expect(request.url).toBe(`${baseUrl}/models`);
          return { status: 200, headers: { 'content-type': 'application/json' },
            body: Buffer.from(JSON.stringify({ object: 'list', data: modelIds.map(id => ({ id, object: 'model' })) })) };
        } }),
        modelSettingsMutation: async () => { throw new Error('Probe and reopen must not change model settings'); },
      });
      const selection = { v: 2, updatedAt: 1, ref: {
        source: 'account_provider_connection', agentTargetKey, providerConnectionId: connectionId, modelId,
      } } as const;
      const admit = (savedSelection: NonNullable<ReturnType<typeof readPersistedProviderResumeState>['selection']>, reopensSession?: true) =>
        createRuntimeProviderSpawnAuthorizationAttempt({ selection: savedSelection, reopensSession,
          machineId, agentTargetKey, agentId: 'codex', lease, getAccountSettingsSnapshot: () => snapshot,
          resolveAddresses, materializationBaseDir: happyHomeDir, sessionId: 'saved-codex-session',
          readModelProjection: (request, signal) => services.projectModels(request, signal),
        });

      await expect(services.probe({ machineId, connectionId })).resolves.toMatchObject({ status: 'success', models: [{ id: modelId }] });
      const first = await admit(selection);
      if (!first.ok || !('materializeAfterHooks' in first.attempt)) throw new Error(JSON.stringify(first));
      let saved: ReturnType<typeof readPersistedProviderResumeState>;
      try {
        const materialized = await first.attempt.materializeAfterHooks();
        if (!materialized.ok) throw new Error(JSON.stringify(materialized.error));
        saved = readPersistedProviderResumeState(JSON.parse(JSON.stringify(applySessionProviderBindingMetadataV1({
          modelSelectionIntentV2: selection,
        }, materialized.sessionBindingMetadata))));
      } finally { first.attempt.cleanupOnFailure(); }
      if (!saved.selection) throw new Error('Expected the persisted Codex model selection');

      modelIds = [];
      await expect(services.probe({ machineId, connectionId }, 'manual_refresh')).resolves.toMatchObject({ status: 'success', models: [] });
      await expect(services.projectModels({ machineId, agentTargetKey, sourceConnectionId: connectionId,
        refreshPolicy: 'current_only', mode: 'management' })).resolves.toMatchObject({ status: 'success',
        groups: [{ connectionId, authorization: { authorized: true }, catalogObserved: true, rows: [] }],
      });
      const reopened = await admit(saved.selection, true);
      try {
        if (manualModelPolicy === 'catalog-only') {
          expect(reopened).toMatchObject({ ok: false, error: { code: 'provider_model_not_found', connectionId } });
        } else {
          expect(reopened).toMatchObject({ ok: true, attempt: { authorization: {
            sessionBindingMetadata: { connectionId, model: { id: modelId } },
          } } });
        }
      } finally { if (reopened.ok) reopened.attempt.cleanupOnFailure(); }
    } finally { await runtime.dispose(); }
  },
);

/** What the running Session was started with, before its Provider catalog became unreadable. */
const runGatewayLaunchBinding = SessionProviderBindingMetadataV1Schema.parse({ v: 1,
  connectionId: ProviderConnectionIdSchema.parse('run-gateway'), contributionKey: null, connectionRevision: 0,
  protocol: 'openai-responses', materialization: 'spawnEnv', compatibilityFingerprint: 'launched', bindingSecurityFingerprint: 'launched',
  displaySnapshot: { providerName: 'Gateway', connectionName: 'Gateway', connectionRole: 'named', connectionDisplayNameMode: 'custom' } });

it('says a saved catalog this Machine cannot read yet may be tried again, not that the connection is gone', async () => {
  const fixture = await createManagedRunLaunchFixture({ remote: true, probeCatalog: true });
  const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: 'worker', happyHomeDir: fixture.happyHomeDir,
    featureGate: { isEnabled: () => true }, registry: fixture.contributes,
    // The Home did not answer while the Machine was coming back.
    getAccountSettingsSnapshot: () => ({ ...fixture.snapshot, providerConnectionsCatalog: { status: 'unavailable', reason: 'unreachable' } }),
    acquireRuntimeLease: async () => fixture.lease,
    modelSettingsMutation: async () => { throw new Error('No model mutation'); },
  });
  try {
    await expect(services.resolveBindingStatus({ machineId: 'worker', agentTargetKey: fixture.agentTargetKey,
      selection: { v: 1, updatedAt: 1, ref: { agentTargetKey: fixture.agentTargetKey,
        providerConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), modelId: 'model-a' } },
      launchBinding: runGatewayLaunchBinding,
    })).resolves.toMatchObject({ status: 'incompatible', error: { code: 'provider_catalog_unavailable', action: 'retry' } });
  } finally { await fixture.cleanup(); }
});

it('retains a remote model projection transport cause during binding reconciliation', async () => {
  const fixture = await createManagedRunLaunchFixture({ remote: true, probeCatalog: true });
  const failureCause = { phase: 'provider.model_projection', errorClass: 'Error', errorCode: 'ECONNRESET', httpStatus: null } as const;
  const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: 'worker', happyHomeDir: fixture.happyHomeDir,
    featureGate: { isEnabled: () => true }, registry: fixture.contributes,
    getAccountSettingsSnapshot: () => fixture.snapshot, acquireRuntimeLease: async () => fixture.lease,
    resolveManagedPurposeBindingIntent: async () => { throw new Error('No declared purpose'); },
    modelSettingsMutation: async () => { throw new Error('No model mutation'); },
    // The owning hub's Machine RPC is the external boundary. Binding resolution remains real.
    readModelProjection: async () => { throw Object.assign(new Error('private hub detail'), { failureCause }); },
  });
  try {
    await expect(services.resolveBindingStatus({ machineId: 'worker', agentTargetKey: fixture.agentTargetKey,
      selection: { v: 1, updatedAt: 1, ref: { agentTargetKey: fixture.agentTargetKey,
        providerConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), modelId: 'model-a' } },
      launchBinding: runGatewayLaunchBinding,
    })).resolves.toMatchObject({ status: 'incompatible', error: { code: 'provider_endpoint_unavailable', failureCause } });
  } finally { await fixture.cleanup(); }
});

it('projects private native source tickets through the real source catalog and refuses a foreign requester', async () => {
  const fixture = await createTeamCredentialNativeProviderSourceFixture();
  try {
    const { services, request } = fixture;
    const projected = await services.projectModels(request);
    expect(projected).toMatchObject({ status: 'success', groups: [{ rows: [expect.objectContaining({
      nativeSource: { providerTicket: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        authorizationTicket: expect.objectContaining({ selectedSecretBindingId: formatSharedSavedSecretRefV1('native-key') }),
        endpoint: expect.objectContaining({ normalizedUrl: 'https://example.test/v1' }), credentialTransport: expect.any(Object) },
    })] }] });
    expect(JSON.stringify(projected)).not.toContain('native-source-secret');
    if (projected.status !== 'success' || !projected.groups[0]?.rows[0]) throw new Error('Expected native source row');
    const row = projected.groups[0].rows[0];
    if (!('providerConnectionId' in row.ref)) throw new Error('Expected a Provider connection row');
    const selectedRequest = { ...request, currentSelection: row.ref, application: row.application };
    const source = await services.prepareTeamCredentialNativeSource(selectedRequest);
    expect(source).toMatchObject({ ok: true, source: { providerTicket: row.nativeSource?.providerTicket } });
    if (!source.ok) throw new Error(source.error.code);
    await source.source.cleanup();
    const before = fixture.sourceReads;
    expect(await services.projectModels(request, undefined, { machineAdmission: {
      actorAccountId: 'member-account', custodianAccountId: 'controller-account', machineId: fixture.machineId,
      installationId: 'installation', role: 'use', encryptionMode: 'plain',
    } })).toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
    expect(fixture.sourceReads).toBe(before);
    fixture.setResource(fixture.resource && { ...fixture.resource, custodianAccountId: 'wrong-custodian' });
    expect(await services.projectModels(request)).toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
    fixture.setProvidersEnabled(false);
    const disabledReads = fixture.sourceReads;
    expect(await services.prepareTeamCredentialNativeSource(selectedRequest))
      .toMatchObject({ ok: false, error: { code: 'provider_feature_disabled' } });
    expect(fixture.sourceReads).toBe(disabledReads);
  } finally { await fixture.cleanup(); }
});

it('says that the owner changed the connection after sharing its key with a managed Machine', async () => {
  const fixture = await createTeamCredentialNativeProviderSourceFixture();
  try {
    const { services, request, resource } = fixture;
    if (resource?.source.kind !== 'provider_connection') throw new Error('Expected a shared connection');
    const former = ProviderConnectionSecurityFingerprintV1Schema.parse(`connection-security:v1:${'d'.repeat(43)}`);
    fixture.setResource({ ...resource, source: { ...resource.source, connectionSecurityFingerprint: former } });
    const shared = { ...request, providerConnection: { ...request.providerConnection, expectedConnectionSecurityFingerprint: former } };
    const changed = { error: { code: 'shared_connection_changed' } };
    await expect(services.prepareTeamCredentialNativeSource(shared)).resolves.toMatchObject({ ok: false, ...changed });
    await expect(services.projectModels(shared)).resolves.toMatchObject({ status: 'error', ...changed });
  } finally { await fixture.cleanup(); }
});

it('puts a key on a managed Machine only while its owner shares it that way', async () => {
  const shareAdmission = recordedShareAdmission();
  const fixture = await createTeamCredentialNativeProviderSourceFixture({ shareAdmission });
  try {
    const { services, request, resource } = fixture;
    if (!resource) throw new Error('Expected a shared resource');
    const share = (routes: Parameters<typeof shareEntry>[0]['routes']) =>
      shareEntry({ teamId: resource.teamId, resourceId: resource.resourceId, source: resource.source, routes });
    shareAdmission.replace([share(['vendor-native'])]);
    const projected = await services.projectModels(request);
    if (projected.status !== 'success' || !projected.groups[0]?.rows[0]) throw new Error('Expected native source row');
    const row = projected.groups[0].rows[0];
    if (!('providerConnectionId' in row.ref)) throw new Error('Expected a connection model');
    const selected = { ...request, currentSelection: row.ref, application: row.application };
    const prepared = await services.prepareTeamCredentialNativeSource(selected);
    if (!prepared.ok) throw new Error(prepared.error.code);
    // The share ends between preparing the launch and opening the key.
    shareAdmission.replace([share(['brokered', 'direct'])]);
    await expect(prepared.source.readRenderedHeaders()).resolves.toMatchObject({ ok: false, error: { code: 'share_again_required' } });
    await prepared.source.cleanup();
    await expect(services.prepareTeamCredentialNativeSource(selected)).resolves.toMatchObject({ ok: false, error: { code: 'share_again_required' } });
    await expect(services.projectModels(request)).resolves.toMatchObject({ status: 'error', error: { code: 'share_again_required' } });
  } finally { await fixture.cleanup(); }
});

it('finishes an admitted native source projection and refuses the next one after feature withdrawal', async () => {
  const fixture = await createTeamCredentialNativeProviderSourceFixture({
    onSourceRead: count => { if (count === 2) fixture.setProvidersEnabled(false); },
  });
  try {
    await expect(fixture.services.projectModels(fixture.request)).resolves.toMatchObject({ status: 'success' });
    await expect(fixture.services.projectModels(fixture.request)).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_feature_disabled' },
    });
  } finally { await fixture.cleanup(); }
});

it('keeps native metadata Home and DNS boundary reads independent of the number of offered models', async () => {
  const observe = async (count: number) => {
    const fixture = await createTeamCredentialNativeProviderSourceFixture({ catalogModels:
      Array.from({ length: count }, (_, index) => ({ id: `model-${index}`, name: `Model ${index}` })) });
    try {
      const result = await fixture.services.projectModels(fixture.request);
      expect(result).toMatchObject({ status: 'success' });
      if (result.status !== 'success') throw new Error('Expected native source metadata');
      expect(result.groups.flatMap(group => group.rows)).toHaveLength(count);
      return { home: fixture.sourceReads, dns: fixture.dnsReads };
    } finally { await fixture.cleanup(); }
  };
  expect(await observe(4)).toEqual(await observe(1));
});


afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetActiveAccountSettingsSnapshotForTests();
  await Promise.all(temporaryPaths.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

it('returns a typed projection failure and content-free cause when the credential file boundary throws', async () => {
  const failureCause = { phase: 'provider.credentials_read', errorClass: 'Error', errorCode: null, httpStatus: null } as const;
  setActiveAccountSettingsSnapshot({ ...providerSnapshot(DEFAULT_PROVIDER_SETTINGS_V1),
    scopeKey: resolveAccountSettingsScopeKeyForToken('projection-account'), providerConnectionsCatalog: undefined });
  vi.spyOn(persistence, 'readStoredCredentials').mockRejectedValue(Object.assign(new ReferenceError('private-credential-value'), { failureCause }));
  const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
  const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: 'machine-a',
    featureGate: { isEnabled: () => true },
    modelSettingsMutation: async (): Promise<never> => { throw new Error('No mutation during projection'); } });
  await expect(services.projectModels({ machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex' }))
    .resolves.toMatchObject({ status: 'error', error: { code: 'agent_error', machineId: 'machine-a', failureCause } });
  expect(diagnostic).toHaveBeenCalledWith('[PROVIDER] Unexpected failure', expect.objectContaining({
    operation: 'model_projection', errorType: 'ReferenceError', sourceLocations: expect.any(Array),
  }));
  expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private-credential-value');
});

it('settles steady source-any eligibility across three Agents without replaying catalog observation behind history', async () => {
  const credentials = { token: 'eligibility-steady-polling', encryption: null };
  const scopeKey = resolveAccountSettingsScopeKeyForToken(credentials.token);
  const { catalog } = splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1);
  setActiveAccountSettingsSnapshot({ ...providerSnapshot(DEFAULT_PROVIDER_SETTINGS_V1),
    scopeKey, providerConnectionsCatalog: { status: 'ready', revision: 1, catalog,
      cleanup: { status: 'cleanup-pending', reason: 'history-incomplete' } } });
  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
  // Observe the real withdrawal owner: polling has no Account-change input.
  const withdrawals = vi.spyOn(accountSnapshots, 'beginActiveProviderConnectionsCatalogRefresh');
  let releaseHistory = () => {};
  let enterHistory = () => {};
  let historyCompleted = false;
  const historyReleased = new Promise<void>(resolve => { releaseHistory = resolve; });
  const historyEntered = new Promise<void>(resolve => { enterHistory = resolve; });
  let revision = 1;
  let rowReads = 0;
  let sourceReads = 0;
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') {
      rowReads++;
      return { status: 200, data: { status: 'present', revision,
        content: { t: 'plain', v: catalog } } };
    }
    if (path === '/v2/account/settings') {
      sourceReads++;
      return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
    }
    if (path === '/v2/account/settings/history') {
      enterHistory();
      await historyReleased;
      historyCompleted = true;
      return { status: 200, data: { snapshots: [] } };
    }
    const history = emptyAccountSettingsHistoryCaptureResponse(path);
    if (history) return history;
    throw new Error(`Unexpected polling HTTP boundary: ${path}`);
  });
  const projectedTargets: string[] = [];
  let retireOnLease = false;
  // The loaded-plugin boundary declares three Agents without Provider adapters.
  // Source-only eligibility must leave every Agent contribution dormant.
  const executable = {
    generation: 7,
    contributes: { providersByContributionKey: new Map(), agentDefinitionsById: new Map(['a', 'b', 'c'].map(id => [id, {
      id, pluginId: 'acme.polling', identity: { pluginId: 'acme.polling', localId: id },
      definition: { id, kindVersion: 1 },
    }])) },
    activateContributionsOnDemand: async (demands: readonly { localId: string }[]) => {
      projectedTargets.push(...demands.map(demand => demand.localId));
      return [];
    },
    agentRuntimesByAgentId: new Map(),
  } as unknown as ResolvedExecutablePluginRuntimeRegistry;
  const lease: PluginRuntimeRegistryLease = { registry: executable, source: 'active', durableRevision: -1,
    release: async () => {} };
  const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: 'machine-a',
    featureGate: { isEnabled: () => true }, acquireRuntimeLease: async () => {
      if (retireOnLease) {
        retireOnLease = false;
        setActiveAccountSettingsSnapshot({ ...providerSnapshot(DEFAULT_PROVIDER_SETTINGS_V1), scopeKey: 'replacement-account' });
      }
      return lease;
    },
    modelSettingsMutation: async (): Promise<never> => { throw new Error('No mutation during eligibility'); } });
  const request = { machineId: 'machine-a', teamId: 'team-a', resourceId: 'resource-a', expectedResourceRevision: 1,
    scope: 'source_any' as const,
    source: TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'provider_connection', connectionId: 'connection-a',
      connectionSecurityFingerprint: 'connection-security:v1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', credentialSlotId: 'slot-a' }) };
  const calls: Promise<unknown>[] = [];
  const poll = () => {
    const call = services.resolveTeamCredentialBrokerEligibility(request).then(result => {
      expect(result).toEqual({ status: 'unavailable', reason: 'shared_connection_changed' });
    });
    void call.catch(() => {});
    calls.push(call);
    return call;
  };
  let changed: Promise<void> | undefined;
  const maintenance = refreshActiveProviderConnectionsCatalog({ credentials });
  try {
    poll();
    await expect(Promise.race([
      historyEntered.then(() => 'history entered'),
      maintenance.then(() => 'refresh settled'),
    ])).resolves.toBe('history entered');
    for (let i = 0; i < 15; i++) await poll();
    await Promise.all(calls);
    // Eligibility settles while history remains blocked, without spending a
    // second row/source observation on any of the post-publication arrivals.
    expect(historyCompleted).toBe(false);
    expect(projectedTargets).toEqual([]);
    // One row+source observation despite steady post-publication demand. The
    // blocked history inventory has no content demanding destination authority.
    expect(sourceReads).toBe(1);
    expect(rowReads).toBe(1);
    expect(withdrawals).toHaveBeenCalledTimes(1);

    revision = 2;
    changed = refreshDemandedActiveProviderConnectionsCatalog({ token: credentials.token });
    await vi.waitFor(() => expect(withdrawals).toHaveBeenCalledTimes(2));
    await poll();
    expect(getActiveAccountSettingsSnapshot()?.providerConnectionsCatalog).toMatchObject({ status: 'ready', revision: 2 });
    // A real change reopens authority. This fixture has no raw Settings
    // observation, so the cleanup owner may also recheck the retained source.
    retireOnLease = true;
    await expect(services.resolveTeamCredentialBrokerEligibility(request))
      .resolves.toEqual({ status: 'unavailable', reason: 'source_unavailable' });
  } finally {
    releaseHistory();
    await Promise.allSettled([...calls, changed, maintenance]);
  }
});

it.each(['owner', 'joined'] as const)('cancels %s broker eligibility while the Account catalog read continues', async custody => {
  const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [] } });
  const credentials = { token: 'eligibility-cancellation', encryption: null };
  const snapshot = providerSnapshot(DEFAULT_PROVIDER_SETTINGS_V1);
  setActiveAccountSettingsSnapshot({ ...snapshot, scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token),
    providerConnectionsCatalog: undefined });
  const readCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
  const controller = new AbortController();
  let enterRow = () => {};
  let releaseRow = () => {};
  const rowEntered = new Promise<void>(resolve => { enterRow = resolve; });
  const rowReleased = new Promise<void>(resolve => { releaseRow = resolve; });
  let transportAborted = false;
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') {
      const signal = options?.signal;
      const abort = () => { transportAborted = true; releaseRow(); };
      signal?.addEventListener?.('abort', abort, { once: true });
      enterRow();
      try { await rowReleased; if (signal?.aborted) throw new Error('HTTP read cancelled'); }
      finally { signal?.removeEventListener?.('abort', abort); }
      // Cleanup also works on the unfixed path after the assertion deadline.
      return { status: 200, data: { status: 'absent' } };
    }
    throw new Error(`Unexpected cancelled eligibility HTTP boundary: ${path}`);
  });
  const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: 'machine-a',
    acquireRuntimeLease: async () => runtime.lease,
    featureGate: { isEnabled: () => true },
    modelSettingsMutation: async (): Promise<never> => { throw new Error('No model mutation during eligibility'); } });
  const maintenance = custody === 'joined' ? refreshActiveProviderConnectionsCatalog({ credentials }) : undefined;
  let settled = false;
  const eligibility = services.resolveTeamCredentialBrokerEligibility({ machineId: 'machine-a',
    teamId: 'team-a', resourceId: 'resource-a', expectedResourceRevision: 1,
    source: TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'provider_connection', connectionId: 'connection-a',
      connectionSecurityFingerprint: 'connection-security:v1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', credentialSlotId: 'slot-a' }),
    application: { agentTargetKey: 'agent:acme.example/a', implementationIdentity: { pluginId: 'acme.example', localId: 'provider' },
      endpointTemplateId: 'chat', protocol: 'openai-chat' }, modelId: 'model-a', sourceRevision: 'revision-a',
  }, controller.signal).then(result => { settled = true; return result; });
  try {
    await rowEntered;
    await vi.waitFor(() => expect(readCredentials).toHaveBeenCalledTimes(1));
    controller.abort();
    await vi.waitFor(() => expect(settled).toBe(true));
    expect(transportAborted).toBe(false);
    await expect(eligibility).resolves.toMatchObject({ status: 'unavailable' });
  } finally { releaseRow(); await eligibility; await maintenance; await runtime.dispose(); }
});

async function runtimeStoreWithState(state = createEmptyProviderRuntimeStateFileV1('machine-a')) {
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-provider-model-management-'));
  temporaryPaths.push(happyHomeDir);
  const store = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine-a' });
  await store.update(() => state);
  return store;
}

it.each(['projection', 'manualAdd', 'models'] as const)('cancels the registered Provider %s handler while the Account catalog read continues', async operation => {
  const credentials = { token: 'provider-read-cancellation', encryption: null };
  setActiveAccountSettingsSnapshot({ ...providerSnapshot(DEFAULT_PROVIDER_SETTINGS_V1),
    scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token), providerConnectionsCatalog: undefined });
  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
  let enterRow = () => {};
  let releaseRow = () => {};
  const rowEntered = new Promise<void>(resolve => { enterRow = resolve; });
  const rowReleased = new Promise<void>(resolve => { releaseRow = resolve; });
  let transportSignal: AbortSignal | undefined;
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/provider-connections') {
      transportSignal = options?.signal as AbortSignal;
      enterRow(); await rowReleased;
      return { status: 200, data: { status: 'absent' } };
    }
    if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
    const history = emptyAccountSettingsHistoryCaptureResponse(path);
    if (history) return history;
    throw new Error(`Unexpected cancelled Provider HTTP boundary: ${path}`);
  });
  const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: 'machine-a',
    featureGate: { isEnabled: () => true }, modelSettingsMutation: async (): Promise<never> => {
      throw new Error('Cancelled catalog admission must not mutate');
    } });
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-provider-read-cancellation-'));
  temporaryPaths.push(happyHomeDir);
  const connections = createRuntimeProviderConnectionServices({ machineId: 'machine-a', credentials, happyHomeDir,
    featureGate: { isEnabled: () => true }, runtimeSummary: services.summary });
  const rpc = new RpcHandlerManager({ scopePrefix: 'machine-a', encryptionMode: 'plain', logger: () => {} });
  registerMachineProviderRpcHandlers({ rpcHandlerManager: rpc, machineId: 'machine-a', featureGate: { isEnabled: () => true },
    services: { ...services, ...connections, ...createLegacyProfileMigrationRpcServices({ credentials }),
      // The machine runtime projects its manual-refresh probe onto the RPC adapter.
      probe: (input, waiterLifetime) => services.probe(input, 'manual_refresh', waiterLifetime),
      probeDraft: (input, waiterLifetime) => services.probeDraft(input, waiterLifetime) } });
  const controller = new AbortController();
  const method = operation === 'projection' ? RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION
    : operation === 'models' ? RPC_METHODS.DAEMON_PROVIDERS_MODELS : RPC_METHODS.DAEMON_PROVIDERS_MODEL_SETTINGS_MUTATE;
  const request = operation === 'projection' ? { machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', refreshPolicy: 'current_only' }
    : operation === 'models' ? { machineId: 'machine-a', connectionId: 'pc_missing' }
      : { action: 'manualAdd', machineId: 'machine-a', connectionId: 'pc_missing', expectedConnectionRevision: 1,
          models: [{ id: 'model-a', name: 'Model A' }] };
  let settled = false;
  const pending = rpc.invokeLocal(method, request, { signal: controller.signal }).then(
    result => { settled = true; return { result }; },
    (error: unknown) => { settled = true; return { error }; },
  );
  try {
    await Promise.race([rowEntered, pending.then(result => { throw new Error(`Settled before Home read: ${JSON.stringify(result)}`); })]);
    controller.abort();
    await vi.waitFor(() => expect(settled).toBe(true));
    expect(transportSignal?.aborted).toBe(false);
    await expect(pending).resolves.toMatchObject({ error: { name: 'ProviderOperationAbandonedError', reason: 'cancelled' } });
  } finally { releaseRow(); await pending; }
});

function providerSnapshot(
  providerSettings: ProviderSettingsV1,
  savedSecretResources: ActiveAccountSettingsSnapshot['savedSecretResources'] = [],
): ActiveAccountSettingsSnapshot {
  const { catalog, defaults } = splitProviderSettingsV1(providerSettings);
  return {
    source: 'cache',
    settings: AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: defaults }),
    providerConnectionsCatalog: { status: 'ready', revision: 1, catalog },
    savedSecretResources,
    savedSecretCatalogState: 'ready',
    settingsVersion: 1,
    loadedAtMs: 1,
    settingsSecretsReadKeys: [],
    scopeKey: resolveAccountSettingsScopeKeyForToken('provider-model-snapshot-account'),
  };
}


async function registeredProviderProjectionFixture(
  requiredCapabilities: NonNullable<Parameters<typeof createManagedRunLaunchFixture>[0]>['requiredCapabilities'] = { streaming: true },
) {
  const fixture = await createManagedRunLaunchFixture({ acceptedCredentialFormats: ['raw', 'bearer'],
    requiredCapabilities });
  const credentials = { token: 'custodian-projection', encryption: null };
  let snapshotReads = 0;
  let leaseRequests = 0;
  let snapshotAvailable = true;
  const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: fixture.machineId,
    featureGate: { isEnabled: () => true },
    getAccountSettingsSnapshot: () => { snapshotReads += 1; return snapshotAvailable ? fixture.snapshot : null; },
    acquireRuntimeLease: async () => { leaseRequests += 1; return fixture.lease; },
    resolveAddresses: async () => ['1.1.1.1'],
    modelSettingsMutation: async (): Promise<never> => { throw new Error('No mutation during projection'); } });
  const connections = createRuntimeProviderConnectionServices({ machineId: fixture.machineId, credentials,
    happyHomeDir: fixture.happyHomeDir, featureGate: { isEnabled: () => true }, runtimeSummary: services.summary });
  const rpc = new RpcHandlerManager({ scopePrefix: fixture.machineId, encryptionMode: 'plain', logger: () => {} });
  registerMachineProviderRpcHandlers({ rpcHandlerManager: rpc, machineId: fixture.machineId,
    featureGate: { isEnabled: () => true },
    services: { ...services, ...connections, ...createLegacyProfileMigrationRpcServices({ credentials }),
      // The machine runtime projects its manual-refresh probe onto the RPC adapter.
      probe: (input, waiterLifetime) => services.probe(input, 'manual_refresh', waiterLifetime),
      probeDraft: (input, waiterLifetime) => services.probeDraft(input, waiterLifetime) } });
  const request = { machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey, refreshPolicy: 'current_only' as const };
  const envelope = { v: 1 as const, requestId: 'foreign-projection', target: { kind: 'machine' as const, machineId: fixture.machineId }, input: request };
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proof', binding: {
    serverIdentityId: 'srv_home', accountId: 'requester', custodianAccountId: 'custodian',
    authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
    machineId: fixture.machineId, installationId: 'installation', actionId: 'providers.models.projection',
    requestId: envelope.requestId, target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  } });
  const admission = { actorAccountId: 'requester', custodianAccountId: 'custodian', machineId: fixture.machineId,
    installationId: 'installation', role: 'use' as const, encryptionMode: 'plain' as const };
  const carriers = {
    machine: { rpcContext: { machineAdmission: admission } },
    httpRoot: { rpcContext: { callerInputAuthorization: authorization } },
    localRoot: { localActionContext: { externalActionExecutionAuthorization: authorization } },
  } satisfies Record<string, NonNullable<Parameters<RpcHandlerManager['invokeLocal']>[2]>>;
  const teamCredentialModel = TeamCredentialProviderModelCatalogEntryV1Schema.parse({
    selection: { kind: 'team_credential_provider_model', resourceId: 'resource', teamId: 'team',
      expectedResourceRevision: 1, deliveryMode: 'brokered', agentTargetKey: fixture.agentTargetKey, modelId: 'team-model' },
    descriptor: { id: 'team-model', name: 'Team model' },
    application: { agentTargetKey: fixture.agentTargetKey, implementationIdentity: { pluginId: 'acme.gateway', localId: 'gateway' },
      endpointTemplateId: 'responses', protocol: 'openai-responses' },
    sourceFacts: { endpoint: { id: 'responses', protocol: 'openai-responses', capabilities: {
      streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'supported', reasoningControls: 'supported' } },
      compatibilityOverrides: [{ agentTargetKey: fixture.agentTargetKey, protocol: 'openai-responses', status: 'verified',
        reason: 'Fixture endpoint contract', evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-10-23' } }] },
    sourceRevision: 'team-source', availability: 'available',
  });
  const teamCredentialResource = TeamCredentialResourceCatalogEntryV1Schema.parse({
    id: 'resource', teamId: 'team', displayName: projectPrivateLabelForRecipientV1({
      stored: sealPrivateLabelV1({ mode: 'plain',
        binding: { entity: 'team_credential_resource', field: 'displayName', id: 'resource' }, value: 'Team source' }),
      recipientAccountId: 'requester',
    }), resourceRevision: 1,
    readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: true,
    directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
    connectedServiceSelections: [], sourcePresentation: null, deliveryPolicy: { preferredAllowedModes: ['direct', 'brokered'] },
    allowedRoutes: ['direct', 'brokered'], providerModels: [teamCredentialModel],
  });
  return { ...fixture, services, rpc, request, carriers, admission, teamCredentialModel, teamCredentialResource,
    costs: () => ({ snapshotReads, leaseRequests }), retireAmbientSnapshot: () => { snapshotAvailable = false; } };
}

it.each(['machine', 'httpRoot', 'localRoot'] as const)(
  'refuses foreign private or competing Provider projection before Account work (%s)', async carrier => {
    const fixture = await registeredProviderProjectionFixture();
    const http = vi.spyOn(axios, 'get').mockRejectedValue(new Error('No Home read for a foreign projection'));
    try {
      for (const input of [fixture.request, { ...fixture.request, teamCredentialResources: [fixture.teamCredentialResource],
        sourceConnectionId: 'run-gateway' }]) {
        await expect(fixture.rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, input, fixture.carriers[carrier]))
          .resolves.toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
      }
      expect(fixture.costs()).toEqual({ snapshotReads: 0, leaseRequests: 0 });
      expect(http).not.toHaveBeenCalled();
    } finally { await fixture.cleanup(); }
  },
);

it('resolves an entire foreign Team picker batch once using custodian ordering and exact worker compatibility', async () => {
  const fixture = await registeredProviderProjectionFixture();
  const http = vi.spyOn(axios, 'get').mockRejectedValue(new Error('No Home or private catalog read for a worker batch'));
  const qualifySource = vi.spyOn(ProviderModelBindingSourceV1Schema, 'safeParse');
  try {
    fixture.retireAmbientSnapshot();
    const brokered = fixture.teamCredentialModel;
    const direct = { ...brokered, selection: { ...brokered.selection, deliveryMode: 'direct' as const } };
    const otherTarget = 'agent:other';
    const unrelated = {
      ...brokered,
      selection: { ...brokered.selection, agentTargetKey: otherTarget },
      application: { ...brokered.application, agentTargetKey: otherTarget },
    };
    const resource = { ...fixture.teamCredentialResource, providerModels: [brokered, unrelated, direct] };
    await expect(fixture.rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
      { ...fixture.request, teamCredentialResources: [resource] }, fixture.carriers.machine))
      .resolves.toMatchObject({ status: 'success', groups: [], teamCredentialResources: [{
        providerModels: [{ selection: { deliveryMode: 'direct' }, compatibility: { result: { status: 'verified' }, confirmed: true } }],
      }] });
    expect(fixture.costs()).toEqual({ snapshotReads: 0, leaseRequests: 1 });
    expect(http).not.toHaveBeenCalled();
    expect(qualifySource).toHaveBeenCalledTimes(2);
  } finally { await fixture.cleanup(); }
});

it('qualifies Team model capabilities at the worker and retains hard refusal facts for the picker', async () => {
  const fixture = await registeredProviderProjectionFixture({ streaming: true, toolRoundTrips: true });
  try {
    fixture.retireAmbientSnapshot();
    for (const toolRoundTrips of ['unsupported', 'unknown', 'supported'] as const) {
      const row = TeamCredentialProviderModelCatalogEntryV1Schema.parse({ ...fixture.teamCredentialModel,
        descriptor: { id: 'image-or-chat-model', name: 'Model', capabilities: { toolRoundTrips } },
        selection: { ...fixture.teamCredentialModel.selection, modelId: 'image-or-chat-model' } });
      const result = await fixture.rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
        { ...fixture.request, teamCredentialResources: [{ ...fixture.teamCredentialResource, providerModels: [row] }] }, fixture.carriers.machine);
      expect(result).toMatchObject({ status: 'success', groups: [], teamCredentialResources: [{ providerModels: [{
        compatibility: { result: { status: toolRoundTrips === 'unsupported' ? 'incompatible'
          : toolRoundTrips === 'unknown' ? 'experimental' : 'verified' } },
        availability: toolRoundTrips === 'unsupported' ? 'policy_denied' : 'available',
        ...(toolRoundTrips === 'unsupported' ? { deliveryUnavailableReason: 'provider_incompatible_with_agent' } : {}),
      }] }] });
    }
    const result = await fixture.rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
      { ...fixture.request, teamCredentialResources: [{ ...fixture.teamCredentialResource,
        providerModels: [{ ...fixture.teamCredentialModel, sourceFacts: undefined }],
      }] }, fixture.carriers.machine);
    expect(result).toMatchObject({ status: 'success', teamCredentialResources: [{ providerModels: [{
      availability: 'policy_denied', deliveryUnavailableReason: 'provider_incompatible_with_agent',
    }] }] });
  } finally { await fixture.cleanup(); }
});

it('projects only the foreign Team model without custodian Account readiness and preserves owned reads', async () => {
  const fixture = await registeredProviderProjectionFixture();
  const http = vi.spyOn(axios, 'get').mockRejectedValue(new Error('No Home read for a worker Team projection'));
  try {
    fixture.retireAmbientSnapshot();
    for (const status of ['verified', 'experimental'] as const) {
      const teamCredentialModel = TeamCredentialProviderModelCatalogEntryV1Schema.parse({ ...fixture.teamCredentialModel,
        sourceFacts: { ...fixture.teamCredentialModel.sourceFacts, compatibilityOverrides: [{
          agentTargetKey: fixture.agentTargetKey, protocol: 'openai-responses', status,
          reason: 'Fixture endpoint contract', evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-10-23' },
        }] } });
      await expect(fixture.rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
        { ...fixture.request, teamCredentialResources: [{ ...fixture.teamCredentialResource, providerModels: [teamCredentialModel] }] }, fixture.carriers.machine))
        .resolves.toMatchObject({ status: 'success', groups: [], teamCredentialResources: [{ providerModels: [{
          selection: { modelId: 'team-model' }, compatibility: { result: { status }, confirmed: true },
        }] }] });
    }
    expect(fixture.costs()).toEqual({ snapshotReads: 0, leaseRequests: 2 });
    expect(http).not.toHaveBeenCalled();
  } finally { await fixture.cleanup(); }
  const owned = await registeredProviderProjectionFixture();
  try {
    for (const options of [undefined, { rpcContext: { machineAdmission: { ...owned.admission, actorAccountId: 'custodian' } } }]) {
      const snapshotReads = owned.costs().snapshotReads;
      await expect(owned.rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, owned.request, options))
        .resolves.toMatchObject({ status: 'success' });
      expect(owned.costs().snapshotReads).toBeGreaterThan(snapshotReads);
    }
  } finally { await owned.cleanup(); }
});

function parseCombinedPickerProjectionRequest(input: unknown) {
  expect(DaemonProviderModelProjectionRequestV1Schema.safeParse(input).success).toBe(true);
  return DaemonProviderModelProjectionRequestV1Schema.parse(input);
}

function savedPickerConnectionSnapshot(fixture: Awaited<ReturnType<typeof createManagedRunLaunchFixture>>) {
  const connectionId = ProviderConnectionIdSchema.parse('pc_saved_picker');
  const baseUrl = 'https://saved-picker.example.test/v1';
  const base = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [{
    v: 1, id: connectionId,
    source: { kind: 'custom', template: {
      v: 1, name: 'Saved picker',
      endpointTemplates: [{ id: 'api', protocol: 'openai-responses', baseUrl,
        capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown',
          statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
      catalog: { source: 'manual', manualModelPolicy: 'allowed' },
    } },
    role: 'named', displayName: 'Saved picker', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1,
  }], manualModelsByConnectionId: { [connectionId]: [{ id: 'model-a', name: 'Model A', addedAt: 1 }] } });
  const resolution = resolveProviderConnectionForMachine({
    connectionId, machineId: fixture.machineId, providerSettings: base, registry: fixture.contributes,
    dnsEvidenceByEndpointUrl: new Map([[baseUrl, ['93.184.216.34']]]),
  });
  if (resolution.status !== 'resolved') throw new Error('Expected the saved picker fixture to resolve');
  return providerSnapshot(setProviderConnectionGrant({
    settings: base, connectionId, machineId: fixture.machineId, scope: 'account', enabled: true,
    connectionSecurityFingerprint: resolution.record.connectionSecurityFingerprint,
    endpointSetFingerprint: resolution.record.endpointSetFingerprint, now: 1,
  }));
}

describe('runtime provider model-management composition', () => {
  it('keeps an opt-in empty source projection structurally combined', async () => {
    const fixture = await createManagedRunLaunchFixture({ physicalGateway: true });
    const snapshot = providerSnapshot(DEFAULT_PROVIDER_SETTINGS_V1);
    try {
      const services = createRuntimeProviderModelManagementServices({
        teamCredentialShareAdmission: plainShareAdmission(), machineId: fixture.machineId,
        featureGate: { isEnabled: () => true },
        acquireRuntimeLease: async () => fixture.lease,
        getAccountSettingsSnapshot: () => snapshot,
        resolveManagedPurposeBindingIntentSelection: fixture.gateway!.purposeBindingOwner.resolveBindingIntentSelection,
        listProviderConnectedAccountProfiles: async () => [],
        modelSettingsMutation: async () => { throw new Error('No mutation during picker discovery'); },
      });

      await expect(services.projectModels(parseCombinedPickerProjectionRequest({
        machineId: fixture.machineId,
        agentTargetKey: fixture.agentTargetKey,
        connectedServices: { v: 2, bindingsByServiceId: {} },
        includeSavedConnections: true,
      }))).resolves.toMatchObject({
        status: 'success',
        agentTargetKey: fixture.agentTargetKey,
        groups: [],
        combinedProjection: {
          savedConnections: { status: 'success', groupCount: 0, catalogRevision: 1 },
          managedSources: { status: 'success' },
        },
      });
    } finally { await fixture.cleanup(); }
  });

  it('publishes exact Provider-purpose models without a saved Provider connection or credential acquisition', async () => {
    const fixture = await createManagedRunLaunchFixture({ physicalGateway: true,
      connectedAccountModels: [{ id: 'example', name: 'Example' }] });
    const sourceService = { pluginId: 'acme.shared-registry', localId: 'accounts' };
    const profile = QualifiedConnectedAccountProfileV4Schema.parse({
      ref: { service: sourceService, accountId: 'my-account' }, status: 'connected',
      authenticationModeId: 'manual', revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
      configurationReady: true, configurationRevision: null, scopes: [],
    });
    const snapshot = savedPickerConnectionSnapshot(fixture);
    const resolveAddresses = async () => ['93.184.216.34'];
    const listProfiles = vi.fn(async (_signal?: AbortSignal, service?: typeof sourceService) =>
      service?.pluginId === sourceService.pluginId && service.localId === sourceService.localId ? [profile] : []);
    try {
      const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: fixture.machineId,
        featureGate: { isEnabled: () => true }, acquireRuntimeLease: async () => fixture.lease,
        happyHomeDir: fixture.happyHomeDir, getAccountSettingsSnapshot: () => snapshot, resolveAddresses,
        resolveManagedPurposeBindingIntentSelection: fixture.gateway!.purposeBindingOwner.resolveBindingIntentSelection,
        listProviderConnectedAccountProfiles: listProfiles,
        modelSettingsMutation: async () => { throw new Error('No mutation during picker discovery'); },
      });
      const request = { machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey,
        connectedServices: { v: 2 as const, bindingsByServiceId: {
          'acme.shared-registry/accounts': { source: 'connected' as const, selection: 'profile' as const, profileId: 'my-account' },
        } } };
      const result = await services.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse(request));
      expect(result).toMatchObject({ status: 'success', groups: [{ rows: [{
        ref: { source: 'connected_account', agentTargetKey: fixture.agentTargetKey, endpointTemplateId: 'api',
          purpose: { consumer: { pluginId: 'acme.shared-registry', localId: 'gateway' }, purpose: 'upstream' }, modelId: 'example' },
        descriptor: { id: 'example' },
      }] }] });
      const combinedRequest = {
        ...request, includeSavedConnections: true,
      };
      expect(DaemonProviderModelProjectionRequestV1Schema.safeParse(combinedRequest).success).toBe(true);
      const combined = await services.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse(combinedRequest));
      expect(combined).toMatchObject({ status: 'success', groups: expect.arrayContaining([
        expect.objectContaining({ connectionId: 'pc_saved_picker', rows: expect.arrayContaining([
          expect.objectContaining({ ref: expect.objectContaining({ providerConnectionId: 'pc_saved_picker', modelId: 'model-a' }) }),
        ]) }),
        expect.objectContaining({ rows: expect.arrayContaining([
          expect.objectContaining({ ref: expect.objectContaining({ source: 'connected_account', modelId: 'example' }) }),
        ]) }),
      ]), combinedProjection: {
        savedConnections: { status: 'success', groupCount: 1, catalogRevision: 1 },
        managedSources: { status: 'success' },
      } });
      const combinedWire = JSON.stringify(combined);
      expect(combinedWire.match(/"modelId":"model-a"/g) ?? []).toHaveLength(1);
      expect(combinedWire.match(/"modelId":"example"/g) ?? []).toHaveLength(1);
      const sourceUnavailable = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: fixture.machineId,
        featureGate: { isEnabled: () => true }, acquireRuntimeLease: async () => fixture.lease,
        happyHomeDir: fixture.happyHomeDir, getAccountSettingsSnapshot: () => snapshot, resolveAddresses,
        listProviderConnectedAccountProfiles: listProfiles,
        modelSettingsMutation: async () => { throw new Error('No mutation during picker discovery'); },
      });
      await expect(sourceUnavailable.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse({
        ...request, includeSavedConnections: true,
      }))).resolves.toMatchObject({
        status: 'success',
        groups: expect.arrayContaining([expect.objectContaining({ connectionId: 'pc_saved_picker' })]),
        combinedProjection: {
          savedConnections: { status: 'success' },
          managedSources: { status: 'error', error: { code: 'provider_catalog_unavailable' } },
        },
      });
      expect(listProfiles.mock.calls.some(([, service]) => service?.localId === sourceService.localId
        && service.pluginId === sourceService.pluginId)).toBe(false);
      const savedUnavailable = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: fixture.machineId,
        featureGate: { isEnabled: () => true }, acquireRuntimeLease: async () => fixture.lease,
        getAccountSettingsSnapshot: () => ({ ...snapshot, providerConnectionsCatalog: { status: 'unavailable', reason: 'unreachable' } }),
        resolveManagedPurposeBindingIntentSelection: fixture.gateway!.purposeBindingOwner.resolveBindingIntentSelection,
        listProviderConnectedAccountProfiles: listProfiles,
        modelSettingsMutation: async () => { throw new Error('No mutation during picker discovery'); },
      });
      await expect(savedUnavailable.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse(request)))
        .resolves.toMatchObject(result);
      await expect(savedUnavailable.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse({
        ...request, includeSavedConnections: true,
      }))).resolves.toMatchObject({
        status: 'success',
        combinedProjection: {
          savedConnections: { status: 'error', error: { code: 'provider_settings_invalid' } },
          managedSources: { status: 'success' },
        },
      });
      listProfiles.mockClear();
      const connectedAccountSourcePurpose = { consumer: { pluginId: 'acme.shared-registry', localId: 'gateway' }, purpose: 'upstream' };
      await expect(services.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse({
        ...request, connectedAccountSourcePurpose,
      }))).resolves.toMatchObject(result);
      const otherPurpose = { ...connectedAccountSourcePurpose, purpose: 'other-upstream' };
      await expect(services.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse({
        ...request, connectedAccountSourcePurpose: otherPurpose,
        connectedServices: { v: 2, bindingsByServiceId: {} },
      }))).resolves.toMatchObject({ status: 'success', groups: [] });
      expect(listProfiles).not.toHaveBeenCalled();
      const discover = await services.projectModels({ ...request, connectedServices: { v: 2, bindingsByServiceId: {} } });
      expect(listProfiles).toHaveBeenCalledWith(undefined, sourceService);
      expect(discover).toMatchObject(result);
      listProfiles.mockResolvedValue([]);
      const native = await services.projectModels({ ...request, connectedServices: { v: 2, bindingsByServiceId: {} } });
      expect(native).toMatchObject({ status: 'success', groups: [] });
    } finally { await fixture.cleanup(); }
  });

  it('retains the healthy catalog beside the unreadable connected account in the combined picker', async () => {
    const fixture = await createManagedRunLaunchFixture({ physicalGateway: true,
      connectedAccountModels: [{ id: 'healthy-model', name: 'Healthy model' }] });
    const healthy = { service: { pluginId: 'acme.shared-registry', localId: 'accounts' }, accountId: 'healthy-account' };
    const unreadable = { service: { pluginId: 'acme.shared-registry', localId: 'unreadable' }, accountId: 'unreadable-account' };
    const target = { kind: 'account' as const, account: unreadable };
    try {
      const contributes = fixture.lease.registry.contributes;
      const providersByContributionKey = new Map(contributes.providersByContributionKey);
      const gateway = providersByContributionKey.get('acme.shared-registry/gateway')!;
      const definition = ProviderContributionV1Schema.parse({ ...gateway.definition,
        connectedAccounts: [...gateway.definition.connectedAccounts ?? [], {
          purpose: 'unreadable-upstream', service: unreadable.service, endpointTemplateIds: ['api'],
          catalogObservation: { agent: contributes.agentDefinitionsById.get(fixture.agentId)!.identity },
        }],
      });
      providersByContributionKey.set('acme.shared-registry/gateway', { ...gateway, definition,
        connectedAccountDeclarations: resolveProviderConnectedAccountDeclarationsV1({ identity: gateway.identity, definition }),
      });
      const lease = { ...fixture.lease, registry: { ...fixture.lease.registry,
        contributes: { ...contributes, providersByContributionKey },
      } };
      const snapshot = savedPickerConnectionSnapshot(fixture);
      const services = createRuntimeProviderModelManagementServices({
        teamCredentialShareAdmission: plainShareAdmission(), machineId: fixture.machineId,
        featureGate: { isEnabled: () => true }, acquireRuntimeLease: async () => lease,
        happyHomeDir: fixture.happyHomeDir, getAccountSettingsSnapshot: () => snapshot,
        resolveManagedPurposeBindingIntentSelection: fixture.gateway!.purposeBindingOwner.resolveBindingIntentSelection,
        // The native capability can answer without a dynamic catalog for this account.
        invokeConnectedAccountNativeModels: async () => ({ ok: true, result: {
          agentId: fixture.agentId, source: 'static', availableModels: [], supportsFreeform: false,
        } }),
        modelSettingsMutation: unexpectedModelSettingsMutation,
      });
      const bindingsByServiceId = Object.fromEntries([healthy, unreadable].map(({ service, accountId }) => [
        `${service.pluginId}/${service.localId}`, { source: 'connected', selection: 'profile', profileId: accountId },
      ]));
      const picker = await services.projectModels(parseCombinedPickerProjectionRequest({
        machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey,
        connectedServices: { v: 2, bindingsByServiceId }, includeSavedConnections: true,
      }));
      expect(picker.status === 'success' ? picker.combinedProjection?.managedSources : picker).toMatchObject({ status: 'success' });
      if (picker.status !== 'success') throw new Error('Expected combined picker projection');
      expect(picker.groups.map(group => group.connectionId)).toContain('pc_saved_picker');
      expect(picker.groups.flatMap(group => group.rows.map(row => row.descriptor.id))).toContain('healthy-model');
      expect(picker.refreshFailures).toMatchObject([{ error: {
        code: 'provider_catalog_unavailable', connectedAccountTarget: target,
      } }]);
    } finally { await fixture.cleanup(); }
  });

  it('starts saved and managed catalog work before either section settles', async () => {
    const fixture = await createManagedRunLaunchFixture({ physicalGateway: true });
    const resolveSelection = fixture.gateway!.purposeBindingOwner.resolveBindingIntentSelection;
    let releaseManaged!: () => void;
    let managedStarted!: () => void;
    const managedGate = new Promise<void>(resolve => { releaseManaged = resolve; });
    const managedEntered = new Promise<void>(resolve => { managedStarted = resolve; });
    let savedStarted!: () => void;
    const savedEntered = new Promise<void>(resolve => { savedStarted = resolve; });
    const snapshot = savedPickerConnectionSnapshot(fixture);
    let snapshotReads = 0;
    const controller = new AbortController();
    const services = createRuntimeProviderModelManagementServices({
      teamCredentialShareAdmission: plainShareAdmission(), machineId: fixture.machineId,
      featureGate: { isEnabled: () => true },
      acquireRuntimeLease: async () => fixture.lease,
      happyHomeDir: fixture.happyHomeDir,
      getAccountSettingsSnapshot: () => {
        snapshotReads += 1;
        if (snapshotReads === 2) savedStarted();
        return snapshot;
      },
      resolveManagedPurposeBindingIntentSelection: async input => {
        managedStarted();
        await managedGate;
        return resolveSelection(input);
      },
      resolveAddresses: async () => ['93.184.216.34'],
      modelSettingsMutation: unexpectedModelSettingsMutation,
    });
    let outcome: Promise<unknown> | undefined;
    try {
      const result = services.projectModels(parseCombinedPickerProjectionRequest({
        machineId: fixture.machineId,
        agentTargetKey: fixture.agentTargetKey,
        connectedServices: { v: 2, bindingsByServiceId: {
          'acme.shared-registry/accounts': { source: 'connected', selection: 'profile', profileId: 'my-account' },
        } },
        includeSavedConnections: true,
      }), controller.signal);
      outcome = result.then(value => ({ value }), error => ({ error }));
      const entered = Promise.all([managedEntered, savedEntered]).then(() => 'both-entered');
      expect(await Promise.race([entered, outcome])).toBe('both-entered');
      controller.abort();
      await expect(outcome).resolves.toMatchObject({ error: { reason: 'cancelled' } });
    } finally {
      releaseManaged();
      await outcome;
      await fixture.cleanup();
    }
  });

  it('lists what the shared account active in the person\'s own pool offers, and keeps the pool as the choice', async () => {
    const fixture = await createManagedRunLaunchFixture({ physicalGateway: true });
    const service = { pluginId: 'acme.shared-registry', localId: 'accounts' };
    const consumer = { pluginId: 'acme.shared-registry', localId: 'gateway' };
    const target = { kind: 'group' as const, service, groupId: 'own-pool' };
    const unexpected = async (): Promise<never> => { throw new Error('No credential or mutation while listing models'); };
    const purposes = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
      selectTarget: unexpected, materializeAccount: unexpected, projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected,
      // What the pool resolves to while its active account belongs to a Team.
      resolveTarget: async () => null,
    });
    const reads: unknown[] = [];
    let snapshot = fixture.snapshot;
    const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: fixture.machineId,
      featureGate: { isEnabled: () => true }, acquireRuntimeLease: async () => fixture.lease,
      getAccountSettingsSnapshot: () => snapshot,
      resolveManagedPurposeBindingIntent: purposes.resolveBindingIntent,
      resolveManagedPurposeBindingIntentSelection: purposes.resolveBindingIntentSelection,
      readPoolTeamModels: async ({ target: pool, applications }) => {
        reads.push(pool);
        if (pool.groupId === 'removed-pool') return null;
        return applications.flatMap(application => [['shared-model', 'available'], ['refused-model', 'policy_denied']] .map(([id, availability]) =>
          TeamCredentialProviderModelCatalogEntryV1Schema.parse({
            selection: { kind: 'team_credential_provider_model', resourceId: 'resource', teamId: 'team', expectedResourceRevision: 1,
              deliveryMode: 'brokered', agentTargetKey: fixture.agentTargetKey, modelId: id },
            descriptor: { id, name: id }, application, sourceRevision: 'source-v1', availability,
          })));
      },
      modelSettingsMutation: unexpectedModelSettingsMutation });
    const request = { machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey,
      connectedServices: { v: 2 as const, bindingsByServiceId: {
        'acme.shared-registry/accounts': { source: 'connected' as const, selection: 'group' as const, groupId: 'own-pool' } } } };
    try {
      const listed = await services.projectModels(request);
      expect(listed, JSON.stringify(listed)).toMatchObject({ status: 'success', groups: [{ connectedAccountTarget: target, rows: [{
        ref: { source: 'connected_account', purpose: { consumer, purpose: 'upstream' }, endpointTemplateId: 'api', modelId: 'shared-model' },
        gatewaySlots: [{ purpose: { consumer, purpose: 'upstream' }, target }], confidence: 'probe', compatibility: { confirmed: true },
      }] }] });
      expect(reads).toEqual([target]);

      const favoritePool = { ...target, groupId: 'favorite-pool' };
      const removedPool = { ...target, groupId: 'removed-pool' };
      const favoriteRef = { source: 'connected_account' as const, agentTargetKey: fixture.agentTargetKey,
        modelId: 'shared-model', endpointTemplateId: 'api', purpose: { consumer, purpose: 'upstream' } };
      const withFavorites = { ...request, favoriteConnectedAccountModels: [target, favoritePool, removedPool].map(pool => ({
        ref: favoriteRef, binding: { purpose: favoriteRef.purpose, target: pool },
      })) };
      reads.length = 0;
      const favorites = await services.projectModels(withFavorites);
      expect(favorites).toMatchObject({ status: 'success', groups: [
        { connectedAccountTarget: target },
        { connectedAccountTarget: favoritePool, rows: [{ ref: favoriteRef, gatewaySlots: [{ target: favoritePool }] }] },
      ] });
      expect(reads).toHaveLength(3);
      expect(reads).toEqual(expect.arrayContaining([target, favoritePool, removedPool]));

      // A Run inside a Session asks the same list which of its Accounts the choice means.
      await expect(services.projectModels({ ...request, connectedAccountSourcePurpose: { consumer, purpose: 'upstream' } }))
        .resolves.toMatchObject({ status: 'success', groups: [{ connectedAccountTarget: target }] });

      // The same pool behind the person's saved gateway, which an Agent without that service signs in through.
      const catalog = fixture.snapshot.providerConnectionsCatalog;
      if (catalog?.status !== 'ready') throw new Error('Expected the saved gateway');
      snapshot = { ...fixture.snapshot, providerConnectionsCatalog: { ...catalog, catalog: { ...catalog.catalog,
        connections: catalog.catalog.connections.map(connection => ({ ...connection, purposeBindingDefaults: { upstream: target } })) } } };
      const gatewayRequest = { machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey, sourceConnectionId: ProviderConnectionIdSchema.parse('run-gateway') };
      const gateway = await services.projectModels(gatewayRequest);
      expect(gateway, JSON.stringify(gateway)).toMatchObject({ status: 'success', groups: [{ connectionId: 'run-gateway', rows: [{
        ref: { providerConnectionId: 'run-gateway', modelId: 'shared-model' },
        gatewaySlots: [{ purpose: { consumer, purpose: 'upstream' }, target }] }] }] });
      expect(gateway).not.toHaveProperty('refreshFailures');
      // Another person asking this computer gets no list from the owner's pool.
      reads.length = 0;
      const foreign = await services.projectModelsForAccount(gatewayRequest, {
        getAccountSettingsSnapshot: () => snapshot, resolveManagedPurposeBindingIntent: purposes.resolveBindingIntent,
        resolveManagedPurposeBindingIntentSelection: purposes.resolveBindingIntentSelection,
        signal: new AbortController().signal, isCurrent: () => true });
      expect(reads).toEqual([]);
      expect(JSON.stringify(foreign)).not.toContain('shared-model');
    } finally { await fixture.cleanup(); }
  });

  it('starts independent Provider profile reads in one wave', async () => {
    const fixture = await createManagedRunLaunchFixture({ physicalGateway: true });
    const first = { pluginId: 'acme.shared-registry', localId: 'accounts' };
    const second = { pluginId: 'acme.shared-registry', localId: 'other-accounts' };
    const started: string[] = [];
    let releaseFirst!: () => void;
    let firstStarted!: () => void;
    const release = new Promise<void>(resolve => { releaseFirst = resolve; });
    const entered = new Promise<void>(resolve => { firstStarted = resolve; });
    const registry = fixture.lease.registry;
    const descriptors = registry.contributes.connectedAccountDescriptors ?? [];
    const firstDescriptor = descriptors.find(({ pluginId, definition }) => pluginId === first.pluginId && definition.id === first.localId);
    if (!firstDescriptor) throw new Error('Missing fixture Connected Account descriptor');
    const connectedAccountDescriptors = [...descriptors, {
      ...firstDescriptor,
      definition: { ...firstDescriptor.definition, id: second.localId },
    }];
    const providersByContributionKey = new Map([...registry.contributes.providersByContributionKey].map(([key, provider]): [typeof key, typeof provider] => {
      const connectedAccountDeclarations = provider.connectedAccountDeclarations;
      const upstream = connectedAccountDeclarations?.connectedAccounts.find(declaration => declaration.service.localId === first.localId);
      if (!connectedAccountDeclarations || !upstream) return [key, provider];
      return [key, { ...provider, connectedAccountDeclarations: { ...connectedAccountDeclarations, connectedAccounts: [
        upstream, { ...upstream, service: second, purpose: 'other-upstream' },
      ] } }];
    }));
    const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: fixture.machineId,
      featureGate: { isEnabled: () => true },
      acquireRuntimeLease: async () => ({ ...fixture.lease, registry: { ...registry,
        contributes: { ...registry.contributes, connectedAccountDescriptors, providersByContributionKey } } }),
      getAccountSettingsSnapshot: () => fixture.snapshot,
      resolveManagedPurposeBindingIntentSelection: fixture.gateway!.purposeBindingOwner.resolveBindingIntentSelection,
      listProviderConnectedAccountProfiles: async (_signal, service) => {
        if (!service || !('pluginId' in service) || service.pluginId !== first.pluginId) return [];
        started.push(service.localId);
        if (service.localId === first.localId) {
          firstStarted();
          await release;
        }
        return [];
      },
      modelSettingsMutation: unexpectedModelSettingsMutation,
    });
    const result = services.projectModels({ machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey,
      connectedServices: { v: 2, bindingsByServiceId: {} } });
    try {
      await Promise.race([entered, result.then(() => { throw new Error('First profile read never started'); })]);
      expect(started).toEqual([first.localId, second.localId]);
    } finally {
      releaseFirst();
      try { await result; }
      finally { await fixture.cleanup(); }
    }
    await expect(result).resolves.toMatchObject({ status: 'success', groups: [] });
  });

  it('reuses the settled catalog in ordinary Machine model projections', async () => {
    const fixture = await createManagedRunLaunchFixture();
    try {
      const credentials = { token: 'provider-picker-settled-catalog', encryption: null };
      const catalog = splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog;
      vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
      setActiveAccountSettingsSnapshot({ ...fixture.snapshot, rawSettings: {},
        scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token),
        providerConnectionsCatalog: { status: 'ready', revision: 1, catalog } });
      const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
          mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        if (path === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
          status: 'present', revision: 1, content: { t: 'plain', v: catalog },
        } };
        const history = emptyAccountSettingsHistoryCaptureResponse(path);
        if (history) return history;
        throw new Error('Unexpected picker HTTP boundary: ' + path);
      });
      const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: fixture.machineId,
        featureGate: { isEnabled: () => true }, acquireRuntimeLease: async () => fixture.lease,
        modelSettingsMutation: unexpectedModelSettingsMutation });
      const request = { machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey, refreshPolicy: 'current_only' as const };
      await expect(services.projectModels(request)).resolves.toMatchObject({ status: 'success', groups: [] });
      await expect(services.projectModels(request)).resolves.toMatchObject({ status: 'success', groups: [] });
      expect(get.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/account/entity-rows/provider-connections'))
        .toHaveLength(0);
    } finally { await fixture.cleanup(); }
  });

  it('projects observed membership for a selected custom upstream with native refs and only the adapter protocol', async () => {
    const service = { pluginId: 'acme.managed-run', localId: 'accounts' };
    const fixture = await createManagedRunLaunchFixture({ connectedAccounts: [{ purpose: 'custom-upstream', service: service.localId,
      materializationKinds: ['httpHeaders'] }] });
    try {
      const base = createBrokerProviderRegistry();
      const registry = { ...fixture.lease.registry, contributes: { ...fixture.lease.registry.contributes,
        providersByContributionKey: new Map([...base.providersByContributionKey].map(([key, provider]) => {
      const definition = ProviderContributionV1Schema.parse({ ...provider.definition,
            compatibilityOverrides: [{ agentTargetKey: fixture.agentTargetKey, protocol: 'openai-responses', status: 'experimental',
              reason: 'Explicit fixture compatibility review', evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-10-09' } }],
            connectedAccounts: [{ purpose: 'openai-upstream', service,
              endpointTemplateIds: provider.definition.endpointTemplates.map(endpoint => endpoint.id),
              catalogObservation: { agent: fixture.lease.registry.contributes.agentDefinitionsById.get(fixture.agentId)!.identity },
              staticModels: [{ id: 'unentitled-static', name: 'Static compatibility model' }] }] });
      return [key, { ...provider, definition, connectedAccountDeclarations: resolveProviderConnectedAccountDeclarationsV1({ identity: provider.identity, definition }) }];
    })) } };
      const unexpected = async (): Promise<never> => { throw new Error('No credential, mutation or gateway during catalog discovery'); };
      const purposes = createConnectedAccountPurposeBindingOwner({
        store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
        selectTarget: unexpected, materializeAccount: unexpected, projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected,
        resolveTarget: async target => target.kind === 'account' ? { account: target.account, displayName: 'Selected custom account' } : null,
      });
      let models = [{ id: 'observed-model', name: 'Observed model' }];
      let source = 'dynamic';
      let observations = 0;
      let releaseFirstObservation!: () => void;
      const firstObservation = new Promise<void>(resolve => { releaseFirstObservation = resolve; });
      let snapshot = fixture.snapshot;
      const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: fixture.machineId, featureGate: { isEnabled: () => true },
        acquireRuntimeLease: async () => ({ ...fixture.lease, registry }), getAccountSettingsSnapshot: () => snapshot,
        resolveManagedPurposeBindingIntentSelection: purposes.resolveBindingIntentSelection,
        // Only the installed source capability transport is replaced. The real
        // declared source, account selection, observer and adapter projection run.
        invokeConnectedAccountNativeModels: async request => {
          observations++;
          if (observations === 1) await firstObservation;
          expect(request.params).toMatchObject({ connectedServices: { v: 2, bindingsByServiceId: {
            'acme.managed-run/accounts': { source: 'connected', profileId: 'selected-account' },
          } } });
          return { ok: true, result: { agentId: fixture.agentId, source, availableModels: models, supportsFreeform: false } };
        }, modelSettingsMutation: unexpected,
      });
      const request = { machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey,
        connectedServices: { v: 2 as const, bindingsByServiceId: {
          'acme.managed-run/accounts': { source: 'connected' as const, selection: 'profile' as const, profileId: 'selected-account' },
        } } };
      const pendingProjection = services.projectModels(request);
      try {
        await vi.waitFor(() => expect(observations).toBe(2));
      } finally {
        releaseFirstObservation();
        await pendingProjection;
      }
      const result = await pendingProjection;
      expect(result.status).toBe('success');
      if (result.status !== 'success') throw new Error('Expected native account projection');
      const group = result.groups.find(group => group.rows.some(row =>
        'providerConnectionId' in row.ref && row.ref.providerConnectionId === null));
      expect(group?.rows).toMatchObject([{ confidence: 'probe', descriptor: { id: 'observed-model' },
        compatibility: { confirmed: true },
        application: { protocol: 'openai-responses' },
        ref: { agentTargetKey: fixture.agentTargetKey, providerConnectionId: null, modelId: 'observed-model' } }]);
      expect(result.groups.some(group => group.rows.some(row => 'source' in row.ref
        && row.ref.source === 'connected_account' && row.ref.modelId === 'observed-model'))).toBe(true);
      expect(observations).toBe(2);
      const inventory = createCliActionInventoryDeps({ token: 'fixture-token', sessionId: '', mode: 'plain', ctx: null,
        callMachineAction: async input => input.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION
          ? services.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse(input.request))
          : { ok: false, error: { code: 'agent_startup_model_reconciliation_failed' } },
      });
      const actions = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...inventory });
      const list = await actions.execute('agents.models.list', { machineId: fixture.machineId, agentId: fixture.agentId,
        probe: { connectedServices: request.connectedServices } }, { surface: 'cli', authority: 'present_user' });
      expect(list).toMatchObject({ ok: true, result: { source: 'dynamic', items: [{ id: 'observed-model' }] } });
      models = [];
      const empty = await services.projectModels(request);
      expect(empty.status).toBe('success');
      expect(empty.status === 'success' && empty.groups.every(group => group.catalogObserved && group.rows.length === 0)).toBe(true);
      source = 'static';
      models = [{ id: 'ambient-static', name: 'Ambient static' }];
      const unavailable = await services.projectModels(request);
      expect(unavailable).toMatchObject({ status: 'error', error: { code: 'provider_catalog_unavailable' } });
    } finally { await fixture.cleanup(); }
  });
  const unexpectedModelSettingsMutation = async (
    _intent: ProviderModelSettingsMutationIntent,
  ): Promise<never> => {
    throw new Error('Unexpected model-settings effect');
  };

  it('observes a retained native-import catalog through the installed source Agent without borrowing ambient Account authority', async () => {
    const service = { pluginId: 'acme.managed-run', localId: 'accounts' };
    const fixture = await createManagedRunLaunchFixture({ connectedAccounts: [{ purpose: 'source-models', service: service.localId,
      required: false, materializationKinds: ['httpHeaders'] }] });
    const base = createBrokerProviderRegistry();
    const registry = { ...fixture.lease.registry, contributes: { ...fixture.lease.registry.contributes,
      providersByContributionKey: new Map([...base.providersByContributionKey].map(([key, provider]) => {
      const definition = ProviderContributionV1Schema.parse({ ...provider.definition,
          connectedAccounts: [{ purpose: 'openai-upstream', service, endpointTemplateIds: provider.definition.endpointTemplates.map(endpoint => endpoint.id),
            catalogObservation: { agent: fixture.lease.registry.contributes.agentDefinitionsById.get(fixture.agentId)!.identity },
            staticModels: [{ id: 'gpt-5.5', name: 'Static' }] }] });
      return [key, { ...provider, definition, connectedAccountDeclarations: resolveProviderConnectedAccountDeclarationsV1({ identity: provider.identity, definition }) }];
    })) } };
    let current = true;
    let targetReads = 0;
    let nativeReads = 0;
    const unavailable = async (): Promise<never> => { throw new Error('Unexpected mutation or delivery'); };
    const authentication = PluginConnectedAccountAuthenticationV2Schema.parse({
      defaultModeId: 'native-import',
      modes: [{
        id: 'native-import', kind: 'manual', credentialOrigin: 'native_import', fields: [], outcomeReconciliation: 'none',
        configuration: { scope: 'account', changeBehavior: 'reconnect', fields: [{
          id: 'legacyProfile', title: 'Happier profile', schema: { type: 'string' },
          required: false, secret: false, presentation: { hidden: true },
        }] },
      }],
    });
    const profile = QualifiedConnectedAccountProfileV4Schema.parse({
      ref: { service, accountId: 'selected-source' }, displayName: 'Source', status: 'connected',
      authenticationModeId: 'native-import', revisionSemantics: 'revisioned',
      credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null, configurationReady: false, scopes: [],
    });
    const resolveTarget = createPurposeTargetResolver({
      available: true,
      resolveService: async () => ({ service, authentication }),
      listAccounts: async () => {
        targetReads++;
        return current ? [profile] : [];
      },
    });
    const purposes = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
      selectTarget: unavailable, materializeAccount: unavailable, projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable,
      resolveTarget,
    });
    const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: fixture.machineId, featureGate: { isEnabled: () => true },
      acquireRuntimeLease: async () => ({ ...fixture.lease, registry }),
      resolveManagedPurposeBindingIntentSelection: purposes.resolveBindingIntentSelection,
      getAccountSettingsSnapshot: (): never => { throw new Error('Source-only discovery must not read a personal catalog'); },
      readConnectedAccountCatalogCustodianMachineId: signal => {
        signal.throwIfAborted();
        return undefined;
      },
      // The installed Machine/native probe is the boundary; source mapping,
      // purpose admission, registry, projection and currentness remain real.
      invokeConnectedAccountNativeModels: async request => {
        nativeReads++;
        expect(request).toMatchObject({ id: `cli.${fixture.agentId}`, method: 'probeModels', params: {
          currentOnly: true, bypassCache: false,
          connectedServices: { v: 2, bindingsByServiceId: { 'acme.managed-run/accounts': { source: 'connected', profileId: 'selected-source' } } },
        } });
        return { ok: true, result: { agentId: fixture.agentId, source: 'dynamic', observedAt: 1,
          supportsFreeform: false, availableModels: [{ id: 'gpt-6.1-sol', name: 'Sol' }] } };
      }, modelSettingsMutation: unavailable,
    });
    const request = { machineId: fixture.machineId, agentTargetKey: 'agent:external.worker/worker', sourceCatalog: true as const,
      refreshPolicy: 'current_only' as const, connectedAccountTarget: { kind: 'account' as const, account: { service, accountId: 'selected-source' } } };
    try {
      const result = await services.projectModels(request);
      expect(result.status).toBe('success');
      if (result.status !== 'success') throw new Error(result.error.code);
      expect(result.groups).toHaveLength(3);
      expect(result.groups.every(group => group.rows.length === 1 && group.rows[0]?.descriptor.id === 'gpt-6.1-sol'
        && group.rows[0]?.confidence === 'probe')).toBe(true);
      expect(nativeReads).toBe(1);
      const beforeForeign = targetReads;
      await expect(services.projectModels(request, undefined, { machineAdmission: {
        actorAccountId: 'recipient', custodianAccountId: 'custodian', machineId: fixture.machineId,
        installationId: 'installation', role: 'use', encryptionMode: 'plain',
      } })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
      expect(targetReads).toBe(beforeForeign);
      expect(nativeReads).toBe(1);
      const scoped = await services.projectModelsForAccount(request, {
        getAccountSettingsSnapshot: (): never => { throw new Error('No personal catalog'); }, resolveManagedPurposeBindingIntent: purposes.resolveBindingIntent,
        resolveManagedPurposeBindingIntentSelection: purposes.resolveBindingIntentSelection,
        signal: new AbortController().signal, isCurrent: () => true,
      });
      expect(scoped).toMatchObject({ status: 'error', error: { code: 'provider_catalog_unavailable' } });
      expect(nativeReads).toBe(1);
      const source = await services.readSourceModelCatalogs({ machineId: fixture.machineId,
        source: { v: 1, kind: 'connected_account', target: request.connectedAccountTarget, credentialIncarnation: 'source-incarnation' },
        refreshPolicy: 'current_only' });
      if (source.status !== 'success') throw new Error(source.error.code);
      expect(source.catalogs).toHaveLength(3);
      expect(source.catalogs.every(catalog => !('agentTargetKey' in catalog.application)
        && catalog.rows[0]?.descriptor.id === 'gpt-6.1-sol' && catalog.rows[0]?.confidence === 'probe')).toBe(true);
      expect(source.catalogs.map(catalog => catalog.sourceRevision)).toEqual(result.groups.map(group => group.sourceRevision));
      expect(nativeReads).toBe(2);
      current = false;
      await expect(services.projectModels(request)).resolves.toMatchObject({ status: 'error', error: { code: 'provider_catalog_unavailable' } });
      expect(await services.readSourceModelCatalogs({ machineId: fixture.machineId,
        source: { v: 1, kind: 'connected_account', target: request.connectedAccountTarget, credentialIncarnation: 'source-incarnation' },
        refreshPolicy: 'current_only' })).toMatchObject({ status: 'error', error: { code: 'provider_catalog_unavailable' } });
      expect(nativeReads).toBe(2);
    } finally { await fixture.cleanup(); }
  });


  it('reports a current Boat share as eligible without a Provider model family', async () => {
    const fixture = await createManagedRunLaunchFixture();
    let sourceAvailable = true;
    const unexpected = async (): Promise<never> => { throw new Error('Eligibility must not materialize credentials or mutate bindings'); };
    const { id: localId, authentication } = PluginConnectedAccountDescriptorContributionV2Schema.parse(
      boatManifest.contributes.connectedAccountDescriptors?.[0],
    );
    const service = { pluginId: boatManifest.id, localId };
    const profile = QualifiedConnectedAccountProfileV4Schema.parse({
      ref: { service, accountId: 'selected-source' }, status: 'connected',
      authenticationModeId: authentication.defaultModeId, revisionSemantics: 'revisioned',
      credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
      configurationReady: true, configurationRevision: null, scopes: [],
    });
    const resolveTarget = createPurposeTargetResolver({
      available: true,
      resolveService: async () => ({ service, authentication }),
      listAccounts: async () => sourceAvailable ? [profile] : [],
      readGroup: async ref => QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref, incarnation: 'pool-1',
        displayName: 'Boat pool', policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2,
        activeConnectedAccountId: profile.ref.accountId, generation: 1, runtimeStateRevision: 0, state: {}, createdAt: 1, updatedAt: 1,
        members: [{ v: 1, connectedAccountId: profile.ref.accountId, priority: 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1 }] }),
    });
    const purposes = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
      selectTarget: unexpected, materializeAccount: unexpected, projectTargetAccounts: unexpected,
      assertTargetAccountMaterializable: unexpected,
      resolveTarget,
    });
    const registry = { ...fixture.lease.registry, contributes: { ...fixture.lease.registry.contributes,
      providersByContributionKey: createBrokerProviderRegistry().providersByContributionKey } };
    const shareAdmission = recordedShareAdmission();
    let recordUnreadable = true;
    const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: { admit: request => recordUnreadable
      ? Promise.reject(new TeamCredentialShareRecordUnavailableError(new Error('offline'))) : shareAdmission.admit(request) }, machineId: fixture.machineId,
      featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: (): never => { throw new Error('Action eligibility must not read the personal model catalog'); },
      acquireRuntimeLease: async () => ({ ...fixture.lease, registry }),
      resolveManagedPurposeBindingIntentSelection: purposes.resolveBindingIntentSelection,
      observeConnectedAccountTargetAvailability: async (target, signal) => (await resolveTarget(target, signal, true)) !== null,
      modelSettingsMutation: unexpected,
    });
    const rpc = new RpcHandlerManager({ scopePrefix: fixture.machineId, encryptionMode: 'plain', logger: () => {} });
    registerMachineProviderRpcHandlers({ rpcHandlerManager: rpc, machineId: fixture.machineId,
      featureGate: { isEnabled: () => true }, services: { ...services,
        probe: (input, waiterLifetime) => services.probe(input, 'manual_refresh', waiterLifetime),
        ...createRuntimeProviderConnectionServices({ machineId: fixture.machineId, happyHomeDir: fixture.happyHomeDir,
          credentials: { token: 'custodian', encryption: null }, featureGate: { isEnabled: () => true },
          runtimeSummary: services.summary }),
        ...createLegacyProfileMigrationRpcServices({ credentials: { token: 'custodian', encryption: null } }),
      } });
    const source = { v: 1, kind: 'connected_account', target: { kind: 'account',
      account: profile.ref },
      credentialIncarnation: 'credential-1' };
    const request = { machineId: fixture.machineId, teamId: 'team', resourceId: 'resource',
      expectedResourceRevision: 1, source, scope: 'action_purpose',
      purpose: { consumer: { pluginId: service.pluginId, localId: 'boat' }, purpose: 'cloud-api' } };
    try {
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY, request))
        .resolves.toEqual({ status: 'unavailable', reason: 'share_record_unavailable' });
      recordUnreadable = false;
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY, request))
        .resolves.toEqual({ status: 'unavailable', reason: 'share_again_required' });
      shareAdmission.replace([shareEntry({ teamId: 'team', resourceId: 'resource', source: TeamCredentialSourceBindingV1Schema.parse(source) })]);
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY, request))
        .resolves.toEqual({ status: 'eligible' });
      // A share without the brokered route is ready for its own routes; Test runs brokered.
      shareAdmission.replace([shareEntry({ teamId: 'team', resourceId: 'resource', routes: ['direct'],
        source: TeamCredentialSourceBindingV1Schema.parse(source) })]);
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY, request))
        .resolves.toEqual({ status: 'eligible' });
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_RESOURCE_TEST_CANDIDATE, {
        machineId: fixture.machineId, teamId: 'team', resourceId: 'resource', expectedResourceRevision: 1, source }))
        .resolves.toEqual({ status: 'unavailable', reason: 'share_again_required' });
      const { purpose: _purpose, ...base } = request;
      const sourceRequest = { ...base, scope: 'source_credential' };
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY, sourceRequest))
        .resolves.toEqual({ status: 'eligible' });
      const poolSource = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_pool',
        target: { kind: 'group', service, groupId: 'boat-pool' }, poolIncarnation: 'pool-1' });
      shareAdmission.replace([shareEntry({ teamId: 'team', resourceId: 'pool-share', source: poolSource }),
        shareEntry({ teamId: 'team', resourceId: 'resource', source: TeamCredentialSourceBindingV1Schema.parse(source) })]);
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY,
        { ...sourceRequest, resourceId: 'pool-share', source: poolSource })).resolves.toEqual({ status: 'eligible' });
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY, { ...base, scope: 'source_any' }))
        .resolves.toEqual({ status: 'unavailable', reason: 'source_unavailable' });
      sourceAvailable = false;
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY, sourceRequest))
        .resolves.toEqual({ status: 'unavailable', reason: 'source_unavailable' });
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY, request))
        .resolves.toEqual({ status: 'unavailable', reason: 'source_unavailable' });
    } finally { await fixture.cleanup(); }
  });

  it('keeps unobserved Connected Pool models diagnostic without personal catalog reads and refuses withdrawn sources', async () => {
    // Shipped Codex accepts the broker's raw local capability
    // header; use that declared transport rather than this fixture's bearer-only default.
    const fixture = await createManagedRunLaunchFixture({ acceptedCredentialFormats: ['raw', 'bearer'] });
    const base = createBrokerProviderRegistry();
    const registry = { ...fixture.lease.registry, contributes: { ...fixture.lease.registry.contributes,
      providersByContributionKey: new Map([...base.providersByContributionKey].map(([key, provider]) => {
      const definition = ProviderContributionV1Schema.parse({ ...provider.definition,
          connectedAccounts: [{
            purpose: 'openai-upstream', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
            endpointTemplateIds: ['cliproxyapi-openai-responses'], staticModels: [{ id: 'pool-model', name: 'Pool model' }],
          }],
        });
      return [key, { ...provider, definition, connectedAccountDeclarations: resolveProviderConnectedAccountDeclarationsV1({ identity: provider.identity, definition }) }];
    })) } };
    let sourceAvailable = true;
    let borrowedMemberKey: string | null = null;
    const unexpected = async (): Promise<never> => { throw new Error('No credential or mutation effect during source projection'); };
    // Home target reads and the binding store are boundaries; purpose selection/currentness stay real.
    const purposes = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
      selectTarget: unexpected, materializeAccount: unexpected, projectTargetAccounts: unexpected,
      assertTargetAccountMaterializable: unexpected,
      resolveTarget: async target => sourceAvailable ? {
        account: target.kind === 'group' ? { service: target.service, accountId: 'pool-account' } : target.account,
        displayName: 'Pool source',
        ...(target.kind === 'group' ? { group: { groupId: target.groupId, generation: 1 } } : {}),
      } : null,
    });
    let snapshotReads = 0;
    const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: fixture.machineId,
      featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => { snapshotReads += 1; return null; },
      acquireRuntimeLease: async () => ({ ...fixture.lease, registry }),
      resolveManagedPurposeBindingIntentSelection: purposes.resolveBindingIntentSelection,
      readConnectedPoolBrokerSelection: async target => target.kind === 'group' && target.groupId === 'pool' && borrowedMemberKey
        ? { borrowedMemberKey } : null,
      modelSettingsMutation: unexpectedModelSettingsMutation });
    const http = vi.spyOn(axios, 'get').mockRejectedValue(new Error('No personal catalog HTTP read for Connected Pool source'));
    const rpc = new RpcHandlerManager({ scopePrefix: fixture.machineId, encryptionMode: 'plain', logger: () => {} });
    registerMachineProviderRpcHandlers({ rpcHandlerManager: rpc, machineId: fixture.machineId,
      featureGate: { isEnabled: () => true }, services: { ...services,
        probe: (input, waiterLifetime) => services.probe(input, 'manual_refresh', waiterLifetime),
        ...createRuntimeProviderConnectionServices({ machineId: fixture.machineId, happyHomeDir: fixture.happyHomeDir,
          credentials: { token: 'pool-custodian', encryption: null }, featureGate: { isEnabled: () => true },
          runtimeSummary: services.summary }),
        ...createLegacyProfileMigrationRpcServices({ credentials: { token: 'pool-custodian', encryption: null } }),
      } });
    const application = { agentTargetKey: fixture.agentTargetKey,
      implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
      endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' as const };
    const request = { machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey,
      sourceCatalog: true as const, refreshPolicy: 'current_only' as const, application,
      connectedAccountTarget: { kind: 'group' as const,
        service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'pool' } };
    const eligibilityRequest = { machineId: fixture.machineId, teamId: 'team', resourceId: 'resource',
      expectedResourceRevision: 1, scope: 'source_any' as const,
      source: TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_pool',
        target: request.connectedAccountTarget, poolIncarnation: 'pool-incarnation' }) };
    try {
      const response = await rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, request);
      expect(response, JSON.stringify(response)).toMatchObject({ status: 'success', groups: [{ rows: [{ ref: { modelId: 'pool-model' }, application }] }] });
      expect(admitTeamCredentialSourceModelRowsV1(response)).toMatchObject({ status: 'success', rows: [{
        row: { ref: { modelId: 'pool-model' }, application }, sourceRevision: expect.any(String),
      }] });
      const mismatchedApplication = { ...application,
        implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' },
        endpointTemplateId: 'openai-responses' };
      const mismatch = await rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
        { ...request, application: mismatchedApplication });
      expect(mismatch).toMatchObject({ status: 'error', error: { code: 'provider_incompatible_with_agent' } });
      expect(admitTeamCredentialSourceModelRowsV1(mismatch)).toMatchObject({ status: 'unavailable', reason: 'incompatible' });
      await expect(services.readSourceModelCatalogs({ machineId: fixture.machineId,
        source: eligibilityRequest.source, application: mismatchedApplication, refreshPolicy: 'current_only',
      })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_incompatible_with_agent' } });
      for (const target of [request.connectedAccountTarget, { kind: 'account' as const,
        account: { service: request.connectedAccountTarget.service, accountId: 'pool-account' } }]) {
        const sourceResponse = await rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
          { ...request, connectedAccountTarget: target });
        const admitted = admitTeamCredentialSourceModelRowsV1(sourceResponse);
        if (admitted.status !== 'success' || !admitted.rows[0]) throw new Error('Expected current connected source row');
        const produced = admitted.rows[0];
        const teamModel = TeamCredentialProviderModelCatalogEntryV1Schema.parse({
          selection: { kind: 'team_credential_provider_model', resourceId: 'resource', teamId: 'team',
            expectedResourceRevision: 1, deliveryMode: 'brokered', agentTargetKey: fixture.agentTargetKey,
            modelId: produced.row.descriptor.id },
          descriptor: produced.row.descriptor, application: produced.row.application, sourceFacts: produced.row.sourceFacts,
          sourceRevision: produced.sourceRevision, availability: 'available',
        });
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
          id: 'resource', teamId: 'team', displayName: projectPrivateLabelForRecipientV1({
            stored: sealPrivateLabelV1({ mode: 'plain',
              binding: { entity: 'team_credential_resource', field: 'displayName', id: 'resource' }, value: 'Pool source' }),
            recipientAccountId: 'requester',
          }), resourceRevision: 1,
          readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
          directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
          connectedServiceSelections: [], sourcePresentation: null, providerModels: [teamModel],
        });
        const reviewed = await rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, {
          machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey, teamCredentialResources: [resource], mode: 'management',
        });
        expect(reviewed).toMatchObject({ status: 'success', groups: [], teamCredentialResources: [{ providerModels: [{ compatibility: {
          result: { status: 'experimental' }, confirmed: true,
        } }] }] });
      }
      expect(snapshotReads).toBe(0);
      expect(http).not.toHaveBeenCalled();
      const eligibility = await services.resolveTeamCredentialBrokerEligibility(eligibilityRequest);
      expect.soft(snapshotReads).toBe(0);
      expect(eligibility).toEqual({ status: 'eligible' });
      const source = await services.readSourceModelCatalogs({ machineId: fixture.machineId,
        source: eligibilityRequest.source, refreshPolicy: 'current_only' });
      // Static family declarations remain diagnostic; they do not establish
      // exact-account membership for source execution (802af67df4b).
      expect(source).toEqual({ status: 'success', catalogs: [] });
      const diagnostic = admitTeamCredentialSourceModelRowsV1(response);
      if (diagnostic.status !== 'success' || !diagnostic.rows[0]) throw new Error('Expected diagnostic Pool model');
      const produced = diagnostic.rows[0];
      if (!('implementationIdentity' in produced.row.application)) throw new Error('Expected the registered Connected Account application');
      expect(produced.row).toMatchObject({ confidence: 'account_unverified', sources: { static: true, probe: false } });
      const sourceEligibility = { machineId: fixture.machineId, teamId: 'team', resourceId: 'resource',
        expectedResourceRevision: 1, source: eligibilityRequest.source, application: produced.row.application,
        sourceRevision: produced.sourceRevision, modelId: produced.row.descriptor.id };
      expect(await services.resolveTeamCredentialBrokerEligibility(sourceEligibility))
        .toEqual({ status: 'unavailable', reason: 'application_unavailable' });

      let accountCurrent = true;
      const accountContext = {
        getAccountSettingsSnapshot: (): never => { throw new Error('No personal Account snapshot read for source catalog'); },
        resolveManagedPurposeBindingIntent: purposes.resolveBindingIntent,
        resolveManagedPurposeBindingIntentSelection: purposes.resolveBindingIntentSelection,
        signal: new AbortController().signal, isCurrent: () => accountCurrent,
      };
      await expect(services.projectModelsForAccount(request, accountContext)).resolves.toMatchObject({ status: 'success' });
      await expect(services.projectModelsForAccount(request,
        { ...accountContext, resolveManagedPurposeBindingIntentSelection: undefined }))
        .resolves.toMatchObject({ status: 'error', error: { code: 'provider_catalog_unavailable' } });
      accountCurrent = false;
      await expect(services.projectModelsForAccount(request, accountContext))
        .resolves.toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });

      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, request,
        { rpcContext: { machineAdmission: { actorAccountId: 'recipient', custodianAccountId: 'custodian',
          machineId: fixture.machineId, installationId: 'installation', role: 'use', encryptionMode: 'plain' } } }))
        .resolves.toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
      sourceAvailable = false;
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, request))
        .resolves.toMatchObject({ status: 'error', error: { code: 'provider_catalog_unavailable' } });
      await expect(services.resolveTeamCredentialBrokerEligibility(eligibilityRequest))
        .resolves.toEqual({ status: 'unavailable', reason: 'source_unavailable' });
      await expect(services.resolveTeamCredentialBrokerEligibility(sourceEligibility))
        .resolves.toEqual({ status: 'unavailable', reason: 'source_unavailable' });
      borrowedMemberKey = 'opaque-member';
      const projectedBorrowedPool = await rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, request);
      expect(admitTeamCredentialSourceModelRowsV1(projectedBorrowedPool)).toMatchObject({
        status: 'success', rows: [{ row: { descriptor: { id: 'pool-model' }, confidence: 'verified_static' }, sourceRevision: expect.any(String) }],
      });
      expect(JSON.stringify(projectedBorrowedPool)).not.toContain('opaque-member');
      await expect(services.readSourceModelCatalogs({ machineId: fixture.machineId,
        source: eligibilityRequest.source, application, refreshPolicy: 'current_only',
      })).resolves.toMatchObject({ status: 'success', catalogs: [{
        borrowedEndpointUrl: 'http://127.0.0.1:8317/v1', rows: [{ descriptor: { id: 'pool-model' } }],
      }] });
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, { ...request, includeDirectMaterialization: true }))
        .resolves.toMatchObject({ status: 'error', error: { code: 'provider_catalog_unavailable' } });
      expect(snapshotReads).toBe(0);
      expect(http).not.toHaveBeenCalled();
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
        { machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey, refreshPolicy: 'current_only' }))
        .resolves.toMatchObject({ status: 'error', error: { code: 'provider_settings_invalid' } });
    } finally { await fixture.cleanup(); }
  });

  it('resolves manual-model policy for a canonical-key connection through the registry', () => {
    const definition = ProviderContributionV1Schema.parse({
      v: 1,
      id: 'main',
      name: 'Gateway',
      kind: 'cloud',
      endpointTemplates: [{
        id: 'chat',
        protocol: 'openai-chat',
        baseUrl: 'https://models.example/v1',
        capabilities: {
          streaming: 'unknown', toolRoundTrips: 'unknown',
          statefulResponses: 'unknown', reasoningControls: 'unknown',
        },
      }],
      catalog: { source: 'manual', manualModelPolicy: 'allowed' },
    });
    const contribution: ResolvedProviderContribution = {
      provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.gateway',
      identity: { pluginId: 'acme.gateway', localId: 'main' }, definition,
    };

    expect(resolveProviderManualModelCatalog(
      { providersByContributionKey: new Map([['acme.gateway/main', contribution]]) },
      { kind: 'contribution', contributionKey: 'acme.gateway/main' },
    )).toEqual(definition.catalog);
  });

  it.each(['issued', 'ambient'] as const)('projects current %s structured refs and compatibility without exposing endpoints or secrets', async custody => {
    const connectionId = ProviderConnectionIdSchema.parse('pc_gateway');
    const contributionKey = 'acme.gateway/main';
    const definition = ProviderContributionV1Schema.parse({
      v: 1, id: 'main', name: 'Gateway', kind: 'cloud',
      endpointTemplates: [{
        id: 'chat', protocol: 'openai-chat', baseUrl: 'https://models.example/v1',
        capabilities: {
          streaming: 'supported', toolRoundTrips: 'supported',
          statefulResponses: 'unknown', reasoningControls: 'unknown',
        },
      }],
      credential: {
        kind: 'apiKey',
        required: false,
        transports: [{
          id: 'authorization',
          protocols: ['openai-chat'],
          uses: ['probe', 'runtime'],
          destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
        }],
      },
      catalog: {
        source: 'static+probe', manualModelPolicy: 'catalog-only',
        staticModels: [{
          id: 'same-id',
          name: 'Provider Same',
          aliases: ['same-alias'],
          modelOptions: [{
            id: 'reasoning_effort',
            name: 'Reasoning effort',
            type: 'select',
            currentValue: 'high',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'high', name: 'High' },
            ],
          }],
          capabilities: { toolRoundTrips: 'supported', reasoningControls: 'supported' },
        }],
        probes: [{ endpointTemplateId: 'chat', path: '/models', parser: 'openai-models' }],
      },
      compatibilityOverrides: ['agent:happier.agent.codex/codex'].map((agentTargetKey) => ({
        agentTargetKey, protocol: 'openai-chat' as const, status: 'verified' as const, reason: 'real integration',
        evidence: { sourceUrls: ['https://docs.example.test'], verifiedAt: '2026-07-11', testIds: ['real-session'] },
      })),
    });
    const contribution: ResolvedProviderContribution = {
      provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.gateway',
      identity: { pluginId: 'acme.gateway', localId: 'main' },
      definition,
    };
    const registry = { providersByContributionKey: new Map([
      ...createBrokerProviderRegistry().providersByContributionKey,
      ['acme.gateway/main', contribution],
    ]) };
    const preparedDefinition = ProviderContributionV1Schema.parse({
      ...definition,
      catalog: {
        ...definition.catalog,
        staticModels: [{
          id: 'same-id',
          name: 'Reasoning 200k thinking generation',
          capabilities: { toolRoundTrips: 'supported' },
        }],
      },
    });
    const preparedRegistry = {
      providersByContributionKey: new Map([
        ...createBrokerProviderRegistry().providersByContributionKey,
        ['acme.gateway/main', {
        ...contribution,
        definition: preparedDefinition,
      } satisfies ResolvedProviderContribution]]),
    };
    const base = ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [{
        v: 1, id: connectionId, source: { kind: 'contribution', contributionKey }, role: 'default',
        displayName: 'Gateway', displayNameMode: 'automatic', revision: 2, createdAt: 1, updatedAt: 2,
      }],
    });
    const resolved = resolveProviderConnectionForMachine({
      connectionId, machineId: 'machine-a', providerSettings: base, registry,
      dnsEvidenceByEndpointUrl: new Map([['https://models.example/v1', ['1.1.1.1']]]),
    });
    if (resolved.status !== 'resolved') throw new Error('Expected provider connection');
    const settings = ProviderSettingsV1Schema.parse({
      ...base,
      secretBindingsByConnectionId: {
        [connectionId]: { account: { apiKey: formatSharedSavedSecretRefV1('secret-gateway') } },
      },
      accountGrants: [{
        v: 1, connectionId, connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1,
      }],
    });
    const support = {
      acceptsProtocols: ['openai-chat'], required: { streaming: true },
      credentialSupport: {
        supportsNoAuth: true,
        apiKeyTransports: [{
          protocol: 'openai-chat',
          destination: { kind: 'httpHeader', names: 'anyValidated', formats: ['bearer'] },
        }],
      },
      authIsolation: { suppressConnectedServiceIds: ['openai-codex'], ownedEnvKeys: [] },
      materialization: 'engineConfig', applyPolicy: 'restart_session', supportsFreeformModelIds: false,
    } as const;
    const agentDefinition = (providerRequirements: unknown) => ({
      id: 'codex',
      pluginId: 'happier.agent.codex',
      identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      definition: { id: 'codex', kindVersion: 1, providerRequirements },
    });
    const agentDefinitionsById = new Map([['codex', agentDefinition(support)]]);
    const executable = {
      generation: 7,
      contributes: {
        providersByContributionKey: registry.providersByContributionKey,
        agentDefinitionsById,
      },
      activateContributionsOnDemand: vi.fn(async () => []),
      agentRuntimesByAgentId: new Map([['codex', {
        pluginId: 'happier.agent.codex',
        pluginVersion: '1.0.0',
        agentId: 'codex',
        generation: 'fixture-generation',
        providerBinding: {
          v: 1, adapterVersion: 1,
          prepare: vi.fn(() => ({ v: 1, materialization: 'engineConfig' })),
          materialize: vi.fn(),
        },
        isCurrent: () => true,
        retirementSignal: new AbortController().signal,
        createRuntime: vi.fn(),
      }]]),
    } as unknown as ResolvedExecutablePluginRuntimeRegistry;
    const lease: PluginRuntimeRegistryLease = {
      registry: executable,
      source: 'active',
      durableRevision: -1,
      release: vi.fn(async () => undefined),
    };
    const preparedLease: PluginRuntimeRegistryLease = {
      registry: {
        ...executable,
        contributes: {
          ...executable.contributes,
          providersByContributionKey: preparedRegistry.providersByContributionKey,
        },
      } as unknown as ResolvedExecutablePluginRuntimeRegistry,
      source: 'active',
      durableRevision: -1,
      release: vi.fn(async () => undefined),
    };
    let currentLease = lease;
    const resourceId = 'secret-gateway';
    const savedSecretResource = { resourceId, ownerAccountId: 'owner-account', displayName: 'Gateway key',
      kind: 'apiKey' as const, encryptionMode: 'plain' as const, revision: 1, materialStatus: 'ready' as const,
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
        content: { v: 1, name: 'Gateway key', kind: 'apiKey', value: 'gateway-secret' } }) };
    const token = 'provider-model-management-account';
    const authorizedAccountSettings = { ...providerSnapshot(settings, [savedSecretResource]),
      scopeKey: resolveAccountSettingsScopeKeyForToken(token) };
    const probeRequestFingerprint = createProviderProbeRequestFingerprintV1({
      method: 'GET',
      endpointUrl: 'https://models.example/v1',
      path: '/models',
      parser: 'openai-models',
      publicHeaders: {},
    });
    const probeAuthorization = resolveProviderProbeAuthorization(withSavedSecretMaterializer({
      request: { connectionId, machineId: 'machine-a', endpointTemplateId: 'chat',
        endpointUrl: 'https://models.example/v1', protocol: 'openai-chat', path: '/models', parser: 'openai-models',
        probeRequestFingerprint },
      accountSettingsScopeKey: authorizedAccountSettings.scopeKey,
      accountSettings: authorizedAccountSettings.settings,
      savedSecretResources: authorizedAccountSettings.savedSecretResources,
      providerSettings: settings,
      registry,
      dnsEvidenceByEndpointUrl: new Map([['https://models.example/v1', ['1.1.1.1']]]),
    }));
    if (!probeAuthorization.ok) throw new Error('Expected current probe authorization');
    const { observationAuthorizationFingerprint } = probeAuthorization;
    const currentEndpointFingerprint = createProviderEndpointFingerprintV1({
      endpointTemplateId: 'chat',
      protocol: 'openai-chat',
      probeRequestFingerprint,
    });
    const currentCatalogRecord = {
      key: {
        machineId: 'machine-a',
        connectionId,
        catalogFingerprint: createProviderCatalogFingerprintV1({
          probeRequestFingerprints: [probeRequestFingerprint],
        }),
        observationAuthorizationFingerprint,
      },
      state: {
        catalogObservationId: 'current-observation',
        snapshot: {
          models: [{ id: 'probe-current', name: 'Probe current' }],
          observedAt: 20,
          stale: true,
          staleAt: 30,
        },
        staleProbeModels: [{ id: 'probe-disappeared', name: 'Probe disappeared' }],
      },
      lastAccessedAt: 30,
    };
    const state = ProviderRuntimeStateFileV1Schema.parse({
      ...createEmptyProviderRuntimeStateFileV1('machine-a'),
      endpointHealth: [
        ProviderEndpointRuntimeStateRecordV1Schema.parse({
          key: {
            machineId: 'machine-a', connectionId, endpointTemplateId: 'chat',
            endpointFingerprint: 'endpoint-observation:v1:old-endpoint',
            observationAuthorizationFingerprint,
          },
          state: { status: 'available', activity: 'idle', observedAt: 30 },
          lastAccessedAt: 30,
        }),
        ProviderEndpointRuntimeStateRecordV1Schema.parse({
          key: {
            machineId: 'machine-a', connectionId, endpointTemplateId: 'chat',
            endpointFingerprint: currentEndpointFingerprint,
            observationAuthorizationFingerprint,
          },
          state: {
            status: 'unreachable', activity: 'idle', observedAt: 20,
            errorCode: 'provider_endpoint_unreachable',
          },
          lastAccessedAt: 20,
        }),
      ],
    });
    const runtimeStore = await runtimeStoreWithState(state);
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token, encryption: null });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: { teams: { enabled: true } }, capabilities: {} }))));
    const materialResponse = { status: 200, data: { resources: [{
      resourceId, encryptionMode: 'plain', recipientEnvelope: null, storedContent: savedSecretResource.storedContent,
      entry: { ref: formatSharedSavedSecretRefV1(resourceId), source: 'shared_resource', relationship: 'recipient',
        name: 'Gateway key', kind: 'apiKey', ownerAccountId: 'owner-account', revision: savedSecretResource.revision, materialStatus: 'ready',
        capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
    }] } };
    let observedCatalog = splitProviderSettingsV1(settings).catalog;
    let observedRevision = 1;
    let catalogReadGate: Promise<void> | undefined;
    let materialAvailability: 'ready' | 'missing' | 'forbidden' = 'ready';
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path === '/v1/account/entity-rows/provider-connections') {
        await catalogReadGate;
        return { status: 200, data: { status: 'present', revision: observedRevision,
          content: { t: 'plain', v: observedCatalog } } };
      }
      if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (path === '/v1/account/saved-secrets/resources/materials' && materialAvailability !== 'ready') {
        return { status: 200, data: { resources: materialAvailability === 'missing' ? []
          : materialResponse.data.resources.map(row => ({ ...row, storedContent: null,
            entry: { ...row.entry, materialStatus: 'access_removed', capabilities: { ...row.entry.capabilities, use: false } } })) } };
      }
      const history = emptyAccountSettingsHistoryCaptureResponse(path);
      return history ?? materialResponse;
    });
    const accountSettings = authorizedAccountSettings;
    setActiveAccountSettingsSnapshot(authorizedAccountSettings);
    const publishProviderSettings = (providerSettings: ProviderSettingsV1, revision: number) => {
      const { catalog } = splitProviderSettingsV1(providerSettings);
      observedCatalog = catalog;
      observedRevision = revision;
      if (!commitActiveProviderConnectionsCatalog({
        scopeKey: authorizedAccountSettings.scopeKey,
        lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
        catalog: { status: 'ready', revision, catalog },
      })) throw new Error('Expected the captured Provider row update to be admitted');
    };
    const transport = vi.fn(async () => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ data: [{ id: 'same-id' }] }), 'utf8'),
    }));
    const modelSettingsMutation = unexpectedModelSettingsMutation;
    const services = createRuntimeProviderModelManagementServices({
      teamCredentialShareAdmission: plainShareAdmission(), machineId: 'machine-a', registry, runtimeStore,
      resolveRegistry: async () => preparedRegistry,
      resolveAddresses: async () => ['1.1.1.1'], acquireRuntimeLease: async () => currentLease,
      client: createProviderProbeHttpClient({ resolveAddresses: async () => ['1.1.1.1'], transport }),
      ...(custody === 'issued' ? { getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot } : {}),
      featureGate: { isEnabled: () => true },
      modelSettingsMutation,
    });

    // Native discovery can reach this shared projection before its Agent has
    // been admitted. No Provider endpoint has been contacted in that case.
    await expect(services.projectModels({ refreshPolicy: 'current_only', machineId: 'machine-a', agentTargetKey: 'agent:acme.missing/missing' }))
      .resolves.toMatchObject({ status: 'error', error: { code: 'agent_unavailable' } });

    if (custody === 'ambient') {
      // A different client completes the write and the Account observer refreshes the projection.
      observedCatalog = { ...observedCatalog, connections: observedCatalog.connections.map(connection => ({
        ...connection, displayName: 'Current Gateway', displayNameMode: 'custom' as const,
      })) };
      observedRevision += 1;
      await refreshDemandedActiveProviderConnectionsCatalog({ token });
    }
    // Observe real work; do not substitute the catalog owner or connection resolver.
    const nameCatalogReads = vi.spyOn(providerContributions, 'readProviderModelNameCatalog');
    const templateParses = vi.spyOn(ProviderEndpointTemplateV1Schema, 'parse');
    const healthParses = vi.spyOn(ProviderEndpointRuntimeStateV1Schema, 'parse');
    const result = await services.projectModels({ refreshPolicy: 'current_only', machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex' });
    const parseCounts = { endpointTemplates: templateParses.mock.calls.length, endpointHealth: healthParses.mock.calls.length };
    templateParses.mockRestore();
    healthParses.mockRestore();
    expect(nameCatalogReads).toHaveBeenCalledTimes(1);
    if (custody === 'ambient') expect(result).toMatchObject({ status: 'success', groups: [
      expect.objectContaining({ connectionId, connectionName: 'Current Gateway' }),
    ] });
    expect(executable.activateContributionsOnDemand).toHaveBeenCalledWith([{
      pluginId: 'happier.agent.codex',
      family: 'agents',
      localId: 'codex',
    }]);
    expect(result).toMatchObject({
      status: 'success', agentTargetKey: 'agent:happier.agent.codex/codex',
      groups: [{
        connectionId, connectionRevision: 2, supportsFreeformModelIds: false,
        sourceAuthority: {
          provider: {
            identity: { pluginId: 'acme.gateway', localId: 'main' },
            definitionRevision: 1,
          },
          connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
        },
        suppressedConnectedServiceIds: ['happier.agent.codex/openai-codex'],
        modelLoadAction: 'descriptor_absent',
        modelLoadPreflightPolicy: null,
        rows: [{
          ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'same-id' },
          descriptor: { name: 'Provider Same' },
          compatibility: { result: { status: 'verified' }, confirmed: true },
          // The exact current unreachable observation beats a newer available
          // observation for a different endpoint fingerprint.
          endpointHealth: 'unreachable',
        }],
      }],
    });
    expect(parseCounts).toEqual({ endpointTemplates: 2, endpointHealth: 0 });
    if (result.status !== 'success') throw new Error('Expected model projection');
    expect(result.groups[0]?.rows[0]).not.toHaveProperty('requestPolicySupport');
    const requestPolicyProjection = await services.projectModels({ refreshPolicy: 'current_only',
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      includeTeamCredentialRequestPolicySupport: true,
    });

    expect(requestPolicyProjection).toMatchObject({
      status: 'success',
      groups: [{
        rows: [{
          requestPolicySupport: {
            application: {
              agentTargetKey: 'agent:happier.agent.codex/codex',
              implementationIdentity: { pluginId: 'acme.gateway', localId: 'main' },
              endpointTemplateId: 'chat',
              protocol: 'openai-chat',
            },
            sourceRevision: result.groups[0]?.sourceRevision,
            protocolKind: 'openai_chat_completions',
            model: { canonicalId: 'same-id', aliases: ['same-alias'] },
            reasoningEffort: {
              supported: true,
              allowedValues: ['low', 'high'],
              defaultValue: 'high',
            },
          },
        }],
      }],
    });
    expect(JSON.stringify(requestPolicyProjection)).not.toContain('models.example');
    expect(JSON.stringify(requestPolicyProjection)).not.toContain('Authorization');
    // Policy enforcement keeps source facts even when this Agent has no effort control.
    expect(result.groups[0]?.rows[0]?.descriptor.modelOptions
      ?.find(option => option.id === 'reasoning_effort')).toBeUndefined();
    agentDefinitionsById.set('codex', agentDefinition({ ...support, supportsReasoningEffort: true }));
    const supportedEffortProjection = await services.projectModels({ refreshPolicy: 'current_only',
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex',
      includeTeamCredentialRequestPolicySupport: true,
    });
    expect(supportedEffortProjection).toMatchObject({ status: 'success', groups: [{ rows: [{
      requestPolicySupport: { reasoningEffort: { supported: true, allowedValues: ['low', 'high'] } },
    }] }] });
    if (supportedEffortProjection.status !== 'success') throw new Error('Expected model projection');
    expect(supportedEffortProjection.groups[0]?.rows[0]?.descriptor.modelOptions
      ?.find(option => option.id === 'reasoning_effort')?.options?.map(option => option.value))
      .toEqual(['low', 'high']);
    agentDefinitionsById.set('codex', agentDefinition(support));
    const parsedTeamProviderSource = TeamCredentialSourceBindingV1Schema.parse({
      v: 1 as const,
      kind: 'provider_connection' as const,
      connectionId,
      connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
      credentialSlotId: 'apiKey',
    });
    if (parsedTeamProviderSource.kind !== 'provider_connection') {
      throw new Error('Expected Provider Connection source');
    }
    const teamProviderSource = parsedTeamProviderSource;
    const sourceBrokerApplication = {
      implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
      endpointTemplateId: 'cliproxyapi-openai-chat',
      protocol: 'openai-chat' as const,
    };
    await expect(services.resolveTeamCredentialResourceTestCandidate({
      machineId: 'machine-a',
      teamId: 'team-1',
      resourceId: 'resource-1',
      expectedResourceRevision: 3,
      source: teamProviderSource,
    })).resolves.toMatchObject({
      status: 'success',
      application: sourceBrokerApplication,
      request: { route: 'chat_completions', pathAndQuery: '/v1/chat/completions' },
    });
    const brokerApplication = {
      ...sourceBrokerApplication,
      agentTargetKey: 'agent:happier.agent.codex/codex',
    };
    await expect(services.projectModels({ refreshPolicy: 'current_only',
      machineId: 'machine-a',
      agentTargetKey: brokerApplication.agentTargetKey,
      providerConnection: {
        connectionId,
        expectedConnectionSecurityFingerprint: teamProviderSource.connectionSecurityFingerprint,
      },
      application: brokerApplication,
    })).resolves.toMatchObject({
      status: 'success',
      groups: [{ rows: [{ application: brokerApplication }] }],
    });
    const directApplication = {
      agentTargetKey: 'agent:happier.agent.codex/codex',
      implementationIdentity: { pluginId: 'acme.gateway', localId: 'main' },
      endpointTemplateId: 'chat',
      protocol: 'openai-chat' as const,
    };
    await expect(services.projectModels({ refreshPolicy: 'current_only',
      machineId: 'machine-a',
      agentTargetKey: directApplication.agentTargetKey,
      providerConnection: {
        connectionId,
        expectedConnectionSecurityFingerprint: teamProviderSource.connectionSecurityFingerprint,
      },
      application: directApplication,
      includeDirectMaterialization: true,
    })).resolves.toMatchObject({
      status: 'success',
      groups: [{ rows: [{
        application: directApplication,
        directMaterialization: { endpoint: { endpointTemplateId: 'chat' } },
      }] }],
    });
    const canonicalBrokerApplication = {
      ...brokerApplication,
      agentTargetKey: 'agent:happier.agent.codex/codex',
    };
    const canonicalProjection = await services.projectModels({
      machineId: 'machine-a',
      agentTargetKey: canonicalBrokerApplication.agentTargetKey,
      sourceCatalog: true,
      providerConnection: {
        connectionId,
        expectedConnectionSecurityFingerprint: teamProviderSource.connectionSecurityFingerprint,
      },
      application: canonicalBrokerApplication,
      refreshPolicy: 'current_only',
    });
    if (canonicalProjection.status !== 'success' || !canonicalProjection.groups[0]?.sourceRevision) {
      throw new Error('Expected canonical broker source revision');
    }
    const historicalFingerprint = resolved.record.legacyGrantFingerprints?.connectionSecurityFingerprint;
    if (!historicalFingerprint) throw new Error('Expected the captured historical source projection');
    const legacyFingerprint = ProviderConnectionSecurityFingerprintV1Schema.parse(historicalFingerprint);
    const legacySource = { ...teamProviderSource, connectionSecurityFingerprint: legacyFingerprint };
    for (const sourceCatalog of [false, true]) {
      await expect(services.projectModels({ machineId: 'machine-a', agentTargetKey: canonicalBrokerApplication.agentTargetKey,
        ...(sourceCatalog ? { sourceCatalog: true as const } : {}),
        providerConnection: { connectionId, expectedConnectionSecurityFingerprint: legacyFingerprint },
        application: canonicalBrokerApplication, refreshPolicy: 'current_only',
      })).resolves.toMatchObject({ status: 'success', groups: [{
        sourceAuthority: { connectionSecurityFingerprint: legacyFingerprint },
        rows: [{ application: canonicalBrokerApplication }],
      }] });
    }
    await expect(services.resolveTeamCredentialRequestPolicySupport({ machineId: 'machine-a', source: legacySource,
      refreshPolicy: 'current_only' })).resolves.toMatchObject({ status: 'success', models: [{ application: sourceBrokerApplication }] });
    await expect(services.resolveTeamCredentialRequestPolicySupport({
      machineId: 'machine-a',
      source: teamProviderSource,
      refreshPolicy: 'current_only',
    })).resolves.toMatchObject({
      status: 'success',
      models: [{
        application: sourceBrokerApplication,
        sourceRevision: canonicalProjection.groups[0].sourceRevision,
        descriptor: { id: 'same-id', name: 'Provider Same', aliases: ['same-alias'] },
        model: { canonicalId: 'same-id', aliases: ['same-alias'] },
        protocolKind: 'openai_chat_completions',
      }],
    });
    await expect(services.resolveTeamCredentialRequestPolicySupport({
      machineId: 'machine-a',
      source: { ...teamProviderSource, connectionId: ProviderConnectionIdSchema.parse('missing-connection') },
      refreshPolicy: 'current_only',
    })).resolves.toEqual({ status: 'unavailable', reason: 'source_unavailable' });
    await expect(services.resolveTeamCredentialBrokerSourceSelection({
      machineId: 'machine-a',
      teamId: 'team-1',
      resourceId: 'resource-1',
      expectedResourceRevision: 3,
      source: teamProviderSource,
      application: canonicalBrokerApplication,
      modelId: 'same-id',
      sourceRevision: canonicalProjection.groups[0].sourceRevision,
      signal: new AbortController().signal,
    })).resolves.toMatchObject({
      endpointTemplateId: 'chat',
      protocol: 'openai-chat',
      credentialTransport: { destination: { kind: 'httpHeader' } },
    });
    const sourceEligibility = {
      machineId: 'machine-a', teamId: 'team-1', resourceId: 'resource-1',
      expectedResourceRevision: 3, scope: 'source_any' as const, source: teamProviderSource,
    };
    await expect(services.resolveTeamCredentialBrokerEligibility(sourceEligibility))
      .resolves.toEqual({ status: 'eligible' });
    // Its owner changed the connection after sharing it: every question about the share says so.
    const sharedBefore = { ...teamProviderSource,
      connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse('connection-security:v1:before') };
    const changed = { status: 'unavailable', reason: 'shared_connection_changed' };
    await expect(services.resolveTeamCredentialBrokerEligibility({ ...sourceEligibility, source: sharedBefore })).resolves.toEqual(changed);
    const { scope: _scope, ...sharedRequest } = { ...sourceEligibility, source: sharedBefore };
    await expect(services.resolveTeamCredentialBrokerEligibility({ ...sharedRequest, application: canonicalBrokerApplication,
      modelId: 'same-id' })).resolves.toEqual(changed);
    await expect(services.resolveTeamCredentialResourceTestCandidate(sharedRequest)).resolves.toEqual(changed);
    // The Provider and its fresh static model remain installed after the broker application is withdrawn.
    currentLease = {
      ...lease,
      registry: {
        ...executable,
        contributes: { ...executable.contributes, providersByContributionKey: new Map([[contributionKey, contribution]]) },
      },
    };
    await expect(services.readSourceModelCatalogs({ machineId: 'machine-a', source: teamProviderSource,
      refreshPolicy: 'current_only' })).resolves.toEqual({ status: 'success', catalogs: [] });
    await expect(services.resolveTeamCredentialBrokerEligibility(sourceEligibility))
      .resolves.toEqual({ status: 'unavailable', reason: 'source_unavailable' });
    // A prepared projection exists concurrently, but the held lease is the
    // operation's authority. The next operation observes that prepared lease.
    currentLease = preparedLease;
    nameCatalogReads.mockClear();
    const nextResult = await services.projectModels({ refreshPolicy: 'current_only',
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      includeTeamCredentialRequestPolicySupport: true,
    });
    expect(nameCatalogReads).toHaveBeenCalledTimes(1);
    expect(nextResult).toMatchObject({
      status: 'success',
      groups: [{ rows: [{
        descriptor: { name: 'Reasoning 200k thinking generation' },
        requestPolicySupport: {
          reasoningEffort: { supported: false },
        },
      }] }],
    });
    if (nextResult.status !== 'success') throw new Error('Expected next model projection');
    expect(nextResult.groups[0]?.sourceRevision).not.toBe(result.groups[0]?.sourceRevision);
    currentLease = lease;
    expect(JSON.stringify(result)).not.toContain('models.example');
    expect(JSON.stringify(result)).not.toContain('publicHeaders');
    // Metadata projections keep their captured material. Await the explicit
    // probe before later reads and cleanup observe its credential refresh.
    await expect(services.probe({ connectionId, machineId: 'machine-a' }))
      .resolves.toMatchObject({ status: 'success' });
    expect(transport).toHaveBeenCalled();

    const selection = {
      v: 1 as const, updatedAt: 1,
      ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'same-id' },
    };
    const authorization = resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection, machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', agentId: 'codex',
      accountSettings: accountSettings.settings, savedSecretResources: accountSettings.savedSecretResources, providerSettings: settings,
      registry, dnsEvidenceByEndpointUrl: new Map([['https://models.example/v1', ['1.1.1.1']]]), lease,
    }));
    if (!authorization.ok) throw new Error('Expected provider authorization');
    const bindingRequest = { machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', selection,
      launchBinding: authorization.authorization.sessionBindingMetadata };
    const materialReads = () => vi.mocked(axios.get).mock.calls.filter(([url]) =>
      new URL(String(url)).pathname === '/v1/account/saved-secrets/resources/materials').length;
    const warmReads = materialReads();
    await expect(services.resolveBindingStatus(bindingRequest)).resolves.toEqual({ status: 'current' });
    expect(materialReads()).toBe(warmReads);
    const warmSnapshot = getActiveAccountSettingsSnapshot()!;
    for (const savedSecretCatalogState of [undefined, 'ready'] as const) {
      const before = materialReads();
      resetActiveAccountSettingsSnapshotForTests();
      setActiveAccountSettingsSnapshot({ ...warmSnapshot, savedSecretResources: [], savedSecretCatalogState });
      await expect(services.resolveBindingStatus(bindingRequest)).resolves.toEqual({ status: 'current' });
      expect(materialReads()).toBe(before + 1);
      const reads = vi.mocked(axios.get).mock.calls.filter(([url]) =>
        new URL(String(url)).pathname === '/v1/account/saved-secrets/resources/materials');
      expect(reads.at(-1)?.[1]).toMatchObject({ params: { resourceIds: [resourceId] } });
    }
    for (const unavailable of ['missing', 'forbidden'] as const) {
      materialAvailability = unavailable;
      resetActiveAccountSettingsSnapshotForTests();
      setActiveAccountSettingsSnapshot({ ...warmSnapshot, savedSecretResources: [], savedSecretCatalogState: undefined });
      await expect(services.resolveBindingStatus(bindingRequest)).resolves.toMatchObject({
        status: 'incompatible', error: { code: 'provider_secret_missing', savedSecretReason: 'reference_forbidden' },
      });
    }
    materialAvailability = 'ready';
    resetActiveAccountSettingsSnapshotForTests();
    setActiveAccountSettingsSnapshot(warmSnapshot);
    if (custody === 'ambient') {
      let releaseCatalog!: () => void;
      catalogReadGate = new Promise<void>(resolve => { releaseCatalog = resolve; });
      vi.useFakeTimers();
      const controller = new AbortController();
      const pending = services.resolveBindingStatus({ machineId: 'machine-a',
        agentTargetKey: 'agent:happier.agent.codex/codex', selection,
        launchBinding: authorization.authorization.sessionBindingMetadata }, { signal: controller.signal });
      try {
        let settled = false;
        void pending.then(() => { settled = true; }, () => { settled = true; });
        await vi.advanceTimersByTimeAsync(30_001);
        expect(settled).toBe(false);
        const cancelled = expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
        controller.abort();
        await cancelled;
        releaseCatalog();
      } finally {
        releaseCatalog(); catalogReadGate = undefined; await pending.catch(() => {}); vi.useRealTimers();
        // Drain the deliberately unabortable transport before exercising recovery.
        await refreshActiveProviderConnectionsCatalog({ credentials: { token, encryption: null } });
      }
    } else {
      await expect(services.resolveBindingStatus({ machineId: 'machine-a',
        agentTargetKey: 'agent:happier.agent.codex/codex', selection,
        launchBinding: authorization.authorization.sessionBindingMetadata })).resolves.toEqual({ status: 'current' });
    }
    await expect(services.resolveBindingStatus({
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', selection,
      launchBinding: {
        ...authorization.authorization.sessionBindingMetadata,
        bindingSecurityFingerprint: 'binding-security:v1:changed',
      },
    })).resolves.toEqual({
      status: 'changed',
      nextBindingSecurityFingerprint: authorization.authorization.bindingSecurityFingerprint,
    });

    const probeSelection = (modelId: string) => ({
      v: 1 as const,
      updatedAt: 1,
      ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId },
    });
    const authorizePreviouslyCurrentProbe = (modelId: string) => resolveProviderSpawnAuthorization(withSavedSecretMaterializer({
      selection: probeSelection(modelId),
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      accountSettings: accountSettings.settings, savedSecretResources: accountSettings.savedSecretResources,
      providerSettings: settings,
      registry,
      dnsEvidenceByEndpointUrl: new Map([['https://models.example/v1', ['1.1.1.1']]]),
      lease,
      runtimeModelDescriptor: { id: modelId, name: modelId },
    }));
    await runtimeStore.update(current => (ProviderRuntimeStateFileV1Schema.parse({
      ...current,
      catalogs: [currentCatalogRecord],
    })));
    const activeProbeAuthorization = authorizePreviouslyCurrentProbe('probe-current');
    const disappearedProbeAuthorization = authorizePreviouslyCurrentProbe('probe-disappeared');
    if (!activeProbeAuthorization.ok || !disappearedProbeAuthorization.ok) {
      throw new Error('Expected both probe models to represent valid prior launch bindings');
    }
    await expect(services.resolveBindingStatus({
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      selection: probeSelection('probe-current'),
      launchBinding: activeProbeAuthorization.authorization.sessionBindingMetadata,
    })).resolves.toEqual({ status: 'current' });
    await expect(services.resolveBindingStatus({
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      selection: probeSelection('probe-disappeared'),
      launchBinding: disappearedProbeAuthorization.authorization.sessionBindingMetadata,
    })).resolves.toMatchObject({
      status: 'incompatible',
      error: { code: 'provider_model_not_found', action: 'choose_model' },
    });

    await expect(services.projectModels({ refreshPolicy: 'current_only',
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      currentSelection: {
        agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'retired-model',
      },
    })).resolves.toMatchObject({
      status: 'success',
      currentSelectionRecovery: {
        kind: 'model_not_found',
        error: { code: 'provider_model_not_found', action: 'choose_model' },
      },
    });

    // A Provider that permits manual ids and an Agent that accepts freeform ids
    // make catalog membership NOT the authority over whether a model is real.
    // The exact selected model stays listed and must not be reported missing.
    const freeformDefinition = ProviderContributionV1Schema.parse({
      ...definition,
      catalog: {
        source: 'static+probe', manualModelPolicy: 'allowed',
        staticModels: [{ id: 'same-id', name: 'Provider Same', capabilities: { toolRoundTrips: 'supported' } }],
        probes: [{ endpointTemplateId: 'chat', path: '/models', parser: 'openai-models' }],
      },
    });
    registry.providersByContributionKey.set(contributionKey, { ...contribution, definition: freeformDefinition });
    agentDefinitionsById.set('codex', agentDefinition({ ...support, supportsFreeformModelIds: true }));
    const freeformSelection = {
      agentTargetKey: 'agent:happier.agent.codex/codex',
      providerConnectionId: connectionId,
      modelId: 'vendor/freeform-only',
    };
    const freeformProjection = await services.projectModels({ refreshPolicy: 'current_only',
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', currentSelection: freeformSelection,
    });
    expect(freeformProjection).toMatchObject({ status: 'success', currentSelectionRecovery: null });
    if (freeformProjection.status !== 'success') throw new Error('Expected model projection');
    expect(freeformProjection.groups.flatMap((group) => group.rows).map((row) => row.ref.modelId))
      .toContain('vendor/freeform-only');
    // The same selection under an Agent that refuses freeform ids stays missing.
    agentDefinitionsById.set('codex', agentDefinition(support));
    await expect(services.projectModels({ refreshPolicy: 'current_only',
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', currentSelection: freeformSelection,
    })).resolves.toMatchObject({
      status: 'success',
      currentSelectionRecovery: {
        kind: 'model_not_found',
        error: { code: 'provider_model_not_found', action: 'choose_model' },
      },
    });
    registry.providersByContributionKey.set(contributionKey, contribution);

    const probeOnlyDefinition = ProviderContributionV1Schema.parse({
      ...definition,
      catalog: {
        source: 'probe', manualModelPolicy: 'allowed',
        probes: [{ endpointTemplateId: 'chat', path: '/models', parser: 'openai-models' }],
      },
    });
    registry.providersByContributionKey.set(contributionKey, { ...contribution, definition: probeOnlyDefinition });
    publishProviderSettings(ProviderSettingsV1Schema.parse({
        ...settings,
        accountGrants: [],
      }), 2);
    await expect(services.projectModels({ refreshPolicy: 'current_only',
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', currentSelection: selection.ref,
    })).resolves.toMatchObject({
      status: 'success',
      groups: [{
        connectionId,
        authorization: {
          authorized: false,
          error: { code: 'provider_connection_disabled', action: 'enable_connection' },
        },
        rows: [{ ref: selection.ref }],
      }],
      currentSelectionRecovery: null,
    });
    registry.providersByContributionKey.set(contributionKey, contribution);
    publishProviderSettings(settings, 3);

    const sourceRequest = { machineId: 'machine-a', agentTargetKey: brokerApplication.agentTargetKey,
      providerConnection: { connectionId, expectedConnectionSecurityFingerprint: teamProviderSource.connectionSecurityFingerprint },
      application: brokerApplication, refreshPolicy: 'current_only' as const };
    const beforeRename = await services.projectModels(sourceRequest);
    if (beforeRename.status !== 'success' || !beforeRename.groups[0]?.sourceRevision) throw new Error('Expected source before rename');
    publishProviderSettings(ProviderSettingsV1Schema.parse({ ...settings,
      connections: settings.connections.map(connection => connection.id === connectionId
        ? { ...connection, revision: connection.revision + 1, displayName: 'Renamed source', displayNameMode: 'custom' }
        : connection),
    }), 4);
    const afterRename = await services.projectModels(sourceRequest);
    expect(afterRename).toMatchObject({ status: 'success', groups: [expect.objectContaining({
      connectionName: 'Renamed source', sourceRevision: beforeRename.groups[0].sourceRevision,
    })] });

    registry.providersByContributionKey.delete(contributionKey);
    await expect(services.projectModels({ refreshPolicy: 'current_only',
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', currentSelection: selection.ref,
    })).resolves.toMatchObject({
      status: 'success',
      currentSelectionRecovery: {
        kind: 'contribution_unavailable',
        error: { code: 'provider_contribution_unavailable', action: 'restore_plugin' },
      },
    });
    registry.providersByContributionKey.set(contributionKey, contribution);

    publishProviderSettings(ProviderSettingsV1Schema.parse({
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        connectionTombstones: [{
          v: 1, id: connectionId, contributionKey, lastDisplayName: 'Gateway', deletedAt: 3,
        }],
      }), 5);
    await expect(services.projectModels({ refreshPolicy: 'current_only',
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex', currentSelection: selection.ref,
    })).resolves.toMatchObject({
      status: 'success',
      currentSelectionRecovery: {
        kind: 'connection_deleted',
        error: { code: 'provider_connection_not_found', action: 'choose_connection' },
        displaySnapshot: { connectionName: 'Gateway' },
      },
    });
  });

  it('fails closed at the canonical feature decision before resolving provider authorization', async () => {
    const isEnabled = vi.fn(() => false);
    const services = createRuntimeProviderModelManagementServices({
      teamCredentialShareAdmission: plainShareAdmission(), machineId: 'machine-a',
      registry: { providersByContributionKey: new Map() },
      getAccountSettingsSnapshot: () => null,
      featureGate: { isEnabled },
      modelSettingsMutation: unexpectedModelSettingsMutation,
    });

    await expect(services.loadModel({
      connectionId: 'pc_local',
      machineId: 'machine-a',
      modelId: 'model-a',
    })).resolves.toEqual({ status: 'not_supported', reason: 'feature_disabled' });
    await expect(services.rpcHandler({
      action: 'load',
      connectionId: 'pc_local',
      machineId: 'machine-a',
      modelId: 'model-a',
    })).resolves.toEqual({ status: 'not_supported', reason: 'feature_disabled' });
    expect(isEnabled).toHaveBeenCalledWith('providers.localModelManagement');
  });

  it('answers a cold picker read with the catalog its own demand produced', async () => {
    const registry = { providersByContributionKey: new Map() };
    const base = ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [{
        v: 1,
        id: 'pc_cold',
        source: {
          kind: 'custom',
          template: {
            v: 1,
            name: 'Cold',
            endpointTemplates: [{
              id: 'catalog',
              protocol: 'openai-chat',
              baseUrl: 'https://cold.example/v1',
              capabilities: {
                streaming: 'unknown', toolRoundTrips: 'unknown',
                statefulResponses: 'unknown', reasoningControls: 'unknown',
              },
            }],
            catalog: {
              source: 'probe',
              manualModelPolicy: 'allowed',
              probes: [{ endpointTemplateId: 'catalog', path: '/models', parser: 'openai-models' }],
            },
          },
        },
        role: 'named',
        displayName: 'Cold',
        displayNameMode: 'custom',
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      }],
    });
    const resolvedCold = resolveProviderConnectionForMachine({
      connectionId: 'pc_cold',
      machineId: 'machine-a',
      providerSettings: base,
      registry,
      dnsEvidenceByEndpointUrl: new Map([['https://cold.example/v1', ['1.1.1.1']]]),
    });
    if (resolvedCold.status !== 'resolved') throw new Error('Expected custom Provider connection');
    const settings = ProviderSettingsV1Schema.parse({
      ...base,
      accountGrants: [{
        v: 1,
        connectionId: 'pc_cold',
        connectionSecurityFingerprint: resolvedCold.record.connectionSecurityFingerprint,
        confirmedAt: 1,
      }],
    });
    const support = {
      acceptsProtocols: ['openai-chat'],
      required: { streaming: true },
      credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
      authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] },
      materialization: 'engineConfig',
      applyPolicy: 'restart_session',
      supportsFreeformModelIds: false,
    } as const;
    const executable = {
      generation: 7,
      contributes: {
        providersByContributionKey: registry.providersByContributionKey,
        agentDefinitionsById: new Map([['codex', {
          id: 'codex',
          pluginId: 'happier.agent.codex',
          identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
          definition: { id: 'codex', kindVersion: 1, providerRequirements: support },
        }]]),
      },
      activateContributionsOnDemand: vi.fn(async () => []),
      agentRuntimesByAgentId: new Map([['codex', {
        pluginId: 'happier.agent.codex',
        pluginVersion: '1.0.0',
        agentId: 'codex',
        generation: 'fixture-generation',
        providerBinding: {
          v: 1,
          adapterVersion: 1,
          prepare: vi.fn(() => ({ v: 1, materialization: 'engineConfig' })),
          materialize: vi.fn(),
        },
        isCurrent: () => true,
        retirementSignal: new AbortController().signal,
        createRuntime: vi.fn(),
      }]]),
    } as unknown as ResolvedExecutablePluginRuntimeRegistry;
    const lease: PluginRuntimeRegistryLease = {
      registry: executable,
      source: 'active',
      durableRevision: -1,
      release: vi.fn(async () => undefined),
    };
    const state = createEmptyProviderRuntimeStateFileV1('machine-a');
    const runtimeStore = await runtimeStoreWithState(state);
    const transport = vi.fn(async () => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ data: [{ id: 'cold-model' }] }), 'utf8'),
    }));
    const services = createRuntimeProviderModelManagementServices({
      teamCredentialShareAdmission: plainShareAdmission(), machineId: 'machine-a',
      registry,
      runtimeStore,
      resolveAddresses: async () => ['1.1.1.1'],
      acquireRuntimeLease: async () => lease,
      client: createProviderProbeHttpClient({ resolveAddresses: async () => ['1.1.1.1'], transport }),
      getAccountSettingsSnapshot: (() => { const snapshot = providerSnapshot(settings); return () => snapshot; })(),
      featureGate: { isEnabled: () => true },
      modelSettingsMutation: async () => { throw new Error('A model list changes no settings'); },
    });

    // Pool fanout is observation-only: it must neither await nor schedule a
    // refresh on every candidate Machine when no observation exists yet.
    const currentOnly = await services.projectModels({
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      refreshPolicy: 'current_only',
    });
    expect(currentOnly.status).toBe('success');
    if (currentOnly.status !== 'success') throw new Error('Expected current-only projection');
    expect(currentOnly.groups).toEqual([]);
    expect(transport).not.toHaveBeenCalled();

    // The very first ordinary picker read is cold: nothing has ever probed this connection,
    // so a projection that returns before its own demand settles is a silently
    // empty list with nothing to follow it.
    const projection = await services.projectModels({
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
    });
    expect(projection.status).toBe('success');
    if (projection.status !== 'success') throw new Error('Expected model projection');
    expect(projection.groups.flatMap((group) => group.rows).map((row) => row.ref.modelId))
      .toEqual(['cold-model']);

    // A fresh observation is reusable without starting another probe. This is
    // also the default read used by an automatic chosen-hub launch.
    const probeCount = transport.mock.calls.length;
    const warmFresh = await services.projectModels({
      machineId: 'machine-a', agentTargetKey: 'agent:happier.agent.codex/codex',
    });
    expect(warmFresh).toMatchObject({ status: 'success', groups: [{ rows: [{
      ref: { modelId: 'cold-model' }, catalog: { stale: false },
    }] }] });
    expect(transport.mock.calls.length).toBe(probeCount);

    // The complement, and the reason the awaited read is safe at all: a connection
    // that already produced an observation is warm, so its refresh stays advisory.
    // Marking the retained snapshot stale makes the next read genuinely re-demand,
    // and the transport never answers — a projection that awaited warm connections
    // could not resolve, so a single dead endpoint would block every picker open.
    await runtimeStore.update(current => ({
      ...current,
      catalogs: current.catalogs.map((record) => (record.state.snapshot
        ? {
            ...record,
            state: {
              ...record.state,
              snapshot: {
                ...record.state.snapshot,
                stale: true,
                staleAt: record.state.snapshot.observedAt,
              },
            },
          }
        : record)),
    }));
    let releaseBlockedTransport!: () => void;
    const blockedTransport = new Promise<void>((resolve) => { releaseBlockedTransport = resolve; });
    transport.mockImplementation(async () => {
      await blockedTransport;
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ data: [{ id: 'cold-model' }] }), 'utf8'),
      };
    });
    const warm = await services.projectModels({
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
    });
    releaseBlockedTransport();
    expect(warm.status).toBe('success');
    if (warm.status !== 'success') throw new Error('Expected model projection');
    expect(warm.groups.flatMap((group) => group.rows).map((row) => row.ref.modelId))
      .toEqual(['cold-model']);
    // The warm read intentionally returned before its refresh. Observe that
    // actual catalog commit before replacing the store for the next scenario;
    // otherwise the released writer can repopulate the supposedly cold store.
    await vi.waitFor(async () => {
      const refreshed = await runtimeStore.read();
      expect(refreshed.catalogs[0]?.state.snapshot?.stale).toBe(false);
    });

    // A cold read whose own demand refresh FAILS must return the refresh's
    // typed failure instead of a success whose group is silently missing: the
    // UI cannot distinguish "no models" from "unreachable endpoint" otherwise.
    transport.mockImplementation(async () => ({
      status: 503,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from('{}', 'utf8'),
    }));
    await runtimeStore.update(current => (createEmptyProviderRuntimeStateFileV1('machine-a')));
    const failingCold = await services.projectModels({
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
    });
    expect(failingCold.status).toBe('success');
    if (failingCold.status !== 'success') throw new Error('Expected model projection');
    expect(failingCold.groups).toEqual([]);
    expect(failingCold.refreshFailures).toEqual([{
      connectionId: 'pc_cold',
      error: expect.objectContaining({ code: 'provider_endpoint_unavailable' }),
    }]);

    // Explicit Retry must enter the existing forced scheduler branch instead
    // of replaying the cached failure from the automatic picker demand.
    transport.mockImplementation(async () => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ data: [{ id: 'recovered-model' }] }), 'utf8'),
    }));
    const recovered = await services.projectModels({
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      forceRefresh: true,
    });
    expect(recovered.status).toBe('success');
    if (recovered.status !== 'success') throw new Error('Expected recovered model projection');
    expect(recovered.refreshFailures).toBeUndefined();
    expect(recovered.groups.flatMap((group) => group.rows).map((row) => row.ref.modelId))
      .toEqual(['recovered-model']);

    // Catalog success is authoritative model truth. A later health failure is
    // represented on row health and must not elevate the whole projection to a
    // catalog refresh failure.
    await runtimeStore.update(current => (createEmptyProviderRuntimeStateFileV1('machine-a')));
    transport
      .mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ data: [{ id: 'healthy-catalog-model' }] }), 'utf8'),
      })
      .mockResolvedValueOnce({
        status: 503,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from('{}', 'utf8'),
      });
    const catalogSucceeded = await services.projectModels({
      machineId: 'machine-a',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      forceRefresh: true,
    });
    expect(catalogSucceeded.status).toBe('success');
    if (catalogSucceeded.status !== 'success') throw new Error('Expected catalog projection');
    expect(catalogSucceeded.refreshFailures).toBeUndefined();
    expect(catalogSucceeded.groups.flatMap((group) => group.rows).map((row) => row.ref.modelId))
      .toEqual(['healthy-catalog-model']);

  });

  it('submits all picker source demand without a local scheduler ceiling', async () => {
    const connectionCount = 69;
    const registry = { providersByContributionKey: new Map() };
    const base = ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: Array.from({ length: connectionCount }, (_, index) => ({
        v: 1,
        id: `pc_demand_${index}`,
        source: {
          kind: 'custom',
          template: {
            v: 1,
            name: `Demand ${index}`,
            endpointTemplates: [
              {
                id: 'catalog',
                protocol: 'openai-chat',
                baseUrl: `https://catalog-${index}.example/v1`,
                capabilities: {
                  streaming: 'unknown',
                  toolRoundTrips: 'unknown',
                  statefulResponses: 'unknown',
                  reasoningControls: 'unknown',
                },
              },
              {
                id: 'responses',
                protocol: 'openai-responses',
                baseUrl: `https://responses-${index}.example/v1`,
                capabilities: {
                  streaming: 'unknown',
                  toolRoundTrips: 'unknown',
                  statefulResponses: 'unknown',
                  reasoningControls: 'unknown',
                },
              },
            ],
            catalog: {
              source: 'probe',
              manualModelPolicy: 'allowed',
              probes: [
                { endpointTemplateId: 'catalog', path: '/models', parser: 'openai-models' },
                { endpointTemplateId: 'responses', path: '/models', parser: 'openai-models' },
              ],
            },
          },
        },
        role: 'named',
        displayName: `Demand ${index}`,
        displayNameMode: 'custom',
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      })),
    });
    const dnsEvidenceByEndpointUrl = new Map<string, readonly string[]>(
      base.connections.flatMap((connection) => connection.source.kind === 'custom'
        ? connection.source.template.endpointTemplates.flatMap((endpoint) => endpoint.baseUrl === undefined
          ? [] : [[endpoint.baseUrl, ['1.1.1.1']] as const])
        : []),
    );
    const settings = ProviderSettingsV1Schema.parse({
      ...base,
      accountGrants: base.connections.map((connection) => {
        const resolved = resolveProviderConnectionForMachine({
          connectionId: connection.id,
          machineId: 'machine-a',
          providerSettings: base,
          registry,
          dnsEvidenceByEndpointUrl,
        });
        if (resolved.status !== 'resolved') throw new Error('Expected custom Provider connection');
        return {
          v: 1,
          connectionId: connection.id,
          connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
          confirmedAt: 1,
        };
      }),
    });
    const support = {
      acceptsProtocols: ['openai-chat'],
      required: { streaming: true },
      credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
      authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] },
      materialization: 'engineConfig',
      applyPolicy: 'restart_session',
      supportsFreeformModelIds: false,
    } as const;
    const executable = {
      generation: 7,
      contributes: {
        providersByContributionKey: registry.providersByContributionKey,
        agentDefinitionsById: new Map([['codex', {
          id: 'codex',
          pluginId: 'happier.agent.codex',
          identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
          definition: { id: 'codex', kindVersion: 1, providerRequirements: support },
        }]]),
      },
      activateContributionsOnDemand: vi.fn(async () => []),
      agentRuntimesByAgentId: new Map([['codex', {
        pluginId: 'happier.agent.codex',
        pluginVersion: '1.0.0',
        agentId: 'codex',
        generation: 'fixture-generation',
        providerBinding: {
          v: 1,
          adapterVersion: 1,
          prepare: vi.fn(() => ({ v: 1, materialization: 'engineConfig' })),
          materialize: vi.fn(),
        },
        isCurrent: () => true,
        retirementSignal: new AbortController().signal,
        createRuntime: vi.fn(),
      }]]),
    } as unknown as ResolvedExecutablePluginRuntimeRegistry;
    const lease: PluginRuntimeRegistryLease = {
      registry: executable,
      source: 'active',
      durableRevision: -1,
      release: vi.fn(async () => undefined),
    };
    const state = createEmptyProviderRuntimeStateFileV1('machine-a');
    const runtimeStore = await runtimeStoreWithState(state);
    const catalogHosts = new Set<string>();
    const releases: Array<() => void> = [];
    let releaseAll = false;
    const transport = vi.fn(async (request: ProviderProbeTransportRequest) => {
      if (request.hostname.startsWith('catalog-')) {
        catalogHosts.add(request.hostname);
        if (!releaseAll) {
          await new Promise<void>((resolve) => releases.push(resolve));
        }
      }
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ data: [{ id: 'model-a' }] }), 'utf8'),
      };
    });
    const resolveAddresses = vi.fn(async (_hostname: string) => ['1.1.1.1']);
    const services = createRuntimeProviderModelManagementServices({
      teamCredentialShareAdmission: plainShareAdmission(), machineId: 'machine-a',
      registry,
      runtimeStore,
      resolveAddresses,
      acquireRuntimeLease: async () => lease,
      client: createProviderProbeHttpClient({
        resolveAddresses: async () => ['1.1.1.1'],
        transport,
      }),
      getAccountSettingsSnapshot: (() => { const snapshot = providerSnapshot(settings); return () => snapshot; })(),
      featureGate: { isEnabled: () => true },
      modelSettingsMutation: unexpectedModelSettingsMutation,
    });

    try {
      // Every one of these connections is cold, so the read waits for the demand
      // it submitted rather than answering with an empty catalog.
      const projection = services.projectModels({
        machineId: 'machine-a',
        agentTargetKey: 'agent:happier.agent.codex/codex',
      });
      await vi.waitFor(
        () => expect(releases.length).toBe(connectionCount),
        { timeout: 5_000 },
      );
      await new Promise((resolve) => setTimeout(resolve, 0));

      releaseAll = true;
      for (const release of releases.splice(0)) release();

      await expect(projection).resolves.toMatchObject({ status: 'success', groups: expect.any(Array) });
      expect(lease.release).toHaveBeenCalledTimes(1);
      await vi.waitFor(
        () => expect(catalogHosts.size).toBe(connectionCount),
        { timeout: 5_000 },
      );
      // Tagged destination consent needs no admission DNS. Actual HTTP
      // requests still resolve their own destinations through the client.
      expect(resolveAddresses).not.toHaveBeenCalled();
    } finally {
      releaseAll = true;
      for (const release of releases.splice(0)) release();
    }
    // Proving the refused tail requires a fixture larger than the scheduler's
    // whole admission window, so this case is inherently the slowest in the
    // suite and needs more than the shared default budget.
  }, 240_000);

  it('owns one shared probe/catalog runtime when the caller does not provide one', () => {
    const services = createRuntimeProviderModelManagementServices({
      teamCredentialShareAdmission: plainShareAdmission(), machineId: 'machine-a',
      registry: { providersByContributionKey: new Map() },
      getAccountSettingsSnapshot: () => null,
      featureGate: { isEnabled: () => false },
      modelSettingsMutation: unexpectedModelSettingsMutation,
    });

    expect(services).toMatchObject({
      probe: expect.any(Function),
      models: expect.any(Function),
      loadModel: expect.any(Function),
      cancelModelLoad: expect.any(Function),
      rpcHandler: expect.any(Function),
      runtimeStore: expect.objectContaining({ read: expect.any(Function) }),
    });
  });

  it('returns the exact runtime-state owner supplied to the one shared probe composition', async () => {
    const state = createEmptyProviderRuntimeStateFileV1('machine-a');
    const runtimeStore = await runtimeStoreWithState(state);
    const services = createRuntimeProviderModelManagementServices({
      teamCredentialShareAdmission: plainShareAdmission(), machineId: 'machine-a',
      registry: { providersByContributionKey: new Map() },
      getAccountSettingsSnapshot: () => null,
      featureGate: { isEnabled: () => false },
      runtimeStore,
      modelSettingsMutation: unexpectedModelSettingsMutation,
    });

    expect(services.runtimeStore).toBe(runtimeStore);
  });

  it('classifies a stale model-settings connection revision without claiming authorization drift', async () => {
    const settings = ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [{
        v: 1,
        id: 'pc_gateway',
        source: { kind: 'contribution', contributionKey: 'acme.gateway/main' },
        role: 'default',
        displayName: 'Gateway',
        displayNameMode: 'automatic',
        revision: 2,
        createdAt: 1,
        updatedAt: 2,
      }],
    });
    const services = createRuntimeProviderModelManagementServices({
      teamCredentialShareAdmission: plainShareAdmission(), machineId: 'machine-a',
      registry: { providersByContributionKey: new Map() },
      getAccountSettingsSnapshot: (() => { const snapshot = providerSnapshot(settings); return () => snapshot; })(),
      featureGate: { isEnabled: () => true },
      modelSettingsMutation: unexpectedModelSettingsMutation,
    });

    await expect(services.mutateModelSettings({
      action: 'manualAdd',
      machineId: 'machine-a',
      connectionId: ProviderConnectionIdSchema.parse('pc_gateway'),
      expectedConnectionRevision: 1,
      models: [{ id: 'vendor/model' }],
    })).resolves.toMatchObject({
      status: 'error',
      error: { code: 'provider_connection_changed', retryable: true, action: 'review_connection' },
    });
  });

  it('preserves the row CAS winner and revalidates a manual-model retry through the real connection service', async () => {
    const connectionId = ProviderConnectionIdSchema.parse('pc_gateway');
    const settings = ProviderSettingsV1Schema.parse({
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [{
        v: 1,
        id: 'pc_gateway',
        source: {
          kind: 'custom',
          template: {
            v: 1,
            name: 'Gateway',
            endpointTemplates: [{
              id: 'chat',
              protocol: 'openai-chat',
              baseUrl: 'https://models.example/v1',
              capabilities: {
                streaming: 'unknown',
                toolRoundTrips: 'unknown',
                statefulResponses: 'unknown',
                reasoningControls: 'unknown',
              },
            }],
            catalog: { source: 'manual', manualModelPolicy: 'allowed' },
          },
        },
        role: 'named',
        displayName: 'Gateway',
        displayNameMode: 'custom',
        revision: 2,
        createdAt: 1,
        updatedAt: 2,
      }],
    });
    const credentials = { token: 'provider-model-row-cas', encryption: null };
    const scopeKey = resolveAccountSettingsScopeKeyForToken(credentials.token);
    let preferences = { memoryUseInNewSessions: false, concurrentWinner: 0 };
    let settingsVersion = 4;
    let catalog = splitProviderSettingsV1(settings).catalog;
    let revision = 7;
    let conflictPending = true;
    setActiveAccountSettingsSnapshot({ ...providerSnapshot(settings), scopeKey, source: 'network',
      settings: AccountSettingsSchema.parse(preferences), rawSettings: preferences, settingsVersion,
      providerConnectionsCatalog: { status: 'ready', revision, catalog } });
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
        status: 'present', revision, content: { t: 'plain', v: catalog } } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: settingsVersion, content: { t: 'plain', v: preferences } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      const history = emptyAccountSettingsHistoryCaptureResponse(path);
      if (history) return history;
      throw new Error('Unexpected Provider model CAS boundary: ' + path);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const path = new URL(String(url)).pathname;
      if (path !== '/v1/account/entity-rows/provider-connections') throw new Error('Unexpected Provider mutation: ' + path);
      const mutation = ProviderConnectionsRowMutationV1Schema.parse(body);
      if (conflictPending) {
        conflictPending = false;
        catalog = { ...catalog, manualModelsByConnectionId: { [connectionId]: [{ id: 'concurrent-model', addedAt: 99 }] } };
        revision += 1;
        preferences = { memoryUseInNewSessions: true, concurrentWinner: 1 };
        settingsVersion += 1;
        const current = getActiveAccountSettingsSnapshot();
        if (!current) throw new Error('Expected admitted Provider Account');
        setActiveAccountSettingsSnapshot({ ...current, settings: AccountSettingsSchema.parse(preferences),
          rawSettings: preferences, settingsVersion });
        return { status: 200, data: { status: 'conflict', revision } };
      }
      if (mutation.expectedRevision !== revision) return { status: 200, data: { status: 'conflict', revision } };
      if (mutation.content?.t !== 'plain') throw new Error('Expected keyless Provider catalog');
      catalog = mutation.content.v;
      revision += 1;
      return { status: 200, data: { status: 'updated', revision, cursor: revision } };
    });
    const featureGate = { isEnabled: () => true };
    const registry = { providersByContributionKey: new Map() };
    const runtimeStore = await runtimeStoreWithState();
    const runtime = createRuntimeProviderServices({ machineId: 'machine-a', registry, runtimeStore, featureGate,
      resolveAddresses: async () => ['1.1.1.1'] });
    const connectionServices = createRuntimeProviderConnectionServices({ machineId: 'machine-a', credentials,
      happyHomeDir: join(tmpdir(), 'provider-model-row-cas'), featureGate,
      runtimeSummary: runtime.summary, resolveRegistry: async () => registry,
      resolveAddresses: async () => ['1.1.1.1'], now: () => 100 });
    const services = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: 'machine-a', registry, runtimeStore,
      getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot, featureGate,
      modelSettingsMutation: intent => connectionServices.service.mutateModelSettings(intent) });
    const intent = { action: 'manualAdd' as const, machineId: 'machine-a', connectionId,
      expectedConnectionRevision: 2, models: [{ id: 'vendor/model' }] };
    await expect(services.mutateModelSettings(intent)).resolves.toMatchObject({
      status: 'error', error: { code: 'provider_connection_changed' } });
    expect(catalog.manualModelsByConnectionId[connectionId]).toEqual([{ id: 'concurrent-model', addedAt: 99 }]);
    await expect(services.mutateModelSettings(intent)).resolves.toEqual({ status: 'success', action: 'manualAdd' });
    expect(catalog.manualModelsByConnectionId[connectionId]).toMatchObject([
      { id: 'concurrent-model', addedAt: 99 }, { id: 'vendor/model', addedAt: 100 }]);
    expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(5);
    expect(getActiveAccountSettingsSnapshot()?.settings.memoryUseInNewSessions).toBe(true);
    expect(getActiveAccountSettingsSnapshot()?.rawSettings?.concurrentWinner).toBe(1);
  });
});

import { access } from 'node:fs/promises';
import axios from 'axios';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountSettingsSchema, DEFAULT_PROVIDER_SETTINGS_V1, ProviderConnectionIdSchema, ProviderSettingsV1Schema, formatSharedSavedSecretRefV1, sealEncryptedDataKeyEnvelopeV1, sealSavedSecretResourceStoredContentV1, splitProviderSettingsV1 } from '@happier-dev/protocol';

import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { resolveProviderContributionRegistryView } from '@/providers/registry/contributions';
import { DaemonProviderBindingStatusRequestV1Schema, DaemonProviderModelProjectionRequestV1Schema, DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { projectSelectedProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { ProviderConnectionSecurityFingerprintV1Schema } from '@happier-dev/protocol/providers/fingerprints';
import { createProviderOperationLifetime } from '@/providers/operationLifetime';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import { createProviderAccountOperationScope, createRuntimeProviderModelManagementServices } from './runtimeServices';
import { createAccountConnectionModelProjectionRequest } from '@/providers/broker/applicationProjection';
import { createRuntimeProviderSpawnAuthorizationAttempt } from '@/providers/spawn/authorize';
import { resolveProviderRuntimeCatalogSelectionObservation } from '@/providers/spawn/runtimeCatalog';
import { createAccountScopedProviderModelProjectionReader } from './remoteProjection';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { createSavedSecretMaterializerFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createMachineSharedProviderGatewayResolver } from '@/daemon/machine/bootstrapMachineSyncRuntime';
import { createRuntimeProviderServices } from '@/providers/probe/runtimeServices';
import { createRuntimeProviderConnectionServices } from '@/providers/connections/runtimeServices';
import { createProviderManagedCatalogRuntimePort } from '@/providers/probe/managedRuntime';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { logger } from '@/ui/logger';
import { createCliProviderActionExecuteV1 } from '@/session/actions/cliActionDeps/createCliProviderActionDeps';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import * as persistence from '@/persistence';
import { createManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createProviderProbeHttpClient } from '@/providers/probe/client';
import type { PinnedHttpStreamTransport } from '@/network/pinnedHttp';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { applyProviderCatalogRefreshV1 } from '@happier-dev/protocol/providers/catalog/merge';

afterEach(() => { resetActiveAccountSettingsSnapshotForTests(); vi.restoreAllMocks(); });

const guestProviderAdapters = [
  { agentId: 'claude', protocol: 'anthropic', credentialEnv: 'ANTHROPIC_AUTH_TOKEN' },
  { agentId: 'codex', protocol: 'openai-responses', credentialEnv: 'HAPPIER_CODEX_PROVIDER_API_KEY' },
] as const;
const guestProviderCases = guestProviderAdapters.flatMap(adapter =>
  (['plain', 'e2ee'] as const).map(mode => ({ ...adapter, mode })));

async function runGuestProviderCase({ agentId, protocol, credentialEnv, mode }: (typeof guestProviderCases)[number],
    flow: 'batch' | 'picker-and-launch') {
  const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [`happier.agent.${agentId}`, 'happier.provider.openrouter'] } });
  try {
    const machineId = 'worker';
    const registry = resolveProviderContributionRegistryView(fixture.registry.contributes, fixture.registry.generation, fixture.registry.readPluginOccurrenceId);
    const agentTargetKey = `backend:${agentId}`;
    const contributionKey = 'happier.provider.openrouter/openrouter';
    const openRouter = registry.providersByContributionKey.get(contributionKey)?.definition;
    if (!openRouter) throw new Error('Expected bundled OpenRouter declaration');
    const dnsEvidenceByEndpointUrl = new Map(openRouter.endpointTemplates.map(endpoint => [endpoint.baseUrl!, ['1.1.1.1']]));
    const ref = formatSharedSavedSecretRefV1('guest-provider-key');
    const base = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [{ v: 1, id: 'external-a', role: 'named',
      displayName: 'Guest OpenRouter', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1,
      source: { kind: 'contribution', contributionKey } }],
      modelPickerVisibilityByConnectionId: { 'external-a': true },
      secretBindingsByConnectionId: { 'external-a': { account: { apiKey: ref } } } });
    const resolved = resolveProviderConnectionForMachine({ connectionId: 'external-a', machineId,
      providerSettings: base, registry, dnsEvidenceByEndpointUrl });
    if (resolved.status !== 'resolved') throw new Error('Expected external source');
    const settings = ProviderSettingsV1Schema.parse({ ...base, machineGrants: [{ v: 1, connectionId: 'external-a', machineId,
      endpointSetFingerprint: resolved.record.endpointSetFingerprint,
      connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1 }] });
    const material = (ownerAccountId: string, value: string) => ({
      resourceId: 'guest-provider-key', ownerAccountId, displayName: 'Probe key', kind: 'apiKey' as const,
      encryptionMode: 'plain' as const, revision: 1, materialStatus: 'ready' as const,
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'guest-provider-key', mode: 'plain',
        content: { v: 1, kind: 'apiKey', name: 'Probe key', value } }),
    });
    const requesterMaterial = material('requester-a', 'a-private-probe');
    const machineKey = new Uint8Array(32).fill(7);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const resourceDataKey = new Uint8Array(32).fill(11);
    const requesterStoredContent = mode === 'plain' ? requesterMaterial.storedContent : sealSavedSecretResourceStoredContentV1({
      resourceId: requesterMaterial.resourceId, mode: 'e2ee', resourceDataKey,
      randomBytes: length => new Uint8Array(length).fill(12),
      content: { v: 1, kind: 'apiKey', name: 'Probe key', value: 'a-private-probe' },
    });
    const recipientEnvelope = mode === 'plain' ? null : {
      encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'saved-secret', suite: 'legacy', dataKey: resourceDataKey,
        recipientPublicKey: publicKey, randomBytes: length => new Uint8Array(length).fill(13) })).toString('base64'),
      recipientContentPublicKeyFingerprint: 'requester-content-fingerprint',
    };
    let snapshot = { source: 'network' as const, settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken('run-account'),
      providerConnectionsCatalog: { status: 'ready' as const, revision: 1, catalog: splitProviderSettingsV1(settings).catalog } };
    const ambient = { ...snapshot, scopeKey: resolveAccountSettingsScopeKeyForToken('worker-b'),
      savedSecretCatalogState: 'ready' as const, savedSecretResources: [material('worker-b', 'b-private-probe')] };
    setActiveAccountSettingsSnapshot(ambient);
    const ambientCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token: 'worker-b', encryption: null });
    const materials = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      expect(new URL(String(url)).pathname).toBe('/v1/account/saved-secrets/resources/materials');
      expect(config?.params).toEqual({ resourceIds: ['guest-provider-key'] });
      const requester = config?.headers?.Authorization;
      expect(['Bearer run-account', 'Bearer unrelated-account']).toContain(requester);
      return { status: 200, data: { resources: requester === 'Bearer run-account' ? [{
        resourceId: requesterMaterial.resourceId, encryptionMode: mode, recipientEnvelope,
        storedContent: requesterStoredContent,
        entry: { ref, name: 'Probe key', source: 'shared_resource', relationship: 'owner', kind: 'apiKey',
          ownerAccountId: 'requester-a', revision: keyRevision, materialStatus: 'ready',
          capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
      }] : [] } };
    });
    let ambientReads = 0;
    let catalogReads = 0;
    let keyRevision = 1;
    const transport = vi.fn(async (request: import('@/providers/probe/client').ProviderProbeTransportRequest) => {
      expect(request.headers.authorization).toBe('Bearer a-private-probe');
      const path = new URL(request.url).pathname;
      if (path === '/api/v1/presets') {
        return { status: 200, headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify({ data: [], total_count: 0 })) };
      }
      expect(path).toBe('/api/v1/models/user');
      catalogReads++;
      return { status: 200, headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ data: [{ id: `refreshed-${catalogReads}` }] })) };
    });
    const services = createRuntimeProviderModelManagementServices({ machineId, happyHomeDir: fixture.happyHomeDir,
      featureGate: { isEnabled: () => true }, registry, getAccountSettingsSnapshot: () => { ambientReads++; return ambient; },
      acquireRuntimeLease: async () => {
        const lease = fixture.controller.tryAcquireRuntimeRegistry();
        if (!lease) throw new Error('Expected live fixture registry');
        return lease;
      }, resolveAddresses: async () => ['1.1.1.1'],
      client: createProviderProbeHttpClient({ resolveAddresses: async () => ['1.1.1.1'], transport }),
      modelSettingsMutation: async (): Promise<never> => { throw new Error('Unexpected mutation'); } });
    const encryption = mode === 'plain' ? null : { type: 'dataKey' as const, machineKey, publicKey };
    const createContext = (token = 'run-account') => {
      const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({ credentials: { token,
        encryption },
        snapshot: { ...snapshot, scopeKey: resolveAccountSettingsScopeKeyForToken(token) },
        serverHttpBaseUrl: 'https://requester-projection.invalid', isCurrent: async () => true,
        machineAdmission: { actorAccountId: token, custodianAccountId: 'worker-b', role: 'use' } });
      return { getAccountSettingsSnapshot: savedSecretOperationContext.readSnapshot, savedSecretOperationContext,
        resolveManagedPurposeBindingIntent: async (): Promise<never> => { throw new Error('Unexpected purpose'); },
        signal: new AbortController().signal, isCurrent: () => true };
    };
    const request = { machineId, agentTargetKey, sourceConnectionId: ProviderConnectionIdSchema.parse('external-a'), mode: 'picker' as const };
    if (flow === 'batch') {
      const openBatchHttp = vi.fn<PinnedHttpStreamTransport>(async ({ method, url }) => {
        const path = new URL(url).pathname;
        const cancelling = path.endsWith('/cancel');
        const unreadable = path.includes('batch-unreadable');
        if (unreadable && method === 'GET') throw new Error('Vendor status unavailable');
        const refusalStatus = unreadable ? 403 : 409;
        const completed = method === 'GET';
        let body: Uint8Array | null = Buffer.from(JSON.stringify(cancelling
          ? { error: { code: refusalStatus, message: 'Cancellation was refused' } }
          : { id: 'batch-fixture', status: completed ? 'completed' : 'validating', model: 'openai/gpt-oss-20b',
            endpoint: '/v1/responses', request_counts: { total: 1, completed: completed ? 1 : 0, failed: 0 } }));
        return { status: cancelling ? refusalStatus : completed ? 200 : 202, headers: {}, contentLength: null, cancel() {}, async read() {
          const current = body;
          body = null;
          return current;
        } };
      });
      const batchService = createRuntimeProviderServices({ machineId, featureGate: { isEnabled: () => true }, openBatchHttp,
        resolveAddresses: async () => ['1.1.1.1'], getAccountSettingsSnapshot: () => { throw new Error('Ambient settings read'); },
        acquireRuntimeLease: async () => {
          const lease = fixture.controller.tryAcquireRuntimeRegistry();
          if (!lease) throw new Error('Missing fixture registry');
          return lease;
        } });
      const batchRequest = { machineId, connectionId: request.sourceConnectionId, batch: { operation: 'submit' as const,
        endpoint: '/v1/responses', model: 'openai/gpt-oss-20b', requests: [{ customId: 'one', body: { input: 'OK' } }] } };
      const submit = (token?: string) => {
        const context = createContext(token);
        return batchService.batchForAccount(batchRequest, createProviderAccountOperationScope(context), context.signal);
      };
      const before = materials.mock.calls.length;
      const submitted = await submit();
      const sent = openBatchHttp.mock.calls[0]?.[0];
      expect(sent && { url: sent.url, method: sent.method, addresses: sent.validatedAddresses,
        requesterCredential: sent.headers?.authorization === 'Bearer a-private-probe' }).toMatchObject({
        url: 'https://openrouter.ai/api/v1/batches', method: 'POST', addresses: ['1.1.1.1'], requesterCredential: true,
      });
      const diagnosis = submitted.status === 'error'
        ? `${submitted.error.code} (Saved Secret reads: ${materials.mock.calls.length - before}, vendor requests: ${openBatchHttp.mock.calls.length})`
        : submitted.status;
      expect(submitted, diagnosis).toMatchObject({ status: 'success', batch: { id: 'batch-fixture', state: 'validating' } });
      expect(materials.mock.calls.length - before).toBe(1);
      await expect(submit('unrelated-account')).resolves.toMatchObject({ status: 'error',
        error: { code: 'provider_secret_missing', savedSecretReason: 'reference_forbidden' } });
      expect(openBatchHttp).toHaveBeenCalledTimes(1);
      expect(ambientCredentials).not.toHaveBeenCalled();
      const cancel = (batchId: string) => {
        const context = createContext();
        return batchService.batchForAccount({ ...batchRequest, batch: { operation: 'cancel', batchId } },
          createProviderAccountOperationScope(context), context.signal);
      };
      const beforeCancellation = materials.mock.calls.length;
      const cancellation = await cancel('batch-fixture');
      expect(cancellation).toMatchObject({ status: 'vendor_refused', httpStatus: 409,
        error: { code: 409, message: 'Cancellation was refused' },
        refreshedBatch: { id: 'batch-fixture', state: 'completed', requestCounts: { completed: 1 } },
      });
      expect(materials.mock.calls.length - beforeCancellation).toBe(1);
      expect(openBatchHttp.mock.calls.slice(1).map(([{ method, url, headers }]) => ({
        method, path: new URL(url).pathname, requesterCredential: headers?.authorization === 'Bearer a-private-probe',
      }))).toEqual([
        { method: 'POST', path: '/api/v1/batches/batch-fixture/cancel', requesterCredential: true },
        { method: 'GET', path: '/api/v1/batches/batch-fixture', requesterCredential: true },
      ]);
      await expect(cancel('batch-unreadable')).resolves.toEqual({ status: 'vendor_refused', httpStatus: 403,
        error: { code: 403, message: 'Cancellation was refused' },
      });
      return;
    }
    const probe = await services.probeForAccount({ connectionId: request.sourceConnectionId, machineId: request.machineId }, createContext());
    expect(probe).toMatchObject({ status: 'success' });
    const materialsBeforePicker = materials.mock.calls.length;
    await expect(services.projectModelsForAccount({ ...request, sourceCatalog: true, providerConnection: {
      connectionId: request.sourceConnectionId,
      expectedConnectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse('connection-security:v2:stale'),
    } }, createContext())).resolves.toMatchObject({ status: 'error', error: { code: 'provider_connection_changed' } });
    expect(materials.mock.calls.length).toBe(materialsBeforePicker);
    const picker = await services.projectModelsForAccount(request, createContext());
    expect(picker, JSON.stringify(picker)).toMatchObject({ status: 'success', groups: [{ rows: [{ descriptor: { id: 'refreshed-1' } }] }] });
    expect(materials.mock.calls.length - materialsBeforePicker).toBe(1);
    expect(catalogReads).toBe(1);
    const foreignPicker = await services.projectModelsForAccount(request, createContext('unrelated-account'));
    expect(foreignPicker).toMatchObject({ status: 'success', groups: [],
      refreshFailures: [{ error: { code: 'provider_secret_missing', savedSecretReason: 'reference_forbidden' } }] });
    let context = createContext();
    for (const version of [2, 3]) {
      const refreshed = await services.projectModelsForAccount({ ...request, forceRefresh: true }, context);
      expect(catalogReads, JSON.stringify(refreshed)).toBe(version);
      expect(refreshed, JSON.stringify(refreshed)).toMatchObject({ status: 'success', groups: [{ rows:
        expect.arrayContaining([expect.objectContaining({ descriptor: expect.objectContaining({ id: `refreshed-${version}` }) })]) }] });
    }
    const rpc = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(input =>
      services.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse(input.request), input.signal, {
        machineAdmission: { actorAccountId: 'requester-a', custodianAccountId: 'worker-b', machineId,
          installationId: 'worker-installation', role: 'use', encryptionMode: 'plain' },
      }));
    const requesterReadScope = {
      serverUrl: 'https://requester-projection.invalid',
      readCredentials: async () => ({ token: 'run-account', encryption }),
      readAccountSettingsSnapshot: async () => snapshot,
      isCurrent: () => true,
    };
    const selection = { v: 1 as const, updatedAt: 1, ref: { agentTargetKey,
      providerConnectionId: request.sourceConnectionId, modelId: 'refreshed-3' } };
    const readLaunchObservation = (readModelProjection: ReturnType<typeof createAccountScopedProviderModelProjectionReader>) =>
      resolveProviderRuntimeCatalogSelectionObservation({
        selection,
        machineId, accountSettings: snapshot.settings, providerSettings: settings, registry,
        savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(snapshot),
        dnsEvidenceByEndpointUrl, signal: context.signal, readModelProjection,
      });
    // The bare Machine RPC still cannot use the custodian's private catalog.
    await expect(readLaunchObservation(createAccountScopedProviderModelProjectionReader(requesterReadScope)))
      .rejects.toMatchObject({ code: 'provider_authorization_changed' });
    rpc.mockClear();
    const admittedRequesterRead = { ...requesterReadScope,
      localAdmittedProjection: { machineId, read: (projection: Parameters<typeof services.projectModelsForAccount>[0], signal: AbortSignal) =>
        services.projectModelsForAccount(projection, { ...context, signal }) },
    };
    const readModelProjection = createAccountScopedProviderModelProjectionReader(admittedRequesterRead);
    const observation = await readLaunchObservation(readModelProjection).catch((error: unknown) => {
      throw new Error(`Requester launch catalog failed: ${JSON.stringify(error)}`, { cause: error });
    });
    expect(observation).toMatchObject({ model: { id: 'refreshed-3' } });
    const authorizeLaunch = (requester: ReturnType<typeof createContext>) => createRuntimeProviderSpawnAuthorizationAttempt({
      selection, machineId, agentId, agentTargetKey,
      lease: fixture.lease, getAccountSettingsSnapshot: requester.getAccountSettingsSnapshot,
      savedSecretOperationContext: requester.savedSecretOperationContext,
      readModelProjection: createAccountScopedProviderModelProjectionReader({
        ...requesterReadScope,
        localAdmittedProjection: { machineId, read: (projection, signal, admittedPrimaryCredential) =>
          services.projectModelsForAccount(projection, { ...requester, signal, admittedPrimaryCredential }) },
      }),
      resolveAddresses: async () => ['1.1.1.1'], materializationBaseDir: fixture.happyHomeDir,
    });
    const outsideLaunch = await authorizeLaunch(createContext('unrelated-account'));
    expect(outsideLaunch).toMatchObject({
      ok: false, error: { code: 'provider_secret_missing', savedSecretReason: 'reference_forbidden' },
    });
    const materialsBeforeLaunch = materials.mock.calls.length;
    const launch = await authorizeLaunch(context);
    expect(launch).toMatchObject({ ok: true, attempt: { authorization: { binding: { endpoint: { protocol } } } } });
    if (!launch.ok || !('materializeAfterHooks' in launch.attempt)) throw new Error('Expected external launch binding');
    try {
      const materialized = await launch.attempt.materializeAfterHooks();
      expect(materialized, JSON.stringify(materialized.ok ? null : materialized.error)).toMatchObject({
        ok: true, sessionBindingMetadata: { connectionId: request.sourceConnectionId, model: { id: 'refreshed-3' } },
      });
      if (!materialized.ok) throw new Error('Expected requester binding metadata');
      const credential = materialized.materialization.providerEnvironmentOverlay.find(entry => entry.name === credentialEnv);
      expect(credential?.value === 'a-private-probe').toBe(true);
      expect(materials.mock.calls.length - materialsBeforeLaunch).toBe(1);
      expect(materialized.materialization.providerEnvironmentOverlay.some(entry => entry.value?.includes('b-private-probe'))).toBe(false);
      const bindingStatus = await services.resolveBindingStatusForAccount(DaemonProviderBindingStatusRequestV1Schema.parse({
        machineId, agentTargetKey, selection, launchBinding: materialized.sessionBindingMetadata,
      }), { ...context, accountReadScope: requesterReadScope });
      expect(bindingStatus, JSON.stringify(bindingStatus)).toMatchObject({ status: 'current' });
    } finally { launch.attempt.cleanupOnFailure(); }
    // No model list was read with the renewed key yet; the saved choice still starts.
    keyRevision = 2;
    context = createContext();
    await expect(readLaunchObservation(createAccountScopedProviderModelProjectionReader({ ...requesterReadScope,
      localAdmittedProjection: { machineId, read: (projection, signal) =>
        services.projectModelsForAccount(projection, { ...context, signal }) },
    }))).resolves.toMatchObject({ model: null, catalogObserved: false });
    const renewed = await authorizeLaunch(context);
    expect(renewed, JSON.stringify(renewed.ok ? null : renewed.error)).toMatchObject({ ok: true });
    if (renewed.ok) renewed.attempt.cleanupOnFailure();
    expect(rpc).not.toHaveBeenCalled();
    expect(catalogReads).toBe(3);
    expect(ambientReads).toBe(0);
    expect(ambientCredentials).not.toHaveBeenCalled();
  } finally { await fixture.dispose(); }
}

it.each(guestProviderCases)('uses the requester’s $mode Saved Secret for the OpenRouter picker and $agentId launch on a shared Machine',
  fixture => runGuestProviderCase(fixture, 'picker-and-launch'));

it.each(guestProviderCases.filter(fixture => fixture.agentId === 'codex'))(
  'uses the requester’s $mode Saved Secret for OpenRouter Batch and refuses a different requester',
  fixture => runGuestProviderCase(fixture, 'batch'));

it('explicit requester Refresh probes A managed source on B without B Account reads or implicit Start', async () => {
  let ambientPurposeReads = 0;
  const fixture = await createManagedRunLaunchFixture({ physicalGateway: true, probeCatalog: true,
    catalogModels: [{ id: 'refreshed-a' }], resolveAccountTarget: async () => {
      ambientPurposeReads++; throw new Error('B purpose read');
    } });
  try {
    const gateway = fixture.gateway!;
    const ambient = { ...fixture.snapshot, scopeKey: resolveAccountSettingsScopeKeyForToken('worker-b'),
      providerConnectionsCatalog: { status: 'ready' as const, revision: 1,
        catalog: splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog } };
    setActiveAccountSettingsSnapshot(ambient);
    // The managed fixture already used this spy during registry setup.
    const ambientCredentials = vi.spyOn(persistence, 'readStoredCredentials')
      .mockClear().mockResolvedValue({ token: 'worker-b', encryption: null });
    let ambientReads = 0;
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected requester mutation'); };
    const requesterCredentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const requesterPurposes = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
      selectTarget: unexpected, projectTargetAccounts: unexpected,
      assertTargetAccountMaterializable: unexpected, resolveTarget: async (target, signal) => {
        signal.throwIfAborted();
        return target.kind === 'account' ? { account: target.account, displayName: 'A upstream' } : null;
      },
      resolveCredentialRevision: async () => requesterCredentialRevision,
      materializeAccount: async ({ account, credentialRevisionBasis, signal }) => {
        signal.throwIfAborted();
        expect(account).toEqual({ service: { pluginId: 'acme.shared-registry', localId: 'accounts' }, accountId: 'upstream-account' });
        credentialRevisionBasis?.captureCredentialRevision(requesterCredentialRevision);
        return { kind: 'httpHeaders', headers: { authorization: 'Bearer requester-fixture-upstream' } };
      },
    });
    const requesterAuthority = createManagedProviderOperationAuthority({ materializationBaseDir: join(gateway.directory, 'requester-auth'),
      purposeBindingOwner: requesterPurposes, requestAuthRegistry: gateway.requestAuthRegistry,
      resolveRequestAuthHttpPort: () => 43123, createRedactionLease: () => ({ add() {}, close() {} }) });
    const services = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId,
      happyHomeDir: fixture.happyHomeDir, featureGate: { isEnabled: () => true }, registry: fixture.contributes,
      getAccountSettingsSnapshot: () => { ambientReads++; return ambient; },
      managedCatalogRuntime: createProviderManagedCatalogRuntimePort({ acquireRegistryLease: async () => {
        const lease = gateway.controller.tryAcquireRuntimeRegistry();
        if (!lease) throw new Error('Expected real managed registry');
        return lease;
      } }),
      resolveManagedPurposeBindingIntent: async () => { ambientPurposeReads++; throw new Error('B purpose read'); },
      acquireRuntimeLease: async () => {
        const lease = gateway.controller.tryAcquireRuntimeRegistry();
        if (!lease) throw new Error('Expected real registry');
        return lease;
      }, modelSettingsMutation: async (): Promise<never> => { throw new Error('Unexpected mutation'); } });
    let current = true;
    let retireAtCredentialRead = false;
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.fixture`, encryption: null };
    const context = { getAccountSettingsSnapshot: () => fixture.snapshot,
      resolveManagedPurposeBindingIntent: requesterPurposes.resolveBindingIntent,
      managedRuntimeAccount: { readCredentials: async () => {
        if (retireAtCredentialRead) current = false;
        return credentials;
      }, operationAuthority: requesterAuthority,
        connectedAccountsOwner: requesterPurposes,
        resolveSharedGateway: createMachineSharedProviderGatewayResolver({ machineId: fixture.machineId,
          readAccountId: () => 'account', readOrigin: async () => ({ serverIdentityId: 'home', machineId: fixture.machineId }) }) },
      signal: new AbortController().signal, isCurrent: () => current };
    const request = { machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey,
      mode: 'management' as const, sourceConnectionId: ProviderConnectionIdSchema.parse('run-gateway') };
    const missingPurposeRuntime = createRuntimeProviderServices({ machineId: fixture.machineId, happyHomeDir: fixture.happyHomeDir,
      registry: fixture.contributes, featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: () => { ambientReads++; return ambient; },
      resolveManagedPurposeBindingIntent: async () => { ambientPurposeReads++; throw new Error('B purpose read'); } });
    expect(await missingPurposeRuntime.scheduleDemandRefresh({ machineId: fixture.machineId, connectionId: 'run-gateway' },
      'manual_refresh', { getAccountSettingsSnapshot: () => fixture.snapshot,
        lifetime: createProviderOperationLifetime({}) })).not.toBeNull();
    expect(ambientPurposeReads).toBe(0);
    expect(ambientReads).toBe(0);
    const ordinary = await services.projectModelsForAccount(request, context);
    expect(ordinary).toMatchObject({ status: 'success', groups: [{ rows: [{ descriptor: { id: 'example' } }] }] });
    await expect(access(join(gateway.directory, 'gateway-started'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(services.projectModelsForAccount({ ...request, forceRefresh: true }, { ...context, managedRuntimeAccount: undefined }))
      .resolves.toMatchObject({ status: 'success', refreshFailures: [{ error: { code: 'provider_authorization_changed' } }] });
    expect(ambientCredentials).not.toHaveBeenCalled();
    expect(ambientPurposeReads).toBe(0);
    await expect(access(join(gateway.directory, 'gateway-started'))).rejects.toMatchObject({ code: 'ENOENT' });
    retireAtCredentialRead = true;
    await expect(services.projectModelsForAccount({ ...request, forceRefresh: true }, context))
      .resolves.toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
    expect(current).toBe(false);
    await expect(access(join(gateway.directory, 'gateway-started'))).rejects.toMatchObject({ code: 'ENOENT' });
    retireAtCredentialRead = false;
    current = true;
    const refreshed = await services.projectModelsForAccount({ ...request, forceRefresh: true }, context);
    expect(ambientReads).toBe(0);
    expect(ambientPurposeReads).toBe(0);
    expect(ambientCredentials).not.toHaveBeenCalled();
    await expect(access(join(gateway.directory, 'gateway-started'))).resolves.toBeUndefined();
    expect(refreshed, JSON.stringify(refreshed)).toMatchObject({ status: 'success', groups: [{ rows:
      expect.arrayContaining([expect.objectContaining({ descriptor: expect.objectContaining({ id: 'refreshed-a' }) })]) }] });
    // Refresh on the Provider page and in a model list, with the one connection the requester's own device sent.
    const selected = projectSelectedProviderConnectionV1({ machineId: fixture.machineId, connectionId: 'run-gateway',
      snapshot: { status: 'ready', revision: 1, catalog: { ...splitProviderSettingsV1(fixture.providerSettings).catalog,
        machineGrants: [{ v: 1, connectionId: request.sourceConnectionId, machineId: fixture.machineId, confirmedAt: 1,
          connectionSecurityFingerprint: fixture.record.connectionSecurityFingerprint, endpointSetFingerprint: fixture.record.endpointSetFingerprint }] } } });
    if (!selected) throw new Error('Expected the requester connection');
    const operation = createInvocationSavedSecretOperationContextV1({ credentials, snapshot: null, settingsWithheld: true,
      selectedProviderConnection: { ...selected, credentials: [] }, serverHttpBaseUrl: 'https://requester-projection.invalid',
      isCurrent: async () => current, machineAdmission: { actorAccountId: 'account', custodianAccountId: 'worker-b', role: 'use' } });
    const guest = { ...context, savedSecretOperationContext: operation, getAccountSettingsSnapshot: operation.readSnapshot };
    const onPage = await services.models({ machineId: fixture.machineId, connectionId: 'run-gateway' }, guest.signal,
      { ...createProviderAccountOperationScope(guest), forceRefresh: true });
    expect(onPage, JSON.stringify(onPage)).toMatchObject({ status: 'success', models: expect.arrayContaining([expect.objectContaining({ id: 'refreshed-a' })]) });
    const inList = await services.projectModelsForAccount({ ...request, forceRefresh: true }, guest);
    expect(inList, JSON.stringify(inList)).toMatchObject({ status: 'success', groups: [{ rows:
      expect.arrayContaining([expect.objectContaining({ descriptor: expect.objectContaining({ id: 'refreshed-a' }) })]) }] });
    expect(ambientReads).toBe(0);
    expect(ambientPurposeReads).toBe(0);
    expect(ambientCredentials).not.toHaveBeenCalled();
    const readModelProjection = createAccountScopedProviderModelProjectionReader({
      serverUrl: 'https://requester-projection.invalid',
      readCredentials: async () => credentials,
      readAccountSettingsSnapshot: async () => fixture.snapshot,
      isCurrent: () => current,
      localAdmittedProjection: { machineId: fixture.machineId, read: (projection, signal) =>
        services.projectModelsForAccount(projection, { ...context, signal }) },
    });
    const readLaunchObservation = () => resolveProviderRuntimeCatalogSelectionObservation({
      selection: { v: 1, updatedAt: 1, ref: { agentTargetKey: fixture.agentTargetKey,
        providerConnectionId: request.sourceConnectionId, modelId: 'refreshed-a' } },
      machineId: fixture.machineId,
      accountSettings: fixture.snapshot.settings,
      providerSettings: fixture.providerSettings,
      registry: fixture.contributes,
      savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(fixture.snapshot),
      dnsEvidenceByEndpointUrl: new Map(),
      resolveManagedPurposeBindingIntent: requesterPurposes.resolveBindingIntent,
      runtimeStateStore: createRuntimeProviderServices({ machineId: fixture.machineId,
        happyHomeDir: join(gateway.directory, 'requester-launch-home') }).runtimeStore,
      readModelProjection,
      signal: context.signal,
    });
    await expect(readLaunchObservation()).resolves.toMatchObject({ model: { id: 'refreshed-a' } });
    current = false;
    await expect(readLaunchObservation()).rejects.toMatchObject({ code: 'provider_authorization_changed' });
    await expect(services.projectModelsForAccount({ ...request, forceRefresh: true }, context))
      .resolves.toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
  } finally { await fixture.cleanup(); }
});

it('source catalog agrees with load admission when managed deployment has no external load endpoint', async () => {
  const fixture = await createManagedRunLaunchFixture({ probeCatalog: true, activateAgent: false,
    modelLoad: { endpointTemplateId: 'responses', path: '/load', request: 'json-model-id-v1',
      confirmation: 'refresh-catalog-load-state', preflightPolicy: 'advisory' } });
  try {
    const services = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId,
      happyHomeDir: fixture.happyHomeDir, featureGate: { isEnabled: () => true },
      registry: fixture.contributes, getAccountSettingsSnapshot: () => fixture.snapshot,
      acquireRuntimeLease: async () => fixture.lease,
      resolveManagedPurposeBindingIntent: async (): Promise<never> => { throw new Error('Unexpected purpose'); },
      modelSettingsMutation: async (): Promise<never> => { throw new Error('Unexpected mutation'); } });
    const result = await services.projectModels({ machineId: fixture.machineId,
      agentTargetKey: fixture.agentTargetKey, sourceCatalog: true, includeDirectMaterialization: true,
      providerConnection: { connectionId: ProviderConnectionIdSchema.parse('run-gateway'),
        expectedConnectionSecurityFingerprint: fixture.connectionSecurityFingerprint }, refreshPolicy: 'current_only' });
    expect(await services.loadModel({ machineId: fixture.machineId,
      connectionId: 'run-gateway', modelId: 'example' })).toEqual({ status: 'not_supported', reason: 'descriptor_absent' });
    expect(result, JSON.stringify(result)).toMatchObject({ status: 'success', groups: [{
      modelLoadAction: 'descriptor_absent', modelLoadPreflightPolicy: null,
    }] });
  } finally { await fixture.cleanup(); }
});

it('uses the selected worker Agent when the personal hub cannot activate that Agent', () => withConfiguredDaemonTestHome({ prefix: 'worker-hub-source-' }, async ({ homeDir }) => {
  const catalogModels = [{ id: 'example', connectedAccountPurposes: [{
    consumer: { pluginId: 'acme.shared-registry', localId: 'gateway' }, purpose: 'upstream',
  }] }, { id: 'retained-probe' }];
  const worker = await createManagedRunLaunchFixture({ directory: join(homeDir, 'worker-fixture'),
    happyHomeDir: join(homeDir, 'worker-home'), physicalGateway: true, probeCatalog: true, catalogModels,
    manualModelPolicy: 'allowed', supportsFreeformModelIds: true });
  const hub = await createManagedRunLaunchFixture({ directory: join(homeDir, 'hub-fixture'), happyHomeDir: homeDir,
    physicalGateway: true, probeCatalog: true, catalogModels, manualModelPolicy: 'allowed', activateAgent: false,
    sessionRunnerFactoryModule: './missingHubAgent.mjs' });
  try {
    const workerId = 'selected-worker';
    const base = ProviderSettingsV1Schema.parse({ ...worker.providerSettings, machineGrants: [],
      connections: worker.providerSettings.connections.map(connection => ({ ...connection,
        gatewayPlacement: { kind: 'machine', machineId: hub.machineId } })),
    });
    const resolution = resolveProviderConnectionForMachine({ connectionId: 'run-gateway', machineId: hub.machineId,
      providerSettings: base, registry: worker.contributes, dnsEvidenceByEndpointUrl: new Map() });
    if (resolution.status !== 'resolved') throw new Error('Expected personal Gateway');
    const settings = ProviderSettingsV1Schema.parse({ ...base, machineGrants: [workerId, hub.machineId].map(machineId => ({
      v: 1, connectionId: 'run-gateway', machineId, confirmedAt: 1,
      connectionSecurityFingerprint: resolution.record.connectionSecurityFingerprint,
      endpointSetFingerprint: resolution.record.endpointSetFingerprint,
    })) });
    let snapshot = { ...worker.snapshot, providerConnectionsCatalog: { status: 'ready' as const,
      revision: 2, catalog: splitProviderSettingsV1(settings).catalog } };
    setActiveAccountSettingsSnapshot(snapshot);
    const createServices = (fixture: typeof worker, machineId: string) => createRuntimeProviderModelManagementServices({ machineId,
      happyHomeDir: fixture.happyHomeDir, featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => snapshot,
      registry: fixture.contributes,
      resolveSharedGateway: createMachineSharedProviderGatewayResolver({ machineId,
        readAccountId: () => 'account', readOrigin: async () => ({ serverIdentityId: 'home', machineId }) }),
      managedCatalogRuntime: createProviderManagedCatalogRuntimePort({ happyHomeDir: fixture.happyHomeDir,
        acquireRegistryLease: async () => {
          const lease = fixture.gateway!.controller.tryAcquireRuntimeRegistry();
          if (!lease) throw new Error('Expected actual source registry');
          return lease;
        }, resolveSharedGateway: createMachineSharedProviderGatewayResolver({ machineId,
          readAccountId: () => 'account', readOrigin: async () => ({ serverIdentityId: 'home', machineId }) }) }),
      acquireRuntimeLease: async () => {
        const lease = fixture.gateway!.controller.tryAcquireRuntimeRegistry();
        if (!lease) throw new Error('Expected actual plugin registry');
        return lease;
      }, resolveManagedPurposeBindingIntent: fixture.gateway!.purposeBindingOwner.resolveBindingIntent,
      modelSettingsMutation: async (): Promise<never> => { throw new Error('Unexpected mutation'); } });
    const hubServices = createServices(hub, hub.machineId);
    const workerServices = createServices(worker, workerId);
    const probed = await hubServices.probe({ machineId: hub.machineId, connectionId: 'run-gateway' });
    expect(probed, JSON.stringify(probed)).toMatchObject({ status: 'success', models: expect.arrayContaining([
      expect.objectContaining({ id: 'example', connectedAccountPurposes: catalogModels[0]!.connectedAccountPurposes }),
      expect.objectContaining({ id: 'retained-probe' }),
    ]) });
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token: 'run-account', encryption: null });
    const transport = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request =>
      hubServices.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse(request.request)));
    const projected = await workerServices.projectModels({ machineId: workerId, agentTargetKey: worker.agentTargetKey,
      mode: 'management', sourceConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), refreshPolicy: 'current_only' });
    expect(projected, JSON.stringify(projected)).toMatchObject({ status: 'success', groups: [{
      connectionName: 'Gateway', rows: expect.arrayContaining([expect.objectContaining({ descriptor: { id: 'example', name: 'Example' }, compatibility: expect.objectContaining({ result: expect.objectContaining({ status: 'verified' }) }),
        gatewaySlots: [expect.objectContaining({ purpose: catalogModels[0]!.connectedAccountPurposes![0] })] })]),
    }] });
    expect(projected.status === 'success' && projected.groups).toHaveLength(1);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(hub.lease.registry.agentRuntimesByAgentId.has(hub.agentId)).toBe(false);
    const selection = { v: 1 as const, updatedAt: 1, ref: { agentTargetKey: worker.agentTargetKey,
      providerConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), modelId: 'example' } };
    const launch = await createRuntimeProviderSpawnAuthorizationAttempt({ selection, machineId: workerId,
      agentId: worker.agentId, agentTargetKey: worker.agentTargetKey, lease: worker.lease,
      getAccountSettingsSnapshot: () => snapshot, materializationBaseDir: worker.happyHomeDir,
      resolveManagedPurposeBindingIntent: worker.gateway!.purposeBindingOwner.resolveBindingIntent,
      readModelProjection: async request => hubServices.projectModels(request) });
    expect(launch, JSON.stringify(launch)).toMatchObject({ ok: true });
    if (launch.ok) launch.attempt.cleanupOnFailure();
    const refreshedAt = Date.now();
    await hubServices.runtimeStore.update(state => ({ ...state, catalogs: state.catalogs.map(record => {
      const refreshed = applyProviderCatalogRefreshV1({ snapshot: record.state.snapshot,
        staleProbeModels: record.state.staleProbeModels }, {
        status: 'success', observedAt: refreshedAt, models: [],
      });
      if (!refreshed.snapshot || !('catalogObservationId' in record.state)) throw new Error('Expected an observed catalog record');
      return { ...record, lastAccessedAt: refreshedAt,
        state: { ...record.state, snapshot: refreshed.snapshot, staleProbeModels: refreshed.staleProbeModels } };
    }) }));
    const request = { machineId: workerId, agentTargetKey: worker.agentTargetKey,
      sourceConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), refreshPolicy: 'current_only' as const };
    const retainedRef = { ...selection.ref, modelId: 'retained-probe' };
    for (const retained of [{ currentSelection: retainedRef }, { favoriteSelections: [retainedRef] }]) {
      const stale = await workerServices.projectModels({ ...request, ...retained });
      expect(stale, JSON.stringify(stale)).toMatchObject({ status: 'success', groups: [{ rows: expect.arrayContaining([expect.objectContaining({
        descriptor: { id: 'retained-probe', name: 'retained-probe' }, catalog: { stale: true, staleAt: refreshedAt }, loadState: 'unknown',
      })]) }] });
    }
    const withDefault = ProviderSettingsV1Schema.parse({ ...settings,
      defaultsByAgentTargetKey: { [worker.agentTargetKey]: { ...selection, ref: retainedRef } } });
    snapshot = { ...snapshot, settings: AccountSettingsSchema.parse({ ...snapshot.settings,
      providerDefaultModelSelectionsByAgentTargetKeyV1: splitProviderSettingsV1(withDefault).defaults }), settingsVersion: 2 };
    const defaultRow = await workerServices.projectModels(request);
    expect(defaultRow, JSON.stringify(defaultRow)).toMatchObject({ status: 'success', groups: [{ rows: expect.arrayContaining([expect.objectContaining({
      descriptor: { id: 'retained-probe', name: 'retained-probe' }, catalog: { stale: true, staleAt: refreshedAt },
    })]) }] });
    const sourceOnly = await hubServices.projectModels({
      ...createAccountConnectionModelProjectionRequest({ machineId: hub.machineId,
        agentTargetKey: worker.agentTargetKey, connectionId: request.sourceConnectionId,
        expectedConnectionSecurityFingerprint: resolution.record.connectionSecurityFingerprint, refreshPolicy: 'current_only' }),
      sourceCatalog: true,
    });
    expect(sourceOnly).toMatchObject({ status: 'success' });
    expect(sourceOnly.status === 'success' && sourceOnly.groups.flatMap(group => group.rows).map(row => row.ref.modelId)).not.toContain('retained-probe');
    const staleLaunch = await createRuntimeProviderSpawnAuthorizationAttempt({ selection: { ...selection, ref: retainedRef }, machineId: workerId,
      agentId: worker.agentId, agentTargetKey: worker.agentTargetKey, lease: worker.lease,
      getAccountSettingsSnapshot: () => snapshot, materializationBaseDir: worker.happyHomeDir,
      resolveManagedPurposeBindingIntent: worker.gateway!.purposeBindingOwner.resolveBindingIntent,
      readModelProjection: async projection => hubServices.projectModels(projection) });
    expect(staleLaunch).toMatchObject({ ok: false });
    const freeform = await workerServices.projectModels({ ...request,
      currentSelection: { ...retainedRef, modelId: 'never-listed' } });
    expect(freeform, JSON.stringify(freeform)).toMatchObject({ status: 'success', currentSelectionRecovery: null,
      groups: [{ rows: expect.arrayContaining([expect.objectContaining({ descriptor: { id: 'never-listed', name: 'never-listed' },
        confidence: 'manual', catalog: { stale: true, selectionRecovery: true }, loadState: 'unknown' })]) }] });
  } finally { await hub.cleanup(); await worker.cleanup(); }
}));

it.each(['issued', 'missing'] as const)('projects requester A personal hub through exact Account transport on worker B without reading B credentials (scope: %s)', async readScope => {
  const fixture = await createManagedRunLaunchFixture({ physicalGateway: true });
  try {
    if (!fixture.gateway) throw new Error('Expected installed managed hub');
    const workerId = 'foreign-worker';
    const registry = resolveProviderContributionRegistryView(fixture.lease.registry.contributes,
      fixture.lease.registry.generation!, fixture.lease.registry.readPluginOccurrenceId);
    const base = ProviderSettingsV1Schema.parse({ ...fixture.providerSettings, machineGrants: [],
      connections: fixture.providerSettings.connections.map(connection => ({ ...connection,
        gatewayPlacement: { kind: 'machine', machineId: fixture.machineId } })),
    });
    const resolved = resolveProviderConnectionForMachine({ connectionId: 'run-gateway', machineId: fixture.machineId,
      providerSettings: base, registry, dnsEvidenceByEndpointUrl: new Map() });
    if (resolved.status !== 'resolved') throw new Error('Expected exact personal hub');
    const settings = ProviderSettingsV1Schema.parse({ ...base, machineGrants: [workerId, fixture.machineId].map(machineId => ({
      v: 1, connectionId: 'run-gateway', machineId, confirmedAt: 1,
      connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
      endpointSetFingerprint: resolved.record.endpointSetFingerprint,
    })) });
    const snapshot = { ...fixture.snapshot, providerConnectionsCatalog: { status: 'ready' as const,
      revision: 2, catalog: splitProviderSettingsV1(settings).catalog } };
    let accountSnapshot = snapshot;
    const ambient = { ...fixture.snapshot, scopeKey: resolveAccountSettingsScopeKeyForToken('worker-b') };
    setActiveAccountSettingsSnapshot(ambient);
    // The managed fixture already used this spy during registry setup.
    const ambientCredentials = vi.spyOn(persistence, 'readStoredCredentials')
      .mockClear().mockResolvedValue({ token: 'worker-b', encryption: null });
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected model mutation'); };
    let ambientReads = 0;
    const createServices = (machineId: string) => createRuntimeProviderModelManagementServices({ machineId,
      happyHomeDir: fixture.happyHomeDir, featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: () => { ambientReads++; return ambient; },
      acquireRuntimeLease: async () => {
        const lease = fixture.gateway!.controller.tryAcquireRuntimeRegistry();
        if (!lease) throw new Error('Expected actual plugin registry');
        return lease;
      }, modelSettingsMutation: unexpected });
    const hub = createServices(fixture.machineId);
    const worker = createServices(workerId);
    let current = true;
    const signal = new AbortController().signal;
    const accountReadScope = { serverUrl: 'https://account-a-hub.test',
      readCredentials: async () => ({ token: 'run-account', encryption: null }),
      readAccountSettingsSnapshot: async () => accountSnapshot, isCurrent: () => current };
    const accountContext = { getAccountSettingsSnapshot: () => accountSnapshot,
      resolveManagedPurposeBindingIntent: fixture.gateway.purposeBindingOwner.resolveBindingIntent,
      signal, isCurrent: () => current, accountReadScope };
    const transport = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
      expect(request.credentials.token).toBe('run-account');
      expect(request.serverUrl).toBe(accountReadScope.serverUrl);
      expect(request.machineId).toBe(fixture.machineId);
      const projection = DaemonProviderModelProjectionRequestV1Schema.parse(request.request);
      return hub.projectModelsForAccount(projection, accountContext);
    });
    const request = { machineId: workerId, agentTargetKey: fixture.agentTargetKey, mode: 'management' as const,
      sourceConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), refreshPolicy: 'current_only' as const };
    if (readScope === 'missing') {
      await expect(worker.projectModelsForAccount(request, { ...accountContext, accountReadScope: undefined }))
        .resolves.toMatchObject({ status: 'success', groups: [], refreshFailures: [{ error: { code: 'provider_authorization_changed' } }] });
      expect(transport).not.toHaveBeenCalled();
      expect(ambientCredentials).not.toHaveBeenCalled();
      expect(ambientReads).toBe(0);
      return;
    }
    const projected = await worker.projectModelsForAccount(request, accountContext);
    expect(projected, JSON.stringify(projected)).toMatchObject({ status: 'success', groups: [{ connectionName: 'Gateway',
      rows: [{ descriptor: { id: 'example' } }] }] });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(ambientCredentials).not.toHaveBeenCalled();
    expect(ambientReads).toBe(0);
    for (const change of ['catalog', 'settings'] as const) {
      transport.mockImplementationOnce(async request => {
        const result = await hub.projectModelsForAccount(DaemonProviderModelProjectionRequestV1Schema.parse(request.request), accountContext);
        accountSnapshot = change === 'catalog'
          ? { ...snapshot, providerConnectionsCatalog: { ...snapshot.providerConnectionsCatalog, revision: 3 } }
          : { ...snapshot, settingsVersion: snapshot.settingsVersion + 1 };
        return result;
      });
      await expect(worker.projectModelsForAccount(request, accountContext)).resolves.toMatchObject({ status: 'success',
        groups: [{ rows: [{ descriptor: { id: 'example' } }] }] });
      accountSnapshot = snapshot;
    }
    const readsBeforeRetirement = transport.mock.calls.length;
    transport.mockImplementationOnce(async request => {
      const result = await hub.projectModelsForAccount(DaemonProviderModelProjectionRequestV1Schema.parse(request.request), accountContext);
      current = false;
      return result;
    });
    await expect(worker.projectModelsForAccount(request, accountContext)).resolves.toMatchObject({ status: 'error',
      error: { code: 'provider_authorization_changed' } });
    expect(transport).toHaveBeenCalledTimes(readsBeforeRetirement + 1);
    await expect(worker.projectModelsForAccount(request, accountContext)).resolves.toMatchObject({ status: 'error',
      error: { code: 'provider_authorization_changed' } });
    expect(transport).toHaveBeenCalledTimes(readsBeforeRetirement + 1);
    expect(ambientCredentials).not.toHaveBeenCalled();
  } finally { await fixture.cleanup(); }
});

it('reports missing packaged Agent factory activation as internal failure in both projection and launch', async () => {
  const fixture = await createManagedRunLaunchFixture({ activateAgent: false, sessionRunnerFactoryModule: './missingFactory.mjs' });
  const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
  try {
    const services = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId,
      getAccountSettingsSnapshot: () => fixture.snapshot, featureGate: { isEnabled: () => true },
      acquireRuntimeLease: async () => fixture.lease,
      modelSettingsMutation: async (): Promise<never> => { throw new Error('No mutation during projection'); } });
    await expect(services.projectModels({ machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey }))
      .resolves.toMatchObject({ status: 'error', error: { code: 'agent_error' } });
    expect(diagnostic).toHaveBeenCalledWith('[PROVIDER] Unexpected failure', expect.objectContaining({
      operation: 'model_projection', errorType: 'Error',
      sourceLocations: expect.arrayContaining([expect.stringMatching(/adapter\.ts:\d+:\d+/)]),
    }));
    const result = await createRuntimeProviderSpawnAuthorizationAttempt({
      selection: { v: 1, updatedAt: 1, ref: { agentTargetKey: fixture.agentTargetKey,
        providerConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), modelId: 'model-a' } },
      machineId: fixture.machineId, agentId: fixture.agentId, agentTargetKey: fixture.agentTargetKey,
      lease: fixture.lease, getAccountSettingsSnapshot: () => fixture.snapshot, materializationBaseDir: fixture.happyHomeDir,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'agent_error' } });
    expect(fixture.lease.registry.agentRuntimesByAgentId.has(fixture.agentId)).toBe(false);
  } finally { await fixture.cleanup(); }
});

it('admits a cold peer through the real hub without scanning history when there is no legacy source', () => withConfiguredDaemonTestHome({ prefix: 'cold-peer-catalog-' }, async ({ homeDir }) => {
  const fixture = await createManagedRunLaunchFixture({ physicalGateway: true, probeCatalog: true,
    directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
    controller: pluginReloadController, catalogModels: [{ id: 'peer-only-probed', connectedAccountPurposes: [{
      consumer: { pluginId: 'acme.shared-registry', localId: 'gateway' }, purpose: 'upstream',
    }] }],
  });
  try {
    if (!fixture.gateway || typeof fixture.lease.registry.generation !== 'number') throw new Error('Expected managed gateway registry');
    const peerMachineId = 'peer-worker';
    const base = ProviderSettingsV1Schema.parse({ ...fixture.providerSettings, machineGrants: [],
      connections: fixture.providerSettings.connections.map(connection => ({ ...connection,
        gatewayPlacement: { kind: 'machine', machineId: fixture.machineId } })),
    });
    const connection = resolveProviderConnectionForMachine({ connectionId: 'run-gateway', machineId: fixture.machineId,
      providerSettings: base, registry: fixture.contributes, dnsEvidenceByEndpointUrl: new Map() });
    if (connection.status !== 'resolved') throw new Error('Expected exact hub connection');
    const settings = ProviderSettingsV1Schema.parse({ ...base, machineGrants: [peerMachineId, fixture.machineId].map(machineId => ({
      v: 1, connectionId: 'run-gateway', machineId, confirmedAt: 1,
      connectionSecurityFingerprint: connection.record.connectionSecurityFingerprint,
      endpointSetFingerprint: connection.record.endpointSetFingerprint,
    })) });
    const snapshot = { ...fixture.snapshot, providerConnectionsCatalog: {
      status: 'ready' as const, revision: 2, catalog: splitProviderSettingsV1(settings).catalog,
    } };
    const probes = createRuntimeProviderServices({ machineId: fixture.machineId, happyHomeDir: fixture.happyHomeDir,
      featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => snapshot,
      registry: resolveProviderContributionRegistryView(fixture.lease.registry.contributes,
        fixture.lease.registry.generation, fixture.lease.registry.readPluginOccurrenceId),
      resolveSharedGateway: createMachineSharedProviderGatewayResolver({ machineId: fixture.machineId,
        readAccountId: () => 'account', readOrigin: async () => ({ serverIdentityId: 'home', machineId: fixture.machineId }) }),
      resolveManagedPurposeBindingIntent: fixture.gateway.purposeBindingOwner.resolveBindingIntent,
    });
    const probed = await probes.probe({ connectionId: 'run-gateway', machineId: fixture.machineId });
    expect(probed, JSON.stringify(probed)).toMatchObject({ status: 'success', models: [{ id: 'peer-only-probed' }] });
    const hubModels = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId,
      happyHomeDir: fixture.happyHomeDir, featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: () => snapshot,
      acquireRuntimeLease: async () => {
        const lease = fixture.gateway!.controller.tryAcquireRuntimeRegistry();
        if (!lease) throw new Error('Expected canonical hub registry lease');
        return lease;
      },
      resolveManagedPurposeBindingIntent: fixture.gateway.purposeBindingOwner.resolveBindingIntent,
      modelSettingsMutation: async (): Promise<never> => { throw new Error('No model mutations during admission'); },
    });
    const modelSelection = { v: 1 as const, updatedAt: 1, ref: { agentTargetKey: fixture.agentTargetKey,
      providerConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), modelId: 'peer-only-probed' } };
    // The peer starts without a Provider row loaded. The Home has a published
    // catalog and no legacy settings source to clean up.
    const { providerConnectionsCatalog: _catalog, ...coldSnapshot } = snapshot;
    const operationContext = createInvocationSavedSecretOperationContextV1({
      credentials: { token: 'run-account', encryption: null }, snapshot: coldSnapshot,
      serverHttpBaseUrl: 'https://peer-catalog-home.invalid', isCurrent: async () => true,
    });
    const accountReads: string[] = [];
    const originalGet = axios.get.bind(axios);
    const http = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const endpoint = new URL(String(url));
      if (endpoint.origin !== operationContext.serverHttpBaseUrl) return originalGet(url, config);
      accountReads.push(endpoint.pathname);
      if (endpoint.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (endpoint.pathname === '/v1/account/entity-rows/provider-connections') return { status: 200, data: {
        status: 'present', revision: 2, content: { t: 'plain', v: snapshot.providerConnectionsCatalog.catalog },
      } };
      if (endpoint.pathname === '/v2/account/settings') return { status: 200, data: {
        version: 1, content: { t: 'plain', v: {} },
      } };
      throw new Error(`Unexpected peer catalog HTTP boundary: ${endpoint.pathname}`);
    });
    let projectedOnHub = false;
    try {
      const admission = await createRuntimeProviderSpawnAuthorizationAttempt({
        selection: modelSelection, machineId: peerMachineId, agentTargetKey: fixture.agentTargetKey,
        agentId: fixture.agentId, lease: fixture.lease,
        getAccountSettingsSnapshot: operationContext.readSnapshot, savedSecretOperationContext: operationContext,
        materializationBaseDir: fixture.happyHomeDir,
        resolveManagedPurposeBindingIntent: fixture.gateway!.purposeBindingOwner.resolveBindingIntent,
        readModelProjection: async request => {
          expect(request.machineId).toBe(fixture.machineId);
          const response = await hubModels.projectModels(request);
          DaemonProviderModelProjectionResponseV1Schema.parse(response);
          projectedOnHub = true;
          return response;
        },
      });
      if (admission.ok) admission.attempt.cleanupOnFailure();
      expect(admission, JSON.stringify(admission)).toMatchObject({ ok: true });
      expect(projectedOnHub).toBe(true);
      await vi.waitFor(() => expect(operationContext.readSnapshot()?.providerConnectionsCatalog)
        .toMatchObject({ status: 'ready', revision: 2, cleanup: { status: 'complete' } }));
      expect(accountReads.some(path => path.startsWith('/v2/account/settings/history'))).toBe(false);
    } finally { http.mockRestore(); }
  } finally { await fixture.cleanup(); }
}));

it.each(['picker success', 'picker refusal', 'settings'] as const)(
  'starts healthy cold Provider work while another DNS lookup is pending (%s)', async flow => {
    const fixture = await createManagedRunLaunchFixture({ physicalGateway: true, requiredCapabilities: {} });
    let releaseSlowDns = () => {};
    const slowDns = new Promise<void>(resolve => { releaseSlowDns = resolve; });
    try {
      const registry = resolveProviderContributionRegistryView(fixture.lease.registry.contributes,
        fixture.lease.registry.generation, fixture.lease.registry.readPluginOccurrenceId);
      const urls = { healthy: 'https://healthy.example/v1', slow: 'https://slow.example/v1' };
      const ungranted = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: Object.entries(urls).map(([id, baseUrl]) => ({
          v: 1, id, role: 'named', displayName: id, displayNameMode: 'custom',
          revision: 1, createdAt: 1, updatedAt: 1, source: { kind: 'custom', template: {
            v: 1, name: id, endpointTemplates: [{ id: 'responses', protocol: 'openai-responses', baseUrl,
              capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
            catalog: { source: 'probe', manualModelPolicy: 'catalog-only',
              probes: [{ endpointTemplateId: 'responses', path: '/models', parser: 'openai-models' }] },
          } },
        })),
        modelPickerVisibilityByConnectionId: { healthy: true, slow: true },
      });
      const evidence = new Map([[urls.healthy, ['1.1.1.1']], [urls.slow, ['10.0.0.1']]]);
      const resolve = (connectionId: string) => {
        const resolved = resolveProviderConnectionForMachine({ connectionId: ProviderConnectionIdSchema.parse(connectionId), machineId: fixture.machineId,
          providerSettings: ungranted, registry, dnsEvidenceByEndpointUrl: evidence });
        if (resolved.status !== 'resolved') throw new Error('Expected an external Provider connection');
        return resolved.record;
      };
      const healthy = resolve('healthy');
      const slow = resolve('slow');
      // Keep the installed Machine grant that still requires observed DNS locality.
      const granted = ProviderSettingsV1Schema.parse({ ...ungranted,
        accountGrants: [{ v: 1, connectionId: healthy.connectionId,
          connectionSecurityFingerprint: healthy.connectionSecurityFingerprint, confirmedAt: 1 }],
        machineGrants: [{ v: 1, connectionId: slow.connectionId, machineId: fixture.machineId,
          ...slow.legacyGrantFingerprints, confirmedAt: 1 }],
      });
      const credentials = { token: 'cold-provider-catalog', encryption: null };
      const snapshot = { ...fixture.snapshot, scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token),
        providerConnectionsCatalog: { status: 'ready' as const, revision: 1,
          catalog: splitProviderSettingsV1(granted).catalog },
      };
      setActiveAccountSettingsSnapshot(snapshot);
      let slowDnsStarted = () => {};
      const entered = new Promise<void>(resolve => { slowDnsStarted = resolve; });
      const resolveAddresses = async (hostname: string) => {
        if (hostname === 'slow.example') {
          slowDnsStarted();
          await slowDns;
          if (flow === 'settings') throw new Error('Fixture DNS unavailable');
          return ['10.0.0.1'];
        }
        expect(hostname).toBe('healthy.example');
        return ['1.1.1.1'];
      };
      let firstHealthyWorkAt: number | undefined;
      let healthyReads = 0;
      let slowReads = 0;
      const client = createProviderProbeHttpClient({ resolveAddresses, transport: async request => {
        const url = new URL(request.url);
        expect(request.method).toBe('GET');
        expect(url.pathname).toBe('/models');
        if (url.hostname === 'healthy.example') {
          healthyReads++;
          firstHealthyWorkAt ??= performance.now();
          return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from('{"data":[{"id":"healthy-model"}]}') };
        }
        expect(url.hostname).toBe('slow.example');
        slowReads++;
        return flow === 'picker refusal' && slowReads === 1
          ? { status: 503, headers: { 'content-type': 'application/json' }, body: Buffer.from('{}') }
          : { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from('{"data":[{"id":"slow-model"}]}') };
      } });
      const input = {
        machineId: fixture.machineId, happyHomeDir: fixture.happyHomeDir, registry,
        featureGate: { isEnabled: () => true }, resolveAddresses, client,
        getAccountSettingsSnapshot: () => snapshot,
      };
      const models = createRuntimeProviderModelManagementServices({ ...input,
        acquireRuntimeLease: async () => {
          const lease = fixture.gateway?.controller.tryAcquireRuntimeRegistry();
          if (!lease) throw new Error('Expected live fixture registry');
          return lease;
        },
        modelSettingsMutation: async (): Promise<never> => { throw new Error('Unexpected mutation'); },
      });
      const connections = createRuntimeProviderConnectionServices({ ...input, credentials, resolveRegistry: async () => registry,
        runtimeSummary: async request => {
          const result = await models.summary(request);
          if (request.connectionId === 'healthy' && result.status === 'success') firstHealthyWorkAt ??= performance.now();
          return result;
        },
      });
      const picker = { machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey, mode: 'picker' as const };
      const started = performance.now();
      const pending = flow === 'settings' ? connections.describeConnections({ machineId: fixture.machineId })
        : models.projectModels(picker);
      let workBeforeRelease: number | undefined;
      try {
        await Promise.race([entered, pending.then(result => {
          throw new Error(`The slow DNS lookup never started: ${JSON.stringify(result)}`);
        })]);
        await vi.waitFor(() => expect(firstHealthyWorkAt).toBeDefined(), { timeout: 1_000 }).catch(() => undefined);
        workBeforeRelease = firstHealthyWorkAt;
      } finally {
        releaseSlowDns();
      }
      const result = await pending;
      const elapsed = firstHealthyWorkAt === undefined ? 'never' : ((firstHealthyWorkAt - started) / 1000).toFixed(3) + ' s';
      console.info(`Cold Provider ${flow}: healthy work ${elapsed} after open (${workBeforeRelease === undefined ? 'after' : 'before'} DNS release)`);
      expect(workBeforeRelease, `Healthy work began ${elapsed} after open while slow DNS was held for 1 s`).toBeDefined();
      if (flow === 'settings') {
        expect(result).toMatchObject({ status: 'success', connections: [
          { connectionId: 'healthy', authorized: true },
          { connectionId: 'slow', authorized: false, authorizationError: { code: 'provider_connection_disabled' } },
        ] });
        expect(healthyReads).toBe(0);
        expect(slowReads).toBe(0);
      } else {
        const row = (connectionId: string) => expect.objectContaining({ connectionId, rows: [
          expect.objectContaining({ descriptor: expect.objectContaining({ id: `${connectionId}-model` }) }),
        ] });
        expect(result, JSON.stringify(result)).toMatchObject({ status: 'success', groups: expect.arrayContaining([row('healthy')]) });
        if (flow === 'picker refusal') {
          expect(result).toMatchObject({ refreshFailures: [{ connectionId: 'slow', error: { code: 'provider_endpoint_unavailable', action: 'retry' } }] });
          await expect(models.projectModels({ ...picker, forceRefresh: true })).resolves.toMatchObject({
            status: 'success', groups: expect.arrayContaining([row('healthy'), row('slow')]),
          });
        } else {
          expect(result).toMatchObject({ groups: expect.arrayContaining([row('healthy'), row('slow')]) });
          expect(healthyReads).toBe(1);
          expect(slowReads).toBe(1);
        }
      }
    } finally {
      releaseSlowDns();
      await fixture.cleanup();
    }
  },
);

it.each(['picker DNS', 'picker TCP', 'settings DNS'] as const)('delivers the healthy Provider before the unrelated wait (%s)', async flow => {
  const fixture = await createManagedRunLaunchFixture({ physicalGateway: true, requiredCapabilities: {} });
  const held = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let recovered = false;
  try {
    const registry = resolveProviderContributionRegistryView(fixture.lease.registry.contributes,
      fixture.lease.registry.generation, fixture.lease.registry.readPluginOccurrenceId);
    const urls = { healthy: 'https://healthy.example/v1', slow: 'https://slow.example/v1', hidden: 'https://hidden.example/v1' };
    const ungranted = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: Object.entries(urls).map(([id, baseUrl]) => ({
        v: 1, id, role: 'named', displayName: id, displayNameMode: 'custom',
        revision: 1, createdAt: 1, updatedAt: 1, source: { kind: 'custom', template: {
          v: 1, name: id, endpointTemplates: [{ id: 'responses', protocol: 'openai-responses', baseUrl,
            capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
          catalog: { source: 'probe', manualModelPolicy: 'catalog-only',
            probes: [{ endpointTemplateId: 'responses', path: '/models', parser: 'openai-models' }] },
        } },
      })),
      modelPickerVisibilityByConnectionId: { healthy: true, slow: true, hidden: false },
    });
    const slowIp = '10.0.0.1';
    const evidence = new Map([[urls.healthy, ['1.1.1.1']], [urls.slow, [slowIp]], [urls.hidden, ['1.1.1.1']]]);
    const resolve = (connectionId: string) => {
      const result = resolveProviderConnectionForMachine({ connectionId: ProviderConnectionIdSchema.parse(connectionId),
        machineId: fixture.machineId, providerSettings: ungranted, registry, dnsEvidenceByEndpointUrl: evidence });
      if (result.status !== 'resolved') throw new Error('Expected an external Provider connection');
      return result.record;
    };
    const healthy = resolve('healthy');
    const slow = resolve('slow');
    const hidden = resolve('hidden');
    const granted = ProviderSettingsV1Schema.parse({ ...ungranted,
      accountGrants: [healthy, hidden].map(connection => ({ v: 1, connectionId: connection.connectionId,
        connectionSecurityFingerprint: connection.connectionSecurityFingerprint, confirmedAt: 1 })),
      machineGrants: [{ v: 1, connectionId: slow.connectionId, machineId: fixture.machineId,
        ...slow.legacyGrantFingerprints, confirmedAt: 1 }],
    });
    const credentials = { token: 'cold-provider-catalog', encryption: null };
    const snapshot = { ...fixture.snapshot, scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token),
      providerConnectionsCatalog: { status: 'ready' as const, revision: 1, catalog: splitProviderSettingsV1(granted).catalog },
    };
    setActiveAccountSettingsSnapshot(snapshot);
    const resolveAddresses = async (hostname: string) => {
      if (hostname !== 'slow.example') return ['1.1.1.1'];
      if (flow !== 'picker TCP' && !recovered) {
        entered.resolve();
        await held.promise;
        throw new Error('Fixture DNS unavailable');
      }
      return [slowIp];
    };
    const catalogReads: string[] = [];
    const client = createProviderProbeHttpClient({ resolveAddresses, transport: async request => {
      const source = new URL(request.url).hostname.split('.')[0];
      catalogReads.push(source);
      if (source === 'slow' && !recovered) {
        entered.resolve();
        await held.promise;
        throw new Error('Fixture TCP unavailable');
      }
      return { status: 200, headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ data: [{ id: source + '-model' }] })) };
    } });
    const input = {
      machineId: fixture.machineId, happyHomeDir: fixture.happyHomeDir, registry,
      featureGate: { isEnabled: () => true }, resolveAddresses, client, getAccountSettingsSnapshot: () => snapshot,
    };
    const models = createRuntimeProviderModelManagementServices({ ...input,
      acquireRuntimeLease: async () => {
        const lease = fixture.gateway?.controller.tryAcquireRuntimeRegistry();
        if (!lease) throw new Error('Expected live fixture registry');
        return lease;
      },
      modelSettingsMutation: async (): Promise<never> => { throw new Error('Unexpected mutation'); },
    });
    let settled = false;
    const pending = flow === 'settings DNS'
      ? (() => {
          const connections = createRuntimeProviderConnectionServices({ ...input, credentials, resolveRegistry: async () => registry,
            runtimeSummary: models.summary,
          });
          const updates: import('@/providers/connections/service').ProviderConnectionView[] = [];
          const result = connections.describeConnections({ machineId: fixture.machineId }, undefined, view => { updates.push(view); })
            .then(result => { settled = true; return result; });
          return { result, updates, kind: 'settings' as const };
        })()
      : (() => {
          const request = DaemonProviderModelProjectionRequestV1Schema.parse({ machineId: fixture.machineId,
            agentTargetKey: fixture.agentTargetKey, mode: 'picker' });
          const updates: Array<{ connectionId: string; projection: unknown }> = [];
          const context = { sendProviderReadUpdate: async (value: unknown) => {
            const projection = DaemonProviderModelProjectionResponseV1Schema.parse(value);
            if (projection.status !== 'success') throw new Error('Expected a Provider source projection');
            const sources = new Set([
              ...projection.groups.map(group => group.connectionId),
              ...(projection.hiddenSources ?? []).map(source => source.connectionId),
              ...(projection.refreshFailures ?? []).map(failure => failure.connectionId),
            ]);
            expect(sources.size).toBe(1);
            const [connectionId] = sources;
            updates.push({ connectionId: connectionId!, projection });
          } };
          const result = models.projectModels(request, undefined, context).then(result => { settled = true; return result; });
          return { result, updates, kind: 'picker' as const, request, context };
        })();
    try {
      await Promise.race([entered.promise, pending.result.then(() => { throw new Error('The held boundary never started'); })]);
      await vi.waitFor(() => expect(pending.updates.map(update => update.connectionId)).toContain('healthy'));
      expect(pending.updates.map(update => update.connectionId)).not.toContain('slow');
      expect(settled).toBe(false);
    } finally {
      held.resolve();
      await pending.result;
    }
    const result = await pending.result;
    if (pending.kind === 'settings') {
      expect(result).toMatchObject({ status: 'success', connections: expect.arrayContaining(pending.updates) });
      expect(pending.updates).toHaveLength(3);
      expect(pending.updates).toEqual(expect.arrayContaining([
        expect.objectContaining({ connectionId: 'healthy', authorized: true }),
        expect.objectContaining({ connectionId: 'hidden', authorized: true }),
        expect.objectContaining({ connectionId: 'slow', authorized: false,
          authorizationError: expect.objectContaining({ code: 'provider_connection_disabled' }) }),
      ]));
      expect(catalogReads).toEqual([]);
    } else {
      expect(result).toMatchObject({ status: 'success' });
      if (!('groups' in result)) throw new Error('Expected the terminal model projection');
      expect(pending.updates[0]?.projection).toMatchObject({ status: 'success', groups: result.groups });
      expect(result.groups).toMatchObject([{ connectionId: 'healthy', rows: [{ descriptor: { id: 'healthy-model' } }] }]);
      expect(pending.updates[1]).toMatchObject({ connectionId: 'slow', projection: { status: 'success', groups: [],
        refreshFailures: [{ connectionId: 'slow', error: { code: 'provider_endpoint_unreachable', action: 'retry' } }],
      } });
      expect(result.refreshFailures).toMatchObject([{ connectionId: 'slow', error: { code: 'provider_endpoint_unreachable', action: 'retry' } }]);
      expect([...catalogReads].sort()).toEqual(flow === 'picker TCP' ? ['healthy', 'slow'] : ['healthy']);
      recovered = true;
      const cached = await models.projectModels({ ...pending.request, refreshPolicy: 'current_only' });
      expect(cached).toMatchObject({ status: 'success', groups: result.groups });
      pending.updates.length = 0;
      catalogReads.length = 0;
      const retried = await models.projectModels({ ...pending.request, forceRefresh: true }, undefined, pending.context);
      expect(retried).toMatchObject({ status: 'success', groups: [
        { connectionId: 'healthy', rows: [{ descriptor: { id: 'healthy-model' } }] },
        { connectionId: 'slow', rows: [{ descriptor: { id: 'slow-model' } }] },
      ] });
      expect(pending.updates).toEqual(expect.arrayContaining([expect.objectContaining({ connectionId: 'slow',
        projection: expect.objectContaining({ groups: [expect.objectContaining({ connectionId: 'slow' })] }),
      })]));
      expect([...catalogReads].sort()).toEqual(['healthy', 'slow']);
    }
  } finally {
    held.resolve();
    await fixture.cleanup();
  }
});

it.each(['purpose', 'dns', 'selected'] as const)('retains healthy models and scopes failed source work (%s)', async slowBoundary => {
  const fixture = await createManagedRunLaunchFixture({ physicalGateway: true, probeCatalog: false });
  let releaseTarget = () => {};
  try {
    if (!fixture.gateway || typeof fixture.lease.registry.generation !== 'number') throw new Error('Expected managed fixture');
    const registry = resolveProviderContributionRegistryView(fixture.lease.registry.contributes,
      fixture.lease.registry.generation, fixture.lease.registry.readPluginOccurrenceId);
    const base = ProviderSettingsV1Schema.parse({ ...fixture.providerSettings,
      connections: [...fixture.providerSettings.connections, {
        v: 1, id: 'healthy', role: 'named', displayName: 'Healthy', displayNameMode: 'custom',
        revision: 1, createdAt: 1, updatedAt: 1,
        source: { kind: 'custom', template: { v: 1, name: 'Healthy', endpointTemplates: [{
          id: 'responses', protocol: 'openai-responses', baseUrl: 'https://1.1.1.1/v1',
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' },
        }], catalog: { source: 'manual', manualModelPolicy: 'allowed' } } },
      }],
      manualModelsByConnectionId: { ...fixture.providerSettings.manualModelsByConnectionId, healthy: [{ id: 'healthy-model', addedAt: 1 }] },
    });
    const healthy = resolveProviderConnectionForMachine({ connectionId: 'healthy', machineId: fixture.machineId,
      providerSettings: base, registry, dnsEvidenceByEndpointUrl: new Map([['https://1.1.1.1/v1', ['1.1.1.1']]]) });
    if (healthy.status !== 'resolved') throw new Error('Expected healthy source');
    const settings = ProviderSettingsV1Schema.parse({ ...base, accountGrants: [...base.accountGrants, {
      v: 1, connectionId: 'healthy', connectionSecurityFingerprint: healthy.record.connectionSecurityFingerprint, confirmedAt: 1,
    }] });
    if (slowBoundary === 'dns') {
      const slow = settings.connections.find(connection => connection.id === 'healthy');
      if (!slow || slow.source.kind !== 'custom') throw new Error('Expected custom source');
      settings.connections.push({ ...slow, id: ProviderConnectionIdSchema.parse('slow-dns'), source: { ...slow.source, template: {
        ...slow.source.template, endpointTemplates: slow.source.template.endpointTemplates.map(endpoint => ({
          ...endpoint, baseUrl: 'https://slow.example/v1',
        })),
      } } });
    }
    const { catalog, defaults } = splitProviderSettingsV1(settings);
    const snapshot = { ...fixture.snapshot,
      settings: AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: defaults }),
      providerConnectionsCatalog: { status: 'ready' as const, revision: 1, catalog },
    };
    let targetEntered = () => {};
    const entered = new Promise<void>(resolve => { targetEntered = resolve; });
    const released = new Promise<void>(resolve => { releaseTarget = resolve; });
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected mutation'); };
    // The Home target lookup is the external boundary. Keep purpose validation,
    // registry activation, catalog assembly and the strict response consumer real.
    const purposes = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
      selectTarget: unexpected, materializeAccount: unexpected, projectTargetAccounts: unexpected,
      assertTargetAccountMaterializable: unexpected,
      resolveTarget: async (target, signal) => {
        if (slowBoundary !== 'dns') { targetEntered(); await released; throw new Error('Fixture Home unavailable'); }
        signal.throwIfAborted();
        return target.kind === 'account' ? { account: target.account, displayName: 'Upstream' } : null;
      },
    });
    const services = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId,
      happyHomeDir: fixture.happyHomeDir, registry, getAccountSettingsSnapshot: () => snapshot,
      featureGate: { isEnabled: () => true }, resolveAddresses: async hostname => {
        if (hostname === 'slow.example') { targetEntered(); await released; throw new Error('Fixture DNS unavailable'); }
        return ['1.1.1.1'];
      },
      acquireRuntimeLease: async () => {
        const lease = fixture.gateway!.controller.tryAcquireRuntimeRegistry();
        if (!lease) throw new Error('Expected canonical lease');
        return lease;
      },
      resolveManagedPurposeBindingIntent: purposes.resolveBindingIntent, modelSettingsMutation: unexpected,
    });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    let settled = false;
    const pending = services.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse({ machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey,
      mode: 'management',
      ...(slowBoundary === 'selected' ? { sourceConnectionId: 'healthy' } : {}),
    })).then(result => { settled = true; return result; });
    if (slowBoundary !== 'selected') {
      await entered;
      // Let the healthy source complete its real filesystem/catalog work while
      // only the unrelated Home/DNS boundary remains held.
      await new Promise<void>(resolve => setImmediate(resolve));
      releaseTarget();
    }
    try {
      await vi.waitFor(() => expect(settled).toBe(true));
      const result = DaemonProviderModelProjectionResponseV1Schema.parse(await pending);
      expect(result, JSON.stringify(result)).toMatchObject({ status: 'success', groups: expect.arrayContaining([expect.objectContaining({ connectionId: 'healthy', rows: [expect.objectContaining({
        ref: { agentTargetKey: fixture.agentTargetKey, providerConnectionId: 'healthy', modelId: 'healthy-model' },
      })] })]) });
      if (result.status !== 'success') throw new Error('Expected partial projection');
      expect(result.refreshFailures).toEqual(slowBoundary !== 'purpose' ? undefined : [{
        connectionId: 'run-gateway',
        error: expect.objectContaining({ code: 'provider_connection_invalid' }),
      }]);
      if (slowBoundary === 'dns') expect(result.groups.some(group => group.connectionId === 'slow-dns')).toBe(false);
    } finally {
      vi.useRealTimers();
      releaseTarget();
      await pending;
    }
  } finally {
    vi.useRealTimers();
    releaseTarget();
    await fixture.cleanup();
  }
});

it.each([true, false])('G1 projects only the owning Account source and purpose without ambient fallback or refresh (probe catalog: %s)', async probeCatalog => {
  const fixture = await createManagedRunLaunchFixture({ physicalGateway: true, probeCatalog });
  try {
    if (!fixture.gateway) throw new Error('Expected physical gateway fixture');
    if (typeof fixture.lease.registry.generation !== 'number') throw new Error('Expected authoritative registry generation');
    const registry = resolveProviderContributionRegistryView(fixture.lease.registry.contributes,
      fixture.lease.registry.generation, fixture.lease.registry.readPluginOccurrenceId);
    const ambientSettings = ProviderSettingsV1Schema.parse({ ...fixture.providerSettings, machineGrants: [],
      connections: fixture.providerSettings.connections.map(connection => ({ ...connection,
        displayName: 'Ambient Gateway', displayNameMode: 'custom',
        purposeBindingDefaults: { upstream: { kind: 'account', account: {
          service: { pluginId: fixture.gateway!.pluginId, localId: 'accounts' }, accountId: 'ambient-upstream',
        } } },
      })),
    });
    const ambientResolution = resolveProviderConnectionForMachine({ connectionId: 'run-gateway', machineId: fixture.machineId,
      providerSettings: ambientSettings,
      registry, dnsEvidenceByEndpointUrl: new Map() });
    if (ambientResolution.status !== 'resolved') throw new Error('Expected ambient connection');
    const admittedAmbientSettings = ProviderSettingsV1Schema.parse({ ...ambientSettings, machineGrants: [{ v: 1,
      connectionId: 'run-gateway', machineId: fixture.machineId, confirmedAt: 1,
      connectionSecurityFingerprint: ambientResolution.record.connectionSecurityFingerprint,
      endpointSetFingerprint: ambientResolution.record.endpointSetFingerprint,
    }] });
    const { catalog, defaults } = splitProviderSettingsV1(admittedAmbientSettings);
    const ambientSnapshot = { ...fixture.snapshot, scopeKey: resolveAccountSettingsScopeKeyForToken('ambient-account'),
      settings: AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: defaults }),
      providerConnectionsCatalog: { status: 'ready' as const, revision: 1, catalog },
    };
    setActiveAccountSettingsSnapshot(ambientSnapshot);
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected account materialization'); };
    // Account transport truth is the boundary. Purpose validation remains the
    // real owner and refuses the other Account's upstream binding.
    const ambientPurposes = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
      selectTarget: unexpected, materializeAccount: unexpected, projectTargetAccounts: unexpected,
      assertTargetAccountMaterializable: unexpected,
      resolveTarget: async (target, signal) => {
        signal.throwIfAborted();
        return target.kind === 'account' && target.account.accountId === 'ambient-upstream'
          ? { account: target.account, displayName: 'Ambient upstream' } : null;
      },
    });
    const services = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId,
      happyHomeDir: fixture.happyHomeDir, featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot,
      acquireRuntimeLease: async () => {
        const lease = fixture.gateway!.controller.tryAcquireRuntimeRegistry();
        if (!lease) throw new Error('Expected canonical registry lease');
        return lease;
      },
      resolveManagedPurposeBindingIntent: ambientPurposes.resolveBindingIntent,
      modelSettingsMutation: unexpected,
    });
    const request = DaemonProviderModelProjectionRequestV1Schema.parse({ machineId: fixture.machineId,
      agentTargetKey: fixture.agentTargetKey, mode: 'management', sourceConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), refreshPolicy: 'current_only' });
    const ambient = await services.projectModels(request);
    expect(ambient, JSON.stringify(ambient)).toMatchObject({ status: 'success', groups: [{ connectionId: 'run-gateway', connectionName: 'Ambient Gateway',
      sourceAuthority: { connectionSecurityFingerprint: ambientResolution.record.connectionSecurityFingerprint },
      rows: [{ descriptor: { id: 'example' } }],
    }] });
    const admittedAmbient = resolveProviderConnectionForMachine({ connectionId: 'run-gateway', machineId: fixture.machineId,
      providerSettings: admittedAmbientSettings, registry, dnsEvidenceByEndpointUrl: new Map() });
    if (admittedAmbient.status !== 'resolved') throw new Error('Expected admitted ambient connection');
    await expect(services.summary({ connectionId: 'run-gateway', machineId: fixture.machineId,
      accountSettings: ambientSnapshot.settings, providerSettings: admittedAmbientSettings, registry,
      dnsEvidence: new Map(), resolution: admittedAmbient,
      lifetime: createProviderOperationLifetime({}),
    })).resolves.toMatchObject({ status: 'success' });

    const controller = new AbortController();
    let current = true;
    const context = { getAccountSettingsSnapshot: () => fixture.snapshot,
      resolveManagedPurposeBindingIntent: fixture.gateway.purposeBindingOwner.resolveBindingIntent,
      signal: controller.signal, isCurrent: async () => current };
    const owned = await services.projectModelsForAccount(request, context);
    expect(owned).toMatchObject({ status: 'success', groups: [{ connectionId: 'run-gateway', connectionName: 'Gateway',
      sourceAuthority: { connectionSecurityFingerprint: fixture.connectionSecurityFingerprint },
      rows: [{ descriptor: { id: 'example' } }],
    }] });
    expect(owned).not.toEqual(ambient);
    let ambientReads = 0;
    const foreignServices = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId,
      happyHomeDir: fixture.happyHomeDir, featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: () => { ambientReads++; return ambientSnapshot; },
      acquireRuntimeLease: async () => {
        const lease = fixture.gateway!.controller.tryAcquireRuntimeRegistry();
        if (!lease) throw new Error('Expected canonical registry lease');
        return lease;
      }, resolveManagedPurposeBindingIntent: ambientPurposes.resolveBindingIntent, modelSettingsMutation: unexpected,
    });
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: { token: 'run-account', encryption: null },
      snapshot: fixture.snapshot, serverHttpBaseUrl: 'https://requester-projection.invalid',
      machineAdmission: { actorAccountId: 'requester-a', custodianAccountId: 'worker-b' }, isCurrent: async () => current });
    const execute = createCliProviderActionExecuteV1({ credentials: operationContext.credentials,
      serverId: 'requester-home', serverHttpBaseUrl: operationContext.serverHttpBaseUrl, operationContext,
      projectModelsForAccount: (projection, actionContext) => foreignServices.projectModelsForAccount(projection, {
        ...context, getAccountSettingsSnapshot: operationContext.readSnapshot,
        signal: actionContext.signal ?? controller.signal, isCurrent: () => operationContext.isCurrent(actionContext.signal),
      }),
      callMachineAction: async () => foreignServices.projectModels(request, controller.signal, {
        machineAdmission: { actorAccountId: 'requester-a', custodianAccountId: 'worker-b', machineId: fixture.machineId,
          installationId: 'worker-installation', role: 'use', encryptionMode: 'plain' },
      }),
    });
    for (const actionId of ['providers.models.projection'] as const) {
      const selected = await execute({ actionId, input: { ...request, forceRefresh: undefined } },
      { serverId: 'requester-home', signal: controller.signal });
      expect(selected).toMatchObject({ ok: true, result: { status: 'success', groups: [{ connectionName: 'Gateway',
        rows: [{ descriptor: { id: 'example' } }] }] } });
      expect(ambientReads).toBe(0);
    }
    await expect(access(join(fixture.gateway.directory, 'gateway-started'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(services.projectModelsForAccount(request, { ...context, getAccountSettingsSnapshot: () => null }))
      .resolves.toMatchObject({ status: 'error', error: { code: 'provider_settings_invalid' } });
    current = false;
    await expect(services.projectModelsForAccount(request, context))
      .resolves.toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
    current = true;
    let releaseTransport = () => {};
    let transportStarted = () => {};
    const entered = new Promise<void>(resolve => { transportStarted = resolve; });
    const released = new Promise<void>(resolve => { releaseTransport = resolve; });
    const pausedPurposes = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
      selectTarget: unexpected, materializeAccount: unexpected, projectTargetAccounts: unexpected,
      assertTargetAccountMaterializable: unexpected,
      resolveTarget: async (target, signal) => {
        transportStarted();
        await released;
        signal.throwIfAborted();
        return target.kind === 'account' ? { account: target.account, displayName: 'Owning upstream' } : null;
      },
    });
    const pending = services.projectModelsForAccount(request, {
      ...context, resolveManagedPurposeBindingIntent: pausedPurposes.resolveBindingIntent,
    });
    await entered;
    current = false;
    releaseTransport();
    await expect(pending).resolves.toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
  } finally { await fixture.cleanup(); }
});

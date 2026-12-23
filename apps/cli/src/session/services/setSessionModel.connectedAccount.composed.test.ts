import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionOwnerCompatibilityViewV1, ProviderContributionV1Schema } from '@happier-dev/protocol';
import { resolveProviderConnectedAccountDeclarationsV1 } from '@happier-dev/protocol/providers/contributions';
import { resolveSessionModelSelectionFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { prepareDaemonProviderLaunch } from '@/daemon/spawn/prepareDaemonProviderLaunch';
import { prepareDaemonSpawnChildEnvironment } from '@/daemon/spawn/prepareDaemonSpawnChildEnvironment';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';

const { fetchSessionById, patchSessionMetadataEnvelopeTuple, fetchAccountEncryptionCurrentness } = vi.hoisted(() => ({
  fetchSessionById: vi.fn(), patchSessionMetadataEnvelopeTuple: vi.fn(), fetchAccountEncryptionCurrentness: vi.fn(),
}));
// Substitute only the Home's HTTP transport; selection, metadata CAS, catalog, admission and gateway remain real.
vi.mock('@/session/transport/http/sessionsHttp', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  fetchSessionById, fetchSessionByIdCompat: fetchSessionById, patchSessionMetadataEnvelopeTuple,
}));
vi.mock('@/api/client/accountEncryptionCurrentness', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/client/accountEncryptionCurrentness')>(), fetchAccountEncryptionCurrentness,
}));
import { setSessionModel } from './setSessionModel';

const purpose = { consumer: { pluginId: 'acme.shared-registry', localId: 'gateway' }, purpose: 'upstream' };
const accountModels: Readonly<Record<string, readonly string[]>> = {
  'first-account': ['shared', 'first-only'],
  'second-account': ['shared', 'second-only'],
};

it('runs a model chosen by id alone on the account the Session already uses, and refuses a model only another account has', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'session-account-model-' }, async ({ homeDir }) => {
    let accountOf: (capability: unknown) => string | null = () => null;
    const requestAccounts: (string | null)[] = [];
    const upstream = createServer((request, response) => {
      request.resume();
      requestAccounts.push(accountOf(request.headers['x-fixture-capability']));
      response.writeHead(200).end('answered');
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const address = upstream.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP Provider fixture');
    const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
      physicalGateway: true, sourceEnvelopeTransport: 'cpx-v1', upstreamUrl: `http://127.0.0.1:${address.port}/responses`,
      connectedAccountModels: [{ id: 'shared', name: 'Shared' }] });
    const gateway = fixture.gateway!;
    accountOf = capability => {
      const target = gateway.requestAuthRegistry.authenticate(capability)?.resolvePurposeUse(purpose)?.binding.target;
      return target?.kind === 'account' ? target.account.accountId : null;
    };
    const registry = { ...fixture.lease.registry, contributes: { ...fixture.lease.registry.contributes,
      providersByContributionKey: new Map([...fixture.lease.registry.contributes.providersByContributionKey].map(([key, row]) => {
        const definition = ProviderContributionV1Schema.parse({ ...row.definition,
          connectedAccounts: row.definition.connectedAccounts?.map(family => ({ ...family,
            catalogObservation: { agent: fixture.lease.registry.contributes.agentDefinitionsById.get(fixture.agentId)!.identity } })) });
        return [key, { ...row, definition,
          connectedAccountDeclarations: resolveProviderConnectedAccountDeclarationsV1({ identity: row.identity, definition }) }];
      })),
    } };
    const lease = { ...fixture.lease, registry };
    const catalogs = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId,
      acquireRuntimeLease: async () => lease, featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: () => fixture.snapshot,
      resolveManagedPurposeBindingIntentSelection: gateway.purposeBindingOwner.resolveBindingIntentSelection,
      modelSettingsMutation: async (): Promise<never> => { throw new Error('Unexpected catalog mutation'); },
      // The vendor's own model listing is the external boundary: each account has its own.
      invokeConnectedAccountNativeModels: async request => {
        const asked = JSON.stringify(request.params);
        const account = Object.keys(accountModels).find(id => asked.includes(`"${id}"`));
        if (!account) throw new Error('Expected an exact account listing');
        return { ok: true, result: { agentId: fixture.agentId, source: 'dynamic', supportsFreeform: false,
          availableModels: accountModels[account]!.map(id => ({ id, name: id })) } };
      },
    });
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'acme.shared-registry/accounts': { source: 'connected' as const, profileId: 'second-account' } } };
    const chosen = { source: 'connected_account' as const, purpose, endpointTemplateId: 'api',
      agentTargetKey: fixture.agentTargetKey, modelId: 'shared' };
    const converted = createSessionOwnerMetadataV1({ metadata: { flavor: fixture.agentId, connectedServices,
      modelSelectionIntentV2: { v: 2, updatedAt: 10, ref: chosen } } });
    if (!converted.ok) throw new Error(JSON.stringify(converted));
    fetchSessionById.mockResolvedValue({ id: 'cmwdryqwk00inmcwxg5822z0k', active: false, activeAt: 1,
      metadataLayoutVersion: 1, encryptionMode: 'plain', metadata: JSON.stringify({ v: 1 }), metadataVersion: 1,
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(converted.ownerMetadata), ownerMetadataVersion: 1,
      agentState: null, agentStateVersion: 0 });
    fetchAccountEncryptionCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    patchSessionMetadataEnvelopeTuple.mockResolvedValue({ success: true,
      sharedMetadata: { version: 2 }, ownerMetadata: { version: 2 }, agentState: { version: 1 } });
    const resources = createProviderLaunchResourceScope();
    const redaction = createProviderRedactionLease({ values: [] });
    const backendTarget = { kind: 'backend' as const, backendId: fixture.agentId };
    // The next start reads the choice the Session kept, exactly as the Home stored it.
    const changeAndPrepare = async (modelId: string) => {
      patchSessionMetadataEnvelopeTuple.mockClear();
      await expect(setSessionModel({ credentials: { token: 'fixture', encryption: null },
        idOrPrefix: 'cmwdryqwk00inmcwxg5822z0k', modelId })).resolves.toMatchObject({ ok: true, status: 'intent_updated' });
      const kept = resolveSessionModelSelectionFromMetadata(projectSessionOwnerCompatibilityViewV1({
        sharedMetadata: { v: 1 }, ownerMetadata: patchSessionMetadataEnvelopeTuple.mock.calls[0]?.[0]?.patch.ownerMetadata.v }), fixture.agentTargetKey);
      if (!kept) throw new Error('Expected a stored model choice');
      const prepared = await prepareDaemonProviderLaunch({
        options: { directory: homeDir, backendTarget, machineId: fixture.machineId, connectedServices },
        effectiveBackendTarget: backendTarget, catalogAgentId: fixture.agentId, modelSelection: kept,
        profileEnvironmentVariables: {}, daemonSpawnHooks: null, persistedProviderBinding: null,
        normalizedExistingSessionId: '', processEnv: {}, accountSettingsSnapshot: fixture.snapshot,
        providerRuntimeHomeDir: homeDir, resolveProvidersFeatureEnabled: () => true,
        resolveManagedPurposeBindingIntentSelection: gateway.purposeBindingOwner.resolveBindingIntentSelection,
        readModelProjection: (request, signal) => catalogs.projectModels(request, signal),
        pluginRuntimeLease: { currentRegistry: registry, acquire: async () => lease, release: async () => {} },
        launchResourceScope: resources });
      return { kept, prepared };
    };
    try {
      const other = await changeAndPrepare('first-only');
      expect.soft(other.prepared).toMatchObject({ ok: false,
        result: { errorDetail: { providerError: { code: 'provider_model_not_found' } } } });

      const { kept, prepared } = await changeAndPrepare('second-only');
      if (!prepared.ok || !prepared.managedPurpose) throw new Error('Expected the Session account to serve the new model');
      const child = await prepareDaemonSpawnChildEnvironment({
        options: { ...prepared.options, existingSessionId: 'changed-model-session' },
        effectiveModelSelection: kept, terminal: undefined, resolvedAgentId: fixture.agentId,
        profileEnvironmentVariables: {}, daemonSpawnHooks: null, pluginRuntimeRegistry: fixture.lease.registry,
        processEnv: {}, connectedServiceAuth: null, connectedServiceMaterializationIdentity: null,
        providerBindingAttempt: null, managedPurpose: prepared.managedPurpose,
        providerAgentTargetKey: prepared.agentTargetKey, providerDiagnosticRedactionLease: redaction,
        launchResourceScope: resources });
      if (!child.ok) throw new Error(JSON.stringify(child.result));
      expect(child.spawnEnvironment.providerBindingLaunchHandoff).toMatchObject({ providerBinding: {
        source: { kind: 'connected_account', account: { accountId: 'second-account' } }, model: { id: 'second-only' } } });
      const response = await fetch(child.extraEnvForChild.RUN_PROVIDER_URL + '/responses', { method: 'POST', headers: {
        authorization: 'Bearer ' + child.extraEnvForChild.RUN_PROVIDER_TOKEN, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'second-only', input: 'next message' }) });
      expect(await response.text()).toBe('answered');
      expect(requestAccounts).toEqual(['second-account']);
    } finally {
      await resources.retire();
      redaction.close();
      await fixture.cleanup();
      upstream.closeAllConnections();
      await new Promise<void>(resolve => upstream.close(() => resolve()));
    }
  });
});

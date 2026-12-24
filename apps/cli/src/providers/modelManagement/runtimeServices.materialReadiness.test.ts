import { afterEach, expect, it, vi } from 'vitest';
import { ProviderConnectionIdSchema, ProviderSettingsV1Schema, formatSharedSavedSecretRefV1,
  sealSavedSecretResourceStoredContentV1, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { openSelectedProviderCredentialsV1, projectSelectedProviderConnectionV1, selectProviderConnectionForActionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { createProviderProbeHttpClient } from '@/providers/probe/client';
import { logger } from '@/ui/logger';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { createProviderAccountOperationScope, createRuntimeProviderModelManagementServices } from './runtimeServices';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { resolveProviderContributionRegistryView } from '@/providers/registry/contributions';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import {
  beginActiveSavedSecretCatalogRefresh,
  getActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshotLifetimeToken,
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';

afterEach(() => { resetActiveAccountSettingsSnapshotForTests(); vi.restoreAllMocks(); });

it.each(['ready', 'temporarily_unavailable', 'selected-requester', 'missing-binding', 'no-grant', 'withheld'] as const)(
  'projects picker material readiness from its admitted %s snapshot instead of ambient Settings identity',
  async state => {
    const controller = createPluginReloadController();
    const fixture = await createManagedRunLaunchFixture({ controller,
      catalogModels: [{ id: 'openrouter/free', name: 'Free router' }],
      probeCatalog: true, requiredProbeCredential: state === 'missing-binding', manualModelPolicy: 'allowed',
    });
    try {
      const connectionId = ProviderConnectionIdSchema.parse('run-gateway');
      const registry = resolveProviderContributionRegistryView(fixture.contributes,
        fixture.lease.registry.generation, fixture.lease.registry.readPluginOccurrenceId);
      const external = ProviderSettingsV1Schema.parse({ ...fixture.providerSettings,
        connections: fixture.providerSettings.connections.map(connection => ({ ...connection, deployment: { kind: 'external' } })),
        machineGrants: [], accountGrants: [], secretBindingsByConnectionId: {
          [connectionId]: { account: { apiKey: formatSharedSavedSecretRefV1('picker-key') } },
        } });
      const resolved = resolveProviderConnectionForMachine({ connectionId, machineId: fixture.machineId,
        providerSettings: external, registry, dnsEvidenceByEndpointUrl: new Map([['https://example.test/v1', ['1.1.1.1']]]) });
      if (resolved.status !== 'resolved') throw new Error('Expected external Provider');
      const settings = ProviderSettingsV1Schema.parse({ ...external, accountGrants: [{ v: 1, connectionId,
        connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1 }] });
      // "All machines" means the requester's own; another person's Machine needs its own grant.
      const machineGrants = [{ v: 1, connectionId, machineId: fixture.machineId,
        connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
        endpointSetFingerprint: resolved.record.endpointSetFingerprint, confirmedAt: 1 }];
      setActiveAccountSettingsSnapshot({ ...fixture.snapshot,
        providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(settings).catalog },
        savedSecretCatalogState: 'ready', savedSecretResources: [{ resourceId: 'picker-key', ownerAccountId: 'owner',
          displayName: 'Picker key', kind: 'apiKey', encryptionMode: 'plain', revision: 1, materialStatus: 'ready',
          storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'picker-key', mode: 'plain',
            content: { v: 1, kind: 'apiKey', name: 'Picker key', value: 'synthetic-picker-material' } }) }] });
      let providersEnabled = true;
      let providerAdmissions = 0;
      const services = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId, registry,
        featureGate: { isEnabled: feature => {
          if (feature !== 'providers') return true;
          providerAdmissions += 1;
          return providersEnabled;
        } }, getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot,
        acquireRuntimeLease: async () => {
          providersEnabled = false;
          const lease = controller.tryAcquireRuntimeRegistry();
          if (!lease) throw new Error('Expected current runtime');
          return lease;
        }, resolveAddresses: async () => ['1.1.1.1'],
        modelSettingsMutation: async (): Promise<never> => { throw new Error('Unexpected mutation'); } });
      const captured = getActiveAccountSettingsSnapshot();
      if (!captured?.scopeKey) throw new Error('Expected admitted Account snapshot');
      const snapshot = { ...captured, savedSecretCatalogState: state === 'ready' || state === 'temporarily_unavailable' ? state : undefined };
      // Connected Account persistence and delivery are unused boundaries for
      // this external Saved Secret Provider; keep its purpose owner real.
      const unusedBoundary = async (): Promise<never> => { throw new Error('Unexpected Connected Account effect'); };
      const purposes = createConnectedAccountPurposeBindingOwner({
        store: { read: async () => ({ v: 1, bindings: [] }), update: unusedBoundary,
          subscribe: () => ({ dispose() {} }) },
        selectTarget: unusedBoundary, resolveTarget: unusedBoundary,
        materializeAccount: unusedBoundary, projectTargetAccounts: unusedBoundary,
        assertTargetAccountMaterializable: unusedBoundary,
      });
      expect(beginActiveSavedSecretCatalogRefresh({
        scopeKey: captured.scopeKey,
        lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
      })).toBe(true);
      expect(getActiveAccountSettingsSnapshot()?.settings).toBe(snapshot.settings);
      expect(getActiveAccountSettingsSnapshot()?.savedSecretCatalogState).toBe('temporarily_unavailable');

      const request = {
        machineId: fixture.machineId,
        agentTargetKey: fixture.agentTargetKey,
        sourceConnectionId: connectionId,
        mode: 'management' as const,
        refreshPolicy: 'current_only' as const,
      };
      const account = {
        getAccountSettingsSnapshot: () => snapshot,
        resolveManagedPurposeBindingIntent: purposes.resolveBindingIntent,
        isCurrent: () => true,
        signal: new AbortController().signal,
      };
      if (state !== 'ready' && state !== 'temporarily_unavailable') {
        const selected = projectSelectedProviderConnectionV1({
          snapshot: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(ProviderSettingsV1Schema.parse({
            ...settings,
            ...(state === 'missing-binding' ? { secretBindingsByConnectionId: {} } : {}),
            ...(state === 'no-grant' ? {} : { machineGrants }),
            manualModelsByConnectionId: state === 'no-grant' || state === 'withheld' ? {} : { [connectionId]: [{ id: 'guest-manual', addedAt: 1 }] },
          })).catalog },
          machineId: fixture.machineId, connectionId,
        });
        if (!selected) throw new Error('Expected selected requester connection');
        const operation = createInvocationSavedSecretOperationContextV1({
          credentials: { token: 'guest', encryption: null }, snapshot: null, settingsWithheld: true,
          selectedProviderConnection: selected, serverHttpBaseUrl: 'https://requester.invalid', isCurrent: async () => true,
          machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner', role: 'use' },
        });
        if (state === 'no-grant' || state === 'withheld') {
          const scope = createProviderAccountOperationScope({
            ...account, savedSecretOperationContext: operation, getAccountSettingsSnapshot: operation.readSnapshot,
          });
          for (const read of [scope, { ...scope, forceRefresh: true as const }]) expect(await services.models(
            { machineId: fixture.machineId, connectionId }, account.signal, read)).toMatchObject({ status: 'error', error: state === 'no-grant'
            ? { code: 'provider_not_enabled_on_machine' }
            : { code: 'provider_secret_unavailable', savedSecretReason: 'reference_unavailable' } });
          return;
        }
        const guest = { ...account, savedSecretOperationContext: operation, getAccountSettingsSnapshot: operation.readSnapshot };
        await expect(services.projectModelsForAccount({ ...request, sourceConnectionId: ProviderConnectionIdSchema.parse('owner-only') },
          guest)).resolves.toMatchObject({ status: 'error', error: { code: 'provider_authorization_changed' } });
        const result = await services.projectModelsForAccount(request, guest);
        expect(result).toMatchObject({ status: 'success',
          refreshFailures: [{ connectionId, error: { code: state === 'missing-binding' ? 'provider_secret_missing' : 'provider_secret_unavailable' } }] });
        if (result.status !== 'success') throw new Error(result.error.code);
        expect(result.groups.flatMap(group => group.rows)).toContainEqual(expect.objectContaining({
          ref: expect.objectContaining({ modelId: 'guest-manual' }), confidence: 'manual', loadState: 'unknown',
        }));
        return;
      }
      const result = await services.projectModelsForAccount(request, account);
      expect(result.status).toBe('success');
      if (result.status !== 'success') throw new Error(result.error.code);
      if (state === 'ready') {
        // Current-only discovery need not have a vendor observation yet, but
        // material readiness must agree with the admitted snapshot.
        expect(result.refreshFailures ?? []).toEqual([]);
      } else {
        expect(result.refreshFailures).toEqual([expect.objectContaining({
          error: expect.objectContaining({ code: 'provider_secret_unavailable', action: 'retry', savedSecretReason: 'reference_unavailable' }),
        })]);
      }
      expect(providerAdmissions).toBe(1);
      await expect(services.projectModelsForAccount(request, account)).resolves.toMatchObject({
        status: 'error', error: { code: 'provider_feature_disabled' },
      });
      expect(providerAdmissions).toBe(2);
    } finally {
      await fixture.cleanup();
    }
  },
);

it('tests a guest\'s unsaved Provider with the connection and key they sent, reading nothing of the computer\'s owner', async () => {
  const connectionId = ProviderConnectionIdSchema.parse('pc_unsaved');
  const savedSecretId = formatSharedSavedSecretRefV1('guest-key');
  const input = { kind: 'draft' as const, draftConnectionId: connectionId, machineId: 'friend', savedSecretId,
    template: normalizeCustomProviderTemplateV1({ name: 'Mine', protocol: 'openai-chat', baseUrl: 'https://gateway.example/v1', credentialStyle: 'bearer', catalog: 'probe' }) };
  const selection = selectProviderConnectionForActionV1({ connectionId, machineId: 'friend', input,
    snapshot: { status: 'ready', revision: 'absent', catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } });
  if (!selection.ok) throw new Error(selection.error.code);
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected effect'); };
  const authorizations: unknown[] = [];
  let respond = (_authorization: unknown): { status: number; body: unknown } => ({ status: 200, body: { data: [{ id: 'model-a' }] } });
  const services = createRuntimeProviderModelManagementServices({ machineId: 'friend', featureGate: { isEnabled: () => true },
    getAccountSettingsSnapshot: () => { throw new Error('Read the owner\'s Account'); },
    acquireRuntimeLease: unexpected, modelSettingsMutation: unexpected, resolveAddresses: async () => ['1.1.1.1'],
    client: createProviderProbeHttpClient({ resolveAddresses: async () => ['1.1.1.1'], transport: async request => {
      authorizations.push(request.headers.authorization);
      const { status, body } = respond(request.headers.authorization);
      return { status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(body)) };
    } }) });
  const test = async (value: string | null) => {
    const operation = createInvocationSavedSecretOperationContextV1({ credentials: { token: 'guest', encryption: null }, snapshot: null, settingsWithheld: true,
      selectedProviderConnection: await openSelectedProviderCredentialsV1(selection, async () => value),
      serverHttpBaseUrl: 'https://requester.invalid', isCurrent: async () => true,
      machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner', role: 'use' } });
    return services.probeForAccount(input, { savedSecretOperationContext: operation, getAccountSettingsSnapshot: operation.readSnapshot,
      resolveManagedPurposeBindingIntent: unexpected, isCurrent: () => true, signal: new AbortController().signal });
  };
  await expect(test('guest-value')).resolves.toMatchObject({ status: 'success', models: [{ id: 'model-a' }] });
  expect(authorizations).toEqual(['Bearer guest-value']);
  await expect(test(null)).resolves.toMatchObject({ status: 'error', error: { code: 'provider_secret_missing' } });
  expect(authorizations).toHaveLength(1);
  // A model server that repeats the key, or a transport error that names it, leaves it in no answer and no log.
  const logs = (['debug', 'info', 'warn', 'warnLocalFile'] as const).map(level => vi.spyOn(logger, level));
  const refusals = [(key: unknown) => ({ status: 401, body: { error: { message: `Incorrect key ${key}` } } }),
    (key: unknown): never => { throw new Error(`connect failed for ${key}`); }];
  for (const refuse of refusals) {
    respond = refuse;
    const failed = await test('guest-value');
    expect(failed).toMatchObject({ status: 'error' });
    expect(JSON.stringify(failed)).not.toContain('guest-value');
  }
  expect(authorizations).toHaveLength(3);
  expect(JSON.stringify(logs.map(log => log.mock.calls.map(call => call.map(entry => entry instanceof Error ? `${entry.message} ${entry.stack}` : entry)))))
    .not.toContain('guest-value');
});

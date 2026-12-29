import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import {
  ProviderConnectionIdSchema,
  ProviderSettingsV1Schema,
  formatSharedSavedSecretRefV1,
  sealSavedSecretResourceStoredContentV1,
  splitProviderSettingsV1,
} from '@happier-dev/protocol';
import { TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams';
import * as persistence from '@/persistence';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { resolveProviderContributionRegistryView } from '@/providers/registry/contributions';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import {
  withdrawActiveSavedSecretCatalog,
  getActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshotLifetimeToken,
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createRuntimeProviderModelManagementServices } from './runtimeServices';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetActiveAccountSettingsSnapshotForTests();
});

it('reads a Team Provider source whose Saved Secret catalog an overlapping refresh withdrew', async () => {
  const controller = createPluginReloadController();
  const fixture = await createManagedRunLaunchFixture({
    controller,
    catalogModels: [{ id: 'openrouter/free', name: 'Free router' }],
    probeCatalog: true,
    includeBundledDeclarations: true,
  });
  try {
    const connectionId = ProviderConnectionIdSchema.parse('run-gateway');
    const registry = resolveProviderContributionRegistryView(
      fixture.contributes,
      fixture.lease.registry.generation,
      fixture.lease.registry.readPluginOccurrenceId,
    );
    const external = ProviderSettingsV1Schema.parse({
      ...fixture.providerSettings,
      connections: fixture.providerSettings.connections.map((connection) => ({
        ...connection,
        deployment: { kind: 'external' },
      })),
      machineGrants: [],
      accountGrants: [],
      secretBindingsByConnectionId: {
        [connectionId]: {
          account: { apiKey: formatSharedSavedSecretRefV1('source-key') },
        },
      },
    });
    const resolved = resolveProviderConnectionForMachine({
      connectionId,
      machineId: fixture.machineId,
      providerSettings: external,
      registry,
      dnsEvidenceByEndpointUrl: new Map([
        ['https://example.test/v1', ['1.1.1.1']],
      ]),
    });
    if (resolved.status !== 'resolved')
      throw new Error('Expected external Provider');
    const settings = ProviderSettingsV1Schema.parse({
      ...external,
      accountGrants: [
        {
          v: 1,
          connectionId,
          connectionSecurityFingerprint:
            resolved.record.connectionSecurityFingerprint,
          confirmedAt: 1,
        },
      ],
    });
    const catalog = splitProviderSettingsV1(settings).catalog;
    const token = 'provider-source-admission-account';
    const scopeKey = resolveAccountSettingsScopeKeyForToken(token);
    const resource = {
      resourceId: 'source-key',
      ownerAccountId: 'owner',
      displayName: 'Source key',
      kind: 'apiKey' as const,
      encryptionMode: 'plain' as const,
      revision: 1,
      materialStatus: 'ready' as const,
      storedContent: sealSavedSecretResourceStoredContentV1({
        resourceId: 'source-key',
        mode: 'plain',
        content: {
          v: 1,
          kind: 'apiKey',
          name: 'Source key',
          value: 'synthetic-source-material',
        },
      }),
    };
    // The Home reads are the system boundary; the Account catalog admission above them is real.
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({
      token,
      encryption: null,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              features: { teams: { enabled: true } },
              capabilities: {},
            }),
          ),
      ),
    );
    const materials = {
      status: 200,
      data: {
        resources: [
          {
            resourceId: resource.resourceId,
            encryptionMode: 'plain',
            recipientEnvelope: null,
            storedContent: resource.storedContent,
            entry: {
              ref: formatSharedSavedSecretRefV1(resource.resourceId),
              source: 'shared_resource',
              relationship: 'recipient',
              name: resource.displayName,
              kind: 'apiKey',
              ownerAccountId: resource.ownerAccountId,
              revision: resource.revision,
              materialStatus: 'ready',
              capabilities: {
                use: true,
                rename: false,
                rotate: false,
                manageAccess: false,
                delete: false,
              },
            },
          },
        ],
      },
    };
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness')
        return {
          status: 200,
          data: {
            mode: 'plain',
            version: 1,
            settingsVersion: 1,
            signingKeyFingerprint: null,
            contentKeyFingerprint: null,
            updatedAt: 1,
          },
        };
      if (path === '/v1/account/entity-rows/provider-connections')
        return {
          status: 200,
          data: {
            status: 'present',
            revision: 1,
            content: { t: 'plain', v: catalog },
          },
        };
      if (path === '/v2/account/settings')
        return {
          status: 200,
          data: { version: 1, content: { t: 'plain', v: {} } },
        };
      if (path === '/v2/account/settings/history')
        return { status: 200, data: { snapshots: [] } };
      return emptyAccountSettingsHistoryCaptureResponse(path) ?? materials;
    });
    setActiveAccountSettingsSnapshot({
      ...fixture.snapshot,
      scopeKey,
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog },
      savedSecretCatalogState: 'ready',
      savedSecretResources: [resource],
    });
    const services = createRuntimeProviderModelManagementServices({
      machineId: fixture.machineId,
      registry,
      featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot,
      acquireRuntimeLease: async () => {
        const lease = controller.tryAcquireRuntimeRegistry();
        if (!lease) throw new Error('Expected current runtime');
        return lease;
      },
      resolveAddresses: async () => ['1.1.1.1'],
      modelSettingsMutation: async (): Promise<never> => {
        throw new Error('Unexpected mutation');
      },
    });

    // Another operation's read the Home refused withdraws the shared catalog.
    expect(
      withdrawActiveSavedSecretCatalog({
        scopeKey,
        lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
      }),
    ).toBe(true);
    expect(getActiveAccountSettingsSnapshot()?.savedSecretCatalogState).toBe(
      'temporarily_unavailable',
    );

    // A member's start asks this computer for the models behind the Team key.
    const projection = () => services.projectModels({
      machineId: fixture.machineId,
      agentTargetKey: 'agent:happier.agent.pi/pi',
      sourceCatalog: true,
      refreshPolicy: 'current_only',
      providerConnection: {
        connectionId,
        expectedConnectionSecurityFingerprint:
          resolved.record.connectionSecurityFingerprint,
      },
    });
    for (const projected of await Promise.all(Array.from({ length: 25 }, projection))) {
      expect(projected.status === 'error' ? projected.error : null).toBeNull();
    }

    withdrawActiveSavedSecretCatalog({
      scopeKey,
      lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
    });
    const source = await services.readSourceModelCatalogs({
      machineId: fixture.machineId,
      refreshPolicy: 'current_only',
      source: TeamCredentialSourceBindingV1Schema.parse({
        v: 1,
        kind: 'provider_connection',
        connectionId,
        connectionSecurityFingerprint:
          resolved.record.connectionSecurityFingerprint,
        credentialSlotId: 'apiKey',
      }),
    });
    // A refusal names its typed cause instead of hiding it behind a status mismatch.
    expect(source.status === 'error' ? source.error : null).toBeNull();
    expect(source).toMatchObject({ status: 'success' });
  } finally {
    await fixture.cleanup();
  }
});

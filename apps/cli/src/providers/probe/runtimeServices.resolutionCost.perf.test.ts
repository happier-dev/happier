import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AccountSettingsSchema,
  DEFAULT_PROVIDER_SETTINGS_V1,
  ProviderConnectionIdSchema,
  ProviderContributionV1Schema,
  ProviderSettingsV1Schema,
  splitProviderSettingsV1,
  type ProviderRuntimeStateFileV1,
  type ProviderSettingsV1,
} from '@happier-dev/protocol';

import type { ResolvedProviderContribution } from '@/plugins/projection/registry/types';
import { describeProviderConnections } from '@/providers/connections/service/describe';
import type { ProviderConnectionServiceDeps, ProviderConnectionServiceSnapshot } from '@/providers/connections/service/types';
import * as providerContributions from '@/providers/registry/contributions';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import * as providerRegistryResolve from '@/providers/registry/resolve';
import * as providerSpawnResolve from '@/providers/spawn/resolve';
import * as providerRuntimeCredential from '@/providers/spawn/runtimeCredential';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createSavedSecretMaterializerFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';

import { createProviderProbeHttpClient } from './client';
import { createRuntimeProviderServices } from './runtimeServices';

const temporaryPaths: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const machineId = 'machine-a';
const contributionKey = 'acme.probe/probe';
const definition = ProviderContributionV1Schema.parse({
  v: 1,
  id: 'probe',
  name: 'Probe provider',
  kind: 'cloud',
  endpointTemplates: [{
    id: 'chat',
    protocol: 'openai-chat',
    baseUrl: 'https://models.example/v1',
    capabilities: {
      streaming: 'supported',
      toolRoundTrips: 'unknown',
      statefulResponses: 'unknown',
      reasoningControls: 'unknown',
    },
  }],
  catalog: {
    source: 'probe',
    manualModelPolicy: 'allowed',
    probes: [{ endpointTemplateId: 'chat', path: '/models', parser: 'openai-models' }],
  },
});
const contribution: ResolvedProviderContribution = {
  provenance: 'external',
  source: { kind: 'path' },
  pluginId: 'acme.probe',
  identity: { pluginId: 'acme.probe', localId: 'probe' },
  definition,
};
const registry = { providersByContributionKey: new Map([[contributionKey, contribution]]) };
const dnsEvidence = new Map([['https://models.example/v1', ['1.1.1.1'] as const]]);

function buildAuthorizedSettings(connectionIds: readonly string[]): ProviderSettingsV1 {
  const base = ProviderSettingsV1Schema.parse({
    ...DEFAULT_PROVIDER_SETTINGS_V1,
    connections: connectionIds.map((id, index) => ({
      v: 1,
      id: ProviderConnectionIdSchema.parse(id),
      source: { kind: 'contribution', contributionKey },
      role: index === 0 ? 'default' : 'named',
      displayName: `Probe ${index + 1}`,
      displayNameMode: 'custom',
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    })),
  });
  const accountGrants = connectionIds.map((id) => {
    const resolved = resolveProviderConnectionForMachine({
      connectionId: id,
      machineId,
      providerSettings: base,
      registry,
      dnsEvidenceByEndpointUrl: dnsEvidence,
    });
    if (resolved.status !== 'resolved') throw new Error(`Expected resolved connection for ${id}`);
    return {
      v: 1 as const,
      connectionId: ProviderConnectionIdSchema.parse(id),
      connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint,
      confirmedAt: 1,
    };
  });
  return ProviderSettingsV1Schema.parse({ ...base, accountGrants });
}

function buildSnapshot(providerSettings: ProviderSettingsV1): ActiveAccountSettingsSnapshot {
  const { catalog, defaults } = splitProviderSettingsV1(providerSettings);
  return {
    source: 'cache',
    settings: AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: defaults }),
    providerConnectionsCatalog: { status: 'ready', revision: 1, catalog },
    settingsVersion: 1,
    loadedAtMs: 1,
    settingsSecretsReadKeys: [],
    scopeKey: resolveAccountSettingsScopeKeyForToken('provider-resolution-cost-account'),
  };
}

describe('provider describe and probe resolution cost contracts', () => {
  it('computes modelNameCatalog once and indexes runtimeState per connection across N=6 authorized connections in describeProviderConnections', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-provider-describe-cost-'));
    temporaryPaths.push(happyHomeDir);
    const connectionIds = [1, 2, 3, 4, 5, 6].map((index) => `pc_conn_${index}`);
    const settings = buildAuthorizedSettings(connectionIds);
    const snapshot = buildSnapshot(settings);
    const services = createRuntimeProviderServices({
      machineId,
      happyHomeDir,
      registry,
      getAccountSettingsSnapshot: () => snapshot,
      featureGate: { isEnabled: () => true },
      resolveAddresses: async () => ['1.1.1.1'],
      client: createProviderProbeHttpClient({
        resolveAddresses: async () => ['1.1.1.1'],
        transport: async () => ({
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from('{"data":[{"id":"model-a"},{"id":"model-b"}]}'),
        }),
      }),
    });

    // Seed real canonical runtimeState rows for all 6 connections via the real probe owner.
    for (const id of connectionIds) {
      const probed = await services.probe({ machineId, connectionId: id }, 'manual_refresh');
      expect(probed).toMatchObject({ status: 'success' });
    }

    const observedStatesByConnectionId = new Map<string, ProviderRuntimeStateFileV1>();
    const nameCatalogReads = vi.spyOn(providerContributions, 'readProviderModelNameCatalog');
    const storeReads = vi.spyOn(services.runtimeStore, 'read');

    const serviceSnapshot: ProviderConnectionServiceSnapshot = {
      accountSettingsScopeKey: snapshot.scopeKey,
      accountSettings: snapshot.settings,
      rawAccountSettings: {},
      savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(snapshot),
      providerSettings: settings,
      registry,
      savedSecretResources: snapshot.savedSecretResources,
    };
    const deps: ProviderConnectionServiceDeps = {
      machineId,
      featureGate: { isEnabled: () => true },
      loadSnapshot: async () => serviceSnapshot,
      updateProviderSettings: async () => settings,
      collectDnsEvidence: async () => dnsEvidence,
      collectDnsEvidenceForConnections: async ({ connectionIds, onConnectionResolved }) => {
        for (const id of connectionIds) onConnectionResolved(id, { evidence: dnsEvidence });
        return new Map(connectionIds.map(id => [id, dnsEvidence] as const));
      },
      resolveConnection: ({ providerSettings, connectionId: id, machineId: mId, registry: reg, dnsEvidence: dns }) =>
        resolveProviderConnectionForMachine({
          providerSettings,
          connectionId: id,
          machineId: mId,
          registry: reg,
          dnsEvidenceByEndpointUrl: dns,
        }),
      runtimeSummary: async (summaryInput) => {
        const result = await services.summary({
          ...summaryInput,
          readRuntimeState: summaryInput.readRuntimeState
            ? async (read) => {
                const state = await summaryInput.readRuntimeState!(read);
                observedStatesByConnectionId.set(summaryInput.connectionId, state);
                return state;
              }
            : undefined,
        });
        if (result.status === 'error') throw result.error;
        return { summary: result.summary, probeObservationIdentity: result.probeObservationIdentity };
      },
      now: () => 1000,
    };

    const described = await describeProviderConnections(deps, { machineId }, serviceSnapshot);
    expect(described.status).toBe('success');
    if (described.status !== 'success') throw new Error('Expected describe success');
    expect(described.connections).toHaveLength(6);
    for (const view of described.connections) {
      expect(view.runtime).toMatchObject({ health: 'available', modelCount: 2 });
    }

    // Cost contract 1: modelNameCatalog is computed once for the whole description, not N times.
    expect(nameCatalogReads).toHaveBeenCalledTimes(1);
    // Cost contract 2: runtimeState is read once and indexed per connection (O(N), not O(N^2)).
    expect(storeReads).toHaveBeenCalledTimes(1);
    for (const id of connectionIds) {
      const state = observedStatesByConnectionId.get(id);
      expect(state?.endpointHealth).toHaveLength(1);
      expect(state?.catalogs).toHaveLength(1);
      expect(state?.endpointHealth[0]?.key.connectionId).toBe(id);
      expect(state?.catalogs[0]?.key.connectionId).toBe(id);
    }
  });

  it('resolves connection context and admits saved secrets once per models(), probe(), and standalone summary() call', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-provider-probe-cost-'));
    temporaryPaths.push(happyHomeDir);
    const connectionId = 'pc_single';
    const summaryConnectionId = 'pc_summary';
    const settings = buildAuthorizedSettings([connectionId, summaryConnectionId]);
    const snapshot = buildSnapshot(settings);
    let transportCalls = 0;
    const services = createRuntimeProviderServices({
      machineId,
      happyHomeDir,
      registry,
      getAccountSettingsSnapshot: () => snapshot,
      featureGate: { isEnabled: () => true },
      resolveAddresses: async () => ['1.1.1.1'],
      client: createProviderProbeHttpClient({
        resolveAddresses: async () => ['1.1.1.1'],
        transport: async () => {
          transportCalls += 1;
          return {
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: Buffer.from('{"data":[{"id":"probed-model"}]}'),
          };
        },
      }),
    });

    const resolveConnectionSpy = vi.spyOn(providerRegistryResolve, 'resolveProviderConnectionForMachineFromSettingsRead');
    const admitSecretSpy = vi.spyOn(providerRuntimeCredential, 'admitRuntimeProviderSavedSecret');
    const probeAuthSpy = vi.spyOn(providerSpawnResolve, 'resolveProviderProbeAuthorization');

    // 1. Cold models() with demand refresh: 1 connection context resolution + 2 probe authorizations
    //    (each calling resolveProviderConnectionForMachineFromSettingsRead once, so 3 total instead of 6),
    //    and 1 saved-secret admission instead of 2.
    const modelsResult = await services.models({ machineId, connectionId });
    expect(modelsResult).toMatchObject({ status: 'success', models: [{ id: 'probed-model' }] });
    expect(resolveConnectionSpy).toHaveBeenCalledTimes(3);
    expect(admitSecretSpy).toHaveBeenCalledTimes(1);
    expect(probeAuthSpy).toHaveBeenCalledTimes(2);

    // 2. Explicit forceRefresh models(): same single resolution & single saved-secret admission (3 total instead of 6).
    resolveConnectionSpy.mockClear();
    admitSecretSpy.mockClear();
    probeAuthSpy.mockClear();
    const refreshedResult = await services.models({ machineId, connectionId }, undefined, { forceRefresh: true });
    expect(refreshedResult).toMatchObject({ status: 'success', models: [{ id: 'probed-model' }] });
    expect(resolveConnectionSpy).toHaveBeenCalledTimes(3);
    expect(admitSecretSpy).toHaveBeenCalledTimes(1);
    expect(probeAuthSpy).toHaveBeenCalledTimes(2);

    // 3. Explicit probe(): 1 connection context resolution + 2 probe authorizations (3 total instead of 4).
    resolveConnectionSpy.mockClear();
    admitSecretSpy.mockClear();
    probeAuthSpy.mockClear();
    const probeResult = await services.probe({ machineId, connectionId }, 'manual_refresh');
    expect(probeResult).toMatchObject({ status: 'success', models: [{ id: 'probed-model' }] });
    expect(resolveConnectionSpy).toHaveBeenCalledTimes(3);
    expect(admitSecretSpy).toHaveBeenCalledTimes(1);
    expect(probeAuthSpy).toHaveBeenCalledTimes(2);

    // 4. Standalone summary() triggering background detail_open refresh on a fresh connection:
    //    1 connection context resolution + 2 probe authorizations (3 total instead of 5)
    //    and 1 saved-secret admission instead of 2.
    const beforeSummaryTransport = transportCalls;
    resolveConnectionSpy.mockClear();
    admitSecretSpy.mockClear();
    probeAuthSpy.mockClear();
    const summaryResult = await services.summary({ machineId, connectionId: summaryConnectionId });
    expect(summaryResult).toMatchObject({ status: 'success' });
    await vi.waitFor(() => {
      expect(transportCalls).toBe(beforeSummaryTransport + 1);
    });
    expect(resolveConnectionSpy).toHaveBeenCalledTimes(3);
    expect(admitSecretSpy).toHaveBeenCalledTimes(1);
    expect(probeAuthSpy).toHaveBeenCalledTimes(2);
  });
});

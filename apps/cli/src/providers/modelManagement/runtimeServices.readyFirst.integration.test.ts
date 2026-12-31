import '../../../../ui/sources/dev/vitestSetup';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_PROVIDER_SETTINGS_V1, ProviderConnectionIdSchema, ProviderContributionV1Schema,
  ProviderSettingsV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { resolveProviderConnectedAccountDeclarationsV1 } from '@happier-dev/protocol/providers/contributions';
import { DaemonProviderModelProjectionRequestV1Schema } from '@happier-dev/protocol/rpc/providers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { createProviderProbeHttpClient } from '@/providers/probe/client';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { resolveProviderContributionRegistryView } from '@/providers/registry/contributions';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createRuntimeProviderModelManagementServices } from './runtimeServices';

import { createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary,
  installBundledProviderDeclarationsRpcBoundary } from '../../../../ui/sources/dev/testkit/harness/providerSettingsHarness';
import { createMachineFixture } from '../../../../ui/sources/dev/testkit/fixtures/machineFixtures';
import { loadSyncSingletonForTests } from '../../../../ui/sources/dev/testkit/harness/syncSingletonLoader';
import { act, renderHook } from '../../../../ui/sources/dev/testkit/hooks/renderHook';
import { standardCleanup } from '../../../../ui/sources/dev/testkit/cleanup/standardCleanup';
import { presentProviderModelRow } from '../../../../ui/sources/providers/models/presentProviderModelRow';

const rpc = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { useProviderModelProjection } = await import('../../../../ui/sources/providers/hooks/useProviderModelProjection');
await loadSyncSingletonForTests();

afterEach(async () => {
  standardCleanup();
  await account.reset();
  rpc.reset();
  resetActiveAccountSettingsSnapshotForTests();
});

const cases = ['cold saved', 'warm saved', 'accounts', 'saved and account', 'pool', 'stale account'] as const;
type Scenario = typeof cases[number];
const readyService = { pluginId: 'acme.shared-registry', localId: 'accounts' };
const slowService = { pluginId: 'acme.shared-registry', localId: 'unreadable' };
const slowTarget = { kind: 'account' as const, account: { service: slowService, accountId: 'unreadable-account' } };

async function openPicker(scenario: Scenario, wait: () => Promise<void>, guest = false) {
  const vendorReads: string[] = [];
  const homeReads: string[] = [];
  const nativeCatalogReads: string[] = [];
  const entered = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<void>();
  let released = false;
  let waiting: Promise<void> | undefined;
  const hold = () => waiting ??= (async () => {
    entered.resolve();
    await wait();
    released = true;
  })();
  const fixture = await createManagedRunLaunchFixture({
    physicalGateway: true, requiredCapabilities: {},
    connectedAccountModels: [{ id: 'ready-model', name: 'Ready model' }],
    resolveAccountTarget: async target => {
      const service = target.kind === 'account' ? target.account.service : target.service;
      homeReads.push(service.localId);
      return target.kind === 'account'
        ? { account: target.account, displayName: 'Ready account' }
        : { account: { service, accountId: 'pool-member' }, group: { groupId: target.groupId, generation: 1 }, displayName: 'Ready pool' };
    },
  });
  const contributes = fixture.lease.registry.contributes;
  const providersByContributionKey = new Map(contributes.providersByContributionKey);
  const gateway = providersByContributionKey.get('acme.shared-registry/gateway')!;
  const catalogObservation = { agent: contributes.agentDefinitionsById.get(fixture.agentId)!.identity };
  const definition = ProviderContributionV1Schema.parse({ ...gateway.definition,
    connectedAccounts: [...(gateway.definition.connectedAccounts ?? []).map(declaration => scenario === 'stale account'
      ? { ...declaration, catalogObservation } : declaration), {
      purpose: 'unreadable-upstream', service: slowService, endpointTemplateIds: ['api'],
      catalogObservation,
    }],
  });
  providersByContributionKey.set('acme.shared-registry/gateway', { ...gateway, definition,
    connectedAccountDeclarations: resolveProviderConnectedAccountDeclarationsV1({ identity: gateway.identity, definition }),
  });
  const lease = { ...fixture.lease, registry: { ...fixture.lease.registry, contributes: { ...contributes, providersByContributionKey } } };
  const registry = resolveProviderContributionRegistryView(lease.registry.contributes,
    lease.registry.generation, lease.registry.readPluginOccurrenceId);
  const addresses = ['93.184.216.34'];
  const hasSaved = scenario === 'cold saved' || scenario === 'warm saved' || scenario === 'saved and account';
  const savedIds = !hasSaved ? [] : scenario === 'saved and account' ? ['ready'] : ['ready', 'slow'];
  const evidence = new Map(savedIds.map(id => [`https://${id}.example/v1`, addresses]));
  const ungranted = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
    connections: savedIds.map(id => ({
      v: 1, id, role: 'named', displayName: id, displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1,
      source: { kind: 'custom', template: {
        v: 1, name: id, endpointTemplates: [{ id: 'responses', protocol: 'openai-responses', baseUrl: `https://${id}.example/v1`,
          capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        catalog: { source: 'probe', manualModelPolicy: 'catalog-only',
          probes: [{ endpointTemplateId: 'responses', path: '/models', parser: 'openai-models' }] },
      } },
    })),
  });
  const settings = ProviderSettingsV1Schema.parse({ ...ungranted, accountGrants: savedIds.map(id => {
    const resolved = resolveProviderConnectionForMachine({ connectionId: ProviderConnectionIdSchema.parse(id),
      machineId: fixture.machineId, providerSettings: ungranted, registry, dnsEvidenceByEndpointUrl: evidence });
    if (resolved.status !== 'resolved') throw new Error('Expected fixture connection to resolve');
    return { v: 1, connectionId: id, connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1 };
  }) });
  const catalog = splitProviderSettingsV1(settings).catalog;
  const snapshot = { ...fixture.snapshot, scopeKey: resolveAccountSettingsScopeKeyForToken('ready-picker-test'),
    providerConnectionsCatalog: { status: 'ready' as const, revision: 1, catalog } };
  setActiveAccountSettingsSnapshot(snapshot);
  const resolveAddresses = async (hostname: string) => {
    if (hostname === 'slow.example' && scenario === 'warm saved' && !priming) await hold();
    return addresses;
  };
  let priming = scenario === 'warm saved';
  const client = createProviderProbeHttpClient({ resolveAddresses, transport: async request => {
    const source = new URL(request.url).hostname.split('.')[0]!;
    vendorReads.push(source);
    if (source === 'slow' && !priming) {
      await hold();
      throw new Error('Fixture catalog unavailable');
    }
    return { status: 200, headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ data: [{ id: source + '-model' }] })) };
  } });
  // Each socket invocation takes a fresh lease, as the daemon does in production.
  const services = createRuntimeProviderModelManagementServices({
    machineId: fixture.machineId, happyHomeDir: fixture.happyHomeDir, registry, resolveAddresses, client,
    featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => snapshot,
    acquireRuntimeLease: async () => {
      const runtimeLease = fixture.gateway!.controller.tryAcquireRuntimeRegistry();
      if (!runtimeLease) throw new Error('Expected a live fixture registry');
      return { ...runtimeLease, registry: lease.registry };
    },
    resolveManagedPurposeBindingIntentSelection: fixture.gateway!.purposeBindingOwner.resolveBindingIntentSelection,
    invokeConnectedAccountNativeModels: async ({ params }) => {
      const connectedServices = (params as { connectedServices: { bindingsByServiceId: Record<string, unknown> } }).connectedServices;
      const serviceKey = Object.keys(connectedServices.bindingsByServiceId)[0]!;
      nativeCatalogReads.push(serviceKey);
      if (serviceKey === 'acme.shared-registry/unreadable') {
        await hold();
        return { ok: false };
      }
      return { ok: true, result: {
        agentId: fixture.agentId, source: 'dynamic', observedAt: 1, refreshError: true,
        availableModels: [{ id: 'ready-model', name: 'Ready model' }], supportsFreeform: false,
      } };
    },
    modelSettingsMutation: async (): Promise<never> => { throw new Error('Unexpected mutation'); },
  });
  const connectedServices = {
    v: 2 as const, bindingsByServiceId: {
      ...(!savedIds.includes('slow') ? { 'acme.shared-registry/unreadable': {
        source: 'connected' as const, selection: 'profile' as const, profileId: 'unreadable-account',
      } } : {}),
      ...(scenario === 'accounts' || scenario === 'pool' || scenario === 'stale account' ? { 'acme.shared-registry/accounts': scenario === 'pool'
        ? { source: 'connected' as const, selection: 'group' as const, groupId: 'own-pool' }
        : { source: 'connected' as const, selection: 'profile' as const, profileId: 'ready-account' } } : {}),
    },
  };
  if (priming) {
    await services.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse({
      machineId: fixture.machineId, agentTargetKey: fixture.agentTargetKey, mode: 'picker',
    }));
    priming = false;
    vendorReads.length = 0;
  }
  const machine = createMachineFixture({ id: fixture.machineId, activeAt: Date.now() });
  const pickedMachine = guest ? createMachineFixture({ id: 'foreign-machine', activeAt: Date.now(), isShared: true,
    accessClass: 'full', installationId: 'foreign-installation',
    access: { custodian: { accountId: 'foreign-custodian', displayName: 'Machine owner' },
      role: 'use', resourceMode: 'plain', accessState: 'ready' },
  }) : machine;
  const machines = guest ? [pickedMachine, machine] : [machine];
  rpc.state.machines.push(...machines);
  installBundledProviderDeclarationsRpcBoundary(rpc);
  const { serverId } = await account.restore({ catalog, waivedActions: ['providers.models.refresh'], machines });
  const requests: Array<{ machineId: string; forceRefresh?: true }> = [];
  const responses: unknown[] = [];
  rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, async request => {
    const input = DaemonProviderModelProjectionRequestV1Schema.parse(request.payload);
    requests.push({ machineId: request.machineId, ...(input.forceRefresh ? { forceRefresh: true } : {}) });
    const response = await services.projectModels(input, undefined, { sendProviderReadUpdate: request.notifyContinuation });
    responses.push(response);
    settled.resolve();
    return response;
  });
  const picker = await renderHook(({ open }: { open: boolean }) => useProviderModelProjection({
    enabled: true, open, serverId, machineId: pickedMachine.id, agentTargetKey: fixture.agentTargetKey,
    mode: 'picker', connectedServices, includeSavedConnections: true,
  }), { initialProps: { open: true } });
  const current = () => picker.getCurrent();
  const readyRow = () => current().shownData?.groups.flatMap(group => group.rows.filter(row =>
    row.descriptor.id === 'ready-model' && !presentProviderModelRow({
      modelId: row.descriptor.id, authorization: group.authorization, compatibility: row.compatibility,
      loadState: row.loadState, modelLoadPreflightPolicy: group.modelLoadPreflightPolicy,
      visibility: row.visibility,
    }).selectionDisabled))[0];
  return { fixture, picker, current, readyRow, entered, settled, vendorReads, homeReads, nativeCatalogReads, requests, responses, isReleased: () => released };
}

it.each(cases)('shows a selectable %s model before its held peer settles', async scenario => {
  const wait = Promise.withResolvers<void>();
  const run = await openPicker(scenario, () => wait.promise);
  try {
    await Promise.race([run.entered.promise, run.settled.promise.then(() => {
      throw new Error('Expected the unrelated source to enter the fixture boundary');
    })]);
    await vi.waitFor(() => expect(run.readyRow(), JSON.stringify(run.current())).toBeDefined(), { timeout: 5000 });
    expect(run.isReleased()).toBe(false);
    if (scenario !== 'warm saved') expect(run.responses).toHaveLength(0);
    if (scenario === 'stale account') expect(run.readyRow()?.catalog.stale).toBe(true);
    const hasSlowAccount = scenario !== 'cold saved' && scenario !== 'warm saved';
    await vi.waitFor(() => expect(run.current().shownData?.pendingAccountSources).toEqual(hasSlowAccount ? [slowTarget] : undefined));
    wait.resolve();
    await run.settled.promise;
    await vi.waitFor(() => {
      expect(run.current().status).toBe('success');
      expect(run.current().loading).toBe(false);
      expect(run.current().shownData?.pendingAccountSources).toBeUndefined();
      const error = { code: 'provider_catalog_unavailable', connectedAccountTarget: slowTarget };
      if (scenario === 'saved and account') {
        expect(run.current().shownData?.combinedProjection?.managedSources).toMatchObject({ status: 'error', error });
      } else if (hasSlowAccount) {
        expect(run.current().refreshFailures).toEqual([expect.objectContaining({ error: expect.objectContaining(error) })]);
      }
    });
    expect(run.readyRow()).toBeDefined();
    const hasReadyAccount = scenario === 'accounts' || scenario === 'pool' || scenario === 'stale account';
    // The existing purpose owner resolves once and checks currentness twice on a successful projection.
    expect(run.homeReads.filter(source => source === readyService.localId)).toHaveLength(hasReadyAccount ? 3 : 0);
    expect(run.homeReads.filter(source => source === slowService.localId)).toHaveLength(hasSlowAccount ? 2 : 0);
    expect(run.nativeCatalogReads.filter(source => source === 'acme.shared-registry/accounts')).toHaveLength(scenario === 'stale account' ? 1 : 0);
    expect(run.nativeCatalogReads.filter(source => source === 'acme.shared-registry/unreadable')).toHaveLength(hasSlowAccount ? 1 : 0);
    const readyVendorReads = run.vendorReads.filter(source => source === 'ready');
    if (scenario === 'warm saved') {
      expect(readyVendorReads.length).toBeLessThanOrEqual(1);
    } else {
      expect(readyVendorReads).toHaveLength(scenario === 'cold saved' || scenario === 'saved and account' ? 1 : 0);
    }
    expect(run.vendorReads.filter(source => source === 'slow').length).toBeLessThanOrEqual(1);
  } finally {
    wait.resolve();
    await run.settled.promise;
    await run.fixture.cleanup();
  }
}, 30_000);

it('keeps the active account model through Refresh and a reopened picker', async () => {
  const wait = Promise.withResolvers<void>();
  const run = await openPicker('accounts', () => wait.promise);
  try {
    await run.entered.promise;
    await vi.waitFor(() => expect(run.readyRow()).toBeDefined());
    let refresh: Promise<void> | undefined;
    await act(async () => { refresh = run.current().refresh(); });
    await vi.waitFor(() => expect(run.requests.map(request => request.forceRefresh)).toEqual([undefined, true]));
    expect(run.readyRow()).toBeDefined();
    expect(run.responses).toHaveLength(0);

    await run.picker.rerender({ open: false });
    await run.picker.rerender({ open: true });
    await vi.waitFor(() => expect(run.requests.map(request => request.forceRefresh)).toEqual([undefined, true, undefined]));
    await vi.waitFor(() => expect(run.readyRow()).toBeDefined());
    expect(run.responses).toHaveLength(0);
    expect(run.isReleased()).toBe(false);

    wait.resolve();
    await refresh;
    await vi.waitFor(() => {
      expect(run.current().status).toBe('success');
      expect(run.current().refreshFailures).toEqual([expect.objectContaining({
        error: expect.objectContaining({ code: 'provider_catalog_unavailable', connectedAccountTarget: slowTarget }),
      })]);
    });
    expect(run.readyRow()).toBeDefined();
  } finally {
    wait.resolve();
    await run.settled.promise;
    await run.fixture.cleanup();
  }
}, 30_000);

it('shows the requester’s ready account on a shared Machine while the peer is held', async () => {
  const wait = Promise.withResolvers<void>();
  const run = await openPicker('accounts', () => wait.promise, true);
  try {
    await vi.waitFor(() => expect(run.readyRow(), JSON.stringify(run.current())).toBeDefined(), { timeout: 5000 });
    expect(run.isReleased()).toBe(false);
    expect(run.requests).toEqual([{ machineId: run.fixture.machineId }]);
  } finally {
    wait.resolve();
    if (run.requests.length) await run.settled.promise;
    await run.fixture.cleanup();
  }
}, 30_000);

import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { readIndexedBundledDeclarationManifest } from '../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createElement } from 'react';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventDeclarationV1';
import { AutomationTriggerIdSchema, type AutomationTriggerId } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { act, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createKeyFlowFixture } from '@/dev/testkit/fixtures/serviceCheckRowFixtures';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';

import { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } from '../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';

const bundledMachineServices = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(new URL('../../../../../cli/assets/bundled-plugin-manifests/machine-services.json', import.meta.url)));

// The real sync owner, store and stored-content opening under the canonical Account HTTP boundary.
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storage');
const { listSavedServiceCheckOptions, readSavedCheckPresence } = await import('./savedCheckOptions');
const { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } =
  await import('@happier-dev/protocol/deployments/healthCheckV1');
const { TELEMETRY_KEY_FLOW_HEALTH_KIND_V1 } =
  await import('@happier-dev/database-protocol');
const { readAutomationDefinitionDetailsDemand } =
  await import('@/sync/domains/automations/automationReadDemand');
const { captureActiveServerAccountScopeLifetime } =
  await import('@/sync/domains/scope/activeServerAccountScope');

const [
  { buildAccountWidgetAddSections },
  { selectBuiltinWidgetCandidates },
  { createActionExecutor },
  { resolveConfiguredWidgetInputs },
  { ServiceCheckWidgetBody },
  { formatServiceCheckLatency },
] = await Promise.all([
  import('@/components/widgets/add/accountWidgetAddSections'),
  import('@/components/widgets/widgetCatalog'),
  import('@happier-dev/protocol/actions/actionExecutor'),
  import('@happier-dev/protocol/widgets'),
  import('@/components/projects/deployments/ServiceCheckWidget'),
  import('@/components/projects/deployments/serviceCheckPresentation'),
]);

afterEach(async () => {
  standardCleanup();
  await account.reset();
  rpc.reset();
});

/** One saved Check as the server holds it: the Automation summary and its sealed private trigger definition. */
async function savedCheck(
  id: string,
  name: string,
  check: Readonly<{
    kind: { pluginId: string; localId: string };
    config: JsonValue;
    watcherMachineId?: string;
  }>,
  firstCheck?: Readonly<{ kind: { pluginId: string; localId: string }; config: JsonValue }>,
) {
  const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } =
    await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
  const { AutomationDefinitionDetailSchema } =
    await import('@happier-dev/protocol/automations/automationApiV3');
  const trigger = {
    id: AutomationTriggerIdSchema.parse(`33333333-3333-4333-8333-33333333333${id}`),
    revision: 1,
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    kind: 'pluginEvent' as const,
    eventRef: {
      pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1,
      localId: 'health-status',
    },
    sourceSelectorId: '22222222-2222-4222-8222-222222222222',
    sourceContractVersion: 1,
    observation: { kind: 'checkpointedPull', watcher: check.watcherMachineId === undefined ? null : {
      machineId: check.watcherMachineId, machineInstallationId: 'installation', pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, materializationId: 'materialization',
    } },
    sourceStatus: null,
    sourceCatalogStatus: null,
  };
  return AutomationDefinitionDetailSchema.parse({
    id: `automation-${id}`,
    name,
    description: null,
    enabled: true,
    targetType: null,
    existingSessionId: null,
    templateVersion: 1,
    lastRunAt: null,
    createdAt: 1,
    updatedAt: 1,
    assignments: [],
    managedTarget: null,
    observationOnly: { kind: 'observationOnly', templateVersion: 1 },
    triggers: [
      {
        ...trigger,
        id: trigger.id,
        triggerDefinitionEnvelope: JSON.stringify(
          sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'plain',
            binding: {
              v: 1,
              automationId: `automation-${id}`,
              triggerId: trigger.id,
              triggerRevision: 1,
              triggerKind: 'pluginEvent',
              eventRef: trigger.eventRef,
              sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(
                trigger.sourceSelectorId,
              ),
            },
            definition: {
              v: 1,
              sourceInstanceId: `health:billing:${id}`,
              displayLabel: name,
              sourceConfig: {
                v: 1,
                subject: {
                  kind: 'environment',
                  environmentId: 'env-billing-prod',
                },
                checks: (firstCheck ? [firstCheck, check] : [check]).map((entry) => ({
                    checkId: entry === firstCheck ? 'http' : 'c',
                    kind: entry.kind,
                    binding: { kind: 'healthCheck' },
                    config: entry.config,
                    periodMs: 60_000,
                    consecutiveFailuresBeforeAlerting: 1,
                })),
              },
              filter: null,
              maximumObservationAgeMs: null,
            },
          }),
        ),
      },
    ],
  });
}

it('opens private Check definitions only when the cached selection has a matching trigger', async () => {
  const { useConfiguredCheckDefinitions } = await import('./useConfiguredCheckDefinitions');
  const { createAutomationDefinitionFromDetail } = await import('@/sync/domains/automations/automationDefinitionProjection');
  const { TokenStorage } = await import('@/auth/storage/tokenStorage');
  const { getServerProfileById, resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
  const definition = await savedCheck('1', 'Billing availability', {
    kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
    config: { endpoint: 'https://billing.acme.dev/health', expectStatus: 200 },
  });
  await account.restore({ serverIdentityId: 'srv_selected_check_demand', machines: [] });
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const profile = getServerProfileById(resolveServerProfileScopeIdForIdentifier(lifetime.scope.serverId))!;
  storage.getState().applyAutomations([createAutomationDefinitionFromDetail(definition)]);
  // Observe the real credential storage port without replacing its result.
  const credentialReads = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl');
  const privateReads = () => credentialReads.mock.calls.filter(([url, options]) =>
    url === profile.serverUrl && options?.storageReadFailure === 'surface').length;
  const read = await renderHook((triggerId: AutomationTriggerId) => useConfiguredCheckDefinitions(lifetime, true,
    { automationId: definition.id, triggerId }), { initialProps: definition.triggers[0]!.id });
  try {
    await expect.poll(() => [...read.getCurrent().byTrigger.values()][0]?.kind).toBe('available');
    expect(privateReads()).toBeGreaterThan(0);

    const before = privateReads();
    await read.rerender(AutomationTriggerIdSchema.parse('removed-trigger'));
    await expect.poll(() => read.getCurrent().read?.kind).toBe('available');
    expect(read.getCurrent().byTrigger.size).toBe(0);
    expect(privateReads() - before).toBe(0);
  } finally {
    await read.unmount();
    credentialReads.mockRestore();
  }
});

it.each([true, false])('reopens a selected Check without a read and reads its next revision once (cached=%s)', async cached => {
  const { useConfiguredCheckDefinitions } = await import('./useConfiguredCheckDefinitions');
  const { createAutomationDefinitionFromDetail, createAutomationDefinitionSummary } =
    await import('@/sync/domains/automations/automationDefinitionProjection');
  const definition = await savedCheck('1', 'Billing availability', {
    kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
    config: { endpoint: 'https://billing.acme.dev/health', expectStatus: 200 },
  });
  const { serverId } = await account.restore({ serverIdentityId: 'srv_cached_bound_check', machines: [], httpAnswers: {
    'GET /v3/automations/automation-1': { body: definition },
  } });
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const triggerId = definition.triggers[0]!.id;
  if (cached) storage.getState().applyAutomations([createAutomationDefinitionFromDetail(definition)]);
  const subscriptions = await import('@/sync/domains/state/storageSubscriptions');
  const subscribe = subscriptions.subscribeStoragePaths;
  let selectedNotifications = 0;
  // Observe the existing index's delivery to the selected Check. Keep real routing and storage.
  const deliveries = vi.spyOn(subscriptions, 'subscribeStoragePaths').mockImplementation((paths, notify) => {
    const readsProfile = paths.some(([, key]) => key === 'profileScope');
    const readsSelectedAutomation = paths.some(([, key, id]) => key === 'automations' && (id === undefined || id === definition.id));
    if (!readsProfile || !readsSelectedAutomation) return subscribe(paths, notify);
    return subscribe(paths, event => {
      selectedNotifications += 1;
      notify(event);
    });
  });
  const read = await renderHook((presented: boolean) => useConfiguredCheckDefinitions(lifetime, presented,
    { automationId: definition.id, triggerId }), { initialProps: true });
  const exactReads = () => account.home.requests.filter(request => request.path === `/v3/automations/${definition.id}`).length;
  try {
    await expect.poll(() => read.getCurrent().read?.kind, { timeout: 5_000 }).toBe('available');
    const before = exactReads();
    expect(before).toBe(cached ? 0 : 1);
    const unrelated = await savedCheck('2', 'Unrelated Check', {
      kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
      config: { endpoint: 'https://other.acme.dev/health', expectStatus: 200 },
    });
    const initialNotifications = selectedNotifications;
    await act(async () => {
      storage.setState(state => ({
        automations: { ...state.automations, [unrelated.id]: createAutomationDefinitionSummary(unrelated) },
      }));
    });
    expect(selectedNotifications).toBe(initialNotifications);
    expect(exactReads()).toBe(before);
    await read.rerender(false);
    await read.rerender(true);
    await flushHookEffects();
    expect.soft(exactReads()).toBe(before);
    const readsOnReturn = exactReads();
    await read.rerender(false);
    account.home.answer(serverId, 'GET /v3/automations/automation-1', { status: 404, body: { error: 'automation_not_found' } });
    await act(async () => {
      storage.getState().applyAutomations([
        createAutomationDefinitionSummary({ ...definition, templateVersion: definition.templateVersion + 1 }),
      ]);
    });
    expect(exactReads()).toBe(readsOnReturn);
    expect(selectedNotifications).toBe(initialNotifications);
    await read.rerender(true);
    await expect.poll(() => read.getCurrent().read?.kind, { timeout: 5_000 }).toBe('missing');
    expect(exactReads()).toBe(readsOnReturn + 1);
  } finally {
    await read.unmount();
    deliveries.mockRestore();
  }
});

it('discovers a never-run saved Check after an empty page without reading its results', async () => {
  const check = await savedCheck('1', 'Billing availability', {
    kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
    config: { endpoint: 'https://billing.acme.dev/health', expectStatus: 200 },
  });
  await account.restore({ serverIdentityId: 'srv_saved_check_presence', machines: [], httpAnswers: {
    'POST /v3/automations/query': { select: input => {
      const { cursor, managedTargetUnindexed, legacySessionLifecycleSelections } = input as {
        cursor?: string; managedTargetUnindexed?: boolean; legacySessionLifecycleSelections?: boolean;
      };
      if (managedTargetUnindexed || legacySessionLifecycleSelections) return { body: { automations: [], nextCursor: null } };
      if (cursor === 'saved') return { body: { automations: [check], nextCursor: 'unneeded' } };
      if (cursor === 'unneeded') throw new Error('Presence should stop on the first saved Check');
      return { body: { automations: [], nextCursor: 'saved' } };
    } },
  } });
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  expect(await readSavedCheckPresence(lifetime)).toBe('present');
});

it('offers Status in the mounted catalogue after saving a Check and withdraws it on removal', async () => {
  const { DEPLOYMENT_STATUS_WIDGET_ID_V1 } = await import('@happier-dev/protocol/widgets/builtinWidgetDescriptorV1');
  const { useWidgetCatalogueOffers } = await import('@/components/widgets/widgetCatalogueOffers');
  const check = await savedCheck('1', 'Billing availability', {
    kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
    config: { endpoint: 'https://billing.acme.dev/health', expectStatus: 200 },
  });
  let definitions: (typeof check)[] = [];
  await account.restore({ serverIdentityId: 'srv_shared_check_offer', machines: [], httpAnswers: {
    'POST /v3/automations/query': { select: () => ({ body: { automations: definitions, nextCursor: null } }) },
  } });
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const surface = { ...lifetime.scope, owner: { kind: 'home' as const } };
  const candidates = selectBuiltinWidgetCandidates();
  const hasOffer = (offers: typeof candidates) => offers.some(candidate => candidate.definition?.kind === 'builtin'
    && candidate.definition.id === DEPLOYMENT_STATUS_WIDGET_ID_V1);
  const { buildHomeWidgetAddSections } = await import('@/components/widgets/add/HomeWidgetAddPopover');
  const monitoring = (offers: typeof candidates) => buildHomeWidgetAddSections({
    candidates: offers, instances: [], addInstance: async () => ({ ok: true }), scope: surface,
  }).flatMap(section => section.entries.map(entry => entry.id)).filter(id =>
    id === 'plugin-builtin:service_check' || id === 'plugin-builtin:machine_fleet'
    || id === `plugin-builtin:${DEPLOYMENT_STATUS_WIDGET_ID_V1}`);
  const picker = await renderHook(() => useWidgetCatalogueOffers(candidates, surface, lifetime));
  expect(monitoring(picker.getCurrent())).toEqual(['plugin-builtin:service_check', 'plugin-builtin:machine_fleet']);
  definitions = [check];
  const { sync } = await import('@/sync/sync');
  await act(async () => { await sync.ensureCompleteFocusedAutomationDetails(lifetime, { forceRefresh: true }); });
  const offers = () => picker.getCurrent();
  await vi.waitFor(() => expect(hasOffer(offers())).toBe(true));
  expect(offers().map(candidate => candidate.key)).not.toContain('builtin:project_readiness');
  expect(offers().map(candidate => candidate.key)).not.toContain('builtin:project_automations');
  await vi.waitFor(() => expect(monitoring(picker.getCurrent())).toEqual([
    'plugin-builtin:service_check', 'plugin-builtin:machine_fleet', `plugin-builtin:${DEPLOYMENT_STATUS_WIDGET_ID_V1}`,
  ]));
  definitions = [];
  await act(async () => { await sync.ensureCompleteFocusedAutomationDetails(lifetime, { forceRefresh: true }); });
  await vi.waitFor(() => expect(hasOffer(picker.getCurrent())).toBe(false));
});

it('adds saved Key flow timing from the Telemetry Gallery and keeps every Check on the ordinary picker', async () => {
  const declaration = await projectBundledPluginUiDeclaration({
    packageName: '@happier-dev/plugins-machine-services', packageVersion: bundledMachineServices.version,
    manifest: bundledMachineServices, artifactGraphs: [],
  });
  if (!declaration) throw new Error('Expected the bundled Machine services declaration');
  onTestFinished(installBundledPluginUiDeclarationsForTests([await projectBundledPluginUiFirstPaintDeclaration(declaration)]));
  const checkout = createKeyFlowFixture('Checkout', {
    limitMs: 800,
    routes: ['GET /api/cart', 'POST /checkout'],
  });
  const automations = await Promise.all([
    savedCheck('1', 'Checkout key flow', {
      kind: {
        pluginId: TELEMETRY_KEY_FLOW_HEALTH_KIND_V1.pluginId,
        localId: TELEMETRY_KEY_FLOW_HEALTH_KIND_V1.localId,
      },
      config: checkout,
    }, {
      kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
      config: { endpoint: 'https://preview.acme.dev/health', expectStatus: 200 },
    }),
    savedCheck('2', 'Billing availability', {
      kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
      config: {
        endpoint: 'https://billing.acme.dev/health',
        expectStatus: 200,
      },
    }),
  ]);
  const localHttp = await savedCheck('3', 'Billing local', {
    kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
    config: { endpoint: 'http://127.0.0.1:8080/health', expectStatus: 200 },
  });
  // The host option contract returns the complete set; a Check on the final page must remain selectable.
  const pages = [
    { automations: [automations[0]], nextCursor: 'billing' },
    { automations: [automations[1]], nextCursor: 'local' },
    { automations: [localHttp], nextCursor: null },
  ];
  const page = (cursor?: string | null) => ({ body: pages[cursor === 'billing' ? 1 : cursor === 'local' ? 2 : 0] });
  const serverIdentityId = 'srv_saved_check_options';
  await account.restore({
    serverIdentityId,
    machines: [],
    httpAnswers: {
      'POST /v3/automations/query': { select: input => {
        const query = input as { cursor?: string; managedTargetUnindexed?: boolean; legacySessionLifecycleSelections?: boolean } | null;
        return query?.managedTargetUnindexed || query?.legacySessionLifecycleSelections
          ? { body: { automations: [], legacySessionLifecycleSelections: [], nextCursor: null } } : page(query?.cursor);
      } },
      'GET /v3/automations': { select: (_input, request) => page(new URL(request.url).searchParams.get('cursor')) },
      'GET /v3/automations/automation-1': { body: automations[0] },
      // The named Environment is unavailable. The saved trigger and target are still readable.
      'GET /v1/deployments/environments': { body: { ok: true, items: [], nextCursor: null } },
    },
  });
  const scope = storage.getState().settingsScope!;
  const environmentReads = () => account.home.requests.filter(({ path }) =>
    path.split('?')[0] === '/v1/deployments/environments');
  const beforeEnvironmentReads = environmentReads().length;
  const listed = await listSavedServiceCheckOptions(
    { serverId: scope.serverId },
    undefined,
  );
  expect(environmentReads()).toHaveLength(beforeEnvironmentReads);
  expect(listed).toEqual({
    items: [
      {
        automationId: 'automation-3',
        triggerId: localHttp.triggers[0]!.id,
        sourceInstanceId: 'health:billing:3',
        label: 'Billing local',
        description: '127.0.0.1:8080/health',
      },
      {
        automationId: 'automation-1',
        triggerId: automations[0]!.triggers[0]!.id,
        sourceInstanceId: 'health:billing:1',
        checkId: 'c',
        label: 'Checkout',
        description: 'GET /api/cart, POST /checkout',
      },
      {
        automationId: 'automation-2',
        triggerId: automations[1]!.triggers[0]!.id,
        sourceInstanceId: 'health:billing:2',
        label: 'HTTP · billing.acme.dev',
        description: 'billing.acme.dev/health',
      },
      {
        automationId: 'automation-1',
        triggerId: automations[0]!.triggers[0]!.id,
        sourceInstanceId: 'health:billing:1',
        checkId: 'http',
        label: 'HTTP · preview.acme.dev',
        description: 'preview.acme.dev/health',
      },
    ],
  });

  const telemetry = TELEMETRY_KEY_FLOW_HEALTH_KIND_V1;
  const candidates = selectBuiltinWidgetCandidates();
  const checkWidget = candidates.find(row => row.definition?.kind === 'builtin' && row.definition.id === 'service_check')!;
  const placed: import('@happier-dev/protocol/widgets').WidgetInstanceV1[] = [];
  const gallery = {
    candidates: [...candidates, {
      key: `${telemetry.pluginId}/slowest-routes`,
      surface: { pluginId: telemetry.pluginId, localId: 'slowest-routes' },
      title: 'Slowest routes', pluginName: 'Telemetry', sharedPluginName: false,
      icon: 'pulse', homeDefault: 'available', target: 'app',
      sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
    }],
    instances: [], addInstance: async (instance: (typeof placed)[number]) => { placed.push(instance); },
    labels: { count: String, submit: 'Add' },
  } satisfies Omit<Parameters<typeof buildAccountWidgetAddSections>[0], 'scope'>;
  const findKeyFlow = (owner: NonNullable<Parameters<typeof buildAccountWidgetAddSections>[0]['scope']>['owner']) =>
    buildAccountWidgetAddSections({ ...gallery, scope: { ...scope, owner } })
      .find(section => section.pluginId === telemetry.pluginId)?.entries
      .find(entry => entry.id === `plugin-${telemetry.pluginId}/${telemetry.localId}`);
  expect(findKeyFlow({ kind: 'corePage', pageId: 'public-profile', area: 'main' })).toBeUndefined();
  const keyFlow = findKeyFlow({ kind: 'home' });
  expect(keyFlow).toBeDefined();
  expect(keyFlow?.title).toBe('Key flow');
  const setup = keyFlow!.setup!();
  const executor = createActionExecutor({
    widgetAccountScope: () => scope,
    savedHealthChecksList: (args, context) => listSavedServiceCheckOptions(args, context?.signal),
  } as Parameters<typeof createActionExecutor>[0]);
  const choice = await executor.execute('action.options.resolve',
    { ...setup.optionsContext!(setup.initial, checkWidget.inputs?.fields[0]), fieldPath: 'check' },
    { surface: 'ui', serverId: scope.serverId });
  const address = { serverId: scope.serverId, automationId: 'automation-1', triggerId: automations[0]!.triggers[0]!.id, checkId: 'c' };
  expect(choice).toMatchObject({ ok: true, result: { options: [{ value: address, label: 'Checkout' }] } });
  await expect(setup.submit({ ...setup.initial, bindings: { check: { kind: 'value', value: address } } }))
    .resolves.toEqual({ ok: true });
  expect(placed[0]).toMatchObject({ definition: { kind: 'builtin', id: 'service_check' },
    bindings: { check: { kind: 'value', value: address } } });
  expect(Object.keys(placed[0]!.bindings)).toEqual(['check']);
  const bound = resolveConfiguredWidgetInputs({ instance: placed[0]!, descriptor: checkWidget,
    providedContext: {}, viewerValues: {} });
  if (bound.status !== 'ready') throw new Error('Expected the new Check widget to have its saved address');
  const { createEmptyPluginAccountKvRowV1, setPluginAccountKvEntryV1 } = await import('@happier-dev/protocol/plugins/data/accountKvV1');
  const { healthResultCheckpointKey, healthResultProjectionSchema, healthResultSourceSchema } = await import('@happier-dev/plugins-machine-services/health-results');
  const checkpoint = createEmptyPluginAccountKvRowV1();
  const trigger = automations[0]!.triggers[0]!;
  if (trigger.kind !== 'pluginEvent') throw new Error('Expected a saved Key flow');
  const sourceInstanceId = 'health:billing:1';
  const observedAt = Date.now();
  setPluginAccountKvEntryV1(checkpoint, healthResultCheckpointKey(sourceInstanceId), {
    source: healthResultSourceSchema.parse({ sourceInstanceId, subject: { kind: 'environment', environmentId: 'env-billing-prod' } }),
    current: healthResultProjectionSchema.parse({ v: 1,
      members: [{ automationId: address.automationId, triggerId: address.triggerId,
        triggerRevision: trigger.revision, sourceSelectorId: trigger.sourceSelectorId }],
      checks: [{ checkId: 'http', result: { status: 'up', observedAt, latencyMs: 20,
        evidence: { v: 1, items: [{ source: { kind: 'entry', label: 'HTTP' }, author: { kind: 'process' }, text: 'HTTP 200' }] } } },
      { checkId: 'c', result: { status: 'degraded', observedAt, latencyMs: 1420,
        measurements: { measure: 'p95', value: 1420, unit: 'ms', basis: 'metric_points',
          producers: [{ serviceName: checkout.serviceName }], window: { since: observedAt - checkout.windowMs, until: observedAt },
          completeness: 'complete', reasons: [] },
        evidence: { v: 1, items: [{ source: { kind: 'alert', label: 'Key flow' }, author: { kind: 'process' },
          text: 'Checkout exceeded its p95 threshold' }] } } }],
    }),
  }, undefined);
  const billing = automations[1]!;
  const billingTrigger = billing.triggers[0]!;
  if (billingTrigger.kind !== 'pluginEvent') throw new Error('Expected a saved Billing Check');
  const billingSourceId = 'health:billing:2';
  setPluginAccountKvEntryV1(checkpoint, healthResultCheckpointKey(billingSourceId), {
    source: healthResultSourceSchema.parse({ sourceInstanceId: billingSourceId, subject: { kind: 'environment', environmentId: 'env-billing-prod' } }),
    current: healthResultProjectionSchema.parse({ v: 1,
      members: [{ automationId: billing.id, triggerId: billingTrigger.id,
        triggerRevision: billingTrigger.revision, sourceSelectorId: billingTrigger.sourceSelectorId }],
      checks: [{ checkId: 'c', result: { status: 'down', observedAt,
        evidence: { v: 1, items: [{ source: { kind: 'alert', label: 'HTTP' }, author: { kind: 'process' },
          text: 'Billing health endpoint returned 503' }] } } }],
    }),
  }, undefined);
  account.home.answer(scope.serverId, `GET /v1/account/plugin-storage/${HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1}`,
    { body: { status: 'present', revision: 1, content: { t: 'plain', v: checkpoint } } });
  const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest/ingest');
  const { PluginAccountAvailabilityIntentReadResponseV1Schema, createPackageAssetArchiveV1 } = await import('@happier-dev/protocol/plugins/availability');
  const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
  const parsed = ingestPluginManifestV2(bundledMachineServices);
  if (!parsed.ok) throw new Error('Expected bundled Machine services');
  const manifest = parsed.manifest;
  const archive = createPackageAssetArchiveV1({ manifest, files: manifest.contributes.resources.flatMap(resource =>
    resource.source !== 'dynamic' && resource.kind === 'asset' ? [{ path: resource.path, bytes: new TextEncoder().encode('{}') }] : []) });
  if (!archive) throw new Error('Expected the bundled release fixture');
  const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 1,
    hostingCapability: { enabled: false },
    intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true,
      offlineUiHosting: 'disabled', writableCollections: [], revision: 'health-kinds' },
    release: { ref: { pluginId: manifest.id, version: manifest.version },
      archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: manifest, collectionContracts: [], uiSlots: [],
      packageAssetArchive: archive.descriptor },
    packageAssets: [], uiArtifacts: [] });
  await act(async () => replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1,
    intentReads: [{ pluginId: manifest.id, response }], materializations: [], snapshots: [] } }));
  const screen = await renderScreen(createElement(ServiceCheckWidgetBody, {
    input: bound.input, serverId: scope.serverId, testID: 'key-flow',
  }));
  try {
    await vi.waitFor(() => expect(screen.getTextContent().replace(/\u00a0/g, ' ')).toContain(formatServiceCheckLatency(1420)));
  } finally { await screen.unmount(); }
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const allChecks = await renderScreen(createElement(WidgetFrameBodyRowsContext.Provider, { value: 3 },
    createElement(ServiceCheckWidgetBody, { input: {}, serverId: scope.serverId, testID: 'all-checks' })));
  try {
    // The shared summary leaves room for one Check. The second page's Down beats the first page's Degraded.
    const downRowId = `services.checks.row.${billing.id}.${billingTrigger.id}.c`;
    const degradedRowId = `services.checks.row.${address.automationId}.${address.triggerId}.c`;
    await vi.waitFor(() => expect(allChecks.findByTestId(downRowId)).not.toBeNull());
    expect(allChecks.findByTestId(degradedRowId)).toBeNull();
  } finally { await allChecks.unmount(); }
  expect(
    readAutomationDefinitionDetailsDemand(
      captureActiveServerAccountScopeLifetime(),
    ),
  ).toBe(false);
});

it("lists an Environment's own key flow checks and names the computer of one its collector does not run", async () => {
  const kind = { pluginId: TELEMETRY_KEY_FLOW_HEALTH_KIND_V1.pluginId, localId: TELEMETRY_KEY_FLOW_HEALTH_KIND_V1.localId };
  const flow = (name: string) => createKeyFlowFixture(name, { limitMs: 800, routes: ['POST /checkout'] });
  const automations = await Promise.all([
    savedCheck('1', 'Checkout', { kind, config: flow('Checkout'), watcherMachineId: 'collector' }),
    savedCheck('2', 'Search', { kind, config: flow('Search'), watcherMachineId: 'office' }),
    savedCheck('3', 'Elsewhere', { kind, config: { ...flow('Elsewhere'), environmentId: 'env-other' }, watcherMachineId: 'collector' }),
  ]);
  await account.restore({ serverIdentityId: 'srv_environment_checks', machines: [createMachineFixture({ id: 'office',
    metadata: createMachineMetadataFixture({ displayName: 'Office computer' }) })], httpAnswers: {
    'POST /v3/automations/query': { body: { automations, legacySessionLifecycleSelections: [], nextCursor: null } },
    'GET /v3/automations': { body: { automations, nextCursor: null } },
  } });
  const listed = await listSavedServiceCheckOptions({ serverId: storage.getState().settingsScope!.serverId,
    scope: 'environmentKeyFlow', environmentId: 'env-billing-prod', collectorMachineId: 'collector' }, undefined);
  if ('ok' in listed) throw new Error(listed.errorCode);
  expect(listed.items.map(item => item.label)).toEqual(['Checkout', 'Search']);
  expect(listed.items[0]).not.toHaveProperty('disabled');
  expect(listed.items[1]).toMatchObject({ disabled: true, description: expect.stringContaining('Office computer') });
});

it('lists nothing for another Home', async () => {
  await account.restore({
    serverIdentityId: 'srv_saved_check_other',
    machines: [],
  });
  expect(
    await listSavedServiceCheckOptions(
      { serverId: 'some-other-home' },
      undefined,
    ),
  ).toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
});

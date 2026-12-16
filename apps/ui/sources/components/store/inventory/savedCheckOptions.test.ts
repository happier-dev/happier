import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { readIndexedBundledDeclarationManifest } from '../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createElement } from 'react';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventDeclarationV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { createKeyFlowFixture } from '@/dev/testkit/fixtures/serviceCheckRowFixtures';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';

import { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } from '../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';

const bundledMachineServices = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(new URL('../../../../../cli/assets/bundled-plugin-manifests/machine-services.json', import.meta.url)));

// The real sync owner, store and stored-content opening under the canonical Account HTTP boundary.
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storage');
const { listSavedServiceCheckOptions } = await import('./savedCheckOptions');
const { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } =
  await import('@happier-dev/protocol/deployments/healthCheckV1');
const { TELEMETRY_KEY_FLOW_HEALTH_KIND_V1 } =
  await import('@happier-dev/database-protocol');
const { readAutomationDefinitionDetailsDemand } =
  await import('@/sync/domains/automations/automationReadDemand');
const { captureActiveServerAccountScopeLifetime } =
  await import('@/sync/domains/scope/activeServerAccountScope');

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
    config: unknown;
  }>,
) {
  const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } =
    await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
  const { AutomationDefinitionDetailSchema } =
    await import('@happier-dev/protocol/automations/automationApiV3');
  const trigger = {
    id: `33333333-3333-4333-8333-33333333333${id}`,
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
    observation: { kind: 'checkpointedPull', watcher: null },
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
                checks: [
                  {
                    checkId: 'c',
                    kind: check.kind,
                    binding: { kind: 'healthCheck' },
                    config: check.config,
                    periodMs: 60_000,
                    consecutiveFailuresBeforeAlerting: 1,
                  },
                ],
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
  const environment = createDeploymentEnvironmentHeaderV1({
    id: 'env-billing-prod', serverId: serverIdentityId, contentArtifactId: 'artifact-billing-production',
  });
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
      'GET /v1/deployments/environments': { body: { ok: true, items: [environment], nextCursor: null } },
    },
  });
  const scope = storage.getState().settingsScope!;
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const writer = await captureLazyActionAccountContext(scope.serverId);
  try {
    const { content } = createDeploymentEnvironmentDetailV1({ environment });
    await writer.createArtifactDocument({ artifactId: environment.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Billing production' },
      body: JSON.stringify({ ...content, name: 'Billing production' }),
    });
  } finally { writer.dispose(); }
  const listed = await listSavedServiceCheckOptions(
    { serverId: scope.serverId },
    undefined,
  );
  expect(listed).toEqual({
    items: [
      {
        automationId: 'automation-1',
        triggerId: automations[0]!.triggers[0]!.id,
        sourceInstanceId: 'health:billing:1',
        label: 'Checkout',
        description: 'GET /api/cart, POST /checkout',
      },
      {
        automationId: 'automation-3',
        triggerId: localHttp.triggers[0]!.id,
        sourceInstanceId: 'health:billing:3',
        label: 'HTTP · Billing production',
        description: '127.0.0.1:8080/health',
      },
      {
        automationId: 'automation-2',
        triggerId: automations[1]!.triggers[0]!.id,
        sourceInstanceId: 'health:billing:2',
        label: 'HTTP · billing.acme.dev',
        description: 'billing.acme.dev/health',
      },
    ],
  });

  const { buildAccountWidgetAddSections } = await import('@/components/widgets/add/accountWidgetAddSections');
  const { selectBuiltinWidgetCandidates } = await import('@/components/widgets/widgetCatalog');
  const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
  const { resolveConfiguredWidgetInputs } = await import('@happier-dev/protocol/widgets');
  const { ServiceCheckWidgetBody } = await import('@/components/projects/deployments/ServiceCheckWidget');
  const { formatServiceCheckLatency } = await import('@/components/projects/deployments/serviceCheckPresentation');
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
  const address = { serverId: scope.serverId, automationId: 'automation-1', triggerId: automations[0]!.triggers[0]!.id };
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
      checks: [{ checkId: 'c', result: { status: 'degraded', observedAt, latencyMs: 1420,
        measurements: { measure: 'p95', value: 1420, unit: 'ms', basis: 'metric_points',
          producers: [{ serviceName: checkout.serviceName }], window: { since: observedAt - checkout.windowMs, until: observedAt },
          completeness: 'complete', reasons: [] },
        evidence: { v: 1, items: [{ source: { kind: 'alert', label: 'Key flow' }, author: { kind: 'process' },
          text: 'Checkout exceeded its p95 threshold' }] } } }],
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
  expect(
    readAutomationDefinitionDetailsDemand(
      captureActiveServerAccountScopeLifetime(),
    ),
  ).toBe(false);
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

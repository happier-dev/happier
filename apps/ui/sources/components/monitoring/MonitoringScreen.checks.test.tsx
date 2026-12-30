import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import type { HealthCheckSourceConfigV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';

const route = vi.hoisted(() => ({ params: {} as Record<string, string> }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
  params: () => route.params,
}).module);

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storage');
const { MonitoringScreen } = await import('./MonitoringScreen');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { InboxArtifactSourceBoundary } = await import('@/hooks/inbox/useInboxArtifactSource');

afterEach(async () => {
  route.params = {};
  standardCleanup();
  await account.reset();
  rpc.reset();
});

// Monitoring is the one home for saved Checks (owner 11-28); these moved here with Deployments' retired Checks view.

const { createAutomationDefinitionSummary } = await import('@/sync/domains/automations/automationDefinitionProjection');
const { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } = await import('@happier-dev/protocol/deployments/healthCheckV1');
const healthCheckSummary = (id: string) => createAutomationDefinitionSummary({ id, name: `Check ${id}`, description: null, enabled: true,
  targetType: 'existingSession', existingSessionId: 'session-1', templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
  triggers: [{ id: `33333333-3333-4333-8333-33333333333${id}`, revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'pluginEvent',
    eventRef: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'health-status' }, sourceSelectorId: '22222222-2222-4222-8222-222222222222',
    sourceContractVersion: 1, observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null }] } as never);

const checkRowId = (id: string) => `services.checks.row.${id}.${healthCheckSummary(id).triggers[0]!.id}`;
/** A definition the App has read names its checks, and each check has its own row. */
const readCheckRowId = (id: string) => `${checkRowId(id)}.readiness`;

/** The saved Check's private definition as the Home answers it (managedOperationalInventory.test's fixture shape). */
async function healthCheckDetail(id: string, endpoint = 'https://shop.example/ready',
  checks: HealthCheckSourceConfigV1['checks'] = [{ checkId: 'readiness',
    kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' }, binding: { kind: 'healthCheck' },
    config: { endpoint, expectStatus: 204 }, periodMs: 300_000, consecutiveFailuresBeforeAlerting: 1 }]) {
  const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } = await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
  const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const { AutomationSourceSelectorIdV1Schema } = await import('@happier-dev/protocol/automations/automationEventDeclarationV1');
  const summary = healthCheckSummary(id);
  const { detail: _privateDetail, linkedExistingSessionId: _linkedSession, ...summaryInput } = summary;
  const trigger = summary.triggers[0]!;
  if (trigger.kind !== 'pluginEvent') throw new Error('Expected health Event fixture');
  return AutomationDefinitionDetailSchema.parse({ ...summaryInput, targetType: null, existingSessionId: null,
    observationOnly: { kind: 'observationOnly', templateVersion: summary.templateVersion },
    triggers: [{ ...trigger, triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'plain' as const,
      binding: { v: 1, automationId: summary.id, triggerId: trigger.id, triggerRevision: trigger.revision,
        triggerKind: 'pluginEvent', eventRef: trigger.eventRef, sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(trigger.sourceSelectorId) },
      definition: { v: 1, sourceInstanceId: `health:shop:${id}`, displayLabel: `Check ${id}`,
        sourceConfig: { v: 1, subject: { kind: 'environment', environmentId: 'shop' }, checks },
        filter: null, maximumObservationAgeMs: null },
    })) }] });
}

it('lists each saved Environment check with its own status, measurement and rule', async () => {
  const { createEmptyPluginAccountKvRowV1, setPluginAccountKvEntryV1 } = await import('@happier-dev/protocol/plugins/data/accountKvV1');
  const { healthResultCheckpointKey, healthResultProjectionSchema, healthResultSourceSchema } = await import('@happier-dev/plugins-machine-services/health-results');
  const { plugin } = await import('../../../../../packages/plugins/machine-services/src/manifest');
  const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest/ingest');
  const { PluginAccountAvailabilityIntentReadResponseV1Schema, createPackageAssetArchiveV1 } = await import('@happier-dev/protocol/plugins/availability');
  const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
  const checks = [
    { checkId: 'dispatch', name: 'Dispatch latency', route: '/shipments', threshold: 1_000, value: 9, status: 'up' },
    { checkId: 'arrival', name: 'Arrival latency', route: '/arrival-estimate', threshold: 100, value: 222, status: 'degraded' },
  ] as const;
  const detail = await healthCheckDetail('1', undefined, checks.map(check => ({
    checkId: check.checkId, kind: { pluginId: 'happier.telemetry', localId: 'key-flow' }, binding: { kind: 'healthCheck' },
    config: { name: check.name, environmentId: 'shop', serviceName: 'app',
      measure: { kind: 'route', routes: [{ method: 'GET', route: check.route }], statistic: 'p95' },
      windowMs: 86_400_000, threshold: { operator: 'above', value: check.threshold } },
    periodMs: 300_000, consecutiveFailuresBeforeAlerting: 1,
  })));
  const trigger = detail.triggers[0]!;
  if (trigger.kind !== 'pluginEvent') throw new Error('Expected saved Check trigger');
  const sourceInstanceId = 'health:shop:1';
  const checkpoint = createEmptyPluginAccountKvRowV1();
  const observedAt = Date.now();
  setPluginAccountKvEntryV1(checkpoint, healthResultCheckpointKey(sourceInstanceId), {
    source: healthResultSourceSchema.parse({ sourceInstanceId, subject: { kind: 'environment', environmentId: 'shop' } }),
    current: healthResultProjectionSchema.parse({ v: 1,
      members: [{ automationId: detail.id, triggerId: trigger.id, triggerRevision: trigger.revision, sourceSelectorId: trigger.sourceSelectorId }],
      checks: checks.map(check => ({ checkId: check.checkId, result: { status: check.status, observedAt,
        evidence: { v: 1, items: [{ source: { kind: 'alert', label: check.name }, author: { kind: 'process' },
          text: `Observed ${check.value} ms` }] },
        measurements: { measure: 'p95', value: check.value, unit: 'ms', basis: 'metric_points', producers: [],
          window: { since: observedAt - 86_400_000, until: observedAt }, completeness: 'complete', reasons: [] },
      } })),
    }),
  }, undefined);
  const parsed = ingestPluginManifestV2(plugin.manifest);
  if (!parsed.ok) throw new Error('Expected bundled Health Checks manifest');
  const archive = createPackageAssetArchiveV1({ manifest: parsed.manifest,
    files: parsed.manifest.contributes.resources.flatMap(resource => resource.source !== 'dynamic' && resource.kind === 'asset'
      ? [{ path: resource.path, bytes: new TextEncoder().encode('{}') }] : []) });
  if (!archive) throw new Error('Expected bundled Health Checks archive');
  const availability = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 1,
    hostingCapability: { enabled: false },
    intent: { pluginId: plugin.manifest.id, desiredVersion: plugin.manifest.version, enabled: true,
      offlineUiHosting: 'disabled', writableCollections: [], revision: 'health-kinds' },
    release: { ref: { pluginId: plugin.manifest.id, version: plugin.manifest.version },
      archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: plugin.manifest, collectionContracts: [], uiSlots: [],
      packageAssetArchive: archive.descriptor },
    packageAssets: [], uiArtifacts: [] });
  const home = await account.restore({ serverIdentityId: 'srv_monitoring_individual_checks', currentAccount: true, machines: [], httpAnswers: {
    'POST /v3/automations/query': { select: body => ({ body: (body as { savedHealthWatchers?: unknown }).savedHealthWatchers
      ? { savedHealthWatchers: [], nextCursor: null } : { automations: [detail], nextCursor: null } }) },
    'GET /v3/automations/1': { body: detail },
    'POST /v1/plugins/availability/intents/read': { body: availability },
    'POST /v1/plugins/availability/intents/list': { body: { availabilityCursor: 1, pluginIds: [plugin.manifest.id],
      intentReads: [{ pluginId: plugin.manifest.id, response: availability }], failedPluginIds: [] } },
    'POST /v1/plugins/availability/materializations/read': { body: { availabilityCursor: 1, snapshots: [] } },
    [`GET /v1/account/plugin-storage/${HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1}`]:
      { body: { status: 'present', revision: 1, content: { t: 'plain', v: checkpoint } } },
  } });
  await act(async () => {
    const scope = storage.getState().settingsScope!;
    replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1,
      intentReads: [{ pluginId: plugin.manifest.id, response: availability }], materializations: [], snapshots: [] } });
    storage.setState({ automations: { '1': healthCheckSummary('1') }, isDataReady: true, automationDefinitionNextCursor: null });
  });
  const screen = await renderScreen(<InboxArtifactSourceBoundary>
    <AppPaneProvider><MonitoringScreen /></AppPaneProvider>
  </InboxArtifactSourceBoundary>);
  const rowLabels = () => screen.tree.root.findAll(node => typeof node.type === 'string'
    && node.props.testID?.startsWith(checkRowId('1')) && typeof node.props.accessibilityLabel === 'string')
    .map(node => node.props.accessibilityLabel as string);
  await vi.waitFor(() => expect(rowLabels()).toEqual(expect.arrayContaining([expect.stringMatching(/222 ms.*100 ms/)])));
  const distinctRows = [...new Set(rowLabels())];
  expect(distinctRows).toHaveLength(2);
  expect(distinctRows).toEqual(expect.arrayContaining([
    expect.stringMatching(/^Dispatch latency, Passing, 9 ms, .*limit 1\.00 (?:s|sec)\b/),
    expect.stringMatching(/^Arrival latency, Failing, 222 ms, .*limit 100 ms/),
  ]));
  await screen.unmount();

  const { ServiceCheckPage } = await import('@/components/projects/deployments/ServiceCheckPage');
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
  const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
  const other = await account.addHome({ name: 'Focused Home', serverUrl: 'https://other-monitoring.test',
    serverIdentityId: 'srv_other_monitoring', accountId: 'focused-account', currentAccount: true });
  await setActiveServer({ serverId: other, scope: 'device' });
  await switchConnectionToActiveServer();
  expect(captureActiveServerAccountScopeLifetime()?.scope.serverId).toBe('srv_other_monitoring');
  await act(async () => { storage.setState({ isDataReady: true }); });
  const start = account.home.requests.length;
  route.params = { serverId: home.serverId, automation: detail.id, trigger: trigger.id, check: 'arrival', environment: 'shop' };
  const page = await renderScreen(<InboxArtifactSourceBoundary><AppPaneProvider><ServiceCheckPage /></AppPaneProvider></InboxArtifactSourceBoundary>);
  try {
    await vi.waitFor(() => {
      expect(page.getTextContent()).toContain('Arrival latency');
      const requests = account.home.requests.slice(start).map(request => request.path);
      expect(page.getTextContent(), requests.join('\n')).toContain('222 ms');
    }, { timeout: 7_000 });
    expect(page.getTextContent()).not.toContain('Dispatch latency');
    const exactReads = account.home.requests.slice(start).filter(request => request.path.split('?')[0] === '/v3/automations/1'
      || request.path.startsWith('/v1/account/plugin-storage/'));
    expect(exactReads.some(request => request.path === '/v3/automations/1')).toBe(true);
    expect(exactReads.some(request => request.path.startsWith('/v1/account/plugin-storage/'))).toBe(true);
    expect(new Set(exactReads.map(request => request.serverId))).toEqual(new Set([home.serverId]));
  } finally { await page.unmount(); }
});

// Partly read results (a Check's health history) are facts of listed rows, not missing rows: no "haven't loaded" line.
it('lists saved Checks without a "haven\'t loaded" line while only their results are partly read', async () => {
  await account.restore({ serverIdentityId: 'srv_monitoring_checks_results', machines: [], httpAnswers: {
    'POST /v3/automations/query': { body: { automations: await Promise.all(['1', '2'].map(id => healthCheckDetail(id))), nextCursor: null } } } });
  await act(async () => { storage.setState({ automations: { '1': healthCheckSummary('1'), '2': healthCheckSummary('2') }, isDataReady: true, automationDefinitionNextCursor: null }); });
  const screen = await renderScreen(<InboxArtifactSourceBoundary>
    <AppPaneProvider><MonitoringScreen /></AppPaneProvider>
  </InboxArtifactSourceBoundary>);
  await vi.waitFor(() => expect(screen.findHostByTestId(readCheckRowId('2')), screen.getTextContent()).not.toBeNull());
  expect(screen.findHostByTestId('monitoring.checks.coverage.partial')).toBeNull();
});

it('shows saved Checks from the next Automation page without requiring Show more', async () => {
  const [first, second] = await Promise.all(['1', '2'].map(id => healthCheckDetail(id)));
  const nextPage = createDeferred<void>();
  await account.restore({ serverIdentityId: 'srv_monitoring_checks_paged', machines: [], httpAnswers: {
    'POST /v3/automations/query': { select: input => {
      if (typeof input === 'object' && input !== null && 'savedHealthWatchers' in input) return { body: { savedHealthWatchers: [], nextCursor: null } };
      const next = typeof input === 'object' && input !== null && 'cursor' in input && input.cursor === 'cursor-2';
      return next
        ? { body: { automations: [second], nextCursor: null }, respondAfter: nextPage.promise }
        : { body: { automations: [first], nextCursor: 'cursor-2' } };
    } },
  } });
  await act(async () => { storage.setState({ automations: { '1': healthCheckSummary('1') }, isDataReady: true, automationDefinitionNextCursor: 'cursor-2' }); });
  const screen = await renderScreen(<InboxArtifactSourceBoundary>
    <AppPaneProvider><MonitoringScreen /></AppPaneProvider>
  </InboxArtifactSourceBoundary>);
  try {
    // The known Check stays listed while the Automation read continues by itself: no Show more to press.
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(checkRowId('1')), screen.getTextContent()).not.toBeNull());
  } finally {
    nextPage.resolve();
  }
  await waitForHomeGovernance(() => expect(screen.findHostByTestId(readCheckRowId('2'))).not.toBeNull());
  expect(screen.findHostByTestId(readCheckRowId('1'))).not.toBeNull();
  expect(screen.findHostByTestId('monitoring.checks.paging.more')).toBeNull();
});

it('keeps a known Check pending until its current definition and content are available', async () => {
  const first = await healthCheckDetail('1');
  const definitionPage = createDeferred<void>();
  const definitionPath = '/v3/automations/query';
  const isWatcherSelection = (input: unknown) => typeof input === 'object' && input !== null && 'savedHealthWatchers' in input;
  const isFilteredSelection = (input: unknown) => typeof input === 'object' && input !== null
    && ('legacySessionLifecycleSelections' in input || 'managedTargetUnindexed' in input
      || 'retainedPreviewEnrollments' in input || isWatcherSelection(input));
  await account.restore({ serverIdentityId: 'srv_monitoring_checks_overlap', machines: [], httpAnswers: {
    [`POST ${definitionPath}`]: { select: input => isWatcherSelection(input)
      ? { body: { savedHealthWatchers: [], nextCursor: null } }
      : { body: { automations: [first], nextCursor: null }, respondAfter: definitionPage.promise } },
  } });
  const before = account.home.requests.length;
  const definitionReads = () => account.home.requests.slice(before)
    .filter(request => request.path.split('?')[0] === definitionPath && !isFilteredSelection(request.input));
  await act(async () => {
    storage.setState({ automations: { '1': healthCheckSummary('1') }, isDataReady: true, automationDefinitionNextCursor: null });
  });
  const screen = await renderScreen(<InboxArtifactSourceBoundary>
    <AppPaneProvider><MonitoringScreen /></AppPaneProvider>
  </InboxArtifactSourceBoundary>);
  try {
    await waitForHomeGovernance(() => expect(definitionReads()).toHaveLength(1));
    // Last-known-good continuity (5232e9a0a5d): the stored summary keeps its row while the definition
    // page is pending, but not the definition's content.
    expect(screen.findHostByTestId(checkRowId('1'))).not.toBeNull();
    expect(screen.getTextContent()).not.toContain('shop.example');
  } finally {
    definitionPage.resolve();
  }
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('shop.example'));
  expect(screen.getTextContent()).toContain('/ready');
  expect(definitionReads()).toHaveLength(1);
});

it('names a Check for a local Environment with one Artifact header read', async () => {
  const serverIdentityId = 'srv_monitoring_checks_name';
  const detail = createDeploymentEnvironmentDetailV1({
    environment: createDeploymentEnvironmentHeaderV1({ id: 'shop', serverId: serverIdentityId }),
  });
  const name = 'Shop Environment';
  const { serverId } = await account.restore({ serverIdentityId, machines: [], httpAnswers: {
    'POST /v3/automations/query': { body: { automations: [await healthCheckDetail('1', 'http://localhost/ready')], nextCursor: null } },
    '/v1/deployments/environments': { body: { ok: true, items: [detail.environment], nextCursor: null } },
  } });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const writer = await captureLazyActionAccountContext(serverId);
  try {
    await writer.createArtifactDocument({ artifactId: detail.environment.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: name },
      body: JSON.stringify({ ...detail.content, name }) });
  } finally {
    writer.dispose();
  }
  const before = account.home.requests.length;
  await act(async () => { storage.setState({ automations: { '1': healthCheckSummary('1') }, isDataReady: true,
    automationDefinitionNextCursor: null }); });
  const screen = await renderScreen(<InboxArtifactSourceBoundary>
    <AppPaneProvider><MonitoringScreen /></AppPaneProvider>
  </InboxArtifactSourceBoundary>);
  await vi.waitFor(() => expect(screen.getTextContent()).toContain(name));
  const reads = account.home.requests.slice(before).filter(request => request.path === '/v1/artifacts/read'
    && JSON.stringify(request.input).includes(detail.environment.contentArtifactId));
  expect(reads.map(request => request.input)).toEqual([{ artifactIds: [detail.environment.contentArtifactId], projection: 'headers' }]);
});

it('scopes Monitoring Domain reads to the referenced domainIds instead of reading the whole-Account Domain page', async () => {
  const { sealAutomationTriggerDefinitionStoredEnvelopeV1 } = await import('@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent');
  const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const { AutomationSourceSelectorIdV1Schema } = await import('@happier-dev/protocol/automations/automationEventDeclarationV1');
  const { DeploymentDomainHeaderV1Schema } = await import('@happier-dev/protocol/deployments/deploymentDomainV1');
  const { DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/deploymentArtifactKindsV1');
  const serverIdentityId = 'srv_monitoring_checks_domains';
  const detail = createDeploymentEnvironmentDetailV1({
    environment: createDeploymentEnvironmentHeaderV1({ id: 'shop', serverId: serverIdentityId }),
  });
  const domain = DeploymentDomainHeaderV1Schema.parse({
    v: 1, id: 'domain-shop', environmentId: detail.environment.id, targetLinkId: 'target-shop', revision: 1,
    state: 'active', contentArtifactId: 'artifact-domain-shop', contentHeaderVersion: 1, contentBodyVersion: 1,
    createdByAccountId: 'account', createdAtMs: 1, updatedAtMs: 1,
  });
  const summary = healthCheckSummary('1');
  const { detail: _privateDetail, linkedExistingSessionId: _linkedSession, ...summaryInput } = summary;
  const trigger = summary.triggers[0]!;
  if (trigger.kind !== 'pluginEvent') throw new Error('Expected health Event fixture');
  const domainCheckDetail = AutomationDefinitionDetailSchema.parse({ ...summaryInput, targetType: null, existingSessionId: null,
    observationOnly: { kind: 'observationOnly', templateVersion: summary.templateVersion },
    triggers: [{ ...trigger, triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'plain' as const,
      binding: { v: 1, automationId: summary.id, triggerId: trigger.id, triggerRevision: trigger.revision,
        triggerKind: 'pluginEvent', eventRef: trigger.eventRef, sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(trigger.sourceSelectorId) },
      definition: { v: 1, sourceInstanceId: 'health:shop:domain', displayLabel: 'Domain check',
        sourceConfig: { v: 1, subject: { kind: 'environment', environmentId: 'shop' }, checks: [{ checkId: 'domain-http',
          kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
          binding: { kind: 'domain', domainId: domain.id, targetLinkId: domain.targetLinkId, condition: 'domain_probe_failed' },
          config: {}, periodMs: 300_000, consecutiveFailuresBeforeAlerting: 1 }] },
        filter: null, maximumObservationAgeMs: null },
    })) }] });
  const domainQueries: string[][] = [];
  const { serverId } = await account.restore({ serverIdentityId, machines: [], httpAnswers: {
    'POST /v3/automations/query': { body: { automations: [domainCheckDetail], nextCursor: null } },
    '/v1/deployments/domains': { select: (_body, request) => {
      const url = new URL(request.url);
      domainQueries.push(url.searchParams.getAll('domainIds'));
      return { body: { ok: true, items: [{ domain, environment: detail.environment }], artifacts: [], nextCursor: null } };
    } },
  } });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const writer = await captureLazyActionAccountContext(serverId);
  try {
    await writer.createArtifactDocument({ artifactId: detail.environment.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Shop' },
      body: JSON.stringify({ ...detail.content, name: 'Shop' }) });
    if (!domain.contentArtifactId) throw new Error('Expected a Domain content artifact');
    await writer.createArtifactDocument({ artifactId: domain.contentArtifactId,
      header: { kind: DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, title: 'shop.example' },
      body: JSON.stringify({ hostname: 'shop.example', target: { service: 'web', containerPort: 80 } }) });
  } finally {
    writer.dispose();
  }
  await act(async () => { storage.setState({ automations: { '1': summary }, isDataReady: true, automationDefinitionNextCursor: null }); });
  const screen = await renderScreen(<InboxArtifactSourceBoundary>
    <AppPaneProvider><MonitoringScreen /></AppPaneProvider>
  </InboxArtifactSourceBoundary>);
  await vi.waitFor(() => expect(domainQueries.length).toBeGreaterThan(0));
  expect(domainQueries).toEqual([[domain.id]]);
});

it('shows a number’s check with its stored looks on Monitoring’s own route', async () => {
  const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
  const { createWorkflowAutomationDetailFixture } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
  const { WorkspaceRouteBody } = await import('@/app/(app)/monitoring/index');
  const triggerId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
  const { executionRecipe: _recipe, ...stored } = createWorkflowAutomationDetailFixture({ id: 'signups', revision: 1, triggerId });
  const automation = AutomationDefinitionDetailSchema.parse({ ...stored, enabled: true, name: 'Newsletter signups', assignments: [],
    hostedDataViewArtifactId: 'view-signups', observationOnly: { kind: 'observationOnly', templateVersion: 1, hostedDataViewAlert: {
      condition: { kind: 'threshold', threshold: 50, direction: 'below', seasonality: 'none', cooldownMs: 900_000,
        series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] } },
      destination: { connectionId: '38ab58f5-3db7-4e56-8e55-741a57e2cc16', endpoint: { kind: 'direct', audience: 'direct', id: '12345' } } } } });
  const at = Date.now() - 60_000;
  await account.restore({ serverIdentityId: 'srv_monitoring_numbers', currentAccount: true, machines: [], httpAnswers: {
    'POST /v3/automations/query': { select: body => ({ body: (body as { savedHealthWatchers?: unknown }).savedHealthWatchers
      ? { savedHealthWatchers: [], nextCursor: null } : { automations: [automation], nextCursor: null } }) },
    'GET /v3/automations': { body: { automations: [automation], nextCursor: null } },
    'POST /v3/automations/runs/workflow-storage': { select: body => {
      expect(body).toEqual({ operation: 'readings', triggerIds: [triggerId] });
      return { body: { readingsByTriggerId: { [triggerId]: [
        { runId: 'run-2', reading: { at, outcome: 'crossed', value: 44, limits: [50] } },
        { runId: 'run-1', reading: { at: at - 86_400_000, outcome: 'good', value: 61, limits: [50] } },
      ] } } };
    } },
  } });
  const screen = await renderScreen(<InboxArtifactSourceBoundary>
    <AppPaneProvider><WorkspaceRouteBody /></AppPaneProvider>
  </InboxArtifactSourceBoundary>);
  const needYou = () => screen.root.findAll(node => node.props.testID === 'monitoring.glance.needYou')[0]?.props.children;
  await waitForHomeGovernance(() => expect(needYou()).toBe('1 needs you'));
  expect(screen.getTextContent()).toMatch(/Newsletter signups.*44/s);
}, 60_000);

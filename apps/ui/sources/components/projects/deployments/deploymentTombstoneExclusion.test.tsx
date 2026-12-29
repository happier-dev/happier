import * as React from 'react';
import { createHash } from 'node:crypto';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { WidgetFrameBodyRowsContext } from '@/components/widgets/frame/widgetFrameBody';
import { getStorage } from '@/sync/domains/state/storage';
import { MachineServicesListResultV1Schema } from '@happier-dev/protocol';
import { AutomationDefinitionDetailsResponseSchema, AutomationDefinitionDetailsRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { PluginAccountStorageReadResponseV1Schema } from '@happier-dev/protocol/plugins/data/accountKvV1';
import { healthResultCheckpointKey, retainHealthResult } from '@happier-dev/plugins-machine-services/health-results';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installHostResourceWatchSocket } from './resourceWatchSocket.testFixture';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { act, createDeferred, renderScreen as renderScreenWithoutAuth, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import {
  buildDeploymentAccountChangeV1,
  DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
  DeploymentActionOutputSchemasV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { AllDeploymentsView } = await import('./AllDeploymentsScreen');
const { ServicesColumnView } = await import('./ServicesColumn');
const { ProjectDeploymentsView } = await import('./ProjectDeploymentsBody');
const { useDeploymentProject, useServicesDeploymentInventory } = await import('./useDeploymentProject');
const { useDeploymentEnvironment } = await import('./useDeploymentReads');
const { createDeploymentActions } = await import('./deploymentActions');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { AccountNoticeInvestigationBoundary } = await import('@/hooks/inbox/AccountNoticeInvestigationProvider');

function renderScreen(body: React.ReactNode) {
  return renderScreenWithoutAuth(<AuthProvider initialCredentials={null}>{body}</AuthProvider>);
}

const shown = { mounted: true, visible: true, focused: true };

describe('deleted Environment tombstone exclusion', () => {
  beforeEach(() => homes.reset());
  afterEach(() => {
    routerMock.spies.push.mockClear();
    standardCleanup();
  });

  it('drops an erased Account’s shared Environment from the guest’s open list on the deployment change', async () => {
    const serverId = await homes.addHome({
      name: 'Guest Home', serverUrl: 'https://guest-home.test', accountId: 'guest', currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const shared = createDeploymentEnvironmentHeaderV1({
      id: 'shared-environment', serverId, projectSourceId: 'shared-project',
      owner: { kind: 'account', accountId: 'leaving-account' }, contentRedacted: true,
    });
    const healthy = createDeploymentEnvironmentHeaderV1({
      id: 'healthy-environment', serverId, projectSourceId: 'healthy-project',
      owner: { kind: 'account', accountId: 'guest' }, contentRedacted: true,
    });
    let items = [shared, healthy];
    homes.answer(serverId, '/v1/deployments/environments', {
      select: () => ({ body: { ok: true, items, nextCursor: null } }),
    });

    function Harness() {
      const read = useServicesDeploymentInventory(account.accountLifetime, shown);
      return <AllDeploymentsView read={read} serverId={serverId} lifetime={account.accountLifetime}
        controller={read.controller} demand={shown} />;
    }

    const screen = await renderScreen(<Harness />);
    const sharedRow = () => screen.findByTestId(`all-deployments.row.${shared.id}`);
    try {
      await act(async () => {
        await waitForTestEvent(screen.subscribe, sharedRow, row => row !== null);
      });
      items = [healthy];
      expect(sharedRow()).not.toBeNull();
      const change = buildDeploymentAccountChangeV1({
        projectSourceId: shared.projectSourceId, environmentId: shared.id, revision: shared.revision + 1,
      });
      await act(async () => {
        await publishHomeAccountChange(serverId, [change.entityId], { changeKinds: ['account'] });
        await waitForTestEvent(screen.subscribe, sharedRow, row => row === null);
      });
      expect(screen.findByTestId(`all-deployments.row.${healthy.id}`)).not.toBeNull();
    } finally {
      await screen.unmount();
      account.dispose();
    }
  });

  it('excludes a deleted Environment created by deployments.environments.delete from the sidebar, Environment list, and count while keeping the tombstone readable', async () => {
    const serverId = await homes.addHome({
      name: 'Tombstone Home',
      serverUrl: 'https://tombstone-home.test',
      accountId: 'alice',
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const liveA = createDeploymentEnvironmentHeaderV1({
      id: 'env-live-a',
      serverId,
      projectSourceId: 'project-a',
      contentArtifactId: 'artifact-live-a',
      owner: { kind: 'account', accountId: 'alice' },
    });
    const discarded = createDeploymentEnvironmentHeaderV1({
      id: 'env-discarded',
      serverId,
      projectSourceId: 'project-a',
      contentArtifactId: 'artifact-discarded',
      owner: { kind: 'account', accountId: 'alice' },
    });
    const liveB = createDeploymentEnvironmentHeaderV1({
      id: 'env-live-b',
      serverId,
      projectSourceId: 'project-b',
      contentArtifactId: 'artifact-live-b',
      owner: { kind: 'account', accountId: 'alice' },
    });
    const contentBody = JSON.stringify(createDeploymentEnvironmentDetailV1().content);
    await account.createArtifactDocument({
      artifactId: liveA.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
      body: contentBody,
    });
    await account.createArtifactDocument({
      artifactId: discarded.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Preview discard' },
      body: contentBody,
    });
    await account.createArtifactDocument({
      artifactId: liveB.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' },
      body: contentBody,
    });

    const records = new Map<string, DeploymentEnvironmentHeaderV1>([
      [liveA.id, liveA],
      [discarded.id, discarded],
      [liveB.id, liveB],
    ]);

    homes.answer(serverId, '/v1/deployments/environments', {
      select: (_body, request) => {
        const url = new URL(request.url);
        const includeDeleted = url.searchParams.get('includeDeleted') === 'true';
        const projectSourceId = url.searchParams.get('projectSourceId');
        const items = [...records.values()].filter(row =>
          (includeDeleted || row.deletedAtMs === undefined)
          && (projectSourceId === null || row.projectSourceId === projectSourceId),
        );
        return {
          body: {
            ok: true,
            items,
            projectSources: [
              { id: 'project-a', name: 'Alpha' },
              { id: 'project-b', name: 'Beta' },
            ],
            nextCursor: null,
          },
        };
      },
    });
    homes.answer(serverId, `GET /v1/deployments/environments/${discarded.id}`, {
      select: () => ({
        body: { ok: true, environment: records.get(discarded.id)!, targetLinks: [] },
      }),
    });
    homes.answer(serverId, `POST /v1/deployments/environments/${discarded.id}/delete`, {
      select: () => {
        const current = records.get(discarded.id)!;
        const tombstoned: DeploymentEnvironmentHeaderV1 = {
          ...current,
          revision: current.revision + 1,
          deletedAtMs: 1_700_000_000_000,
          updatedAtMs: 1_700_000_000_000,
        };
        records.set(discarded.id, tombstoned);
        return {
          body: DeploymentActionOutputSchemasV1['deployments.environments.delete'].parse({
            ok: true,
            environmentId: discarded.id,
            revision: tombstoned.revision,
            detached: true,
          }),
        };
      },
    });

    let latestTombstone: DeploymentEnvironmentHeaderV1 | null = null;
    function Harness() {
      const servicesRead = useServicesDeploymentInventory(account.accountLifetime, shown);
      const exactRead = useDeploymentEnvironment(servicesRead.controller, discarded.id, shown);
      latestTombstone = exactRead.snapshot.value?.environment ?? null;
      return (
        <>
          <AllDeploymentsView
            read={servicesRead}
            serverId={serverId}
            lifetime={account.accountLifetime}
            controller={servicesRead.controller}
            demand={shown}
          />
          <ServicesColumnView
            read={servicesRead}
            serverId={serverId}
            lifetime={account.accountLifetime}
            selection={{ kind: 'project', projectSourceId: 'project-a' }}
            controller={servicesRead.controller}
            create={null}
            pinnedEnvironmentIds={[]}
            onTogglePinned={() => {}}
            onNavigate={() => {}}
            grouping="project"
            onGroupingChange={() => {}}
          />
        </>
      );
    }

    const screen = await renderScreen(<Harness />);
    try {
      await act(async () => {
        await waitForTestEvent(
          screen.subscribe,
          () => screen.findByTestId(`all-deployments.row.${discarded.id}`),
          node => node !== null,
        );
      });
      expect(screen.findByTestId(`services-column:environment:${discarded.id}`)).not.toBeNull();
      expect(screen.getTextContent()).toContain('3 environments in 2 projects');

      const deleted = await createDeploymentActions(account.accountLifetime, discarded.projectSourceId).deleteEnvironment(
        {
          environmentId: discarded.id,
          expectedRevision: discarded.revision,
          requestKey: 'discard-tombstone',
          detachKeepRunning: true,
        },
        { confirmed: true },
      );
      expect(deleted).toMatchObject({ ok: true, environmentId: discarded.id });

      const change = buildDeploymentAccountChangeV1({
        projectSourceId: discarded.projectSourceId,
        environmentId: discarded.id,
        revision: discarded.revision + 1,
      });
      await act(async () => {
        await publishHomeAccountChange(serverId, [change.entityId], { changeKinds: ['account'] });
      });

      await vi.waitFor(() => {
        expect(latestTombstone?.deletedAtMs).toBe(1_700_000_000_000);
        expect(screen.findByTestId(`all-deployments.row.${discarded.id}`)).toBeNull();
      }, { timeout: 2000 });
      expect(screen.findByTestId(`services-column:environment:${discarded.id}`)).toBeNull();
      expect(screen.findByTestId(`all-deployments.row.${liveA.id}`)).not.toBeNull();
      expect(screen.findByTestId(`all-deployments.row.${liveB.id}`)).not.toBeNull();
      expect(screen.getTextContent()).toContain('2 environments in 2 projects');
      expect(screen.getTextContent()).not.toContain('3 environments in 2 projects');
    } finally {
      await screen.unmount();
      account.dispose();
    }
  });

  it('excludes a deleted Environment from the Project environments page and rail without showing a Removed group', async () => {
    const serverId = await homes.addHome({
      name: 'Project Tombstone Home',
      serverUrl: 'https://project-tombstone.test',
      accountId: 'alice',
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const discarded = createDeploymentEnvironmentHeaderV1({
      id: 'env-only-discarded',
      serverId,
      projectSourceId: 'project-only',
      contentArtifactId: 'artifact-only-discarded',
      owner: { kind: 'account', accountId: 'alice' },
    });
    await account.createArtifactDocument({
      artifactId: discarded.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Discarded' },
      body: JSON.stringify(createDeploymentEnvironmentDetailV1().content),
    });

    let current: DeploymentEnvironmentHeaderV1 = discarded;
    homes.answer(serverId, '/v1/deployments/environments', {
      select: (_body, request) => {
        const includeDeleted = new URL(request.url).searchParams.get('includeDeleted') === 'true';
        return {
          body: {
            ok: true,
            items: includeDeleted || current.deletedAtMs === undefined ? [current] : [],
            nextCursor: null,
          },
        };
      },
    });
    homes.answer(serverId, `GET /v1/deployments/environments/${discarded.id}`, {
      select: () => ({ body: { ok: true, environment: current, targetLinks: [] } }),
    });
    homes.answer(serverId, `POST /v1/deployments/environments/${discarded.id}/delete`, {
      select: () => {
        current = {
          ...current,
          revision: current.revision + 1,
          deletedAtMs: 1_700_000_000_000,
          updatedAtMs: 1_700_000_000_000,
        };
        return {
          body: DeploymentActionOutputSchemasV1['deployments.environments.delete'].parse({
            ok: true,
            environmentId: discarded.id,
            revision: current.revision,
            detached: true,
          }),
        };
      },
    });

    const deleted = await createDeploymentActions(account.accountLifetime, discarded.projectSourceId).deleteEnvironment(
      {
        environmentId: discarded.id,
        expectedRevision: discarded.revision,
        requestKey: 'discard-only-env',
        detachKeepRunning: true,
      },
      { confirmed: true },
    );
    expect(deleted).toMatchObject({ ok: true, environmentId: discarded.id });

    function ProjectHarness() {
      const { controller } = useDeploymentProject(account.accountLifetime, discarded.projectSourceId, shown);
      if (!controller) return null;
      return (
        <AccountNoticeInvestigationBoundary>
          <ProjectDeploymentsView
            controller={controller}
            demand={shown}
            lifetime={account.accountLifetime}
            serverId={serverId}
            accountId="alice"
            sourceId={discarded.projectSourceId}
          />
        </AccountNoticeInvestigationBoundary>
      );
    }

    const screen = await renderScreen(<ProjectHarness />);
    try {
      await vi.waitFor(() => {
        expect(screen.findByTestId('project-deployments.empty')).not.toBeNull();
      }, { timeout: 2000 });
      expect(screen.findByTestId('project-deployments.project.removed')).toBeNull();
      expect(screen.findByTestId(`project-deployments.project.removedRows.row.${discarded.id}`)).toBeNull();
      expect(screen.findByTestId(`project-deployments.project.environments.row.${discarded.id}`)).toBeNull();
    } finally {
      await screen.unmount();
      account.dispose();
    }
  });
});

it('recovers unread Status Check history on Retry and reconnect while sharing one fitted Machine watch', async () => {
  await homes.reset();
  const serverIdentityId = 'srv_status_home';
  const accountId = 'status-owner';
  const serverUrl = 'https://status-home.test';
  const serverId = await homes.addHome({ name: 'Status Home', serverUrl, serverIdentityId, accountId, currentAccount: true });
  const features = createRootLayoutFeaturesResponse({ features: { plugins: { enabled: true } },
    capabilities: { serverIdentity: { serverIdentityId } } });
  homes.answer(serverId, '/v1/features', { body: features });
  homes.answer(serverId, '/v1/features/authenticated', { body: features });
  const paths = PluginAvailabilityActionHttpPathsV1;
  const pluginId = HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1;
  const response = {
    availabilityCursor: 1, hostingCapability: { enabled: false }, release: null, packageAssets: [], uiArtifacts: [],
    intent: { pluginId, desiredVersion: null, enabled: true, offlineUiHosting: 'disabled', writableCollections: [], revision: 'status-home' },
  };
  homes.answer(serverId, `POST ${paths['account.plugins.availability.intent.read']}`, { body: response });
  homes.answer(serverId, `POST ${paths['account.plugins.availability.intents.list']}`, {
    body: { availabilityCursor: 1, pluginIds: [pluginId], failedPluginIds: [], intentReads: [{ pluginId, response }] },
  });
  homes.answer(serverId, `POST ${paths['account.plugins.availability.materializations.read']}`, {
    body: { availabilityCursor: 1, snapshots: [], inventoryComplete: true, releases: [] },
  });
  const { TokenStorage } = await import('@/auth/storage/tokenStorage');
  const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
  const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
  if (!credentials) throw new Error('Expected credentials for the Status Account');
  const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials, request: homes.request });
  const lifetime = captureActiveServerAccountScopeLifetime();
  try {
    expect(lifetime?.scope).toEqual({ serverId: serverIdentityId, accountId });
    if (!lifetime) throw new Error('Expected the restored Status Account');
    const { readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
    const availability = readPluginAccountAvailability(lifetime.scope);
    await availability.ensureCurrentAccountExecution(pluginId);
    expect(availability.readCurrentAccountKvCapability({ pluginId }).kind).toBe('available');
    const installationId = 'status-installation';
    const machineId = 'status-serving-machine';
    const outsideMachineId = 'status-outside-machine';
    const machines = [machineId, outsideMachineId].map(id => createHydratedPlainMachineFixture({
      id, accountId, machine: { installationId, active: true, activeAt: Date.now(), presenceProtocolVersion: 1 },
    }));
    getStorage().getState().applyMachines(machines, false, { sourceServerId: lifetime.scope.serverId, sourceAccountId: accountId,
      activityUpdates: machines.map(({ id, active, activeAt }) => ({ id, active, activeAt })) });
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async input => ({
      body: await createMachineReadBatchResponseFixture(input, id => ({
        ...createPlainMachineRowFixture({ id, accountId }), installationId,
      })).json(),
    }) });

    const links = [machineId, machineId, outsideMachineId].map((id, index) => createDeploymentTargetLinkHeaderV1({
      id: `status-link-${index}`, environmentId: `status-app-${index}`, machines: [id], activeDeploymentId: `serving-${index}`,
      members: [{ machineId: id, installationId, state: 'active' }],
    }));
    const items = links.map(link => createDeploymentEnvironmentHeaderV1({
      id: link.environmentId, serverId: lifetime.scope.serverId, runtimeTargetLinkId: link.id, contentRedacted: true,
      owner: { kind: 'account', accountId },
    }));
    homes.answer(serverId, 'GET /v1/deployments/environments', {
      body: { ok: true, items, runtimeTargetLinks: links, nextCursor: null },
    });

    const environmentId = items[0]!.id;
    const subject = { kind: 'environment', environmentId } as const;
    const sourceInstanceId = createHealthCheckSourceInstanceIdV1(subject);
    const automationId = '33333333-3333-4333-8333-333333333301';
    const triggerId = AutomationTriggerIdSchema.parse('33333333-3333-4333-8333-333333333302');
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('33333333-3333-4333-8333-333333333303');
    const triggerRevision = 1;
    const eventRef = HEALTH_CHECK_EVENT_REFS_V1.failed;
    const now = Date.now();
    const dayMs = 86_400_000;
    const names = ['Public endpoint', 'Internal endpoint'];
    const checks = names.map((name, index) => ({
      checkId: `endpoint-${index}`, name, kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
      binding: { kind: 'healthCheck' }, config: { endpoint: `https://endpoint-${index}.test`, expectStatus: 200 },
      periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1,
    }));
    const triggerDefinitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, automationId, triggerId, triggerRevision, triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
      definition: { v: 1, sourceInstanceId, sourceConfig: { v: 1, subject, checks },
        displayLabel: 'Deployment Checks', filter: null, maximumObservationAgeMs: null },
    });
    const automationPage = AutomationDefinitionDetailsResponseSchema.parse({
      automations: [{ id: automationId, name: 'Deployment Checks', description: null, enabled: true,
        workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null, templateVersion: 1,
        observationOnly: { kind: 'observationOnly', templateVersion: 1,
          deploymentEnvironment: { serverId: lifetime.scope.serverId, projectSourceId: items[0]!.projectSourceId, environmentId } },
        lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
        triggers: [{ kind: 'pluginEvent', id: triggerId, revision: triggerRevision, enabled: true, createdAt: 1, updatedAt: 1,
          eventRef, sourceSelectorId, sourceContractVersion: 1,
          observation: { kind: 'checkpointedPull', watcher: { machineId, machineInstallationId: installationId,
            pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, materializationId: 'services' } },
          sourceStatus: null, sourceCatalogStatus: null, triggerDefinitionEnvelope: JSON.stringify(triggerDefinitionEnvelope) }],
      }],
      nextCursor: null,
    });
    homes.answer(serverId, 'POST /v3/automations/query', { select: input => {
      const selection = AutomationDefinitionDetailsRequestSchema.safeParse(input);
      const healthSelection = selection.success ? selection.data.healthCheckSources : undefined;
      const requested = healthSelection && 'environmentId' in healthSelection ? healthSelection.environmentId : undefined;
      return { body: selection.success && (requested === undefined || requested === environmentId)
        ? automationPage : { automations: [], nextCursor: null } };
    } });
    const [publicCheck, internalCheck] = checks;
    if (!publicCheck || !internalCheck) throw new Error('Expected two saved Checks');
    const evidence = { v: 1 as const, items: [{ source: { kind: 'alert' as const, label: 'HTTP' },
      author: { kind: 'process' as const }, text: 'Retained HTTP observation' }] };
    const firstObservation = retainHealthResult(undefined, publicCheck.checkId, { observedAt: now - 2 * dayMs, status: 'up', evidence });
    const retained = {
      v: 1,
      members: [{ automationId, triggerId, triggerRevision, sourceSelectorId }],
      checks: [
        retainHealthResult(firstObservation, publicCheck.checkId, { observedAt: now, status: 'down', evidence }),
        retainHealthResult(undefined, internalCheck.checkId, { observedAt: now, status: 'up', evidence }),
      ],
    };
    let readable = true;
    let resultReads = 0;
    let heldResults: Promise<void> | undefined;
    homes.answer(serverId, `GET /v1/account/plugin-storage/${HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1}`, {
      select: async () => {
        resultReads++;
        await heldResults;
        if (!readable) return { status: 503, body: { error: 'temporarily_unavailable' } };
        return { body: PluginAccountStorageReadResponseV1Schema.parse({
          status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, values: {
            [healthResultCheckpointKey(sourceInstanceId)]: { version: 0, value: {
              source: { sourceInstanceId, subject }, current: retained,
            } },
          } } },
        }) };
      },
    });
    const actionId = 'machines.services.list';
    const actionPath = `/v1/actions/${actionId}`;
    homes.answer(serverId, `${actionPath}/execution-authorization`, { select: input => {
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse((input as { envelope: unknown }).envelope);
      if (envelope.target?.kind !== 'machine') throw new Error('Expected Machine Services admission');
      return { body: { v: 1, token: 'status-service-proof', binding: {
        serverIdentityId, accountId, authentication: { kind: 'account', tokenEpoch: 0 }, actionId,
        requestId: envelope.requestId, target: envelope.target, machineId: envelope.target.machineId,
        installationId, custodianAccountId: accountId, accountEncryptionMode: 'plain',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } } };
    } });
    const snapshot = MachineServicesListResultV1Schema.parse({
      kind: 'snapshot',
      services: links.slice(0, 2).map((link, index) => ({
        serviceId: `instance-${index}/web`, name: 'Web', authority: 'project', lifecyclePurpose: 'deployment',
        generation: 'generation-1', state: index === 0 ? 'healthy' : 'stopped', environmentId: link.environmentId,
        health: index === 0
          ? { status: 'up', observedAtMs: now, freshness: 'current' }
          : { status: 'down', observedAtMs: now, freshness: 'current', expectedDown: 'stop' },
        deployment: { deploymentId: link.activeDeploymentId, installationId, service: { kind: 'deployment', machineId,
          environmentId: link.environmentId, environmentInstanceId: `instance-${index}`, composeService: 'web',
          serviceId: `instance-${index}/web` } },
        capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false },
      })),
    });
    const bytes = Buffer.from(JSON.stringify(snapshot));
    const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    const reads: string[] = [];
    homes.answer(serverId, actionPath, { select: input => {
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse((input as { envelope: unknown }).envelope);
      const continuation = envelope.resourceContinuation;
      if (envelope.target?.kind !== 'machine' || continuation?.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) {
        throw new Error('Expected Machine Services resource read');
      }
      reads.push(envelope.target.machineId);
      return { body: { v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result: {
        ok: true, resource: continuation.params.resource, contentType: 'application/json',
        bytesBase64: bytes.toString('base64'), digest,
      } } } };
    } });
    const opens: string[] = [];
    let live = 0;
    const socket = installHostResourceWatchSocket(reference => {
      if (reference.hostRead !== actionId || !('machineId' in reference.input)) throw new Error('Expected a Machine scope');
      const target = reference.input.machineId;
      return { actionId, digest: () => digest, onOpen() { opens.push(target); live++; }, onDisconnect() { live--; } };
    });
    const { DeploymentStatusWidget } = await import('./DeploymentStatusWidget');
    const render = (active: boolean) => <InjectedAuthProvider credentials={credentials}>
      <PluginSurfaceFocusEligibilityProvider active={active}>
        <WidgetFrameBodyRowsContext.Provider value={4}>
          <DeploymentStatusWidget serverId={lifetime.scope.serverId} testID="home-status" />
        </WidgetFrameBodyRowsContext.Provider>
      </PluginSurfaceFocusEligibilityProvider>
    </InjectedAuthProvider>;
    try {
      const screen = await renderScreenWithoutAuth(render(true));
      const { measureMountedCollections } = await import('@/dev/testkit/render/renderInCollectionLayout');
      await measureMountedCollections(screen, { width: 720 });
      await vi.waitFor(() => {
        expect(screen.findByTestId(`home-status.environment.${items[0]!.id}`)).not.toBeNull();
        expect(screen.findByTestId(`home-status.environment.${items[1]!.id}`)).not.toBeNull();
        expect(live).toBe(1);
        expect(screen.getTextContent()).toContain('Public endpoint');
        expect(screen.getTextContent()).toContain('50%');
        expect(screen.getTextContent()).toContain('Stopped');
      });
      expect(screen.getTextContent()).not.toContain('Internal endpoint');
      const primaryStrip = () => screen.root.findAll(node => node.props.size === 'inline'
        && typeof node.props.label === 'string' && node.props.label.startsWith('Public endpoint')
        && Array.isArray(node.props.cells) && 'tone' in (node.props.cells[0] ?? {}))[0];
      const today = Math.floor(now / dayMs) * dayMs;
      const initialCells = primaryStrip()?.props.cells;
      expect(initialCells).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: String(today - 2 * dayMs), tone: 'up', valueLabel: '100%' }),
        expect.objectContaining({ key: String(today - dayMs), tone: 'unobserved' }),
        expect.objectContaining({ key: String(today), tone: 'down', valueLabel: '0%' }),
      ]));
      expect(screen.findByTestId(`home-status.environment.${items[2]!.id}`)).toBeNull();
      expect(opens).toEqual([machineId]);
      expect(reads).toEqual([machineId]);
      // The app's own check is down. While its results can't be read, the card says so and never calls the app healthy.
      const { t } = await import('@/text');
      const { buildPluginDomainAccountChangeEntityId, PluginDomainChangeEntrySchema } = await import('@happier-dev/protocol/changes');
      const { publishActivePluginCollectionChanges } = await import('@/sync/api/plugins/data/pluginCollectionChangeWatch');
      const resultsChanged = (cursor: number) => act(async () => {
        const hint = { pluginDomain: 'dataKv' as const, pluginId, keys: [healthResultCheckpointKey(sourceInstanceId)] };
        publishActivePluginCollectionChanges([PluginDomainChangeEntrySchema.parse({ kind: 'pluginDomain', cursor, changedAt: 1,
          entityId: buildPluginDomainAccountChangeEntityId(hint), hint })]);
      });
      expect(screen.getTextContent()).not.toContain(t('projects.deployments.healthUnknown'));
      readable = false;
      await resultsChanged(2);
      await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain(t('projects.deployments.monitoring.widgetChecksUnread'));
        expect(screen.getTextContent()).toContain(t('projects.deployments.healthUnknown'));
      });
      const retryButtons = () => screen.root.findAll(node => typeof node.type === 'string'
        && node.props.accessibilityLabel === t('common.retry') && typeof node.props.onPress === 'function');
      const retry = retryButtons();
      expect(retry).toHaveLength(1); // The fitted Environment without a Check has no Retry.
      readable = true;
      await act(() => retry[0]!.props.onPress());
      await vi.waitFor(() => expect(primaryStrip()?.props.cells).toEqual(initialCells));
      expect(retryButtons()).toHaveLength(0);

      readable = false;
      await resultsChanged(3);
      await vi.waitFor(() => expect(retryButtons()).toHaveLength(1));
      readable = true;
      const beforeReconnect = resultReads;
      await act(() => publishHomeAccountChange(lifetime.scope.serverId, undefined, { source: 'connected', changesCatchUp: true }));
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('50%'));
      expect(retryButtons()).toHaveLength(0);
      expect(resultReads - beforeReconnect).toBe(1);
      const cellsBeforeHide = primaryStrip()?.props.cells;
      const beforeHide = resultReads;
      await screen.update(render(false));
      await vi.waitFor(() => expect(live).toBe(0));
      expect(opens).toEqual([machineId]);
      // A checkpoint changes while hidden. The Account invalidates its KV snapshot without waking the widget.
      await resultsChanged(4);
      expect(resultReads).toBe(beforeHide);

      const reveal = createDeferred<void>();
      heldResults = reveal.promise;
      try {
        await screen.update(render(true));
        await vi.waitFor(() => {
          expect(live).toBe(1);
          expect(resultReads - beforeHide).toBe(1);
        });
        expect(opens).toEqual([machineId, machineId]);
        expect.soft(primaryStrip()?.props.cells).toEqual(cellsBeforeHide);
        expect(retryButtons()).toHaveLength(0);
      } finally {
        readable = false;
        heldResults = undefined;
        await act(() => reveal.resolve());
      }
      await vi.waitFor(() => expect(retryButtons()).toHaveLength(1));
      expect(primaryStrip()).toBeUndefined();
      expect(resultReads - beforeHide).toBe(1);
      await act(() => connection.dispose());
      expect(lifetime?.isCurrent()).toBe(false);
      await vi.waitFor(() => {
        expect(screen.findByTestId('home-status.unavailable')).not.toBeNull();
        expect(live).toBe(0);
      });
    } finally {
      standardCleanup();
      socket.mockRestore();
    }
  } finally {
    await connection.dispose();
    await homes.reset();
  }
});

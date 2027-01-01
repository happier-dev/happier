import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import * as React from 'react';
import { t } from '@/text';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1, selectDeploymentRuntimeTargetLinkV1, type DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import type { DeploymentEnvironmentHeaderWithContentV1 } from '@happier-dev/protocol/deployments/deploymentHeadersV1';
import type { DeploymentTargetLinkHeaderWithContentV1 } from '@happier-dev/protocol/deployments/deploymentTargetLinkHeaderV1';
import { createDeploymentSecretVariableBindingV1, createDeploymentVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { DeploymentOwnServerContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DeploymentBackupActionInputSchemasV1, type DeploymentBackupConfigurationV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { DeploymentActionInputSchemasV1, DeploymentActionOutputSchemasV1, DeploymentEnvironmentListResultV1Schema, readDeploymentActionOperationRequestIdV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
  act,
  standardCleanup,
  changeTextTestInstance,
  waitForTestEvent,
} from '@/dev/testkit';
import { renderAccountScreen as renderScreen } from '@/dev/testkit/render/renderAccountScreen';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installBundledPluginUiDeclarationsForTest } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace';
import { DeploymentTemplateV1Schema, BUILT_IN_REGISTRY_SOURCES_V1, projectPluginRegistrySourceDeclarationV1,
  REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries';
import { listHappierAppCatalogV1, readHappierAppCatalogItemV1 } from '@happier-dev/protocol/registries/formats/happierAppCatalog';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { DeploymentTemplateInstantiateInputV1Schema, DeploymentTemplateInstantiateResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { bindMachineAccessActionHttpRequestV1 } from '@happier-dev/protocol/actions';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ACTION_OPERATION_REVISION_EPHEMERAL_EVENT_V1, ActionOperationSnapshotV1Schema,
  projectActionOperationSnapshotForV1Reader, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { resolveInvocationAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { decodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { AutomationDefinitionDetailsResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { createNightlyBackupsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/backupExamples';
import { MachineServicesListInputV1Schema, MachineServicesListResultV1Schema } from '@happier-dev/protocol/actions/specs/machine/services';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { ManagedMachineActionInputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MachineFirewallTransitionFactsV1Schema } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { SavedSecretCatalogEntryV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { DATABASE_PLUGIN_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { DatabaseTargetsListInputV1Schema, type DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import { databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { databaseActionMetadata } from '@happier-dev/plugin-sdk/actions';
import { manifest as WORKBENCH_MANIFEST } from '@happier-dev/plugins-database-workbench/manifest';
import { PluginAvailabilityActionHttpPathsV1, PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1, PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { PLUGIN_MANIFEST as BACKUP_PLUGIN_MANIFEST } from '../../../../../../packages/plugins/backup-destinations/src/manifest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { BACKUP_VAULT_DESTINATION_REF_V1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { DaemonContributionRegistryProjectionDescribeResponseSchema, PluginProjectionV2Schema, PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { registerCurrentUiContextActionPort } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { createCurrentUiContextVoiceToolPort } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createPluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const routerMock = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => routerMock.module);
const machineRpc = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(request => machineRpc.read(request)));
// Native recycler layout is a platform boundary; real row renderers run beneath it.
vi.mock('@legendapp/list/react-native', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/legendList')).createCapturingLegendListMock({
    original: await importOriginal<Record<string, unknown>>() }).module);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      renderCustomModals: true,
    }).module,
);

// Only the Home's HTTP boundary is answered; the page's real Action front door, executor and parsers run.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } =
  await import('@/sync/ops/actions/actionAccountContext');
const { DeploymentDatabasePage } = await import('./DeploymentDatabasePage');
const { actionOperationStore } =
  await import('@/sync/domains/actionOperations/actionOperationStore');
const { consumeActionOperationSnapshotPush } =
  await import('@/sync/domains/actionOperations/consumeActionOperationSnapshotPush');
const { ModalProvider } = await import('@/modal');
const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
const { resetSavedSecretCatalogEngineForTests } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
const { resetSavedSecretCatalogSnapshotsForTests } = await import('@/sync/store/settings/savedSecretCatalogSnapshot');

afterEach(async () => {
  const { Modal } = await import('@/modal');
  Modal.hideAll();
  actionOperationStore.reset();
  resetSavedSecretCatalogEngineForTests();
  resetSavedSecretCatalogSnapshotsForTests();
  await standardCleanup();
  await homes.reset();
});

const shown = { mounted: true, visible: true, focused: true };
const noReview = { pendingId: null, request: () => {}, open: () => {} };
const page = 'project-deployments.database';
const previousBackupCompletedAt = Date.parse('2026-11-06T09:30:00Z');

function receiveBackupActivity(serverId: string, snapshot: ActionOperationSnapshotV1) {
  return consumeActionOperationSnapshotPush({
    update: { type: ACTION_OPERATION_REVISION_EPHEMERAL_EVENT_V1, machineId: snapshot.scope.machineId,
      content: { t: 'encrypted', c: 'fixture-ciphertext' } },
    accountEncryptionMode: 'e2ee', accountId: snapshot.scope.accountId, sourceServerId: serverId,
    openSnapshot: () => projectActionOperationSnapshotForV1Reader(snapshot),
    readSnapshot: async () => ({ kind: 'found', operation: snapshot }),
  });
}
let homeCount = 0;
const snapshotId = 'c'.repeat(64);

function manifest(environmentId: string, id: string, time: string) {
  return {
    schemaVersion: 1,
    environmentId,
    sourceId: 'database',
    kind: 'dump',
    configRevision: 1,
    repositoryId: 'a'.repeat(64),
    producerChecksumSha256: 'b'.repeat(64),
    totalBytesProcessed: 42,
    totalFilesProcessed: 1,
    snapshot: {
      snapshotId: id,
      treeId: 'd'.repeat(64),
      hostname: 'runtime',
      time,
      paths: ['dump'],
      tags: [],
    },
  };
}

type InventoryRefusal = 'effect_in_progress' | 'repository_password_incorrect' | 'server_unreachable';

type Answers = Readonly<{
  history?: unknown;
  backupHistoryUnavailable?: boolean;
  backupSchedulesUnavailable?: boolean;
  backupConfigRevision?: () => number;
  backupRunBusy?: boolean;
  backupRunFailure?: 'backup_source_not_running' | 'approval_canceled';
  holdBackupReply?: () => Promise<void>;
  /** The computer's running backup, held open; it answers whether its own Stop ended it. */
  backupRunning?: (requestId: string) => Promise<'cancelled' | null>;
  restoreSafetyCopy?: () => boolean;
  bindingRefusal?: string;
  missedSchedule?: boolean;
  inventoryBeforeRead?: (signal: AbortSignal | null | undefined) => Promise<InventoryRefusal | null> | InventoryRefusal | null;
}>;

/** A Postgres Environment opened on its Database page; the receipt keeps a pre-migration backup when asked. */
async function answerConnectDestination(account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>, serverId: string,
  destination: Readonly<{
    environment: DeploymentEnvironmentHeaderWithContentV1;
    content: NonNullable<DeploymentEnvironmentReadDetailV1['content']>;
    targetLinks: readonly DeploymentTargetLinkHeaderWithContentV1[];
  }>, defer?: Promise<void>) {
  const { environment, content, targetLinks } = destination;
  await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
    header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: content.name }, body: JSON.stringify(content) });
  for (const link of targetLinks) {
    await account.createArtifactDocument({ artifactId: link.contentArtifactId,
      header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: content.name }, body: '{}' });
  }
  homes.answer(serverId, 'GET /v1/deployments/environments', { select: (_body, request) => {
    const projectSourceId = new URL(request.url).searchParams.get('projectSourceId');
    const included = !projectSourceId || projectSourceId === environment.projectSourceId;
    return { body: { ok: true, items: included ? [environment] : [], runtimeTargetLinks: included ? targetLinks : [],
      nextCursor: null, coverage: 'complete' } };
  } });
  homes.answer(serverId, `GET /v1/deployments/environments/${environment.id}`, { select: async () => {
    await defer;
    return { body: { ok: true, environment, targetLinks } };
  } });
}

async function renderDatabase(
  input: Readonly<{
    answers?: Answers;
    backupSurface?: 'settings' | 'workbench';
    workbenchDiscoveryRefused?: boolean | (() => 'deployment_content_unavailable' | 'plugin_service_unavailable' | null);
    deferWorkbenchDiscovery?: Promise<void>;
    redactedEnvironment?: boolean;
    noWorkbenchTarget?: boolean;
    workbenchUnavailable?: boolean;
    /** Read the Database subject and Workbench target through the real selected-Environment transport. */
    readDatabaseAutomations?: boolean;
    /** Pre-warm the controller's environment entry and hold deployments.data.size on a deferred promise. */
    warmEnvironment?: boolean;
    deferDatabaseSize?: Promise<void>;
    databaseRuntimeName?: string;
    countEnvironmentAcquisitions?: boolean;
    neverDeployed?: boolean;
    observeFirstCheckout?: () => void;
    noRuntimeLink?: boolean;
    detached?: boolean;
    /** Open from the Project Source route with a saved Workflow to link. */
    linkWorkflow?: string;
    databaseSizeActionRefused?: boolean;
    observeEnvironmentHealth?: import('@happier-dev/deployments').DeploymentReadTransportV1['observeEnvironmentHealth'];
    database?: string;
    retainedBackup?: boolean;
    noBackup?: boolean;
    backupForAnotherService?: boolean;
    /** The Environment's Compose file is stored in Happier (shareable from Settings), not in its repository. */
    storedDefinition?: boolean;
    databaseOnly?: boolean;
    deploy?: React.ComponentProps<typeof DeploymentDatabasePage>['deploy'];
    onOpenReceipt?: React.ComponentProps<typeof DeploymentDatabasePage>['onOpenReceipt'];
    restore?: React.ComponentProps<typeof DeploymentDatabasePage>['restore'];
    setBindings?: React.ComponentProps<typeof DeploymentDatabasePage>['setBindings'];
    /** The Environment shares the database on a private network (its saved export). */
    shared?: boolean;
    sharedDirectExport?: boolean;
    otherServiceExports?: boolean;
    databaseUsernameVariable?: string;
    /** The Environment only has a public export (must not be offered as a Connect choice). */
    publicExportOnly?: boolean;
    /** Source database declares both DB_USER (value) and DB_PASSWORD (secret ref) bindings. */
    databaseCredentials?: boolean;
    /** Source database declares DB_USER (value) and DB_PASSWORD as a plain value (must be refused by Connect). */
    plainPasswordCredential?: boolean;
    /** Register workflow.run.start for Cross-Machine Connect tests. */
    connectWorkflow?: boolean;
    connectForeignHome?: boolean;
    connectAcrossProjects?: boolean;
    /** Publish a joined private network with absent base firewall table and answer machines.setup.plan. */
    connectPrivateNetworkBaseSetup?: boolean;
    /** Publish a joined private network on the producer Machine with explicit admin-access policy/observation. */
    connectPrivateNetwork?: Readonly<{
      adminAccess?: import('@happier-dev/protocol/machines/adminAccessV1').MachineAdminAccessV1;
      adminObservation?: import('@happier-dev/protocol/machines/adminAccessV1').MachineAdminAccessObservationV1;
      firewallTable?: 'present' | 'absent';
    }>;
    connectConsumerUnlinked?: boolean;
    connectConsumerHasExistingVariable?: boolean;
    deferConnectConsumer?: Promise<void>;
    moveDestination?: boolean;
    localMoveBackup?: boolean;
    /** Exercise the picker across Projects and Machines through the public read transport. */
    movePickerScope?: boolean;
    /** The Machine refuses the Move Workflow's start. */
    refuseWorkflowStart?: boolean;
    moveDestinationWithApp?: boolean;
    sourceMultiMachine?: boolean;
    moveWritersUnavailable?: boolean;
    moveDestinationUnprotected?: boolean;
    /** The destination is a dedicated PostgreSQL that is not shared on a private network yet. */
    moveDestinationUnshared?: boolean;
    moveManagedDestination?: boolean;
    managed?: boolean;
    multipleManagedDatabases?: boolean;
    /** Keeps the last 3 copies (a prune-able retention) and also backs up the database's named data volume. */
    keepLastWithVolume?: boolean;
    /** Backups go to Happier Vault. */
    vaultBackup?: boolean;
  }> = {},
) {
  await homes.reset();
  // A fresh Home per case.
  const serverIdentityId = `srv_database_${++homeCount}`;
  const machineId = `machine-${homeCount}`;
  const serverId = await homes.addHome({
    name: 'Database',
    serverUrl: 'https://database-page.test',
    serverIdentityId,
    accountId: 'account-owner',
    currentAccount: true,
  });
  const account = await captureLazyActionAccountContext(serverId);
  if (input.connectWorkflow) {
    const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
    await loadSyncSingletonForTests();
  }
  const features = createRootLayoutFeaturesResponse({ features: { plugins: { enabled: true,
    ui: { enabled: true, hostedWeb: { enabled: false }, reactNativeBundles: { enabled: true } } } },
    capabilities: { serverIdentity: { serverIdentityId } } });
  homes.answer(serverId, '/v1/features', { body: features });
  homes.answer(serverId, '/v1/features/authenticated', { body: features });
  primeServerFeaturesSnapshot({ serverId: account.accountLifetime.scope.serverId, snapshot: { status: 'ready', features } });
  const normalizedManifest = PluginPortableReleaseManifestV1Schema.parse(WORKBENCH_MANIFEST);
  // The navigation test stops at the route. Supply the packaged renderer graph
  // at the app inventory boundary so the real availability owner can admit it.
  const view = normalizedManifest.contributes.ui.views.find(entry => entry.target.kind === 'deploymentEnvironment');
  const renderer = normalizedManifest.contributes.ui.renderers.find(entry => entry.id === view?.renderer);
  if (renderer?.kind !== 'reactNative') throw new Error('Expected the Workbench Environment renderer');
  const relativePath = `react-native/${renderer.artifact}/entry.cjs.bundle`;
  const bytes = new TextEncoder().encode('exports.renderSurface = () => null;');
  const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({
    artifactId: renderer.artifact, tier: 'reactNative', entry: relativePath,
    digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes }]),
    files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength }],
    builtWith: { bundler: 'esbuild', version: '0.27.2' },
    executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0',
  });
  installBundledPluginUiDeclarationsForTest([{ pluginId: normalizedManifest.id, pluginVersion: normalizedManifest.version,
    packageName: '@happier-dev/plugins-database-workbench', displayName: typeof normalizedManifest.displayName === 'string'
      ? normalizedManifest.displayName : normalizedManifest.displayName.fallback,
    normalizedManifest, artifactGraphs: [artifactGraph],
    entriesById: projectPluginPortableUiDeclarationsV1(normalizedManifest, [artifactGraph]) }]);
  const availability = PluginAvailabilityActionHttpPathsV1;
  homes.answer(serverId, `POST ${availability['account.plugins.availability.materializations.read']}`, {
    body: { availabilityCursor: 1, snapshots: [], inventoryComplete: true, releases: [] },
  });
  homes.answer(serverId, `POST ${availability['account.plugins.availability.intents.list']}`, {
    body: { availabilityCursor: 1, pluginIds: [normalizedManifest.id], failedPluginIds: [], nextCursor: null,
      intentReads: [{ pluginId: normalizedManifest.id, response: {
        availabilityCursor: 1, hostingCapability: { enabled: false }, release: null, packageAssets: [], uiArtifacts: [],
        intent: { pluginId: normalizedManifest.id, desiredVersion: null, enabled: !input.workbenchUnavailable,
          offlineUiHosting: 'disabled', writableCollections: [], revision: 'database-workbench' },
      } }] },
  });
  const base = createDeploymentEnvironmentDetailV1();
  const environmentId = base.environment.id;
  if (input.connectForeignHome) {
    const member = base.targetLinks[0]!.targetLink.members[0]!;
    const namedMachine = (host: string) => {
      const fixture = createMachineFixture({ id: member.machineId, activeAt: Date.now() });
      return { ...fixture, metadata: { ...fixture.metadata!, host } };
    };
    await publishMachineInventoryForTest(account.accountLifetime.scope, [namedMachine('Correct Machine')]);
    const other = await homes.addHome({ name: 'Other', serverUrl: 'https://other-database-home.test',
      serverIdentityId: `srv_${'9'.repeat(32)}`, accountId: 'other-account', currentAccount: true });
    const otherAccount = await captureLazyActionAccountContext(other);
    try {
      await publishMachineInventoryForTest(otherAccount.accountLifetime.scope, [namedMachine('Wrong Machine')]);
    } finally { otherAccount.dispose(); }
  }
  machineRpc.read.mockReset().mockRejectedValue(new Error('controller_unavailable'));
  const local = input.localMoveBackup ? BACKUP_PLUGIN_MANIFEST.contributes.backupDestinations?.find(entry => entry.resticTransport === 'local') : undefined;
  if (input.localMoveBackup) {
    if (!local) throw new Error('Expected the bundled local backup destination');
    const id = `${BACKUP_PLUGIN_MANIFEST.id}/${local.id}`;
    const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {
      backupDestinations: { family: 'backupDestinations', entriesById: {
        [id]: { id, pluginId: BACKUP_PLUGIN_MANIFEST.id, pluginVersion: BACKUP_PLUGIN_MANIFEST.version, definition: local },
      } },
    } });
    machineRpc.read.mockImplementation(async ({ method }) => {
      if (method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) throw new Error('controller_unavailable');
      return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection });
    });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: machineId, activeAt: Date.now() })]);
  }
  const backup: DeploymentBackupConfigurationV1 = {
    configRevision: 1,
    destinationRef: input.vaultBackup ? BACKUP_VAULT_DESTINATION_REF_V1 : {
      pluginId: 'happier.backup.destinations',
      localId: local?.id ?? 'open',
    },
    occurrenceId: 'nightly',
    config: local ? { path: '/srv/backups' } : {},
    credentialBindings: [],
    ownership: { environmentId, prefix: 'shop/' },
    sources: [
      {
        kind: 'dump' as const,
        sourceId: 'database',
        service: input.backupForAnotherService ? 'another-postgres' : 'postgres',
        consistency: 'logical' as const,
      },
      ...(input.keepLastWithVolume ? [{ kind: 'volume' as const, sourceId: 'postgres-data', service: 'postgres', volume: 'postgres-data', consistency: 'stopDuringCopy' as const }] : []),
    ],
    retention: input.keepLastWithVolume ? { kind: 'keep' as const, last: 3 } : { kind: 'keepEverything' as const },
  };
  const usernameVariable = input.databaseUsernameVariable ?? 'DB_USER';
  const authored = createDeploymentEnvironmentDetailV1({
    content: {
      ...base.content,
      ...(input.noBackup ? { backup: undefined } : { backup }),
      ...(input.storedDefinition ? { definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}`,
        document: input.moveDestination && !input.databaseOnly
          ? 'services:\n  app:\n    image: shop:1\n    environment:\n      DATABASE_URL: postgres://shop:password@postgres:5432/shop\n    depends_on: [postgres]\n  postgres:\n    image: postgres:17\n'
          : 'services:\n  postgres:\n    image: postgres:17\n'
            + (input.otherServiceExports ? '  web:\n    image: shop:1\n  metrics:\n    image: metrics:1\n' : ''),
        profiles: [], services: input.moveDestination && !input.databaseOnly ? ['app', 'postgres']
          : input.otherServiceExports ? ['postgres', 'web', 'metrics'] : ['postgres'],
        primaryService: input.moveDestination && !input.databaseOnly ? 'app' : 'postgres' } } : {}),
      ...(input.shared ? { ownServer: { rollout: 'recreate' as const, autoRestorePreviousRelease: true, serviceExports: [
        { key: 'database', service: 'postgres', containerPort: 5432, scheme: 'postgres', exposure: 'privateNetwork' as const,
          privateNetwork: 'shop-net' },
        ...(input.sharedDirectExport ? [{ key: 'database-direct', service: 'postgres', containerPort: 5433, scheme: 'postgres',
          exposure: 'privateNetwork' as const, privateNetwork: 'shop-net' }] : []),
      ] } } : input.otherServiceExports ? { ownServer: { rollout: 'recreate' as const, autoRestorePreviousRelease: true, serviceExports: [
        { key: 'postgres', service: 'web', containerPort: 80, scheme: 'http', exposure: 'privateNetwork' as const, privateNetwork: 'shop-net' },
        { key: 'postgres-2', service: 'metrics', containerPort: 9090, scheme: 'http', exposure: 'privateNetwork' as const, privateNetwork: 'shop-net' },
      ] } } : input.publicExportOnly ? { ownServer: { rollout: 'recreate' as const, autoRestorePreviousRelease: true, serviceExports: [
        { key: 'public-db', service: 'postgres', containerPort: 5432, scheme: 'postgres', exposure: 'public' as const },
      ] } } : {}),
      ...(input.databaseRuntimeName || input.databaseCredentials || input.plainPasswordCredential ? { bindings: [
        ...base.content.bindings,
        ...(input.databaseRuntimeName ? [createDeploymentVariableBindingV1({
          name: 'POSTGRES_DB', phase: 'runtime', source: { kind: 'value', value: input.databaseRuntimeName },
        })] : []),
        ...(input.databaseCredentials ? [
          createDeploymentVariableBindingV1({ name: usernameVariable, phase: 'runtime', source: { kind: 'value', value: 'happier' } }),
          createDeploymentSecretVariableBindingV1({ name: 'DB_PASSWORD', phase: 'runtime', resourceId: 'db-pass', resourceRevision: 2 }),
        ] : []),
        ...(input.plainPasswordCredential ? [
          createDeploymentVariableBindingV1({ name: 'DB_USER', phase: 'runtime', source: { kind: 'value', value: 'happier' } }),
          createDeploymentVariableBindingV1({ name: 'DB_PASSWORD', phase: 'runtime', source: { kind: 'value', value: 'plain-clear-password-never-copy' } }),
        ] : []),
      ] } : {}),
      template: {
        templateRef: {
          sourceId: 'apps',
          itemId: 'postgres',
          version: '17',
          ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` },
        },
        definition: {
          kind: 'stored',
          contentRevision: 1,
          composeDigest: `sha256:${'b'.repeat(64)}`,
        },
        services: ['postgres', 'mysql'],
        data: [{
          engine: 'postgres',
          version: '17',
          service: 'postgres',
          port: 5432,
          ...(input.databaseRuntimeName || input.databaseCredentials || input.plainPasswordCredential ? { variables: {
            ...(input.databaseRuntimeName ? { database: 'POSTGRES_DB' } : {}),
            ...(input.databaseCredentials || input.plainPasswordCredential ? { username: usernameVariable, password: 'DB_PASSWORD' } : {}),
          } } : {}),
        }, ...(input.movePickerScope ? [] : [{ engine: 'mysql' as const, service: 'mysql', port: 3306 }])],
      },
    },
  });
  if (input.managed) {
    authored.targetLinks.push({ targetLink: createDeploymentTargetLinkHeaderV1({
      id: 'managed-database', environmentId, role: 'data', targetKind: 'neon', machines: [], members: [],
      ...(input.detached ? { state: 'detached', detachedAtMs: 1 } as const : {}),
      source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.neon', localId: 'database' } },
    }), content: { data: { engine: 'postgres' },
      providerIdentity: { providerAccountId: 'organization', providerResourceId: 'project', providerEnvironment: 'main' },
      providerEnvironment: { kind: 'native', selection: { branchId: 'main' } }, credentialPrincipal: { kind: 'account', accountId: 'account-owner',
        purpose: { consumer: { pluginId: 'happier.deploy.neon', localId: 'database' }, purpose: 'database.manage' },
        target: { kind: 'account', account: { service: { pluginId: 'happier.deploy.neon', localId: 'database' }, accountId: 'token' } } } } });
  }
  // Each case uses its own Home and Machine.
  const detail = { ...authored, environment: { ...authored.environment,
    serverId: input.moveDestination || input.movePickerScope || input.readDatabaseAutomations ? serverIdentityId : serverId,
    controllerMachineId: machineId,
    ...(input.noRuntimeLink ? { runtimeTargetLinkId: undefined } : {}) },
    targetLinks: (input.noRuntimeLink ? authored.targetLinks.filter(row => row.targetLink.role !== 'runtime')
      : authored.targetLinks).map((row) => ({ ...row, targetLink: { ...row.targetLink,
    // Measure the route's own acquisition before deployed size or backup Actions need their own admission.
    ...((input.countEnvironmentAcquisitions || input.neverDeployed) && !input.managed ? { activeDeploymentId: undefined } : {}),
    ...(row.targetLink.source.kind === 'host' && Array.isArray(row.targetLink.machines)
      ? { machines: [machineId, ...(input.sourceMultiMachine ? [`${machineId}-second`] : [])] } : {}),
    ...(row.targetLink.source.kind === 'host' && Array.isArray(row.targetLink.members)
      ? { members: row.targetLink.members.flatMap((member) => [{ ...member, machineId },
          ...(input.sourceMultiMachine ? [{ ...member, machineId: `${machineId}-second` }] : [])]) } : {}) } })) } as typeof authored;
  homes.answer(serverId, `GET /v1/deployments/environments/${environmentId}`, { body: {
    ok: true, environment: { ...detail.environment, controllerMachineId: machineId,
      ...(input.redactedEnvironment ? { contentRedacted: true } : {}) },
    targetLinks: detail.targetLinks.map(row => row.targetLink),
  } });
  if (input.neverDeployed) {
    homes.answer(serverId, `GET /v1/deployments/environments/${environmentId}/deployments`, { body: {
      ok: true, items: [], nextCursor: null,
    } });
  }
  if (input.observeFirstCheckout) {
    const { OpenProjectInputV1Schema } = await import('@happier-dev/protocol/projects/openProjectV1');
    const sourceId = detail.environment.projectSourceId;
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
      id: machineId, installationId: 'installation-a', activeAt: Date.now(),
      metadata: { host: 'devbox', platform: 'linux', homeDir: '/home/me', happyHomeDir: '/home/me/.happier', happyCliVersion: '0.0.0' },
    })]);
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: createPlainProjectAccountRowListFixture() });
    homes.answer(serverId, `GET /v1/projects/sources/${sourceId}`, {
      body: { ok: true, canManage: true, source: { id: sourceId, revision: 1, name: 'Database app',
        owner: { kind: 'account', accountId: account.accountId }, audience: [], createdByAccountId: account.accountId,
        repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
          repository: { nameWithOwner: 'owner/app' }, protocol: 'https' } } },
    });
    const reviewDigest = 'R'.repeat(43);
    await answerExternalActionAccountForHome(homes, serverId, { machineId, installationId: 'installation-a',
      actionId: 'projects.open', tokenEpoch: 0, requesterInvocation: 'optional',
      failure: result => typeof result === 'object' && result !== null && 'reviewRequired' in result
        ? { errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
            details: { review: { actionArgs: result.reviewRequired, preview: { summary: 'Clone /home/me/src/app' } }, reviewDigest } }
        : null,
      execute: (raw, context) => {
        const operand = OpenProjectInputV1Schema.parse(raw);
        expect(operand).toMatchObject({ machineId, source: { kind: 'source', id: sourceId }, materialization: { kind: 'clone' } });
        if (context.invocation?.presentUserConfirmation?.reviewDigest !== reviewDigest) return { reviewRequired: operand };
        input.observeFirstCheckout?.();
        return { kind: 'opened', workspace: { serverId, machineId, workspaceId: 'checkout', rootPath: '/home/me/src/app' },
          directory: '/home/me/src/app', setup: 'approvalRequired' };
      },
    });
  }
  const moved = createDeploymentEnvironmentDetailV1({
    environment: { ...detail.environment, id: 'database-dedicated', revision: 3, runtimeTargetLinkId: 'target-database-dedicated',
      contentArtifactId: 'artifact-database-dedicated',
      ...(input.movePickerScope ? { projectSourceId: 'source-dedicated' } : {}) },
    // The live #204 managed shape: the App keeps its own-server runtime and adds a retained provider data link.
    targetLinks: [...detail.targetLinks.filter(row => row.targetLink.role === 'runtime').map(row => ({ ...row, targetLink: { ...row.targetLink,
      id: 'target-database-dedicated', environmentId: 'database-dedicated', activeDeploymentId: 'deployment-dedicated',
      contentArtifactId: 'artifact-database-dedicated-link' } })),
    ...(input.moveManagedDestination ? [{ targetLink: createDeploymentTargetLinkHeaderV1({
      id: 'data-database-dedicated', environmentId: 'database-dedicated', role: 'data', targetKind: 'neon', machines: [], members: [],
      source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.neon', localId: 'database' } },
      contentArtifactId: 'artifact-data-database-dedicated',
    }) }] : [])],
    content: { ...detail.content, name: 'Dedicated Postgres',
      backup: input.moveDestinationUnprotected ? undefined : { ...backup,
        ownership: { environmentId: 'database-dedicated', prefix: 'dedicated/' } },
      definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}`,
        document: input.moveDestinationWithApp
          ? 'services:\n  app:\n    image: shop:1\n  postgres:\n    image: postgres:17\n'
          : 'services:\n  postgres:\n    image: postgres:17\n', profiles: [],
        services: input.moveDestinationWithApp ? ['app', 'postgres'] : ['postgres'], primaryService: 'postgres' },
      bindings: [
        { purpose: 'variable', phase: 'runtime', name: 'POSTGRES_USER', source: { kind: 'value', value: 'shop' } },
        { purpose: 'variable', phase: 'runtime', name: 'POSTGRES_DB', source: { kind: 'value', value: 'shop' } },
        createDeploymentSecretVariableBindingV1({ name: 'POSTGRES_PASSWORD', phase: 'runtime', resourceId: 'database-password', resourceRevision: 1 }),
      ],
      ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, serviceExports: input.moveDestinationUnshared ? [] : [
        { key: 'database', service: 'postgres', containerPort: 5432, scheme: 'postgres', exposure: 'privateNetwork', privateNetwork: 'shop-net' },
      ] },
      template: { ...detail.content.template!, services: ['postgres'], data: [{ engine: 'postgres', service: 'postgres',
        variables: { username: 'POSTGRES_USER', password: 'POSTGRES_PASSWORD', database: 'POSTGRES_DB' } }] },
    },
  });
  const movePickerQueries: URLSearchParams[] = [];
  if (input.moveDestination || input.movePickerScope) {
    // A data link whose content the requester may not read: the Home omits it from the Move page.
    const hiddenLinkIds = new Set<string>();
    const neighbor = (id: string, engine: 'postgres' | 'mysql', targetMachineId: string, hiddenDataLink = false) => createDeploymentEnvironmentDetailV1({
      environment: { ...moved.environment, id, projectSourceId: detail.environment.projectSourceId,
        contentArtifactId: `artifact-${id}`, runtimeTargetLinkId: `target-${id}` },
      content: { ...moved.content, name: id, definition: { kind: 'stored', contentRevision: 1,
        composeDigest: `sha256:${'b'.repeat(64)}`, document: `services:\n  ${engine}:\n    image: ${engine}:latest\n`,
        profiles: [], services: [engine], primaryService: engine },
        template: { ...moved.content.template!, services: [engine], data: engine === 'postgres'
          ? moved.content.template!.data! : [{ engine, service: engine }] } },
      targetLinks: [...moved.targetLinks.filter(row => row.targetLink.role === 'runtime').map(row => ({ ...row, targetLink: createDeploymentTargetLinkHeaderV1({
        ...row.targetLink, id: `target-${id}`, environmentId: id, machines: [targetMachineId],
        members: [{ machineId: targetMachineId, installationId: 'installation-a', state: 'active' }],
      }) })),
      ...(hiddenDataLink ? [{ targetLink: createDeploymentTargetLinkHeaderV1({ id: `data-${id}`, environmentId: id, role: 'data',
        targetKind: 'neon', machines: [], members: [], contentArtifactId: `artifact-data-${id}`,
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.neon', localId: 'database' } } }) }] : [])],
    });
    if (input.moveManagedDestination) hiddenLinkIds.add('data-database-hidden-link');
    const environments = [detail, ...(input.moveDestination ? [moved] : []),
      ...(input.moveDestination && input.movePickerScope
        ? [neighbor('database-other-machine', 'postgres', `${machineId}-other`), neighbor('database-mysql', 'mysql', machineId),
          ...(input.moveManagedDestination ? [neighbor('database-hidden-link', 'mysql', machineId, true)] : [])] : [])];
    // HTTP and Artifact storage are boundaries; the Action, transport, candidate classifier and read owners stay real.
    for (const environment of environments) {
      await account.createArtifactDocument({ artifactId: environment.environment.contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: environment.content.name }, body: JSON.stringify(environment.content) });
      for (const row of environment.targetLinks) {
        // Selected platform details open their private method through the same Artifact boundary.
        if (row.targetLink.contentArtifactId && ((row.targetLink.source.kind === 'plugin' && row.content)
          || row.targetLink.id === 'target-database-dedicated')) await account.createArtifactDocument({
          artifactId: row.targetLink.contentArtifactId,
          header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: environment.content.name }, body: JSON.stringify(row.content ?? {}),
        });
      }
      homes.answer(serverId, `GET /v1/deployments/environments/${environment.environment.id}`, { body: {
        ok: true, environment: { ...environment.environment, serverId: serverIdentityId },
        targetLinks: environment.targetLinks.map(row => row.targetLink),
      } });
    }
    homes.answer(serverId, 'GET /v1/deployments/environments', { select: (_body, request) => {
      const query = new URL(request.url).searchParams;
      movePickerQueries.push(query);
      // The Home applies the selected Project before the public transport opens the page's private content.
      const selected = environments.filter(environment => !query.has('projectSourceId')
        || environment.environment.projectSourceId === query.get('projectSourceId'));
      return { body: DeploymentEnvironmentListResultV1Schema.parse({ ok: true,
        items: selected.map(environment => ({ ...environment.environment, serverId: serverIdentityId })),
        runtimeTargetLinks: selected.flatMap(environment => environment.targetLinks
          .filter(row => row.targetLink.id === environment.environment.runtimeTargetLinkId).map(row => row.targetLink)),
        // The Home's Move projection: the page's live data links its exact-read admission lets this requester see.
        ...(query.get('dataTargetLinks') === 'true' ? { dataTargetLinks: selected.flatMap(environment => environment.targetLinks
          .filter(row => row.targetLink.role === 'data' && !hiddenLinkIds.has(row.targetLink.id)).map(row => row.targetLink)) } : {}),
        nextCursor: null, coverage: 'complete' }) };
    } });
  }
  const plain = createDeploymentReceiptDetailV1();
  const receipt = input.retainedBackup
    ? createDeploymentReceiptDetailV1({
        deployment: plain.deployment,
        content: DeploymentOwnServerContentV1Schema.parse({
          ...plain.content,
          ownServer: {
            approvedInputBasis: {
              v: 1,
              environmentId,
              environmentRevision: 1,
              targetLinkId: plain.deployment.targetLinkId,
              targetLinkRevision: 1,
              sourceIntent: plain.content.sourceIntent,
              manifestFingerprint: 'manifest',
              configInputDigests: [],
              physicalProjectName: 'project',
              toolVersion: '2.40.1',
              services: ['app'],
              profiles: [],
              members: [
                { machineId, installationId: 'installation-a' },
              ],
              bindings: [],
              images: [],
              ownServer: {
                rollout: 'recreate',
                autoRestorePreviousRelease: true,
                migration: { service: 'app', argv: ['migrate'] },
                migrationFailurePolicy: 'ask',
                backupBeforeMigration: true,
              },
            },
            preMigrationBackup: {
              sourceFormat: 'postgresCustom',
              target: {
                service: 'postgres',
                adapter: 'postgres-v1',
                database: 'shop',
              },
              repository: { repository: 's3:https://backup.test/bucket' },
              configuration: backup,
              source: manifest(
                environmentId,
                snapshotId,
                '2026-11-01T12:00:00Z',
              ),
            },
          },
        }),
      })
    : plain;

  let publishPrivateNetwork: ((hostAddress: string) => Promise<void>) | undefined;
  const effects: Array<{ actionId: ActionId; input: Record<string, unknown>; confirmed?: boolean }> =
    [];
  if (input.readDatabaseAutomations) {
    homes.answer(serverId, 'POST /v3/automations/query', input.answers?.backupSchedulesUnavailable
      ? { status: 500, body: { error: 'internal_error' } }
      : { body: { automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 } });
    await answerExternalActionAccountForHome(homes, serverId, {
      machineId, installationId: 'installation-a', actionId: 'deployments.data.size', tokenEpoch: 0,
      failure: () => input.databaseSizeActionRefused
        ? { errorCode: 'target_unavailable', error: 'target_unavailable' } : null,
      execute: async raw => {
        const operand = DeploymentActionInputSchemasV1['deployments.data.size'].parse(raw);
        effects.push({ actionId: 'deployments.data.size', input: operand });
        if (input.deferDatabaseSize) await input.deferDatabaseSize;
        return { ok: true, size: { service: operand.service, deploymentId: operand.deploymentId,
          size: { status: 'available', bytes: 4096, measurement: 'database_bytes', observedAtMs: 1 },
          growth: { status: 'unavailable', reason: 'previous_sample_required' } } };
      },
    });
  }
  if (input.answers?.missedSchedule) {
    const response = AutomationDefinitionDetailsResponseSchema.parse({ automations: [{
      id: 'nightly-backups', name: 'Nightly backups', description: null, enabled: true,
      scheduleOccurrences: [],
      targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
      workflowDefinitionId: null, scopeSessionId: null,
      assignments: [{ machineId, enabled: true, priority: 0, updatedAt: 1 }],
      triggers: [{ id: 'nightly-schedule', kind: 'schedule', revision: 0, enabled: true,
        createdAt: 1, updatedAt: 1, nextRunAt: 2, triggerDefinitionEnvelope: null,
        schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } }],
      executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null, workflow: { t: 'plain', v: {
        workspace: { directory: '~' }, executionTarget: { kind: 'detached_run' },
        inlineDefinition: createNightlyBackupsWorkflowV1(),
        inputs: { backupEnvironment: { environmentId: detail.environment.id, serverId: account.accountLifetime.scope.serverId },
          verificationLevel: 'manifestReadBack' },
      } } },
    }], nextCursor: null });
    homes.answer(serverId, 'POST /v3/automations/query', { body: response });
  }
  const previousBackup = { operationId: 'previous-backup', completedAt: previousBackupCompletedAt,
    configRevision: 1, snapshotIds: ['e'.repeat(64)] };
  const failedRunHistory = { kind: 'history', environmentId, configRevision: 1, lastSuccessfulBackup: previousBackup,
    history: { entries: [{ ...previousBackup, action: 'backup', state: 'succeeded', startedAt: previousBackupCompletedAt - 60_000 }] } };
  let recordedBackupRun = false;
  for (const actionId of [
    'deployments.backups.history',
    'deployments.backups.run',
    'deployments.backups.inventory',
    'deployments.backups.prune',
  ] as const) {
    await answerExternalActionAccountForHome(homes, serverId, {
      machineId,
      installationId: 'installation-a',
      actionId,
      tokenEpoch: 0,
      failure: result => result === 'backup_source_not_running' || result === 'approval_canceled'
        ? { errorCode: result, error: result, effectAttempted: result === 'backup_source_not_running' }
        : result === 'effect_in_progress' || result === 'repository_password_incorrect' || result === 'stale_input' || result === 'cancelled' ? {
        errorCode: result, error: result,
        details: projectDeploymentFailureRecoveryV1(input.answers?.backupRunBusy && actionId === 'deployments.backups.run'
          ? { blockingOperationKind: 'deployments.backups.restore' } : {}, result),
      } : result === 'server_unreachable' ? { errorCode: result, error: result } : null,
      execute: async (operand, context) => {
        const parsedOperand = DeploymentBackupActionInputSchemasV1[actionId].parse(operand);
        effects.push({ actionId, input: parsedOperand });
        if (actionId === 'deployments.backups.history' && input.answers?.backupHistoryUnavailable) return 'repository_password_incorrect';
        if (actionId === 'deployments.backups.run') {
          const failure = input.answers?.backupRunFailure;
          if (failure === 'approval_canceled') return failure;
          if (input.answers?.backupRunBusy) return 'effect_in_progress';
          if (await input.answers?.backupRunning?.(context.requestId!)) return 'cancelled';
          if (input.answers?.backupConfigRevision && parsedOperand.configRevision !== input.answers.backupConfigRevision()) return 'stale_input';
          recordedBackupRun = true;
          if (input.answers?.holdBackupReply) {
            const settlement = ActionOperationSnapshotV1Schema.parse({ version: 1,
              operationId: failure ? 'failed-backup' : 'manual-backup', revision: 3, requestId: context.requestId,
              actionId, state: failure ? 'failed' : 'succeeded', scope: { accountId: account.accountId, machineId },
              title: 'Back up', createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'supported',
              domainRef: { kind: 'deploymentEnvironment', serverId: serverIdentityId, environmentId },
              ...(failure ? { error: { errorCode: failure, error: failure } } : {}),
            });
            await receiveBackupActivity(serverIdentityId, settlement);
            await input.answers.holdBackupReply();
          }
          if (failure) return failure;
        }
        if (actionId === 'deployments.backups.inventory') {
          const refusal = await input.answers?.inventoryBeforeRead?.(context.signal);
          if (refusal) return refusal;
        }
        return actionId === 'deployments.backups.prune'
            ? { kind: 'pruned', environmentId, configRevision: 1, forgottenSnapshotIds: ['f'.repeat(64)] }
            : actionId === 'deployments.backups.inventory'
            ? { kind: 'inventory', environmentId, configRevision: 1, repositoryId: 'a'.repeat(64), snapshots: [
              { snapshot: manifest(environmentId, snapshotId, '2026-11-01T12:00:00Z').snapshot,
                source: { sourceId: 'database', kind: 'dump' },
                verification: { kind: 'verified', backupOperationId: 'pre-migration', configRevision: 1 } },
              { snapshot: manifest(environmentId, 'f'.repeat(64), '2026-11-06T03:00:00Z').snapshot,
                source: { sourceId: 'database', kind: 'dump' },
                verification: { kind: 'verified', backupOperationId: 'nightly', configRevision: 1 } },
              ...(input.answers?.restoreSafetyCopy?.() ? [{
                snapshot: manifest(environmentId, '9'.repeat(64), '2026-11-07T10:00:00Z').snapshot,
                source: { sourceId: 'database', kind: 'dump' },
                verification: { kind: 'verified', backupOperationId: 'restore-op', configRevision: 1, fromRestore: true },
              }] : []),
            ] }
            : actionId === 'deployments.backups.run'
            ? {
                kind: 'verified',
                operationId: 'manual-backup',
                manifests: [
                  manifest(
                    environmentId,
                    'e'.repeat(64),
                    '2026-11-07T10:00:00Z',
                  ),
                ],
              }
            : input.answers?.backupRunFailure
            ? recordedBackupRun
              ? { ...failedRunHistory, history: { entries: [
                { operationId: 'failed-backup', action: 'backup', state: 'failed',
                  startedAt: Date.parse('2026-11-07T10:00:00Z'), completedAt: Date.parse('2026-11-07T10:01:00Z'),
                  configRevision: 1, snapshotIds: [], code: input.answers.backupRunFailure, step: 'dump' },
                ...failedRunHistory.history.entries,
              ] } } : failedRunHistory
            : (recordedBackupRun ? {
                kind: 'history', environmentId, configRevision: 1,
                lastSuccessfulBackup: { operationId: 'manual-backup', completedAt: Date.parse('2026-11-07T10:01:00Z'),
                  configRevision: 1, snapshotIds: ['e'.repeat(64)] },
                history: { entries: [{ operationId: 'manual-backup', action: 'backup', state: 'succeeded',
                  startedAt: Date.parse('2026-11-07T10:00:00Z'), completedAt: Date.parse('2026-11-07T10:01:00Z'),
                  configRevision: 1, snapshotIds: ['e'.repeat(64)] }] },
              } : input.answers?.history ?? {
                kind: 'history',
                environmentId,
                configRevision: 1,
                history: { entries: [] },
              });
      },
    });
  }
  const scope = { kind: 'environment' as const,
    environment: { serverId: input.readDatabaseAutomations ? detail.environment.serverId : serverId,
      projectSourceId: detail.environment.projectSourceId, environmentId } };
  const descriptor: DatabaseDescriptorV1 = { ...createDatabaseDescriptorV1Fixture(),
    target: input.managed ? { kind: 'managed_deployment', environment: scope.environment,
      targetLinkId: 'managed-database', contribution: { pluginId: 'happier.deploy.neon', contributionId: 'database' },
      platformProjectId: 'project', branchId: 'main', database: 'shop' } : { kind: 'deployment_service',
      environment: scope.environment,
      deploymentId: receipt.deployment.id, targetLinkId: receipt.deployment.targetLinkId,
      serviceId: 'postgres', database: 'shop' },
    placement: { serverId, accountId: account.accountId, machineId, installationId: 'installation-a' } };
  await answerExternalActionAccountForHome(homes, serverId, {
    machineId, installationId: 'installation-a', actionId: 'action.invoke', tokenEpoch: 0,
    failure: () => {
      const code = typeof input.workbenchDiscoveryRefused === 'function' ? input.workbenchDiscoveryRefused()
        : input.workbenchDiscoveryRefused ? 'plugin_service_unavailable' : null;
      return code ? { errorCode: code, error: code } : null;
    },
    execute: async raw => {
      const invocation = getActionSpec('action.invoke').inputSchema.parse(raw);
      effects.push({ actionId: 'action.invoke', input: invocation });
      expect(invocation.action).toEqual({ pluginId: DATABASE_PLUGIN_ID_V1,
        localId: databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1) });
      DatabaseTargetsListInputV1Schema.parse(invocation.input);
      await input.deferWorkbenchDiscovery;
      return { targets: input.noWorkbenchTarget ? [] : [descriptor, ...(input.multipleManagedDatabases && descriptor.target.kind === 'managed_deployment'
        ? [{ ...descriptor, target: { ...descriptor.target, database: 'other' } }] : [])], completeness: { complete: true } };
    },
  });
  // The AppShell's observed daemon declaration is a real boundary, alongside the answered Home HTTP transport.
  const localId = databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1);
  const metadata = databaseActionMetadata[DATABASE_TARGETS_LIST_ACTION_ID_V1];
  const executionOrigin = { serverIdentityId, materializationRef: {
    pluginId: DATABASE_PLUGIN_ID_V1, machineId, materializationId: 'database-current' } };
  const projectedAction = { ...PluginProjectedActionV2Schema.parse({ id: localId, pluginId: DATABASE_PLUGIN_ID_V1,
    title: metadata.title, dangerLevel: metadata.dangerLevel, readOnly: metadata.readOnly,
    placementBindings: metadata.placementBindings, scopes: ['global'], surfaces: ['ui', 'cli', 'plugin'],
    execution: { target: 'daemon' }, occurrenceId: 'database:current', available: true }), executionOrigin,
    hostOrigin: { serverId, machineId, executionOrigin, phase: 'current' as const, interactionEnabled: true } };
  const projection = input.workbenchUnavailable ? EMPTY_PLUGIN_UI_PROJECTION : { ...EMPTY_PLUGIN_UI_PROJECTION,
    actionsById: { [`${DATABASE_PLUGIN_ID_V1}/${localId}`]: projectedAction } };
  const withdrawProjection = publishCommittedAppShellPluginUiProjection(() => projection);
  const unregisterActionPort = registerCurrentUiContextActionPort((surface, hostAction) => createCurrentUiContextVoiceToolPort({
    invocationSurface: surface, hostAction, readProjection: () => projection, readNavigationBinding: () => navigation,
    reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
  }));
  const navigation = createPluginSurfaceDestinationNavigationBinding({ targetKind: 'app',
    accountLifetime: account.accountLifetime, placements: [] });
  let setBindings = input.setBindings ?? null;
  if (input.connectWorkflow) {
    homes.answer(serverId, 'GET /v1/account/saved-secrets/resources', {
      body: { resources: input.databaseCredentials ? [
        SavedSecretCatalogEntryV1Schema.parse({
          ref: formatSharedSavedSecretRefV1('db-pass'),
          source: 'shared_resource',
          relationship: 'owner',
          name: 'QA Connect PostgreSQL password',
          kind: 'apiKey',
          revision: 2,
          materialStatus: 'ready',
          capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
        }),
      ] : [] },
    });
  }
  if (input.moveDestination || input.connectWorkflow) {
    // Workflow starts verify target Machine ownership/access readiness at Home before minting.
    const access = bindMachineAccessActionHttpRequestV1('machines.access.grants.list', { serverId, machineId, includeAccessClass: true });
    homes.answer(serverId, access.path, {
      body: MachineAccessGrantsListResponseV1Schema.parse({
        machineId,
        custodian: { accountId: account.accountId, displayName: 'Test Account' },
        access: {
          custodian: { accountId: account.accountId, displayName: 'Test Account' },
          role: 'manage',
          resourceMode: 'plain',
          accessState: 'ready',
        },
        canManage: true,
        grants: [],
        ownDirectGrant: false,
        ownAccessSources: [],
      }),
    });
    await answerExternalActionAccountForHome(homes, serverId, {
      machineId, installationId: 'installation-a', actionId: 'workflow.run.start', tokenEpoch: 0,
      failure: result => {
        const code = result && typeof result === 'object' ? Reflect.get(result, 'errorCode') : null;
        return typeof code === 'string' ? { errorCode: code, error: code } : null;
      },
      execute: (raw, { invocation }) => {
        const operand = WorkflowRunStartRequestV1Schema.parse(raw);
        effects.push({ actionId: 'workflow.run.start', input: operand, confirmed: invocation?.presentUserConfirmation !== undefined });
        if (input.refuseWorkflowStart) return { errorCode: 'machine_unavailable' };
        return { admission: 'created', run: createWorkflowRunSummaryFixture({ id: operand.runId, machineId,
          ownerAccountId: 'account-owner', origin: { kind: 'direct' } }) };
      },
    });
    if (input.connectPrivateNetworkBaseSetup || input.connectPrivateNetwork) {
      const baseFixture = createMachineFixture({
        id: machineId,
        installationId: 'installation-a',
        activeAt: Date.now(),
      });
      publishPrivateNetwork = async hostAddress => publishMachineInventoryForTest(account.accountLifetime.scope, [{
        ...baseFixture,
        metadata: {
          ...baseFixture.metadata!,
          ...(input.connectPrivateNetwork?.adminAccess ? { adminAccess: input.connectPrivateNetwork.adminAccess } : {}),
        },
        daemonState: {
          ...baseFixture.daemonState,
          ...(input.connectPrivateNetwork?.adminObservation ? { adminAccess: input.connectPrivateNetwork.adminObservation } : {}),
          reachability: {
            revision: 1,
            management: { daemon: 'ready', providers: [], publicSsh: 'closed' },
            privateNetworks: [{
              provider: { kind: 'builtin', id: 'tailscale' },
              networkIdentity: 'shop-net',
              displayName: 'Shop net',
              dnsName: null,
              state: 'ready',
              addresses: [hostAddress],
              sourceRanges: ['100.64.0.0/10'],
              interfaceName: 'tailscale0',
              magicDnsEnabled: null,
            }],
            ingress: [],
            nativeFirewall: MachineFirewallTransitionFactsV1Schema.parse({
              status: 'available',
              ownedTable: input.connectPrivateNetwork?.firewallTable ?? (input.connectPrivateNetworkBaseSetup ? 'absent' : 'present'),
              externalInterfaces: ['ens18'],
              privateInterfaces: [{
                providerId: 'builtin:tailscale',
                networkIdentity: 'shop-net',
                hostAddress,
                interfaceName: 'tailscale0',
              }],
              retainedSshEndpoints: [{
                interfaceName: 'ens18',
                hostAddress: '0.0.0.0',
                port: 2222,
                sourceCidrs: ['0.0.0.0/0'],
              }],
              caddy: {
                status: 'ready',
                bindings: {
                  publicBindings: [{
                    requirementId: 'https',
                    exposure: 'public',
                    hostAddress: '0.0.0.0',
                    hostPort: 443,
                    containerPort: 443,
                    protocol: 'tcp',
                  }],
                },
              },
            }),
          },
        },
      }]);
      await publishPrivateNetwork('100.81.1.12');
    }
    if (input.connectPrivateNetworkBaseSetup) {
      await answerExternalActionAccountForHome(homes, serverId, {
        machineId,
        installationId: 'installation-a',
        actionId: 'machines.setup.plan',
        tokenEpoch: 0,
        requesterInvocation: 'none',
        execute: raw => {
          const parsed = ManagedMachineActionInputSchemasV1['machines.setup.plan'].parse(raw);
          effects.push({ actionId: 'machines.setup.plan', input: parsed });
          if (!('targets' in parsed)) throw new Error('Expected combined machines.setup.plan request');
          const target = parsed.targets[0]!;
          const sources = target.sources ?? [{ kind: 'direct' as const, setup: {} }];
          return {
            targets: [{
              homeId: target.homeId,
              machineId: target.machineId,
              plan: {
                desiredRevision: 2,
                sources,
                exclusions: [],
                support: [],
                ...(target.mode === 'effects' ? { recipePlans: [] } : {}),
              },
            }],
            review: { machineId: target.machineId, machines: [{ machineId: target.machineId, online: true }] },
          };
        },
      });
    }
  }
  if (input.moveDestination) {
    await answerExternalActionAccountForHome(homes, serverId, {
      machineId, installationId: 'installation-a', actionId: 'machines.services.list', tokenEpoch: 0, requesterInvocation: 'optional',
      execute: raw => {
        effects.push({ actionId: 'machines.services.list', input: MachineServicesListInputV1Schema.parse(raw) });
        return MachineServicesListResultV1Schema.parse(input.moveWritersUnavailable
        ? { kind: 'snapshot', services: [] }
        : { kind: 'snapshot', services: [{ serviceId: 'instance/app', name: 'Shop app', authority: 'project',
          lifecyclePurpose: 'deployment', generation: 'app-generation', state: 'running', native: { phase: 'running', readiness: 'ready' },
          environmentId, deployment: { deploymentId: 'deployment-a', installationId: 'installation-a',
            service: { kind: 'deployment', machineId, environmentId, environmentInstanceId: 'instance', composeService: 'app', serviceId: 'instance/app' } },
          capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false } }] });
      },
    });
    await answerExternalActionAccountForHome(homes, serverId, {
      machineId, installationId: 'installation-a', actionId: 'deployments.environments.update', tokenEpoch: 0,
      execute: raw => {
        const operand = DeploymentActionInputSchemasV1['deployments.environments.update'].parse(raw);
        effects.push({ actionId: 'deployments.environments.update', input: operand });
        return { ok: true, environmentId, revision: detail.environment.revision + 1 };
      },
    });
  }
  if (input.answers?.bindingRefusal) {
    const code = input.answers.bindingRefusal;
    await answerExternalActionAccountForHome(homes, serverId, {
      machineId, installationId: 'installation-a', actionId: 'deployments.bindings.set', tokenEpoch: 0,
      execute: () => DeploymentActionOutputSchemasV1['deployments.bindings.set'].parse({ ok: false, error: code }),
    });
    homes.answer(serverId, '/v1/deployments/environments/environment-web', { body: {
      ok: true, environment: { ...detail.environment, id: 'environment-web', revision: 4, controllerMachineId: machineId }, targetLinks: [],
    } });
    const { createDeploymentActions } = await import('./deploymentActions');
    setBindings = createDeploymentActions(account.accountLifetime, detail.environment.projectSourceId).setBindings;
  }
  if (input.readDatabaseAutomations && !input.moveDestination && !input.movePickerScope) {
    if (!input.redactedEnvironment) await account.createArtifactDocument({ artifactId: detail.environment.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Shop database' }, body: JSON.stringify(detail.content) });
    if (input.managed) {
      for (const row of detail.targetLinks) {
        if (row.targetLink.id !== 'managed-database' || !row.content) continue;
        await account.createArtifactDocument({
          artifactId: row.targetLink.contentArtifactId,
          header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Retained database' },
          body: JSON.stringify(row.content),
        });
      }
    }
  }
  const publicReadTransport = input.moveDestination || input.movePickerScope || input.readDatabaseAutomations
    ? (await import('./deploymentReadTransport')).createDeploymentReadTransport(account.accountLifetime) : null;
  if (!input.moveDestination && !input.movePickerScope) {
    await answerConnectDestination(account, serverId, {
      environment: { ...detail.environment, id: 'environment-web', serverId: serverIdentityId, revision: 4,
        projectSourceId: input.connectAcrossProjects ? 'source-web' : detail.environment.projectSourceId,
        contentArtifactId: 'environment-web-artifact', runtimeTargetLinkId: input.connectConsumerUnlinked ? undefined : 'target-web' },
      content: { ...detail.content, name: 'Shop web', bindings: input.connectConsumerHasExistingVariable
        ? [...detail.content.bindings,
            { purpose: 'variable', name: 'DATABASE_URL', phase: 'runtime', source: { kind: 'value', value: 'existing-database' } },
            { purpose: 'variable', name: 'APP_DATABASE_URL', phase: 'build', source: { kind: 'value', value: 'build-database' } },
          ]
        : detail.content.bindings },
      targetLinks: input.connectConsumerUnlinked ? [] : [createDeploymentTargetLinkHeaderV1({
        ...base.targetLinks[0]!.targetLink, id: 'target-web', environmentId: 'environment-web', contentArtifactId: 'target-web-artifact',
      })],
    }, input.deferConnectConsumer);
  }
  const readRetainedReceipt = vi.fn(async () => ({ ok: true as const, value: receipt }));
  const settingsDetail: DeploymentEnvironmentReadDetailV1 = { ...detail,
    runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(detail), builtInUrls: null, memberVersions: {}, secretRevisions: [] };
  const projectOwner = input.redactedEnvironment ? (await import('./useDeploymentProject'))
    .readDeploymentProjectOwner(account.accountLifetime, detail.environment.projectSourceId) : null;
  const controller = projectOwner?.controller ?? createDeploymentReadControllerV1({
    scope: {
      serverId: detail.environment.serverId,
      accountId: 'account-owner',
      projectSourceId: 'source-app',
    },
    transport: {
      listEnvironments: async () => ({
        ok: true,
        value: { items: [{ environment: detail.environment, title: 'Shop database' }], nextCursor: null },
      }),
      // Move destinations read through the real transport; no test-supplied candidate fact.
      readEnvironment: async (scope, id, options) => {
        if (publicReadTransport && ((id !== environmentId && input.moveDestination) || (id === environmentId && input.countEnvironmentAcquisitions))) {
          return publicReadTransport.readEnvironment(scope, id, options);
        }
        return { ok: true, value: input.backupSurface === 'settings' ? settingsDetail : detail };
      },
      listHistory: async () => ({
        ok: true,
        value: { ok: true, items: [receipt.deployment], nextCursor: null },
      }),
      readReceipt: readRetainedReceipt,
      ...(input.observeEnvironmentHealth ? { observeEnvironmentHealth: input.observeEnvironmentHealth } : {}),
      listDataServicePage: async (_scope, query) => {
        const data = detail.content.template?.data?.find(service => service.service === query.database);
        const configRevision = input.answers?.backupConfigRevision?.();
        const content = configRevision === undefined ? detail.content : { ...detail.content, backup: { ...backup, configRevision } };
        return { ok: true, value: { items: [{ environment: detail.environment, content, title: content.name,
          selected: { detail: { ...detail, content, runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(detail),
            builtInUrls: null, memberVersions: {}, secretRevisions: [] },
            address: data ? { kind: 'selfHosted', data } : null },
        }], nextCursor: null, coverage: 'partial' as const } };
      },
      ...(publicReadTransport ? { listEnvironments: publicReadTransport.listEnvironments } : {}),
      ...(input.readDatabaseAutomations && publicReadTransport ? { listDataServicePage: publicReadTransport.listDataServicePage } : {}),
    },
  });
  const navigate = vi.fn();
  const back = vi.fn();
  if (input.warmEnvironment) {
    const warmLease = controller.acquireEnvironment(environmentId, shown);
    await warmLease.refresh();
    expect(warmLease.getSnapshot().status, JSON.stringify(warmLease.getSnapshot())).toBe('ready');
    warmLease.release();
  }
  const ProjectDeploymentsView = input.linkWorkflow ? (await import('./ProjectDeploymentsBody')).ProjectDeploymentsView : null;
  const Settings = input.backupSurface === 'settings'
    ? (await import('./DeploymentEnvironmentSettingsPanel')).DeploymentEnvironmentSettingsPanel : null;
  const workbench = input.backupSurface === 'workbench' ? {
    Backup: (await import('./DeploymentWorkbenchReview')).DeploymentWorkbenchProductionBackup,
    Host: (await import('@happier-dev/plugin-ui/advanced')).PluginUiHostPresentationScope,
    environment: (await import('@happier-dev/plugin-ui/environment')).projectHappierUiEnvironment(
      (await import('@happier-dev/plugin-sdk/testing')).createSurfaceContextFixture()),
    scope: { accountLifetime: account.accountLifetime, isCurrent: () => true },
  } : null;
  const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
  const reviewedWorkflowAudiences: unknown[] = [];
  if (input.linkWorkflow) {
    const { ProjectSourcesReadOutputV1Schema } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');
    const sourceId = detail.environment.projectSourceId;
    homes.answer(serverId, `GET /v1/projects/sources/${sourceId}`, { body: ProjectSourcesReadOutputV1Schema.parse({ ok: true,
      canManage: true, source: { id: sourceId, name: 'Shop', revision: 1, createdByAccountId: account.accountId,
        owner: { kind: 'account', accountId: account.accountId }, audience: [] } }) });
    await account.createArtifactDocument({ artifactId: input.linkWorkflow, header: { kind: 'workflow-definition.v1',
      definitionId: input.linkWorkflow, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Restore review' } },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition: createNightlyBackupsWorkflowV1() }) });
    homes.answer(serverId, `GET /v1/artifacts/${input.linkWorkflow}/access/grants`, { select: (_body, request) => {
      const requested = new URL(request.url).searchParams.get('requestedAudience');
      reviewedWorkflowAudiences.push(requested === null ? null : JSON.parse(requested));
      return { body: { artifactId: input.linkWorkflow, ownerAccountId: account.accountId,
        access: 'owner', grants: [], missingAudience: [] } };
    } });
    routerMock.module.router.setParams({ deploymentEnvironment: environmentId, deploymentService: 'postgres' });
  }
  const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
  const routeStart = routerMock.spies.push.mock.calls.length;
  const renderView = (settingsOpen = true) => (
    <ModalProvider><AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection: projection, pluginBrowserProjection: null,
      phase: 'current', interactionEnabled: true, machineId, serverId, platform: 'web', accountLifetime: account.accountLifetime,
      reloadConnectedAccountProjection: () => {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {} }}>
      {ProjectDeploymentsView ? <ProjectDeploymentsView controller={controller} sourceId={detail.environment.projectSourceId}
        demand={shown} lifetime={account.accountLifetime} serverId={serverId} accountId={account.accountId} />
        : Settings ? settingsOpen && <ListPresentationProvider value="page">
          <Settings controller={controller} detail={settingsDetail} demand={shown} lifetime={account.accountLifetime}
            review={noReview} definitionDocument={{ document: '', changed: false, change() {}, readDraft: () => null }}
            machineName={id => id} environmentTitle={() => null} />
        </ListPresentationProvider> : workbench ? <workbench.Host environment={workbench.environment}
          presentationHost={{ renderCodeBlock: () => null, renderIcon: () => null, renderMarkdown: () => null, renderPopover: () => null }}>
          <workbench.Backup scope={workbench.scope} target={{ kind: 'deployment_service',
            environment: { serverId, projectSourceId: detail.environment.projectSourceId, environmentId },
            deploymentId: settingsDetail.runtimeTargetLink!.activeDeploymentId!, targetLinkId: settingsDetail.runtimeTargetLink!.id,
            serviceId: 'postgres', database: 'shop' }} />
        </workbench.Host> : <DeploymentDatabasePage
        controller={controller}
        environmentId={environmentId}
        database={input.database ?? (input.managed ? 'managed-database' : 'postgres')}
        demand={shown}
        phone={false}
        lifetime={account.accountLifetime}
        review={noReview}
        deploy={input.deploy}
        restore={input.restore ?? null}
        setBindings={setBindings}
        onBack={back}
        onNavigate={navigate}
        {...(input.onOpenReceipt ? { onOpenReceipt: input.onOpenReceipt } : {})}
      />}
    </AppShellPluginUiProjectionValueProvider></ModalProvider>
  );
  const screen = await renderScreen(renderView());
  const settle = async (testID: string) => {
    await act(async () => {
      await Promise.race([
        waitForTestEvent(
          screen.subscribe,
          () => screen.findByTestId(testID),
          (node) => node !== null,
        ),
        new Promise((resolve) => setTimeout(resolve, 5_000)),
      ]);
    });
    return screen.findByTestId(testID);
  };
  return {
    screen,
    showSettings: (open: boolean) => screen.update(renderView(open)),
    settle,
    effects,
    get opened() {
      return routerMock.spies.push.mock.calls.slice(routeStart).flatMap(([href]) =>
        typeof href === 'string' && href.includes('deploymentPluginPage=') ? [new URL(href, 'https://workbench.test')] : []);
    },
    descriptor, scope,
    clientServerId: serverId,
    environmentId,
    serverIdentityId,
    machineId,
    readSelectedDatabase: () => publicReadTransport?.listDataServicePage?.({ serverId: detail.environment.serverId,
      accountId: account.accountId, projectSourceId: detail.environment.projectSourceId }, { environmentId, database: 'postgres' },
    { signal: new AbortController().signal }),
    publishPrivateNetwork: async (hostAddress: string) => publishPrivateNetwork?.(hostAddress),
    movePickerQueries,
    readRetainedReceipt,
    requests: () => homes.requests,
    reviewedWorkflowAudiences,
    accountId: account.accountId,
    moveDestination: moved,
    readScheduleSets: async () => {
      const { createDeploymentActions } = await import('./deploymentActions');
      return createDeploymentActions(account.accountLifetime).backupScheduleSets({ environmentId });
    },
    navigate,
    back,
    dispose: async () => {
      await screen.unmount();
      controller.retire();
      unregisterActionPort();
      withdrawProjection();
      account.dispose();
      if (input.linkWorkflow) routerMock.resetParams();
    },
  };
}

describe('Environment → Database → Private console', () => {
  it('aborts the outstanding Restore inventory request when the picker closes', async () => {
    let readCount = 0;
    const firstStarted = createDeferred<void>();
    const firstRead = createDeferred<InventoryRefusal>();
    const retryStarted = createDeferred<AbortSignal | null | undefined>();
    const retryRead = createDeferred<null>();
    const view = await renderDatabase({
      restore: async () => { throw new Error('Restore must not run during inventory'); },
      answers: { inventoryBeforeRead: signal => {
        readCount += 1;
        if (readCount === 1) {
          firstStarted.resolve();
          return firstRead.promise;
        }
        retryStarted.resolve(signal);
        return retryRead.promise;
      } },
    });
    const picker = 'project-deployments.restore';
    try {
      expect(await view.settle(`${page}.restore`)).not.toBeNull();
      await firstStarted.promise;
      await view.screen.pressByTestIdAsync(`${page}.restore`);
      expect(await view.settle(`${picker}.choices.loading`)).not.toBeNull();
      await act(async () => firstRead.resolve('repository_password_incorrect'));
      expect(await view.settle(`${picker}.choices.failed`)).not.toBeNull();
      expect(readCount).toBe(1);
      await view.screen.pressByTestIdAsync(`${picker}.choices.failed-action`);
      const signal = await retryStarted.promise;
      expect(view.screen.findByTestId(`${picker}.choices.loading`)).not.toBeNull();
      expect(signal?.aborted).toBe(false);
      await view.screen.pressByTestIdAsync(`${picker}.cancel`);
      expect(view.screen.findByTestId(`${picker}.choices.loading`)).toBeNull();
      expect(signal?.aborted).toBe(true);
    } finally {
      firstRead.resolve('repository_password_incorrect');
      retryRead.resolve(null);
      await view.dispose();
    }
  });

  it('shares the active inventory read and updates Database when Restore retries successfully', async () => {
    let readCount = 0;
    let startRead!: () => void;
    const started = new Promise<void>(resolve => { startRead = resolve; });
    let finishRead!: (refusal: InventoryRefusal) => void;
    const firstRead = new Promise<InventoryRefusal>(resolve => { finishRead = resolve; });
    let firstPending = true;
    const view = await renderDatabase({
      restore: async () => { throw new Error('Restore must not run during inventory'); },
      answers: { inventoryBeforeRead: () => {
        readCount += 1;
        if (readCount === 1) {
          startRead();
          return firstRead;
        }
        return firstPending ? 'effect_in_progress' : null;
      } },
    });
    const picker = 'project-deployments.restore';
    try {
      expect(await view.settle(`${page}.restore`)).not.toBeNull();
      await started;
      await view.screen.pressByTestIdAsync(`${page}.restore`);
      expect(await view.settle(`${picker}.choices.loading`)).not.toBeNull();
      firstPending = false;
      await act(async () => finishRead('repository_password_incorrect'));
      expect(await view.settle(`${picker}.choices.failed`)).not.toBeNull();
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      const card = view.screen.findAllByType(SurfaceStateCard)
        .find(node => node.props.testID === `${picker}.choices.failed`);
      expect(card?.props.reason).toContain('repository rejected its password');
      const readFacts = () => view.screen.findAllByProps({ testID: `${page}.facts.strip` })[0]?.props.facts;
      expect(readFacts()).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: 'restorePoints', detail: card?.props.reason }),
      ]));
      expect(readCount).toBe(1);
      await view.screen.pressByTestIdAsync(`${picker}.choices.failed-action`);
      expect(await view.settle(`${picker}.choice.${'f'.repeat(64)}`)).not.toBeNull();
      expect(readCount).toBe(2);
      expect(readFacts()).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: 'restorePoints', value: '2' }),
      ]));
    } finally {
      finishRead('repository_password_incorrect');
      await view.dispose();
    }
  });

  it('shows completed backup history before repository inventory settles', async () => {
    const inventory = createDeferred<null>();
    const view = await renderDatabase({
      restore: async () => { throw new Error('Opening the picker must not run a restore'); },
      answers: {
        inventoryBeforeRead: () => inventory.promise,
        history: { kind: 'history', environmentId: 'ignored', configRevision: 1,
          history: { entries: [{ operationId: 'finished-backup', action: 'backup', state: 'succeeded',
            startedAt: 1, completedAt: 2, configRevision: 1, snapshotIds: ['f'.repeat(64)] }] } },
      },
    });
    try {
      expect(await view.settle(`${page}.history.finished-backup`)).not.toBeNull();
      const { t } = await import('@/text');
      const strip = view.screen.findAllByProps({ testID: `${page}.facts.strip` })[0];
      expect(strip?.props.facts).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: 'restorePoints', value: t('common.loading') }),
      ]));
      await view.screen.pressByTestIdAsync(`${page}.restore`);
      await view.settle('project-deployments.restore.choices.loading');
      await act(async () => inventory.resolve(null));
      expect(await view.settle(`project-deployments.restore.choice.${'f'.repeat(64)}`)).not.toBeNull();
    } finally { inventory.resolve(null); await view.dispose(); }
  });

  it('reuses settled Database backup inventory when opening Restore instead of reading inventory twice', async () => {
    let readCount = 0;
    const view = await renderDatabase({
      restore: async () => { throw new Error('Restore must not run during inventory'); },
      answers: {
        inventoryBeforeRead: () => {
          readCount += 1;
          return null;
        },
      },
    });
    const picker = 'project-deployments.restore';
    try {
      expect(await view.settle(`${page}.restore`)).not.toBeNull();
      await waitForHomeGovernance(() => {
        const strip = view.screen.findAllByProps({ testID: `${page}.facts.strip` })[0];
        const facts = (strip?.props.facts as readonly { key: string; value: string }[] | undefined) ?? [];
        expect(facts.find(fact => fact.key === 'restorePoints')?.value).toBe('2');
      });
      expect(readCount).toBe(1);
      await view.screen.pressByTestIdAsync(`${page}.restore`);
      expect(await view.settle(`${picker}.choice.${snapshotId}`)).not.toBeNull();
      expect(await view.settle(`${picker}.choice.${'f'.repeat(64)}`)).not.toBeNull();
      expect(readCount).toBe(1);
    } finally {
      await view.dispose();
    }
  });

  it('shows one console row: Open where the workbench can open it, never beside a contradicting unavailable row', async () => {
    const view = await renderDatabase({ storedDefinition: true });
    try {
      expect(await view.settle(`${page}.query`)).not.toBeNull();
      expect(view.screen.findByTestId(`${page}.console.access`)).toBeNull();
      for (const control of ['open', 'add', 'domains']) {
        expect(view.screen.findByTestId(`${page}.console.${control}`)).toBeNull();
      }
      expect(view.effects.some(effect => effect.actionId === 'deployments.templates.instantiate')).toBe(false);
    } finally { await view.dispose(); }
  });

  it('keeps database management available when there is no Workbench launcher', async () => {
    const view = await renderDatabase({ storedDefinition: true, workbenchUnavailable: true });
    try {
      expect(await view.settle(`${page}.connection`)).not.toBeNull();
      expect(view.screen.findByTestId(`${page}.console`)).toBeNull();
    } finally { await view.dispose(); }
  });
});

function expectOpenedDatabaseConsole(view: Awaited<ReturnType<typeof renderDatabase>>) {
  // The database's own root goes under the console, so Back reaches its tables before leaving.
  const [root, request] = view.opened;
  expect(root?.searchParams.get('deploymentPluginPath')).toBe(request?.searchParams.get('deploymentPluginPath')?.replace(/\/console$/, ''));
  expect(request?.searchParams.get('deploymentPlugin')).toBe(DATABASE_PLUGIN_ID_V1);
  expect(request?.searchParams.get('deploymentPluginPage')).toBe('database-environment-workbench');
  expect(request?.searchParams.get('deploymentEnvironment')).toBe(view.environmentId);
  const [kind, selector, mode] = request?.searchParams.get('deploymentPluginPath')?.split('/') ?? [];
  expect([kind, mode]).toEqual(['target', 'console']);
  const { target } = view.descriptor;
  const selected = JSON.parse(new TextDecoder().decode(decodeBase64(selector!, 'base64url')));
  expect(selected.target ?? selected).toEqual(target);
}

describe('Environment → Database → Workbench', () => {
  it('reviews a saved Workflow link for the selected Database using the Project Source audience', () => withPopoverWebGlobals(async () => {
    const workflowId = '7ebe2403-2fdc-4c60-acc5-ae43cd15da20';
    const view = await renderDatabase({ readDatabaseAutomations: true, linkWorkflow: workflowId });
    const { ValueFieldSelect } = await import('@/components/ui/forms/ValueFieldSelect');
    const { SelectionList } = await import('@/components/ui/selectionList');
    const { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
    try {
      expect(await view.settle('subject-triggers-link')).not.toBeNull();
      await view.screen.pressByTestIdAsync('subject-triggers-link');
      const picker = () => view.screen.findAllByType(SelectionList).find(list => list.props.testID === 'resource-link-pick');
      await waitForHomeGovernance(() => expect(picker()?.props.rootStep.sections.flatMap((section: SelectionListSectionDescriptor) => section.kind === 'static' ? section.options : []))
        .toEqual(expect.arrayContaining([expect.objectContaining({ id: workflowId })])));
      await act(async () => picker()!.props.onSelect(workflowId));
      const when = () => view.screen.findAllByType(ValueFieldSelect).find(select => select.props.testID === 'resource-link-when');
      const choice = `action:after:${DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1}`;
      await waitForHomeGovernance(() => expect(when()?.props.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: choice })])));
      await act(async () => when()!.props.onSelect(choice));
      await waitForHomeGovernance(() => expect(view.reviewedWorkflowAudiences)
        .toContainEqual([{ kind: 'account', accountId: view.accountId }]));
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('resource-link-submit')?.props.disabled).toBe(false));
    } finally { await view.dispose(); }
  }));

  it('reads only the selected database when the Environment declares two', async () => {
    const view = await renderDatabase({ readDatabaseAutomations: true });
    try {
      await waitForHomeGovernance(async () => {
        expect(view.screen.findByTestId('subject-triggers-add')).not.toBeNull();
        expect(view.effects.filter(effect => effect.actionId === 'deployments.data.size').map(effect => effect.input.service))
          .toEqual(['postgres']);
      });
      expect(view.effects.filter(effect => effect.actionId === 'action.invoke')).toEqual([expect.objectContaining({
        input: expect.objectContaining({ input: { scope: { ...view.scope,
          selection: { kind: 'native_service', service: 'postgres' } } } }),
      })]);
    } finally { await view.dispose(); }
  });

  it.each([false, true])('retries discovery for the selected Database when size Action refused is %s', async databaseSizeActionRefused => {
    let refused = true;
    const view = await renderDatabase({ readDatabaseAutomations: true, databaseSizeActionRefused,
      workbenchDiscoveryRefused: () => refused ? 'plugin_service_unavailable' : null });
    try {
      expect(await view.settle('subject-triggers')).not.toBeNull();
      expect(await view.settle('subject-triggers-read-retry')).not.toBeNull();
      expect(view.screen.findByTestId(`${page}.variables`)).not.toBeNull();
      refused = false;
      await view.screen.pressByTestIdAsync('subject-triggers-read-retry');
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(view.screen.findByTestId('subject-triggers-read-retry')).toBeNull();
        expect(view.screen.findByTestId('subject-triggers')).not.toBeNull();
        expect(view.screen.findByTestId('subject-triggers-add')).not.toBeNull();
        const queries = homes.requestsFor('/v3/automations/query').map(request => request.input);
        expect(queries).toContainEqual(expect.objectContaining({
          subject: { kind: 'database', serverId: view.serverIdentityId,
            target: { kind: 'environment', environmentId: view.environmentId, service: 'postgres' } },
        }));
        const discoveries = view.effects.filter(effect => effect.actionId === 'action.invoke');
        expect(discoveries.length).toBeGreaterThan(0);
        for (const discovery of discoveries) expect(discovery.input).toMatchObject({
          input: { scope: { kind: 'environment', environment: { serverId: view.serverIdentityId, environmentId: view.environmentId } } },
        });
      });
    } finally { await view.dispose(); }
  });

  it.each([{ managed: false, detached: false }, { managed: true, detached: true }])(
    'acquires the Environment once when opening a Database route ($detached)',
    async ({ managed, detached }) => {
      const view = await renderDatabase({ managed, detached, noBackup: true,
        readDatabaseAutomations: true, countEnvironmentAcquisitions: true });
      try {
        expect(await view.settle(`${page}.header`)).not.toBeNull();
        expect(homes.requests.filter(request => request.path.split('?')[0] === `/v1/deployments/environments/${view.environmentId}`)
          .map(request => request.path))
          .toHaveLength(1);
        expect(view.effects.filter(effect => effect.actionId === 'action.invoke' || effect.actionId === 'deployments.data.size')).toHaveLength(0);
        if (detached) {
          expect(view.screen.findByTestId(`${page}.cleanup`)).not.toBeNull();
          expect(view.screen.findByTestId(`${page}.query`)).toBeNull();
        }
      } finally { await view.dispose(); }
    },
  );

  it('opens the exact deployment database without rediscovering its target', async () => {
    const view = await renderDatabase({ readDatabaseAutomations: true });
    try {
      await view.settle(`${page}.query`);
      expect(await view.settle('subject-triggers-add')).not.toBeNull();
      expect(view.effects.filter(effect => effect.actionId === 'action.invoke')).toHaveLength(1);
      await view.screen.pressByTestIdAsync(`${page}.query`);
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        const { Modal } = await import('@/modal');
        expect(view.opened, JSON.stringify({ effects: view.effects, alerts: vi.mocked(Modal.alert).mock.calls,
          operations: [...actionOperationStore.getSnapshot().operationsByKey.values()] })).toHaveLength(2);
      });
      expectOpenedDatabaseConsole(view);
      expect(view.effects.filter(effect => effect.actionId === 'action.invoke')).toEqual([
        expect.objectContaining({ input: expect.objectContaining({ input: { scope: {
          kind: 'environment', environment: view.scope.environment, selection: { kind: 'native_service', service: 'postgres' } } } }) })]);
      expect(view.screen.findByTestId('project-deployments.query.sql')).toBeNull();
    } finally { await view.dispose(); }
  });

  it('renders the database header immediately on onAdmittedPage while keeping Open pending until authoritative targets settle', async () => {
    let releaseSize: (() => void) | undefined;
    const deferDatabaseSize = new Promise<void>(resolve => { releaseSize = resolve; });
    const view = await renderDatabase({
      readDatabaseAutomations: true,
      warmEnvironment: true,
      deferDatabaseSize,
      databaseRuntimeName: 'draft-only',
    });
    try {
      expect(await view.settle(`${page}.header`)).not.toBeNull();
      // Titled by its engine, with its service and Machine under it (O-DEPLOY lab servers-deploy r3-database PG_CARD).
      const { PageHeader } = await import('@/components/ui/layout/PageHeader');
      const headers = view.screen.findAllByType(PageHeader);
      expect(headers.some(header => String(header.props.title).startsWith('PostgreSQL'))).toBe(true);
      expect(headers.some(header => (header.props.meta ?? []).some((fact: { text?: unknown }) => String(fact.text).startsWith('postgres')))).toBe(true);
      const pendingOpenButton = await view.settle(`${page}.query`);
      expect(pendingOpenButton).not.toBeNull();
      expect(pendingOpenButton?.props['aria-disabled']).toBe(true);
      expect(view.opened).toEqual([]);
      releaseSize?.();
      await waitForHomeGovernance(() => {
        const button = view.screen.findByTestId(`${page}.query`);
        expect(button).not.toBeNull();
        expect(button?.props['aria-disabled']).not.toBe(true);
      });
      await view.screen.pressByTestIdAsync(`${page}.query`);
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(view.opened).toHaveLength(2);
      });
      expectOpenedDatabaseConsole(view);
      const envGets = homes.requests.filter(request =>
        request.method === 'GET' && new URL(request.path, 'https://home.invalid').pathname === `/v1/deployments/environments/${view.scope.environment.environmentId}`);
      expect(envGets, JSON.stringify(envGets.map(request => ({ serverId: request.serverId, path: request.path })))).toHaveLength(0);
    } finally {
      releaseSize?.();
      await view.dispose();
    }
  });

  it('shows the Workbench discovery refusal in Details without rediscovering the target', async () => {
    const view = await renderDatabase({ readDatabaseAutomations: true, workbenchDiscoveryRefused: true });
    const details = 'project-deployments.outcome.refused.other.details';
    try {
      await view.settle(`${page}.query`);
      expect(await view.settle('subject-triggers-read-retry')).not.toBeNull();
      const attempts = () => homes.requestsFor('/v1/actions/action.invoke');
      const before = attempts().length;
      await view.screen.pressByTestIdAsync(`${page}.query`);
      expect(await view.settle(details)).not.toBeNull();
      await view.screen.pressByTestIdAsync(details);
      expect(view.screen.getTextContent()).toContain('plugin_service_unavailable');
      expect(attempts()).toHaveLength(before);
      expect(view.opened).toEqual([]);
    } finally { await view.dispose(); }
  });

  it('opens the exact managed database through the shared Workbench', async () => {
    const view = await renderDatabase({ managed: true, readDatabaseAutomations: true });
    try {
      await waitForHomeGovernance(() => {
        expect(view.effects.filter(effect => effect.actionId === 'action.invoke')).toHaveLength(1);
        const button = view.screen.findByTestId(`${page}.query`);
        expect(button).not.toBeNull();
        expect(button?.props['aria-disabled']).not.toBe(true);
      });
      await view.screen.pressByTestIdAsync(`${page}.query`);
      await waitForHomeGovernance(() => {
        expect(view.opened).toHaveLength(2);
      });
      expectOpenedDatabaseConsole(view);
      expect(view.readRetainedReceipt).not.toHaveBeenCalled();
      expect(view.effects.filter(effect => effect.actionId === 'action.invoke')).toEqual([
        expect.objectContaining({ input: expect.objectContaining({ input: { scope: {
          ...view.scope, selection: { kind: 'managed_link', targetLinkId: 'managed-database' } } } }) })]);
    } finally { await view.dispose(); }
  });

  it('offers portable backup setup for a linked Neon PostgreSQL database', async () => {
    const view = await renderDatabase({ managed: true, noBackup: true, readDatabaseAutomations: true });
    try {
      const setup = `${page}.backups.setUp`;
      expect(await view.settle(setup)).not.toBeNull();
      await view.screen.pressByTestIdAsync(setup);
      expect(view.navigate).toHaveBeenCalledExactlyOnceWith({ tab: 'settings', section: 'backups' });
    } finally { await view.dispose(); }
  });

  it('reports an unavailable exact target when the managed link has multiple databases', async () => {
    const view = await renderDatabase({ managed: true, multipleManagedDatabases: true, readDatabaseAutomations: true });
    try {
      await waitForHomeGovernance(() => {
        expect(view.effects.filter(effect => effect.actionId === 'action.invoke')).toHaveLength(1);
        const button = view.screen.findByTestId(`${page}.query`);
        expect(button).not.toBeNull();
        expect(button?.props['aria-disabled']).not.toBe(true);
      });
      await view.screen.pressByTestIdAsync(`${page}.query`);
      const details = 'project-deployments.outcome.refused.other.details';
      expect(await view.settle(details)).not.toBeNull();
      await view.screen.pressByTestIdAsync(details);
      expect(view.screen.getTextContent()).toContain('database_target_unavailable');
      expect(view.opened).toEqual([]);
    } finally { await view.dispose(); }
  });

  it.each([
    { origin: 'created' as const, starts: 'remove', detached: false },
    { origin: undefined, starts: 'detach', detached: false },
    { origin: undefined, starts: 'detach', detached: false, named: false },
    { origin: 'created' as const, starts: 'remove', detached: true },
  ])('reviews removal for a managed database project (origin $origin, detached $detached, named $named)', async ({ origin, starts, detached, named = true }) => {
    const { definePlugin, deploymentTargetRoleWithNativeSelectorV1, DeploymentTargetRoleInputProtocolSchemasV1, DeploymentTargetRoleResultV1ProtocolSchema } = await import('@happier-dev/plugin-sdk');
    const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const pluginId = 'com.example.removable-database';
    const execution = { target: 'account', account: { artifactId: 'removal-runtime', exportName: 'activate' } } as const;
    const closed = { type: 'object', properties: {}, additionalProperties: false } as const;
    const nativeSelectorSchema = { ...closed, properties: { branchId: { type: 'string', minLength: 1 } } } as const;
    const plugin = definePlugin({ id: pluginId, version: '1.0.0', displayName: 'Managed Postgres', actions: {
      'projects-delete': { title: 'Delete the recorded project', execution, surfaces: ['ui'], readOnly: false, dangerLevel: 'destructive',
        confirmation: { title: 'Delete this Postgres project and all of its data?' },
        inputSchema: deploymentTargetRoleWithNativeSelectorV1(DeploymentTargetRoleInputProtocolSchemasV1['projects.delete'].jsonSchema, nativeSelectorSchema),
        resultSchema: DeploymentTargetRoleResultV1ProtocolSchema,
        run: async () => ({ v: 1, state: 'succeeded', observedAtMs: 1, providerResourceAbsent: true } as const) },
    }, deploymentTargets: { database: { role: 'data', title: 'Managed Postgres', targetKind: 'database', icon: 'server-outline',
      targetSchema: closed, linkSchema: closed, nativeSelectorSchema, dataV1: { projects: { delete: 'projects-delete' } } } } });
    const serverId = await homes.addHome({ name: 'Managed removal', serverUrl: `https://managed-removal-${starts}.test`,
      serverIdentityId: `srv_managed_removal_${starts}`, accountId: 'owner', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
      activate: api => plugin.activateAccount(api, execution.account), accountLifetime: account.accountLifetime, publishProjection: true });
    const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'managed-removal', role: 'data', targetKind: 'database', machines: [], members: [],
      ...(detached ? { state: 'detached', detachedAtMs: 1 } as const : {}),
      source: { kind: 'plugin', contribution: { pluginId, localId: 'database' } } });
    const principal = { kind: 'account' as const, accountId: 'owner',
      purpose: { consumer: { pluginId, localId: 'link' }, purpose: 'deploy-manage' },
      target: { kind: 'account' as const, account: { service: { pluginId, localId: 'database' }, accountId: 'token' } } };
    // A database linked without its project's name is called by its engine, never by the provider it runs on.
    const resourceName = named ? 'shop-orders' : 'PostgreSQL 17';
    const detail = createDeploymentEnvironmentDetailV1({ environment: (({ runtimeTargetLinkId: _runtime, ...header }) => header)(createDeploymentEnvironmentHeaderV1({ serverId })),
      targetLinks: [{ targetLink, content: { ...(origin ? { providerResourceOrigin: origin } : {}), credentialPrincipal: principal,
        ...(named ? { preparedNative: { projectName: resourceName } } : { data: { engine: 'postgres', version: '17' } }),
        providerIdentity: { providerAccountId: 'organization', providerResourceId: 'project-123', providerEnvironment: 'main' },
        providerEnvironment: { kind: 'native', selection: { branchId: 'main' } } } }] });
    homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: { ok: true,
      environment: detail.environment, targetLinks: detail.targetLinks.map(row => row.targetLink) } });
    await account.createArtifactDocument({ artifactId: detail.environment.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name }, body: JSON.stringify(detail.content) });
    await account.createArtifactDocument({ artifactId: targetLink.contentArtifactId,
      header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: resourceName }, body: JSON.stringify(detail.targetLinks[0]!.content) });
    const removals: unknown[] = [];
    const removalResult = createDeferred<void>();
    const onOpenReceipt = vi.fn();
    const onBack = vi.fn();
    await answerExternalActionAccountForHome(homes, serverId, { machineId: detail.environment.controllerMachineId,
      actionId: 'deployments.teardown', tokenEpoch: 0, requesterInvocation: 'required',
      execute: async raw => {
        removals.push(raw);
        if ((raw as { providerRemoval?: string }).providerRemoval === 'unlink') return { ok: true,
          environmentId: detail.environment.id, revision: detail.environment.revision + 1,
          targetLinkId: targetLink.id, targetLinkRevision: targetLink.revision + 1, detached: true };
        await removalResult.promise;
        return { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision + 1,
          deploymentId: 'data-teardown', deploymentRevision: 1, state: 'succeeded' };
      } });
    const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
    const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'owner', projectSourceId: detail.environment.projectSourceId },
      transport: createDeploymentReadTransport(account.accountLifetime) });
    const screen = await renderScreen(<ModalProvider><DeploymentDatabasePage controller={controller}
      environmentId={detail.environment.id} database={targetLink.id} demand={shown} phone={false}
      lifetime={account.accountLifetime} review={noReview} restore={null} setBindings={null} onBack={onBack} onNavigate={() => {}}
      onOpenReceipt={onOpenReceipt} /></ModalProvider>);
    try {
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findByTestId(`${page}.remove`)?.props.onPress).toBeTypeOf('function'); });
      const { t } = await import('@/text');
      const { Item } = await import('@/components/ui/lists/Item');
      // Only what the review offers is named: a project Happier linked can only be unlinked.
      expect(screen.findAllByType(Item).find(row => row.props.testID === `${page}.remove`)?.props.title).toBe(starts === 'detach'
        ? t('projects.deployments.unlinkTitle', { machine: resourceName })
        : t('projects.deployments.platformLink.removalTitle', { resource: resourceName }));
      if (detached) {
        expect(screen.findByTestId(`${page}.cleanup`)).not.toBeNull();
        expect(screen.findByTestId(`${page}.manage`)).toBeNull();
        expect(screen.findByTestId(`${page}.variables`)).toBeNull();
      }
      await screen.pressByTestIdAsync(`${page}.remove`);
      // The removal owner picks the start: a project Happier created starts on Delete, a linked one on Unlink.
      await waitForHomeGovernance(async () => { await act(async () => {});
        if (starts === 'detach') expect(screen.findByTestId('project-deployments.disposition.confirm')).not.toBeNull();
        else expect(screen.findByTestId(`project-deployments.disposition.choice:${starts}`)?.props.accessibilityState).toMatchObject({ selected: true }); });
      if (starts === 'detach') {
        // A project Happier only linked is never Happier's to delete, so there is nothing to choose.
        expect(screen.findByTestId('project-deployments.disposition.choice:remove')).toBeNull();
        expect(screen.findByTestId('project-deployments.disposition.choice:detach')).toBeNull();
        const { keepNamesWhole } = await import('@/utils/text/keepNamesWhole');
        expect(screen.getTextContent()).toContain(t('projects.deployments.platformLink.detachLead', { name: keepNamesWhole(resourceName), platform: 'Managed Postgres' }));
        expect(screen.findByTestId('project-deployments.disposition.resourceConfirmation')).toBeNull();
        expect(removals).toEqual([]);
        // Unlinked, the database is no longer this Environment's: its page leaves.
        expect(onBack).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('project-deployments.disposition.confirm');
        await waitForHomeGovernance(async () => { await act(async () => {}); expect(onBack).toHaveBeenCalledTimes(1); });
        expect(removals).toEqual([expect.objectContaining({ targetLinkId: targetLink.id, providerRemoval: 'unlink' })]);
        return;
      }
      const resourceConfirmation = screen.findByTestId('project-deployments.disposition.resourceConfirmation');
      expect(resourceConfirmation).not.toBeNull();
      const prompt = t('projects.deployments.platformLink.typeToDelete', { resource: resourceName });
      expect(screen.getTextContent()).toContain(prompt);
      expect(resourceConfirmation?.props.accessibilityLabel).toBe(prompt);
      await act(async () => resourceConfirmation!.props.onChangeText('project-123'));
      expect(screen.findByTestId('project-deployments.disposition.confirm')?.props.disabled).toBe(true);
      await act(async () => screen.findByTestId('project-deployments.disposition.resourceConfirmation')!.props.onChangeText(resourceName));
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findByTestId('project-deployments.disposition.confirm')?.props.disabled).toBe(false); });
      await screen.pressByTestIdAsync('project-deployments.disposition.confirm');
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(removals).toHaveLength(1); });
      expect(screen.findByTestId('project-deployments.disposition.progress')).not.toBeNull();
      expect(screen.getTextContent()).toContain(t('projects.deployments.receipt.titleRemoving'));
      expect(onOpenReceipt).not.toHaveBeenCalled();
      // Deleting the project leaves the Environment; only its data link goes.
      expect(removals[0]).toMatchObject({ environmentId: detail.environment.id, targetLinkId: targetLink.id, providerRemoval: 'delete' });
      expect(removals[0]).not.toHaveProperty('removeEnvironment');
      await act(async () => { removalResult.resolve(); });
      await waitForHomeGovernance(() => expect(onOpenReceipt).toHaveBeenCalledWith('data-teardown'));
    } finally { removalResult.resolve(); await screen.unmount(); controller.retire(); await installed.dispose(); account.dispose(); }
  });


});

/** Move is a page-level database operation: it is the page header ⋯'s entry, never a section's action slot. */
async function chooseMoveFromHeaderMenu(view: Awaited<ReturnType<typeof renderDatabase>>) {
  const { PageHeaderMenu } = await import('@/components/ui/layout/PageHeaderEntityParts');
  expect(await view.settle(`${page}.menu.trigger`)).not.toBeNull();
  expect(view.screen.findByTestId(`${page}.usedBy`)).not.toBeNull();
  expect(view.screen.findByTestId(`${page}.move`)).toBeNull();
  const menu = view.screen.findAllByType(PageHeaderMenu).find(node => node.props.testID === `${page}.menu`);
  const move = menu?.props.actions.find((action: { id: string }) => action.id === 'move');
  expect(move?.testID).toBe(`${page}.move`);
  await act(async () => { await move.onSelect(); });
}

describe('Environment → Database → Move', () => {
  it.each([true, false])('opens Move only with a serving runtime Link from the selected database read (%s)', async hasRuntimeLink => {
    const view = await renderDatabase({ readDatabaseAutomations: true, moveDestination: true,
      storedDefinition: true, databaseOnly: true, noRuntimeLink: !hasRuntimeLink });
    try {
      expect(await view.settle(`${page}.header`)).not.toBeNull();
      if (hasRuntimeLink) {
        expect(await view.settle(`${page}.menu.trigger`)).not.toBeNull();
        await chooseMoveFromHeaderMenu(view);
        expect(await view.settle('project-deployments.move.destination:database-dedicated')).not.toBeNull();
      } else {
        expect(view.screen.findByTestId(`${page}.move`)).toBeNull();
        expect(view.screen.findByTestId(`${page}.menu.trigger`)).toBeNull();
      }
      const result = await view.readSelectedDatabase();
      expect(result).toMatchObject({ ok: true, value: { items: [{ selected: { detail: {
        runtimeTargetLink: hasRuntimeLink ? { activeDeploymentId: 'deployment-a' } : null,
      } } }] } });
    } finally { await view.dispose(); }
  });

  it('offers dedicated Postgres across Projects and Machines and excludes unsupported destinations', async () => {
    const view = await renderDatabase({ moveDestination: true, movePickerScope: true, storedDefinition: true, databaseOnly: true });
    try {
        expect(await view.settle(`${page}.menu.trigger`)).not.toBeNull();
      await chooseMoveFromHeaderMenu(view);
      const destination = await view.settle('project-deployments.move.destination:database-dedicated');
      expect(destination, JSON.stringify({ queries: view.movePickerQueries.map(query => Object.fromEntries(query)),
        failures: view.screen.findAll(node => typeof node.props.diagnosticCode === 'string')
          .map(node => ({ testID: node.props.testID, code: node.props.diagnosticCode })), text: view.screen.getTextContent() })).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.move.destination:database-other-machine')).not.toBeNull();
      for (const environmentId of [view.environmentId, 'database-mysql']) {
        expect(view.screen.findByTestId(`project-deployments.move.destination:${environmentId}`)).toBeNull();
      }
      await view.screen.pressByTestIdAsync('project-deployments.move.destination:database-dedicated');
      // Reading the chosen destination works on its own row, never as a line that grows and shrinks the sheet.
      expect(view.screen.findByTestId('project-deployments.move.destination.loading')).toBeNull();
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.move.copy')?.props.disabled).toBe(false));
      // One Account page supplies the picker; selecting opens the cross-Project detail through the same owner.
      expect(view.movePickerQueries.map(query => ({ machineId: query.get('machineId'), projectSourceId: query.get('projectSourceId') })))
        .toEqual([{ machineId: null, projectSourceId: null }]);
      // The public source also reads targets through action.invoke; its boundary verifies the exact read-only contribution.
      expect(view.effects.filter(effect => effect.actionId === 'workflow.run.start'
        || effect.actionId === 'deployments.environments.update')).toEqual([]);
    } finally { await view.dispose(); }
  });
  it('refuses the same local backup for a different Machine before offering Move review', async () => {
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const { t } = await import('@/text');
    const view = await renderDatabase({ moveDestination: true, movePickerScope: true, storedDefinition: true, localMoveBackup: true });
    try {
      await view.settle(`${page}.menu.trigger`);
      await chooseMoveFromHeaderMenu(view);
      await view.settle('project-deployments.move.destination:database-other-machine');
      await view.screen.pressByTestIdAsync('project-deployments.move.destination:database-other-machine');
      await waitForHomeGovernance(() => {
        const refusal = view.screen.findAllByType(SurfaceStateCard)
          .find(card => card.props.testID === 'project-deployments.move.destination.unavailable');
        expect(refusal?.props.diagnosticCode).toBe('local_backup_cross_machine');
        expect(refusal?.props.reason).toBe(t('projects.deployments.databaseMoveLocalBackup'));
      });
      expect(view.screen.findByTestId('project-deployments.move.copy')?.props.disabled).toBe(true);
      expect(view.effects.some(effect => effect.actionId === 'workflow.run.start')).toBe(false);

      await view.screen.pressByTestIdAsync('project-deployments.move.destination:database-dedicated');
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.move.copy')?.props.disabled).toBe(false));
    } finally { await view.dispose(); }
  });

  it('does not offer an app-plus-database destination and refuses a stale selection without effects', async () => {
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const view = await renderDatabase({ moveDestination: true, moveDestinationWithApp: true, storedDefinition: true });
    try {
      await view.settle(`${page}.menu.trigger`);
      await chooseMoveFromHeaderMenu(view);
      const { DeploymentEnvironmentChooser } = await import('./DeploymentEnvironmentCollection');
      const chooser = view.screen.findAllByType(DeploymentEnvironmentChooser)[0]!;
      expect(view.screen.findByTestId('project-deployments.move.destination:database-dedicated')).toBeNull();
      // A row selected before its refreshed content is classified still reaches the same destination owner.
      await act(async () => chooser.props.onSelect({ environment: view.moveDestination.environment, title: 'App and database' }));
      await view.settle('project-deployments.move.destination.unavailable');
      expect(view.screen.findAllByType(SurfaceStateCard)
        .find(card => card.props.testID === 'project-deployments.move.destination.unavailable')?.props.diagnosticCode).toBe('unsupported');
      expect(view.screen.findByTestId('project-deployments.move.copy')?.props.disabled).toBe(true);
      expect(view.screen.findByTestId('project-deployments.move.save')).toBeNull();
      expect(view.effects.filter(effect => getActionSpec(effect.actionId)?.sideEffectClass !== 'read')).toEqual([]);
    } finally { await view.dispose(); }
  });
  it('explains that a database-only Environment has no connected services without admitting a Move', async () => {
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const { t } = await import('@/text');
    const view = await renderDatabase({ moveDestination: true, storedDefinition: true, databaseOnly: true });
    try {
      await view.settle(`${page}.menu.trigger`);
      await chooseMoveFromHeaderMenu(view);
      expect(await view.settle('project-deployments.move.destination:database-dedicated')).not.toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.move.destination:database-dedicated');
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.move.copy')?.props.disabled).toBe(false));
      await view.screen.pressByTestIdAsync('project-deployments.move.copy');
      expect(await view.settle('project-deployments.move.refused')).not.toBeNull();
      const refusal = view.screen.findAllByType(SurfaceStateCard)
        .find(card => card.props.testID === 'project-deployments.move.refused');
      expect(refusal?.props.diagnosticCode).toBe('no_connected_services');
      expect(refusal?.props.reason).toBe(t('projects.deployments.move.noConnectedServices'));
      expect(view.screen.findByTestId('project-deployments.move.save')).toBeNull();
      expect(view.effects.filter(effect => getActionSpec(effect.actionId)?.sideEffectClass !== 'read')).toEqual([]);
    } finally { await view.dispose(); }
  });

  it('offers Move on a deployed PostgreSQL before backups are set up', async () => {
    const view = await renderDatabase({ noBackup: true, storedDefinition: true });
    try {
      expect(await view.settle(`${page}.menu.trigger`)).not.toBeNull();
      await chooseMoveFromHeaderMenu(view);
      await view.screen.pressByTestIdAsync('project-deployments.move.source.setUpBackups');
      expect(routerMock.spies.push).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({
        deploymentEnvironment: view.environmentId, deploymentTab: 'settings', deploymentSection: 'backups' }) }));
      expect(view.effects.some(effect => effect.actionId === 'workflow.run.start')).toBe(false);
    } finally { await view.dispose(); }
  });

  it('asks for this service’s dump before choosing a Move destination', async () => {
    const view = await renderDatabase({ backupForAnotherService: true, storedDefinition: true, moveDestination: true });
    try {
      expect(await view.settle(`${page}.menu.trigger`)).not.toBeNull();
      await chooseMoveFromHeaderMenu(view);
      expect(view.screen.findByTestId('project-deployments.move.destination:database-dedicated')).toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.move.source.setUpBackups');
      expect(routerMock.spies.push).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({
        deploymentEnvironment: view.environmentId, deploymentTab: 'settings', deploymentSection: 'backups' }) }));
    } finally { await view.dispose(); }
  });

  it('uses the data owner’s single-Machine prerequisite instead of leaving other source writers running', async () => {
    const view = await renderDatabase({ moveDestination: true, storedDefinition: true, sourceMultiMachine: true });
    try {
      expect(await view.settle(`${page}.connection`)).not.toBeNull();
      expect(view.screen.findByTestId(`${page}.move`)).toBeNull();
        expect(view.screen.findByTestId(`${page}.menu.trigger`)).toBeNull();
      expect(view.effects.filter(effect => effect.actionId === 'workflow.run.start')).toEqual([]);
    } finally { await view.dispose(); }
  });
  it('lists a managed data link from the real Move page as unavailable with its reason, never as a selectable destination', async () => {
    const { Item } = await import('@/components/ui/lists/Item');
    const { t } = await import('@/text');
    // Like the live App: an app-plus-database definition is no native destination, so only the managed fact offers it.
    const view = await renderDatabase({ moveDestination: true, moveManagedDestination: true, moveDestinationWithApp: true,
      movePickerScope: true, storedDefinition: true, databaseOnly: true });
    try {
      await view.settle(`${page}.menu.trigger`);
      const beforePicker = view.requests().length;
      await chooseMoveFromHeaderMenu(view);
      // Managed positive and native control come from the Home's page projection, never an injected flag.
      expect(await view.settle('project-deployments.move.destination:database-dedicated')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.move.destination:database-other-machine')).not.toBeNull();
      // A link the Home hid from this requester offers nothing.
      expect(view.screen.findByTestId('project-deployments.move.destination:database-hidden-link')).toBeNull();
      // Opening the picker is one list page that carries its own names, whatever the Environment count.
      const pickerPaths = view.requests().slice(beforePicker).map(request => request.path.split('?')[0])
        .filter(path => path.startsWith('/v1/deployments/') || path.startsWith('/v1/artifacts/'));
      expect(pickerPaths).toEqual(['/v1/deployments/environments']);
      expect(view.movePickerQueries.at(-1)?.get('dataTargetLinks')).toBe('true');
      // The managed row explains itself where it is listed (the Move destination owner refuses its import) and
      // cannot be chosen; a native destination beside it stays selectable and says where it runs.
      const row = (id: string) => view.screen.findAllByType(Item)
        .find(node => node.props.testID === `project-deployments.move.destination:${id}`)!.props;
      expect(row('database-dedicated')).toMatchObject({ disabled: true,
        subtitle: t('projects.deployments.databaseMoveManagedUnnamed') });
      expect(row('database-other-machine').disabled).toBe(false);
      expect(row('database-other-machine').icon).toBeTruthy();
      expect(view.screen.findByTestId('project-deployments.move.copy')?.props.disabled).toBe(true);
      expect(view.screen.findByTestId('project-deployments.move.review')).toBeNull();
      expect(view.effects.filter(effect => getActionSpec(effect.actionId)?.sideEffectClass !== 'read')).toEqual([]);
    } finally { await view.dispose(); }
  });

  it('requires destination backups before copying into an already provisioned database', async () => {
    const view = await renderDatabase({ moveDestination: true, moveDestinationUnprotected: true, storedDefinition: true });
    try {
      await view.settle(`${page}.menu.trigger`);
      await chooseMoveFromHeaderMenu(view);
      await view.settle('project-deployments.move.destination:database-dedicated');
      await view.screen.pressByTestIdAsync('project-deployments.move.destination:database-dedicated');
      expect(await view.settle('project-deployments.move.destination.unavailable')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.move.copy')?.props.disabled).toBe(true);
      expect(view.effects.some(effect => effect.actionId === 'deployments.backups.run')).toBe(false);
      // The prerequisite leads to where it is met: the destination's Settings › Backups (PAGE-ACCEPT-176 D23).
      await view.screen.pressByTestIdAsync('project-deployments.move.destination.setUpBackups');
      expect(routerMock.spies.push).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({
        deploymentEnvironment: 'database-dedicated', deploymentTab: 'settings', deploymentSection: 'backups' }) }));
    } finally { await view.dispose(); }
  });

  it('leads a destination that is not ready yet to where it is shared, the way backups lead to Backups', async () => {
    const view = await renderDatabase({ moveDestination: true, moveDestinationUnshared: true, storedDefinition: true });
    try {
      await view.settle(`${page}.menu.trigger`);
      await chooseMoveFromHeaderMenu(view);
      await view.settle('project-deployments.move.destination:database-dedicated');
      await view.screen.pressByTestIdAsync('project-deployments.move.destination:database-dedicated');
      expect(await view.settle('project-deployments.move.destination.unavailable')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.move.copy')?.props.disabled).toBe(true);
      await view.screen.pressByTestIdAsync('project-deployments.move.destination.share');
      expect(routerMock.spies.push).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({
        deploymentEnvironment: 'database-dedicated', deploymentTab: 'settings', deploymentSection: 'sharing' }) }));
    } finally { await view.dispose(); }
  });

  it('says a refused Move start in the sheet, with its code under Technical details, never as a bare alert (D25)', async () => {
    const view = await renderDatabase({ moveDestination: true, storedDefinition: true, refuseWorkflowStart: true });
    routerMock.spies.push.mockClear();
    try {
      await view.settle(`${page}.menu.trigger`);
      await chooseMoveFromHeaderMenu(view);
      await view.settle('project-deployments.move.destination:database-dedicated');
      await view.screen.pressByTestIdAsync('project-deployments.move.destination:database-dedicated');
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.move.copy')?.props.disabled).toBe(false));
      await view.screen.pressByTestIdAsync('project-deployments.move.copy');
      await view.settle('project-deployments.move.save');
      await view.screen.pressByTestIdAsync('project-deployments.move.save');
      await waitForHomeGovernance(() => {
        expect(view.screen.findHostByTestId('project-deployments.move.review.refused')).not.toBeNull();
      });
      expect(view.effects.filter(effect => effect.actionId === 'workflow.run.start')).toHaveLength(1);
      const { WorkflowStartRefusal } = await import('@/components/workflows/run/WorkflowStartRefusal');
      const refusal = view.screen.findByType(WorkflowStartRefusal)?.props.refusal;
      expect(refusal?.technicalDetails).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: 'code', value: 'machine_unavailable' }),
      ]));
      const { Modal } = await import('@/modal');
      expect(vi.mocked(Modal.alert)).not.toHaveBeenCalled();
      expect(routerMock.spies.push).not.toHaveBeenCalled();
    } finally { await view.dispose(); }
  });

  it('reviews source writers and the cutover before admitting one persisted Workflow, with no page-owned effects', async () => {
    const view = await renderDatabase({ moveDestination: true, storedDefinition: true });
    try {
      await view.settle(`${page}.menu.trigger`);
      await chooseMoveFromHeaderMenu(view);
      await view.settle('project-deployments.move.destination:database-dedicated');
      // The sheet names the app it re-points, by its Compose service (R21-D7).
      const { t } = await import('@/text');
      expect(view.screen.getTextContent()).toContain(t('projects.deployments.databaseMoveLeadApp', { app: 'app' }));
      await view.screen.pressByTestIdAsync('project-deployments.move.destination:database-dedicated');
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.move.copy')?.props.disabled).toBe(false));
      await view.screen.pressByTestIdAsync('project-deployments.move.copy');
      const review = await view.settle('project-deployments.move.save');
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      const refusalCodes = view.screen.findAllByType(SurfaceStateCard).map(card => card.props.diagnosticCode);
      expect(review, JSON.stringify({ refusalCodes, effects: view.effects })).not.toBeNull();
      // A writer reads as its Compose service, not the runtime's internal service id (W5 live #172c).
      const writerTexts = view.screen.findByTestId('project-deployments.move.writer:instance/app')!
        .findAll(node => typeof node.props?.children === 'string').map(node => node.props.children);
      expect(writerTexts).toContain('app');
      expect(writerTexts).not.toContain('instance/app');
      const { CodeBlockView } = await import('@/components/ui/code/blocks/CodeBlockView');
      const { isMap, parseDocument } = await import('yaml');
      const compose = view.screen.findAllByType(CodeBlockView).find(block => block.props.language === 'yaml');
      expect(compose).toBeDefined();
      const document = parseDocument(compose!.props.code);
      expect(document.errors).toEqual([]);
      expect(isMap(document.contents) && document.contents.flow !== true).toBe(true);
      expect(compose!.props.code).toContain('${DB_MOVE_PORT}');
      expect(compose!.props.code).not.toMatch(/\$\{[^}]*[\r\n]/u);
      expect(compose!.props.wrap).not.toBe(true);
      expect(view.effects.filter(effect => getActionSpec(effect.actionId)?.sideEffectClass !== 'read')).toEqual([]);
      await view.screen.pressByTestIdAsync('project-deployments.move.save');
      await waitForHomeGovernance(() => expect(view.effects.some(effect => effect.actionId === 'workflow.run.start')).toBe(true));
      expect(view.effects.filter(effect => effect.actionId === 'workflow.run.start')).toHaveLength(1);
      const admitted = view.effects.find(effect => effect.actionId === 'workflow.run.start')?.input;
      expect(admitted).toMatchObject({ executionTarget: { kind: 'detached_run' }, source: { kind: 'saved' },
        inputs: { dataMove: { writers: [{ machineId: view.machineId, serviceId: 'instance/app', expectedGeneration: 'app-generation' }],
          sourceId: 'database', origin: { environmentId: view.environmentId },
          restoreTarget: { environmentId: 'database-dedicated', targetLinkId: 'target-database-dedicated', deploymentId: 'deployment-a' },
          health: { environmentId: 'database-dedicated', deploymentId: 'deployment-dedicated' },
          cutover: { patch: { definition: { from: 'compose', services: ['app'] } } } } } });
      expect(view.effects.filter(effect => effect.actionId !== 'workflow.run.start'
        && getActionSpec(effect.actionId)?.sideEffectClass !== 'read')).toEqual([]);
      expect(routerMock.spies.push).toHaveBeenCalledWith(expect.stringContaining(String(admitted?.runId)));
    } finally { await view.dispose(); }
  });

  /** A reviewed Move whose source runtime Link has Guests; the wait settles when `settle` is called. */
  async function openGuestMove(input: Readonly<{
    source: readonly Readonly<{ accountId: string; accessLevel: 'view' | 'edit' | 'admin' }>[];
    present?: readonly string[];
    presentAccess?: 'view' | 'edit' | 'admin';
    runState?: 'succeeded' | 'failed';
    refuse?: ReadonlySet<string>;
  }>) {
    // A saved share hands its receipts over through the running App's sync.
    await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
    const view = await renderDatabase({ moveDestination: true, storedDefinition: true });
    const row = (accountId: string, accessLevel: 'view' | 'edit' | 'admin') => ({ principal: { kind: 'account', accountId },
      display: { name: accountId }, accessLevel, createdByAccountId: view.accountId, createdAt: 1 });
    const settled = createDeferred<void>();
    const storageRoute = '/v3/automations/runs/workflow-storage';
    const destinationArtifactId = 'artifact-database-dedicated-link';
    const grantsRoute = `/v1/artifacts/${destinationArtifactId}/access/grants`;
    const sourceArtifactId = createDeploymentEnvironmentDetailV1().targetLinks[0]!.targetLink.contentArtifactId;
    // The caller's set: a test clears it to let a retried share land.
    const refused = input.refuse ?? new Set<string>();
    homes.answer(view.clientServerId, `GET /v1/artifacts/${sourceArtifactId}/access/grants`, {
      body: { artifactId: sourceArtifactId, ownerAccountId: view.accountId, access: 'owner',
        grants: input.source.map(guest => row(guest.accountId, guest.accessLevel)) },
    });
    homes.answer(view.clientServerId, `GET ${grantsRoute}`, {
      body: { artifactId: destinationArtifactId, ownerAccountId: view.accountId, access: 'owner',
        grants: (input.present ?? []).map(accountId => row(accountId, input.presentAccess ?? 'view')) },
    });
    homes.answer(view.clientServerId, `PUT ${grantsRoute}`, { select: raw => {
      const principal = raw && typeof raw === 'object' && 'principal' in raw ? raw.principal as { accountId?: string } : null;
      if (principal?.accountId && refused.has(principal.accountId)) return { status: 503, body: { error: 'service_unavailable' } };
      return { body: { artifactId: destinationArtifactId, ownerAccountId: view.accountId, access: 'owner', grants: [], changed: true } };
    } });
    homes.answer(view.clientServerId, `POST ${storageRoute}`, { select: raw => {
      if (!raw || typeof raw !== 'object' || !('operation' in raw) || raw.operation !== 'wait'
        || !('runId' in raw) || typeof raw.runId !== 'string') return { status: 501, body: { error: 'test_unanswered_storage_operation' } };
      return { respondAfter: settled.promise, body: { observation: 'terminal', matchedCondition: 'terminal',
        run: createWorkflowRunSummaryFixture({ id: raw.runId, ownerAccountId: view.accountId, machineId: view.machineId,
          origin: { kind: 'direct' }, state: input.runState ?? 'succeeded' }),
        result: input.runState === 'failed' ? {} : { copyRestoreSealSucceeded: { snapshots: [{ status: 'completed', index: 0, results: { selectedSnapshot: {
          destinationHealth: { targetLinkId: 'target-database-dedicated' }, destinationHealthSucceeded: {
            cutoverSucceeded: { deploySucceeded: { appServicesSucceeded: { appHealth: { health: 'healthy', freshness: 'current' } } } },
          },
        } } }] } },
      } };
    } });
    await view.settle(`${page}.menu.trigger`);
    await chooseMoveFromHeaderMenu(view);
    await view.settle('project-deployments.move.destination:database-dedicated');
    await view.screen.pressByTestIdAsync('project-deployments.move.destination:database-dedicated');
    await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.move.copy')?.props.disabled).toBe(false));
    await view.screen.pressByTestIdAsync('project-deployments.move.copy');
    await view.settle('project-deployments.move.review');
    const guestId = (accountId: string) => `project-deployments.move.guest.account:${accountId}`;
    const writes = () => homes.requestsFor(grantsRoute).filter(request => request.method === 'PUT');
    const save = async () => {
      await view.screen.pressByTestIdAsync('project-deployments.move.save');
      await waitForHomeGovernance(() => expect(homes.requestsFor(storageRoute).some(request =>
        (request.input as { operation?: string }).operation === 'wait')).toBe(true));
      expect(writes()).toEqual([]);
      settled.resolve();
    };
    return { view, guestId, writes, save, dispose: async () => { settled.resolve(); await view.dispose(); } };
  }

  it('reads the Guests before the review opens and re-shares each chosen Guest at their own role', async () => {
    const move = await openGuestMove({ source: [{ accountId: 'guest-a', accessLevel: 'view' },
      { accountId: 'guest-b', accessLevel: 'edit' }, { accountId: 'guest-c', accessLevel: 'view' }], present: ['guest-d'], presentAccess: 'admin' });
    const { view, guestId } = move;
    try {
      // The roster is part of the review's first paint: every dropped Guest, editors too, unticked.
      for (const accountId of ['guest-a', 'guest-b', 'guest-c']) {
        expect(view.screen.findByTestId(guestId(accountId))?.props.accessibilityState.checked).toBe(false);
      }
      // The destination's own Guests read as already included and cannot be ticked.
      expect(view.screen.findByTestId('project-deployments.move.guests.present.account:guest-d')).not.toBeNull();
      expect(view.screen.findByTestId(guestId('guest-d'))).toBeNull();
      for (const id of [guestId('guest-b'), 'project-deployments.move.guests.present.account:guest-d']) {
        const labels = view.screen.findByTestId(id)?.findAll(node =>
          typeof node.type === 'string' && node.props.children === t('shareSheet.documents.levels.canUse'));
        expect(labels?.length, id).toBeGreaterThan(0);
      }
      await view.screen.pressByTestIdAsync(guestId('guest-a'));
      await view.screen.pressByTestIdAsync(guestId('guest-b'));
      expect(view.screen.findByTestId(guestId('guest-a'))?.props.accessibilityState.checked).toBe(true);
      expect(view.screen.findByTestId(guestId('guest-c'))?.props.accessibilityState.checked).toBe(false);
      await move.save();
      await waitForHomeGovernance(() => expect(move.writes()).toHaveLength(2));
      expect(move.writes().map(request => request.input)).toEqual(expect.arrayContaining([
        expect.objectContaining({ principal: { kind: 'account', accountId: 'guest-a' }, accessLevel: 'view' }),
        expect.objectContaining({ principal: { kind: 'account', accountId: 'guest-b' }, accessLevel: 'edit' }),
      ]));
      expect(move.writes()[0]).toMatchObject({ serverId: view.clientServerId });
      // Every chosen share landed: nothing opens over the Run view.
      expect(view.screen.findByTestId('project-deployments.move.guests.result.modal')).toBeNull();
    } finally { await move.dispose(); }
  });

  it('opens the outcome only for a refused share and retries that Guest alone', async () => {
    const refuse = new Set(['guest-b']);
    const move = await openGuestMove({ source: [{ accountId: 'guest-a', accessLevel: 'view' }, { accountId: 'guest-b', accessLevel: 'view' }], refuse });
    const { view, guestId } = move;
    try {
      await view.screen.pressByTestIdAsync(guestId('guest-a'));
      await view.screen.pressByTestIdAsync(guestId('guest-b'));
      await move.save();
      await view.settle('project-deployments.move.guests.result.modal');
      expect(view.screen.findByTestId('project-deployments.move.guest.result.account:guest-a')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.move.guest.result.account:guest-a.retry')).toBeNull();
      refuse.clear();
      await view.screen.pressByTestIdAsync('project-deployments.move.guest.result.account:guest-b.retry');
      await waitForHomeGovernance(() => expect(move.writes()).toHaveLength(3));
      expect(move.writes()[2]?.input).toMatchObject({ principal: { kind: 'account', accountId: 'guest-b' } });
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.move.guest.result.account:guest-b.retry')).toBeNull());
    } finally { await move.dispose(); }
  });

  it('shares nobody when the Move does not finish and offers Share again per chosen Guest', async () => {
    const move = await openGuestMove({ source: [{ accountId: 'guest-a', accessLevel: 'view' }], runState: 'failed' });
    const { view, guestId } = move;
    try {
      await view.screen.pressByTestIdAsync(guestId('guest-a'));
      await move.save();
      await view.settle('project-deployments.move.guests.result.modal');
      expect(move.writes()).toEqual([]);
      await view.screen.pressByTestIdAsync('project-deployments.move.guest.result.account:guest-a.retry');
      await waitForHomeGovernance(() => expect(move.writes()).toHaveLength(1));
    } finally { await move.dispose(); }
  });

  it.each(['destination only', 'on both Links'])('shows guests who are already included (%s)', async (placement) => {
    const move = await openGuestMove({
      source: placement === 'on both Links' ? [{ accountId: 'guest-a', accessLevel: 'view' }] : [],
      present: ['guest-a'],
    });
    try {
      expect(move.view.screen.findByTestId('project-deployments.move.guests.present.account:guest-a')).not.toBeNull();
      expect(move.view.screen.findByTestId(move.guestId('guest-a'))).toBeNull();
      expect(move.view.screen.findByTestId('project-deployments.move.guests')).toBeNull();
    } finally { await move.dispose(); }
  });

  it('omits the Guest section when neither Link has Guests', async () => {
    const move = await openGuestMove({ source: [] });
    try {
      expect(move.view.screen.findByTestId('project-deployments.move.guests')).toBeNull();
      expect(move.view.screen.findByTestId('project-deployments.move.guests.readFailed')).toBeNull();
    } finally { await move.dispose(); }
  });

  it('requires writer review when the native service cannot be identified and starts no backup', async () => {
    const view = await renderDatabase({ moveDestination: true, moveWritersUnavailable: true, storedDefinition: true });
    try {
      await view.settle(`${page}.menu.trigger`);
      await chooseMoveFromHeaderMenu(view);
      await view.settle('project-deployments.move.destination:database-dedicated');
      await view.screen.pressByTestIdAsync('project-deployments.move.destination:database-dedicated');
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.move.copy')?.props.disabled).toBe(false));
      await view.screen.pressByTestIdAsync('project-deployments.move.copy');
      expect(await view.settle('project-deployments.move.refused')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.move.save')).toBeNull();
      expect(view.effects.filter(effect => getActionSpec(effect.actionId)?.sideEffectClass !== 'read')).toEqual([]);
    } finally { await view.dispose(); }
  });

  it('leads from an empty destination list to Store databases, for any Machine (D23)', async () => {
    const view = await renderDatabase({ storedDefinition: true, movePickerScope: true });
    routerMock.spies.push.mockClear();
    try {
      await view.settle(`${page}.menu.trigger`);
      await chooseMoveFromHeaderMenu(view);
      expect(await view.settle('project-deployments.move.destination.empty')).not.toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.move.destination.empty.action');
      const href = String(routerMock.spies.push.mock.calls.at(-1)?.[0]);
      const query = new URLSearchParams(href.split('?')[1]);
      expect({ view: query.get('view'), kind: query.get('kind'), filters: JSON.parse(query.get('filters') ?? 'null'),
        machine: query.get('machine') }).toEqual({ view: 'kind', kind: 'app',
        filters: { category: { include: ['database'], exclude: [] } }, machine: null });
      expect(view.effects.filter(effect => getActionSpec(effect.actionId)?.sideEffectClass !== 'read')).toEqual([]);
    } finally { await view.dispose(); }
  });
});

describe('Environment → Data → Add (P10)', () => {
  it.each(['ready', 'unreachable'] as const)('hydrates the selected database on its Environment controller and settles its read (%s)', async outcome => {
    const { showDeploymentAddSheet } = await import('./DeploymentDatabasePage');
    const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
    const { normalizePluginInstalledUiDeclarations } = await import('@/sync/domains/plugins/ui/projection');
    const { unionPluginUiProjections } = await import('@/sync/domains/plugins/ui/projectionUnion');
    const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const { createConnectedAccountDescriptorProjectionLoadingState } = await import('@/sync/domains/connectedServices/connectedAccountDescriptorProjection');
    const { storage } = await import('@/sync/domains/state/storage');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const serverIdentityId = `srv_database_controller_${outcome}`;
    const serverId = await homes.addHome({ name: 'Controller database', serverUrl: `https://database-controller-${outcome}.test`,
      serverIdentityId, accountId: 'account-owner', currentAccount: true });
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources', value: { v: 2, sources: [],
      disabledSourceIds: BUILT_IN_REGISTRY_SOURCES_V1.map(source => source.id) } }] });
    for (const path of ['/v1/account/entity-rows/prompt-library', '/v1/account/entity-rows/prompt-library/registry-sources']) {
      homes.answer(serverId, path, { body: await (await catalog.handle(path))!.json() });
    }
    const bundled: unknown = JSON.parse(await readFile(new URL('../../../../../../packages/plugins/deployment-templates/resources/registry/apps.json', import.meta.url), 'utf8'));
    if (!bundled || typeof bundled !== 'object' || !('apps' in bundled) || !Array.isArray(bundled.apps)) throw new Error('Expected bundled catalog');
    const appCatalog = { schemaVersion: 1 as const, apps: bundled.apps };
    const base = createDeploymentEnvironmentDetailV1();
    const link = createDeploymentTargetLinkHeaderV1();
    if (link.targetKind !== 'ownServer') throw new Error('Expected own server');
    const member = link.members[0]!;
    const detail = { ...base, environment: { ...base.environment, controllerMachineId: member.machineId }, runtimeTargetLink: link, builtInUrls: null, memberVersions: {}, secretRevisions: [],
      content: { ...base.content, definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}`,
        document: 'services:\n  app:\n    image: app:1\n', profiles: [], services: ['app'], primaryService: 'app' } } };
    const pluginId = 'happier.deployment-templates';
    const occurrenceId = 'database-templates:1';
    const declaration = projectPluginRegistrySourceDeclarationV1({ pluginId, pluginVersion: '1.0.0', definition: {
      id: 'apps', title: 'Data services', format: 'happier-catalog', kinds: ['app'], packageContent: { path: 'resources/registry/apps.json' },
    } });
    const sourceId = declaration.id;
    const packageContent = { pluginId, pluginVersion: '1.0.0', occurrenceId, path: 'resources/registry/apps.json' };
    const selectedItem = readHappierAppCatalogItemV1({ sourceId, catalog: appCatalog, fetchedAt: 1, itemId: 'postgresql', packageContent });
    const arbitrary = createMachineFixture({ id: 'c71-arbitrary-own-machine', createdAt: 2, activeAt: Date.now() });
    const controller = createMachineFixture({ id: member.machineId, createdAt: 1, activeAt: Date.now(), installationId: member.installationId });
    const inventory = [arbitrary, controller];
    const reads: string[] = [];
    const previews: unknown[] = [];
    const machines = { machineId: controller.id, installationId: member.installationId, tokenEpoch: 0,
      additionalMachines: [{ machineId: arbitrary.id }] };
    await answerExternalActionAccountForHome(homes, serverId, { ...machines, actionId: 'registries.items.list', requesterInvocation: 'none', execute: () =>
      REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse({ pages: [listHappierAppCatalogV1({ sourceId, catalog: appCatalog, fetchedAt: 1 })] }) });
    await answerExternalActionAccountForHome(homes, serverId, { ...machines, actionId: 'registries.items.read', requesterInvocation: 'none',
      failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
      execute: (_input, transport) => {
        reads.push(transport.target.machineId);
        return transport.target.machineId !== controller.id || outcome === 'unreachable'
          ? { ok: false, errorCode: 'invalid_encrypted_envelope', error: 'invalid_encrypted_envelope' }
          : REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse({ item: selectedItem });
      } });
    await answerExternalActionAccountForHome(homes, serverId, { ...machines, actionId: 'deployments.templates.instantiate', execute: raw => {
      const input = DeploymentTemplateInstantiateInputV1Schema.parse(raw);
      previews.push(input);
      return DeploymentTemplateInstantiateResultV1Schema.parse({ kind: 'preview', review: { templateRef: input.templateRef,
        document: 'services: { postgresql: { container_name: harbor } }',
        profiles: [], services: ['postgresql'], bindings: [], generatedSecrets: [], domains: [], capacity: [] } });
    } });
    homes.answer(serverId, `/v1/deployments/environments/${detail.environment.id}`, { body: { ok: true, environment: detail.environment, targetLinks: [] } });
    const account = await captureLazyActionAccountContext(serverId);
    storage.setState({ settingsScope: account.accountLifetime.scope, profileScope: account.accountLifetime.scope });
    storage.getState().activateProfileScope(account.accountLifetime.scope);
    await publishMachineInventoryForTest(account.accountLifetime.scope, inventory);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const origins = inventory.map(machine => ({ serverIdentityId, materializationRef: { machineId: machine.id, pluginId, materializationId: 'database-templates' } }));
    const pluginUiProjection = unionPluginUiProjections(inventory.map((machine, index) => ({ machineId: machine.id, serverId, phase: 'current' as const,
      interactionEnabled: true, selectableExecutionOrigins: [origins[index]!], projection: normalizePluginInstalledUiDeclarations({}, undefined, {
        id: pluginId, displayName: 'Data services', version: '1.0.0', enabled: true, occurrenceId, source: { kind: 'path', locator: '/plugins/database-templates' },
      }, [{ ...declaration, occurrenceId, executionOrigin: origins[index]! }]) })), new Map([[pluginId, origins[1]!]])).pluginUiProjection;
    const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection, pluginBrowserProjection: null,
      phase: 'current', interactionEnabled: true, machineId: controller.id, serverId, platform: 'web', accountLifetime: account.accountLifetime,
      reloadConnectedAccountProjection: () => {}, connectedAccountProjectionState: createConnectedAccountDescriptorProjectionLoadingState('database-controller'),
      clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {} }}><ModalProvider>{null}</ModalProvider></AppShellPluginUiProjectionValueProvider>);
    try {
      await act(async () => showDeploymentAddSheet({ detail, review: noReview, machineName: () => 'Controller',
        catalogFilters: { source: { include: [sourceId], exclude: [] } }, lifetime: account.accountLifetime }));
      const rowId = `store.kind.app.row.app|${sourceId}|postgresql`;
      await waitForHomeGovernance(() => expect(screen.findByTestId(rowId), screen.getTextContent()).not.toBeNull());
      await screen.pressByTestIdAsync(rowId);
      if (outcome === 'ready') {
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.add.confirm')?.props.disabled).toBe(false));
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.add.ports')).not.toBeNull());
        expect(previews).toEqual([expect.objectContaining({ mode: 'preview', machineId: controller.id,
          templateRef: expect.objectContaining({ sourceId, itemId: 'postgresql' }) })]);
      } else {
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.add.itemUnavailable')).not.toBeNull());
        expect(screen.getTextContent()).not.toContain('Checking');
        expect(screen.findByTestId('project-deployments.add.confirm')?.props.disabled).toBe(true);
        expect(previews).toEqual([]);
      }
      expect(new Set(reads)).toEqual(new Set([controller.id]));
    } finally { await screen.unmount(); account.dispose(); }
  });

  it.each([{ outcome: 'applied', update: false, choices: false }, { outcome: 'applied', update: false, choices: false, backups: true },
    { outcome: 'applied', update: false, choices: false, firstRun: true }, { outcome: 'template_service_conflict', update: false, choices: false },
    { outcome: 'deployment_conflict', update: false, choices: false },
    { outcome: 'partial', update: false, choices: false }, { outcome: 'applied', update: true, choices: false },
    { outcome: 'applied', update: false, choices: true }, { outcome: 'applied', update: false, choices: false, repository: true },
    { outcome: 'partial', update: false, choices: false, repository: true },
    { outcome: 'partial', update: true, choices: false, repository: true }] as const)('applies the reviewed template through the confirmed Action front door ($outcome, update=$update, choices=$choices, repository=$repository, firstRun=$firstRun, backups=$backups)', async testCase => {
    const { outcome, update, choices } = testCase;
    const repository = 'repository' in testCase && testCase.repository;
    const firstRun = 'firstRun' in testCase && testCase.firstRun;
    const backups = 'backups' in testCase && testCase.backups;
    const itemId = firstRun ? 'first-run-monitor' : 'postgresql';
    const { showDeploymentAddSheet, showDeploymentTemplateUpdateSheet } = await import('./DeploymentDatabasePage');
    const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
    const serverUrl = `https://database-add-${firstRun ? 'first-run' : outcome}.test`;
    const catalogUrl = `${serverUrl}/apps.json`;
    const sourceId = deriveMarketplaceSourceId(catalogUrl);
    const serverIdentityId = `srv_database_add_${firstRun ? 'first_run' : outcome}`;
    const serverId = await homes.addHome({ name: 'Database Add', serverUrl, serverIdentityId,
      accountId: 'account-owner', currentAccount: true });
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources', value: { v: 2,
      sources: [{ id: sourceId, title: 'Apps', url: catalogUrl, format: 'happier-catalog', kinds: ['app'], enabled: true, addedAt: 1 }],
      disabledSourceIds: [] } }] });
    for (const path of ['/v1/account/entity-rows/prompt-library', '/v1/account/entity-rows/prompt-library/registry-sources']) {
      homes.answer(serverId, path, { body: await (await catalog.handle(path))!.json() });
    }
    const bundled: unknown = JSON.parse(await readFile(new URL('../../../../../../packages/plugins/deployment-templates/resources/registry/apps.json', import.meta.url), 'utf8'));
    if (!bundled || typeof bundled !== 'object' || !('apps' in bundled) || !Array.isArray(bundled.apps)) throw new Error('Expected bundled catalog');
    const entry: unknown = bundled.apps.find((value: { itemId: string }) => value.itemId === 'postgresql');
    if (!entry || typeof entry !== 'object' || !('app' in entry)) throw new Error('Expected bundled PostgreSQL');
    const listed = DeploymentTemplateV1Schema.parse(entry.app);
    const app = DeploymentTemplateV1Schema.parse(firstRun ? {
      schemaVersion: 1,
      title: 'First-run monitor',
      category: listed.category,
      compose: { document: 'services:\n  monitor:\n    image: nginx:1.28\n', profiles: [], services: ['monitor'] },
      variables: [], generatedSecrets: [], domains: [], volumes: [], firstRunSetup: true,
    } : { ...listed,
      domains: [{ key: 'web', service: listed.compose.services[0], containerPort: 5432, protocol: 'https', required: false }] });
    const appCatalog = { schemaVersion: 1 as const, apps: [{ itemId, app }] };
    const listedItem = listHappierAppCatalogV1({ sourceId, catalog: appCatalog, fetchedAt: 1 }).items[0];
    expect(listedItem?.appMetadata?.category).toBe(listed.category);
    homes.answer(serverId, '/apps.json', { body: appCatalog });
    const account = await captureLazyActionAccountContext(serverId);
    const { storage } = await import('@/sync/domains/state/storage');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    storage.setState({ settingsScope: account.accountLifetime.scope, profileScope: account.accountLifetime.scope });
    storage.getState().activateProfileScope(account.accountLifetime.scope);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const base = createDeploymentEnvironmentDetailV1();
    // DATABASE_URL is saved on the Environment; DIRECT_URL exists only in the Compose service.
    const existingBindings = choices ? ['DATABASE_URL'].map(name => ({ purpose: 'variable' as const, name,
      phase: 'runtime' as const, source: { kind: 'value' as const, value: 'postgres://old' } })) : base.content.bindings;
    const compose = choices ? 'services:\n  app:\n    image: app:1\n    environment:\n      DIRECT_URL: postgres://old\n'
      : 'services:\n  app:\n    image: app:1\n';
    const backup = { configRevision: 1, destinationRef: { pluginId: 'happier.backup.destinations', localId: 'open' }, occurrenceId: 'nightly',
      config: {}, credentialBindings: [], ownership: { environmentId: base.environment.id, prefix: '' }, retention: { kind: 'keepEverything' as const },
      sources: [{ kind: 'volume' as const, sourceId: 'files', service: 'app', volume: 'files', consistency: 'stopDuringCopy' as const }] };
    const detail = { ...base, runtimeTargetLink: createDeploymentTargetLinkHeaderV1(), builtInUrls: null, memberVersions: {}, secretRevisions: [],
      content: { ...base.content, bindings: existingBindings, ...(backups ? { backup } : {}), definition: repository ? { kind: 'repository' as const, ref: 'main', compose: { path: 'deploy/compose.yaml', profiles: [], services: ['app'] } } : { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}`,
        document: compose, profiles: [], services: ['app'], primaryService: 'app' } } };
    const link = detail.runtimeTargetLink;
    if (link.targetKind !== 'ownServer') throw new Error('Expected own server');
    const member = link.members[0]!;
    const checkoutMachineId = repository ? 'checkout-machine' : member.machineId;
    if (repository) {
      const identity = { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/app' };
      const checkout = { id: 'checkout', serverId, machineId: checkoutMachineId, rootPath: '/project', createdAtMs: 1,
        repositoryIdentity: identity, source: { sourceId: detail.environment.projectSourceId, revision: 2 } };
      applyProjectAccountRowsFixture(storage, { workspaceRefs: [checkout] });
      homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, {
        body: createPlainProjectAccountRowListFixture({ workspaceRefs: [checkout] }),
      });
      storage.getState().updateWorkspaceScmSnapshot(checkout, { projectKey: 'checkout-machine:/project', fetchedAt: Date.now(),
        repo: { isRepo: true, rootPath: checkout.rootPath },
        branch: { head: 'main', headOid: 'a'.repeat(40), upstream: 'origin/main', ahead: 0, behind: 0, detached: false },
        stashCount: 0, hasConflicts: false, entries: [], totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0,
          includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 } });
      homes.answer(serverId, `/v1/projects/sources/${detail.environment.projectSourceId}`, { body: { ok: true, canManage: true,
        source: { id: detail.environment.projectSourceId, revision: 2, name: 'App', audience: [], owner: { kind: 'account', accountId: account.accountId }, createdByAccountId: account.accountId,
          repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: identity.repository }, protocol: 'https' } } } });
    }
    homes.answer(serverId, `/v1/deployments/environments/${detail.environment.id}`, { body: {
      ok: true, environment: { ...detail.environment, controllerMachineId: member.machineId }, targetLinks: [] } });
    if (backups) {
      // What the Machine saved with the Add: the new database is one of the backups' sources.
      await account.createArtifactDocument({ artifactId: detail.environment.contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name }, body: JSON.stringify({ ...detail.content,
          backup: { ...backup, configRevision: 2, sources: [...backup.sources, { kind: 'dump', sourceId: 'database', service: 'database', consistency: 'logical' }] } }) });
      const { runtimeTargetLinkId: _runtime, ...saved } = detail.environment;
      homes.answer(serverId, `/v1/deployments/environments/${detail.environment.id}`, { body: {
        ok: true, environment: { ...saved, serverId: serverIdentityId, controllerMachineId: member.machineId }, targetLinks: [] } });
      homes.answer(serverId, 'POST /v3/automations/query', { body: { automations: [], nextCursor: null } });
    }
    const applied: unknown[] = [];
    const previews: ReturnType<typeof DeploymentTemplateInstantiateInputV1Schema.parse>[] = [];
    const receivedApplyResults: Array<Readonly<{ ok: boolean; errorCode?: string }>> = [];
    const refusalDetails = outcome === 'deployment_conflict' ? { requiredFact: 'transaction_commit' } : undefined;
    const templateHost = (raw: unknown) => {
        const input = DeploymentTemplateInstantiateInputV1Schema.parse(raw);
        if (input.mode === 'preview') {
          previews.push(input);
          if (choices && input.connectTo?.service === 'app' && !input.replace?.includes('DIRECT_URL')) {
            return ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'template_binding_conflict',
              error: 'template_binding_conflict', details: { service: 'app', keys: ['DIRECT_URL'] } });
          }
          return DeploymentTemplateInstantiateResultV1Schema.parse({ kind: 'preview',
          review: { templateRef: input.templateRef, connectToServices: ['app'], document: firstRun ? app.compose.document : 'services:\n  app:\n    image: app:2\n',
            profiles: app.compose.profiles, services: app.compose.services, bindings: [], firstRunSetup: app.firstRunSetup,
            generatedSecrets: app.generatedSecrets.map(secret => ({ name: secret.key, phase: 'runtime', key: secret.key, profile: secret.profile })),
            domains: [], ...(input.deploy ? { deploy: input.deploy } : {}),
            ...(input.destination.kind === 'repositoryPullRequest' ? { repositoryChange: { ...input.destination,
              files: [{ path: input.destination.composePath, before: 'services: {}\n', content: 'services:\n  app:\n    image: app:2\n' },
                ...(update ? [{ path: 'deploy/obsolete.conf', before: 'legacy-setting=true\n', content: null }] : [])] } } : {}) } });
        }
        applied.push(input);
        if (outcome === 'partial') return DeploymentTemplateInstantiateResultV1Schema.parse({ kind: 'partial',
          environmentId: detail.environment.id, revision: 2, targetLinkId: link.id,
          ...(repository ? { repositoryChange: { kind: 'partial', stage: 'pullRequest', errorCode: 'FEATURE_UNSUPPORTED',
            worktree: { path: '/checkout/.worktrees/add-database', branchName: 'add-database' }, headCommit: 'b'.repeat(40), writtenPaths: ['deploy/compose.yaml'] } }
            : { definition: { kind: 'stored', contentRevision: 2, composeDigest: `sha256:${'c'.repeat(64)}` } }),
          savedSecrets: [{ name: 'DB_PASSWORD', phase: 'runtime', source: {
            kind: 'secret', ref: 'happier:shared-secret:v1:database-password', resourceRevision: 7,
          } }], phase: repository ? 'repository' : 'deploy', errorCode: repository ? 'FEATURE_UNSUPPORTED' : 'deployment_access_denied' });
        if (outcome !== 'applied') return ActionExecuteFailureSchema.parse({ ok: false, errorCode: outcome, error: outcome, details: refusalDetails });
        if (repository) return DeploymentTemplateInstantiateResultV1Schema.parse({ kind: 'pullRequest', environmentId: detail.environment.id,
          revision: 2, savedSecrets: [], headCommit: 'b'.repeat(40), branchName: 'add-database', pullRequest: {
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' }, title: 'Add PostgreSQL',
            url: 'https://github.com/acme/app/pull/42', number: 42, baseBranch: 'main', headBranch: 'add-database', state: 'open' } });
        return DeploymentTemplateInstantiateResultV1Schema.parse({ kind: 'applied', environmentId: detail.environment.id,
          revision: 2, targetLinkId: link.id, savedSecrets: [], definition: { kind: 'stored', contentRevision: 2,
            composeDigest: `sha256:${'c'.repeat(64)}` } });
    };
    const { createUiDeploymentActionDeps } = await import('@/sync/api/deployments/deploymentActions');
    const { resolveActionsSettingsV1FromState } = await import('@/sync/domains/settings/actionsSettings');
    const { createUiActionAutomationPortV1 } = await import('@/sync/ops/actions/actionAutomations');
    const receiver = createActionExecutor(createActionExecutorBoundaryFixture({
      actionAutomations: createUiActionAutomationPortV1(account),
      resolveEnvironmentApprovalScope: createUiDeploymentActionDeps(account).resolveEnvironmentApprovalScope,
      // Installed host preparation/effects are the system boundary. Protocol policy and confirmation stay real.
      prepareDeploymentTemplateInstantiation: async ({ input }) => {
        const preview = DeploymentTemplateInstantiateResultV1Schema.parse(templateHost({ ...input, mode: 'preview' }));
        if (preview.kind !== 'preview') throw new Error('Expected template preview');
        return { input, preview: projectNativeJsonValueForTransport(preview.review), hostReviewedChildren: {
          children: input.deploy ? [{ action: 'deployments.deploy' as const, role: 'template.deploy' }] : [],
          executeAdmittedAction: async () => {
            const result = templateHost(input);
            return 'ok' in result ? result : { ok: true as const, result };
          },
        } };
      },
      deploymentTemplateInstantiate: async input => templateHost(input),
    }));
    const boundary = await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.templates.instantiate',
      machineId: checkoutMachineId, installationId: member.installationId, tokenEpoch: 0,
      failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
      execute: async (input, transport) => {
        if (!('authentication' in transport.authorization.binding) || !account.serverIdentityId)
          throw new Error('Expected Account-authorized Home ingress');
        const result = await receiver.execute('deployments.templates.instantiate', input, {
          surface: transport.invocation.surface,
          authority: transport.invocation.authority === 'present_user' ? resolveInvocationAuthority({
            credential: transport.authorization.binding.authentication.kind, surface: transport.invocation.surface,
            actionId: 'deployments.templates.instantiate' }) : transport.invocation.authority,
          actionCaller: transport.invocation.caller, presentUserConfirmation: transport.invocation.presentUserConfirmation,
          serverId, serverIdentityId: account.serverIdentityId, runtimeAccountId: account.accountId,
          externalActionTarget: transport.target, externalActionExecutionAuthorization: transport.authorization,
          originalActionEnvelope: transport.envelope, actionRequestId: transport.requestId,
          actionsSettings: resolveActionsSettingsV1FromState(storage.getState()),
          signExternalActionApprovalInput: ({ actionId, input, target, requesterConfirmation, sessionTargetsV1 }) =>
            boundary.signApprovalInput({ authorizationToken: transport.authorization.token, actionId, input, target,
              ...(requesterConfirmation ? { requesterConfirmation } : {}), ...(sessionTargetsV1 ? { sessionTargetsV1 } : {}) }),
        });
        if (DeploymentTemplateInstantiateInputV1Schema.parse(input).mode === 'apply') receivedApplyResults.push({
          ok: result.ok, ...(!result.ok ? { errorCode: result.errorCode } : {}) });
        return result.ok ? result.result : result;
      } });
    const opened: string[] = [];
    const navigate = vi.fn();
    const review = { ...noReview, request: vi.fn() };
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    try {
      await act(async () => update ? showDeploymentTemplateUpdateSheet({ detail, review, machineName: () => 'vps-2',
        catalogFilters: {}, lifetime: account.accountLifetime, template: { sourceId, itemId },
        onOpenRecovery: destination => opened.push(destination), onNavigate: navigate })
        : showDeploymentAddSheet({ detail, review, machineName: () => 'vps-2',
          catalogFilters: {}, lifetime: account.accountLifetime, onOpenRecovery: destination => opened.push(destination), onNavigate: navigate }));
      const rowId = `store.kind.app.row.app|${sourceId}|${itemId}`;
      if (repository) {
        const readChoice = () => screen.findAll(node => node.props.testID === 'project-deployments.add.workspace' && typeof node.props.onSelect === 'function')[0];
        await waitForHomeGovernance(() => expect(readChoice()?.props.items.map((item: { id: string }) => item.id)).toEqual([serverId + ':checkout']));
        const choice = readChoice()!;
        await act(async () => { choice.props.onSelect(serverId + ':checkout'); });
      }
      if (!update) {
        await waitForHomeGovernance(() => expect(screen.findByTestId(rowId),
          `catalog row ${itemId}: ${screen.getTextContent()}`).not.toBeNull());
        await screen.pressByTestIdAsync(rowId);
      }
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.add.confirm')?.props.disabled,
        screen.getTextContent()).toBe(false));
      expect(applied).toEqual([]);
      expect(previews.at(-1)?.templateRef).toMatchObject({ sourceId, itemId });
      expect(Boolean(screen.findByTestId('project-deployments.add.firstRun')), 'review discloses first-admin setup before Apply').toBe(firstRun);
      const domainField = 'project-deployments.add.choices.domain.web';
      if (repository || update || firstRun) {
        expect(screen.findHostByTestId(domainField)).toBeNull();
      } else {
        expect(screen.findHostByTestId(domainField)).not.toBeNull();
      }
      const selectsDomain = outcome === 'applied' && !repository && !update && !choices && !firstRun;
      const before = previews.length;
      if (selectsDomain) {
        await act(async () => { changeTextTestInstance(screen.findHostByTestId(domainField)!, 'db.example.test'); });
      }
      if (choices) {
        const prefix = 'project-deployments.add.choices';
        const user = screen.findHostByTestId(`${prefix}.variable.DB_USER`);
        expect(user).not.toBeNull();
        await act(async () => { changeTextTestInstance(user!, 'alice'); });
        await act(async () => { changeTextTestInstance(screen.findHostByTestId(`${prefix}.volume.postgres-data`)!, 'chosen-data'); });
        const connect = screen.findAll(node => node.props.testID === `${prefix}.connectTo` && typeof node.props.onSelect === 'function')[0];
        expect(connect).toBeTruthy();
        await act(async () => { connect!.props.onSelect('app'); });
        const replacement = (key: string) => screen.findAll(node => node.props.testID === `${prefix}.replace.${key}`
          && typeof node.props.onValueChange === 'function')[0];
        expect(replacement('DB_USER')).toBeUndefined();
        expect(replacement('DIRECT_URL')).toBeUndefined();
        await act(async () => { replacement('DATABASE_URL')!.props.onValueChange(true); });
        await screen.pressByTestIdAsync('project-deployments.add.confirm');
        await waitForHomeGovernance(() => expect(replacement('DIRECT_URL')).toBeDefined());
        expect(applied).toEqual([]);
        await act(async () => { replacement('DIRECT_URL')!.props.onValueChange(true); });
      }
      if (choices || selectsDomain) {
        const reviewedCount = before + (choices ? 1 : 0);
        expect(previews).toHaveLength(reviewedCount);
        expect(applied).toEqual([]);
        // Changed choices are reviewed by the primary press itself, never a disabled Add with no reason (D27).
        expect(screen.findByTestId('project-deployments.add.confirm')?.props.disabled).toBe(false);
        expect(screen.findByTestId('project-deployments.add.reviewChoices')).toBeNull();
        await screen.pressByTestIdAsync('project-deployments.add.confirm');
        await waitForHomeGovernance(() => expect(previews).toHaveLength(reviewedCount + 1));
        expect(applied).toEqual([]);
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.add.confirm')?.props.disabled).toBe(false));
        expect(previews).toHaveLength(reviewedCount + 1);
      }
      const reviewedDeployment = previews.at(-1)?.deploy;
      const selectedDomain = [{ templateDomainId: 'web', hostname: 'db.example.test' }];
      if (selectsDomain) {
        expect(previews.at(-1)).toMatchObject({ deploy: { requestKey: expect.any(String) }, domainBindings: selectedDomain });
      }
      if (update && !repository) {
        expect(screen.findByTestId('project-deployments.template.diff')).not.toBeNull();
        expect(screen.getTextContent()).toMatch(/image: app:\s*2/);
      }
      if (repository) {
        expect(screen.findByTestId('project-deployments.template.repositoryDiff')).not.toBeNull();
        if (update) {
          const { DiffViewer } = await import('@/components/ui/code/diff/DiffViewer');
          expect(screen.findAllByType(DiffViewer).map(view => view.props)).toContainEqual(expect.objectContaining({
            oldText: 'legacy-setting=true\n', newText: '',
          }));
        }
      }
      await screen.pressByTestIdAsync('project-deployments.add.confirm');
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.add.added')
        ?? screen.findByTestId('project-deployments.add.refused')
        ?? screen.findByTestId('project-deployments.add.progress')).not.toBeNull());
      if (outcome === 'applied') {
        expect(Boolean(screen.findByTestId('project-deployments.add.firstRun'))).toBe(firstRun);
      }
      expect(receivedApplyResults).toEqual([outcome === 'template_service_conflict' || outcome === 'deployment_conflict'
        ? { ok: false, errorCode: outcome } : { ok: true }]);
      expect(applied).toEqual([expect.objectContaining({ mode: 'apply', ...(update ? {} : { intent: 'add' }), environment: { kind: 'existing',
        environmentId: detail.environment.id, expectedRevision: detail.environment.revision },
        templateRef: expect.objectContaining({ sourceId, itemId }),
        bindings: update || firstRun ? [] : [...(choices ? [{ purpose: 'variable', name: 'DB_USER', phase: 'runtime', source: { kind: 'value', value: 'alice' } }] : []), { purpose: 'variable', name: 'DB_PASSWORD', phase: 'runtime', source: { kind: 'generated', key: 'DB_PASSWORD' } }],
        ...(update || firstRun ? {} : { generatedSecretAudience: { accountGrants: [], teamGrants: [], groupGrants: [] } }) })]);
      if (choices) expect(applied[0]).toMatchObject({ connectTo: { service: 'app' }, replace: ['DATABASE_URL', 'DIRECT_URL'],
        volumeBindings: [{ templateVolumeId: 'postgres-data', source: 'chosen-data' }] });
      if (selectsDomain) expect(applied[0]).toMatchObject({ domainBindings: selectedDomain, deploy: reviewedDeployment });
      if (update || repository) expect(applied[0]).not.toHaveProperty('deploy');
      if (repository) {
        expect(applied[0]).toMatchObject({ destination: { kind: 'repositoryPullRequest', workspace: { kind: 'workspace-ref', serverId: serverIdentityId, id: 'checkout' },
          composePath: 'deploy/compose.yaml', baseCommit: 'a'.repeat(40), sourceRevision: 2 } });
        expect(screen.getTextContent()).toContain(outcome === 'partial' ? 'add-database' : 'github.com/acme/app/pull/42');
      }
      expect(review.request).not.toHaveBeenCalled();
      // Each nightly run reads the saved setup itself, so adding a database touches no schedule.
      expect(homes.requests.filter(request => request.path.startsWith('/v3/automations'))).toEqual([]);
      if (!backups) expect(homes.artifacts(serverId).list()).toEqual([]);
      if (outcome === 'applied') expect(screen.findByTestId('project-deployments.add.refused')).toBeNull();
      else if (outcome === 'partial') {
        expect(screen.findByTestId('project-deployments.add.progress')).not.toBeNull();
        expect(screen.findByTestId('project-deployments.add.added')).toBeNull();
        expect(screen.findByTestId('project-deployments.add.confirm')).toBeNull();
        expect(screen.findByTestId('project-deployments.add.back')).toBeNull();
        expect(screen.findByTestId('project-deployments.add.done')).not.toBeNull();
        expect(screen.getTextContent()).toContain('DB_PASSWORD');
        const { t } = await import('@/text');
        expect(screen.getTextContent()).toContain(t('projects.deployments.deployEnvironmentSaved', { name: detail.content.name }));
        const { DeploymentPartialProgress } = await import('./DeploymentPartialProgress');
        expect(screen.findByType(DeploymentPartialProgress)?.props.progress).toMatchObject({
          environmentId: detail.environment.id, revision: 2, targetLinkId: link.id,
          ...(repository ? { phase: 'repository', repositoryChange: { headCommit: 'b'.repeat(40) } }
            : { definition: { contentRevision: 2 }, phase: 'deploy' }),
          savedSecrets: [{ name: 'DB_PASSWORD', source: { resourceRevision: 7 } }],
        });
        await screen.pressByTestIdAsync('project-deployments.add.done');
        expect(navigate).toHaveBeenCalledExactlyOnceWith({ tab: 'overview', section: null });
        expect(applied).toHaveLength(1);
      } else {
        const { readDeploymentRefusalRecoveryV1 } = await import('@happier-dev/protocol/deployments/deploymentFailureRecoveryV1');
        const recovery = readDeploymentRefusalRecoveryV1(outcome, refusalDetails)!;
        expect(screen.getTextContent()).toContain(recovery.remedy);
        expect(screen.findByTestId('project-deployments.add.added')).toBeNull();
        await screen.pressByTestIdAsync('project-deployments.add.refused.next');
        expect(opened).toEqual([recovery.nextAction.destination]);
      }
    } finally { await screen.unmount(); account.dispose(); }
  });

  it('says a refused Add once, from the shared recovery owner, beside its one next step', async () => {
    const { DeploymentAddRefusal } = await import('./DeploymentDatabasePage');
    const { readDeploymentRefusal } = await import('./deploymentActionOutcome');
    const opened: string[] = [];
    const screen = await renderScreen(
      <DeploymentAddRefusal testID="add.refusal" refusal={readDeploymentRefusal('template_domain_required')}
        onOpenRecovery={(destination) => opened.push(destination)} />,
    );
    try {
      const { readDeploymentRefusalRecoveryV1 } = await import('@happier-dev/protocol/deployments/deploymentFailureRecoveryV1');
      const recovery = readDeploymentRefusalRecoveryV1('template_domain_required')!;
      expect(screen.getTextContent()).toContain(recovery.remedy);
      // One message, no raw code beside it.
      expect(screen.getTextContent()).not.toContain('template_domain_required');
      await screen.pressByTestIdAsync('add.refusal.next');
      expect(opened).toEqual(['domains']);
    } finally { await screen.unmount(); }
  });

  it('chooses from the Store catalog as an embedded picker, filtered to databases, not a Store page inside the sheet', async () => {
    const serverId = await homes.addHome({ name: 'Database picker', serverUrl: 'https://database-picker.test',
      serverIdentityId: 'srv_database_picker', accountId: 'account-owner', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const { showDeploymentAddSheet } = await import('./DeploymentDatabasePage');
    const { t } = await import('@/text');
    const base = createDeploymentEnvironmentDetailV1();
    const link = createDeploymentTargetLinkHeaderV1();
    if (link.targetKind !== 'ownServer') throw new Error('Expected own server');
    const member = link.members[0]!;
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
      id: member.machineId, installationId: member.installationId, activeAt: Date.now(), isShared: true,
    })]);
    const detail = { ...base, environment: { ...base.environment, controllerMachineId: member.machineId }, runtimeTargetLink: link,
      builtInUrls: null, memberVersions: {}, secretRevisions: [],
      content: { ...base.content, definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}`,
        document: 'services:\n  app:\n    image: app:1\n', profiles: [], services: ['app'], primaryService: 'app' } } };
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    try {
      await act(async () => {
        showDeploymentAddSheet({ detail, review: noReview, machineName: () => 'vps-2',
          catalogFilters: { category: { include: ['database'], exclude: [] } },
          lifetime: account.accountLifetime });
      });
      const { StoreRegistryItemPicker } = await import('@/components/store/StoreKindPage');
      const picker = screen.root.findAllByType(StoreRegistryItemPicker)[0];
      expect(picker?.props.initialFilters).toEqual({ category: { include: ['database'], exclude: [] } });
      // No second page frame (header, project scope chip, page ⋯) inside the sheet.
      expect(screen.findByTestId('store.kind.app')).toBeNull();
      const notice = t('machines.sharing.recipientTrustLead', { machine: 'vps-2' });
      expect(screen.getTextContent().split(notice)).toHaveLength(2);
    } finally { await screen.unmount(); account.dispose(); }
  });

  it('opens managed database preparation even when this Environment keeps its services in its repository', async () => {
    const { showDeploymentAddSheet } = await import('./DeploymentDatabasePage');
    const serverId = await homes.addHome({ name: 'Managed Add', serverUrl: 'https://managed-add.test',
      serverIdentityId: 'srv_managed_add', accountId: 'owner', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const base = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
    const detail = { ...base, runtimeTargetLink: null, builtInUrls: null, memberVersions: {}, secretRevisions: [],
      content: { ...base.content, definition: { kind: 'repository' as const, ref: 'main' } } };
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    try {
      await act(async () => showDeploymentAddSheet({ detail, review: noReview, machineName: () => 'Controller',
        catalogFilters: { category: { include: ['database'], exclude: [] } }, lifetime: account.accountLifetime }));
      expect(screen.findByTestId('project-deployments.add.managed')).not.toBeNull();
      await screen.pressByTestIdAsync('project-deployments.add.managed');
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(screen.findByTestId('managed-data')).not.toBeNull();
      });
    } finally { await screen.unmount(); account.dispose(); }
  });

  it('asks for an admitted workspace before adding a template to an Environment defined in its repository', async () => {
    const serverId = await homes.addHome({ name: 'Repository Add', serverUrl: 'https://repository-add.test',
      serverIdentityId: 'srv_repository_add', accountId: 'account-owner', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const { showDeploymentAddSheet } = await import('./DeploymentDatabasePage');
    const base = createDeploymentEnvironmentDetailV1();
    const detail = { ...base, runtimeTargetLink: null, builtInUrls: null, memberVersions: {}, secretRevisions: [],
      content: { ...base.content, definition: { kind: 'repository' as const, ref: 'main', compose: { path: 'compose.yaml', profiles: [], services: [] } } } };
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    try {
      await act(async () => {
        showDeploymentAddSheet({ detail, review: noReview, machineName: () => 'vps-2',
          catalogFilters: { category: { include: ['database'], exclude: [] } },
          lifetime: account.accountLifetime });
      });
      // Repository Add authors a pull request in the person's selected checkout.
      // Without that checkout, it must expose the workspace
      // choice rather than offering an inline template mutation it cannot apply.
      expect(screen.findByTestId('project-deployments.add.repository')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.add.workspace')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.add.picker')).toBeNull();
      expect(screen.findByTestId('project-deployments.add.confirm')).toBeNull();
    } finally { await screen.unmount(); account.dispose(); }
  });

  it('deploys a database beside an app that has no Compose file, in the same Project', async () => {
    const serverId = await homes.addHome({ name: 'Built Add', serverUrl: 'https://built-add.test',
      serverIdentityId: 'srv_built_add', accountId: 'account-owner', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const { showDeploymentAddSheet } = await import('./DeploymentDatabasePage');
    const { StoreRegistryItemPicker } = await import('@/components/store/StoreKindPage');
    const { NewAppDeploySteps } = await import('../starters/NewAppDeploySteps');
    const base = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
    const detail = { ...base, runtimeTargetLink: null, builtInUrls: null, memberVersions: {}, secretRevisions: [],
      content: { ...base.content, definition: { kind: 'repository' as const, ref: 'main' } } };
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    try {
      await act(async () => {
        showDeploymentAddSheet({ detail, review: noReview, machineName: () => 'vps-2',
          catalogFilters: { category: { include: ['database'], exclude: [] } }, lifetime: account.accountLifetime });
      });
      expect(screen.findByTestId('project-deployments.add.workspace')).toBeNull();
      const picker = screen.root.findAllByType(StoreRegistryItemPicker)[0];
      expect(picker?.props.initialFilters).toEqual({ category: { include: ['database'], exclude: [] } });
      await act(async () => picker!.props.onSelect({ kind: 'app', sourceId: 'data-services', itemId: 'postgresql', title: 'PostgreSQL' }));
      await waitForHomeGovernance(() => expect(screen.root.findAllByType(NewAppDeploySteps)).toHaveLength(1));
      expect(screen.root.findAllByType(NewAppDeploySteps)[0]!.props).toMatchObject({
        source: { kind: 'catalogApp', app: { sourceId: 'data-services', itemId: 'postgresql' } },
        projectSourceId: detail.environment.projectSourceId,
      });
      expect(screen.findByTestId('project-deployments.add.repository')).toBeNull();
    } finally { await screen.unmount(); account.dispose(); }
  });
});

describe('Environment → Data → Database page (P9)', () => {
  it('shows the selected database outage and keeps Restore available when another service leads Environment health', async () => {
    const view = await renderDatabase({
      restore: async () => { throw new Error('Opening the picker must not run a restore'); },
      observeEnvironmentHealth: (_scope, admitted, publish) => {
        const member = admitted.runtimeTargetLink!.members[0]!;
        publish({ environmentId: admitted.environment.id, status: 'ready',
          members: [{ machineId: member.machineId, installationId: member.installationId, status: 'ready',
            services: [{ serviceId: 'instance/postgres', composeService: 'postgres', name: 'postgres', state: 'down',
              cause: { kind: 'service', state: 'unhealthy', machineId: member.machineId, serviceId: 'instance/postgres', name: 'postgres' },
              observedAt: 1, reason: 'unhealthy' }] }],
          leadingCause: { kind: 'service', state: 'stopped', name: 'web', serviceId: 'web', machineId: member.machineId },
        });
        return () => {};
      },
    });
    try {
      expect(await view.settle(`${page}.health.action`)).not.toBeNull();
      expect(view.screen.getTextContent()).toContain('postgres is unhealthy');
      routerMock.spies.push.mockClear();
      await view.screen.pressByTestIdAsync(`${page}.health.action`);
      expect(JSON.stringify(routerMock.spies.push.mock.calls[0]?.[0])).toMatch(/instance(?:\/|%2F)postgres/);
      await view.screen.pressByTestIdAsync(`${page}.restore`);
      expect(await view.settle(`project-deployments.restore.choice.${'f'.repeat(64)}`)).not.toBeNull();
    } finally { await view.dispose(); }
  });

  it('shows the size read refusal instead of a dash on the declared database', async () => {
    const { t } = await import('@/text');
    const view = await renderDatabase();
    try {
      await view.settle(`${page}.facts.strip`);
      const strip = view.screen.findAllByProps({ testID: `${page}.facts.strip` })[0];
      expect((strip?.props.facts as readonly { key: string; value: string }[]).find(fact => fact.key === 'size')?.value)
        .toBe(t('projects.deployments.services.sizeCellUnavailable'));
    } finally { await view.dispose(); }
  });

  it('settles backup facts after Back up now from a real missed-schedule notice', async () => {
    const view = await renderDatabase({ answers: { missedSchedule: true } });
    try {
      expect(await view.readScheduleSets()).toEqual([expect.objectContaining({
        automationId: 'nightly-backups', missedSchedules: [expect.objectContaining({ triggerId: 'nightly-schedule' })],
      })]);
      expect(await view.settle(`${page}.missed.action`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${page}.missed.action`);
      expect(await view.settle(`${page}.history.manual-backup`)).not.toBeNull();
      const { formatAsOfTime } = await import('@/utils/time/formatAsOfTime');
      // Last backup is said once, in the facts row (PFC-FIDELITY G18): the Backups section repeats no Last backup row.
      expect(view.screen.findAllByProps({ testID: `${page}.lastGood` })).toHaveLength(0);
      expect(view.effects.filter(effect => effect.actionId === 'deployments.backups.history')).toHaveLength(2);
      expect(view.effects.filter(effect => effect.actionId === 'deployments.backups.run')).toHaveLength(1);
      const { t } = await import('@/text');
      // The facts row under the header leads with the same Last backup (unverified: no detail), then the one-server
      // availability said once here and not again under Connection. This fixture has no size transport.
      const strip = view.screen.findAllByProps({ testID: `${page}.facts.strip` })[0];
      expect((strip?.props.facts as readonly { key: string; value: string; detail?: string }[])
        .map(fact => [fact.key, fact.value, fact.detail ?? null])).toEqual([
        ['lastBackup', formatAsOfTime(Date.parse('2026-11-07T10:01:00Z')), null],
        // Kept restore points are the destination's own count for this database's dump source, never counted from History.
        ['restorePoints', '2', null],
        ['availability', t('projects.deployments.databaseAvailabilityOneServer'), t('projects.deployments.databaseAvailabilityNotHighlyAvailable')],
        ['size', t('projects.deployments.services.sizeCellUnavailable'), null]]);
      expect(view.screen.findAllByProps({ testID: `${page}.connection.availability` })).toHaveLength(0);
    } finally { await view.dispose(); }
  });

  it('updates open Settings once when another device’s backup completes in Activity', async () => {
    const prefix = 'project-deployments.environment.settings.backups';
    const previous = { operationId: 'previous-backup', action: 'backup', state: 'succeeded',
      startedAt: previousBackupCompletedAt - 60_000, completedAt: previousBackupCompletedAt,
      configRevision: 1, snapshotIds: ['e'.repeat(64)] };
    const history = { kind: 'history', environmentId: createDeploymentEnvironmentDetailV1().environment.id,
      configRevision: 1, lastSuccessfulBackup: previous, history: { entries: [previous] } };
    const view = await renderDatabase({ backupSurface: 'settings', answers: { history } });
    const running = ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: 'other-device-backup', revision: 1,
      requestId: 'other-device-request', actionId: 'deployments.backups.run', state: 'running',
      scope: { accountId: view.accountId, machineId: view.machineId }, title: 'Back up', createdAt: 1, startedAt: 2,
      cancellation: 'supported', domainRef: { kind: 'deploymentEnvironment', serverId: view.serverIdentityId, environmentId: view.environmentId } });
    const completed = ActionOperationSnapshotV1Schema.parse({ ...running, state: 'succeeded', revision: 2, settledAt: 3 });
    const deliver = (snapshot: ActionOperationSnapshotV1) => act(async () => receiveBackupActivity(view.serverIdentityId, snapshot));
    const historyReads = () => view.effects.filter(effect => effect.actionId === 'deployments.backups.history');
    try {
      expect(await view.settle(`${prefix}.history.previous-backup`)).not.toBeNull();
      await deliver(running);
      expect(historyReads()).toHaveLength(1);
      const newBackup = { ...previous, operationId: completed.operationId,
        completedAt: previousBackupCompletedAt + 60_000, snapshotIds: ['f'.repeat(64)] };
      history.lastSuccessfulBackup = newBackup;
      history.history.entries.unshift(newBackup);
      await deliver(ActionOperationSnapshotV1Schema.parse({ ...completed, operationId: 'unrelated-backup',
        domainRef: { ...running.domainRef, environmentId: 'another-environment' } }));
      expect(historyReads()).toHaveLength(1);
      await deliver(completed);
      expect(await view.settle(`${prefix}.history.${completed.operationId}`)).not.toBeNull();
      await deliver(completed);
      expect(historyReads()).toHaveLength(2);
    } finally { await view.dispose(); }
  });

  it('updates Settings after leaving and returning while its backup is running', async () => {
    const prefix = 'project-deployments.environment.settings.backups';
    const started = createDeferred<void>();
    const finish = createDeferred<null>();
    const reply = createDeferred<void>();
    const view = await renderDatabase({ backupSurface: 'settings', answers: { backupRunning: () => {
      started.resolve();
      return finish.promise;
    }, holdBackupReply: () => reply.promise } });
    const historyReads = () => view.effects.filter(effect => effect.actionId === 'deployments.backups.history');
    try {
      expect(await view.settle(`${prefix}.operations.run`)).not.toBeNull();
      await waitForHomeGovernance(() => expect(historyReads()).toHaveLength(1));
      act(() => view.screen.pressByTestId(`${prefix}.operations.run`));
      await started.promise;
      await view.showSettings(false);
      expect(view.screen.findByTestId(`${prefix}.operations.run`)).toBeNull();
      await view.showSettings(true);
      await waitForHomeGovernance(() => expect(historyReads()).toHaveLength(2));
      expect(view.screen.findByTestId(`${prefix}.history.manual-backup`)).toBeNull();
      await act(async () => finish.resolve(null));
      expect(await view.settle(`${prefix}.history.manual-backup`)).not.toBeNull();
      expect(historyReads()).toHaveLength(3);
    } finally { finish.resolve(null); reply.resolve(); await view.dispose(); }
  });

  it('resolves each retained database by its service after a second database was added', async () => {
    const view = await renderDatabase({ database: 'mysql' });
    try {
      expect(await view.settle('project-deployments.database')).not.toBeNull();
      expect(view.screen.getTextContent()).toContain('MySQL');
      expect(view.screen.getTextContent()).toContain('3306');
    } finally { await view.dispose(); }
  });

  it.each([
    { surface: 'database', backupRunFailure: 'backup_source_not_running' },
    { surface: 'settings', backupRunFailure: 'backup_source_not_running' },
    { surface: 'database', backupRunFailure: 'approval_canceled' },
  ] as const)('settles $surface backup history after $backupRunFailure', async ({ surface, backupRunFailure }) => {
    const settings = surface === 'settings';
    const prefix = settings ? 'project-deployments.environment.settings.backups' : page;
    const view = await renderDatabase({ answers: { backupRunFailure }, ...(settings ? { backupSurface: 'settings' } : {}) });
    const { formatAsOfTime } = await import('@/utils/time/formatAsOfTime');
    const { Item } = await import('@/components/ui/lists/Item');
    const lastBackup = () => settings
      ? view.screen.findAllByType(Item).find(node => node.props.testID === `${prefix}.status`)?.props.detail
      : view.screen.findAllByProps({ testID: `${prefix}.facts.strip` })[0]?.props.facts
        .find((fact: { key: string }) => fact.key === 'lastBackup')?.value;
    try {
      expect(await view.settle(`${prefix}.history.previous-backup`)).not.toBeNull();
      expect(lastBackup()).toBe(formatAsOfTime(previousBackupCompletedAt));
      await view.screen.pressByTestIdAsync(settings ? `${prefix}.operations.run` : `${prefix}.run`);
      const failed = backupRunFailure === 'backup_source_not_running';
      if (failed) expect(await view.settle(`${prefix}.history.failed-backup`)).not.toBeNull();
      else await vi.waitFor(() => expect(view.effects.filter(effect => effect.actionId === 'deployments.backups.run')).toHaveLength(1));
      expect(lastBackup()).toBe(formatAsOfTime(previousBackupCompletedAt));
      expect(view.effects.filter(effect => effect.actionId === 'deployments.backups.history')).toHaveLength(failed ? 2 : 1);
    } finally { await view.dispose(); }
  });

  it('uses the saved configuration when it changes before pressing Back up now', async () => {
    let configRevision = 1;
    const view = await renderDatabase({ answers: { backupConfigRevision: () => configRevision } });
    try {
      expect(await view.settle(`${page}.run`)).not.toBeNull();
      configRevision = 2;
      await view.screen.pressByTestIdAsync(`${page}.run`);
      await vi.waitFor(() => expect(view.effects.filter(effect => effect.actionId === 'deployments.backups.run')
        .map(effect => effect.input.configRevision), view.screen.getTextContent()).toEqual([2]));
      expect(await view.settle(`${page}.result`)).not.toBeNull();
      expect(view.screen.getTextContent()).toContain('Backup complete · 1 snapshot saved');
    } finally { await view.dispose(); }
  });

  it('drops the failed restore point read once a finished backup reads them again', async () => {
    const { t } = await import('@/text');
    const unreachable = t('settingsPlugins.targetSelection.unreachableThisHome');
    const started = createDeferred<void>();
    const reread = createDeferred<null>();
    let reads = 0;
    const view = await renderDatabase({ answers: { inventoryBeforeRead: () => {
      if (++reads === 1) return 'server_unreachable';
      started.resolve();
      return reread.promise;
    } } });
    const restorePoints = () => (view.screen.findAllByProps({ testID: `${page}.facts.strip` })[0]?.props.facts as
      readonly { key: string; value: string; detail?: string }[] | undefined)?.find(fact => fact.key === 'restorePoints');
    try {
      await waitForHomeGovernance(() => expect(restorePoints()?.detail).toBe(unreachable));
      await view.screen.pressByTestIdAsync(`${page}.run`);
      expect(await view.settle(`${page}.history.manual-backup`)).not.toBeNull();
      await started.promise;
      expect(restorePoints()).toMatchObject({ value: t('common.loading') });
      expect(view.screen.getTextContent()).not.toContain(unreachable);
      await act(async () => reread.resolve(null));
      await waitForHomeGovernance(() => expect(restorePoints()?.value).toBe('2'));
    } finally { reread.resolve(null); await view.dispose(); }
  });

  it.each(['database', 'workbench'] as const)('stops the running backup from where it was started and says that it was stopped (%s)', async surface => {
    const prefix = surface === 'workbench' ? 'database-workbench.production-backup' : page;
    const { ActionOperationSnapshotV1Schema, ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2 } = await import('@happier-dev/protocol/actions/operations/v1');
    const { t } = await import('@/text');
    const stopped = createDeferred<'cancelled'>();
    let snapshot!: ReturnType<typeof ActionOperationSnapshotV1Schema.parse>;
    const stops: unknown[] = [];
    const view = await renderDatabase({ ...(surface === 'workbench' ? { backupSurface: surface, readDatabaseAutomations: true } : {}), answers: { backupRunning: requestId => {
      snapshot = ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: 'running-backup', revision: 2, requestId,
        actionId: 'deployments.backups.run', state: 'running', scope: { accountId: view.accountId, machineId: view.machineId },
        title: 'Back up', createdAt: 1, startedAt: 2, cancellation: 'supported' });
      return stopped.promise;
    } } });
    // The computer owns the running operation: it publishes it and answers its Stop.
    machineRpc.read.mockImplementation(async (request: Readonly<{ method: string; payload: unknown }>) => {
      if (request.method === ACTION_OPERATION_RPC_METHODS_V1.cancel) {
        stops.push(request.payload);
        stopped.resolve('cancelled');
        return { kind: 'requested' };
      }
      if (request.method === ACTION_OPERATION_RPC_METHODS_V2.list) return { items: snapshot ? [snapshot] : [], nextCursor: null };
      if (request.method !== ACTION_OPERATION_RPC_METHODS_V2.get) throw new Error(`Unexpected Machine request: ${request.method}`);
      await stopped.promise;
      return { kind: 'found', operation: { ...snapshot, revision: 3, state: 'cancelled', finishedAt: 3 } };
    });
    try {
      await homes.setActionPolicy(view.clientServerId, 'action.operations.cancel', 'ui', 'allowed');
      expect(await view.settle(`${prefix}.run`)).not.toBeNull();
      expect(view.screen.findByTestId(`${prefix}.stop`)).toBeNull();
      const pressed = view.screen.pressByTestIdAsync(`${prefix}.run`);
      await vi.waitFor(() => expect(snapshot).toBeDefined());
      // Its publication reaches this device as the ordinary Activity push.
      await act(async () => actionOperationStore.mergeSnapshots({ serverId: view.serverIdentityId, snapshots: [snapshot] }));
      expect(await view.settle(`${prefix}.stop`)).not.toBeNull();
      expect(view.screen.getTextContent()).toContain(t('projects.deployments.checksBackingUp'));
      await view.screen.pressByTestIdAsync(`${prefix}.stop`);
      await pressed;
      expect(stops).toEqual([expect.objectContaining({ operationId: 'running-backup' })]);
      await vi.waitFor(() => expect(view.screen.getTextContent()).toContain(t('projects.deployments.databaseHistoryCancelled',
        { action: t('projects.deployments.databaseHistoryBackup') })));
      expect(view.screen.findByTestId(`${prefix}.stop`)).toBeNull();
      // The person's own Stop is their answer, so nothing here asks for attention.
      expect(view.screen.findAllByProps({ testID: 'project-deployments.outcome.refused' })).toHaveLength(0);
    } finally { stopped.resolve('cancelled'); machineRpc.read.mockReset(); await view.dispose(); }
  });

  it('names the other database operation when Back up now is busy', async () => {
    const view = await renderDatabase({ answers: { backupRunBusy: true } });
    try {
      expect(await view.settle(`${page}.run`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${page}.run`);
      await vi.waitFor(() => {
        expect(view.screen.getTextContent()).toContain('Restore deployment backup is running. Try again when it finishes.');
      });
    } finally { await view.dispose(); }
  });

  it.each([
    { sibling: null, laterFailure: false, verified: false },
    { sibling: 'failed', laterFailure: false, verified: false },
    { sibling: 'succeeded', laterFailure: false, verified: true },
    { sibling: 'succeeded', laterFailure: true, verified: false },
  ] as const)('shows snapshot verification in the backup row and summary ($sibling, later failure: $laterFailure)', async ({
    sibling, laterFailure, verified,
  }) => {
    const completedAt = Date.parse('2026-11-05T03:04:00Z');
    const snapshotIds = ['f'.repeat(64), 'a'.repeat(64)];
    const check = (operationId: string, snapshotId: string, state: 'succeeded' | 'failed', after: number) => ({
      action: 'verify', operationId, snapshotIds: [snapshotId], state, configRevision: 1,
      startedAt: completedAt + after - 1, completedAt: completedAt + after,
    });
    const view = await renderDatabase({
      answers: {
        history: {
          kind: 'history',
          environmentId: 'ignored',
          configRevision: 1,
          lastSuccessfulBackup: {
            operationId: 'nightly-2',
            completedAt,
            configRevision: 1,
            snapshotIds,
          },
          schemaVersion: 2,
          lastVerification: {
            operationId: laterFailure ? 'verify-3' : 'verify-2', completedAt: completedAt + (laterFailure ? 4 : 3),
            configRevision: 1, backupOperationId: 'nightly-2',
            snapshotId: laterFailure ? snapshotIds[1] : snapshotIds[0], level: 'manifestReadBack',
            result: laterFailure ? 'failed' : 'verified',
          },
          history: {
            entries: [
              ...(laterFailure ? [check('verify-3', snapshotIds[1], 'failed', 4)] : []),
              check('verify-2', snapshotIds[0], 'succeeded', 3),
              ...(sibling ? [check('verify-1', snapshotIds[1], sibling, 2)] : []),
              {
                operationId: 'nightly-3',
                action: 'backup',
                state: 'failed',
                startedAt: completedAt,
                completedAt: completedAt + 1,
                configRevision: 1,
                snapshotIds: [],
                code: 'backup_failed',
                step: 'dump',
              },
              {
                operationId: 'nightly-2',
                action: 'backup',
                state: 'succeeded',
                startedAt: completedAt - 1,
                completedAt,
                configRevision: 1,
                snapshotIds,
                excludedPostgresSchemas: [{ name: 'auth', projectObjectCount: 0 }, { name: 'extensions', projectObjectCount: 3 }],
              },
            ],
          },
        },
      },
    });
    try {
      expect(await view.settle(`${page}.history.nightly-3`)).not.toBeNull();
      expect(
        view.screen.findByTestId(`${page}.history.nightly-2`),
      ).not.toBeNull();
      expect(view.screen.findByTestId(`${page}.status`)).not.toBeNull();
      expect(view.screen.getTextContent()).toContain('postgres:5432');
      expect(view.screen.getTextContent()).toMatch(/auth, extensions[^0-9]*3 project objects/i);
      // A readback that checked this very backup is said under Last backup in the facts row.
      const { t } = await import('@/text');
      const strip = view.screen.findAllByProps({ testID: `${page}.facts.strip` })[0];
      expect((strip?.props.facts as readonly { key: string; detail?: string }[]).find(fact => fact.key === 'lastBackup')?.detail)
        .toBe(verified ? t('projects.deployments.databaseBackupVerified') : undefined);
      const row = view.screen.findAll(node => node.props.testID === `${page}.history.nightly-2`
        && typeof node.props.subtitle === 'string')[0];
      expect(row?.props.subtitle ?? '').toContain(t('projects.deployments.databaseHistorySnapshots', { count: 2 }));
      expect(row.props.subtitle.includes(t('projects.deployments.databaseBackupVerified'))).toBe(verified);
      if (!verified) return;
      // One history read per opening, sized to this target; the page never polls.
      expect(view.effects.filter((effect) => effect.actionId === 'deployments.backups.history')).toHaveLength(1);
      const history = view.effects.find((effect) => effect.actionId === 'deployments.backups.history')!.input;
      // The agent path is the same Action with the same published input.
      expect(DeploymentBackupActionInputSchemasV1['deployments.backups.history'].parse(history)).toEqual({
        serverId: view.serverIdentityId, environmentId: view.environmentId, expectedRevision: 1, configRevision: 1,
        machineId: view.machineId, installationId: 'installation-a', targetLinkId: 'target-link', deploymentId: 'deployment-a',
      });
      await view.screen.pressByTestIdAsync(`${page}.run`);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      expect(view.effects.find((effect) => effect.actionId === 'deployments.backups.run')?.input).toEqual(history);
      expect(await view.settle(`${page}.history.manual-backup`)).not.toBeNull();
      const { formatAsOfTime } = await import('@/utils/time/formatAsOfTime');
      // Back up now's run settles the facts row's Last backup, the one place it is said.
      await vi.waitFor(() => expect((view.screen.findAllByProps({ testID: `${page}.facts.strip` })[0]?.props.facts as
        readonly { key: string; value: string }[]).find(fact => fact.key === 'lastBackup')?.value)
        .toBe(formatAsOfTime(Date.parse('2026-11-07T10:01:00Z'))));
      expect(view.screen.findAllByProps({ testID: `${page}.lastGood` })).toHaveLength(0);
      expect(view.effects.filter((effect) => effect.actionId === 'deployments.backups.history')).toHaveLength(2);
    } finally {
      await view.dispose();
    }
  });

  it.each([
    { backupHistoryUnavailable: true, backupSchedulesUnavailable: false },
    { backupHistoryUnavailable: true, backupSchedulesUnavailable: true },
    { backupHistoryUnavailable: false, backupSchedulesUnavailable: false },
  ])('distinguishes unreadable backup history from empty history (%o)', async answers => {
    const { t } = await import('@/text');
    const { backupHistoryUnavailable } = answers;
    const view = await renderDatabase({ readDatabaseAutomations: true, answers });
    try {
      expect(await view.settle(`${page}.history.${backupHistoryUnavailable ? 'unavailable' : 'empty'}`)).not.toBeNull();
      const lastBackup = () => view.screen.findAllByProps({ testID: `${page}.facts.strip` })[0]?.props.facts
        ?.find((fact: { key: string }) => fact.key === 'lastBackup');
      await vi.waitFor(() => expect(lastBackup()?.value).toBe(t(backupHistoryUnavailable
        ? 'common.unavailable' : 'projects.deployments.databaseNoBackupYet')));
    } finally { await view.dispose(); }
  });

  it('reminds of the Vault recovery phrase as soon as the first backup made its key', async () => {
    const view = await renderDatabase({ vaultBackup: true });
    const { t } = await import('@/text');
    const reminder = t('projects.deployments.settingsSections.vaultPhraseWarning');
    try {
      expect(await view.settle(`${page}.run`)).not.toBeNull();
      expect(view.screen.getTextContent()).not.toContain(reminder);
      machineRpc.read.mockImplementation(async ({ method, machineId, payload }) => {
        if (method !== RPC_METHODS.DAEMON_DEPLOYMENT_VAULT_RECOVERY) throw new Error('controller_unavailable');
        expect({ machineId, payload }).toEqual({ machineId: view.machineId, payload: { intent: 'status' } });
        return { kind: 'status', phrase: 'notSaved', showable: true };
      });
      await view.screen.pressByTestIdAsync(`${page}.run`);
      expect(await view.settle(`${page}.vaultPhrase.export`)).not.toBeNull();
      expect(view.screen.getTextContent()).toContain(reminder);
    } finally { await view.dispose(); }
  });

  it('owns the backup operations Settings links to: Remove old backups now and restoring its named data volume (owner 2026-11-17)', async () => {
    const view = await renderDatabase({ keepLastWithVolume: true, restore: vi.fn() as never });
    try {
      expect(await view.settle(`${page}.history.empty`)).not.toBeNull();
      // Prune: the same Action Settings had, now offered once, here, in the Backups section's ⋯.
      expect(await view.settle(`${page}.more`)).not.toBeNull();
      const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
      const more = view.screen.findAllByType(DropdownMenu).filter(node => (node.props.items as Array<{ id: string }>)
        .some(item => item.id === 'prune'));
      expect(more).toHaveLength(1);
      // Pressing it submits a request the prune Action admits (the executor parses it with the protocol schema): the
      // same deployment and config revision Back up now sends (WAVE-REVIEW F2).
      await act(async () => { (more[0]!.props.onSelect as (id: string) => void)('prune'); });
      await vi.waitFor(() => expect(view.effects.filter(effect => effect.actionId === 'deployments.backups.prune')).toHaveLength(1));
      expect(view.effects.find(effect => effect.actionId === 'deployments.backups.prune')?.input).toMatchObject({
        deploymentId: expect.any(String), configRevision: 1, retention: { kind: 'keep', last: 3 } });
      await vi.waitFor(() => expect(view.screen.getTextContent()).toContain('Removed 1 old backup'));
      // Restore offers this database's named volume next to its dump.
      expect(await view.settle(`${page}.restore`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${page}.restore`);
      await vi.waitFor(() => expect(view.screen.getTextContent()).toContain('postgres-data'));
    } finally {
      await view.dispose();
    }
  });

  it('names the Connect destination using the database Home when Machine IDs collide', async () => {
    const view = await renderDatabase({ shared: true, connectWorkflow: true, connectAcrossProjects: true, connectForeignHome: true });
    try {
      expect(await view.settle(`${page}.connect`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      const id = 'project-deployments.connect.destination:environment-web';
      expect(await view.settle(id)).not.toBeNull();
      const { Item } = await import('@/components/ui/lists/Item');
      const row = view.screen.findAllByType(Item).find(node => node.props.testID === id);
      expect(row?.props.subtitle).toContain('Correct Machine');
    } finally { await view.dispose(); }
  });

  it('connects a database to an app in another Project through the one-review composed Workflow', async () => {
    const view = await renderDatabase({ shared: true, connectWorkflow: true, connectAcrossProjects: true });
    try {
      expect(await view.settle(`${page}.history.empty`)).not.toBeNull();
      expect(await view.settle(`${page}.connect`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      // The source itself is never a destination.
      expect(await view.settle('project-deployments.connect.destination:environment-web')).not.toBeNull();
      expect(view.screen.findByTestId(`project-deployments.connect.destination:${view.environmentId}`)).toBeNull();
      // D6/D7: edit lead promises the review (never "on its next deploy"), primary says "Review connection".
      const editText = view.screen.getTextContent();
      expect(editText).not.toContain('on its next deploy');
      expect(editText).toContain('Review connection');
      await view.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(false));
      await view.screen.pressByTestIdAsync('project-deployments.connect.review');
      expect(await view.settle('project-deployments.connect.reviewCard')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.review.source')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.review.destination')).not.toBeNull();
      // D2/D4/D5/D6/D7: approval-review shape, "What changes" heading, consequence lead, address variable on Address row,
      // "One server · not highly available" on one line, short step label ("Redeploys"), labelled revision.
      const reviewText = view.screen.getTextContent();
      expect(reviewText).toContain('What changes');
      expect(reviewText).toContain('Only the app redeploys');
      expect(reviewText).not.toContain('on its next deploy');
      expect(reviewText).not.toContain('127.0.0.1');
      expect(reviewText).toContain('DATABASE_URL · shop-net · port 5432');
      expect(reviewText).toContain('One server · not highly available');
      expect(reviewText).toContain('revision ');
      expect(view.screen.findByTestId('project-deployments.connect.review.technical')).not.toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.connect.confirm');
      await waitForHomeGovernance(() => expect(view.effects.some(effect => effect.actionId === 'workflow.run.start')).toBe(true));
      expect(view.requests().filter(request => request.serverId === view.clientServerId && request.method === 'GET'
        && request.path === '/v1/account/saved-secrets/resources')).toHaveLength(0);
      const started = view.effects.find(effect => effect.actionId === 'workflow.run.start')?.input as { inputs?: { connect?: Record<string, unknown> } };
      expect(started.inputs?.connect).toMatchObject({
        bindings: {
          environmentId: 'environment-web',
          expectedRevision: 4,
          remove: [],
          set: expect.arrayContaining([{
            purpose: 'variable',
            name: 'DATABASE_URL',
            phase: 'runtime',
            source: { kind: 'reference', environmentId: view.environmentId, export: 'database', via: 'auto' },
          }]),
        },
      });
      expect(started.inputs?.connect?.dataUpdate).toBeUndefined();
    } finally { await view.dispose(); }
  });

  it('keeps workflow start refusal visible inline without closing or redirecting', async () => {
    const view = await renderDatabase({ shared: true, connectWorkflow: true, refuseWorkflowStart: true });
    try {
      await view.settle(`${page}.history.empty`);
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      await view.settle('project-deployments.connect.destination:environment-web');
      await view.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(false));
      await view.screen.pressByTestIdAsync('project-deployments.connect.review');
      await view.settle('project-deployments.connect.reviewCard');
      await view.screen.pressByTestIdAsync('project-deployments.connect.confirm');
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.connect.refused')).not.toBeNull());
      expect(view.effects.filter(effect => effect.actionId === 'workflow.run.start')).toHaveLength(1);
      const { WorkflowStartRefusal } = await import('@/components/workflows/run/WorkflowStartRefusal');
      const refusal = view.screen.findByType(WorkflowStartRefusal)?.props.refusal;
      expect(refusal?.technicalDetails).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: 'code', value: 'machine_unavailable' }),
      ]));
      expect(view.navigate).not.toHaveBeenCalled();
    } finally { await view.dispose(); }
  });

  it('opens the one-review composed Workflow for an unshared stored database without redirecting to Settings (P45 R26)', async () => {
    const view = await renderDatabase({ storedDefinition: true, connectWorkflow: true });
    try {
      expect(await view.settle(`${page}.history.empty`)).not.toBeNull();
      await view.settle(`${page}.connect`);
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      // Never renders needsShare or redirects to Settings.
      expect(view.screen.findByTestId('project-deployments.connect.needsShare')).toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.openSettings')).toBeNull();
      expect(await view.settle('project-deployments.connect.destination:environment-web')).not.toBeNull();
      // D8: single reach option ("Happier network") is shown as a fact, not a selectable tile.
      expect(view.screen.findByTestId('project-deployments.connect.reach:happierNetwork')).toBeNull();
      expect(view.screen.getTextContent()).toContain('Happier network');
      await view.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(false));
      await view.screen.pressByTestIdAsync('project-deployments.connect.review');
      expect(await view.settle('project-deployments.connect.reviewCard')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.review.deployData')).not.toBeNull();
      // D4/D5/D6: address variable on Address row (never "Not shared"), short "First"/"Then" labels, consequence lead.
      const unsharedReviewText = view.screen.getTextContent();
      expect(unsharedReviewText).toContain('The database redeploys first, then the app.');
      expect(unsharedReviewText).toContain('DATABASE_URL · Happier network · port 5432');
      expect(unsharedReviewText).not.toContain('Not shared');
      expect(unsharedReviewText).not.toContain('127.0.0.1');
      expect(unsharedReviewText).toContain('First');
      expect(unsharedReviewText).toContain('Restarts with private sharing turned on.');
      await view.screen.pressByTestIdAsync('project-deployments.connect.confirm');
      await waitForHomeGovernance(() => expect(view.effects.some(effect => effect.actionId === 'workflow.run.start')).toBe(true));
      expect(view.navigate).not.toHaveBeenCalledWith({ tab: 'settings', section: 'sharing' });
      const started = view.effects.find(effect => effect.actionId === 'workflow.run.start')?.input as { inputs?: { connect?: Record<string, unknown> } };
      expect(started.inputs?.connect).toMatchObject({
        dataUpdate: {
          environmentId: view.environmentId,
          patch: { ownServer: { serviceExports: [expect.objectContaining({ service: 'postgres', exposure: 'loopback', transport: { kind: 'iroh' } })] } },
        },
        bindings: {
          environmentId: 'environment-web',
          expectedRevision: 4,
          set: expect.arrayContaining([
            expect.objectContaining({ name: 'DATABASE_URL', source: { kind: 'reference', environmentId: view.environmentId, export: 'postgres', via: 'auto' } }),
          ]),
        },
        dataDeploy: { environmentId: view.environmentId },
      });
    } finally { await view.dispose(); }
  });

  it('says an unprotected database is not backed up and leads to Set up backups', async () => {
    const view = await renderDatabase({ noBackup: true });
    try {
      expect(await view.settle(`${page}.backups.setUp`)).not.toBeNull();
      // "None yet" is said once, by the facts row; the Backups section leads straight to Set up backups.
      expect(view.screen.getTextContent().split('None yet')).toHaveLength(2);
      expect(view.screen.findAllByProps({ testID: `${page}.lastGood` })).toHaveLength(0);
      await view.screen.pressByTestIdAsync(`${page}.backups.setUp`);
      expect(view.navigate).toHaveBeenCalledWith({ tab: 'settings', section: 'backups' });
    } finally { await view.dispose(); }
  });

  it('says a database outside the saved backups is not in them, and shows no copies or operations of the others', async () => {
    const view = await renderDatabase({ database: 'mysql' });
    try {
      expect(await view.settle(`${page}.backups.missing`)).not.toBeNull();
      const { t } = await import('@/text');
      const text = view.screen.getTextContent();
      expect(text).toContain(t('projects.deployments.databaseNotInBackups'));
      expect(text).not.toContain(t('projects.deployments.databaseBackupsDescription'));
      expect(view.screen.findByTestId(`${page}.backups.missing.add`)).not.toBeNull();
      expect(view.screen.findByTestId(`${page}.run`)).toBeNull();
      expect(view.screen.findByTestId(`${page}.restore`)).toBeNull();
      expect(view.screen.findByTestId(`${page}.backups.elsewhere`)).toBeNull();
      expect(view.effects.filter(effect => effect.actionId.startsWith('deployments.backups.'))).toEqual([]);
    } finally { await view.dispose(); }
  });

  it('leads a database nothing shares to Private sharing from its Private network row', async () => {
    const view = await renderDatabase({ storedDefinition: true });
    try {
      expect(await view.settle(`${page}.connection.private.share`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${page}.connection.private.share`);
      expect(view.navigate).toHaveBeenCalledWith({ tab: 'settings', section: 'sharing' });
    } finally { await view.dispose(); }
  });

  it('authors repository-defined unshared Connect in-sheet through the shared Workflow while Private network row still leads to Settings', async () => {
    const view = await renderDatabase({ connectWorkflow: true });
    try {
      expect(await view.settle(`${page}.connection.private.share`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${page}.connection.private.share`);
      expect(view.navigate).toHaveBeenNthCalledWith(1, { tab: 'settings', section: 'sharing' });
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      expect(view.screen.findByTestId('project-deployments.connect.sharingUnavailable')).toBeNull();
      expect(await view.settle('project-deployments.connect.destination:environment-web')).not.toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(false));
      await view.screen.pressByTestIdAsync('project-deployments.connect.review');
      expect(await view.settle('project-deployments.connect.reviewCard')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.review.repositoryUpdate')).not.toBeNull();
      expect(view.screen.getTextContent()).toContain('compose.yaml (main)');
      await view.screen.pressByTestIdAsync('project-deployments.connect.confirm');
      await waitForHomeGovernance(() => expect(view.effects.some(effect => effect.actionId === 'workflow.run.start')).toBe(true));
      const started = view.effects.find(effect => effect.actionId === 'workflow.run.start')?.input as {
        inputs?: { connect?: Record<string, unknown> };
      };
      expect(started.inputs?.connect).toMatchObject({
        repositoryUpdate: {
          ref: 'main',
          composePath: 'compose.yaml',
          service: 'postgres',
          containerPort: 5432,
          hostAddress: '127.0.0.1',
        },
        dataUpdate: {
          environmentId: view.environmentId,
          patch: { ownServer: { serviceExports: [expect.objectContaining({ service: 'postgres', exposure: 'loopback', transport: { kind: 'iroh' } })] } },
        },
        bindings: {
          environmentId: 'environment-web',
          expectedRevision: 4,
          set: expect.arrayContaining([
            expect.objectContaining({ name: 'DATABASE_URL', source: { kind: 'reference', environmentId: view.environmentId, export: 'postgres', via: 'auto' } }),
          ]),
        },
        dataDeploy: { environmentId: view.environmentId },
      });
      expect((started.inputs?.connect?.dataUpdate as { patch?: Record<string, unknown> })?.patch?.definition).toBeUndefined();
      expect(started.inputs?.connect?.machineSetupApply).toBeUndefined();
      expect(view.navigate).toHaveBeenCalledTimes(1);
    } finally { await view.dispose(); }
  });

  it('does not plan a port-22 firewall machineSetupApply when joining a private network with absent firewall table, SSH on 2222, and a public site on 443', async () => {
    const view = await renderDatabase({ connectWorkflow: true, connectPrivateNetworkBaseSetup: true });
    try {
      expect(await view.settle(`${page}.connect`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      expect(await view.settle('project-deployments.connect.destination:environment-web')).not.toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      expect(await view.settle('project-deployments.connect.reach:network:shop-net')).not.toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.connect.reach:network:shop-net');
      const hostPortId = 'project-deployments.connect.hostPort';
      expect(await view.settle(hostPortId)).not.toBeNull();
      await act(async () => { changeTextTestInstance(view.screen.findHostByTestId(hostPortId)!, '65536'); });
      expect(view.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(true);
      await act(async () => { changeTextTestInstance(view.screen.findHostByTestId(hostPortId)!, '65535'); });
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(false));
      await view.screen.pressByTestIdAsync('project-deployments.connect.review');
      expect(await view.settle('project-deployments.connect.reviewCard')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.review.repositoryUpdate')).not.toBeNull();
      // Private-workload firewall settlement is owned by dataDeploy (settleMachinePrivateWorkloadFirewallForHost),
      // which preserves live SSH (2222) and Caddy public bindings (443) even when ownedTable is absent.
      expect(view.screen.findByTestId('project-deployments.connect.review.machineSetup')).toBeNull();
      expect(view.effects.filter(effect => effect.actionId === 'machines.setup.plan')).toEqual([]);
      // The Machine reports another address while the Review is open: it still shows what Confirm sends.
      await act(async () => { await view.publishPrivateNetwork('100.81.1.99'); });
      expect(view.screen.getTextContent()).toContain('100.81.1.12:65535');
      expect(view.screen.getTextContent()).not.toContain('100.81.1.99');
      await view.screen.pressByTestIdAsync('project-deployments.connect.confirm');
      await waitForHomeGovernance(() => expect(view.effects.some(effect => effect.actionId === 'workflow.run.start')).toBe(true));
      const started = view.effects.find(effect => effect.actionId === 'workflow.run.start')?.input as {
        inputs?: { connect?: Record<string, unknown> };
      };
      expect(started.inputs?.connect).toMatchObject({
        repositoryUpdate: {
          ref: 'main',
          composePath: 'compose.yaml',
          service: 'postgres',
          containerPort: 5432,
          hostAddress: '100.81.1.12',
          hostPort: 65535,
        },
        dataDeploy: { environmentId: view.environmentId },
      });
      expect(started.inputs?.connect?.machineSetupApply).toBeUndefined();
    } finally { await view.dispose(); }
  });

  it('surfaces the producer Machine elevation requirement at Connect review from the Machine-access owner before Apply, and omits it when elevation is ready or unneeded', async () => {
    const baseObservation = {
      version: 1 as const,
      observedAt: 1,
      daemonUid: 1001,
      daemonUsername: 'happier',
      daemonIdentity: 'nonRoot' as const,
      rootEquivalentGroups: [],
      managedDropIn: 'absent' as const,
      tailscaledOperator: { authorization: 'unknown' as const },
    };

    // 1. Producer Machine reports adminAccess.mode === 'none' for a cross-machine private export -> notice shown before Apply, Confirm stays enabled (activate remains enforcement).
    const modeNoneView = await renderDatabase({
      connectWorkflow: true,
      storedDefinition: true,
      connectPrivateNetwork: {
        adminAccess: { version: 1, mode: 'none' },
        firewallTable: 'present',
      },
    });
    try {
      expect(await modeNoneView.settle(`${page}.connect`)).not.toBeNull();
      await modeNoneView.screen.pressByTestIdAsync(`${page}.connect`);
      expect(await modeNoneView.settle('project-deployments.connect.destination:environment-web')).not.toBeNull();
      await modeNoneView.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      expect(await modeNoneView.settle('project-deployments.connect.reach:network:shop-net')).not.toBeNull();
      await modeNoneView.screen.pressByTestIdAsync('project-deployments.connect.reach:network:shop-net');
      await waitForHomeGovernance(() => expect(modeNoneView.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(false));
      await modeNoneView.screen.pressByTestIdAsync('project-deployments.connect.review');
      expect(await modeNoneView.settle('project-deployments.connect.reviewCard')).not.toBeNull();
      const notice = modeNoneView.screen.findByTestId('project-deployments.connect.review.elevationRequired');
      expect(notice).not.toBeNull();
      expect(modeNoneView.screen.getTextContent()).toMatch(/Administrator access is off for/i);
      expect(modeNoneView.screen.findByTestId('project-deployments.connect.confirm')?.props.disabled).toBe(false);
    } finally { await modeNoneView.dispose(); }

    // 2. Producer Machine reports preauthorized policy but sudo denied -> notice shown before Apply.
    const notPreauthorizedView = await renderDatabase({
      connectWorkflow: true,
      storedDefinition: true,
      connectPrivateNetwork: {
        adminAccess: { version: 1, mode: 'preauthorized' },
        adminObservation: { ...baseObservation, passwordlessSudoToRoot: 'denied' },
        firewallTable: 'present',
      },
    });
    try {
      expect(await notPreauthorizedView.settle(`${page}.connect`)).not.toBeNull();
      await notPreauthorizedView.screen.pressByTestIdAsync(`${page}.connect`);
      expect(await notPreauthorizedView.settle('project-deployments.connect.destination:environment-web')).not.toBeNull();
      await notPreauthorizedView.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      expect(await notPreauthorizedView.settle('project-deployments.connect.reach:network:shop-net')).not.toBeNull();
      await notPreauthorizedView.screen.pressByTestIdAsync('project-deployments.connect.reach:network:shop-net');
      await waitForHomeGovernance(() => expect(notPreauthorizedView.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(false));
      await notPreauthorizedView.screen.pressByTestIdAsync('project-deployments.connect.review');
      expect(await notPreauthorizedView.settle('project-deployments.connect.reviewCard')).not.toBeNull();
      expect(notPreauthorizedView.screen.findByTestId('project-deployments.connect.review.elevationRequired')).not.toBeNull();
      expect(notPreauthorizedView.screen.getTextContent()).toMatch(/couldn’t provide it without a password/i);
    } finally { await notPreauthorizedView.dispose(); }

    // 3. Producer Machine has elevation available (preauthorized + passwordless sudo allowed) -> no elevation warning shown.
    const readyView = await renderDatabase({
      connectWorkflow: true,
      storedDefinition: true,
      connectPrivateNetwork: {
        adminAccess: { version: 1, mode: 'preauthorized' },
        adminObservation: { ...baseObservation, passwordlessSudoToRoot: 'allowed' },
        firewallTable: 'present',
      },
    });
    try {
      expect(await readyView.settle(`${page}.connect`)).not.toBeNull();
      await readyView.screen.pressByTestIdAsync(`${page}.connect`);
      expect(await readyView.settle('project-deployments.connect.destination:environment-web')).not.toBeNull();
      await readyView.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      expect(await readyView.settle('project-deployments.connect.reach:network:shop-net')).not.toBeNull();
      await readyView.screen.pressByTestIdAsync('project-deployments.connect.reach:network:shop-net');
      await waitForHomeGovernance(() => expect(readyView.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(false));
      await readyView.screen.pressByTestIdAsync('project-deployments.connect.review');
      expect(await readyView.settle('project-deployments.connect.reviewCard')).not.toBeNull();
      expect(readyView.screen.findByTestId('project-deployments.connect.review.elevationRequired')).toBeNull();
    } finally { await readyView.dispose(); }

    // 4. Connect needing no private firewall export (Happier network loopback export) -> no elevation warning even when mode === 'none'.
    const noFirewallView = await renderDatabase({
      connectWorkflow: true,
      storedDefinition: true,
      connectPrivateNetwork: {
        adminAccess: { version: 1, mode: 'none' },
        firewallTable: 'present',
      },
    });
    try {
      expect(await noFirewallView.settle(`${page}.connect`)).not.toBeNull();
      await noFirewallView.screen.pressByTestIdAsync(`${page}.connect`);
      expect(await noFirewallView.settle('project-deployments.connect.destination:environment-web')).not.toBeNull();
      await noFirewallView.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      await waitForHomeGovernance(() => expect(noFirewallView.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(false));
      await noFirewallView.screen.pressByTestIdAsync('project-deployments.connect.review');
      expect(await noFirewallView.settle('project-deployments.connect.reviewCard')).not.toBeNull();
      expect(noFirewallView.screen.findByTestId('project-deployments.connect.review.elevationRequired')).toBeNull();
    } finally { await noFirewallView.dispose(); }
  });

  it('leads Connect for an unlinked database to the same Environment’s Machine settings', async () => {
    const view = await renderDatabase({ storedDefinition: true, noRuntimeLink: true });
    try {
      expect(await view.settle(`${page}.connection.private`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      expect(await view.settle('project-deployments.connect.sharingUnavailable')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.review')).toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.connect.openSettings');
      expect(view.navigate).toHaveBeenCalledWith({ tab: 'settings', section: 'servers-build' });
      expect(view.screen.findByTestId('project-deployments.connect.sharingUnavailable')).toBeNull();
      expect(view.effects.some(effect => effect.actionId === 'workflow.run.start')).toBe(false);
    } finally { await view.dispose(); }
  });

  it('only previews a database redeploy when the chosen app has no runtime link', async () => {
    const consumerRead = createDeferred<void>();
    const view = await renderDatabase({ storedDefinition: true, connectConsumerUnlinked: true, deferConnectConsumer: consumerRead.promise });
    try {
      expect(await view.settle(`${page}.connect`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      expect(await view.settle('project-deployments.connect.destination:environment-web')).not.toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      expect(view.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(true);
      consumerRead.resolve();
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(false));
      await view.screen.pressByTestIdAsync('project-deployments.connect.review');
      expect(await view.settle('project-deployments.connect.reviewCard')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.review.deployData')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.review.deployConsumer')).toBeNull();
      expect(view.screen.getTextContent()).not.toContain('then the app');
    } finally { consumerRead.resolve(); await view.dispose(); }
  });

  it('excludes public exports from Connect choices so a public-only database is never offered as a Connect export (N1)', async () => {
    const view = await renderDatabase({ storedDefinition: true, publicExportOnly: true, connectWorkflow: true });
    try {
      expect(await view.settle(`${page}.history.empty`)).not.toBeNull();
      await view.settle(`${page}.connect`);
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      // Public export is excluded; Connect replaces the dead form with the canonical private-sharing unavailable state.
      expect(await view.settle('project-deployments.connect.sharingUnavailable')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.export:public-db')).toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.destination:environment-web')).toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.review')).toBeNull();
    } finally { await view.dispose(); }
  });

  it('copies both DB_USER (value) and DB_PASSWORD (secret ref) alongside DATABASE_URL when connecting (N2)', async () => {
    const view = await renderDatabase({ shared: true, sharedDirectExport: true, databaseCredentials: true, databaseRuntimeName: 'shop', connectWorkflow: true });
    try {
      expect(await view.settle(`${page}.history.empty`)).not.toBeNull();
      await view.settle(`${page}.connect`);
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      expect(await view.settle('project-deployments.connect.destination:environment-web')).not.toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(false));
      await view.screen.pressByTestIdAsync('project-deployments.connect.review');
      expect(await view.settle('project-deployments.connect.reviewCard')).not.toBeNull();
      // D4 + r3 N1 + r4 D3: Credentials row shows literal values as-is and names Saved Secrets explicitly with the product noun.
      await waitForHomeGovernance(() => {
        const credReviewText = view.screen.getTextContent();
        expect(credReviewText).not.toContain('happier:shared-secret:v1:');
        expect(credReviewText).toContain('DB_USER = happier');
        expect(credReviewText).toContain('DB_PASSWORD = Saved Secret “QA Connect PostgreSQL password”');
        expect(credReviewText).not.toContain('DB_PASSWORD = Saved secret “QA Connect PostgreSQL password”');
        expect(credReviewText).not.toContain('DB_PASSWORD = QA Connect PostgreSQL password');
        expect(credReviewText).toContain('DATABASE_URL, DIRECT_URL · shop-net · port 5432');
      });
      expect(view.requests().filter(request => request.serverId === view.clientServerId && request.method === 'GET'
        && request.path === '/v1/account/saved-secrets/resources')).toHaveLength(1);
      // r3 N2: Technical details shows only mechanism lines (service, export key, reference bindings) without repeating credentials.
      const beforeExpandText = view.screen.getTextContent();
      const dbUserBefore = beforeExpandText.split('DB_USER').length;
      const dbPasswordBefore = beforeExpandText.split('DB_PASSWORD').length;
      await view.screen.pressByTestIdAsync('project-deployments.connect.review.technical');
      const expandedText = view.screen.getTextContent();
      expect(expandedText).toContain('postgres:5432');
      expect(expandedText).toContain('database from ');
      expect(expandedText.split('DB_USER')).toHaveLength(dbUserBefore);
      expect(expandedText.split('DB_PASSWORD')).toHaveLength(dbPasswordBefore);
      await view.screen.pressByTestIdAsync('project-deployments.connect.confirm');
      await waitForHomeGovernance(() => expect(view.effects.some(effect => effect.actionId === 'workflow.run.start')).toBe(true));
      const start = view.effects.find(effect => effect.actionId === 'workflow.run.start');
      // The sheet's own review was the question, so the Machine is told the person already confirmed.
      expect(start?.confirmed).toBe(true);
      const started = start?.input as { inputs?: { connect?: { bindings?: { set?: unknown[] } } } };
      expect(started.inputs?.connect?.bindings?.set).toEqual(expect.arrayContaining([
        ...[['DATABASE_URL', 'database'], ['DIRECT_URL', 'database-direct']].map(([name, exportKey]) =>
          expect.objectContaining({ name, source: { kind: 'reference', environmentId: view.environmentId, export: exportKey, via: 'auto',
            login: { username: 'DB_USER', password: 'DB_PASSWORD', database: 'POSTGRES_DB' } } })),
        expect.objectContaining({ name: 'POSTGRES_DB', source: { kind: 'value', value: 'shop' } }),
        expect.objectContaining({ name: 'DB_USER', source: { kind: 'value', value: 'happier' } }),
        expect.objectContaining({ name: 'DB_PASSWORD', source: expect.objectContaining({ kind: 'secret' }) }),
      ]));
    } finally { await view.dispose(); }
  });

  it.each([
    { definition: 'stored', storedDefinition: true },
    { definition: 'repository', storedDefinition: false },
  ])('preserves exports already used by other services in a $definition definition', async ({ storedDefinition }) => {
    const view = await renderDatabase({ storedDefinition, otherServiceExports: true, connectWorkflow: true });
    try {
      await view.settle(`${page}.connect`);
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      await view.settle('project-deployments.connect.destination:environment-web');
      await view.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      await waitForHomeGovernance(() => expect(view.screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(false));
      await view.screen.pressByTestIdAsync('project-deployments.connect.review');
      await view.settle('project-deployments.connect.reviewCard');
      await view.screen.pressByTestIdAsync('project-deployments.connect.review.technical');
      const reviewed = view.screen.getTextContent();

      await view.screen.pressByTestIdAsync('project-deployments.connect.confirm');
      await waitForHomeGovernance(() => expect(view.effects.some(effect => effect.actionId === 'workflow.run.start')).toBe(true));
      const started = view.effects.find(effect => effect.actionId === 'workflow.run.start')?.input as {
        inputs: { connect: {
          dataUpdate: { patch: { ownServer: { serviceExports: Array<{ key: string; service: string }> } } };
          bindings: { set: Array<{ name: string; source: { export?: string } }> };
        } };
      };
      const { dataUpdate, bindings } = started.inputs.connect;
      const exports = dataUpdate.patch.ownServer.serviceExports;
      const databaseKey = bindings.set.find(binding => binding.name === 'DATABASE_URL')?.source.export;
      const serviceFor = (key: string | undefined) => exports.find(entry => entry.key === key)?.service;
      expect(serviceFor('postgres')).toBe('web');
      expect(serviceFor('postgres-2')).toBe('metrics');
      expect(serviceFor(databaseKey)).toBe('postgres');
      expect(databaseKey).toBe('postgres-3');
      expect(reviewed).toContain(databaseKey);
    } finally { await view.dispose(); }
  });

  it('names an existing destination variable and preserves it when connecting with another name', async () => {
    const view = await renderDatabase({
      storedDefinition: true, connectConsumerHasExistingVariable: true, connectWorkflow: true,
    });
    const reviewButton = 'project-deployments.connect.review';
    const setName = async (name: string) => {
      await act(async () => {
        changeTextTestInstance(view.screen.findHostByTestId('project-deployments.connect.variable')!, name);
      });
    };
    try {
      await view.settle(`${page}.connect`);
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      await view.settle('project-deployments.connect.destination:environment-web');
      await view.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      await setName('APP_DATABASE_URL');
      await waitForHomeGovernance(() => expect(view.screen.findByTestId(reviewButton)?.props.disabled).toBe(false));

      await setName('DATABASE_URL');
      await view.screen.pressByTestIdAsync(reviewButton);
      expect(view.screen.findByTestId('project-deployments.connect.reviewCard')).toBeNull();
      expect(view.screen.findByTestId(reviewButton)?.props.disabled).toBe(true);
      const { t } = await import('@/text');
      expect(view.screen.getTextContent()).toContain(`DATABASE_URL · ${t('projects.deployments.variableExists')}`);

      await setName('APP_DATABASE_URL');
      await view.screen.pressByTestIdAsync(reviewButton);
      expect(await view.settle('project-deployments.connect.reviewCard')).not.toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.connect.confirm');
      await waitForHomeGovernance(() => expect(view.effects.filter(effect => effect.actionId === 'workflow.run.start')).toHaveLength(1));
      const started = view.effects.find(effect => effect.actionId === 'workflow.run.start')?.input as {
        inputs: { connect: { bindings: { set: Array<{ name: string; phase: string }>; remove: unknown[] } } };
      };
      expect(started.inputs.connect.bindings.remove).toEqual([]);
      expect(started.inputs.connect.bindings.set).toEqual([
        expect.objectContaining({ name: 'APP_DATABASE_URL', phase: 'runtime' }),
      ]);
    } finally { await view.dispose(); }
  });

  it.each([
    { collision: 'DB_USER', shared: false, initialName: 'DB_USER', correctedName: 'DATABASE_URL' },
    { collision: 'DIRECT_URL', shared: true, initialName: 'DATABASE_URL', correctedName: 'APP_DATABASE_URL' },
  ])('stops at the variable field when $collision would be written twice', async ({
    collision, shared, initialName, correctedName,
  }) => {
    const view = await renderDatabase({ storedDefinition: true, shared, sharedDirectExport: shared,
      databaseCredentials: true, databaseUsernameVariable: collision, connectWorkflow: true });
    const nameField = 'project-deployments.connect.variable';
    const reviewButton = 'project-deployments.connect.review';
    const setName = async (name: string) => {
      await act(async () => { changeTextTestInstance(view.screen.findHostByTestId(nameField)!, name); });
    };
    try {
      await view.settle(`${page}.connect`);
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      await view.settle('project-deployments.connect.destination:environment-web');
      await view.screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
      await setName(correctedName);
      await waitForHomeGovernance(() => expect(view.screen.findByTestId(reviewButton)?.props.disabled).toBe(false));
      await setName(initialName);
      await view.screen.pressByTestIdAsync(reviewButton);
      expect(view.screen.findByTestId('project-deployments.connect.reviewCard')).toBeNull();
      expect(view.screen.findByTestId(reviewButton)?.props.disabled).toBe(true);
      const { t } = await import('@/text');
      expect(view.screen.getTextContent()).toContain(`${collision} · ${t('projects.deployments.variableExists')}`);
      expect(view.effects.filter(effect => effect.actionId === 'workflow.run.start')).toHaveLength(0);

      await setName(correctedName);
      await view.screen.pressByTestIdAsync(reviewButton);
      expect(await view.settle('project-deployments.connect.reviewCard')).not.toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.connect.confirm');
      await waitForHomeGovernance(() => expect(view.effects.some(effect => effect.actionId === 'workflow.run.start')).toBe(true));
      const started = view.effects.find(effect => effect.actionId === 'workflow.run.start')?.input as {
        inputs: { connect: { bindings: { set: Array<{ name: string; source: { kind: string } }> } } };
      };
      expect(started.inputs.connect.bindings.set.filter(binding => binding.name === collision)).toEqual([
        expect.objectContaining({ source: { kind: 'value', value: 'happier' } }),
      ]);
      expect(started.inputs.connect.bindings.set).toContainEqual(
        expect.objectContaining({ name: correctedName, source: expect.objectContaining({ kind: 'reference' }) }),
      );
    } finally { await view.dispose(); }
  });

  it('refuses Connect when DB_PASSWORD is a plain value with no dead form and leads to Variables (D2, N2)', async () => {
    const view = await renderDatabase({ shared: true, plainPasswordCredential: true, connectWorkflow: true });
    try {
      expect(await view.settle(`${page}.history.empty`)).not.toBeNull();
      await view.settle(`${page}.connect`);
      await view.screen.pressByTestIdAsync(`${page}.connect`);
      // D2: block refusal replaces the dead form (no chooser, no variable input, no disabled Review button).
      expect(await view.settle('project-deployments.connect.passwordMustBeSecret')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.destination:environment-web')).toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.variable')).toBeNull();
      expect(view.screen.findByTestId('project-deployments.connect.review')).toBeNull();
      const sheetText = view.screen.getTextContent();
      expect(sheetText).toContain('DB_PASSWORD isn’t a Saved Secret yet');
      expect(sheetText).not.toContain('plain-clear-password-never-copy');
      // One primary action leads directly to the database's Variables tab.
      expect(view.screen.findByTestId('project-deployments.connect.openVariables')).not.toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.connect.openVariables');
      expect(view.navigate).toHaveBeenCalledWith({ tab: 'variables', section: null });
      expect(view.screen.findByTestId('project-deployments.connect.reviewCard')).toBeNull();
      expect(view.effects.some(effect => effect.actionId === 'workflow.run.start')).toBe(false);
    } finally { await view.dispose(); }
  });

  it('publishes the choose step again and drops the stale Back button on return from review', async () => {
    await homes.reset();
    const serverId = await homes.addHome({
      name: 'Connect back',
      serverUrl: 'https://connect-back.test',
      serverIdentityId: `srv_connect_back_${++homeCount}`,
      accountId: 'account-owner',
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const { DeploymentDatabaseConnectSheet } = await import('./DeploymentDatabaseConnectSheet');
    const { ModalChromeHost } = await import('@/dev/testkit/harness/modalChromeHost');
    const base = createDeploymentEnvironmentDetailV1();
    const source = createDeploymentEnvironmentDetailV1({
      environment: { ...base.environment, serverId, controllerMachineId: `machine-${homeCount}` },
      content: {
        ...base.content,
        ownServer: {
          rollout: 'recreate',
          autoRestorePreviousRelease: true,
          serviceExports: [{ key: 'database', service: 'postgres', containerPort: 5432, scheme: 'postgres', exposure: 'privateNetwork', privateNetwork: 'shop-net' }],
        },
        template: {
          templateRef: { sourceId: 'apps', itemId: 'postgres', version: '17', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
          definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` },
          services: ['postgres'],
          data: [{ engine: 'postgres', version: '17', service: 'postgres', port: 5432 }],
        },
      },
    });
    const sourceReadDetail: DeploymentEnvironmentReadDetailV1 = { ...source,
      runtimeTargetLink: null, builtInUrls: null, memberVersions: {}, secretRevisions: [] };
    const data = source.content.template!.data![0]!;
    await answerConnectDestination(account, serverId, {
      environment: createDeploymentEnvironmentHeaderV1({
        id: 'environment-web', revision: 4, serverId: account.serverIdentityId ?? serverId,
        projectSourceId: source.environment.projectSourceId, runtimeTargetLinkId: undefined,
      }),
      content: { ...source.content, name: 'Shop web' },
      targetLinks: [],
    });
    // The host merges what the sheet publishes the way CustomModal does, so the last chrome is what the person sees.
    let shown: Parameters<NonNullable<NonNullable<React.ComponentProps<typeof ModalChromeHost>['onChrome']>>>[0] = null;
    const backOf = () => (shown?.kind === 'card' ? shown.back : undefined);
    const screenKeyOf = () => (shown?.kind === 'card' ? shown.screenKey : undefined);
    const screen = await renderScreen(
      <ModalChromeHost onChrome={(chrome) => { shown = chrome; }}>
        {(setChrome) => (
          <DeploymentDatabaseConnectSheet
            source={sourceReadDetail}
            data={data}
            lifetime={account.accountLifetime}
            onOpenMachineSettings={() => {}}
            onClose={() => {}}
            setChrome={setChrome}
          />
        )}
      </ModalChromeHost>,
    );
    await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.connect.destination:environment-web')).not.toBeNull());
    expect(backOf()).toBeUndefined();
    expect(screenKeyOf()).toBe('choose');
    await screen.pressByTestIdAsync('project-deployments.connect.destination:environment-web');
    await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.connect.review')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('project-deployments.connect.review');
    await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.connect.reviewCard')).not.toBeNull());
    expect(backOf()?.testID).toBe('project-deployments.connect.back');
    expect(screenKeyOf()).toBe('review');
    await act(async () => { backOf()!.onPress(); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.connect.reviewCard')).toBeNull());
    expect(backOf()).toBeUndefined();
    expect(screenKeyOf()).toBe('choose');
  });

  it('says so when the database is no longer in the Environment and leads back to Overview', async () => {
    const view = await renderDatabase({ database: 'gone' });
    try {
      expect(await view.settle(`${page}.gone`)).not.toBeNull();
      expect(view.effects).toEqual([]);
    } finally {
      await view.dispose();
    }
  });

  it('waits for shared native database discovery before deciding whether the database exists', async () => {
    let releaseDiscovery!: () => void;
    const deferWorkbenchDiscovery = new Promise<void>(resolve => { releaseDiscovery = resolve; });
    const view = await renderDatabase({
      readDatabaseAutomations: true, redactedEnvironment: true, deferWorkbenchDiscovery,
    });
    try {
      await waitForHomeGovernance(() => {
        expect(view.effects.some(effect => effect.actionId === 'action.invoke')).toBe(true);
      });
      expect(view.screen.findByTestId(`${page}.state`)).not.toBeNull();
      expect(view.screen.findByTestId(`${page}.gone`)).toBeNull();
      releaseDiscovery();
      expect(await view.settle(`${page}.header`)).not.toBeNull();
    } finally {
      releaseDiscovery();
      await view.dispose();
    }
  });

  it('uses the Environment unavailable state when shared native database discovery fails', async () => {
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const view = await renderDatabase({
      readDatabaseAutomations: true, redactedEnvironment: true, workbenchDiscoveryRefused: true,
    });
    try {
      await waitForHomeGovernance(() => {
        expect(view.screen.findAllByType(SurfaceStateCard).some(card =>
          card.props.kind === 'error' && card.props.diagnosticCode === 'plugin_service_unavailable')).toBe(true);
      });
      expect(view.screen.findByTestId(`${page}.state`)).not.toBeNull();
      expect(view.screen.findByTestId(`${page}.gone`)).toBeNull();
    } finally {
      await view.dispose();
    }
  });

  it('shows gone after shared native discovery confirms the database is absent', async () => {
    const view = await renderDatabase({
      readDatabaseAutomations: true, redactedEnvironment: true, noWorkbenchTarget: true,
    });
    try {
      expect(await view.settle(`${page}.gone`)).not.toBeNull();
    } finally {
      await view.dispose();
    }
  });

  it('reopens a shared database after the serving receipt Artifact changes while the page is open', async () => {
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1 } = await import('@happier-dev/protocol/artifacts/deploymentArtifactKindsV1');
    let readable = false;
    const view = await renderDatabase({
      readDatabaseAutomations: true, redactedEnvironment: true,
      workbenchDiscoveryRefused: () => readable ? null : 'deployment_content_unavailable',
    });
    try {
      await waitForHomeGovernance(() => {
        expect(view.screen.findAllByType(SurfaceStateCard).some(card =>
          card.props.kind === 'error' && card.props.diagnosticCode === 'deployment_content_unavailable')).toBe(true);
      });
      readable = true;
      await act(async () => publishHomeAccountChange(view.clientServerId, ['receipt-artifact'], {
        changeKinds: ['artifact'], artifactKinds: [DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1], feedPageConsumed: true,
      }));
      expect(await view.settle(`${page}.header`)).not.toBeNull();
    } finally {
      await view.dispose();
    }
  });

  type DeployDatabase = NonNullable<React.ComponentProps<typeof DeploymentDatabasePage>['deploy']>;

  function firstDatabaseDeployReceipt(environmentId: string, deploymentId: string) {
    return DeploymentActionOutputSchemasV1['deployments.deploy'].parse({
      ok: true, environmentId, revision: 2, deploymentId, deploymentRevision: 1, state: 'succeeded',
    });
  }

  it('shows a Deploy remedy instead of gone when a declared PostgreSQL database has never been deployed', async () => {
    const deploy = vi.fn<DeployDatabase>(async ({ environmentId }) =>
      firstDatabaseDeployReceipt(environmentId, 'deployment-first'));
    const onOpenReceipt = vi.fn();
    const view = await renderDatabase({
      readDatabaseAutomations: true,
      neverDeployed: true,
      storedDefinition: true,
      deploy,
      onOpenReceipt,
    });
    try {
      expect(await view.settle(`${page}.notDeployed`)).not.toBeNull();
      expect(view.screen.findByTestId(`${page}.gone`)).toBeNull();
      expect(view.screen.findByTestId(`${page}.header`)).not.toBeNull();
      expect(view.screen.findByTestId(`${page}.deploy`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${page}.deploy`);
      expect(deploy).toHaveBeenCalledWith({
        environmentId: view.environmentId,
        targetLinkId: 'target-link',
      });
      expect(onOpenReceipt).toHaveBeenCalledWith('deployment-first');
    } finally {
      await view.dispose();
    }
  });

  it('withholds the first database Deploy when its repository checkout cannot be prepared', async () => {
    const deploy = vi.fn<DeployDatabase>(async ({ environmentId }) =>
      firstDatabaseDeployReceipt(environmentId, 'deployment-first'));
    const view = await renderDatabase({ readDatabaseAutomations: true, neverDeployed: true, deploy });
    try {
      expect(await view.settle(`${page}.deploy`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${page}.deploy`);
      expect(deploy).not.toHaveBeenCalled();
    } finally { await view.dispose(); }
  });

  it('reviews a fresh database checkout and deploys once after acceptance', async () => {
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
    const effects: string[] = [];
    const deploy = vi.fn<DeployDatabase>(async ({ environmentId }) => {
      effects.push('deploy');
      return firstDatabaseDeployReceipt(environmentId, 'first');
    });
    const view = await renderDatabase({ readDatabaseAutomations: true, neverDeployed: true, deploy,
      observeFirstCheckout: () => { effects.push('open'); } });
    const approve = 'actions.confirmation-review.decision-approve';
    const reject = 'actions.confirmation-review.decision-reject';
    try {
      expect(await view.settle(`${page}.deploy`)).not.toBeNull();
      act(() => { view.screen.pressByTestId(`${page}.deploy`); });
      expect(await view.settle(reject), JSON.stringify({ text: view.screen.getTextContent(),
        requests: view.requests().map(request => request.path).filter(path => /project|actions/.test(path)), effects })).not.toBeNull();
      await view.screen.pressByTestIdAsync(reject);
      await waitForHomeGovernance(() => expect(view.screen.findByTestId(reject)).toBeNull());
      expect(effects).toEqual([]);

      act(() => { view.screen.pressByTestId(`${page}.deploy`); });
      expect(await view.settle(approve)).not.toBeNull();
      expect(effects).toEqual([]);
      await view.screen.pressByTestIdAsync(approve);
      await waitForHomeGovernance(() => expect(effects).toEqual(['open', 'deploy']));
      expect(deploy).toHaveBeenCalledOnce();
    } finally { await view.dispose(); }
  });

  it('offers an authored upload destination without guessing the database from its backup source id', async () => {
    const restore = vi.fn();
    const view = await renderDatabase({ retainedBackup: false, restore });
    try {
      expect(await view.settle(`${page}.restore`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${page}.restore`);
      const database = await view.settle('project-deployments.restore.uploadDatabase');
      expect(database).not.toBeNull();
      expect(database?.props.value).toBe('');
      expect(view.screen.findByTestId('project-deployments.restore.upload')).not.toBeNull();
      expect(restore).not.toHaveBeenCalled();
    } finally { await view.dispose(); }
  });

  it('restores the kept backup from the page and shows each step the running restore pushes', async () => {
    let safetyCopyKept = false;
    let releaseConfirm!: () => void;
    const confirmGate = new Promise<void>((resolve) => {
      releaseConfirm = resolve;
    });
    const restore = vi.fn(
      async (
        input: Record<string, unknown>,
        operation?: { actionRequestId: string },
      ) => {
        if (input.mode === 'prepare') {
          return DeploymentActionOutputSchemasV1[
            'deployments.backups.restore'
          ].parse({
            kind: 'prepared',
            operationId: 'prepare-1',
            evidence: {
              input: {},
              native: {
                prepared: {
                  kind: 'prepared',
                  operationId: 'prepare-1',
                  source: manifest(
                    String(input.environmentId),
                    snapshotId,
                    '2026-11-01T12:00:00Z',
                  ),
                  sourceFormat: 'postgresCustom',
                  destination: {
                    service: 'postgres',
                    adapter: 'postgres-v1',
                    database: 'shop',
                    environmentId: input.environmentId,
                    revision: 1,
                    stagingDatabase: 'shop_staging',
                    recoveryDatabase: 'shop_recovery',
                    databaseExists: true,
                    hasMeaningfulData: false,
                    writerServices: ['app'],
                  },
                  repository: { repository: 's3:https://backup.test/bucket' },
                },
                configuration: {
                  configRevision: 1,
                  destinationRef: {
                    pluginId: 'happier.backup.destinations',
                    localId: 'open',
                  },
                  occurrenceId: 'nightly',
                  config: {},
                  credentialBindings: [],
                  sources: [
                    {
                      kind: 'dump',
                      sourceId: 'database',
                      service: 'postgres',
                      consistency: 'logical',
                    },
                  ],
                  ownership: {
                    environmentId: input.environmentId,
                    prefix: 'shop/',
                  },
                  retention: { kind: 'keepEverything' },
                },
              },
            },
          });
        }
        // The daemon retains the restore intent identity, independently of this press's transport UUID.
        const { ActionOperationSnapshotV1Schema } =
          await import('@happier-dev/protocol/actions/operations/v1');
        actionOperationStore.mergeSnapshots({
          serverId: 'home',
          snapshots: [
            ActionOperationSnapshotV1Schema.parse({
              version: 1,
              operationId: 'restore-op',
              revision: 2,
              actionId: 'deployments.backups.restore',
              state: 'running',
              scope: { accountId: 'account-owner', machineId: 'machine-a' },
              title: 'Restore',
              requestId: readDeploymentActionOperationRequestIdV1('deployments.backups.restore', { ...input, serverId: 'home' }),
              createdAt: 1,
              startedAt: 2,
              progress: { kind: 'phase', phase: 'restore.stop.running', label: 'Stop writers' },
              cancellation: 'unsupported',
            }),
          ],
        });
        await confirmGate;
        safetyCopyKept = true;
        return DeploymentActionOutputSchemasV1[
          'deployments.backups.restore'
        ].parse({
          kind: 'restored',
          verified: true,
          nextAction: 'none',
          evidence: {},
          steps: [
            { id: 'safety', status: 'completed' },
            { id: 'stop', status: 'completed' },
            { id: 'restore', status: 'completed' },
            { id: 'start', status: 'completed' },
            { id: 'health', status: 'completed' },
          ],
        });
      },
    );
    const view = await renderDatabase({
      retainedBackup: true,
      restore: restore as never,
      answers: { restoreSafetyCopy: () => safetyCopyKept },
    });
    try {
      // Opening reads the backup history; let it settle so no native read outlives this case.
      expect(await view.settle(`${page}.history.empty`)).not.toBeNull();
      expect(await view.settle(`${page}.restore`)).not.toBeNull();
      await waitForHomeGovernance(() => {
        const strip = view.screen.findAllByProps({ testID: `${page}.facts.strip` })[0];
        expect(strip?.props.facts).toEqual(expect.arrayContaining([
          expect.objectContaining({ key: 'restorePoints', value: '2' }),
        ]));
      });
      await view.screen.pressByTestIdAsync(`${page}.restore`);
      // The sheet lists the inventory: the kept pre-migration capture and a scheduled run's snapshot.
      expect(await view.settle(`project-deployments.restore.choice.${snapshotId}`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${'f'.repeat(64)}`);
      expect(
        await view.settle('project-deployments.restore.check'),
      ).not.toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      expect(
        await view.settle('project-deployments.restore.confirm'),
      ).not.toBeNull();
      await act(async () => { view.screen.pressByTestId('project-deployments.restore.confirm'); });
      expect(
        await view.settle('project-deployments.restore.step.stop'),
      ).not.toBeNull();
      await act(async () => { releaseConfirm(); });
      expect(
        await view.settle('project-deployments.restore.result.restored'),
      ).not.toBeNull();
      expect(
        view.screen.findByTestId('project-deployments.restore.step.health'),
      ).not.toBeNull();
      expect(restore.mock.calls.map(([input]) => input.mode)).toEqual([
        'prepare',
        'confirm',
      ]);
      await waitForHomeGovernance(() => {
        const strip = view.screen.findAllByProps({ testID: `${page}.facts.strip` })[0];
        expect(strip?.props.facts).toEqual(expect.arrayContaining([
          expect.objectContaining({ key: 'restorePoints', value: '3' }),
        ]));
      });
      await view.screen.pressByTestIdAsync('project-deployments.restore.done');
      await view.screen.pressByTestIdAsync(`${page}.restore`);
      expect(await view.settle(`project-deployments.restore.choice.${'9'.repeat(64)}`)).not.toBeNull();
      // A scheduled snapshot names its exact run on both steps; the same restore Action an agent calls.
      for (const [input] of restore.mock.calls) {
        expect(DeploymentActionInputSchemasV1['deployments.backups.restore'].parse({ ...input, serverId: 'home' })).toMatchObject({
          deploymentId: 'deployment-a',
          source: { kind: 'repository', snapshotId: 'f'.repeat(64), backupOperationId: 'nightly' },
        });
      }
    } finally {
      try { await act(async () => { releaseConfirm(); }); } finally { await view.dispose(); }
    }
  });
});

// P45 one database presentation: identity and the native console come from protected link facts.
it.each([true, false])('opens a header-only managed database through the Artifact owner and shows only a produced console (console=%s)', async (hasConsole) => {
  const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
  const { Item } = await import('@/components/ui/lists/Item');
  const { PageHeader } = await import('@/components/ui/layout/PageHeader');
  const serverId = await homes.addHome({ name: 'Managed identity', serverUrl: 'https://managed-identity.test', serverIdentityId: 'srv_managed_identity', accountId: 'owner', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
  const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'managed-identity', role: 'data', targetKind: 'example-provider', machines: [], members: [], source: { kind: 'plugin', contribution: { pluginId: 'com.example.database', localId: 'database' } } });
  const detail = createDeploymentEnvironmentDetailV1({ environment: (({ runtimeTargetLinkId: _runtime, ...header }) => header)(createDeploymentEnvironmentHeaderV1({ serverId })),
    targetLinks: [{ targetLink, content: { data: { engine: 'postgres', version: '17',
      ...(hasConsole ? { providerConsole: { url: 'https://console.example.test/project', label: 'Provider console' } } : {}) } } }] });
  await account.createArtifactDocument({ artifactId: detail.environment.contentArtifactId,
    header: { kind: 'deployment-environment.v1', title: detail.content.name }, body: JSON.stringify(detail.content) });
  await account.createArtifactDocument({ artifactId: targetLink.contentArtifactId,
    header: { kind: 'deployment-target-link.v1', title: 'Customer database' }, body: JSON.stringify(detail.targetLinks[0]!.content) });
  homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: { ok: true,
    environment: detail.environment, targetLinks: [targetLink] } });
  const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'owner', projectSourceId: detail.environment.projectSourceId },
    transport: createDeploymentReadTransport(account.accountLifetime) });
  const screen = await renderScreen(<DeploymentDatabasePage controller={controller} environmentId={detail.environment.id} database={targetLink.id}
    demand={shown} phone={false} lifetime={account.accountLifetime} review={noReview} restore={null} setBindings={null} onBack={() => {}} onNavigate={() => {}} />);
  try {
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(screen.findAllByType(PageHeader).some(header => header.props.title === 'PostgreSQL 17')).toBe(true); });
    const console = screen.findAllByType(Item).find(row => row.props.testID === page + '.providerConsole');
    expect(Boolean(console)).toBe(hasConsole);
    if (console) {
      const open = vi.fn();
      vi.stubGlobal('open', open);
      try {
        await homes.setActionPolicy(serverId, 'links.openExternal', 'ui', 'off');
        await act(async () => { await console.props.onPress(); });
        expect(open).not.toHaveBeenCalled();
        await homes.setActionPolicy(serverId, 'links.openExternal', 'ui', 'allowed');
        await act(async () => { await console.props.onPress(); });
        expect(open.mock.calls.map(call => call[0])).toEqual(['https://console.example.test/project']);
      } finally { vi.unstubAllGlobals(); }
    }
  } finally { await screen.unmount(); controller.retire(); account.dispose(); }
});

it('subscribes to deployment target declarations once for a managed database page', async () => {
  const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
  const { PageHeader } = await import('@/components/ui/layout/PageHeader');
  const pluginAvailability = await import('@/sync/domains/plugins/availability/projection');
  const serverId = await homes.addHome({ name: 'Single declarations sub', serverUrl: 'https://single-decl-sub.test',
    serverIdentityId: 'srv_single_decl_sub', accountId: 'owner', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
  const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'managed-single-sub', role: 'data', targetKind: 'example-provider',
    machines: [], members: [], source: { kind: 'plugin', contribution: { pluginId: 'com.example.database', localId: 'database' } } });
  const detail = createDeploymentEnvironmentDetailV1({
    environment: (({ runtimeTargetLinkId: _runtime, ...header }) => header)(createDeploymentEnvironmentHeaderV1({ serverId })),
    targetLinks: [{ targetLink, content: { data: { engine: 'postgres', version: '17' } } }],
  });
  await account.createArtifactDocument({ artifactId: detail.environment.contentArtifactId,
    header: { kind: 'deployment-environment.v1', title: detail.content.name }, body: JSON.stringify(detail.content) });
  await account.createArtifactDocument({ artifactId: targetLink.contentArtifactId,
    header: { kind: 'deployment-target-link.v1', title: 'Customer database' }, body: JSON.stringify(detail.targetLinks[0]!.content) });
  homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, {
    body: { ok: true, environment: detail.environment, targetLinks: [targetLink] },
  });
  const originalReadAvailability = pluginAvailability.readPluginAccountAvailability;
  const deploymentTargetCalls: unknown[] = [];
  const readAvailabilitySpy = vi.spyOn(pluginAvailability, 'readPluginAccountAvailability').mockImplementation(scope => {
    const reader = originalReadAvailability(scope);
    return {
      ...reader,
      ensureCurrentAccountExecutionDeclarations: opts => {
        if (opts?.family === 'deploymentTargets') deploymentTargetCalls.push(opts);
        return reader.ensureCurrentAccountExecutionDeclarations(opts);
      },
    };
  });
  const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'owner', projectSourceId: detail.environment.projectSourceId },
    transport: createDeploymentReadTransport(account.accountLifetime) });
  const screen = await renderScreen(<DeploymentDatabasePage controller={controller} environmentId={detail.environment.id} database={targetLink.id}
    demand={shown} phone={false} lifetime={account.accountLifetime} review={noReview} restore={null} setBindings={null} onBack={() => {}} onNavigate={() => {}} />);
  try {
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(screen.findAllByType(PageHeader).some(header => header.props.title === 'PostgreSQL 17')).toBe(true); });
    expect(deploymentTargetCalls).toHaveLength(1);
  } finally { readAvailabilitySpy.mockRestore(); await screen.unmount(); controller.retire(); account.dispose(); }
});

it.each([
  { engine: 'postgres', title: 'PostgreSQL 17', backup: 'setup' },
  { engine: 'postgres', title: 'PostgreSQL 17', backup: 'configured' },
  { engine: 'postgres', title: 'PostgreSQL 17', backup: 'elsewhere' },
  { engine: 'postgres', title: 'PostgreSQL 17', backup: 'unlinked' },
  { engine: 'postgres', title: 'PostgreSQL 17', backup: 'writer-mismatch' },
  { engine: 'postgres', title: 'PostgreSQL 17', backup: 'writer-missing' },
  { engine: 'postgres', title: 'PostgreSQL 17', backup: 'target-mismatch' },
  { engine: 'mysql', title: 'MySQL 8', backup: 'provider' },
  { engine: 'redis', title: 'Redis 7', backup: 'provider' },
])('shows the backup options for a linked database (engine=$engine, backup=$backup)', async ({ engine, title, backup }) => {
  const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
  const { PageHeader } = await import('@/components/ui/layout/PageHeader');
  const configured = backup === 'configured' || backup === 'writer-mismatch' || backup === 'writer-missing' || backup === 'target-mismatch';
  const openRecovery = vi.fn();
  const refused = 'project-deployments.outcome.refused.other';
  const serverIdentityId = `srv_managed_backup_${engine}_${backup}`;
  const serverId = await homes.addHome({ name: `Managed backup ${engine}`, serverUrl: `https://managed-backup-${engine}-${backup}.test`,
    serverIdentityId, accountId: 'owner', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
  const controllerMachineId = `controller-${engine}`;
  const installationId = `installation-${engine}`;
  const header = createDeploymentEnvironmentHeaderV1({ serverId, controllerMachineId,
    ...(configured ? { runtimeTargetLinkId: 'unrelated-runtime' } : {}) });
  const targetLink = createDeploymentTargetLinkHeaderV1({ id: `managed-${engine}`, environmentId: header.id, role: 'data', targetKind: 'example-provider',
    machines: [], members: [], source: { kind: 'plugin', contribution: { pluginId: 'com.example.database', localId: 'database' } } });
  const runtimeLink = createDeploymentTargetLinkHeaderV1({ id: 'unrelated-runtime', environmentId: header.id,
    contentArtifactId: 'unrelated-runtime-artifact', activeDeploymentId: 'app-deployment' });
  // The database the saved backups copied, before it was unlinked and another one took its place.
  const unlinked = createDeploymentTargetLinkHeaderV1({ id: 'unlinked-postgres', environmentId: header.id, role: 'data', targetKind: 'example-provider',
    contentArtifactId: 'artifact-unlinked-postgres', machines: [], members: [], state: 'detached', detachedAtMs: 1, source: targetLink.source });
  const baseDetail = createDeploymentEnvironmentDetailV1({
    environment: configured ? header : (({ runtimeTargetLinkId: _runtime, ...environment }) => environment)(header),
    targetLinks: [{ targetLink, content: { data: { engine, version: engine === 'postgres' ? '17' : engine === 'mysql' ? '8' : '7' } } },
      ...(backup === 'unlinked' ? [{ targetLink: unlinked, content: {} }] : []),
      ...(configured ? [{ targetLink: runtimeLink, content: {} }] : [])],
  });
  const detail = {
    ...baseDetail,
    content: {
      ...baseDetail.content,
      ...(backup === 'setup' ? {} : { backup: {
        configRevision: 1,
        destinationRef: { pluginId: 'happier.backup.destinations', localId: 's3' },
        occurrenceId: 'occ-1',
        config: { bucket: 'test-backups' },
        credentialBindings: [],
        sources: [backup === 'unlinked' ? { kind: 'dump' as const, sourceId: `dump:${unlinked.id}`, service: unlinked.id,
          consistency: 'logical' as const, managedTargetLinkId: unlinked.id }
          : { kind: 'dump' as const, sourceId: `dump:${targetLink.id}`, service: targetLink.id, consistency: 'logical' as const,
          ...(configured ? { managedTargetLinkId: targetLink.id } : {}) }],
        ownership: { environmentId: baseDetail.environment.id, prefix: `env/${baseDetail.environment.id}` },
        retention: { kind: 'keep' as const, daily: 7 },
      } }),
    },
  };
  await account.createArtifactDocument({ artifactId: detail.environment.contentArtifactId,
    header: { kind: 'deployment-environment.v1', title: detail.content.name }, body: JSON.stringify(detail.content) });
  await account.createArtifactDocument({ artifactId: targetLink.contentArtifactId,
    header: { kind: 'deployment-target-link.v1', title: 'Managed DB' }, body: JSON.stringify(detail.targetLinks[0]!.content) });
  homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, {
    body: { ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(row => row.targetLink) },
  });
  const run = vi.fn();
  // Without a saved login the refusal names that itself; a login for another database is a target mismatch.
  const refusal = backup === 'writer-missing' ? 'write_connection_setup_required' : 'target_mismatch';
  if (configured) {
    await account.createArtifactDocument({ artifactId: runtimeLink.contentArtifactId,
      header: { kind: 'deployment-target-link.v1', title: 'Unrelated app' }, body: '{}' });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
      id: controllerMachineId, installationId, activeAt: Date.now(),
    })]);
    await answerExternalActionAccountForHome(homes, serverId, {
      machineId: controllerMachineId, installationId, actionId: 'deployments.backups.run', tokenEpoch: 0,
      failure: () => backup === 'configured' ? null : {
        errorCode: refusal, error: refusal,
        details: { step: 'native', code: refusal },
        failureCause: { phase: 'deployment.backup.native', errorClass: 'Error',
          errorCode: backup === 'target-mismatch' ? 'target_mismatch' : 'write_connection_setup_required', httpStatus: null },
      },
      execute: operand => {
        run(DeploymentBackupActionInputSchemasV1['deployments.backups.run'].parse(operand));
        return { kind: 'verified', operationId: 'manual-backup',
          manifests: [manifest(header.id, 'e'.repeat(64), '2026-11-07T10:00:00Z')] };
      },
    });
  }
  const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'owner', projectSourceId: detail.environment.projectSourceId },
    transport: createDeploymentReadTransport(account.accountLifetime) });
  const screen = await renderScreen(<ModalProvider><DeploymentDatabasePage controller={controller} environmentId={detail.environment.id} database={targetLink.id}
    demand={shown} phone={false} lifetime={account.accountLifetime} review={{ ...noReview, openRecovery }} restore={async () => ({ kind: 'prepared', operationId: 'p', evidence: {} })}
    setBindings={null} onBack={() => {}} onNavigate={() => {}} /></ModalProvider>);
  try {
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(screen.findAllByType(PageHeader).some(header => header.props.title === title)).toBe(true); });
    // Backups that only name an unlinked database copy nothing any more: Settings can point them at this one.
    expect(Boolean(screen.findByTestId(`${page}.backups.setUp`))).toBe(backup === 'setup' || backup === 'unlinked');
    expect(Boolean(screen.findByTestId(`${page}.backups.providerManaged`))).toBe(backup === 'provider');
    // Settings can't add this database to backups that already copy something else, so nothing leads there.
    expect(Boolean(screen.findByTestId(`${page}.backups.elsewhere`))).toBe(backup === 'elsewhere');
    if (configured) {
      await screen.pressByTestIdAsync(`${page}.run`);
      await waitForHomeGovernance(async () => {
        expect(run).toHaveBeenCalledExactlyOnceWith({ serverId: serverIdentityId, environmentId: header.id,
          expectedRevision: header.revision, configRevision: 1, machineId: controllerMachineId, installationId, targetLinkId: targetLink.id });
      });
    }
    if (backup === 'writer-mismatch' || backup === 'writer-missing' || backup === 'target-mismatch') {
      await waitForHomeGovernance(() => expect(screen.findByTestId(`${refused}.details`)).not.toBeNull());
      await screen.pressByTestIdAsync(`${refused}.details`);
      expect(screen.getTextContent()).toContain(refusal);
      expect(screen.findByTestId(`${page}.result`)).toBeNull();
      // The modal test boundary mounts content without the platform sheet frame.
      const picker = 'saved-secret-picker';
      expect(screen.findByTestId(picker)).toBeNull();
      await screen.pressByTestIdAsync(`${refused}.action`);
      if (backup !== 'target-mismatch') {
        expect(openRecovery).not.toHaveBeenCalled();
        await waitForHomeGovernance(() => expect(screen.findByTestId(picker)).not.toBeNull());
        expect(run).toHaveBeenCalledTimes(1);
      } else {
        expect(openRecovery).toHaveBeenCalledWith('settings', undefined);
        expect(screen.findByTestId(picker)).toBeNull();
      }
    }
  } finally { await screen.unmount(); controller.retire(); account.dispose(); }
});

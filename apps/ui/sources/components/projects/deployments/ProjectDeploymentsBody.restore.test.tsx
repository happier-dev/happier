// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { DeploymentBackupConfigurationV1Schema, DeploymentOwnServerContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import {
  DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_BACKUP_INVENTORY_ACTION_ID_V1, DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DaemonContributionRegistryProjectionDescribeResponseSchema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
const daemon = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(request => daemon.read(request)));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { ProjectDeploymentsBody } = await import('./ProjectDeploymentsBody');
const { ValueFieldSelect } = await import('@/components/ui/forms/ValueFieldSelect');
const { AccountNoticeInvestigationBoundary } = await import('@/hooks/inbox/AccountNoticeInvestigationProvider');
const { Modal, ModalProvider } = await import('@/modal');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { storage } = await import('@/sync/domains/state/storageStore');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');

afterEach(async () => {
  standardCleanup();
  Modal.hideAll();
  router.resetParams();
  daemon.read.mockReset();
  await homes.reset();
});

const restore = 'project-deployments.restore';
const backups = 'project-deployments.environment.settings.backups';
const older = { snapshotId: '1'.repeat(64), time: '2026-11-02T12:00:00Z', operationId: 'older-backup' };
const newer = { snapshotId: '2'.repeat(64), time: '2026-11-03T12:00:00Z', operationId: 'newer-backup' };
const safety = { snapshotId: '3'.repeat(64), time: '2026-11-04T12:00:00Z', operationId: 'safety-backup' };
const pluginId = 'example.backup-destinations';
const original = { pluginId, localId: 'original' };
const replacement = { pluginId, localId: 'replacement' };
const replacementId = `${pluginId}/${replacement.localId}`;
const restoreInput = DeploymentActionInputSchemasV1[DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1];
const configureInput = DeploymentActionInputSchemasV1[DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1];

async function arrangeRestore() {
  const homeId = `srv_${'a'.repeat(32)}`;
  const serverId = await homes.addHome({
    name: 'Restore', serverUrl: 'https://restore-route.test', serverIdentityId: homeId,
    accountId: 'account-owner', currentAccount: true,
  });
  const account = await captureLazyActionAccountContext(serverId);
  const environment = createDeploymentEnvironmentHeaderV1({ serverId: homeId, revision: 7 });
  const environmentId = environment.id;
  const detail = createDeploymentEnvironmentDetailV1({ environment });
  const baseReceipt = createDeploymentReceiptDetailV1();
  const { deployment } = baseReceipt;
  const targetLink = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: deployment.id });
  const machine = targetLink.members[0]!;
  const endpoint = { machineId: machine.machineId, installationId: machine.installationId, tokenEpoch: 0 };
  const sources = [
    { kind: 'dump', sourceId: 'database', service: 'postgres', consistency: 'logical' },
    { kind: 'volume', sourceId: 'uploads', service: 'app', volume: 'uploads', consistency: 'stopDuringCopy' },
  ] as const;
  const backup = DeploymentBackupConfigurationV1Schema.parse({
    configRevision: 1, destinationRef: original, occurrenceId: original.localId, config: {},
    credentialBindings: [], sources, ownership: { environmentId, prefix: 'app' },
    retention: { kind: 'keepEverything' },
  });
  const environmentContent = {
    ...detail.content, backup,
    template: {
      templateRef: { sourceId: 'apps', itemId: 'postgres', version: '17',
        ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
      definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` },
      services: ['app', 'postgres'],
      data: [{ engine: 'postgres', service: 'postgres', logicalBackup: { adapter: 'postgres-v1', database: 'POSTGRES_DB' } }],
    },
  };
  const receiptContent = DeploymentOwnServerContentV1Schema.parse({
    ...baseReceipt.content,
    ownServer: { approvedInputBasis: {
      v: 1, environmentId, environmentRevision: 7, targetLinkId: targetLink.id, targetLinkRevision: 1,
      sourceIntent: baseReceipt.content.sourceIntent, manifestFingerprint: 'manifest', configInputDigests: [],
      physicalProjectName: 'project', toolVersion: '2.40.1', services: ['app', 'postgres'], profiles: [],
      members: [{ machineId: machine.machineId, installationId: machine.installationId }], bindings: [], images: [],
      ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, migrationFailurePolicy: 'ask', backupBeforeMigration: true },
    } },
  });
  homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true,
    source: { id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'account-owner' },
      audience: [], createdByAccountId: 'account-owner' } } });
  homes.answer(serverId, 'GET /v1/deployments/environments', { body: {
    ok: true, items: [environment], runtimeTargetLinks: [targetLink], nextCursor: null,
  } });
  homes.answer(serverId, `GET /v1/deployments/environments/${environmentId}`, {
    body: { ok: true, environment, targetLinks: [targetLink] },
  });
  homes.answer(serverId, `GET /v1/deployments/receipts/${deployment.id}`, {
    body: { ok: true, deployment, cancellable: false },
  });
  await account.createArtifactDocument({
    artifactId: environment.contentArtifactId,
    header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
    body: JSON.stringify(environmentContent),
  });
  await account.createArtifactDocument({
    artifactId: deployment.contentArtifactId,
    header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Serving deploy', steps: receiptContent.steps },
    body: JSON.stringify(receiptContent),
  });
  const entries = [original, replacement].map(ref => {
    const id = `${ref.pluginId}/${ref.localId}`;
    return [id, { id, pluginId: ref.pluginId, pluginVersion: '1.0.0', definition: {
      id: ref.localId, title: ref.localId, configSchema: { type: 'object', properties: {}, additionalProperties: false },
      credentialRoles: [], locality: 'offHost', resticTransport: 's3',
      actions: { test: { kind: 'hostAction', actionId: 'deployments.backups.test' }, open: { pluginId, localId: 'open' } },
    } }];
  });
  const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {
    backupDestinations: { family: 'backupDestinations', entriesById: Object.fromEntries(entries) },
  } });
  daemon.read.mockImplementation((request: { method: string }) => {
    if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
      return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection });
    }
    throw new Error(`Unexpected daemon request: ${request.method}`);
  });
  await publishMachineInventoryForTest(account.accountLifetime.scope, [
    createMachineFixture({ id: machine.machineId, installationId: machine.installationId, activeAt: Date.now() }),
  ]);
  let saved = false;
  const inventory = () => ({
    kind: 'inventory', environmentId, configRevision: saved ? 2 : 1, repositoryId: (saved ? 'b' : 'a').repeat(64),
    snapshots: (saved ? [safety] : [newer, older]).map(point => ({
      snapshot: { snapshotId: point.snapshotId, treeId: point.snapshotId, time: point.time,
        hostname: 'runtime', paths: ['dump'], tags: [] },
      source: { sourceId: 'database', kind: 'dump' },
      verification: { kind: 'verified', configRevision: saved ? 2 : 1, backupOperationId: point.operationId },
    })),
  });
  const prepare = vi.fn((raw: unknown) => {
    restoreInput.parse(raw);
    const errorCode = saved ? 'stale_input' : 'vault_quota_exceeded';
    return { ok: false, errorCode, error: errorCode };
  });
  const save = vi.fn((raw: unknown) => {
    const input = configureInput.parse(raw);
    if (input.intent !== 'save' || !input.configuration || input.configuration.destinationRef.localId !== replacement.localId) {
      throw new Error('Expected to save the replacement destination');
    }
    saved = true;
    return { kind: 'configured', environmentId, revision: 8, configuration: { ...input.configuration, configRevision: 2 } };
  });
  await answerExternalActionAccountForHome(homes, serverId, { ...endpoint, actionId: DEPLOYMENT_BACKUP_INVENTORY_ACTION_ID_V1, execute: inventory });
  await answerExternalActionAccountForHome(homes, serverId, { ...endpoint, actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
    execute: prepare, failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null });
  await answerExternalActionAccountForHome(homes, serverId, { ...endpoint, actionId: 'deployments.environments.update',
    execute: raw => {
      expect(raw).toMatchObject({ mode: 'preview', defaultsFor: 'backups' });
      return { ok: true, environmentId, revision: 7, creationDefaults: { values: { retainPreviousDeployments: 1 }, sources: {} },
        backupSourceChoices: sources };
    } });
  await answerExternalActionAccountForHome(homes, serverId, { ...endpoint, actionId: DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, execute: save });
  return { account, environmentId, serverId, prepare, save, inventory };
}

it.each([
  { entry: 'environment', navigationBlocked: false },
  { entry: 'database', navigationBlocked: false },
  { entry: 'database', navigationBlocked: true },
])('handles Restore from $entry and a new backup destination (navigation blocked: $navigationBlocked)', async ({ entry, navigationBlocked }) => {
  const { account, environmentId, serverId, prepare, save, inventory } = await arrangeRestore();
  const { endpointStatus, settings } = storage.getState();
  primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
    features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: {} }) } });
  storage.getState().applySettingsLocal({ featureToggles: { ...settings.featureToggles, deployments: true } });
  storage.setState({ endpointStatus: 'online' });
  router.module.router.setParams({ deploymentEnvironment: environmentId, deploymentTab: 'settings', deploymentSection: 'backups',
    ...(entry === 'database' ? { deploymentService: 'postgres' } : {}) });
  const screen = await renderScreen(<ModalProvider><AccountNoticeInvestigationBoundary>
    <ProjectDeploymentsBody serverId={serverId} projectSourceId="source-app" isFocused />
  </AccountNoticeInvestigationBoundary></ModalProvider>);
  const waitFor = (id: string, message = id) => waitForHomeGovernance(() =>
    expect(screen.findByTestId(id), message).not.toBeNull());
  const openRestore = entry === 'database' ? 'project-deployments.database.restore' : `${backups}.operations.restore`;
  try {
    await waitFor(openRestore);
    await screen.pressByTestIdAsync(openRestore);
    await waitFor(`${restore}.choice.${older.snapshotId}`);
    expect(screen.findByTestId(`${restore}.choice.${newer.snapshotId}`)).not.toBeNull();
    await screen.pressByTestIdAsync(`${restore}.choice.${older.snapshotId}`);
    await screen.pressByTestIdAsync(`${restore}.check`);
    await waitFor(`${restore}.refused-action`);
    const source = { kind: 'repository', snapshotId: older.snapshotId, backupOperationId: older.operationId };
    expect(prepare.mock.calls.map(([input]) => input)).toMatchObject([{ mode: 'prepare', expectedRevision: 7, source }]);
    if (navigationBlocked) {
      // The router can ignore navigation from an inactive destination. A later visit is independent.
      router.spies.setParams.mockImplementationOnce(() => undefined).mockImplementationOnce(() => undefined);
    }
    await screen.pressByTestIdAsync(`${restore}.refused-action`);
    await waitForHomeGovernance(() => expect(screen.findByTestId(restore), 'Recovery closes the original Restore sheet').toBeNull());
    if (navigationBlocked) {
      expect(screen.findByTestId(openRestore)).not.toBeNull();
      await act(async () => { router.module.router.setParams({ deploymentService: undefined }); });
    } else if (entry === 'database') {
      expect(screen.findByTestId(openRestore)).toBeNull();
    }

    const changeDestination = `${backups}.destination.change`;
    await waitForHomeGovernance(() => {
      expect(screen.findAllByProps({ testID: changeDestination }).some(node => node.props.disabled === false)).toBe(true);
    });
    await screen.pressByTestIdAsync(changeDestination);
    const destinationField = () => screen.findAllByType(ValueFieldSelect).find(node => node.props.testID === `${backups}.setup.destination`);
    await waitForHomeGovernance(() => expect(destinationField()).toBeDefined());
    await act(async () => destinationField()?.props.onSelect(replacementId));
    await screen.pressByTestIdAsync(`${backups}.setup.save`);
    await waitForHomeGovernance(() => expect(save).toHaveBeenCalledOnce());
    await waitForHomeGovernance(() => expect(destinationField(), 'Save closes Backup Setup').toBeUndefined());
    expect(inventory().snapshots.map(point => point.snapshot.snapshotId)).toEqual([safety.snapshotId]);
    if (navigationBlocked) {
      expect(screen.findByTestId(restore)).toBeNull();
      expect(prepare).toHaveBeenCalledOnce();
      return;
    }
    await waitFor(`${restore}.check`, 'Saving Backups reopens Restore at Check');
    expect(screen.findByTestId(`${restore}.choices`)).toBeNull();
    expect(prepare).toHaveBeenCalledOnce();
    await screen.pressByTestIdAsync(`${restore}.check`);
    await waitForHomeGovernance(() => expect(prepare.mock.calls.map(([input]) => input)).toMatchObject([
      { mode: 'prepare', expectedRevision: 7, source }, { mode: 'prepare', expectedRevision: 8, source },
    ]));
  } finally {
    await screen.unmount();
    account.dispose();
    storage.getState().applySettingsLocal({ featureToggles: settings.featureToggles });
    storage.setState({ endpointStatus });
  }
});

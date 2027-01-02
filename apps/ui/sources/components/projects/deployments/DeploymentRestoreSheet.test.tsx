import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import type { DeploymentBackupRestoreResultV1 } from '@happier-dev/protocol';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import {
  createDeploymentEnvironmentHeaderV1,
  createDeploymentReceiptHeaderV1,
} from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DeploymentOwnServerContentV1Schema, type DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';
import { DeploymentActionInputSchemasV1, DeploymentActionOutputSchemasV1, readDeploymentActionOperationRequestIdV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_BACKUP_INVENTORY_ACTION_ID_V1, DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { ACTION_OPERATION_RPC_METHODS_V2, readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { ActionExecuteFailureSchema, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentFailureRecoveryDestinationV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { BACKUP_VAULT_DESTINATION_REF_V1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import {
  act,
  renderScreen,
  standardCleanup,
  waitForTestEvent,
} from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import type { DeploymentRecoveryTarget } from './deploymentActionOutcome';
import { createDeploymentMysqlRestoreFixture } from '@/dev/testkit/fixtures/deploymentMysqlRestoreFixture';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const router = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => router.module);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      renderCustomModals: true,
    }).module,
);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const uploadBoundary = vi.hoisted(() => ({ pick: vi.fn(), rpc: vi.fn() }));
// Device selection and encrypted Machine RPC are the two external upload boundaries.
vi.mock('expo-document-picker', () => ({ getDocumentAsync: uploadBoundary.pick }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/guardedMachineRpc', () => ({
  callGuardedMachineRpcWithPolicy: uploadBoundary.rpc,
}));
const { DeploymentDatabasePage } = await import('./DeploymentDatabasePage');
const { showDeploymentRestoreSheet } = await import('./DeploymentRestoreSheet');
const { createDeploymentActions } = await import('./deploymentActions');
const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');

const snapshotId = 'c'.repeat(64);
const safetyId = 'e'.repeat(64);
const snapshotTime = '2026-11-01T12:00:00Z';
const shown = { mounted: true, visible: true, focused: true };
const restoreOpener = 'project-deployments.database.restore';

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

const restoreInputSchema = DeploymentActionInputSchemasV1[DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1];
const restoreOutputSchema = DeploymentActionOutputSchemasV1[DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1];
type RestoreInput = ReturnType<typeof restoreInputSchema.parse>;

type Answer = (
  input: RestoreInput,
) =>
  | Readonly<{ ok: true; result: unknown }>
  | Readonly<{ ok: false; errorCode: string; details?: unknown; failureCause?: ActionFailureCauseV1 }>;

/** Database → Restore of an Environment whose serving deploy kept a pre-migration backup. */
async function renderRestore(answer: Answer, engine: 'postgres' | 'mysql' | 'sqlite' = 'postgres',
  openRecovery?: (destination: DeploymentFailureRecoveryDestinationV1, at?: DeploymentRecoveryTarget) => void,
  copyLatestBackup?: () => void, keptByRestore?: true, movedFromVault?: true, inventoryErrorCode?: string,
  scheduled?: () => { snapshots: readonly { id: string; time: string; operation: string }[]; repository: string }) {
  const homeId = `srv_${'a'.repeat(32)}`;
  const serverId = await homes.addHome({
    name: 'Restore',
    serverUrl: 'https://restore-backup.test',
    serverIdentityId: homeId,
    accountId: 'account-owner',
    currentAccount: true,
  });
  const account = await captureLazyActionAccountContext(serverId);
  const scope = {
    serverId,
    accountId: 'account-owner',
    projectSourceId: 'source-app',
  };
  const detail = createDeploymentEnvironmentDetailV1({
    environment: createDeploymentEnvironmentHeaderV1({
      serverId: homeId,
      revision: 7,
      runtimeTargetLinkId: 'target-link',
    }),
  });
  const environmentId = detail.environment.id;
  const backupConfiguration = {
    configRevision: 1,
    destinationRef: {
      pluginId: 'happier.backup.destinations',
      localId: 'open',
    },
    occurrenceId: 'destination',
    config: {},
    credentialBindings: [],
    sources: [
      {
        kind: 'dump',
        sourceId: 'database',
        service: engine,
        consistency: 'logical',
      },
    ],
    ownership: { environmentId, prefix: 'app' },
    retention: { kind: 'keepEverything' },
  } satisfies NonNullable<DeploymentEnvironmentContentV1['backup']>;
  const baseHeader = createDeploymentReceiptHeaderV1({
    id: 'deployment-a', environmentId, targetLinkId: 'target-link',
    contentArtifactId: 'restore-serving-receipt-content', state: 'succeeded',
  });
  const base = createDeploymentReceiptDetailV1({ deployment: { ...baseHeader, contentArtifactId: 'restore-serving-receipt-content' } });
  const content = DeploymentOwnServerContentV1Schema.parse({
    ...base.content,
    ownServer: {
      approvedInputBasis: {
        v: 1, environmentId, environmentRevision: 1, targetLinkId: base.deployment.targetLinkId,
        targetLinkRevision: 1, sourceIntent: base.content.sourceIntent, manifestFingerprint: 'manifest',
        configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1', services: ['app', engine], profiles: [],
        members: [{ machineId: 'machine-a', installationId: 'installation-a' }], bindings: [], images: [],
        ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, migration: { service: 'app', argv: ['migrate'] },
          migrationFailurePolicy: 'ask', backupBeforeMigration: true },
      },
      ...(engine === 'postgres' ? { preMigrationBackup: {
        sourceFormat: 'postgresCustom',
        target: {
          service: 'postgres',
          adapter: 'postgres-v1',
          database: 'shop',
        },
        repository: { repository: 's3:https://backup.test/bucket' },
        configuration: movedFromVault
          ? { ...backupConfiguration, destinationRef: BACKUP_VAULT_DESTINATION_REF_V1 }
          : backupConfiguration,
        source: manifest(environmentId, snapshotId, '2026-11-01T12:00:00Z'),
      } } : {}),
    },
  });
  const receipt = createDeploymentReceiptDetailV1({
    deployment: base.deployment,
    content,
  });
  const targetLink = createDeploymentTargetLinkHeaderV1({
    id: base.deployment.targetLinkId, environmentId, activeDeploymentId: base.deployment.id,
  });
  const withBackup = {
    ...detail, targetLinks: [{ targetLink, content: detail.targetLinks[0]!.content }],
    content: { ...detail.content, backup: backupConfiguration,
      template: { templateRef: { sourceId: 'apps', itemId: engine, version: engine === 'mysql' ? '8.4' : '17',
        ref: { kind: 'content' as const, digest: `sha256:${'a'.repeat(64)}` } },
        definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` },
        services: [engine], data: [{ engine, service: engine, ...(engine === 'mysql' ? { port: 3306 }
          : { logicalBackup: engine === 'sqlite' ? { adapter: 'sqlite-v1' as const, path: '/data/app.sqlite' }
            : { adapter: 'postgres-v1' as const, database: 'POSTGRES_DB' } }) }] } },
  };
  homes.answer(serverId, `GET /v1/deployments/environments/${environmentId}`, { body: {
    ok: true, environment: withBackup.environment, targetLinks: withBackup.targetLinks.map(row => row.targetLink),
  } });
  await account.createArtifactDocument({
    artifactId: withBackup.environment.contentArtifactId,
    header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Database with a kept backup' },
    body: JSON.stringify(withBackup.content),
  });
  homes.answer(serverId, `/v1/deployments/receipts/${receipt.deployment.id}`, {
    body: { ok: true, deployment: receipt.deployment, cancellable: false },
  });
  await account.createArtifactDocument({
    artifactId: receipt.deployment.contentArtifactId,
    header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Serving database', steps: content.steps },
    body: JSON.stringify(content),
  });
  const controller = createDeploymentReadControllerV1({
    scope: { ...scope, serverId: homeId },
    transport: createDeploymentReadTransport(account.accountLifetime),
  });
  const observed: RestoreInput[] = [];
  if (engine === 'mysql' || keptByRestore || movedFromVault || inventoryErrorCode || scheduled) {
    await answerExternalActionAccountForHome(homes, serverId, {
      actionId: DEPLOYMENT_BACKUP_INVENTORY_ACTION_ID_V1,
      machineId: targetLink.members[0]!.machineId,
      installationId: targetLink.members[0]!.installationId,
      tokenEpoch: 0,
      failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
      execute: inventoryErrorCode ? () => ({ ok: false, errorCode: inventoryErrorCode, error: inventoryErrorCode })
        : movedFromVault ? () => ({
        kind: 'inventory', environmentId, configRevision: 1, repositoryId: 'b'.repeat(64), snapshots: [],
      }) : keptByRestore ? () => ({ kind: 'inventory', environmentId, configRevision: 1, repositoryId: 'a'.repeat(64), snapshots: [{
        snapshot: manifest(environmentId, '9'.repeat(64), '2026-11-02T12:00:00Z').snapshot, source: { sourceId: 'database', kind: 'dump' },
        verification: { kind: 'verified', backupOperationId: 'earlier-restore', configRevision: 1, fromRestore: true } }] })
        : scheduled ? () => {
          const inventory = scheduled();
          return { kind: 'inventory', environmentId, configRevision: 1, repositoryId: inventory.repository,
            snapshots: inventory.snapshots.map(point => ({
              snapshot: { ...manifest(environmentId, point.id, point.time).snapshot, treeId: point.id },
              source: { sourceId: 'database', kind: 'dump' },
              verification: { kind: 'verified', configRevision: 1, backupOperationId: point.operation },
            })) };
        } : createDeploymentMysqlRestoreFixture(environmentId, snapshotId, snapshotTime).inventory,
    });
  }
  await answerExternalActionAccountForHome(homes, serverId, {
    actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
    machineId: targetLink.members[0]!.machineId,
    installationId: targetLink.members[0]!.installationId,
    tokenEpoch: 0,
    execute(raw) {
      const input = restoreInputSchema.parse(raw);
      observed.push(input);
      const outcome = answer(input);
      return outcome.ok ? restoreOutputSchema.parse(outcome.result) : { ...outcome, error: outcome.errorCode };
    },
    failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
  });
  const { restore } = createDeploymentActions(account.accountLifetime, scope.projectSourceId);
  const { ModalProvider } = await import('@/modal');
  const screen = await renderScreen(
    <ModalProvider>
    <DeploymentDatabasePage
      controller={controller}
      lifetime={account.accountLifetime}
      environmentId={environmentId}
      database={engine}
      demand={shown}
      phone={false}
      review={{ pendingId: null, request() {}, open() {}, ...(openRecovery ? { openRecovery } : {}) }}
      setBindings={null}
      onBack={() => {}}
      onNavigate={() => {}}
      restore={restore}
      onCopyLatestBackup={copyLatestBackup}
    />
    </ModalProvider>,
  );
  const until = async (testID: string) =>
    act(async () => {
      await Promise.race([
        waitForTestEvent(
          screen.subscribe,
          () => screen.findByTestId(testID),
          (node) => node !== null,
        ),
        new Promise((resolve) => setTimeout(resolve, 5_000)),
      ]);
    });
  return {
    screen,
    observed,
    until,
    environmentId,
    dispose: () => { controller.retire(); account.dispose(); },
  };
}

const prepared = (environmentId: string, withSafety: boolean) => ({
  kind: 'prepared',
  operationId: 'prepare-op-1',
  evidence: {
    input: {},
    native: {
      prepared: {
        kind: 'prepared',
        operationId: 'prepare-op-1',
        source: manifest(environmentId, snapshotId, '2026-11-01T12:00:00Z'),
        sourceFormat: 'postgresCustom',
        destination: {
          service: 'postgres',
          adapter: 'postgres-v1',
          database: 'shop',
          environmentId,
          revision: 1,
          stagingDatabase: 'shop_staging',
          recoveryDatabase: 'shop_recovery',
          databaseExists: true,
          hasMeaningfulData: withSafety,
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
        occurrenceId: 'destination',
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
        ownership: { environmentId, prefix: 'app' },
        retention: { kind: 'keepEverything' },
      },
    },
  },
});

const preparedWithCopies = (environmentId: string) => {
  const result = prepared(environmentId, true);
  return { ...result, evidence: { ...result.evidence, native: { ...result.evidence.native, prepared: { ...result.evidence.native.prepared,
    earlierCopies: [{ name: 'happier_1_old', restoredAt: '2026-11-03T09:30:00Z' }, { name: 'happier_0_old', restoredAt: '2026-11-02T09:30:00Z' }] } } } };
};

describe('Environment → Database → Restore: restore a backup (L3B)', () => {
  beforeEach(() => homes.reset());
  afterEach(async () => {
    const { Modal } = await import('@/modal');
    Modal.hideAll();
    standardCleanup();
  });

  it.each([
    ['restored', undefined],
    ['restore_failed', undefined],
    ['outcome_unknown', undefined],
    ['restore_snapshot_incomplete', 'TABLE public.orders: its row policies are now those of the backup'],
    ['outcome_unknown', 'GRANT SELECT ON TABLE public.orders TO shop_app: 42704'],
  ])('shows what a managed restore ended with (%s) and names access only when it differs or is unknown (%s)', async (code, changedAccess) => {
    const { ModalProvider } = await import('@/modal');
    const screen = await renderScreen(<ModalProvider><React.Fragment /></ModalProvider>);
    const environmentId = 'managed-environment';
    const targetLinkId = 'managed-postgres';
    const result = prepared(environmentId, false);
    await act(async () => showDeploymentRestoreSheet({
      serverId: `srv_${'a'.repeat(32)}`, name: 'Shop', machine: 'Controller',
      targetLinks: [{ targetLink: createDeploymentTargetLinkHeaderV1({ id: targetLinkId, environmentId }),
        content: { data: { engine: 'postgres', version: '17' } } }],
      // Before the check, a linked database's backup does not name the database it holds.
      backup: { restoreBackupId: snapshotId, takenAtMs: Date.parse(snapshotTime),
        service: targetLinkId, database: '', versionLabel: null },
      operands: { environmentId, targetLinkId, machineId: 'controller', installationId: 'installation',
        expectedRevision: 1, source: { kind: 'repository', snapshotId, backupOperationId: 'backup-op' } },
      onApproval() {},
      async restore(input) {
        if (input.mode === 'confirm') {
          return restoreOutputSchema.parse({
            ...(code === 'restored' ? { kind: 'restored', verified: true, nextAction: 'none' }
              : { kind: 'recoveryRequired', verified: false,
                nextAction: code === 'restore_snapshot_incomplete' ? 'inspectManagedDatabase' : 'checkServiceHealth' }),
            evidence: { ...(code === 'restored' ? {} : { code }), destination: { adapter: 'managed-postgres-v1' },
              safetyBackup: { kind: 'verified', manifests: [manifest(environmentId, safetyId, snapshotTime)] },
              ...(changedAccess ? { accessNotRestored: [changedAccess] } : {}) },
          });
        }
        return restoreOutputSchema.parse({ ...result, evidence: { ...result.evidence, native: {
          ...result.evidence.native, prepared: { ...result.evidence.native.prepared,
            source: { ...result.evidence.native.prepared.source, schemaVersion: 2, postgresScope: {
              includedSchemas: ['public'], includedExtensions: [],
              excludedSchemas: [{ name: 'auth', projectObjectCount: 0 }, { name: 'extensions', projectObjectCount: 3 }],
            } },
            destination: { adapter: 'managed-postgres-v1', environmentId, revision: 1, targetLinkId,
              service: targetLinkId, database: 'shop', hasMeaningfulData: true } },
        } } });
      },
    }));
    expect(screen.getTextContent()).toMatch(/Replaces\s*PostgreSQL 17/);
    await screen.pressByTestIdAsync('project-deployments.restore.check');
    expect(screen.getTextContent()).toContain('shop on PostgreSQL 17');
    expect(screen.getTextContent()).not.toContain(targetLinkId);
    expect(screen.findByTestId('project-deployments.restore.confirm')).not.toBeNull();
    expect(screen.getTextContent()).toMatch(/safety backup.*before replacing/i);
    expect(screen.getTextContent()).toMatch(/pause.*writ/i);
    expect(screen.getTextContent()).toMatch(/auth, extensions[^0-9]*3 project objects/i);
    await screen.pressByTestIdAsync('project-deployments.restore.confirm');
    expect(screen.findByTestId(`project-deployments.restore.result.${code === 'restored' ? 'restored' : 'recoveryRequired'}`)).not.toBeNull();
    const text = screen.getTextContent();
    const loginsMayDiffer = changedAccess !== undefined || code === 'outcome_unknown';
    expect(/some logins.*different access/i.test(text)).toBe(loginsMayDiffer);
    if (code === 'restored') {
      expect(text).toMatch(/objects created after the backup may still/i);
      expect(text).not.toMatch(/needs review|inspect|resuming writes/i);
    }
    if (code === 'restore_snapshot_incomplete') {
      expect(text).toMatch(/objects created after the backup may still/i);
      expect(text).toMatch(/inspect.*database.*before.*writ/i);
      expect(text).toMatch(/safety backup.*retained/i);
      expect(text.match(/•/g)).toHaveLength(3);
    }
    if (changedAccess) {
      await screen.pressByTestIdAsync('project-deployments.restore.result.recoveryRequired.details');
      expect(screen.getTextContent()).toContain(changedAccess);
    }
  });

  it('keeps the original Vault restore point after selecting a writable safety destination', async () => {
    const view = await renderRestore(() => { throw new Error('No snapshot was selected'); },
      'postgres', undefined, undefined, undefined, true);
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      const choice = 'project-deployments.restore.choice.' + snapshotId;
      await view.until(choice);
      expect(view.screen.findByTestId(choice)).not.toBeNull();
    } finally {
      view.dispose();
    }
  });

  it('names the folder and its service before a kept folder backup is checked', async () => {
    const { ModalProvider } = await import('@/modal');
    const screen = await renderScreen(<ModalProvider><React.Fragment /></ModalProvider>);
    await act(async () => showDeploymentRestoreSheet({
      serverId: `srv_${'a'.repeat(32)}`, name: 'Shop', machine: 'Server',
      loadChoices: async () => [{ snapshotId, takenAtMs: Date.parse(snapshotTime), kind: 'scheduled',
        backupSource: { kind: 'volume', sourceId: 'data', service: 'db', volume: 'orders-data', consistency: 'stopDuringCopy' },
        restore: { backup: { restoreBackupId: snapshotId, takenAtMs: Date.parse(snapshotTime), service: 'db', database: '', versionLabel: null },
          operands: { environmentId: 'environment', targetLinkId: 'link', machineId: 'machine', installationId: 'installation',
            expectedRevision: 1, source: { kind: 'repository', snapshotId, backupOperationId: 'backup-op' } } } }],
      onApproval() {},
      restore: async () => { throw new Error('Not pressed'); },
    }));
    await screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
    expect(screen.findByTestId('project-deployments.restore.fact.database')).toBeNull();
    expect(screen.findByTestId('project-deployments.restore.fact.volume')).not.toBeNull();
    expect(screen.getTextContent()).toContain('db · orders-data');
  });

  it('leaves the file way in once a saved dump is chosen, and names only its service until the check knows the database', async () => {
    const { ModalProvider } = await import('@/modal');
    const screen = await renderScreen(<ModalProvider><React.Fragment /></ModalProvider>);
    const operands = { environmentId: 'environment', targetLinkId: 'link', machineId: 'machine', installationId: 'installation', expectedRevision: 1 };
    await act(async () => showDeploymentRestoreSheet({
      serverId: `srv_${'a'.repeat(32)}`, name: 'Shop', machine: 'Server',
      loadChoices: async () => [{ snapshotId, takenAtMs: Date.parse(snapshotTime), kind: 'scheduled',
        backupSource: { kind: 'dump', sourceId: 'orders', service: 'orders', consistency: 'logical' },
        restore: { backup: { restoreBackupId: snapshotId, takenAtMs: Date.parse(snapshotTime), service: 'orders', database: '', versionLabel: null },
          operands: { ...operands, source: { kind: 'repository', snapshotId, backupOperationId: 'backup-op' } } } }],
      uploadTarget: { scope: { serverId: 'server', accountId: 'account' }, operands, destinations: [{ kind: 'database', service: 'orders' }] },
      onApproval() {},
      restore: async () => { throw new Error('Not pressed'); },
    }));
    expect(screen.findByTestId('project-deployments.restore.upload')).not.toBeNull();
    await screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
    expect(screen.findByTestId('project-deployments.restore.upload')).toBeNull();
    expect(screen.findByTestId('project-deployments.restore.uploadDatabase')).toBeNull();
    expect(screen.findByTestId('project-deployments.restore.fact.database')).not.toBeNull();
    expect(screen.getTextContent()).toContain('orders');
    expect(screen.getTextContent()).not.toContain(' on orders');
  });

  it('says where earlier backups are, and leads to the backup settings, when this destination has none', async () => {
    const { ModalProvider } = await import('@/modal');
    const { t } = await import('@/text');
    const screen = await renderScreen(<ModalProvider><React.Fragment /></ModalProvider>);
    const onOpenRecovery = vi.fn();
    const open = (backupsElsewhere: boolean) => act(async () => showDeploymentRestoreSheet({
      serverId: `srv_${'a'.repeat(32)}`, name: 'Shop', machine: 'Server', loadChoices: async () => [], backupsElsewhere,
      onApproval() {}, onOpenRecovery, restore: async () => { throw new Error('Not pressed'); },
    }));
    await open(true);
    expect(screen.getTextContent()).toContain(t('projects.deployments.databaseBackupsLeftBehind'));
    expect(screen.getTextContent()).not.toContain(t('projects.deployments.databaseRestoreNone'));
    await screen.pressByTestIdAsync('project-deployments.restore.choices.empty.action');
    expect(onOpenRecovery).toHaveBeenCalledWith('backupSetup');
    await open(false);
    expect(screen.getTextContent()).toContain(t('projects.deployments.databaseRestoreNone'));
  });

  it.each(['vault_entitlement_required', 'vault_read_entitlement_required'])('explains that Backup Vault cannot be read when browsing restore points is refused (%s)', async (errorCode) => {
    const openRecovery = vi.fn();
    const view = await renderRestore(() => { throw new Error('No snapshot was selected'); },
      'postgres', openRecovery, undefined, undefined, undefined, errorCode);
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until('project-deployments.restore.choices.failed');
      expect(view.screen.getTextContent()).toContain('Backup Vault can no longer be read');
      await view.screen.pressByTestIdAsync('project-deployments.restore.choices.failed-action');
      expect(openRecovery).not.toHaveBeenCalled();
    } finally { view.dispose(); }
  });

  it('shows the HTTP status in the saved-backup inventory failure details', async () => {
    const { ModalProvider } = await import('@/modal');
    const { t } = await import('@/text');
    const { HappyError } = await import('@/utils/errors/errors');
    const screen = await renderScreen(<ModalProvider><React.Fragment /></ModalProvider>);
    await act(async () => showDeploymentRestoreSheet({
      serverId: `srv_${'a'.repeat(32)}`, name: 'Shop', machine: 'Server',
      loadChoices: async () => {
        throw new HappyError('server_unreachable', false, { code: 'server_unreachable',
          failureCause: { phase: 'external_action.http.response', errorClass: 'SyntaxError', errorCode: null, httpStatus: 504 } });
      },
      onApproval() {},
      restore: async () => { throw new Error('Not pressed'); },
    }));
    await screen.pressByTestIdAsync('project-deployments.restore.choices.failed-details-toggle');
    expect(screen.getTextContent()).toContain(`${t('approvals.failureTechnicalLabels.httpStatus')}: 504`);
  });

  it('offers the backup the page already knows while the full list is still being read', async () => {
    const { ModalProvider } = await import('@/modal');
    const screen = await renderScreen(<ModalProvider><React.Fragment /></ModalProvider>);
    const choice = (id: string, time: string) => ({ snapshotId: id, takenAtMs: Date.parse(time), kind: 'scheduled' as const,
      backupSource: { kind: 'volume' as const, sourceId: 'data', service: 'app', volume: 'app-data', consistency: 'stopDuringCopy' as const },
      restore: { backup: { restoreBackupId: id, takenAtMs: Date.parse(time), service: 'app', database: '', versionLabel: null },
        operands: { environmentId: 'environment', targetLinkId: 'link', machineId: 'machine', installationId: 'installation',
          expectedRevision: 1, source: { kind: 'repository' as const, snapshotId: id, backupOperationId: 'backup-op' } } } });
    const known = choice(snapshotId, snapshotTime);
    const older = choice('9'.repeat(64), '2026-01-01T00:00:00Z');
    let answer!: (choices: readonly ReturnType<typeof choice>[]) => void;
    await act(async () => showDeploymentRestoreSheet({
      serverId: `srv_${'a'.repeat(32)}`, name: 'Shop', machine: 'Server', fallbackChoice: known,
      loadChoices: () => new Promise(resolve => { answer = resolve; }),
      onApproval() {},
      restore: async () => { throw new Error('Not pressed'); },
    }));
    expect(screen.findByTestId(`project-deployments.restore.choice.${snapshotId}`)).not.toBeNull();
    expect(screen.findByTestId('project-deployments.restore.choices.loading')).not.toBeNull();
    await act(async () => answer([known, older]));
    expect(screen.findByTestId('project-deployments.restore.choices.loading')).toBeNull();
    expect(screen.findByTestId(`project-deployments.restore.choice.${older.snapshotId}`)).not.toBeNull();
    await screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
    expect(screen.findByTestId('project-deployments.restore.fact.volume')).not.toBeNull();
  });

  it.each(['postgres', 'sqlite'] as const)('uploads a local %s backup before checking its opaque source', async engine => {
    const bytes = new TextEncoder().encode(engine === 'sqlite' ? 'SQLite format 3' : 'PGDMP-local-backup');
    const file = Object.assign(new Blob([bytes]), { name: 'backup.dump', lastModified: 0, webkitRelativePath: '' });
    uploadBoundary.pick.mockResolvedValue({ canceled: false, assets: [{ file }] });
    const uploaded: number[] = [];
    const methods: string[] = [];
    uploadBoundary.rpc.mockImplementation(async (request: { method: string; payload: Record<string, unknown> }) => {
      methods.push(request.method);
      if (request.method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT) {
        expect(request.payload).toMatchObject({ t: 'deployment_restore_upload_v1', sizeBytes: bytes.length });
        expect(request.payload).not.toHaveProperty('path');
        return { success: true, uploadId: 'upload-backup', chunkSizeBytes: 4 };
      }
      if (request.method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK) {
        const { contentBase64 } = request.payload;
        if (typeof contentBase64 !== 'string') throw new Error('Expected backup chunk content');
        uploaded.push(...decodeBase64(contentBase64));
        return { success: true };
      }
      if (request.method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE) return {
        success: true, transferId: 'retained-upload', sizeBytes: bytes.length, sha256: 'f'.repeat(64),
      };
      throw new Error(`Unexpected Machine upload method: ${request.method}`);
    });
    const view = await renderRestore(input => {
      if (input.mode !== 'prepare') return { ok: true, result: { kind: 'restored', verified: true, nextAction: 'none', evidence: {} } };
      const result = prepared(String(input.environmentId), true);
      const { repository: _repository, ...native } = result.evidence.native.prepared;
      if (input.destination?.kind !== 'database') throw new Error('Expected a database destination');
      if (engine === 'sqlite' && input.destination.database !== '/data/app.sqlite') return { ok: false, errorCode: 'stale_input' };
      return { ok: true, result: { ...result, evidence: { input: {}, native: { prepared: { ...native,
        destination: engine === 'sqlite'
          ? { adapter: 'sqlite-v1', service: 'sqlite', path: input.destination.database,
            environmentId: input.environmentId, revision: 1, stagingVolume: 'sqlite-stage',
            hasMeaningfulData: true, writerServices: ['app'] }
          : { ...native.destination, database: input.destination.database },
        sourceFormat: engine === 'sqlite' ? 'sqlite' : native.sourceFormat,
        source: { kind: 'upload', transferId: 'retained-upload', sizeBytes: bytes.length, sha256: 'f'.repeat(64) },
      } } } } };
    }, engine);
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until('project-deployments.restore.upload');
      if (engine === 'sqlite') {
        const database = view.screen.findByTestId('project-deployments.restore.uploadDatabase');
        if (database?.props.editable) await act(async () => database.props.onChangeText('linkding'));
      }
      await view.screen.pressByTestIdAsync('project-deployments.restore.upload');
      await view.until('project-deployments.restore.uploaded');
      await view.until('project-deployments.restore.check');
      if (engine === 'postgres') {
        await view.until('project-deployments.restore.uploadDatabase');
        const database = view.screen.findByTestId('project-deployments.restore.uploadDatabase')!;
        await act(async () => database.props.onChangeText(''));
        const check = view.screen.findByTestId('project-deployments.restore.check');
        expect(check?.props.disabled ?? check?.props['aria-disabled']).toBe(true);
        await act(async () => database.props.onChangeText(' edited_shop '));
      }
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      const expectedDatabase = engine === 'sqlite' ? '/data/app.sqlite' : 'edited_shop';
      expect(view.observed[0]).toMatchObject({ source: { kind: 'upload', transferId: 'retained-upload' },
        destination: { kind: 'database', service: engine, database: expectedDatabase } });
      await view.until('project-deployments.restore.confirm');
      expect(view.screen.getTextContent()).toContain(expectedDatabase);
      expect(uploaded).toEqual([...bytes]);
      expect(methods).not.toContain(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT);
      expect(JSON.stringify(view.observed)).not.toContain('backup.dump');
      await view.screen.pressByTestIdAsync('project-deployments.restore.confirm');
      await view.until('project-deployments.restore.result.restored');
      expect(view.observed[1]).toMatchObject({ source: view.observed[0]!.source,
        destination: view.observed[0]!.destination, prepareOperationId: 'prepare-op-1' });
    } finally { view.dispose(); }
  });

  it('explains the Machine upload limit before starting restore', async () => {
    const file = Object.assign(new Blob(['backup too large']), { name: 'backup.dump' });
    uploadBoundary.pick.mockResolvedValue({ canceled: false, assets: [{ file }] });
    uploadBoundary.rpc.mockImplementation(async ({ method }: { method: string }) => {
      expect(method).toBe(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT);
      return { success: false, error: 'File exceeds upload size limit', errorCode: 'request_too_large',
        details: { reason: 'upload_size_limit', maxBytes: 8 } };
    });
    const view = await renderRestore(() => { throw new Error('Restore started after upload refusal'); });
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until('project-deployments.restore.upload');
      await view.screen.pressByTestIdAsync('project-deployments.restore.upload');
      await view.until('project-deployments.restore.uploadFailed');
      expect(view.screen.getTextContent()).toMatch(/File is too large \(limit 8\sB\)/);
      expect(view.observed).toEqual([]);
    } finally { view.dispose(); }
  });

  it('checks and confirms the new named volume after uploading once for another volume', async () => {
    const { ModalProvider } = await import('@/modal');
    const { t } = await import('@/text');
    const { Item } = await import('@/components/ui/lists/Item');
    const screen = await renderScreen(<ModalProvider><React.Fragment /></ModalProvider>);
    const file = Object.assign(new Blob(['volume backup']), { name: 'backup.tar' });
    uploadBoundary.pick.mockResolvedValue({ canceled: false, assets: [{ file }] });
    uploadBoundary.rpc.mockImplementation(async ({ method }: { method: string }) => {
      switch (method) {
        case RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT: return { success: true, uploadId: 'upload-volume', chunkSizeBytes: 32 };
        case RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK: return { success: true };
        case RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE:
          return { success: true, transferId: 'retained-volume', sizeBytes: file.size, sha256: 'f'.repeat(64) };
        default: throw new Error(`Unexpected Machine upload method: ${method}`);
      }
    });
    const restore = vi.fn<Parameters<typeof showDeploymentRestoreSheet>[0]['restore']>(async (input): Promise<DeploymentBackupRestoreResultV1> => {
      if (input.mode === 'confirm') return { kind: 'restored', verified: true, nextAction: 'none', evidence: {} };
      if (input.destination?.kind !== 'volume') throw new Error('Expected named volume');
      const { source: _source, repository: _repository, ...native } = prepared(input.environmentId, false).evidence.native.prepared;
      return { kind: 'prepared', operationId: 'prepare-op-1', evidence: { native: { prepared: { ...native,
        source: { kind: 'upload', transferId: 'retained-volume', sizeBytes: file.size, sha256: 'f'.repeat(64) }, sourceFormat: 'volumeTar',
        destination: { adapter: 'volume-v1', service: input.destination.service, volume: input.destination.volume,
          currentVolume: 'app_data', stagingVolume: 'app_data_restore', environmentId: input.environmentId, revision: 1,
          hasMeaningfulData: false, writerServices: [], runningServices: [] },
      } } } };
    });
    try {
      await act(async () => showDeploymentRestoreSheet({
        serverId: `srv_${'a'.repeat(32)}`, name: 'Shop', machine: 'Server',
        uploadTarget: { scope: { serverId: 'server', accountId: 'account' },
          operands: { environmentId: 'environment', targetLinkId: 'link', machineId: 'machine', installationId: 'installation', expectedRevision: 1 },
          destinations: [{ kind: 'volume', service: 'web', volume: 'uploads' }, { kind: 'volume', service: 'web', volume: 'assets' }] },
        onApproval() {}, restore,
      }));
      await screen.pressByTestIdAsync('project-deployments.restore.upload');
      expect(screen.findByTestId('project-deployments.restore.uploaded')).not.toBeNull();
      const assets = screen.findAllByType(Item).find(item =>
        item.props.title === t('projects.deployments.backupSourceVolume', { service: 'web', volume: 'assets' }))!;
      await act(async () => assets.props.onPress());
      await screen.pressByTestIdAsync('project-deployments.restore.check');
      expect(screen.getTextContent()).toContain('assets');
      expect(screen.findByTestId('project-deployments.restore.confirm')).not.toBeNull();
      await screen.pressByTestIdAsync('project-deployments.restore.confirm');
      const destination = { kind: 'volume', service: 'web', volume: 'assets' };
      expect(restore.mock.calls.map(([input]) => ({ mode: input.mode, destination: input.destination, source: input.source })))
        .toEqual(['prepare', 'confirm'].map(mode => ({ mode, destination,
          source: { kind: 'upload', transferId: 'retained-volume' } })));
      expect(uploadBoundary.pick).toHaveBeenCalledTimes(1);
    } finally { await screen.unmount(); }
  });

  it('reviews the SQLite destination path through the shared restore preparation owner', async () => {
    const view = await renderRestore(input => {
      const result = prepared(String(input.environmentId), true);
      return { ok: true, result: { ...result, evidence: { ...result.evidence, native: {
        ...result.evidence.native, prepared: { ...result.evidence.native.prepared, sourceFormat: 'sqlite',
          destination: { adapter: 'sqlite-v1', service: 'embedded', path: '/data/shop.sqlite',
            environmentId: input.environmentId, revision: 1, stagingVolume: 'shop_restore',
            hasMeaningfulData: true, writerServices: ['app'] },
        },
      } } } };
    });
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.confirm');
      expect(view.screen.getTextContent()).toContain('/data/shop.sqlite on embedded');
      expect(view.screen.findByTestId('project-deployments.restore.fact.volume')).toBeNull();
    } finally { view.dispose(); }
  });

  it('reviews the native named volume destination without relabeling it as a database', async () => {
    const view = await renderRestore(input => {
      const result = prepared(String(input.environmentId), true);
      return { ok: true, result: { ...result, evidence: { ...result.evidence, native: {
        ...result.evidence.native, prepared: { ...result.evidence.native.prepared,
          source: { ...result.evidence.native.prepared.source, kind: 'volume' }, sourceFormat: 'volume',
          destination: { adapter: 'volume-v1', service: 'app', volume: 'data', currentVolume: 'app_data',
            stagingVolume: 'app_data_restore', environmentId: input.environmentId, revision: 1,
            hasMeaningfulData: true, writerServices: ['app'], runningServices: ['app'] },
        },
      } } } };
    });
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.confirm');
      expect(view.screen.findByTestId('project-deployments.restore.fact.volume')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.restore.fact.database')).toBeNull();
    } finally { view.dispose(); }
  });

  it('explains native snapshot unavailability for a remote Engine while ordinary restore stays available', async () => {
    const view = await renderRestore(input => input.mode === 'prepare'
      ? { ok: true, result: { ...prepared(String(input.environmentId), true), evidence: {
          ...prepared(String(input.environmentId), true).evidence,
          snapshotUnavailable: { code: 'restore_snapshot_remote_engine' },
        } } }
      : { ok: true, result: { kind: 'restored', verified: true, nextAction: 'none', evidence: {} } });
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.confirm');
      expect(view.screen.findByTestId('project-deployments.restore.snapshotUnavailable')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.restore.snapshot')).toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.restore.confirm');
      await view.until('project-deployments.restore.result.restored');
      expect(view.observed[1]).not.toHaveProperty('snapshot');
    } finally { view.dispose(); }
  });

  it.each([
    { kind: 'unknown', code: 'restore_snapshot_not_confirmed', continueFails: false },
    { kind: 'failed', code: 'restore_snapshot_not_confirmed', continueFails: false },
    { kind: 'unknown', code: 'native_failed', continueFails: false },
    { kind: 'unknown', code: 'native_failed', continueFails: true },
  ] as const)('reviews $kind snapshot failure $code and its fresh continue choice (fails=$continueFails)', async ({ kind, code, continueFails }) => {
    const offer = {
      managedId: 'managed-database', intentRevision: 1,
      controller: { machineId: 'controller', installationId: 'controller-installation' },
      resource: { contributionRef: { pluginId: 'happier.machine.digitalocean', localId: 'droplet' }, schemaVersion: 1, value: { id: 123 } },
      contribution: { pluginId: 'happier.machine.digitalocean', localId: 'droplet' },
      coverage: { rootDisk: true, attachedVolumes: false },
      cost: { kind: 'billed', source: 'https://docs.digitalocean.com/products/snapshots/details/pricing/' },
      consistency: 'running',
    };
    const view = await renderRestore(input => {
      if (input.mode === 'prepare') {
        const result = prepared(String(input.environmentId), true);
        return { ok: true, result: { ...result, evidence: { ...result.evidence, snapshot: offer } } };
      }
      return input.mode === 'confirm' && input.snapshot === false
        ? continueFails
          ? { ok: false, errorCode: 'restore_failed', details: { snapshot: { kind, code: 'provider_unconfirmed' } } }
          : { ok: true, result: { kind: 'restored', verified: true, nextAction: 'none', evidence: {} } }
        : { ok: false, errorCode: code, details: { snapshot: { kind, code: 'provider_unconfirmed' } } };
    });
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.until('project-deployments.restore.check');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.snapshot');
      expect(view.screen.findByTestId('project-deployments.restore.fact.snapshotCoverage')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.restore.fact.snapshotCost')).not.toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.restore.confirm');
      await view.until('project-deployments.restore.snapshotStopped');
      expect(view.observed).toHaveLength(2);
      expect(view.observed[1]).toMatchObject({ mode: 'confirm', snapshot: true });
      expect(view.screen.findByTestId('project-deployments.restore.result.restored')).toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.restore.continueWithoutSnapshot');
      await view.until(continueFails ? 'project-deployments.restore.refused' : 'project-deployments.restore.result.restored');
      expect(view.observed).toHaveLength(3);
      expect(view.observed[2]).toEqual({ ...view.observed[1], snapshot: false });
      expect(view.screen.findByTestId('project-deployments.restore.continueWithoutSnapshot')).toBeNull();
    } finally { view.dispose(); }
  });

  it('says that the data is saved once the app has stopped, not that it already is or that there is none', async () => {
    const view = await renderRestore(input => {
      const result = prepared(String(input.environmentId), true);
      return { ok: true, result: { ...result, evidence: { ...result.evidence, native: { ...result.evidence.native,
        prepared: { ...result.evidence.native.prepared, steps: [{ id: 'safety', status: 'skipped' }] } } } } };
    });
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.until('project-deployments.restore');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.fact.safety');
      const text = view.screen.getTextContent();
      expect(text).toMatch(/stops the app, saves the current data/i);
      expect(text).not.toMatch(/no data yet|database is empty|current data is saved/i);
    } finally { view.dispose(); }
  });

  it.each([false, true])('shows successful restore and earlier copy cleanup (failed: %s)', async cleanupFailed => {
    const view = await renderRestore(input => input.mode === 'prepare'
      ? { ok: true, result: preparedWithCopies(String(input.environmentId)) }
      : { ok: true, result: { kind: 'restored', verified: false, nextAction: 'installAmcheckAndRunIntegrityCheck',
        integrity: { kind: 'unavailable', reason: 'amcheck_extension_missing', nextAction: 'installAmcheckAndRunIntegrityCheck' }, evidence: {
          replacedCopy: { name: 'happier_2_old' }, earlierCopies: { names: ['happier_1_old'], ...(cleanupFailed ? { failureCause: {
            phase: 'dispatch', errorClass: 'Error', errorCode: 'restore_failed', httpStatus: null,
          } } : {}) } } } });
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.until('project-deployments.restore');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.fact.safety');
      // What is removed afterwards is read before Replace data.
      expect(view.screen.findByTestId('project-deployments.restore.earlierCopies')).not.toBeNull();
      expect(view.screen.getTextContent()).toMatch(/copies kept by the restores of .+ and .+ are removed once the app runs again\. Each holds what the app saved up to that restore/u);
      expect(view.screen.getTextContent()).not.toContain('happier_');
      await view.screen.pressByTestIdAsync('project-deployments.restore.confirm');
      await view.until('project-deployments.restore.result.restored');
      // What the person just read is what the host may remove.
      expect(view.observed.at(-1)).toMatchObject({ mode: 'confirm', earlierCopies: [{ name: 'happier_1_old' }, { name: 'happier_0_old' }] });
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      const card = view.screen.findAllByType(SurfaceStateCard)
        .find(item => item.props.testID === 'project-deployments.restore.result.restored');
      expect(card?.props.kind).toBe(cleanupFailed ? 'warning' : 'success');
      expect(card?.props.diagnosticCode).toBe(cleanupFailed ? 'restore_failed' : undefined);
      expect(card?.props.reason).toContain('amcheck');
      expect(card?.props.reason).not.toContain('administrator');
      expect(card?.props.reason).toContain('until the next restore');
      expect(card?.props.reason).toContain('earlier restores');
      expect(card?.props.reason).not.toContain('happier_');
      const details = 'project-deployments.restore.result.restored-details-toggle';
      if (cleanupFailed) {
        await view.screen.pressByTestIdAsync(details);
        expect(view.screen.getTextContent()).toContain('happier_1_old');
        expect(view.screen.getTextContent()).toContain('restore_failed');
      } else {
        expect(view.screen.findByTestId(details)).toBeNull();
      }
    } finally { view.dispose(); }
  });

  it('discloses both the access warning and the earlier copy cleanup failure after a restore', async () => {
    const view = await renderRestore(input => input.mode === 'prepare'
      ? { ok: true, result: prepared(String(input.environmentId), true) }
      : { ok: true, result: { kind: 'restored', verified: true, nextAction: 'none', evidence: { accessNotRestored: ['analyst: no longer owns its tables'],
        earlierCopies: { names: ['happier_1_old'], failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: null, httpStatus: null } } } } });
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.until('project-deployments.restore');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.fact.safety');
      await view.screen.pressByTestIdAsync('project-deployments.restore.confirm');
      await view.until('project-deployments.restore.result.restored');
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      const card = view.screen.findAllByType(SurfaceStateCard)
        .find(item => item.props.testID === 'project-deployments.restore.result.restored');
      expect(card?.props.kind).toBe('warning');
      expect(card?.props.reason).toMatch(/some logins.*different access/i);
      expect(view.screen.getTextContent()).not.toContain('analyst');
      await view.screen.pressByTestIdAsync('project-deployments.restore.result.restored-details-toggle');
      expect(view.screen.getTextContent()).toContain('analyst: no longer owns its tables');
      expect(view.screen.getTextContent()).toContain('happier_1_old');
      expect(view.screen.getTextContent()).toContain('dispatch');
    } finally { view.dispose(); }
  });

  it('shows omitted project objects from the restored scoped PostgreSQL receipt', async () => {
    const view = await renderRestore(input => {
      const preparation = prepared(String(input.environmentId), true);
      if (input.mode === 'prepare') return { ok: true, result: preparation };
      return { ok: true, result: { kind: 'restored', verified: true, nextAction: 'none',
        evidence: { source: { ...preparation.evidence.native.prepared.source, schemaVersion: 2,
          postgresScope: { includedSchemas: ['public'], includedExtensions: [],
            excludedSchemas: [{ name: 'auth', projectObjectCount: 0 }, { name: 'extensions', projectObjectCount: 3 }] },
        } } } };
    });
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.until('project-deployments.restore');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.fact.safety');
      await view.screen.pressByTestIdAsync('project-deployments.restore.confirm');
      await view.until('project-deployments.restore.result.restored');
      expect(view.screen.getTextContent()).toMatch(/auth, extensions[^0-9]*3 project objects/i);
    } finally { view.dispose(); }
  });

  it('checks the kept backup first, then replaces data with exactly that check and says the code is unchanged', async () => {
    const view = await renderRestore((input) =>
      input.mode === 'prepare'
        ? { ok: true, result: prepared(String(input.environmentId), true) }
        : {
            ok: true,
            result: {
              kind: 'restored',
              verified: true,
              nextAction: 'none',
              evidence: {},
            },
          },
    );
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.until('project-deployments.restore');
      // Nothing runs until the person asks for the check.
      expect(view.observed).toHaveLength(0);
      expect(
        view.screen.findByTestId('project-deployments.restore.confirm'),
      ).toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.fact.safety');
      const operands = {
        environmentId: view.environmentId,
        expectedRevision: 7,
        machineId: 'machine-a',
        installationId: 'installation-a',
        targetLinkId: 'target-link',
        deploymentId: 'deployment-a',
        source: { kind: 'repository', snapshotId },
      };
      expect(view.observed[0]).toEqual({
        ...operands,
        serverId: expect.any(String),
        mode: 'prepare',
      });
      await view.screen.pressByTestIdAsync(
        'project-deployments.restore.confirm',
      );
      await view.until('project-deployments.restore.result.restored');
      // The confirm names the prepared operation and repeats the same operands.
      expect(view.observed).toHaveLength(2);
      expect(view.observed[1]).toEqual({
        ...operands,
        serverId: view.observed[0]!.serverId,
        mode: 'confirm',
        prepareOperationId: 'prepare-op-1',
      });
    } finally {
      view.dispose();
    }
  });

  it('presents a superseded restore as a warning without requesting data recovery', async () => {
    const view = await renderRestore(input => input.mode === 'prepare'
      ? { ok: true, result: prepared(String(input.environmentId), true) }
      : { ok: true, result: { kind: 'superseded', verified: false, nextAction: 'none',
          newerActivation: { deploymentId: 'newer-deployment', revision: 2 }, evidence: {} } });
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.until('project-deployments.restore.check');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.confirm');
      await view.screen.pressByTestIdAsync('project-deployments.restore.confirm');
      await view.until('project-deployments.restore.result.superseded');
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      const result = view.screen.findAllByType(SurfaceStateCard)
        .find(card => card.props.testID === 'project-deployments.restore.result.superseded');
      expect(result?.props.kind).toBe('warning');
      expect(view.screen.getTextContent()).not.toContain('the data needs recovery');
      expect(view.screen.findByTestId('project-deployments.restore.done')).not.toBeNull();
    } finally { view.dispose(); }
  });

  it.each([
    { kind: 'restored', title: 'Data restored. Not running steadily yet: web', kept: 'until the next restore', evidence: { notStarted: ['web'] } },
    { kind: 'rolledBack', title: 'uses its data from before the restore', kept: 'The restored data stays on the server too',
      evidence: { code: 'restore_failed' } },
    { kind: 'restored', title: 'data is restored', kept: 'until the next restore', evidence: {} },
    { kind: 'recoveryRequired', title: 'The restored data stays on the server too', kept: 'The restored data stays on the server too',
      evidence: { code: 'restore_failed' } },
  ] as const)('names the kept copy and what needs a look ($kind)', async ({ kind, title, kept, evidence }) => {
    const opened: string[] = [];
    const view = await renderRestore(input => input.mode === 'prepare'
      ? { ok: true, result: prepared(String(input.environmentId), true) }
      : { ok: true, result: { kind, verified: kind === 'restored', nextAction: 'none',
        evidence: { ...evidence, replacedCopy: { name: 'happier_other_data' } } } },
    'postgres', destination => { opened.push(destination); });
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.until('project-deployments.restore.check');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.confirm');
      await view.screen.pressByTestIdAsync('project-deployments.restore.confirm');
      const card = `project-deployments.restore.result.${kind}`;
      await view.until(card);
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      const shown = view.screen.findAllByType(SurfaceStateCard).find(item => item.props.testID === card);
      if (shown) expect(shown.props.kind).toBe(kind === 'restored' && !('notStarted' in evidence) ? 'success' : 'warning');
      expect(view.screen.getTextContent()).toContain(title);
      expect(view.screen.getTextContent()).toContain(kept);
      const toggle = [`${card}-details-toggle`, `${card}.details`].find(id => view.screen.findByTestId(id));
      if (toggle) await view.screen.pressByTestIdAsync(toggle);
      expect(view.screen.getTextContent()).toContain('happier_other_data');
      await act(async () => { shown?.props.action?.onPress(); });
      expect(opened).toEqual('notStarted' in evidence ? ['logs'] : []);
    } finally { view.dispose(); }
  });

  it('shows the restore steps the owner reported once the restore settles', async () => {
    const view = await renderRestore((input) =>
      input.mode === 'prepare'
        ? { ok: true, result: prepared(String(input.environmentId), true) }
        : {
            ok: true,
            result: {
              kind: 'rolledBack',
              verified: false,
              nextAction: 'none',
              evidence: { code: 'restore_failed', nativeFailure: { exitCode: 1,
                stderr: 'pg_restore: native import failed [REDACTED]', stderrTruncated: false } },
              steps: [
                { id: 'safety', status: 'completed' },
                { id: 'stop', status: 'completed' },
                { id: 'restore', status: 'failed' },
                { id: 'start', status: 'completed' },
              ],
            },
          },
    );
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.until('project-deployments.restore.check');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.confirm');
      // Before anything runs there are no steps to show.
      expect(view.screen.findByTestId('project-deployments.restore.steps')).toBeNull();
      await view.screen.pressByTestIdAsync('project-deployments.restore.confirm');
      await view.until('project-deployments.restore.result.rolledBack');
      expect(view.screen.getTextContent()).not.toContain('pg_restore: native import failed');
      await view.screen.pressByTestIdAsync('project-deployments.restore.result.rolledBack-details-toggle');
      expect(view.screen.getTextContent()).toContain('restore_failed');
      expect(view.screen.getTextContent()).toContain('pg_restore: native import failed [REDACTED]');
      expect(['safety', 'stop', 'restore', 'start'].map((id) =>
        view.screen.findByTestId(`project-deployments.restore.step.${id}`) !== null)).toEqual([true, true, true, true]);
      expect(view.screen.findByTestId('project-deployments.restore.step.health')).toBeNull();
    } finally {
      view.dispose();
    }
  });

  it('leaves out stopping and starting an app that was not running', async () => {
    const view = await renderRestore((input) =>
      input.mode === 'prepare'
        ? { ok: true, result: prepared(String(input.environmentId), true) }
        : { ok: true, result: { kind: 'rolledBack', verified: false, nextAction: 'none', evidence: { code: 'restore_failed' },
          steps: [{ id: 'safety', status: 'completed' }, { id: 'stop', status: 'skipped' },
            { id: 'restore', status: 'failed' }, { id: 'start', status: 'skipped' }] } });
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.until('project-deployments.restore.check');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.confirm');
      await view.screen.pressByTestIdAsync('project-deployments.restore.confirm');
      await view.until('project-deployments.restore.steps');
      expect(['safety', 'stop', 'restore', 'start'].map((id) =>
        view.screen.findByTestId(`project-deployments.restore.step.${id}`) !== null)).toEqual([true, false, true, false]);
    } finally { view.dispose(); }
  });

  it('shows why the archived amcheck extension could not be installed from the retained restore Receipt', async () => {
    const { getActionOperation } = await import('@/sync/ops/actionOperations');
    const { ModalProvider } = await import('@/modal');
    const { showDeploymentRestoreSheet } = await import('./DeploymentRestoreSheet');
    const screen = await renderScreen(<ModalProvider><></></ModalProvider>);
    const serverId = 'home';
    const machineId = 'machine-a';
    const environmentId = 'environment-staging';
    const actionId = DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1;
    const outputSchema = DeploymentActionOutputSchemasV1[actionId];
    let confirmReceipt: Promise<unknown> | undefined;

    await act(async () => showDeploymentRestoreSheet({
      serverId, name: 'Staging', machine: 'Data Machine',
      backup: { deploymentId: 'deployment-a', restoreBackupId: snapshotId, takenAtMs: Date.parse('2026-11-01T12:00:00Z'),
        service: 'postgres', database: 'shop', versionLabel: null },
      operands: { environmentId, expectedRevision: 7, machineId, installationId: 'installation-a',
        targetLinkId: 'target-link', deploymentId: 'deployment-a', source: { kind: 'repository', snapshotId } },
      restore: async (input, context) => {
        if (input.mode === 'prepare') return outputSchema.parse(prepared(environmentId, true));
        const requestId = readDeploymentActionOperationRequestIdV1(actionId, { ...input, serverId })
          ?? context?.actionRequestId ?? 'retained-restore-request';
        const receipt = getActionOperation({
          serverId, machineId, operationId: 'retained-restore', waitForTerminal: true,
          // The Machine wire response is the only substituted part of the Receipt read.
          rpc: (async ({ method, payload }) => {
            expect(method).toBe(ACTION_OPERATION_RPC_METHODS_V2.get);
            expect(payload).toEqual({ operationId: 'retained-restore', waitForTerminal: true });
            return { kind: 'found', operation: {
              version: 1, operationId: 'retained-restore', revision: 2, actionId, requestId,
              state: 'succeeded', scope: { accountId: 'account-owner', machineId }, title: 'Restore database',
              createdAt: 1, startedAt: 1, settledAt: 2, cancellation: 'supported',
              result: { kind: 'notActivated', verified: false, nextAction: 'none', steps: [{ id: 'restore', status: 'failed' }],
                evidence: { code: 'restore_failed', failureCause: { phase: 'restore.import', errorClass: 'Error',
                  errorCode: 'restore_failed', httpStatus: null, nativeErrorReason: 'postgresql_amcheck_create_denied' },
                  nativeFailure: { exitCode: 1, stderr: 'pg_restore: rejected CREATE EXTENSION amcheck', stderrTruncated: false } },
              },
            } };
          }) as import('@/sync/ops/actionOperations').ActionOperationRpc,
        }).then(read => {
          const terminal = read.kind === 'found' ? readActionOperationTerminalResultV1(read.operation) : null;
          if (!terminal?.ok) throw new Error('Expected the retained restore result');
          return outputSchema.parse(terminal.result);
        });
        confirmReceipt = receipt;
        return receipt;
      },
      onApproval: () => {},
    }));
    await screen.pressByTestIdAsync('project-deployments.restore.check');
    await vi.waitFor(() => expect(screen.findByTestId('project-deployments.restore.confirm')).not.toBeNull(), { timeout: 5000 });
    await screen.pressByTestIdAsync('project-deployments.restore.confirm');
    expect(confirmReceipt).toBeDefined();
    await act(async () => { await confirmReceipt; });
    expect(screen.findByTestId('project-deployments.restore.result.notActivated')?.props.accessibilityRole).toBe('alert');

    const summary = screen.getTextContent();
    const reason = 'The backup includes the PostgreSQL extension amcheck, which this database’s role cannot create.';
    expect(summary).toContain('Restore failed. Your data is unchanged.');
    expect(summary).not.toContain('the data needs recovery');
    expect(summary.split(reason)).toHaveLength(2);
    expect(summary).toContain('Restore to a PostgreSQL destination where an administrator can install amcheck');
    expect(summary).toContain('ask your administrator to grant the required access');
    expect(summary).not.toContain('pg_restore:');
  });

  it('shows the typed restore refusal before opening Technical details', async () => {
    const view = await renderRestore(() => ({ ok: false, errorCode: 'secret_missing' }));
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      const choice = `project-deployments.restore.choice.${snapshotId}`;
      await view.until(choice);
      await view.screen.pressByTestIdAsync(choice);
      await view.until('project-deployments.restore.check');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.refused');
      expect(view.screen.getTextContent()).toContain('A required secret is missing');
    } finally { view.dispose(); }
  });

  it.each(['backup_repository_missing', 'vault_quota_exceeded', 'vault_entitlement_required', 'vault_unavailable'])(
    'opens backup setup from the %s restore refusal', async errorCode => {
    const recovery = vi.fn();
    const view = await renderRestore(() => ({ ok: false, errorCode }), 'postgres', recovery);
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.until('project-deployments.restore.check');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.refused');
      const { readDeploymentFailureRecoveryText } = await import('./deploymentRecoveryText');
      const { remedy, nextAction } = readDeploymentFailureRecoveryText(errorCode);
      expect(view.screen.getTextContent()).toContain(remedy);
      await view.screen.pressByTestIdAsync('project-deployments.restore.refused-action');
      expect(nextAction.destination).toBe('backupSetup');
      expect(recovery).toHaveBeenCalledWith('backupSetup', { resumeRestore: expect.any(Function) });
    } finally { view.dispose(); }
  });

  it('checks and confirms the selected scheduled restore point after replacing its safety backup destination', async () => {
    const source = { id: '1'.repeat(64), time: '2026-11-02T12:00:00Z', operation: 'scheduled-source' };
    const recent = { id: '2'.repeat(64), time: '2026-11-03T12:00:00Z', operation: 'scheduled-recent' };
    const safety = { id: '3'.repeat(64), time: '2026-11-04T12:00:00Z', operation: 'safety-backup' };
    const exactSource = { kind: 'repository', snapshotId: source.id, backupOperationId: source.operation };
    let setup: { destination: DeploymentFailureRecoveryDestinationV1; at?: DeploymentRecoveryTarget } | undefined;
    const configuredRevision = 8;
    let configured = false;
    const view = await renderRestore(input => {
      if (!configured) return { ok: false, errorCode: 'vault_quota_exceeded' };
      if (input.expectedRevision !== configuredRevision) return { ok: false, errorCode: 'stale_input' };
      if (input.mode === 'confirm') return { ok: true, result: { kind: 'restored', verified: true, nextAction: 'none', evidence: {} } };
      const result = prepared(input.environmentId, true);
      const native = result.evidence.native;
      return { ok: true, result: { ...result, evidence: { ...result.evidence, native: {
        configuration: { ...native.configuration, configRevision: 2 },
        prepared: { ...native.prepared, source: manifest(input.environmentId, source.id, source.time),
          destination: { ...native.prepared.destination, revision: configuredRevision } },
      } } } };
    }, 'postgres', (destination, at) => { setup = { destination, at }; }, undefined, undefined, undefined, undefined, () => configured
      ? { repository: 'b'.repeat(64), snapshots: [safety] }
      : { repository: 'a'.repeat(64), snapshots: [recent, source] });
    try {
      const prefix = 'project-deployments.restore';
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`${prefix}.choice.${source.id}`);
      expect(view.screen.findByTestId(`${prefix}.choice.${recent.id}`)).not.toBeNull();
      await view.screen.pressByTestIdAsync(`${prefix}.choice.${source.id}`);
      await view.screen.pressByTestIdAsync(`${prefix}.check`);
      await view.until(`${prefix}.refused-action`);
      expect(view.observed[0]).toMatchObject({ mode: 'prepare', source: exactSource });
      await view.screen.pressByTestIdAsync(`${prefix}.refused-action`);
      expect(setup?.destination).toBe('backupSetup');
      expect(view.screen.findByTestId(`${prefix}.check`)).toBeNull();

      // The settings route closes after saving the different repository.
      configured = true;
      const resume = setup?.at?.resumeRestore;
      if (typeof resume === 'function') await act(async () => resume(configuredRevision));
      else await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`${prefix}.check`);
      expect(view.screen.findByTestId(`${prefix}.check`), 'The selected restore point survives backup setup').not.toBeNull();
      expect(view.observed).toHaveLength(1);
      await view.screen.pressByTestIdAsync(`${prefix}.check`);
      await view.until(`${prefix}.confirm`);
      await view.screen.pressByTestIdAsync(`${prefix}.confirm`);
      await view.until(`${prefix}.result.restored`);
      expect(view.observed.slice(1)).toMatchObject([
        { mode: 'prepare', source: exactSource, expectedRevision: configuredRevision },
        { mode: 'confirm', source: exactSource, expectedRevision: configuredRevision, prepareOperationId: 'prepare-op-1' },
      ]);
    } finally { view.dispose(); }
  });

  it('leads to Deploy when the saved changes have to be deployed before a restore', async () => {
    const recovery = vi.fn();
    const view = await renderRestore(() => ({ ok: false, errorCode: 'required_fact_unavailable',
      details: { requiredFact: 'servingReleaseVariables' } }), 'postgres', recovery);
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      const choice = `project-deployments.restore.choice.${snapshotId}`;
      await view.until(choice);
      await view.screen.pressByTestIdAsync(choice);
      await view.until('project-deployments.restore.check');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.refused');
      expect(view.screen.getTextContent()).toContain('Deploy the saved changes first.');
      await view.screen.pressByTestIdAsync('project-deployments.restore.refused-action');
      expect(recovery).toHaveBeenCalledWith('deploy');
      expect(view.screen.findByTestId('project-deployments.restore.refused')).toBeNull();
    } finally { view.dispose(); }
  });

  it('explains why the database cannot be backed up first and opens the existing copy flow', async () => {
    const copyLatestBackup = vi.fn();
    const view = await renderRestore(() => ({ ok: false, errorCode: 'restore_destination_not_running' }),
      'postgres', undefined, copyLatestBackup);
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      const choice = `project-deployments.restore.choice.${snapshotId}`;
      await view.until(choice);
      await view.screen.pressByTestIdAsync(choice);
      await view.until('project-deployments.restore.check');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.refused');
      expect(view.screen.getTextContent()).toContain("The database isn't running, so Happier can't save its current data first.");
      await view.screen.pressByTestIdAsync('project-deployments.restore.refused-action');
      expect(copyLatestBackup).toHaveBeenCalledExactlyOnceWith(expect.anything(), { service: 'postgres', snapshotId });
    } finally { view.dispose(); }
  });

  it('does not offer a new copy from the data an earlier restore kept', async () => {
    const view = await renderRestore(() => ({ ok: false, errorCode: 'restore_destination_not_running' }),
      'postgres', undefined, vi.fn(), true);
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      const choice = `project-deployments.restore.choice.${'9'.repeat(64)}`;
      await view.until(choice);
      await vi.waitFor(() => expect(view.screen.getTextContent()).toContain('Kept before a restore'));
      await view.screen.pressByTestIdAsync(choice);
      await view.until('project-deployments.restore.check');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.refused');
      expect(view.screen.findByTestId('project-deployments.restore.refused-action')).toBeNull();
    } finally { view.dispose(); }
  });

  it.each(['restore_prepare_required', 'artifact_read_unavailable', 'deployment_operation_not_started'])(
    'checks again after %s instead of replaying the failed confirmation', async (errorCode) => {
    let preparation = 0;
    const view = await renderRestore((input) => {
      if (input.mode === 'prepare') {
        preparation += 1;
        return { ok: true, result: { ...prepared(String(input.environmentId), false), operationId: `prepare-op-${preparation}` } };
      }
      return preparation === 1 ? { ok: false, errorCode,
        ...(errorCode === 'artifact_read_unavailable' ? { failureCause: {
          phase: 'home.database.transaction', errorClass: 'HttpStatusError',
          errorCode: 'database_connection_unavailable', httpStatus: 503,
        } } : {}) }
        : { ok: true, result: { kind: 'restored', verified: true, nextAction: 'none', evidence: {} } };
    });
    try {
      await view.until(restoreOpener);
      await view.screen.pressByTestIdAsync(restoreOpener);
      await view.until(`project-deployments.restore.choice.${snapshotId}`);
      await view.screen.pressByTestIdAsync(`project-deployments.restore.choice.${snapshotId}`);
      await view.until('project-deployments.restore.check');
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.confirm');
      await view.screen.pressByTestIdAsync(
        'project-deployments.restore.confirm',
      );
      await view.until('project-deployments.restore.refused');
      expect(
        view.screen.findByTestId('project-deployments.restore.confirm'),
      ).toBeNull();
      expect(
        view.screen.findByTestId('project-deployments.restore.check'),
      ).not.toBeNull();
      if (errorCode === 'deployment_operation_not_started') {
        const { readDeploymentFailureRecoveryText } = await import('./deploymentRecoveryText');
        const { remedy, nextAction } = readDeploymentFailureRecoveryText(errorCode);
        expect(view.screen.getTextContent()).toContain(remedy);
        expect(view.screen.getTextContent()).toContain(nextAction.label);
      }
      if (errorCode === 'artifact_read_unavailable') {
        await view.screen.pressByTestIdAsync('project-deployments.restore.refused-details-toggle');
        expect(view.screen.getTextContent()).toContain('home.database.transaction');
        expect(view.screen.getTextContent()).toContain('database_connection_unavailable');
      }
      expect(view.observed.map((input) => input.mode)).toEqual([
        'prepare',
        'confirm',
      ]);
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.confirm');
      await view.screen.pressByTestIdAsync('project-deployments.restore.confirm');
      await view.until('project-deployments.restore.result.restored');
      expect(view.observed.map((input) => input.mode)).toEqual(['prepare', 'confirm', 'prepare', 'confirm']);
      expect(view.observed[1]).toMatchObject({ prepareOperationId: 'prepare-op-1' });
      expect(view.observed[3]).toMatchObject({ prepareOperationId: 'prepare-op-2' });
    } finally {
      view.dispose();
    }
  });
  it('restores the selected MySQL Run into a fresh private database and shows the recovered target', async () => {
    const view = await renderRestore(input => {
      const fixture = createDeploymentMysqlRestoreFixture(input.environmentId, snapshotId, snapshotTime);
      return { ok: true, result: input.mode === 'prepare' ? fixture.prepared() : fixture.restored() };
    }, 'mysql');
    try {
      await view.until(restoreOpener);
      expect(view.screen.findByTestId(restoreOpener), view.screen.getTextContent()).not.toBeNull();
      await view.screen.pressByTestIdAsync(restoreOpener);
      const choice = `project-deployments.restore.choice.${snapshotId}`;
      await view.until(choice);
      expect(view.screen.findByTestId('project-deployments.restore.upload')).toBeNull();
      await view.screen.pressByTestIdAsync(choice);
      await view.screen.pressByTestIdAsync('project-deployments.restore.check');
      await view.until('project-deployments.restore.confirm');
      const selected = {
        source: { kind: 'repository', snapshotId, backupOperationId: 'mysql-backup-run' },
        destination: { kind: 'freshDatabase', service: 'mysql', database: 'shop' },
      };
      expect(view.observed[0]).toMatchObject({ mode: 'prepare', ...selected });
      expect(view.screen.findByTestId('project-deployments.restore.fact.safety')).toBeNull();
      expect(view.screen.getTextContent()).toContain('shop-recovery');
      expect(view.screen.getTextContent()).toContain('Restore backup');
      await view.screen.pressByTestIdAsync('project-deployments.restore.confirm');
      await view.until('project-deployments.restore.result.restored');
      expect(view.observed[1]).toMatchObject({ mode: 'confirm', prepareOperationId: 'prepare-op-1', ...selected });
      expect(view.screen.getTextContent()).toContain('shop-recovery');
    } finally {
      view.dispose();
    }
  });
});

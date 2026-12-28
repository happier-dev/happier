import { expect, it } from 'vitest';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentBackupRunReceiptSchema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentBackupReceiptV1 } from '@happier-dev/deployments/contracts/v1';
import { projectDeploymentBackupFailureResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { readOrCreateInstallationIdentitySync } from '@/daemon/identity/store';
import { createDeploymentBackupActionForHost } from './backups';
import { createDeploymentRestoreActionForHost } from './restore';

const manifest = (id: string, time: string) => ({ schemaVersion: 1 as const, environmentId: 'environment', sourceId: 'db-data',
  kind: 'volume' as const, configRevision: 1, repositoryId: 'a'.repeat(64),
  snapshot: { snapshotId: id.repeat(64), treeId: 'd'.repeat(64), hostname: 'host', time, paths: ['/source'], tags: [] },
  totalBytesProcessed: 10, totalFilesProcessed: 1 });

it('offers the copy a restore saved first as a restore point, and restores exactly that copy', async () => {
  const { installationId } = readOrCreateInstallationIdentitySync();
  const target = { serverId: 'home', environmentId: 'environment', machineId: 'machine', installationId,
    targetLinkId: 'runtime', deploymentId: 'deployment', expectedRevision: 1 };
  const configuration = { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'folder' }, occurrenceId: 'storage',
    config: {}, credentialBindings: [], sources: [{ kind: 'volume', sourceId: 'db-data', service: 'db', volume: 'data', consistency: 'stopDuringCopy' }],
    ownership: { environmentId: 'environment', prefix: 'environment' }, retention: { kind: 'keepEverything' } };
  const scheduled = manifest('b', '2026-12-24T03:12:00Z');
  const safety = manifest('c', '2026-12-24T03:36:00Z');
  const store = createActionOperationStore();
  const prepare = { ...target, mode: 'prepare' as const, source: { kind: 'repository' as const, snapshotId: scheduled.snapshot.snapshotId } };
  const destination = { adapter: 'volume-v1', service: 'db', volume: 'data', environmentId: 'environment', revision: 1,
    currentVolume: 'current', stagingVolume: 'staging', hasMeaningfulData: true, writerServices: ['db'], runningServices: ['db'] };
  const begin = (operationId: string, input: unknown) => store.create({ operationId, scope: { accountId: 'account', machineId: 'machine' },
    actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, title: 'Restore', cancellation: 'unsupported', inputIdentity: JSON.stringify(input) });
  begin('first-check', prepare);
  store.succeed('first-check', { kind: 'prepared', operationId: 'first-check', evidence: { input: prepare, native: { configuration, prepared: {
    kind: 'prepared', operationId: 'first-check', source: scheduled, sourceFormat: 'volume', repository: { repository: '/repository' }, destination,
  } } } });
  begin('first-restore', { ...prepare, mode: 'confirm', prepareOperationId: 'first-check' });
  store.succeed('first-restore', { kind: 'restored', verified: true, nextAction: 'none', evidence: { source: scheduled, destination,
    // Another service wasn't running when this copy was saved; the copy of the replaced data is still complete.
    safetyBackup: { kind: 'verified', manifests: [safety], missingServices: ['cache'] },
  } });
  const host = { serverId: 'home', machineId: 'machine', assertCurrent: async () => {},
    readBackupOperations: async () => store.readDeploymentBackupOperations({ accountId: 'account', machineId: 'machine' }, target) };
  const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', serverId: 'home', runtimeAccountId: 'account' };

  // The native backup and restore calls are the operating-system boundary; they receive what the owner selected.
  let offered: readonly { backupOperationId: string; manifest: unknown }[] = [];
  const backups = createDeploymentBackupActionForHost({ ...host, backup: async request => {
    if (request.actionId === 'deployments.backups.inventory') offered = request.verificationEvidence ?? [];
    return { kind: 'inventory', environmentId: 'environment', configRevision: 1, repositoryId: 'a'.repeat(64), snapshots: [
      { snapshot: safety.snapshot, source: { sourceId: safety.sourceId, kind: safety.kind },
        verification: { kind: 'verified', backupOperationId: 'first-restore', configRevision: 1 } },
      { snapshot: scheduled.snapshot, source: { sourceId: scheduled.sourceId, kind: scheduled.kind },
        verification: { kind: 'unknown', reason: 'captureReceiptUnavailable' } },
    ] };
  } });
  const inventory = await backups('deployments.backups.inventory', { ...target, configRevision: 1 }, context);
  expect(inventory).toMatchObject({ snapshots: [
    { verification: { kind: 'verified', fromRestore: true } },
    { verification: { kind: 'unknown' } },
  ] });
  expect(offered).toMatchObject([{ backupOperationId: 'first-restore', manifest: safety }]);

  let restored: unknown;
  const restore = createDeploymentRestoreActionForHost({ ...host, restore: async request => {
    restored = request.backup;
    throw new Error('native boundary');
  } });
  await restore({ ...prepare, source: { kind: 'repository', snapshotId: safety.snapshot.snapshotId, backupOperationId: 'first-restore' } },
    { ...context, operationAcceptance: { actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, operationId: 'way-back', accept() {} } });
  // Going back leaves every kept copy: the first restore's holds what was written after this one.
  expect(restored).toEqual({ manifest: safety, fromRestore: true });

  // The App puts that same copy into a duplicated Environment, also one on another Machine that only gets the receipt.
  const [first] = store.readDeploymentBackupOperations({ accountId: 'account', machineId: 'machine' }, target)
    .filter(({ snapshot }) => snapshot.operationId === 'first-restore');
  expect(DeploymentBackupRunReceiptSchema.parse(readDeploymentBackupReceiptV1(first!.snapshot)))
    .toMatchObject({ operationId: 'first-restore', manifests: [safety] });

  // A copy that couldn't include the data about to be replaced stops the restore, and the kept result names the service.
  const refused = await createDeploymentRestoreActionForHost({ ...host, restore: async () => { throw Object.assign(new Error('x'), {
    code: 'backup_source_not_running', details: { missingServices: ['db'], steps: [{ id: 'safety', status: 'failed' }] } }); } })(prepare,
    { ...context, operationAcceptance: { actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, operationId: 'refused', accept() {} } });
  expect(refused).toMatchObject({ ok: false, errorCode: 'backup_source_not_running' });
  expect(projectDeploymentBackupFailureResultV1(DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, 'backup_source_not_running',
    'details' in refused ? refused.details : undefined)).toEqual({ steps: [{ id: 'safety', status: 'failed' }], missingServices: ['db'] });

  // Whoever approves "Replace data" reads which kept copy it removes.
  const reviewed = { ...prepare, source: prepare.source, mode: 'confirm' as const, prepareOperationId: 'first-check' };
  const operation = store.readDeploymentBackupOperations({ accountId: 'account', machineId: 'machine' }, target)
    .find(({ snapshot }) => snapshot.operationId === 'first-check')!.snapshot;
  const announced = structuredClone(operation) as typeof operation & { result: { evidence: { native: { prepared: { earlierCopies?: unknown } } } } };
  announced.result.evidence.native.prepared.earlierCopies = [{ name: 'happier_1_old', restoredAt: '2026-12-01T10:00:00.000Z' }];
  const confirming = (snapshot: typeof operation) => createDeploymentRestoreActionForHost({ ...host,
    readPreparation: async () => snapshot, restore: async () => { throw new Error('native boundary'); } });
  const { earlierCopies } = announced.result.evidence.native.prepared;
  // The stored list goes into the reviewed input; one the caller supplies never does.
  const supplied = { ...reviewed, earlierCopies: [{ name: 'happier_9_old', restoredAt: '2026-12-02T10:00:00.000Z' }] };
  expect(await confirming(announced).prepare({ input: supplied, context })).toMatchObject({ input: { earlierCopies } });
  expect(await confirming(operation).prepare({ input: supplied, context })).not.toHaveProperty('input.earlierCopies');

  // The copy is a way back, not a backup someone made: health and "last good backup" stay as they were.
  const history = await backups('deployments.backups.history', { ...target, configRevision: 1 }, context);
  expect(history).toMatchObject({ kind: 'history', history: { entries: [] } });
  expect(history).not.toHaveProperty('lastSuccessfulBackup');

  // A restore that broke off left damaged data behind, so retention keeps the only good copy. A finished one's may go.
  const record = (operationId: string, actionId: string, input: unknown, result: unknown) => {
    store.create({ operationId, scope: { accountId: 'account', machineId: 'machine' }, actionId, title: 'Backup',
      cancellation: 'unsupported', inputIdentity: JSON.stringify(input) });
    store.succeed(operationId, result);
  };
  const lastGood = manifest('e', '2026-12-25T03:12:00Z');
  record('scheduled', 'deployments.backups.run', { ...target, configRevision: 1 },
    { kind: 'verified', operationId: 'scheduled', manifests: [scheduled] });
  const checked = { backupOperationId: 'scheduled', snapshotId: scheduled.snapshot.snapshotId, level: 'manifestReadBack', configRevision: 1 };
  record('checked', 'deployments.backups.verify', { ...target, ...checked }, { kind: 'verified', verified: true, operationId: 'checked',
    environmentId: 'environment', repositoryId: scheduled.repositoryId, ...checked });
  record('broken-off', DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, { ...prepare, mode: 'confirm', prepareOperationId: 'second-check' },
    { kind: 'recoveryRequired', verified: false, nextAction: 'checkServiceHealth', evidence: { source: scheduled, destination,
      safetyBackup: { kind: 'verified', manifests: [lastGood] } } });
  let kept: readonly string[] | undefined;
  await createDeploymentBackupActionForHost({ ...host, backup: async request => {
    if (request.actionId === 'deployments.backups.prune') kept = request.protectedSnapshotIds;
    throw new Error('native boundary');
  } })('deployments.backups.prune', { ...target, configRevision: 1, retention: { kind: 'keep', last: 1 } },
    { ...context, operationAcceptance: { actionId: 'deployments.backups.prune', operationId: 'prune', accept() {} } });
  expect(kept).toContain(lastGood.snapshot.snapshotId);
  expect(kept).not.toContain(safety.snapshot.snapshotId);
});

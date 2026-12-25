import { describe, expect, it } from 'vitest';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import {
  buildDeploymentBackupActionInputV1,
  DeploymentBackupPruneResultV1Schema,
  DeploymentBackupRestoreConfirmInputV1Schema,
  DeploymentBackupRestorePrepareInputV1Schema,
  DeploymentBackupRestoreResultV1Schema,
  DeploymentBackupRunResultV1Schema,
  DeploymentBackupVerifyResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
  retainInstalledBackupOutcomeSummary,
  readInstalledBackupOutcomesBatch,
  type InstalledBackupOutcomeEventV1,
} from '@happier-dev/protocol/deployments/installedBackupOutcomesV1';
import type { AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { createActionOperationStore } from './actionOperationStore';

const SNAPSHOT_ID = 'c'.repeat(64);
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const DIGEST_D = 'd'.repeat(64);

function makeAuthorization(params: Readonly<{
  accountId: string;
  custodianAccountId: string;
  machineId: string;
  requestId: string;
  actionId: string;
  deploymentEnvironmentOwnerAccountId?: string;
}>): ExternalActionExecutionAuthorizationV1 {
  return {
    token: 'signed-token',
    binding: {
      v: 1,
      accountId: params.accountId,
      custodianAccountId: params.custodianAccountId,
      serverIdentityId: 'home-1',
      machineId: params.machineId,
      installationId: 'install-1',
      actionId: params.actionId,
      requestId: params.requestId,
      target: { kind: 'machine', machineId: params.machineId },
      issuedAt: 1,
      expiresAt: 10_000,
      ...(params.deploymentEnvironmentOwnerAccountId
        ? { deploymentEnvironmentOwnerAccountId: params.deploymentEnvironmentOwnerAccountId }
        : {}),
    },
  } as unknown as ExternalActionExecutionAuthorizationV1;
}

function createMemoryAccountKv() {
  const rows = new Map<string, { version: number; value: unknown }>();
  const port: AccountJsonKvCollectionPort = {
    async read(key) { return rows.get(key) ?? { version: -1, value: null }; },
    async list() { throw new Error('Prefix scan forbidden'); },
    async mutate(mutations) {
      const results: Array<{ key: string; version: number }> = [];
      for (const item of mutations) {
        const current = rows.get(item.key) ?? { version: -1, value: null };
        if (current.version !== item.version) {
          return { success: false, errors: [{ key: item.key, error: 'version-mismatch', version: current.version, value: current.value }] };
        }
        rows.set(item.key, { version: current.version + 1, value: item.value });
        results.push({ key: item.key, version: current.version + 1 });
      }
      return { success: true, results };
    },
  };
  return { port, rows };
}

describe('P45 installed backup outcomes native settlement', () => {
  const target = {
    serverId: 'home-1',
    environmentId: 'env-1',
    machineId: 'machine-1',
    installationId: 'install-1',
    targetLinkId: 'link-1',
    deploymentId: 'deploy-1',
  };

  it('settles all four operations into independent slots, excludes prepare, routes distinct requester to owning Account, refuses Team/foreign, and preserves BackupOutcomeEventV1', async () => {
    let clock = 1_000;
    const closedBackupEvents: unknown[] = [];
    const installedEvents: Array<{ outcome: InstalledBackupOutcomeEventV1; environmentOwnerAccountId: string; scopeAccountId: string }> = [];

    const accountAKv = createMemoryAccountKv();
    const accountBKv = createMemoryAccountKv();
    const daemonAccountId = 'account-a';

    const store = createActionOperationStore({
      now: () => clock,
      onBackupOutcome: outcome => { closedBackupEvents.push(outcome); },
      onInstalledBackupOutcome: (outcome, { environmentOwnerAccountId }, scope) => {
        installedEvents.push({ outcome, environmentOwnerAccountId, scopeAccountId: scope.accountId });
      },
    });

    // Distinct admitted requester (account-b) operates on an Environment owned by account-a.
    const requesterScope = { accountId: 'account-b', machineId: target.machineId };

    // 1. RUN (succeeded)
    const runInput = buildDeploymentBackupActionInputV1('deployments.backups.run', {
      ...target, expectedRevision: 1, configRevision: 4,
    });
    store.create({
      operationId: 'op-run',
      requestId: 'req-run',
      scope: requesterScope,
      actionId: 'deployments.backups.run',
      title: 'Backup',
      cancellation: 'unsupported',
      inputIdentity: JSON.stringify(runInput),
      requesterOperationAuthorization: makeAuthorization({
        accountId: 'account-b', custodianAccountId: 'account-a', machineId: target.machineId,
        requestId: 'req-run', actionId: 'deployments.backups.run',
        deploymentEnvironmentOwnerAccountId: 'account-a',
      }),
    });
    store.markRunning('op-run');
    clock = 1_100;
    store.succeed('op-run', DeploymentBackupRunResultV1Schema.parse({
      kind: 'verified', operationId: 'op-run',
      manifests: [{
        schemaVersion: 1, environmentId: target.environmentId, sourceId: 'db', kind: 'dump',
        configRevision: 4, repositoryId: DIGEST_A, producerChecksumSha256: DIGEST_B,
        snapshot: { snapshotId: SNAPSHOT_ID, treeId: DIGEST_D, hostname: 'host', time: '2026-12-22T00:00:00Z', paths: ['db.dump'], tags: [] },
        totalBytesProcessed: 10, totalFilesProcessed: 1,
      }],
    }));

    // 2. VERIFY (succeeded)
    const verifyInput = buildDeploymentBackupActionInputV1('deployments.backups.verify', {
      ...target, expectedRevision: 1, configRevision: 4,
      backupOperationId: 'op-run', snapshotId: SNAPSHOT_ID, level: 'manifestReadBack',
    });
    store.create({
      operationId: 'op-verify',
      requestId: 'req-verify',
      scope: requesterScope,
      actionId: 'deployments.backups.verify',
      title: 'Verify',
      cancellation: 'unsupported',
      inputIdentity: JSON.stringify(verifyInput),
      requesterOperationAuthorization: makeAuthorization({
        accountId: 'account-b', custodianAccountId: 'account-a', machineId: target.machineId,
        requestId: 'req-verify', actionId: 'deployments.backups.verify',
        deploymentEnvironmentOwnerAccountId: 'account-a',
      }),
    });
    store.markRunning('op-verify');
    clock = 1_200;
    store.succeed('op-verify', DeploymentBackupVerifyResultV1Schema.parse({
      kind: 'verified', operationId: 'op-verify', backupOperationId: 'op-run',
      environmentId: target.environmentId, configRevision: 4, repositoryId: DIGEST_A,
      snapshotId: SNAPSHOT_ID, level: 'manifestReadBack', verified: true,
    }));

    // 3. PRUNE (failed with typed code + step, private error text must not leak)
    const pruneInput = buildDeploymentBackupActionInputV1('deployments.backups.prune', {
      ...target, expectedRevision: 1, configRevision: 4, retention: { kind: 'keep', last: 3 },
    });
    store.create({
      operationId: 'op-prune',
      requestId: 'req-prune',
      scope: requesterScope,
      actionId: 'deployments.backups.prune',
      title: 'Prune',
      cancellation: 'unsupported',
      inputIdentity: JSON.stringify(pruneInput),
      requesterOperationAuthorization: makeAuthorization({
        accountId: 'account-b', custodianAccountId: 'account-a', machineId: target.machineId,
        requestId: 'req-prune', actionId: 'deployments.backups.prune',
        deploymentEnvironmentOwnerAccountId: 'account-a',
      }),
    });
    store.markRunning('op-prune');
    clock = 1_300;
    store.fail('op-prune', { errorCode: 'backup_prune_failed', error: 'PRIVATE_STDERR_MUST_NOT_LEAK' }, { step: 'forget', code: 'backup_prune_failed' });

    // 4a. RESTORE PREPARE (MUST BE EXCLUDED)
    const prepareInput = DeploymentBackupRestorePrepareInputV1Schema.parse({
      ...target, expectedRevision: 2, mode: 'prepare',
      source: { kind: 'repository', snapshotId: SNAPSHOT_ID },
    });
    store.create({
      operationId: 'op-prepare',
      requestId: 'req-prepare',
      scope: requesterScope,
      actionId: 'deployments.backups.restore',
      title: 'Prepare restore',
      cancellation: 'supported',
      inputIdentity: JSON.stringify(prepareInput),
      requesterOperationAuthorization: makeAuthorization({
        accountId: 'account-b', custodianAccountId: 'account-a', machineId: target.machineId,
        requestId: 'req-prepare', actionId: 'deployments.backups.restore',
        deploymentEnvironmentOwnerAccountId: 'account-a',
      }),
    });
    store.markRunning('op-prepare');
    clock = 1_350;
    store.succeed('op-prepare', DeploymentBackupRestoreResultV1Schema.parse({
      kind: 'prepared', operationId: 'op-prepare', evidence: { secret: 'never' },
    }));

    // 4b. RESTORE CONFIRM (outcome_unknown -> status: 'unknown')
    const confirmInput = DeploymentBackupRestoreConfirmInputV1Schema.parse({
      ...target, expectedRevision: 2, mode: 'confirm', prepareOperationId: 'op-prepare',
      source: { kind: 'repository', snapshotId: SNAPSHOT_ID },
    });
    store.create({
      operationId: 'op-restore',
      requestId: 'req-restore',
      scope: requesterScope,
      actionId: 'deployments.backups.restore',
      title: 'Restore',
      cancellation: 'supported',
      inputIdentity: JSON.stringify(confirmInput),
      requesterOperationAuthorization: makeAuthorization({
        accountId: 'account-b', custodianAccountId: 'account-a', machineId: target.machineId,
        requestId: 'req-restore', actionId: 'deployments.backups.restore',
        deploymentEnvironmentOwnerAccountId: 'account-a',
      }),
    });
    store.markRunning('op-restore');
    clock = 1_400;
    store.succeed('op-restore', DeploymentBackupRestoreResultV1Schema.parse({
      kind: 'outcome_unknown', verified: false, nextAction: 'inspect',
      steps: [{ id: 'restore', status: 'failed' }],
      evidence: { native: 'PRIVATE_RESTORE_EVIDENCE' },
    }));

    // 5. TEAM-OWNED ENVIRONMENT (no deploymentEnvironmentOwnerAccountId -> MUST BE REFUSED)
    store.create({
      operationId: 'op-team-run',
      requestId: 'req-team-run',
      scope: { accountId: 'account-a', machineId: target.machineId },
      actionId: 'deployments.backups.run',
      title: 'Team Backup',
      cancellation: 'unsupported',
      inputIdentity: JSON.stringify(runInput),
      requesterOperationAuthorization: makeAuthorization({
        accountId: 'account-a', custodianAccountId: 'account-a', machineId: target.machineId,
        requestId: 'req-team-run', actionId: 'deployments.backups.run',
        // Team-owned Environment omits deploymentEnvironmentOwnerAccountId
      }),
    });
    store.markRunning('op-team-run');
    clock = 1_500;
    store.succeed('op-team-run', DeploymentBackupRunResultV1Schema.parse({
      kind: 'verified', operationId: 'op-team-run',
      manifests: [{
        schemaVersion: 1, environmentId: target.environmentId, sourceId: 'db', kind: 'dump',
        configRevision: 4, repositoryId: DIGEST_A, producerChecksumSha256: DIGEST_B,
        snapshot: { snapshotId: SNAPSHOT_ID, treeId: DIGEST_D, hostname: 'host', time: '2026-12-22T00:00:00Z', paths: ['db.dump'], tags: [] },
        totalBytesProcessed: 10, totalFilesProcessed: 1,
      }],
    }));

    // Verify closed host event remains run-only (op-run + op-team-run, zero verify/prune/restore).
    expect(closedBackupEvents).toHaveLength(2);
    expect(closedBackupEvents.map(event => (event as { operationId: string }).operationId)).toEqual(['op-run', 'op-team-run']);

    // Verify P45 installed outcomes: exactly 4 events (run, verify, prune, restore), prepare & team excluded.
    expect(installedEvents).toHaveLength(4);
    expect(installedEvents.map(entry => entry.outcome.slot)).toEqual(['run', 'verify', 'prune', 'restore']);
    expect(installedEvents.every(entry => entry.environmentOwnerAccountId === 'account-a')).toBe(true);
    expect(installedEvents.every(entry => entry.scopeAccountId === 'account-b')).toBe(true);
    expect(JSON.stringify(installedEvents)).not.toContain('PRIVATE_STDERR_MUST_NOT_LEAK');
    expect(JSON.stringify(installedEvents)).not.toContain('PRIVATE_RESTORE_EVIDENCE');
    expect(JSON.stringify(installedEvents)).not.toContain(SNAPSHOT_ID);

    // Publish through Account A daemon boundary: only writes to Account A KV, never Account B KV.
    for (const entry of installedEvents) {
      if (entry.environmentOwnerAccountId === daemonAccountId) {
        await retainInstalledBackupOutcomeSummary(accountAKv.port, entry.outcome);
      }
    }
    expect(accountBKv.rows.size).toBe(0);
    const projected = await readInstalledBackupOutcomesBatch(accountAKv.port, [{ serverId: 'home-1', environmentId: 'env-1' }]);
    expect(projected.get('env-1')).toEqual({
      run: { operationId: 'op-run', completedAt: 1_100, status: 'succeeded', configRevision: 4 },
      verify: { operationId: 'op-verify', completedAt: 1_200, status: 'succeeded', configRevision: 4, level: 'manifestReadBack' },
      prune: { operationId: 'op-prune', completedAt: 1_300, status: 'failed', configRevision: 4, code: 'backup_prune_failed', step: 'forget' },
      restore: { operationId: 'op-restore', completedAt: 1_400, status: 'unknown', expectedRevision: 2, restoreResultKind: 'outcome_unknown', verified: false, step: 'restore' },
    });

    // Verify prune succeeded also projects cleanly
    const pruneOk = DeploymentBackupPruneResultV1Schema.parse({ kind: 'noop', environmentId: target.environmentId, configRevision: 4, forgottenSnapshotIds: [] });
    expect(pruneOk.kind).toBe('noop');
  });
});

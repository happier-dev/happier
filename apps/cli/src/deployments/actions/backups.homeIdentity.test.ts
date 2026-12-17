import axios from 'axios';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createRequesterBoundDeploymentActionDeps } from '@/daemon/externalActions/deploymentActionDeps';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createDaemonDeploymentActionDeps } from '../createDaemonDeploymentActionDeps';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createDeploymentBackupActionForHost } from './backups';

// Installation identity is the OS persistence boundary; admission and host stay real.
vi.mock('@/daemon/identity/store', () => ({ readInstallationIdentityIfExistsSync: () => ({ installationId: 'installed' }) }));

it('admits alias and canonical backup history through the real host and refuses foreign targets before effects', async () => {
  const reads: unknown[] = [];
  const executor = createActionExecutor({
    // Home metadata is the HTTP boundary; scope derivation remains real.
    resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => { throw new Error('Unexpected full Environment read'); },
      async ({ environmentId }) => ({ ok: true, environment: { id: environmentId, projectSourceId: 'source', purpose: 'standard' } })),
    deploymentBackupAction: createDeploymentBackupActionForHost({
    serverId: 'canonical-home', machineId: 'machine', async assertCurrent() {},
    async readBackupOperations(input) { reads.push(input); return []; },
    async backup() { throw new Error('History cannot execute a native effect'); },
  }) });
  const context = { surface: 'cli' as const, authority: 'present_user' as const,
    serverId: 'alias', serverIdentityId: 'canonical-home', runtimeAccountId: 'account' };
  const input = { serverId: 'alias', machineId: 'machine', installationId: 'installed', environmentId: 'environment',
    targetLinkId: 'link', deploymentId: 'deployment', expectedRevision: 1, configRevision: 1 };
  for (const serverId of ['alias', 'canonical-home']) {
    const result = await executor.execute('deployments.backups.history', { ...input, serverId }, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'history', environmentId: 'environment' } });
  }
  expect(reads).toEqual([ { ...input, serverId: 'canonical-home' }, { ...input, serverId: 'canonical-home' } ]);
  expect(await executor.execute('deployments.backups.history', { ...input, serverId: 'foreign' }, context))
    .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
  expect(await executor.execute('deployments.backups.history', { ...input, machineId: 'other' }, context))
    .toMatchObject({ ok: false, errorCode: 'target_mismatch' });
  expect(await executor.execute('deployments.backups.history', { ...input, installationId: 'other' }, context))
    .toMatchObject({ ok: false, errorCode: 'target_mismatch' });
  expect(reads).toHaveLength(2);
});

it('normalizes restore before preparing its destructive review and rejects foreign input before review', async () => {
  const reviewed: unknown[] = [];
  const executor = createActionExecutor({ prepareDeploymentRestore: async request => {
    reviewed.push(request.input);
    return { ok: false, errorCode: 'review_probe', error: 'review_probe' };
  } });
  const context = { surface: 'cli' as const, authority: 'present_user' as const,
    serverId: 'alias', serverIdentityId: 'canonical-home', runtimeAccountId: 'account' };
  const input = { serverId: 'alias', machineId: 'machine', installationId: 'installed', environmentId: 'environment',
    targetLinkId: 'link', deploymentId: 'deployment', expectedRevision: 1, mode: 'confirm',
    prepareOperationId: 'prepared', source: { kind: 'repository', snapshotId: 'snapshot' } };
  expect(await executor.execute('deployments.backups.restore', input, context))
    .toMatchObject({ ok: false, errorCode: 'review_probe' });
  expect(reviewed).toEqual([{ ...input, serverId: 'canonical-home' }]);
  expect(await executor.execute('deployments.backups.restore', { ...input, serverId: 'foreign' }, context))
    .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
  expect(reviewed).toHaveLength(1);
});

it('opens retained Restore review once under the requester and refuses an installed Account record', async () => {
  const custodian = 'installed-account';
  const requester = 'requesting-account';
  const target = { serverId: 'canonical-home', machineId: 'machine', installationId: 'installed' };
  const operationId = 'installed-private-prepare';
  const operations = createHostActionOperationRuntime({ ...target, custodyBinding: {
    serverId: target.serverId, installationId: target.installationId,
  }, resolveAccountId: async () => custodian });
  operations.store.create({ operationId, scope: { accountId: custodian, machineId: target.machineId },
    actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, title: 'Prepare restore', cancellation: 'supported', inputIdentity: '{}' });
  operations.store.succeed(operationId, { kind: 'prepared', operationId, evidence: {} });

  const context = (actorAccountId: string) => ({
    surface: 'cli' as const, authority: 'present_user' as const, serverId: target.serverId,
    runtimeAccountId: actorAccountId, machineAdmission: { actorAccountId, custodianAccountId: custodian,
      machineId: target.machineId, installationId: target.installationId, role: 'manage' as const,
      encryptionMode: 'plain' as const },
  });
  expect(await operations.readRestorePreparation({ operationId, context: context(custodian) }))
    .toMatchObject({ operationId, state: 'succeeded' });

  const reviews: Array<{ id: string; accountId: string | undefined }> = [];
  let nativeAcquisitions = 0;
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: custodian })).toString('base64url')}.signature`, encryption: null };
  const executor = createActionExecutor(createRequesterBoundDeploymentActionDeps({ ...target,
    credentials, serverHttpBaseUrl: 'https://backup-home.test',
    resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
    async readOperation(id, caller) {
      reviews.push({ id, accountId: caller.runtimeAccountId });
      return operations.readRestorePreparation({ operationId: id, context: caller });
    },
    runtime: { async acquire() { nativeAcquisitions++; throw new Error('Review cannot run a native Restore'); } },
  }));
  const outcome = await executor.execute(DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, { ...target,
    environmentId: 'environment', targetLinkId: 'link', deploymentId: 'deployment',
    expectedRevision: 1, mode: 'confirm', prepareOperationId: operationId,
    source: { kind: 'repository', snapshotId: 'snapshot' },
  }, context(requester));
  expect(reviews).toEqual([{ id: operationId, accountId: requester }]);
  expect(outcome).toMatchObject({ ok: false, errorCode: 'restore_prepare_required' });
  expect(nativeAcquisitions).toBe(0);
});

it('refuses an unresolved or ambiguous Home mapping before entering the host', async () => {
  let effects = 0;
  const executor = createActionExecutor({ resolveServerProfileScopeId: () => null,
    deploymentBackupAction: async () => { effects++; throw new Error('Unresolved Home cannot reach host'); } });
  expect(await executor.execute('deployments.backups.history', { serverId: 'alias', machineId: 'machine',
    installationId: 'installed', environmentId: 'environment', targetLinkId: 'link', deploymentId: 'deployment', expectedRevision: 1, configRevision: 1 },
    { surface: 'cli', authority: 'present_user', serverId: 'alias', runtimeAccountId: 'account' }))
    .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
  expect(effects).toBe(0);
});

it('reads the replacement Link for Inventory and keeps the predecessor backup in the requester’s history', async () => {
  const detail = createDeploymentEnvironmentDetailV1();
  const selected = createDeploymentTargetLinkHeaderV1({ id: 'replacement', predecessorTargetLinkId: 'retired',
    contentArtifactId: 'replacement-artifact', activeDeploymentId: 'current-deployment',
    members: [{ machineId: 'machine-a', installationId: 'installed', state: 'active' }] });
  const retired = createDeploymentTargetLinkHeaderV1({ id: 'retired', contentArtifactId: 'retired-artifact' });
  const unrelated = createDeploymentTargetLinkHeaderV1({ id: 'unrelated', contentArtifactId: 'unrelated-artifact' });
  detail.environment.runtimeTargetLinkId = selected.id;
  const accountId = 'requesting-account';
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
  const context = { surface: 'cli' as const, runtimeAccountId: accountId };
  const input = { serverId: detail.environment.serverId, machineId: 'machine-a', installationId: 'installed',
    environmentId: detail.environment.id, targetLinkId: selected.id, deploymentId: 'current-deployment',
    expectedRevision: detail.environment.revision, configRevision: 1 };
  const store = createActionOperationStore();
  const capture = (operationId: string, targetLinkId: string, owner: string) => {
    store.create({ operationId, scope: { accountId: owner, machineId: input.machineId },
      actionId: 'deployments.backups.run', title: 'Backup', cancellation: 'unsupported', inputIdentity: JSON.stringify({
        ...input, targetLinkId, installationId: 'installation-a',
      }) });
    store.succeed(operationId, { kind: 'verified', operationId, manifests: [{
      schemaVersion: 1, environmentId: input.environmentId, sourceId: 'database', kind: 'dump', configRevision: 1,
      repositoryId: 'a'.repeat(64), producerChecksumSha256: 'b'.repeat(64),
      snapshot: { snapshotId: 'c'.repeat(64), treeId: 'd'.repeat(64), hostname: 'host',
        time: '2026-11-04T10:00:00Z', paths: ['database.dump'], tags: [] },
      totalBytesProcessed: 10, totalFilesProcessed: 1,
    }] });
  };
  capture('retained-capture', retired.id, accountId);
  capture('unrelated-capture', unrelated.id, accountId);
  capture('other-account-capture', retired.id, 'other-account');

  // Simulate Home granting the current Link body while retaining predecessor headers.
  vi.spyOn(axios, 'request').mockImplementation(async () => ({ status: 200, data: {
    ok: true, environment: detail.environment, secretScope: detail.secretScope, targetLinks: [selected, retired, unrelated],
  } }));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const id = new URL(String(url)).pathname.split('/').at(-1);
    if (id === 'encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (id === 'currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    const artifact = id === detail.environment.contentArtifactId
      ? { kind: 'deployment-environment.v1', value: detail.content }
      : id === selected.contentArtifactId ? { kind: 'deployment-target-link.v1', value: detail.targetLinks[0].content } : null;
    if (!artifact) throw createActionExecuteFailureError({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' });
    return { status: 200, data: { id, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
      encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent({ kind: artifact.kind, title: 'Fixture' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact.value) }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
  });
  try {
    const deps = createDaemonDeploymentActionDeps({ credentials, serverId: input.serverId, serverHttpBaseUrl: 'https://backup-home.test',
      machineId: input.machineId, resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
      runtime: { async acquire() { throw new Error('The unconfigured repository cannot reach native acquisition'); } },
      async readBackupOperations(target, caller) {
        return store.readDeploymentBackupOperations({ machineId: input.machineId, accountId: caller.runtimeAccountId! }, target);
      },
    });
    const history = await deps.deploymentBackupAction!('deployments.backups.history', input, context);
    expect.soft(history).toMatchObject({ kind: 'history', history: { entries: [{ operationId: 'retained-capture' }] } });
    const inventory = await deps.deploymentBackupAction!('deployments.backups.inventory', input, context);
    expect(inventory, JSON.stringify(inventory)).toMatchObject({ ok: false, errorCode: 'backup_required' });
  } finally { vi.restoreAllMocks(); }
});

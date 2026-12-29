import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentBackupConfigurationV1Schema } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import { DeploymentBackupVerifyResultV1Schema, type DeploymentBackupVerifyInputV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import type { DeploymentBackupHistoryResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupHistoryV1';
import { HappyError } from '@/utils/errors/errors';
import { createDeploymentActions } from './deploymentActions';
import { useDeploymentBackupOperations } from './DeploymentBackupControls';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

afterEach(() => standardCleanup());

it('checks every copy of a backup one after another, because its computer admits one check of an app at a time', async () => {
  const base = createDeploymentEnvironmentDetailV1();
  const runtimeTargetLink = createDeploymentTargetLinkHeaderV1({
    id: 'target-link-1',
    environmentId: base.environment.id,
    targetKind: 'ownServer',
    activeDeploymentId: 'dep-1',
    members: [{ machineId: base.environment.controllerMachineId, installationId: 'inst-1', state: 'active' }],
  });
  const detail: DeploymentEnvironmentReadDetailV1 = {
    ...base,
    environment: { ...base.environment, runtimeTargetLinkId: runtimeTargetLink.id },
    targetLinks: [{ targetLink: runtimeTargetLink, content: {} }],
    runtimeTargetLink,
    builtInUrls: null,
    memberVersions: {},
    secretRevisions: [],
  };
  const configuration = DeploymentBackupConfigurationV1Schema.parse({
    configRevision: 1,
    destinationRef: { pluginId: 'happier.backup.local', localId: 'local' },
    occurrenceId: 'local',
    config: { path: '/var/backups/app' },
    sources: [{ kind: 'dump', sourceId: 'database', service: 'db', consistency: 'logical' }],
    credentialBindings: [],
    ownership: { environmentId: detail.environment.id, prefix: '' },
    retention: { kind: 'keepEverything' },
  });

  let inFlight = 0;
  const actions = {
    ...createDeploymentActions({
      scope: { serverId: detail.environment.serverId, accountId: 'account-owner' },
      isCurrent: () => true,
      onRetire: () => ({ dispose() {} }),
    }),
    verifyBackup: vi.fn(async (input: Omit<DeploymentBackupVerifyInputV1, 'serverId'>) => {
      // The computer's own rule: a second check of the same app is refused while one runs.
      if (inFlight > 0) throw new HappyError('effect_in_progress', false, { code: 'effect_in_progress' });
      inFlight++;
      await Promise.resolve();
      inFlight--;
      return DeploymentBackupVerifyResultV1Schema.parse({
        kind: 'verified',
        operationId: `verify-${input.snapshotId}`,
        environmentId: input.environmentId,
        configRevision: input.configRevision,
        backupOperationId: input.backupOperationId,
        snapshotId: input.snapshotId,
        repositoryId: 'd'.repeat(64),
        level: input.level,
        verified: true,
      });
    }),
  };

  const onSettled = vi.fn();
  const hook = await renderHook(() => useDeploymentBackupOperations({
    detail,
    configuration,
    actions,
    lifetime: null,
    review: null,
    onSettled,
  }));

  try {
    const entry: NonNullable<DeploymentBackupHistoryResultV1['history']>['entries'][number] = {
      operationId: 'op-1',
      action: 'backup',
      state: 'succeeded',
      configRevision: 1,
      startedAt: 1_000,
      completedAt: 2_000,
      snapshotIds: ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)],
    };
    const verify = hook.getCurrent().verify;
    expect(verify).not.toBeNull();

    await act(async () => { await verify!(entry, 'manifestReadBack'); });

    expect(actions.verifyBackup.mock.calls.map(([input]) => input.snapshotId)).toEqual(entry.snapshotIds);
    expect(hook.getCurrent().change.outcome).toBeNull();
    expect(hook.getCurrent().result).toBeTruthy();
    expect(onSettled).toHaveBeenCalledTimes(1);
  } finally {
    await hook.unmount();
  }
});

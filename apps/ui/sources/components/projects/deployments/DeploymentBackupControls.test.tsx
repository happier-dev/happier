import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const { DeploymentBackupControls, useDeploymentBackupOperations } = await import('./DeploymentBackupControls');
const { readDeploymentFailureRecoveryText } = await import('./deploymentRecoveryText');

afterEach(standardCleanup);

type Operations = Parameters<typeof useDeploymentBackupOperations>[0];
const input = { serverId: 'home', environmentId: 'environment', expectedRevision: 1, machineId: 'machine',
  installationId: 'installation', targetLinkId: 'link', deploymentId: 'deployment', configRevision: 1 } as unknown as Operations['backupInput'];

it('says which service a finished backup left out, on the result and on its row, instead of calling it complete', async () => {
  const operationId = 'partial';
  // The Machine's answer is the boundary.
  const actions = { async runBackup() { return { kind: 'verified', operationId, manifests: [{}], missingServices: ['database-2'] }; } } as unknown as Operations['actions'];
  const entry = { operationId, action: 'backup' as const, state: 'succeeded' as const, configRevision: 1, startedAt: 1, completedAt: 2,
    snapshotIds: ['snapshot'], missingServices: ['database-2'] };
  const facts = { status: 'ready' as const, missed: [], verifiedOperationIds: new Set<string>(), entries: [entry, { ...entry, operationId: 'older', completedAt: 1 }],
    history: { kind: 'history' as const, environmentId: 'environment', configRevision: 1, history: { entries: [entry] } } };
  function Page() {
    const operations = useDeploymentBackupOperations({ detail: null, configuration: null, backupInput: input, actions, lifetime: null, review: null, onSettled: () => {} });
    const { run } = operations;
    React.useEffect(() => { void run?.(); /* once, like one press */ // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <DeploymentBackupControls operations={operations} facts={facts} machineName={id => id} testID="backups" />;
  }
  const screen = await renderScreen(<Page />);
  const remedy = readDeploymentFailureRecoveryText('backup_source_not_running', { missingServices: ['database-2'] }).remedy;
  expect(remedy).toContain('database-2');
  await vi.waitFor(() => expect(screen.findByTestId('backups.result')).not.toBeNull());
  const text = screen.getTextContent();
  // On the result line and on the newest run's own row.
  expect(text.split(remedy)).toHaveLength(3);
  expect(text).not.toContain(t('projects.deployments.backupCompleted', { count: 1 }));
  // An older one still names what it lacks.
  expect(text).toContain(`${t('projects.deployments.notBackedUp')}: database-2`);
});

it('says once that the person stopped a backup, on the history row that keeps it', async () => {
  const { HappyError } = await import('@/utils/errors/errors');
  const cancelled = { operationId: 'stopped', action: 'backup' as const, state: 'cancelled' as const, configRevision: 1, startedAt: 1, completedAt: 2, snapshotIds: [] };
  const actions = { async runBackup() { throw new HappyError('Stopped', false, { code: 'cancelled' }); } } as unknown as Operations['actions'];
  function Page() {
    const [read, setRead] = React.useState(false);
    const onSettled = React.useCallback(() => setRead(true), []);
    const operations = useDeploymentBackupOperations({ detail: null, configuration: null, backupInput: input, actions, lifetime: null, review: null, onSettled });
    const { run } = operations;
    React.useEffect(() => { void run?.(); /* once, like one press */ // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const entries = read ? [cancelled] : [];
    return <DeploymentBackupControls operations={operations} machineName={id => id} testID="backups"
      facts={{ status: 'ready', missed: [], verifiedOperationIds: new Set<string>(), entries,
        history: { kind: 'history', environmentId: 'environment', configRevision: 1, history: { entries } } }} />;
  }
  const screen = await renderScreen(<Page />);
  await vi.waitFor(() => expect(screen.findByTestId('backups.history.stopped')).not.toBeNull());
  const words = t('projects.deployments.databaseHistoryCancelled', { action: t('projects.deployments.databaseHistoryBackup') });
  expect(screen.getTextContent().split(words)).toHaveLength(2);
});

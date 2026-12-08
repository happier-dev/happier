import { describe, expect, it } from 'vitest';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';

import { t } from '@/text';
import { buildSessionIsolationProgressBadge } from './sessionIsolationProgressBadge';

const operation: ActionOperationSnapshotV1 = {
  version: 1, operationId: 'spawn', revision: 1, actionId: 'session.spawn_new', state: 'running',
  scope: { accountId: 'account', machineId: 'controller' }, title: 'Start Session', createdAt: 1, cancellation: 'supported',
  progress: { kind: 'phase', phase: 'ssh.installCli', label: 'Installing' },
};

describe('the composer line for a Session sandbox being created (machine-pick-1204 group G)', () => {
  it('says which machine starts and which stage of how many, from the transcript run\'s own projection', () => {
    const badge = buildSessionIsolationProgressBadge({
      machineName: 'vercel-node22-7f3a', override: undefined,
      progress: { kind: 'session_starting', operationAddress: { serverId: 'home', machineId: 'controller', operationId: 'spawn' }, operation },
    } as Parameters<typeof buildSessionIsolationProgressBadge>[0]);
    expect(badge?.label).toBe(t('managedMachines.creation.startingStep', { name: 'vercel-node22-7f3a', current: 2, total: 4 }));
  });
  it('shows the measured Copy once size from the running Session operation', () => {
    const measured = 'Copying project files · 42 KB';
    const badge = buildSessionIsolationProgressBadge({ machineName: 'cloud', override: undefined,
      projectFilesOutcome: { placementKind: 'preset', source: { target: { serverId: 'home', machineId: 'laptop' }, directory: '/Notes' }, origin: 'override', choice: { kind: 'copy_once' } },
      progress: { kind: 'session_starting', operationAddress: { serverId: 'home', machineId: 'controller', operationId: 'spawn' },
        operation: { ...operation, progress: { kind: 'phase', phase: 'project_files_copy', label: measured } } },
    } as Parameters<typeof buildSessionIsolationProgressBadge>[0]);
    expect(badge?.label).toBe(measured);
  });
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import type { DeploymentBackupInventoryResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createDeploymentActions } = await import('./deploymentActions');
const { deploymentBackupAttention, useDeploymentBackupFacts } = await import('./useDeploymentBackupFacts');

beforeEach(() => homes.reset());
afterEach(() => standardCleanup());

it('never calls a backup that left a service out that service’s last backup', () => {
  const run = (operationId: string, completedAt: number, missingServices?: string[]) => ({ operationId, action: 'backup' as const,
    state: 'succeeded' as const, configRevision: 1, startedAt: completedAt, completedAt, snapshotIds: [operationId],
    ...(missingServices ? { missingServices } : {}) });
  const entries = [run('partial', 20, ['database-2']), run('full', 10)];
  const { action: _action, state: _state, startedAt: _startedAt, ...lastSuccessfulBackup } = entries[0]!;
  const facts = { status: 'ready' as const, missed: [], entries, verifiedOperationIds: new Set<string>(),
    history: { kind: 'history' as const, environmentId: 'environment', configRevision: 1, lastSuccessfulBackup, history: { entries } } };
  expect(deploymentBackupAttention(facts)).toMatchObject({ failed: null, incomplete: { operationId: 'partial' }, lastGood: { operationId: 'partial' } });
  expect(deploymentBackupAttention(facts, 'database-2')).toMatchObject({ incomplete: { operationId: 'partial' }, lastGood: { operationId: 'full' } });
  // The database that was saved has nothing to worry about.
  expect(deploymentBackupAttention(facts, 'db')).toMatchObject({ incomplete: null, lastGood: { operationId: 'partial' } });
  const only = { ...facts, entries: entries.slice(0, 1) };
  expect(deploymentBackupAttention(only, 'database-2').lastGood).toBeNull();
});

it('counts only currently kept database snapshots, including captures whose receipt expired, and preserves unknown reads', async () => {
  const serverId = await homes.addHome({ name: 'Kept backups', serverUrl: 'https://kept-backups.test',
    serverIdentityId: 'srv_kept_backups', accountId: 'owner', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const environment = createDeploymentEnvironmentHeaderV1({ serverId: 'srv_kept_backups' });
  homes.answer(serverId, `/v1/deployments/environments/${environment.id}`, { body: { ok: true, environment, targetLinks: [] } });
  homes.answer(serverId, 'POST /v3/automations/query', { body: { automations: [], nextCursor: null } });
  const input = { environmentId: environment.id, expectedRevision: 1, machineId: environment.controllerMachineId,
    installationId: 'installation-a', targetLinkId: 'target-link', deploymentId: 'deployment-a', configRevision: 1 };
  const snapshot = (id: string, sourceId: string): DeploymentBackupInventoryResultV1['snapshots'][number] => ({
    snapshot: { snapshotId: id.repeat(64), treeId: 'f'.repeat(64), hostname: 'backup-host',
      time: '2026-11-14T10:00:00Z', paths: ['/backup'], tags: [] },
    source: { sourceId, kind: 'dump' }, verification: { kind: 'unknown', reason: 'captureReceiptUnavailable' },
  });
  let snapshots = [snapshot('a', 'database'), snapshot('b', 'database'), snapshot('c', 'other-database')];
  let unavailable = false;
  let reads = 0;
  let held = createDeferred<void>();
  await answerExternalActionAccountForHome(homes, serverId, { machineId: input.machineId,
    installationId: input.installationId, actionId: 'deployments.backups.inventory', tokenEpoch: 0,
    execute: async () => {
      reads++;
      await held.promise;
      if (unavailable) return { ok: false, errorCode: 'service_operation_unavailable', error: 'service_operation_unavailable' };
      return { kind: 'inventory', environmentId: input.environmentId, configRevision: 1, repositoryId: 'e'.repeat(64), snapshots };
    } });
  await answerExternalActionAccountForHome(homes, serverId, { machineId: input.machineId,
    installationId: input.installationId, actionId: 'deployments.backups.history', tokenEpoch: 0,
    execute: () => ({ kind: 'history', environmentId: input.environmentId, configRevision: 1,
      history: { entries: [{ operationId: 'expired-capture', action: 'backup', state: 'succeeded', configRevision: 1,
        startedAt: 1, completedAt: 2, snapshotIds: ['d'.repeat(64)] }] } }) });
  const actions = createDeploymentActions(account.accountLifetime, environment.projectSourceId);
  const hook = await renderHook(presented => useDeploymentBackupFacts(actions, input, presented, ['database']), { initialProps: false });
  try {
    expect(reads).toBe(0);
    await hook.rerender(true);
    expect(hook.getCurrent().restorePoints).toEqual({ status: 'loading' });
    await act(async () => held.resolve());
    await vi.waitFor(() => expect(hook.getCurrent().restorePoints).toEqual({ status: 'ready', count: 2 }));
    expect(hook.getCurrent().inventory?.snapshots).toHaveLength(3);
    expect(reads).toBe(1);
    await hook.rerender(true);
    expect(reads).toBe(1);
    // Native prune/deletion changes inventory; retained receipt history remains unchanged.
    // While reload is in-flight, retained inventory is invalidated so Restore never reuses stale snapshots.
    snapshots = [snapshot('b', 'database'), snapshot('c', 'other-database')];
    held = createDeferred<void>();
    await act(async () => hook.getCurrent().reload());
    expect(hook.getCurrent().inventory).toBeNull();
    await act(async () => held.resolve());
    await vi.waitFor(() => expect(hook.getCurrent().restorePoints).toEqual({ status: 'ready', count: 1 }));
    expect(hook.getCurrent().inventory?.snapshots).toHaveLength(2);
    unavailable = true;
    await act(async () => hook.getCurrent().reload());
    await vi.waitFor(() => expect(hook.getCurrent().restorePoints).toMatchObject({ status: 'unavailable',
      failure: { errorCode: 'service_operation_unavailable' } }));
    expect(hook.getCurrent().inventory).toBeNull();
    unavailable = false;
    snapshots = [];
    await act(async () => hook.getCurrent().reload());
    await vi.waitFor(() => expect(hook.getCurrent().restorePoints).toEqual({ status: 'ready', count: 0 }));
    expect(hook.getCurrent().inventory?.snapshots).toHaveLength(0);
    expect(reads).toBe(4);
  } finally { await hook.unmount(); account.dispose(); }
});

it('lists for one database only the backups that hold it, not those made before it was added', async () => {
  const serverId = await homes.addHome({ name: 'Added database', serverUrl: 'https://added-database.test',
    serverIdentityId: 'srv_added_database', accountId: 'owner', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const environment = createDeploymentEnvironmentHeaderV1({ serverId: 'srv_added_database' });
  homes.answer(serverId, `/v1/deployments/environments/${environment.id}`, { body: { ok: true, environment, targetLinks: [] } });
  homes.answer(serverId, 'POST /v3/automations/query', { body: { automations: [], nextCursor: null } });
  const input = { environmentId: environment.id, expectedRevision: 1, machineId: environment.controllerMachineId,
    installationId: 'installation-a', targetLinkId: 'target-link', deploymentId: 'deployment-a', configRevision: 3 };
  const run = (operationId: string, configRevision: number, id: string, completedAt: number, state: 'succeeded' | 'failed' = 'succeeded') =>
    ({ operationId, action: 'backup', state, configRevision, startedAt: 1, completedAt, snapshotIds: state === 'failed' ? [] : [id.repeat(64)] });
  await answerExternalActionAccountForHome(homes, serverId, { machineId: input.machineId,
    installationId: input.installationId, actionId: 'deployments.backups.inventory', tokenEpoch: 0,
    execute: () => ({ kind: 'inventory', environmentId: input.environmentId, configRevision: 3, repositoryId: 'e'.repeat(64),
      snapshots: [['a', 'files'], ['b', 'database']].map(([id, sourceId]) => ({
        snapshot: { snapshotId: id!.repeat(64), treeId: 'f'.repeat(64), hostname: 'backup-host', time: '2026-11-14T10:00:00Z', paths: ['/backup'], tags: [] },
        source: { sourceId, kind: 'dump' }, verification: { kind: 'unknown', reason: 'captureReceiptUnavailable' } })) }) });
  await answerExternalActionAccountForHome(homes, serverId, { machineId: input.machineId,
    installationId: input.installationId, actionId: 'deployments.backups.history', tokenEpoch: 0,
    execute: () => ({ kind: 'history', environmentId: input.environmentId, configRevision: 3,
      history: { entries: [run('before-failed', 1, 'x', 5, 'failed'), run('now', 3, 'c', 4), run('kept', 2, 'b', 3), run('before', 1, 'a', 2)] } }) });
  const actions = createDeploymentActions(account.accountLifetime, environment.projectSourceId);
  const hook = await renderHook((sources: readonly string[] | null) => useDeploymentBackupFacts(actions, input, true, sources),
    { initialProps: ['database'] as readonly string[] | null });
  const listed = () => deploymentBackupAttention(hook.getCurrent().facts).entries.map(entry => entry.operationId);
  try {
    await vi.waitFor(() => expect(listed()).toEqual(['now', 'kept']));
    expect(deploymentBackupAttention(hook.getCurrent().facts).failed).toBeNull();
    // Every earlier copy is still in this destination, so none waits at an earlier one.
    expect(hook.getCurrent().facts).toMatchObject({ backupsElsewhere: false });
    // Settings lists the whole Environment's.
    await hook.rerender(null);
    await vi.waitFor(() => expect(listed()).toEqual(['before-failed', 'now', 'kept', 'before']));
  } finally { await hook.unmount(); account.dispose(); }
});

it('knows that earlier backups stayed behind when this destination holds none of them', async () => {
  const serverId = await homes.addHome({ name: 'Moved backups', serverUrl: 'https://moved-backups.test',
    serverIdentityId: 'srv_moved_backups', accountId: 'owner', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const environment = createDeploymentEnvironmentHeaderV1({ serverId: 'srv_moved_backups' });
  homes.answer(serverId, `/v1/deployments/environments/${environment.id}`, { body: { ok: true, environment, targetLinks: [] } });
  const input = { environmentId: environment.id, expectedRevision: 1, machineId: environment.controllerMachineId,
    installationId: 'installation-a', targetLinkId: 'target-link', deploymentId: 'deployment-a', configRevision: 2 };
  const answer = (actionId: 'deployments.backups.inventory' | 'deployments.backups.history', result: unknown) =>
    answerExternalActionAccountForHome(homes, serverId, { machineId: input.machineId, installationId: input.installationId,
      actionId, tokenEpoch: 0, execute: () => result as never });
  await answer('deployments.backups.inventory', { kind: 'inventory', environmentId: input.environmentId, configRevision: 2,
    repositoryId: 'e'.repeat(64), snapshots: [] });
  await answer('deployments.backups.history', { kind: 'history', environmentId: input.environmentId, configRevision: 2,
    history: { entries: [{ operationId: 'earlier', action: 'backup', state: 'succeeded', configRevision: 1, startedAt: 1, completedAt: 2,
      snapshotIds: ['a'.repeat(64)] }] } });
  const actions = createDeploymentActions(account.accountLifetime, environment.projectSourceId);
  const hook = await renderHook(() => useDeploymentBackupFacts(actions, input, true, ['database'], { includeMissedSchedules: false }));
  try {
    await vi.waitFor(() => expect(hook.getCurrent().facts).toMatchObject({ status: 'ready', entries: [], backupsElsewhere: true }));
  } finally { await hook.unmount(); account.dispose(); }
});

it('reads backup history without opening schedule status when only history is presented', async () => {
  const serverId = await homes.addHome({ name: 'History only', serverUrl: 'https://backups-history.test',
    serverIdentityId: 'srv_backups_history', accountId: 'owner', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const environment = createDeploymentEnvironmentHeaderV1({ serverId: 'srv_backups_history' });
  homes.answer(serverId, `/v1/deployments/environments/${environment.id}`, { body: { ok: true, environment, targetLinks: [] } });
  const input = { environmentId: environment.id, expectedRevision: 1, machineId: environment.controllerMachineId,
    installationId: 'installation-a', targetLinkId: 'target-link', deploymentId: 'deployment-a', configRevision: 1 };
  let historyReads = 0;
  await answerExternalActionAccountForHome(homes, serverId, { machineId: input.machineId,
    installationId: input.installationId, actionId: 'deployments.backups.history', tokenEpoch: 0,
    execute: () => {
      historyReads++;
      return { kind: 'history', environmentId: environment.id, configRevision: 1, history: { entries: [] } };
    } });
  const actions = createDeploymentActions(account.accountLifetime, environment.projectSourceId);
  const schedule = vi.spyOn(actions, 'missedBackupSchedules');
  const hook = await renderHook(() => useDeploymentBackupFacts(actions, input, true, null, { includeMissedSchedules: false }));
  try {
    await vi.waitFor(() => expect(hook.getCurrent().facts).toMatchObject({ status: 'ready', history: { kind: 'history' } }));
    expect(historyReads).toBe(1);
    expect(schedule).not.toHaveBeenCalled();
  } finally { schedule.mockRestore(); await hook.unmount(); account.dispose(); }
});

it('hides the prior Account count when a new lifetime reads the same target operands', async () => {
  const input = { environmentId: 'environment-a', expectedRevision: 1, machineId: 'machine-a',
    installationId: 'installation-a', targetLinkId: 'target-link', deploymentId: 'deployment-a', configRevision: 1 };
  const held = createDeferred<void>();
  async function openAccount(name: string, count: number, wait = false) {
    const serverId = await homes.addHome({ name, serverUrl: `https://backups-${name}.test`,
      serverIdentityId: `srv_backups_${name}`, accountId: name, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const environment = createDeploymentEnvironmentHeaderV1({ id: input.environmentId, serverId: `srv_backups_${name}`,
      controllerMachineId: input.machineId });
    homes.answer(serverId, `/v1/deployments/environments/${environment.id}`, { body: { ok: true, environment, targetLinks: [] } });
    homes.answer(serverId, 'POST /v3/automations/query', { body: { automations: [], nextCursor: null } });
    await answerExternalActionAccountForHome(homes, serverId, { machineId: input.machineId,
      installationId: input.installationId, actionId: 'deployments.backups.history', tokenEpoch: 0,
      execute: () => ({ kind: 'history', environmentId: input.environmentId, configRevision: 1, history: { entries: [] } }) });
    await answerExternalActionAccountForHome(homes, serverId, { machineId: input.machineId,
      installationId: input.installationId, actionId: 'deployments.backups.inventory', tokenEpoch: 0,
      execute: async () => {
        if (wait) await held.promise;
        return { kind: 'inventory', environmentId: input.environmentId, configRevision: 1, repositoryId: 'f'.repeat(64),
          snapshots: Array.from({ length: count }, () => ({ snapshot: { snapshotId: 'a'.repeat(64), treeId: 'b'.repeat(64),
            hostname: 'backup-host', time: '2026-11-14T10:00:00Z', paths: ['/backup'], tags: [] },
          source: { sourceId: 'database', kind: 'dump' }, verification: { kind: 'unknown', reason: 'captureReceiptUnavailable' } })) };
      } });
    return { account, actions: createDeploymentActions(account.accountLifetime, environment.projectSourceId) };
  }
  const previous = await openAccount('previous', 1);
  const hook = await renderHook(actions => useDeploymentBackupFacts(actions, input, true, ['database']), { initialProps: previous.actions });
  let next: Awaited<ReturnType<typeof openAccount>> | null = null;
  try {
    await vi.waitFor(() => expect(hook.getCurrent().restorePoints).toEqual({ status: 'ready', count: 1 }));
    next = await openAccount('next', 0, true);
    await hook.rerender(next.actions);
    expect(hook.getCurrent().restorePoints).toEqual({ status: 'loading' });
    await act(async () => held.resolve());
    await vi.waitFor(() => expect(hook.getCurrent().restorePoints).toEqual({ status: 'ready', count: 0 }));
  } finally { await hook.unmount(); previous.account.dispose(); next?.account.dispose(); }
});

it('aborts in-flight backup history, schedule, and inventory reads on unmount and target change', async () => {
  const serverIdentityId = 'srv_abort_backup_facts';
  const serverId = await homes.addHome({ name: 'Abort backup facts', serverUrl: 'https://abort-backup-facts.test',
    serverIdentityId, accountId: 'owner', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const held = createDeferred<void>();
  const signals = {
    history: [] as (AbortSignal | null | undefined)[],
    missed: [] as (AbortSignal | null | undefined)[],
    inventory: [] as (AbortSignal | null | undefined)[],
  };
  const inputA = { environmentId: 'env-a', expectedRevision: 1, machineId: 'machine-a',
    installationId: 'inst-a', targetLinkId: 'link-a', deploymentId: 'dep-a', configRevision: 1 };
  const inputB = { ...inputA, environmentId: 'env-b' };
  for (const { environmentId, machineId } of [inputA, inputB]) {
    const environment = createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: serverIdentityId, controllerMachineId: machineId });
    homes.answer(serverId, `/v1/deployments/environments/${environmentId}`, { body: { ok: true, environment, targetLinks: [] } });
  }
  homes.answer(serverId, 'POST /v3/automations/query', { select: (_input, { signal }) => {
    signals.missed.push(signal);
    return { respondAfter: held.promise, body: { automations: [], nextCursor: null } };
  } });
  const boundary = { machineId: inputA.machineId, installationId: inputA.installationId, tokenEpoch: 0 };
  await answerExternalActionAccountForHome(homes, serverId, { ...boundary, actionId: 'deployments.backups.history',
    execute: async (_input, { signal }) => {
      signals.history.push(signal);
      await held.promise;
      return { kind: 'history', environmentId: inputA.environmentId, configRevision: 1, history: { entries: [] } };
    } });
  await answerExternalActionAccountForHome(homes, serverId, { ...boundary, actionId: 'deployments.backups.inventory',
    execute: async (_input, { signal }) => {
      signals.inventory.push(signal);
      await held.promise;
      return { kind: 'inventory', environmentId: inputA.environmentId, configRevision: 1, repositoryId: 'f'.repeat(64), snapshots: [] };
    } });
  const actions = createDeploymentActions(account.accountLifetime);
  const hook = await renderHook(input => useDeploymentBackupFacts(actions, input, true, ['database']), { initialProps: inputA });
  const expectPending = (index: number) => vi.waitFor(() => {
    for (const requests of Object.values(signals)) {
      expect(requests).toHaveLength(index + 1);
      expect(requests[index]?.aborted).toBe(false);
    }
  });
  try {
    await expectPending(0);
    await hook.rerender(inputB);
    await expectPending(1);
    for (const requests of Object.values(signals)) expect(requests[0]?.aborted).toBe(true);
  } finally {
    await hook.unmount();
    held.resolve();
    account.dispose();
  }
  for (const requests of Object.values(signals)) expect(requests[1]?.aborted).toBe(true);
});

it('forwards AbortSignal through deploymentActions backup reads without issuing aborted requests', async () => {
  const serverId = await homes.addHome({ name: 'Abort backup actions', serverUrl: 'https://abort-backups.test',
    serverIdentityId: 'srv_abort_backups', accountId: 'owner', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const environment = createDeploymentEnvironmentHeaderV1({ serverId: 'srv_abort_backups' });
  const input = { environmentId: environment.id, expectedRevision: 1, machineId: environment.controllerMachineId,
    installationId: 'installation-a', targetLinkId: 'target-link', deploymentId: 'deployment-a', configRevision: 1 };
  const actions = createDeploymentActions(account.accountLifetime, environment.projectSourceId);
  const aborted = new AbortController();
  aborted.abort();
  try {
    await expect(actions.backupHistory(input, { signal: aborted.signal })).rejects.toThrow();
    await expect(actions.missedBackupSchedules({ environmentId: environment.id }, { signal: aborted.signal })).rejects.toThrow();
    await expect(actions.backupInventory(input, { signal: aborted.signal })).rejects.toThrow();
    expect(homes.requests).toHaveLength(0);
  } finally {
    account.dispose();
  }
});

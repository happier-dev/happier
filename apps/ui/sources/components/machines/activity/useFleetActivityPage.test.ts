import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import {
  createDeploymentEnvironmentHeaderV1,
} from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import {
  DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
  DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
} from '@happier-dev/deployment-protocol/v1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { FleetActivityFilter } from './useFleetActivityPage';
import { DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1, DeploymentReceiptReadBatchInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';

// The daemon RPC transport is the system boundary; the Activity reader and presence owners stay real.
const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { useFleetActivityPage } = await import('./useFleetActivityPage');

beforeEach(() => homes.reset());
afterEach(() => standardCleanup());

it('keeps the mounted Account’s Activity policy on the first page and on continuation', async () => {
  const serverId = await homes.addHome({
    name: 'Activity policy', serverUrl: 'https://fleet-activity-policy.test',
    accountId: 'account-owner', accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId: 'account-owner' };
  const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
  const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
  const { act } = await import('react-test-renderer');
  const machine = createMachineFixture({ id: 'paged-machine', active: true, activeAt: Date.now() });
  await publishMachineInventoryForTest(scope, [machine]);
  homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
  machineRpc.mockReset();
  machineRpc.mockResolvedValue({
    items: Array.from({ length: 31 }, (_, index) => ({
      version: 1, operationId: `paged-${index}`, revision: 1, actionId: 'machines.reboot',
      state: 'succeeded', scope: { accountId: scope.accountId, machineId: machine.id }, title: 'Reboot',
      createdAt: index + 1, startedAt: index + 1, settledAt: index + 2, cancellation: 'unsupported',
    })),
    nextCursor: null,
  });
  await homes.setActionPolicy(serverId, 'machines.activity.list', 'ui', 'off');
  const hook = await renderHook(() => useFleetActivityPage(lifetime, true, { machineId: machine.id }));
  await vi.waitFor(() => expect(hook.getCurrent().state.status).not.toBe('loading'));
  expect.soft(hook.getCurrent().state.failureCode).toBe('action_disabled');
  expect.soft(machineRpc).not.toHaveBeenCalled();

  await homes.setActionPolicy(serverId, 'machines.activity.list', 'ui', 'allowed');
  await act(async () => hook.getCurrent().retry());
  await vi.waitFor(() => expect(hook.getCurrent().state.items).toHaveLength(30));
  expect(hook.getCurrent().state.nextCursor).toMatchObject({ id: 'operation:paged-machine:paged-1', requestedAtMs: 2 });
  const reads = machineRpc.mock.calls.length;

  await homes.setActionPolicy(serverId, 'machines.activity.list', 'ui', 'off');
  await act(async () => hook.getCurrent().loadMore());
  await vi.waitFor(() => expect(hook.getCurrent().state.failureCode).toBe('action_disabled'));
  expect.soft(machineRpc).toHaveBeenCalledTimes(reads);
  expect.soft(hook.getCurrent().state.items).toHaveLength(30);

  await homes.setActionPolicy(serverId, 'machines.activity.list', 'ui', 'allowed');
  await act(async () => hook.getCurrent().loadMore());
  await vi.waitFor(() => expect(hook.getCurrent().state.items).toHaveLength(31));
  expect(hook.getCurrent().state.nextCursor).toBeNull();
  expect(hook.getCurrent().state.failureCode).toBeNull();
  expect(hook.getCurrent().state.items.at(-1)).toMatchObject({ operation: { operationId: 'paged-0' } });
});

it('reads Activity only while presented, and keeps the rows it read once hidden', async () => {
  const serverId = await homes.addHome({
    name: 'Activity',
    serverUrl: 'https://fleet-activity.test',
    accountId: 'account-owner',
    accountEncryptionMode: 'plain',
  });
  const detail = createDeploymentEnvironmentDetailV1({
    environment: createDeploymentEnvironmentHeaderV1({ serverId }),
  });
  const receipt = createDeploymentReceiptDetailV1();
  const { captureLazyActionAccountContext } =
    await import('@/sync/ops/actions/actionAccountContext');
  const account = await captureLazyActionAccountContext(serverId);
  try {
    await account.createArtifactDocument({
      artifactId: detail.environment.contentArtifactId,
      header: {
        kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
        title: detail.content.name,
      },
      body: JSON.stringify(detail.content),
    });
    await account.createArtifactDocument({
      artifactId: receipt.deployment.contentArtifactId,
      header: {
        kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
        title: 'Deploy',
        steps: receipt.content.steps,
      },
      body: JSON.stringify(receipt.content),
    });
  } finally {
    account.dispose();
  }
  const root = '/v1/deployments/environments';
  let environmentReads = 0;
  homes.answer(serverId, root, {
    select: async () => {
      environmentReads++;
      return {
        body: { ok: true, items: [detail.environment], nextCursor: null },
      };
    },
  });
  homes.answer(serverId, `${root}/${detail.environment.id}`, { body: { ok: true, environment: detail.environment,
    targetLinks: detail.targetLinks.map((item) => item.targetLink) } });
  homes.answer(serverId, `POST ${DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1}`, {
    body: { ok: true, results: [{ environmentId: detail.environment.id, items: [receipt.deployment], nextCursor: null }] },
  });
  const lifetime: ServerAccountScopeLifetime = {
    scope: { serverId, accountId: 'account-owner' },
    isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
  };
  const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
  await publishMachineInventoryForTest(lifetime.scope, []);

  const hook = await renderHook(
    (presented: boolean) => useFleetActivityPage(lifetime, presented),
    { initialProps: false },
  );
  await flushHookEffects();
  expect(environmentReads).toBe(0);
  expect(hook.getCurrent().state.status).toBe('loading');

  await hook.rerender(true);
  for (
    let attempt = 0;
    attempt < 50 && hook.getCurrent().state.status === 'loading';
    attempt++
  )
    await flushHookEffects();
  expect(hook.getCurrent().state).toMatchObject({
    status: 'ready',
    coverage: 'complete',
    nextCursor: null,
    items: [{ kind: 'receipt', receipt: { id: receipt.deployment.id } }],
  });

  const reads = environmentReads;
  await hook.rerender(false);
  await flushHookEffects();
  expect(environmentReads).toBe(reads);
  expect(hook.getCurrent().state.items).toHaveLength(1);
});

it('narrows Activity to the chosen Machine through the read, never by filtering rows on the page', async () => {
  const serverId = await homes.addHome({
    name: 'Activity filter',
    serverUrl: 'https://fleet-activity-filter.test',
    accountId: 'account-owner',
    accountEncryptionMode: 'plain',
  });
  const detail = createDeploymentEnvironmentDetailV1({
    environment: createDeploymentEnvironmentHeaderV1({ serverId }),
  });
  const receipt = createDeploymentReceiptDetailV1();
  const { captureLazyActionAccountContext } =
    await import('@/sync/ops/actions/actionAccountContext');
  const account = await captureLazyActionAccountContext(serverId);
  try {
    await account.createArtifactDocument({
      artifactId: detail.environment.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name },
      body: JSON.stringify(detail.content),
    });
    await account.createArtifactDocument({
      artifactId: receipt.deployment.contentArtifactId,
      header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Deploy', steps: receipt.content.steps },
      body: JSON.stringify(receipt.content),
    });
  } finally {
    account.dispose();
  }
  const root = '/v1/deployments/environments';
  homes.answer(serverId, `${root}/${detail.environment.id}`, { body: { ok: true, environment: detail.environment,
    targetLinks: detail.targetLinks.map((item) => item.targetLink) } });
  homes.answer(serverId, root, {
    body: { ok: true, items: [detail.environment], nextCursor: null },
  });
  let historyQuery: Record<string, unknown> = {};
  homes.answer(serverId, `POST ${DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1}`, {
    select: input => { historyQuery = DeploymentReceiptReadBatchInputV1Schema.parse(input); return undefined; },
    body: {
      ok: true,
      results: [{ environmentId: detail.environment.id, items: [receipt.deployment], nextCursor: null }],
    },
  });
  const lifetime: ServerAccountScopeLifetime = {
    scope: { serverId, accountId: 'account-owner' },
    isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
  };
  const settle = async (hook: { getCurrent(): { state: { status: string } } }) => {
    for (let attempt = 0; attempt < 50 && hook.getCurrent().state.status === 'loading'; attempt++)
      await flushHookEffects();
  };

  const hook = await renderHook(
    (filter: FleetActivityFilter) => useFleetActivityPage(lifetime, true, filter),
    { initialProps: { machineId: 'machine-elsewhere' } as FleetActivityFilter },
  );
  await settle(hook);
  expect(hook.getCurrent().state.status).toBe('ready');
  expect(hook.getCurrent().state.items).toHaveLength(0);

  // The receipt ran on the Machines its opened content names.
  expect(receipt.content.machines.length).toBeGreaterThan(0);
  await hook.rerender({ machineId: receipt.content.machines[0]!, kind: 'receipt', actorAccountId: 'account-owner',
    requestedAtFromMs: 1000, requestedAtToMs: 2000 });
  await settle(hook);
  expect(hook.getCurrent().state.items).toMatchObject([
    { kind: 'receipt', receipt: { id: receipt.deployment.id } },
  ]);
  expect(historyQuery).toMatchObject({ actorAccountId: 'account-owner',
    requestedAtFromMs: 1000, requestedAtToMs: 2000 });
  await hook.rerender({ machineId: receipt.content.machines[0]!, kind: 'receipt', actorAccountId: 'another-account',
    requestedAtFromMs: 0, requestedAtToMs: 1000 });
  await settle(hook);
  expect(historyQuery).toMatchObject({ actorAccountId: 'another-account',
    requestedAtFromMs: 0, requestedAtToMs: 1000 });
});

it('opens Activity with one daemon read for one online Machine among ten and refreshes a returning Machine when requested', async () => {
  const serverId = await homes.addHome({ name: 'Activity presence', serverUrl: 'https://activity-presence.test',
    accountId: 'account-owner', accountEncryptionMode: 'plain' });
  const scope = { serverId, accountId: 'account-owner' };
  const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
  const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
  const { act } = await import('react-test-renderer');
  const { ACTION_OPERATION_RPC_METHODS_V2 } = await import('@happier-dev/protocol/actions/operations/v1');
  const machines = Array.from({ length: 10 }, (_, index) => createMachineFixture({
    id: `machine-${index}`, active: index === 0, activeAt: index === 0 ? Date.now() : 1,
  }));
  await publishMachineInventoryForTest(scope, machines);
  homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
  machineRpc.mockReset();
  machineRpc.mockImplementation(async ({ machineId, method }: { machineId: string; method: string }) => {
    expect(method).toBe(ACTION_OPERATION_RPC_METHODS_V2.list);
    return { items: [{ version: 1, operationId: `operation-${machineId}`, revision: 1, actionId: 'machines.reboot',
      state: 'succeeded', scope: { accountId: scope.accountId, machineId }, title: 'Reboot', createdAt: 1,
      startedAt: 1, settledAt: 2, cancellation: 'unsupported' }], nextCursor: null };
  });
  const hook = await renderHook((presented: boolean) => useFleetActivityPage(lifetime, presented),
    { initialProps: false });
  await flushHookEffects();
  expect(machineRpc).toHaveBeenCalledTimes(0);
  await hook.rerender(true);
  await vi.waitFor(() => expect(machineRpc.mock.calls.length).toBeGreaterThan(0));
  expect(machineRpc.mock.calls.map(([input]) => input.machineId)).toEqual(['machine-0']);
  await vi.waitFor(() => expect(hook.getCurrent().state.status).toBe('ready'));
  expect(hook.getCurrent().state.items).toMatchObject([{ kind: 'operation', operation: { operationId: 'operation-machine-0' } }]);
  expect(hook.getCurrent().state.coverage).toBe('partial');
  expect(hook.getCurrent().state.unavailableSources).toMatchObject(
    machines.slice(1).map(machine => ({ kind: 'machine', id: machine.id, code: 'machine_rpc_unavailable' })),
  );
  const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
  const { actionOperationAddressKey } = await import('@/sync/domains/actionOperations/qualifiedActionOperation');
  expect(actionOperationStore.getSnapshot().operationsByKey.get(actionOperationAddressKey({
    ...scope, operationId: 'operation-machine-0',
  }))?.snapshot.operationId).toBe('operation-machine-0');

  machineRpc.mockClear();
  await act(async () => publishMachineInventoryForTest(scope, machines.map((machine, index) => index === 1
    ? { ...machine, active: true, activeAt: Date.now() } : machine)));
  await flushHookEffects();
  expect(machineRpc.mock.calls).toEqual([]);
  expect(hook.getCurrent().state.items).toMatchObject([
    { kind: 'operation', operation: { operationId: 'operation-machine-0' } },
  ]);
  const refresh = hook.getCurrent().retry;
  await act(async () => refresh());
  await vi.waitFor(() => expect(hook.getCurrent().state.items).toHaveLength(2));
  expect(machineRpc.mock.calls.map(([input]) => input.machineId).sort()).toEqual(['machine-0', 'machine-1']);
  expect(hook.getCurrent().state.unavailableSources).toHaveLength(8);

  machineRpc.mockClear();
  await hook.rerender(false);
  await flushHookEffects();
  expect(machineRpc).toHaveBeenCalledTimes(0);
  expect(hook.getCurrent().state.items).toHaveLength(2);
});

it('reads every current Machine and leaves removed ones out of an all-Machine read', async () => {
  const serverId = await homes.addHome({ name: 'Activity removed', serverUrl: 'https://activity-removed.test',
    accountId: 'account-owner', accountEncryptionMode: 'plain' });
  const scope = { serverId, accountId: 'account-owner' };
  const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
  const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
  await publishMachineInventoryForTest(scope, [
    createMachineFixture({ id: 'current', active: true, activeAt: Date.now() }),
    // A removed Machine keeps its row for the Sessions that ran on it; no daemon can answer for it again.
    createMachineFixture({ id: 'removed', active: false, activeAt: 1, revokedAt: 2 }),
  ]);
  homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
  machineRpc.mockReset();
  machineRpc.mockResolvedValue({ items: [], nextCursor: null });
  const hook = await renderHook(() => useFleetActivityPage(lifetime, true));
  await vi.waitFor(() => expect(hook.getCurrent().state.status).toBe('ready'));
  expect(machineRpc.mock.calls.map(([input]) => input.machineId)).toEqual(['current']);
  expect(hook.getCurrent().state).toMatchObject({ coverage: 'complete', unavailableSources: [] });
});

/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { reactNativeWebAppState } from '@/dev/testkit/mocks/reactNative';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await import('@/sync/ops/actions/defaultActionExecutor');
const { useFleetActivityPage } = await import('./useFleetActivityPage');

beforeEach(() => homes.reset());
afterEach(() => homes.reset());

it('resumes only the interrupted continuation and replaces history on Retry, filter or Account change', async () => {
  const makeHome = async (accountId: string, ids: readonly string[]): Promise<ServerAccountScopeLifetime> => {
    const serverId = await homes.addHome({ name: accountId, serverUrl: `https://${accountId}.test`,
      accountId, accountEncryptionMode: 'plain' });
    const scope = { serverId, accountId };
    await publishMachineInventoryForTest(scope, ids.map(id => createMachineFixture({ id, active: true, activeAt: Date.now() })));
    homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
    return { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
  };
  const primary = await makeHome('activity-resume-primary', ['primary-machine', 'filtered-machine']);
  const secondary = await makeHome('activity-resume-secondary', ['filtered-machine']);
  const operations = (accountId: string, machineId: string, count: number) => ({
    items: Array.from({ length: count }, (_, index) => ({
      version: 1, operationId: `${machineId}-${index}`, revision: 1, actionId: 'machines.reboot', state: 'succeeded',
      scope: { accountId, machineId }, title: 'Reboot', createdAt: index + 1, startedAt: index + 1,
      settledAt: index + 2, cancellation: 'unsupported',
    })), nextCursor: null,
  });
  const primaryPage = operations(primary.scope.accountId, 'primary-machine', 65);
  machineRpc.mockReset();
  const accountPage = createDeferred<typeof primaryPage>();
  machineRpc.mockImplementation(async ({ machineId, serverId }: { machineId: string; serverId: string }) => {
    if (serverId === secondary.scope.serverId) return accountPage.promise;
    return machineId === 'primary-machine' ? primaryPage : operations(primary.scope.accountId, machineId, 1);
  });
  const hook = await renderHook(({ lifetime, machineId }) => useFleetActivityPage(lifetime, true, { machineId }),
    { initialProps: { lifetime: primary, machineId: 'primary-machine' } });
  const interrupted = createDeferred<typeof primaryPage>();
  const heldHead = createDeferred<typeof primaryPage>();
  try {
    await vi.waitFor(() => expect(hook.getCurrent().state.items).toHaveLength(30));
    const first = hook.getCurrent().state;
    expect(first.nextCursor?.id).toBe('operation:primary-machine:primary-machine-35');
    machineRpc.mockReturnValueOnce(interrupted.promise);
    await act(async () => hook.getCurrent().loadMore());
    await vi.waitFor(() => expect(machineRpc).toHaveBeenCalledTimes(2));
    const signal = machineRpc.mock.calls[1]?.[0].signal;
    await act(async () => hook.getCurrent().loadMore());
    expect(machineRpc).toHaveBeenCalledTimes(2);
    expect(signal.aborted).toBe(false);
    await act(async () => reactNativeWebAppState.emit('background'));
    expect(signal.aborted).toBe(true);
    await act(async () => reactNativeWebAppState.emit('active'));
    await vi.waitFor(() => expect(hook.getCurrent().state.items).toHaveLength(60));
    expect(hook.getCurrent().state.items.slice(0, 30)).toEqual(first.items);
    expect(hook.getCurrent().state.nextCursor?.id).toBe('operation:primary-machine:primary-machine-5');
    expect(machineRpc).toHaveBeenCalledTimes(3);
    await act(async () => interrupted.resolve(primaryPage));
    expect(hook.getCurrent().state.items).toHaveLength(60);
    const admitted = hook.getCurrent().state.items;
    machineRpc.mockReturnValueOnce(heldHead.promise);
    await act(async () => hook.getCurrent().retry());
    await vi.waitFor(() => expect(machineRpc).toHaveBeenCalledTimes(4));
    const headSignal = machineRpc.mock.calls[3]?.[0].signal;
    await act(async () => {
      hook.getCurrent().retry();
      hook.getCurrent().retry();
    });
    expect.soft(hook.getCurrent().state.items).toBe(admitted);
    expect.soft(headSignal.aborted).toBe(false);
    expect.soft(machineRpc).toHaveBeenCalledTimes(4);
    await act(async () => heldHead.resolve(primaryPage));
    await vi.waitFor(() => expect(hook.getCurrent().state.items).toHaveLength(30));
    expect(hook.getCurrent().state.nextCursor).toEqual(first.nextCursor);
    await hook.rerender({ lifetime: primary, machineId: 'filtered-machine' });
    await vi.waitFor(() => expect(hook.getCurrent().state.items).toMatchObject([
      { operation: { operationId: 'filtered-machine-0' } },
    ]));
    await hook.rerender({ lifetime: secondary, machineId: 'filtered-machine' });
    expect(hook.getCurrent().state).toMatchObject({ status: 'loading', items: [] });
    await act(async () => accountPage.resolve(operations(secondary.scope.accountId, 'filtered-machine', 1)));
    await vi.waitFor(() => expect(hook.getCurrent().state.items).toMatchObject([
      { operation: { operationId: 'filtered-machine-0', scope: { accountId: secondary.scope.accountId } } },
    ]));
    expect(machineRpc).toHaveBeenCalledTimes(6);
  } finally {
    await act(async () => reactNativeWebAppState.emit('active'));
    interrupted.resolve(primaryPage);
    heldHead.resolve(primaryPage);
    accountPage.resolve(operations(secondary.scope.accountId, 'filtered-machine', 1));
    await hook.unmount();
  }
});

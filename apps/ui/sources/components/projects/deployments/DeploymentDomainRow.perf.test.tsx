import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { getActionOperation } from '@/sync/ops/actionOperations';
import { DeploymentDomainsList, type DomainItem } from './DeploymentDomainRow';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/sync/ops/actionOperations', () => ({
  getActionOperation: vi.fn(),
}));
vi.mock('@/sync/store/hooks', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/sync/store/hooks')>(),
  useMachineDisplayNamesById: () => ({}),
}));

const mockedGetActionOperation = vi.mocked(getActionOperation);

function makeOperation(operationId: string, state: ActionOperationSnapshotV1['state']): ActionOperationSnapshotV1 {
  return {
    v: 1,
    operationId,
    actionId: 'deployments.domain.add',
    revision: 1,
    state,
    scope: { accountId: 'acct-1', machineId: 'machine-1' },
    createdAtMs: 1,
    updatedAtMs: 1,
    steps: [],
  } as unknown as ActionOperationSnapshotV1;
}

function makeDomainRow(id: string, hostname: string, operationId: string): DomainItem & { attached: boolean } {
  const domain = DeploymentDomainHeaderV1Schema.parse({
    v: 1,
    id,
    environmentId: 'env-1',
    targetLinkId: 'link-1',
    revision: 1,
    state: 'active',
    contentArtifactId: `artifact-${id}`,
    contentHeaderVersion: 1,
    contentBodyVersion: 1,
    createdByAccountId: 'acct-1',
    createdAtMs: 1,
    updatedAtMs: 1,
    operationAddress: { serverId: 'srv-1', machineId: 'machine-1', operationId },
  });
  return {
    domain,
    title: hostname,
    content: {
      v: 1,
      hostname,
      target: { kind: 'native', service: 'web', containerPort: 3000 },
    } as DomainItem['content'],
    attached: true,
  };
}

afterEach(() => {
  standardCleanup();
  actionOperationStore.reset();
  mockedGetActionOperation.mockReset();
  vi.restoreAllMocks();
});

it('skips terminal cached operations on refocus and subscribes once per row instead of 5N (Providers #6)', async () => {
  const terminalOp = makeOperation('op-terminal', 'succeeded');
  const runningOp = makeOperation('op-running', 'running');
  actionOperationStore.mergeSnapshots({ serverId: 'srv-1', snapshots: [terminalOp], snapshotComplete: true });

  mockedGetActionOperation.mockImplementation(async ({ operationId }) => ({
    kind: 'found',
    operation: operationId === 'op-running' ? runningOp : makeOperation(operationId, 'succeeded'),
  }));

  const subscribeSpy = vi.spyOn(actionOperationStore, 'subscribe');

  const items = [
    makeDomainRow('dom-1', 'one.example.test', 'op-terminal'),
    makeDomainRow('dom-2', 'two.example.test', 'op-running'),
    makeDomainRow('dom-3', 'three.example.test', 'op-missing'),
    ...Array.from({ length: 10 }, (_, index) => {
      const item = makeDomainRow(`settled-${index}`, `settled-${index}.example.test`, `op-settled-${index}`);
      return { ...item, domain: { ...item.domain, observedAtMs: 2, state: index % 2 === 0 ? 'active' as const : 'warning' as const } };
    }),
  ];

  let setFocused!: (focused: boolean) => void;
  function Harness() {
    const [focused, _setFocused] = React.useState(true);
    setFocused = _setFocused;
    return (
      <DeploymentDomainsList
        testID="domains"
        items={items}
        accountId="acct-1"
        serverId="srv-1"
        demand={{ mounted: true, visible: true, focused }}
        disabled={false}
        actions={{ verify: vi.fn(), remove: vi.fn() }}
      />
    );
  }

  const screen = await renderScreen(<Harness />);
  try {
    // Only non-terminal ('op-running') and missing ('op-missing') ops are fetched; terminal cached op is skipped.
    await vi.waitFor(() => expect(mockedGetActionOperation).toHaveBeenCalledTimes(2));
    const fetchedIds = mockedGetActionOperation.mock.calls.map(c => c[0].operationId).sort();
    expect(fetchedIds).toEqual(['op-missing', 'op-running']);

    // At most one store subscription per row.
    expect(subscribeSpy.mock.calls.length).toBeLessThanOrEqual(items.length);

    // Refocusing should STILL skip the terminal cached op.
    mockedGetActionOperation.mockClear();
    await act(async () => setFocused(false));
    await act(async () => setFocused(true));
    await vi.waitFor(() => expect(mockedGetActionOperation).toHaveBeenCalledTimes(1));
    expect(mockedGetActionOperation.mock.calls.map(c => c[0].operationId)).toEqual(['op-running']);
  } finally {
    await screen.unmount();
  }
});

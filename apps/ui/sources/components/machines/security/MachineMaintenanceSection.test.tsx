import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import {
  findTestInstanceByTypeWithProps,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import {
  installRealActionExecutorModuleLoader,
  serveAccountHomes,
} from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
  DEFAULT_MACHINE_MAINTENANCE_POLICY_V1,
  type MachineMaintenancePolicyV1,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { storage } from '@/sync/domains/state/storage';
import { resetScopedHomeActionExecutorsForTests } from '@/sync/ops/actions/scopedHomeActionExecutor';

vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
installDisconnectedServerSocketBoundary();
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
  ),
);
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

await loadSyncSingletonForTests();
const { MachineMaintenanceSection } = await import('./MachineMaintenanceSection');
const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
const { Item } = await import('@/components/ui/lists/Item');

const MACHINE_ID = 'shop-prod';
const prefix = 'machine-security-maintenance';
const baseline = storage.getState();

let served: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
let disposeExecutor: (() => void) | undefined;
let serverId = '';
let storedPolicy: MachineMaintenancePolicyV1;
let getCalls: Array<Record<string, unknown>>;
let setCalls: Array<Record<string, unknown>>;
let failGetOnce: boolean;

beforeEach(async () => {
  resetScopedHomeActionExecutorsForTests();
  disposeExecutor = await installRealActionExecutorModuleLoader();
  storedPolicy = {
    ...DEFAULT_MACHINE_MAINTENANCE_POLICY_V1,
    grants: { ...DEFAULT_MACHINE_MAINTENANCE_POLICY_V1.grants },
  };
  getCalls = [];
  setCalls = [];
  failGetOnce = false;

  served = await serveAccountHomes({
    homes: [
      {
        key: 'home',
        serverUrl: 'https://maintenance.example.test',
        serverIdentityId: 'srv_maintenance_test',
        accountId: 'acct-owner',
        currentAccount: true,
        settings: {
          actionsSettingsV1: {
            v: 1,
            approvalWaivedSurfaces: {
              'machines.maintenance.get': ['ui'],
              'machines.maintenance.set': ['ui'],
            },
          },
        },
      },
    ],
    route: async (req) => {
      if (req.path === '/v1/machines/maintenance/get') {
        const body = (req.body ?? {}) as Record<string, unknown>;
        getCalls.push(body);
        if (failGetOnce) {
          failGetOnce = false;
          return Response.json({ ok: false, error: 'machine_unavailable' }, { status: 404 });
        }
        return Response.json({
          ok: true,
          machineId: String(body.machineId ?? MACHINE_ID),
          policy: storedPolicy,
        });
      }
      if (req.path === '/v1/machines/maintenance/set') {
        const body = (req.body ?? {}) as {
          machineId: string;
          window: MachineMaintenancePolicyV1['window'];
          grants: MachineMaintenancePolicyV1['grants'];
        };
        setCalls.push(body);
        storedPolicy = {
          v: 1,
          window: body.window,
          grants: body.grants,
        };
        return Response.json({
          ok: true,
          machineId: body.machineId,
          policy: storedPolicy,
        });
      }
      return undefined;
    },
  });
  serverId = served.homes.home!.id;
});

afterEach(async () => {
  standardCleanup();
  await served?.dispose();
  served = undefined;
  disposeExecutor?.();
  disposeExecutor = undefined;
  resetScopedHomeActionExecutorsForTests();
  storage.setState(baseline, true);
});

describe('MachineMaintenanceSection', () => {
  it('loads maintenance policy via machines.maintenance.get and saves grant changes via machines.maintenance.set', async () => {
    storedPolicy = {
      v: 1,
      window: {
        v: 1,
        schedule: {
          kind: 'daily',
          startTime: '02:00',
          endTime: '04:00',
          timeZone: 'UTC',
        },
      },
      grants: {
        reboot: 'ask',
        osUpdates: 'ask',
        happierUpdates: 'automatic',
      },
    };

    const screen = await renderScreen(
      <MachineMaintenanceSection
        serverId={serverId}
        machineId={MACHINE_ID}
        machineName="shop-prod"
        canManage={true}
      />,
    );

    await vi.waitFor(() => {
      expect(getCalls).toEqual([{ machineId: MACHINE_ID }]);
      const osRow = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
        testID: `${prefix}:grant-osUpdates`,
      });
      expect(osRow?.props.value).toBe('ask');
    }, { timeout: 5000 });

    const happierRow = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
      testID: `${prefix}:grant-happierUpdates`,
    });
    expect(happierRow?.props.value).toBe('automatic');

    const osRow = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
      testID: `${prefix}:grant-osUpdates`,
    });
    await React.act(async () => {
      osRow?.props.onChange('automatic');
    });

    await vi.waitFor(() => {
      expect(setCalls).toHaveLength(1);
    }, { timeout: 5000 });
    expect(setCalls[0]).toEqual({
      machineId: MACHINE_ID,
      window: storedPolicy.window,
      grants: {
        reboot: 'ask',
        osUpdates: 'automatic',
        happierUpdates: 'automatic',
      },
    });
    await vi.waitFor(() => {
      const updatedOsRow = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
        testID: `${prefix}:grant-osUpdates`,
      });
      expect(updatedOsRow?.props.value).toBe('automatic');
    }, { timeout: 5000 });
  });

  it('enables and disables the maintenance window via machines.maintenance.set', async () => {
    const screen = await renderScreen(
      <MachineMaintenanceSection
        serverId={serverId}
        machineId={MACHINE_ID}
        machineName="shop-prod"
        canManage={true}
      />,
    );

    await vi.waitFor(() => {
      const windowRow = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
        testID: `${prefix}:window-kind`,
      });
      expect(windowRow?.props.value).toBe('off');
    }, { timeout: 5000 });

    const windowRow = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
      testID: `${prefix}:window-kind`,
    });
    await React.act(async () => {
      windowRow?.props.onChange('daily');
    });

    await vi.waitFor(() => {
      expect(setCalls).toHaveLength(1);
    }, { timeout: 5000 });
    expect(setCalls[0]).toMatchObject({
      machineId: MACHINE_ID,
      window: {
        v: 1,
        schedule: {
          kind: 'daily',
          startTime: expect.stringMatching(/^([01]\d|2[0-3]):([0-5]\d)$/),
          endTime: expect.stringMatching(/^([01]\d|2[0-3]):([0-5]\d)$/),
          timeZone: expect.any(String),
        },
      },
      grants: DEFAULT_MACHINE_MAINTENANCE_POLICY_V1.grants,
    });
  });

  it('renders loaded policy read-only when canManage is false', async () => {
    const screen = await renderScreen(
      <MachineMaintenanceSection
        serverId={serverId}
        machineId={MACHINE_ID}
        machineName="shop-prod"
        canManage={false}
      />,
    );

    await vi.waitFor(() => {
      const rebootRow = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
        testID: `${prefix}:grant-reboot`,
      });
      expect(rebootRow?.props.disabled).toBe(true);
    }, { timeout: 5000 });
    expect(setCalls).toHaveLength(0);
  });

  it('shows Retry when machines.maintenance.get fails and recovers on retry', async () => {
    failGetOnce = true;

    const screen = await renderScreen(
      <MachineMaintenanceSection
        serverId={serverId}
        machineId={MACHINE_ID}
        machineName="shop-prod"
        canManage={true}
      />,
    );

    await vi.waitFor(() => {
      const retryItem = findTestInstanceByTypeWithProps(screen, Item, {
        testID: `${prefix}:retry`,
      });
      expect(retryItem).toBeDefined();
    }, { timeout: 5000 });

    const retryItem = findTestInstanceByTypeWithProps(screen, Item, {
      testID: `${prefix}:retry`,
    });
    await React.act(async () => {
      retryItem?.props.onPress?.();
    });

    await vi.waitFor(() => {
      expect(getCalls).toHaveLength(2);
      const osRow = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
        testID: `${prefix}:grant-osUpdates`,
      });
      expect(osRow?.props.value).toBe('ask');
    }, { timeout: 5000 });
  });
});

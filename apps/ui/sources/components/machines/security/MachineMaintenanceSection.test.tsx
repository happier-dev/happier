import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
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
  type MachineMaintenanceSetInputV1,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';
import type { MachineRepairStateV1Schema } from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import { readCachedDeviceTimeZone } from '@/utils/datetime/cachedIntlFormatters';
import { storage } from '@/sync/domains/state/storage';
import { resetScopedHomeActionExecutorsForTests } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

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
const { LocalTimeField, WeekdaysField } = await import('@/components/ui/dateTime/LocalScheduleFields');
const { LocalDateTimeEditor } = await import('@/components/ui/dateTime/LocalDateTimeEditor');
const { ScheduleTimeZoneField } = await import('@/components/workflows/triggers/ScheduleTimeZoneField');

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
let failRepairOnce: boolean;
let refuseRepair: boolean;
let repairState: ReturnType<typeof MachineRepairStateV1Schema.parse> | null;
let customGetHandler:
  | ((body: Record<string, unknown>) => Promise<Response> | Response | undefined)
  | undefined;
let customSetHandler:
  | ((body: MachineMaintenanceSetInputV1) => Promise<Response> | Response | undefined)
  | undefined;

function projectStoredPolicy(includeServiceRestart: unknown): MachineMaintenancePolicyV1 {
  if (includeServiceRestart === true) return storedPolicy;
  const { serviceRestart: _serviceRestart, ...grants } = storedPolicy.grants;
  return { ...storedPolicy, grants };
}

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
  repairState = null;
  customGetHandler = undefined;
  customSetHandler = undefined;
  failRepairOnce = false;
  refuseRepair = false;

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
      if (req.path === '/v1/machines/repair/get') {
        if (failRepairOnce) {
          failRepairOnce = false;
          return Response.json({ error: 'internal_error' }, { status: 503 });
        }
        if (refuseRepair) return Response.json({ ok: false, error: 'machine_access_denied' }, { status: 403 });
        return Response.json(repairState ?? { state: 'off' });
      }
      if (req.path === '/v1/machines/maintenance/get') {
        const body = (req.body ?? {}) as Record<string, unknown>;
        getCalls.push(body);
        const custom = await customGetHandler?.(body);
        if (custom) return custom;
        if (failGetOnce) {
          failGetOnce = false;
          return Response.json({ ok: false, error: 'machine_unavailable' }, { status: 404 });
        }
        return Response.json({
          ok: true,
          machineId: String(body.machineId ?? MACHINE_ID),
          policy: projectStoredPolicy(body.includeServiceRestart),
        });
      }
      if (req.path === '/v1/machines/maintenance/set') {
        const body = req.body as MachineMaintenanceSetInputV1;
        setCalls.push(body);
        const custom = await customSetHandler?.(body);
        if (custom) return custom;
        storedPolicy = {
          v: 1,
          window: body.window === undefined ? storedPolicy.window : body.window,
          grants: { ...storedPolicy.grants, ...body.grants },
        };
        return Response.json({
          ok: true,
          machineId: body.machineId,
          policy: projectStoredPolicy(body.includeServiceRestart),
        });
      }
      return undefined;
    },
  });
  serverId = served.homes.home!.id;
});

afterEach(async () => {
  vi.useRealTimers();
  standardCleanup();
  await served?.dispose();
  served = undefined;
  disposeExecutor?.();
  disposeExecutor = undefined;
  resetScopedHomeActionExecutorsForTests();
  storage.setState(baseline, true);
});

describe('MachineMaintenanceSection', () => {
  it('saves only the edited grant and keeps a permission withdrawn after this screen opened', async () => {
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
    // The other device has turned off Happier updates since this screen opened.
    storedPolicy = { ...storedPolicy, grants: { ...storedPolicy.grants, happierUpdates: 'off' } };
    await React.act(async () => {
      osRow?.props.onChange('automatic');
    });

    await vi.waitFor(() => {
      expect(setCalls).toHaveLength(1);
    }, { timeout: 5000 });
    expect(storedPolicy.grants.happierUpdates).toBe('off');
    expect(setCalls[0]).toEqual({ machineId: MACHINE_ID, grants: { osUpdates: 'automatic' } });
    await vi.waitFor(() => {
      const updatedOsRow = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
        testID: `${prefix}:grant-osUpdates`,
      });
      expect(updatedOsRow?.props.value).toBe('automatic');
    }, { timeout: 5000 });
  });

  it('refreshes a grant changed elsewhere while keeping the open window draft', async () => {
    storedPolicy = { v: 1, grants: { ...DEFAULT_MACHINE_MAINTENANCE_POLICY_V1.grants, reboot: 'automatic' },
      window: { v: 1, schedule: { kind: 'daily', startTime: '02:00', endTime: '04:00', timeZone: 'UTC' } } };
    const screen = await renderScreen(
      <MachineMaintenanceSection serverId={serverId} machineId={MACHINE_ID} machineName="shop-prod" canManage={true} />,
    );
    const reboot = () => findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, { testID: `${prefix}:grant-reboot` });
    const start = () => findTestInstanceByTypeWithProps(screen, LocalTimeField, { testID: `${prefix}:window-editor-start` });
    await vi.waitFor(() => expect(reboot()?.props.value).toBe('automatic'), { timeout: 5000 });
    await screen.pressByTestIdAsync(`${prefix}:window-schedule`);
    await React.act(async () => start()?.props.onChange('02:30'));
    expect(start()?.props.value).toBe('02:30');

    await React.act(async () => {
      publishHomeAccountChange(serverId, ['another-machine'], { changeKinds: ['machine'], feedPageConsumed: true });
      publishHomeAccountChange(serverId, [MACHINE_ID], { changeKinds: ['session'], feedPageConsumed: true });
    });
    expect(getCalls).toHaveLength(1);

    storedPolicy = { ...storedPolicy, grants: { ...storedPolicy.grants, reboot: 'ask' } };
    await React.act(async () => {
      publishHomeAccountChange(serverId, [MACHINE_ID], { changeKinds: ['machine'], feedPageConsumed: true });
    });
    await vi.waitFor(() => expect(reboot()?.props.value).toBe('ask'), { timeout: 5000 });
    expect(start()?.props.value).toBe('02:30');
    expect(getCalls).toHaveLength(2);
    expect(setCalls).toHaveLength(0);
  });

  it('offers automatic service restart for ready SSH repair', async () => {
    repairState = { state: 'off' };
    storedPolicy = { ...storedPolicy, grants: { ...storedPolicy.grants, serviceRestart: 'automatic' } };
    const screen = await renderScreen(
      <MachineMaintenanceSection
        serverId={serverId}
        machineId={MACHINE_ID}
        machineName="shop-prod"
        canManage={true}
      />,
    );

    const grantRow = (kind: string) => findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
      testID: `${prefix}:grant-${kind}`,
    });
    const publishMachineChange = () => React.act(async () => {
      publishHomeAccountChange(serverId, [MACHINE_ID], { changeKinds: ['machine'], feedPageConsumed: true });
    });

    await vi.waitFor(() => expect(grantRow('reboot')?.props.value).toBe('ask'));
    expect(grantRow('serviceRestart')).toBeUndefined();
    expect(getCalls[0]).toEqual({ machineId: MACHINE_ID });

    repairState = { state: 'ready' };
    await publishMachineChange();
    await vi.waitFor(() => expect(grantRow('serviceRestart')?.props.value).toBe('automatic'));
    expect(screen.findByTestId(`${prefix}:service-restart-by-hand`)).toBeNull();
    expect(getCalls[1]).toEqual({ machineId: MACHINE_ID, includeServiceRestart: true });

    await React.act(async () => grantRow('serviceRestart')?.props.onChange('off'));
    await vi.waitFor(() => expect(grantRow('serviceRestart')?.props.value).toBe('off'));
    expect(setCalls).toEqual([{ machineId: MACHINE_ID, includeServiceRestart: true, grants: { serviceRestart: 'off' } }]);

    repairState = {
      state: 'ready',
      broker: {
        installationId: 'repair-installation',
        target: {
          address: 'shop.example.test',
          port: 22,
          hostKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB${'B'.repeat(42)}`,
          publicKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA${'A'.repeat(42)}`,
        },
      },
    };
    await publishMachineChange();
    await vi.waitFor(() => expect(grantRow('serviceRestart')?.props.value).toBe('off'));
    expect(getCalls[2]).toEqual({ machineId: MACHINE_ID, includeServiceRestart: true });
    expect(screen.findByTestId(`${prefix}:service-restart-by-hand`)).toBeNull();

    // This device can't withdraw the permission; the choice is saved all the same.
    const permitted: MachineMaintenancePolicyV1 = {
      ...storedPolicy,
      window: { v: 1, schedule: { kind: 'daily', startTime: '02:00', endTime: '04:00', timeZone: 'Europe/Amsterdam' } },
      grants: { ...storedPolicy.grants, serviceRestart: 'automatic' },
      repairPermission: {
        permissionId: '5b0f2b52-6a0c-4f3e-9a55-0c0c6e1f7a10', permissionDigest: Buffer.alloc(32, 5).toString('base64url'),
        brokerId: 'broker', receiptPublicKey: Buffer.alloc(1952, 7).toString('base64url'),
      },
    };
    storedPolicy = permitted;
    await publishMachineChange();
    await vi.waitFor(() => expect(grantRow('serviceRestart')?.props.value).toBe('automatic'));
    const windowRow = () => findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, { testID: `${prefix}:window-kind` });
    await vi.waitFor(() => expect(windowRow()?.props.value).toBe('daily'));
    await React.act(async () => windowRow()?.props.onChange('off'));
    await vi.waitFor(() => expect(windowRow()?.props.value).toBe('off'));
    expect(setCalls.at(-1)).toEqual({
      machineId: MACHINE_ID, includeServiceRestart: true, window: null, repairPermission: null,
    });

    storedPolicy = permitted;
    await publishMachineChange();
    await vi.waitFor(() => expect(windowRow()?.props.value).toBe('daily'));
    await React.act(async () => grantRow('serviceRestart')?.props.onChange('ask'));
    await vi.waitFor(() => expect(grantRow('serviceRestart')?.props.value).toBe('ask'));
    expect(setCalls.at(-1)).toEqual({
      machineId: MACHINE_ID, includeServiceRestart: true, grants: { serviceRestart: 'ask' }, repairPermission: null,
    });

    repairState = { state: 'authentication_failed' };
    await publishMachineChange();
    await vi.waitFor(() => expect(screen.findByTestId(`${prefix}:repair-authentication-failed`)).toBeTruthy());
    expect(grantRow('serviceRestart')).toBeUndefined();
    expect(screen.findByTestId(`${prefix}:service-restart-by-hand`)).toBeNull();
    expect(grantRow('reboot')?.props.value).toBe('ask');
  });

  it('enables a new maintenance window in the current device time zone after travel', async () => {
    const DateTimeFormat = Intl.DateTimeFormat;
    let deviceTimeZone = 'America/New_York';
    const formatter = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locales, options) {
      return new DateTimeFormat(locales, { timeZone: deviceTimeZone, ...options });
    });
    onTestFinished(() => { formatter.mockRestore(); });

    expect(readCachedDeviceTimeZone()).toBe('America/New_York');
    deviceTimeZone = 'Europe/Amsterdam';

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
          timeZone: 'Europe/Amsterdam',
        },
      },
    });
  });

  it('shows a dated window as Once and converts it to Daily without changing its hours or zone', async () => {
    const times = { startTime: '21:00', endTime: '23:00', timeZone: 'Europe/Paris' };
    storedPolicy = { ...DEFAULT_MACHINE_MAINTENANCE_POLICY_V1,
      window: { v: 1, schedule: { kind: 'once', date: '2027-01-03', ...times } } };
    const open = () => renderScreen(
      <MachineMaintenanceSection serverId={serverId} machineId={MACHINE_ID} machineName="shop-prod" canManage={true} />,
    );
    const screen = await open();
    const kind = (target: typeof screen) => findTestInstanceByTypeWithProps(target, SegmentedChoiceItem, {
      testID: `${prefix}:window-kind`,
    });
    await vi.waitFor(() => expect(kind(screen)?.props.value).toBe('once'));
    await React.act(async () => kind(screen)?.props.onChange('daily'));
    await vi.waitFor(() => expect(storedPolicy.window).toEqual({ v: 1, schedule: { kind: 'daily', ...times } }));
    await screen.unmount();
    const reopened = await open();
    await vi.waitFor(() => expect(kind(reopened)?.props.value).toBe('daily'));
  });

  it('makes a one-time window by its own time zone, keeps it after reopening and goes back to weekly', async () => {
    // 23:30 on 29 December in Los Angeles, already the 30th in UTC and in the zone of most devices.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-30T07:30:00Z') });
    const times = { startTime: '02:00', endTime: '04:00', timeZone: 'America/Los_Angeles' };
    storedPolicy = { ...DEFAULT_MACHINE_MAINTENANCE_POLICY_V1, window: { v: 1, schedule: { kind: 'weekly', daysOfWeek: ['sun'], ...times } } };
    const open = () => renderScreen(
      <MachineMaintenanceSection serverId={serverId} machineId={MACHINE_ID} machineName="shop-prod" canManage={true} />,
    );
    let screen = await open();
    const kind = () => findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, { testID: `${prefix}:window-kind` });
    const date = () => findTestInstanceByTypeWithProps(screen, LocalDateTimeEditor, { testIDPrefix: `${prefix}:window-editor-once` });
    const time = (part: 'start' | 'end') => findTestInstanceByTypeWithProps(screen, LocalTimeField, { testID: `${prefix}:window-editor-${part}` });
    const past = () => screen.findAllByTestId(`${prefix}:window-editor-once-past`).length > 0;
    const summary = () => findTestInstanceByTypeWithProps(screen, Item, { testID: `${prefix}:window-schedule` })?.props.subtitle;
    const weekly = storedPolicy.window;
    const onceWindow = (day: string) => ({ v: 1, schedule: { kind: 'once', date: day, ...times } });
    await vi.waitFor(() => expect(kind()?.props.value).toBe('weekly'), { timeout: 5000 });
    expect(kind()?.props.options.map((option: { id: string }) => option.id)).toEqual(['off', 'daily', 'weekly', 'once']);

    const savedSummary = summary();
    const { t } = await import('@/text');

    // The weekly editor is open: choosing Once replaces it with the date.
    await screen.pressByTestIdAsync(`${prefix}:window-schedule`);
    await React.act(async () => kind()?.props.onChange('once'));
    await vi.waitFor(() => expect(date()?.props.value.date).toBe('2026-12-30'), { timeout: 5000 });
    expect(past()).toBe(false);
    // It is a proposal: the weekly window stays saved and is what the page says is in force.
    expect(kind()?.props.value).toBe('once');
    expect(setCalls).toHaveLength(0);
    expect(summary()).toBe(t('machineMaintenance.windowInEffect', { schedule: savedSummary }));

    // Cancel goes back to the weekly window and its days.
    await screen.pressByTestIdAsync(`${prefix}:window-editor-cancel`);
    expect(kind()?.props.value).toBe('weekly');
    await screen.pressByTestIdAsync(`${prefix}:window-schedule`);
    await vi.waitFor(() => expect(date()).toBeFalsy());
    expect(findTestInstanceByTypeWithProps(screen, WeekdaysField, { testID: `${prefix}:window-editor-days` })?.props.days).toEqual(['sun']);
    expect(setCalls).toHaveLength(0);
    expect(storedPolicy.window).toEqual(weekly);
    await React.act(async () => kind()?.props.onChange('once'));
    await vi.waitFor(() => expect(date()?.props.value.date).toBe('2026-12-30'), { timeout: 5000 });

    // The 29th at 02:00 is over in Los Angeles: one sentence, nothing saved.
    await React.act(async () => date()?.props.onChange({ date: '2026-12-29', time: '02:00' }));
    expect(past()).toBe(true);
    await screen.pressByTestIdAsync(`${prefix}:window-editor-save`);
    expect(setCalls).toHaveLength(0);
    // The same day over midnight is still running, so it can be saved.
    await React.act(async () => time('start')?.props.onChange('23:00'));
    expect(past()).toBe(false);
    await React.act(async () => time('start')?.props.onChange('02:00'));
    await React.act(async () => date()?.props.onChange({ date: '2027-01-09', time: '02:00' }));

    // A change made elsewhere arrives while the date is still a draft.
    storedPolicy = { ...storedPolicy, grants: { ...storedPolicy.grants, reboot: 'automatic' } };
    await React.act(async () => {
      publishHomeAccountChange(serverId, [MACHINE_ID], { changeKinds: ['machine'], feedPageConsumed: true });
    });
    await vi.waitFor(() => expect(findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, { testID: `${prefix}:grant-reboot` })?.props.value)
      .toBe('automatic'), { timeout: 5000 });
    expect(date()?.props.value.date).toBe('2027-01-09');
    await screen.pressByTestIdAsync(`${prefix}:window-editor-save`);
    await vi.waitFor(() => expect(storedPolicy.window).toEqual(onceWindow('2027-01-09')), { timeout: 5000 });
    expect(setCalls).toHaveLength(1);

    await screen.unmount();
    screen = await open();
    await vi.waitFor(() => expect(kind()?.props.value).toBe('once'), { timeout: 5000 });
    await screen.pressByTestIdAsync(`${prefix}:window-schedule`);
    expect(date()?.props.value.date).toBe('2027-01-09');
    await React.act(async () => kind()?.props.onChange('weekly'));
    await vi.waitFor(() => expect(storedPolicy.window).toEqual({ v: 1, schedule: { kind: 'weekly', daysOfWeek: ['sun'], ...times } }), { timeout: 5000 });
    await vi.waitFor(() => expect(kind()?.props).toMatchObject({ value: 'weekly', disabled: false }), { timeout: 5000 });
    await screen.pressByTestIdAsync(`${prefix}:window-schedule`);
    await vi.waitFor(() => expect(date()).toBeFalsy());
    expect(findTestInstanceByTypeWithProps(screen, WeekdaysField, { testID: `${prefix}:window-editor-days` })?.props.days).toEqual(['sun']);
  });

  it('saves edited days, times and time zone as one change', async () => {
    storedPolicy = { v: 1, grants: DEFAULT_MACHINE_MAINTENANCE_POLICY_V1.grants,
      window: { v: 1, schedule: { kind: 'daily', startTime: '02:00', endTime: '04:00', timeZone: 'UTC' } } };
    const screen = await renderScreen(
      <MachineMaintenanceSection serverId={serverId} machineId={MACHINE_ID} machineName="shop-prod" canManage={true} />,
    );
    const press = async (testID: string) => {
      await vi.waitFor(() => expect(screen.findByTestId(testID)).toBeTruthy(), { timeout: 5000 });
      await screen.pressByTestIdAsync(testID);
    };
    await press(`${prefix}:window-schedule`);
    const field = (Type: React.ElementType, testID: string) => {
      const found = findTestInstanceByTypeWithProps(screen, Type, { testID });
      if (!found) throw new Error(`missing ${testID}`);
      return found;
    };
    await React.act(async () => field(WeekdaysField, `${prefix}:window-editor-days`).props.onChange(['sat', 'sun']));
    await React.act(async () => field(LocalTimeField, `${prefix}:window-editor-start`).props.onChange('23:30'));
    await React.act(async () => field(LocalTimeField, `${prefix}:window-editor-end`).props.onChange('23:30'));
    await React.act(async () => field(ScheduleTimeZoneField, `${prefix}:window-editor-time-zone`).props.onChange('Europe/Paris'));
    // A window that ends when it starts is no window: nothing is saved and the end time says so.
    await press(`${prefix}:window-editor-save`);
    expect(setCalls).toHaveLength(0);
    expect(field(LocalTimeField, `${prefix}:window-editor-end`).props.invalid).toBe(true);
    await React.act(async () => field(LocalTimeField, `${prefix}:window-editor-end`).props.onChange('01:15'));
    await press(`${prefix}:window-editor-save`);
    await vi.waitFor(() => expect(setCalls).toEqual([{ machineId: MACHINE_ID,
      window: { v: 1, schedule: { kind: 'weekly', daysOfWeek: ['sat', 'sun'], startTime: '23:30', endTime: '01:15', timeZone: 'Europe/Paris' } },
    }]), { timeout: 5000 });
    await vi.waitFor(() => expect(findTestInstanceByTypeWithProps(screen, Item, { testID: `${prefix}:window-schedule` })?.props.subtitle)
      .toContain('23:30–01:15 (Europe/Paris)'), { timeout: 5000 });
  });

  it('renders loaded policy read-only when canManage is false', async () => {
    refuseRepair = true;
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

  it.each(['maintenance', 'repair'])('shows Retry when the %s read fails and recovers on retry', async (read) => {
    failGetOnce = read === 'maintenance';
    failRepairOnce = read === 'repair';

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
      expect(getCalls.at(-1)).toMatchObject({ machineId: MACHINE_ID });
      const osRow = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
        testID: `${prefix}:grant-osUpdates`,
      });
      expect(osRow?.props.value).toBe('ask');
    }, { timeout: 5000 });
  });

  it('keeps maintenance available after a typed repair refusal', async () => {
    refuseRepair = true;
    const screen = await renderScreen(
      <MachineMaintenanceSection serverId={serverId} machineId={MACHINE_ID} machineName="shop-prod" canManage />,
    );
    await vi.waitFor(() => {
      expect(findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, { testID: `${prefix}:grant-reboot` })).toBeDefined();
    }, { timeout: 5000 });
    expect(findTestInstanceByTypeWithProps(screen, Item, { testID: `${prefix}:retry` })).toBeUndefined();
  });

  it('resets stale policy immediately and aborts an in-flight save when switching machineId', async () => {
    const policyA: MachineMaintenancePolicyV1 = {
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
        osUpdates: 'automatic',
        happierUpdates: 'automatic',
      },
    };
    const policyB: MachineMaintenancePolicyV1 = {
      v: 1,
      window: null,
      grants: {
        reboot: 'off',
        osUpdates: 'off',
        happierUpdates: 'ask',
      },
    };

    let releaseGetB: ((response: Response) => void) | undefined;
    let releaseSetA: ((response: Response) => void) | undefined;

    customGetHandler = (body) => {
      if (body.machineId === 'machine-a') {
        return Response.json({ ok: true, machineId: 'machine-a', policy: policyA });
      }
      if (body.machineId === 'machine-b') {
        return new Promise<Response>((resolve) => {
          releaseGetB = resolve;
        });
      }
      return undefined;
    };

    customSetHandler = (body) => {
      if (body.machineId === 'machine-a') {
        return new Promise<Response>((resolve) => {
          releaseSetA = resolve;
        });
      }
      return undefined;
    };

    const screen = await renderScreen(
      <MachineMaintenanceSection
        serverId={serverId}
        machineId="machine-a"
        machineName="Machine A"
        canManage={true}
      />,
    );

    await vi.waitFor(() => {
      const osRow = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
        testID: `${prefix}:grant-osUpdates`,
      });
      expect(osRow?.props.value).toBe('automatic');
    }, { timeout: 5000 });

    const osRowA = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
      testID: `${prefix}:grant-osUpdates`,
    });
    await React.act(async () => {
      osRowA?.props.onChange('ask');
    });

    await vi.waitFor(() => {
      expect(setCalls).toHaveLength(1);
      expect(releaseSetA).toBeDefined();
    }, { timeout: 5000 });

    await screen.update(
      <MachineMaintenanceSection
        serverId={serverId}
        machineId="machine-b"
        machineName="Machine B"
        canManage={true}
      />,
    );

    // While Machine B's GET is still in flight, Machine A's toggles must not remain
    // rendered/interactive.
    expect(
      findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
        testID: `${prefix}:grant-osUpdates`,
      }),
    ).toBeUndefined();
    expect(
      findTestInstanceByTypeWithProps(screen, Item, {
        testID: `${prefix}:loading`,
      }),
    ).toBeDefined();

    await vi.waitFor(() => {
      expect(releaseGetB).toBeDefined();
    }, { timeout: 5000 });

    await React.act(async () => {
      releaseGetB?.(Response.json({ ok: true, machineId: 'machine-b', policy: policyB }));
    });

    await vi.waitFor(() => {
      const osRowB = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
        testID: `${prefix}:grant-osUpdates`,
      });
      expect(osRowB?.props.value).toBe('off');
      const windowRowB = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
        testID: `${prefix}:window-kind`,
      });
      expect(windowRowB?.props.value).toBe('off');
    }, { timeout: 5000 });

    // Even when Machine A's previously in-flight save settles AFTER Machine B has loaded,
    // aborting saveAbortRef on target switch guarantees Machine A's response is ignored.
    await React.act(async () => {
      releaseSetA?.(
        Response.json({
          ok: true,
          machineId: 'machine-a',
          policy: { ...policyA, grants: { ...policyA.grants, osUpdates: 'ask' } },
        }),
      );
      await Promise.resolve();
    });

    const osRowBAfterLateSet = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
      testID: `${prefix}:grant-osUpdates`,
    });
    expect(osRowBAfterLateSet?.props.value).toBe('off');
    const windowRowBAfterLateSet = findTestInstanceByTypeWithProps(screen, SegmentedChoiceItem, {
      testID: `${prefix}:window-kind`,
    });
    expect(windowRowBAfterLateSet?.props.value).toBe('off');
    expect(setCalls).toHaveLength(1);
  });
});

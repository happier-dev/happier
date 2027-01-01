import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import type { ManagedInventorySectionsState } from '@/components/store/inventory/ManagedInventorySections';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

let latestInventoryState: ManagedInventorySectionsState;
let triggerSectionRerender: (() => void) | null = null;
let serviceCheckListRenders = 0;

vi.mock('@/components/machines/page/MachineManagedInventorySection', () => ({
  MachineManagedInventorySection: (props: { children: (state: ManagedInventorySectionsState) => React.ReactNode }) => {
    const [, bump] = React.useReducer((n: number) => n + 1, 0);
    triggerSectionRerender = bump;
    return <>{props.children(latestInventoryState)}</>;
  },
}));

vi.mock('@/components/projects/deployments/ServiceCheckList', () => ({
  useServiceCheckSelection: () => ({
    selection: { selectedKey: null, open: vi.fn(), close: vi.fn() },
    details: null,
    closeCheck: vi.fn(),
  }),
  ServiceCheckList: () => {
    serviceCheckListRenders += 1;
    return null;
  },
}));

vi.mock('@/components/projects/deployments/useServiceCheckOfflineObservers', () => ({
  useServiceCheckIdleObservers: () => new Set<string>(),
}));

vi.mock('@/components/projects/deployments/serviceCheckPresentation', () => ({
  serviceCheckMonitorSummary: () => ({ down: 0, degraded: 0, passing: 1, notChecked: 0 }),
}));

vi.mock('@/sync/store/hooks', async importOriginal => ({
  ...await importOriginal<typeof import('@/sync/store/hooks')>(),
  useActiveServerAccountScopeLifetime: () => null,
}));

vi.mock('@/components/ui/presentation/PluginSurfaceFocusEligibility', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/ui/presentation/PluginSurfaceFocusEligibility')>(),
  useLayoutPresentationActive: () => true,
}));

vi.mock('@/components/appShell/panes/details/DetailsPaneHost', () => ({
  DetailsPaneHost: (props: { main: React.ReactNode }) => <>{props.main}</>,
}));

vi.mock('@/components/ui/lists/ItemList', () => ({
  ItemList: (props: { children: React.ReactNode }) => <>{props.children}</>,
}));

vi.mock('@/components/navigation/shell/MainScreenHeader', () => ({
  MainScreenHeader: () => null,
}));

const { MonitoringScreen } = await import('./MonitoringScreen');

afterEach(() => {
  standardCleanup();
  triggerSectionRerender = null;
  serviceCheckListRenders = 0;
});

it('holds React.memo(MonitoringBody) with 0 redundant re-renders when state.rows and family are stable (W3-4)', async () => {
  const checkRow = { kind: 'configuredCheck', key: 'check-1', native: { name: 'Shop' } } as unknown as ManagedConfiguredCheckRow;
  const stableRows = [checkRow] as ManagedInventorySectionsState['rows'];
  const stableFamily = {
    kind: 'configuredCheck',
    result: { coverage: { partial: { kind: 'paged' } }, continuation: vi.fn() },
  } as unknown as ManagedInventorySectionsState['families'][number];

  latestInventoryState = {
    rows: stableRows,
    families: [stableFamily],
  } as unknown as ManagedInventorySectionsState;

  const screen = await renderScreen(<MonitoringScreen />);
  try {
    expect(serviceCheckListRenders).toBe(1);

    // Re-render MachineManagedInventorySection with a new state object carrying the SAME stable rows and family.
    latestInventoryState = {
      rows: stableRows,
      families: [stableFamily],
    } as unknown as ManagedInventorySectionsState;

    await act(async () => {
      triggerSectionRerender?.();
    });

    // React.memo(MonitoringBody) must hold: 0 redundant re-renders.
    expect(serviceCheckListRenders).toBe(1);
  } finally {
    await screen.unmount();
  }
});

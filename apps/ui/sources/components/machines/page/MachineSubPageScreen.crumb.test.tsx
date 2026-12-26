// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import {
  createMachineFixture,
  findTestInstanceByTypeWithProps,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import {
  installDisconnectedServerSocketBoundary,
  restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';

const probe = vi.hoisted(() => ({ rpc: vi.fn(), page: 'doctor', width: 1440 }));
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
      params: {
        id: 'crumb-machine',
        serverId: 'srv_machine_crumb',
        get page() { return probe.page; },
      },
    }).module,
);
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({
      width: probe.width,
      height: 1000,
      scale: 1,
      fontScale: 1,
    }),
    Dimensions: {
      get: () => ({ width: probe.width, height: 1000, scale: 1, fontScale: 1 }),
      addEventListener: () => ({ remove: () => {} }),
    },
  }),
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
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  async () =>
    (
      await import('@/dev/testkit/mocks/serverScopedRpc')
    ).createServerScopedMachineRpcBoundaryMock(probe.rpc),
);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { MachineSubPageScreen } = await import('./MachineSubPageScreen');
const { MachineTabSubHead } = await import('./MachineTabSubHead');
const { MachinesDoorProvider } = await import('./machinesDoor');
const { storage } = await import('@/sync/domains/state/storageStore');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/navigationTitleChrome');
const { router } = await import('expo-router');
const { t } = await import('@/text');

beforeEach(() => {
  probe.page = 'doctor';
  probe.width = 1440;
  vi.mocked(router.dismissTo).mockClear();
  installReactDomPortalBoundaryForTests();
  probe.rpc.mockImplementation(() => new Promise(() => {}));
});
afterEach(() => {
  standardCleanup();
  vi.restoreAllMocks();
  probe.rpc.mockReset();
});

async function openSubPage(hydrating: boolean, phoneDoor?: 'rail' | 'settings') {
  const serverId = 'srv_machine_crumb';
  const connection = await restoreServerAccountForTest({
    serverUrl: 'https://machine-crumb.example.test',
    serverIdentityId: serverId,
  });
  onTestFinished(() => connection.dispose());
  const settled = createMachineFixture({
    id: 'crumb-machine',
    active: true,
    activeAt: Date.now(),
    storageMode: 'plain',
  });
  // Its row is listed, but its details are still being read (no metadata, no availability verdict yet).
  const machine = hydrating
    ? { ...settled, metadata: null, availability: undefined }
    : settled;
  storage.setState({
    isDataReady: true,
    machines: { [machine.id]: machine },
    machineListByServerId: { [serverId]: [machine] },
    machineListStatusByServerId: { [serverId]: 'idle' },
  });
  const body = (
    <AuthProvider initialCredentials={connection.credentials}>
      <AppPaneProvider><MachineSubPageScreen /></AppPaneProvider>
    </AuthProvider>
  );
  const screen = await renderScreen(phoneDoor
    ? <MachinesDoorProvider door={phoneDoor}>
        <NavigationTitleChromeProvider showsTitle>{body}</NavigationTitleChromeProvider>
      </MachinesDoorProvider>
    : body);
  onTestFinished(() => screen.unmount());
  return screen;
}

it('keeps the Agents purpose with its page heading', async () => {
  probe.page = 'agents';
  const screen = await openSubPage(false);
  expect(screen.root.findByType(MachineTabSubHead).props.description).toBe(t('machineAgents.sectionDescription'));
});

async function crumbFor(hydrating: boolean) {
  const screen = await openSubPage(hydrating);
  return findTestInstanceByTypeWithProps(screen, MachineTabSubHead, {
    testID: 'machine-sub-page-header-doctor',
  })?.props.back?.label;
}

it('never names the way back with the loading placeholder while the Machine is still being read', async () => {
  const label = await crumbFor(true);
  expect(label).toBe(t('machine.back'));
});

it('names the way back for the Machine once its name is read', async () => {
  const label = await crumbFor(false);
  expect(label).not.toBe(t('machine.back'));
  expect(typeof label === 'string' && label.length > 0).toBe(true);
});

it.each([
  ['computer', 'rail', '/machines'],
  ['doctor', 'settings', '/settings/machines'],
] as const)('opens the Machine from a direct phone %s page through the %s door', async (page, door, root) => {
  probe.page = page;
  probe.width = 390;
  const screen = await openSubPage(false, door);
  const up = screen.findHostByTestId(`machine-sub-page-back-${page}`);
  // It has no href, and a link without one ignores Enter in a browser.
  expect(up?.props.role ?? up?.props.accessibilityRole).toBe('button');
  expect(up?.props.accessibilityLabel).toBeTruthy();
  await screen.pressByTestIdAsync(`machine-sub-page-back-${page}`);
  expect(router.dismissTo).toHaveBeenLastCalledWith(`${root}/crumb-machine?serverId=srv_machine_crumb`);
});

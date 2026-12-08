// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createHydratedPlainMachineFixture,
  createMachineReadBatchResponseFixture,
  createPlainMachineRowFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { MachineReadBatchRequestV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import {
  installDisconnectedServerSocketBoundary,
  restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';

// Settings renders the real catalog (no text mock): a mis-nested key shows as its raw path, which this test reads.
const probe = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
      params: {
        id: 'settings-machine',
        serverId: 'srv_machine_settings',
        tab: 'settings',
      },
    }).module,
);
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({
      width: 1440,
      height: 1000,
      scale: 1,
      fontScale: 1,
    }),
    Dimensions: {
      get: () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }),
      addEventListener: () => ({ remove: () => {} }),
    },
  }),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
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
await import('@/sync/ops/actions/defaultActionExecutor');
const { MachinePageScreen } = await import('./MachinePageScreen');
const { storage } = await import('@/sync/domains/state/storageStore');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { PresentedDetailNavigationProvider } =
  await import('@/components/appShell/rightSidebar/usePresentedDetailNavigation');
const { prepareSessionDraftPersistenceStorage } =
  await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { t } = await import('@/text');

beforeEach(() => {
  installReactDomPortalBoundaryForTests();
});
afterEach(() => {
  standardCleanup();
  vi.restoreAllMocks();
  probe.rpc.mockReset();
});

async function mountSettings() {
  const serverId = 'srv_machine_settings';
  await prepareSessionDraftPersistenceStorage();
  const machine = createHydratedPlainMachineFixture({
    id: 'settings-machine',
    accountId: 'account-a',
    machine: { active: true, activeAt: Date.now(), isShared: false },
  });
  const row = createPlainMachineRowFixture({
    id: machine.id,
    accountId: 'account-a',
    machine,
  });
  const connection = await restoreServerAccountForTest({
    serverUrl: 'https://machine-settings.example.test',
    serverIdentityId: serverId,
    request: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption')
        return Response.json({ mode: 'plain', updatedAt: 1 });
      if (path === '/v1/account/encryption/currentness')
        return Response.json(createPlainAccountEncryptionCurrentnessFixture());
      if (path === '/v1/machines') return Response.json([row]);
      if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
        const input = MachineReadBatchRequestV1Schema.parse(
          JSON.parse(String(init.body)),
        );
        return createMachineReadBatchResponseFixture(input, (id) =>
          id === machine.id ? row : null,
        );
      }
      return (
        createEmptyAccountBootstrapHttpResponse(path, init) ??
        Response.json({}, { status: 404 })
      );
    },
  });
  onTestFinished(() => connection.dispose());
  storage.setState({ isDataReady: true, isSessionDraftsReady: true });
  await publishMachineInventoryForTest(
    { serverId: connection.serverId, accountId: 'account-a' },
    [machine],
  );
  probe.rpc.mockImplementation(() => new Promise(() => {}));
  const screen = await renderScreen(
    <AuthProvider initialCredentials={connection.credentials}>
      <PresentedDetailNavigationProvider>
        <MachinePageScreen />
      </PresentedDetailNavigationProvider>
    </AuthProvider>,
  );
  onTestFinished(() => screen.unmount());
  await act(async () => {});
  return screen;
}

it('Settings (b5) says every setting in words, never a raw copy key', async () => {
  const screen = await mountSettings();
  expect(screen.findByTestId('machine-page-tab-body.settings')).not.toBeNull();
  const text = screen.getTextContent();
  // The Alerts card's description (a key that was nested under `row`) reads as words.
  expect(text).toContain(t('machineVitals.alerts.card.off'));
  expect(text).not.toMatch(/\bmachine[A-Za-z]*\.[A-Za-z]+\.[A-Za-z.]+/);
});

it('Settings → This machine offers Remove beside Rename (lab b5: Rename · Replace · Remove)', async () => {
  const screen = await mountSettings();
  const remove = screen.findByTestId('machine-settings-remove');
  expect(remove).not.toBeNull();
  expect(screen.getTextContent()).toContain(t('machineDetailPage.settingsTab.removeTitle'));
  expect(screen.findByTestId('machine-settings-rename')).not.toBeNull();
});

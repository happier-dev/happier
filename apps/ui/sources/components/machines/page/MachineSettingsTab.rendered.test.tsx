// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createHydratedPlainMachineFixture,
  createMachineMetadataFixture,
  createMachineReadBatchResponseFixture,
  createPlainMachineRowFixture,
  createPlainSharedMachineRowFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountSettingsHttpBoundary } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { MachineReadBatchRequestV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import {
  installDisconnectedServerSocketBoundary,
  restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';

// Settings renders the real catalog (no text mock): a mis-nested key shows as its raw path, which this test reads.
const probe = vi.hoisted(() => ({ rpc: vi.fn(), push: vi.fn(), page: undefined as string | undefined }));
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
      params: () => ({
        id: 'settings-machine',
        serverId: 'srv_machine_settings',
        tab: 'settings',
        page: probe.page,
      }),
      router: { push: probe.push },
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
const { MachineSubPageScreen } = await import('./MachineSubPageScreen');
const { Item } = await import('@/components/ui/lists/Item');
const { storage } = await import('@/sync/domains/state/storageStore');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { PresentedDetailNavigationProvider } =
  await import('@/components/appShell/rightSidebar/usePresentedDetailNavigation');
const { prepareSessionDraftPersistenceStorage } =
  await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { t } = await import('@/text');
const { Modal } = await import('@/modal');
const { PolicyValueSelect } = await import('@/components/machines/policy/PolicyValueSelect');
const { SettingCard } = await import('@/components/ui/lists/SettingCard');
const { MACHINE_TERMINAL_HOSTS } = await import('@happier-dev/protocol/actions/settings/accountSettingBindings');
const { prefetchMachineCapabilities } = await import('@/hooks/server/useMachineCapabilitiesCache');
const { buildMachineTerminalCapabilitiesRequest } = await import('@/capabilities/requests');

beforeEach(() => {
  installReactDomPortalBoundaryForTests();
});
afterEach(() => {
  standardCleanup();
  vi.restoreAllMocks();
  probe.rpc.mockReset();
  probe.push.mockReset();
  probe.page = undefined;
});

async function mountSettings(options: Readonly<{ metadata?: Parameters<typeof createMachineMetadataFixture>[0]; shared?: boolean; sharedRole?: 'use' | 'manage'; madeByHome?: boolean; pools?: boolean }> = {}) {
  const serverId = 'srv_machine_settings';
  await prepareSessionDraftPersistenceStorage();
  const custodianAccountId = options.shared ? 'other-account' : 'account-a';
  const machine = createHydratedPlainMachineFixture({
    id: 'settings-machine',
    accountId: custodianAccountId,
    machine: { active: true, activeAt: Date.now(), isShared: options.shared === true,
      ...(options.madeByHome ? { managedMachineRef: { homeId: serverId, managedId: 'managed-1' } } : {}),
      ...(options.metadata ? { metadata: createMachineMetadataFixture(options.metadata) } : {}) },
  });
  const row = options.shared
    ? createPlainSharedMachineRowFixture({ id: machine.id, custodianAccountId, role: options.sharedRole ?? 'manage', machine })
    : createPlainMachineRowFixture({ id: machine.id, accountId: custodianAccountId, machine });
  // The Account's settings server: choosing a terminal is a real `settings.set` write against it.
  const settingsHttp = createAccountSettingsHttpBoundary({
    serverUrl: 'https://machine-settings.example.test',
    initialAccounts: [],
  });
  const connection = await restoreServerAccountForTest({
    serverUrl: 'https://machine-settings.example.test',
    serverIdentityId: serverId,
    accountId: 'account-a',
    request: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption')
        return Response.json({ mode: 'plain', updatedAt: 1 });
      if (path === '/v1/account/encryption/currentness')
        return Response.json(createPlainAccountEncryptionCurrentnessFixture());
      if (path === '/v1/features' || path === '/v1/features/authenticated')
        return Response.json(createRootLayoutFeaturesResponse({ features: { browser: { enabled: true }, ...(options.pools ? { machines: { enabled: true, pools: { enabled: true } } } : {}) },
          ...(options.madeByHome ? { capabilities: { serverRelease: { version: '0.3.0' }, guestCli: {
            source: 'home-payload', line: '0.3', channel: 'publicdev',
            payloads: [{ target: { os: 'linux', arch: 'x64' }, sha256: 'a'.repeat(64), url: '/v1/runtime/guest-cli/payloads/a' }],
          } } } : {}) }));
      const settingsResponse = settingsHttp.handle(url, init);
      if (settingsResponse) return settingsResponse;
      if (path === '/v1/machines') return Response.json([row]);
      if (path === '/v1/machines/settings-machine/access') return Response.json({
        machineId: machine.id, custodian: row.access?.custodian,
        access: row.access,
        canManage: true, ownDirectGrant: false, ownAccessSources: [],
        grants: [{ machineId: machine.id, principal: { kind: 'account', accountId: 'bob' }, level: 'view',
          display: { name: 'Bob' }, readiness: 'ready', audience: [], removal: { losesAccessAccountIds: [] } }],
      });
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
    [{ ...machine, access: row.access }, createHydratedPlainMachineFixture({ id: "owned-candidate", accountId: "account-a", machine: { isShared: false } })],
  );
  probe.rpc.mockImplementation(() => new Promise(() => {}));
  const withMachineProviders = (child: React.ReactElement) => (
    <AuthProvider initialCredentials={connection.credentials}>
      <PresentedDetailNavigationProvider>{child}</PresentedDetailNavigationProvider>
    </AuthProvider>
  );
  const screen = await renderScreen(withMachineProviders(<MachinePageScreen />));
  onTestFinished(() => screen.unmount());
  await act(async () => {});
  return Object.assign(screen, {
    async openDetailsPage() {
      await screen.pressByTestIdAsync('machine-settings-details');
      const href = new URL(probe.push.mock.calls.at(-1)![0], 'https://app.example.test');
      expect(href.pathname).toBe('/settings/machines/settings-machine/details');
      probe.page = 'details';
      await screen.update(withMachineProviders(<MachineSubPageScreen />));
    },
    async openTerminalPage() {
      await screen.pressByTestIdAsync('machine-settings-terminal-details');
      const href = new URL(probe.push.mock.calls.at(-1)![0], 'https://app.example.test');
      expect(href.pathname).toBe('/settings/machines/settings-machine/terminal');
      probe.page = href.pathname.split('/').at(-1);
      await screen.update(withMachineProviders(<MachineSubPageScreen />));
    },
  });
}

it('Settings (b5) says every setting in words, never a raw copy key', async () => {
  const screen = await mountSettings();
  expect(screen.findByTestId('machine-page-tab-body.settings')).not.toBeNull();
  const text = screen.getTextContent();
  // The Alerts card's description (a key that was nested under `row`) reads as words.
  expect(text).toContain(t('machineVitals.alerts.card.off'));
  expect(text).not.toMatch(/\bmachine[A-Za-z]*\.[A-Za-z]+\.[A-Za-z.]+/);
});

it('Settings Share says who the authoritative grants share an owned machine with, in words (R4-23)', async () => {
  const screen = await mountSettings();
  await vi.waitFor(() => expect(screen.findAllByType(SettingCard)
    .find(card => card.props.testID === 'machine-settings-share')?.props.value)
    .toBe(t('machineDetailPage.summaries.sharedWithCount', { count: 1 })));
});

it('Settings leads to the browser on this Machine, without asking the Machine anything for its row', async () => {
  const screen = await mountSettings();
  await vi.waitFor(() => expect(screen.findByTestId('machine-settings-browser')).not.toBeNull());
  expect(screen.findAllByType(SettingCard).find(card => card.props.testID === 'machine-settings-browser')?.props.value).toBeUndefined();
  await screen.pressByTestIdAsync('machine-settings-browser');
  expect(new URL(probe.push.mock.calls.at(-1)![0], 'https://app.example.test').pathname).toBe('/settings/machines/settings-machine/browser');
  expect(JSON.stringify(probe.rpc.mock.calls)).not.toContain('browser.bridge');
});

it('Settings offers no browser on a Machine somebody else shares: only its owner’s browser connects there', async () => {
  const screen = await mountSettings({ shared: true });
  await vi.waitFor(() => expect(screen.findByTestId('machine-settings-details')).not.toBeNull());
  expect(screen.findByTestId('machine-settings-browser')).toBeNull();
});

it.each(['use', 'manage'] as const)('offers Rename and Replace in Settings according to the shared Machine role: %s', async role => {
  const screen = await mountSettings({ shared: true, sharedRole: role });
  const expected = role === 'manage';
  await vi.waitFor(() => expect(screen.findByTestId('machine-settings-details')).not.toBeNull());
  expect.soft(Boolean(screen.findByTestId('machine-settings-rename'))).toBe(expected);
  expect(Boolean(screen.findByTestId('machine-replacement-repair-open'))).toBe(expected);
});

function updatesLabel(screen: Awaited<ReturnType<typeof mountSettings>>): unknown {
  const card = screen.findAllByType(SettingCard).find(node => node.props.testID === 'machine-settings-updates');
  return (card?.props.control as React.ReactElement<{ label?: string }> | undefined)?.props.label;
}

const cliUpdate = (currentVersion: string, latestVersion: string | null) => ({
  currentVersion, latestVersion, channel: 'stable' as const, installSource: 'managed' as const,
  updateCommand: null, canUpdateRemotely: true, lastUpdate: null,
});

it.each(['0.2.26', '0.3.0'])('Settings › Updates does not call a stored newest version %s proof that nothing newer exists', async (latest) => {
  const screen = await mountSettings({ metadata: { cliUpdate: cliUpdate('0.3.0', latest) } });
  expect(updatesLabel(screen)).toBe(t('updates.summary.unchecked'));
});

it('Settings › Updates says up to date only once a release was checked', async () => {
  const screen = await mountSettings({ metadata: { cliUpdate: cliUpdate('0.3.0', null) } });
  expect(updatesLabel(screen)).toBe(t('updates.summary.notCheckedYet'));
});

it.each([
  ['the same', '0.3.0', 'a', () => t('machineDetailPage.settingsTab.upToDate')],
  ['an older', '0.2.9', 'b', () => t('machineDetailPage.settingsTab.updateAvailable', { version: '0.3.0' })],
] as const)('Settings › Updates compares a computer its Home made with that Home: %s Happier', async (_name, version, build, label) => {
  const screen = await mountSettings({ madeByHome: true, metadata: {
    platform: 'linux', arch: 'x64', happyCliVersion: version,
    happyLibDir: `/root/.happier/cli-dev/versions/local-${build.repeat(64)}`, cliUpdate: cliUpdate(version, null),
  } });
  await vi.waitFor(() => expect(updatesLabel(screen)).toBe(label()));
});

it('Settings › Updates offers a strictly newer release on the Machine channel', async () => {
  const screen = await mountSettings({ metadata: { cliUpdate: cliUpdate('0.3.0', '0.3.1') } });
  expect(updatesLabel(screen)).toBe(t('machineDetailPage.settingsTab.updateAvailable', { version: '0.3.1' }));
});

it.each([false, true])('offers Remove on Settings and Details only to the owner (shared: %s)', async shared => {
  const screen = await mountSettings({ shared });
  // Manage is still available to the recipient. This distinguishes a shared manager from a Use viewer.
  expect(screen.findByTestId('machine-settings-rename')).not.toBeNull();
  const settingsOffersRemove = screen.findByTestId('machine-settings-remove') !== null;

  await screen.openDetailsPage();
  await vi.waitFor(() => expect(screen.findByTestId('machine-sub-page-header-details')).not.toBeNull());
  const detailsOffersRemove = screen.findByTestId('machine-detail-remove') !== null;

  expect({ settingsOffersRemove, detailsOffersRemove }).toEqual({
    settingsOffersRemove: !shared,
    detailsOffersRemove: !shared,
  });
});

it('Settings ends with This machine: Ask an agent comes before it, so Remove is the last thing on the tab (R4-25)', async () => {
  const screen = await mountSettings();
  const text = screen.getTextContent();
  const ask = text.indexOf(t('machineResources.ask.title'));
  expect(ask).toBeGreaterThan(-1);
  expect(text.indexOf(t('machineDetailPage.thisMachineTitle'))).toBeGreaterThan(ask);
  expect(text.lastIndexOf(t('machineResources.ask.title'))).toBe(ask);
});

function terminalSelect(screen: Awaited<ReturnType<typeof mountSettings>>) {
  const select = screen
    .findAllByType(PolicyValueSelect)
    .find((node) => node.props.testID === 'machine-settings-terminal-select');
  if (!select) throw new Error('Terminal select not rendered');
  return select;
}

it('Settings chooses the terminal in place (lab b5): a select that writes the keyed setting, not a row to the page', async () => {
  const screen = await mountSettings();
  expect(
    screen.findAllByType(SettingCard).find((card) => card.props.testID === 'machine-settings-terminal')?.props.onPress,
  ).toBeUndefined();
  const select = terminalSelect(screen);
  expect(select.props.choices.map((choice: { id: string }) => choice.id)).toEqual([...MACHINE_TERMINAL_HOSTS]);
  await act(async () => {
    select.props.onSelect('zellij');
  });
  await vi.waitFor(() => expect(terminalSelect(screen).props.selectedId).toBe('zellij'));
  expect(terminalSelect(screen).props.value).toBe('Zellij');
  expect(storage.getState().settings.sessionTerminalHostByMachineId['settings-machine']).toBe('zellij');
  await screen.openTerminalPage();
  const override = screen.findAllByType(Item).find(item => item.props.title === t('machine.tmux.overrideTitle'));
  expect(override?.props.onPress).toBeTypeOf('function');
  await act(async () => override?.props.onPress());
  await vi.waitFor(() => expect(storage.getState().settings.sessionTerminalHostByMachineId['settings-machine']).toBeUndefined());
  expect(screen.findByTestId('machine-terminal-effective-host')).not.toBeNull();
});

it('Settings opens the Terminal page for Windows launch options when running directly', async () => {
  const screen = await mountSettings({ metadata: { platform: 'win32' } });
  expect(terminalSelect(screen).props.value).toBe(t('machineDetailPage.settingsTab.directly'));
  await screen.openTerminalPage();
  expect(screen.getTextContent()).toContain(t('machine.windows.remoteSessionModeOverrideTitle'));
});

it('Settings offers no terminal host where Separate users is on, and says so', async () => {
  const screen = await mountSettings({ metadata: { platform: 'linux', agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' } } });
  const card = screen.findAllByType(SettingCard).find((node) => node.props.testID === 'machine-settings-terminal');
  expect(card?.props.control).toBeUndefined();
  expect(card?.props.value).toBe(t('machineDetailPage.settingsTab.directly'));
  expect(screen.getTextContent()).toContain(t('machineDetailPage.settingsTab.directlySeparateUsers'));
});

it('Settings says why tmux cannot be chosen once the Terminal page has found it missing, and does not write it', async () => {
  const screen = await mountSettings();
  probe.rpc.mockResolvedValue({
    protocolVersion: 1,
    results: { 'tool.tmux': { ok: true, checkedAt: 1, data: { available: false } } },
  });
  await act(async () => {
    await prefetchMachineCapabilities({
      machineId: 'settings-machine',
      serverId: 'srv_machine_settings',
      cacheKeySalt: 0,
      request: buildMachineTerminalCapabilitiesRequest('linux'),
    });
  });
  const select = terminalSelect(screen);
  const tmux = select.props.choices.find((choice: { id: string }) => choice.id === 'tmux');
  expect(tmux?.subtitle).toBe(t('machine.tmux.notDetectedSubtitle'));
  await act(async () => {
    select.props.onSelect('tmux');
  });
  expect(Modal.alert).toHaveBeenCalledWith(t('common.error'), t('machine.tmux.notDetectedMessage'));
  expect(terminalSelect(screen).props.selectedId).not.toBe('tmux');
});

it('Settings saves from which CPU use pool work goes elsewhere, and says it only on a Home with machine pools', async () => {
  const field = 'machine-busy-limits-maximumCpuBusyPercent.field';
  const without = await mountSettings();
  await vi.waitFor(() => expect(without.findByTestId('machine-settings-browser')).not.toBeNull());
  expect(without.findByTestId('machine-busy-limits')).toBeNull();
  await without.unmount();

  // The App keeps a Home's feature answer; the same Home now answers with pools.
  resetServerFeaturesClientForTests();
  const screen = await mountSettings({ pools: true, metadata: { happyCliVersion: '0.3.0' } });
  await vi.waitFor(() => expect(screen.findByTestId('machine-busy-limits')).not.toBeNull());
  await vi.waitFor(() => expect(screen.findByTestId(field)).not.toBeNull());
  expect(screen.findByTestId(field)?.props.value).toBe('90');
  probe.rpc.mockClear();
  await act(async () => { screen.changeTextByTestId(field, '75'); });
  await act(async () => { screen.findByTestId(field)?.props.onBlur(); });
  await vi.waitFor(() => expect(JSON.stringify(probe.rpc.mock.calls)).toContain('{"capacity":{"maximumCpuBusyPercent":75}}'));
});

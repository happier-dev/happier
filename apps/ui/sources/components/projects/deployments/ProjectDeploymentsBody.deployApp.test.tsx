import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { AccountNoticeInvestigationBoundary } from '@/hooks/inbox/AccountNoticeInvestigationProvider';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { ProjectDeploymentsView } = await import('./ProjectDeploymentsBody');
const { createDeploymentReadControllerV1 } = await import('@happier-dev/deployments');
const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { storage } = await import('@/sync/domains/state/storageStore');
const { createDeploymentActions } = await import('./deploymentActions');
const { Modal } = await import('@/modal');

afterEach(async () => { standardCleanup(); await homes.reset(); routerMock.resetParams(); });

describe("a Project's Deployments tab with nothing deployed", () => {
  it("leads with Deploy an app, opening the one dialog with this Project's code chosen, never the draft (journey-deploy proj)", async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://project-deploy-app.test', accountId: 'alice', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const controller = createDeploymentReadControllerV1({ scope: { ...account.accountLifetime.scope, projectSourceId: 'source-app' },
      transport: createDeploymentReadTransport(account.accountLifetime) });
    try {
      const { ProjectSourcesReadOutputV1Schema } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: ProjectSourcesReadOutputV1Schema.parse({ ok: true, canManage: true,
        source: { id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [], createdByAccountId: 'alice' } }) });
      homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
      const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
      const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
      primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: {} }) } });
      storage.getState().applySettingsLocal({ featureToggles: { ...storage.getState().settings.featureToggles, deployments: true } });
      const screen = await renderScreen(<ProjectDeploymentsView lifetime={account.accountLifetime} sourceId="source-app"
        controller={controller} demand={{ mounted: true, visible: true, focused: true }} accountId="alice" serverId={serverId}
        actions={createDeploymentActions(account.accountLifetime, 'source-app')} />);
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.empty.deployApp'), node => node !== null);
      vi.mocked(Modal.show).mockClear();
      routerMock.spies.push.mockClear();
      await screen.pressByTestIdAsync('project-deployments.empty.deployApp');
      expect(vi.mocked(Modal.show).mock.calls.map(([config]) => {
        const shown = config as { chrome?: { testID?: string }; props?: { projectSourceId?: string | null } };
        return { dialog: shown.chrome?.testID, projectSourceId: shown.props?.projectSourceId };
      })).toEqual([{ dialog: 'newApp.dialog', projectSourceId: 'source-app' }]);
      expect(routerMock.spies.push).not.toHaveBeenCalled();
      expect(screen.findByTestId('project-deployments.draft')).toBeNull();
      await screen.unmount();
    } finally { standardCleanup(); controller.retire(); account.dispose(); storage.setState(previous); }
  });
});

it('keeps an addressed Environment open and restores its Deploy action when the switch is enabled again', async () => {
  const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://project-deploy-app.test', accountId: 'alice', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const scope = { ...account.accountLifetime.scope, projectSourceId: 'source-app' };
  const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
  const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
  const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
  const fixture = createDeploymentEnvironmentDetailV1();
  const detail = { ...fixture, environment: { ...fixture.environment, serverId: scope.serverId, projectSourceId: 'source-app' } };
  const controller = createDeploymentReadControllerV1({ scope, transport: {
    listEnvironments: async () => ({ ok: true, value: { items: [{ environment: detail.environment, title: 'Production' }], nextCursor: null } }),
    readEnvironment: async () => ({ ok: true, value: detail }),
    readReceipt: async () => ({ ok: false, failure: { code: 'not_demanded', retryable: false } }),
    listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
  } });
  const previous = storage.getState();
  const setEnabled = async (enabled: boolean) => {
    await act(async () => storage.getState().applySettingsLocal({
      featureToggles: { ...previous.settings.featureToggles, deployments: enabled },
    }));
  };
  try {
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
      features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: {} }) } });
    routerMock.module.router.setParams({ deploymentEnvironment: detail.environment.id });
    await setEnabled(true);
    const screen = await renderScreen(<AccountNoticeInvestigationBoundary><ProjectDeploymentsView lifetime={account.accountLifetime} sourceId="source-app"
      controller={controller} demand={{ mounted: true, visible: true, focused: true }} accountId="alice" serverId={serverId}
      actions={createDeploymentActions(account.accountLifetime, 'source-app')} /></AccountNoticeInvestigationBoundary>);
    try {
      const deploy = 'project-deployments.environment.deploy';
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId(deploy), node => node !== null);
      await setEnabled(false);
      expect(screen.findByTestId('project-deployments.environment.header')).not.toBeNull();
      expect(screen.findByTestId(deploy)).toBeNull();
      await setEnabled(true);
      expect(screen.findByTestId(deploy)).not.toBeNull();
    } finally { await screen.unmount(); }
  } finally { standardCleanup(); controller.retire(); account.dispose(); storage.setState(previous); }
});

it('keeps shell discovery while the disabled Account has an existing deployment', async () => {
  const { Text } = await import('react-native');
  const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
  const { useCompactAppDestinations } = await import('@/components/appShell/destinations/useCompactAppDestinations');
  const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
  const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://project-deploy-app.test', accountId: 'alice', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  function ShellDestinations() {
    const destinations = useCompactAppDestinations();
    return destinations.some(destination => destination.id === 'deployments') ? <Text testID="deployments-destination" /> : null;
  }
  try {
    homes.answer(serverId, 'GET /v1/deployments/environments', { select: (_input, request) => ({
      body: { ok: true, items: [], nextCursor: null,
        ...(new URL(request.url).searchParams.get('projection') === 'activity'
          ? { activity: { running: false, failed: false, environmentCount: 1 } } : {}) },
    }) });
    storage.getState().applySettingsLocal({ featureToggles: { ...previous.settings.featureToggles, deployments: false } });
    const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={{
      pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, accountLifetime: account.accountLifetime,
      phase: 'current', interactionEnabled: true, serverId, machineId: null, platform: 'web',
      clientExecutableActivation: { status: 'ready' }, reloadConnectedAccountProjection() {}, reloadClientExecutables() {},
    }}><ShellDestinations /></AppShellPluginUiProjectionValueProvider>);
    try {
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('deployments-destination'), node => node !== null);
    } finally { await screen.unmount(); }
  } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
});

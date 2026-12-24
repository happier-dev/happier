import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/PageHeader');
const { DeploymentEnvironmentDetail } = await import('./DeploymentEnvironmentDetail');
const { DeploymentReceiptDetail } = await import('./DeploymentReceiptDetail');
const { AccountNoticeInvestigationBoundary } = await import('@/hooks/inbox/AccountNoticeInvestigationProvider');

// The navigator is the boundary: it draws what a page publishes for the phone's bar.
const navigation = { setOptions: vi.fn<(options: { headerRight?: () => React.ReactElement }) => void>() };
beforeEach(() => {
  navigation.setOptions.mockReset();
  (router.state as { navigation: unknown }).navigation = navigation;
});
afterEach(standardCleanup);

const scope = { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' };
const demand = { mounted: true, visible: true, focused: true };
const review = { pendingId: null, request: () => {}, open: () => {} };

it.each(['environment', 'receipt'] as const)('lists the %s page operations directly in the phone bar menu', async (page) => {
  const detail = createDeploymentEnvironmentDetailV1();
  const receipt = createDeploymentReceiptDetailV1();
  const controller = createDeploymentReadControllerV1({ scope, transport: {
    listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
    readEnvironment: async () => ({ ok: true, value: detail }),
    listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
    readReceipt: async () => ({ ok: true, value: receipt }),
  } });
  const shared = { controller, environmentId: detail.environment.id, demand, accountId: scope.accountId,
    serverId: scope.serverId, phone: true, deploy: null, review, onOpenReceipt: () => {} };
  await renderScreen(<NavigationTitleChromeProvider showsTitle><AccountNoticeInvestigationBoundary>
    {page === 'environment' ? <DeploymentEnvironmentDetail {...shared} />
      : <DeploymentReceiptDetail {...shared} deploymentId={receipt.deployment.id} environmentName="Staging" readLogs={null}
          onBack={() => {}} rollback={null} cancel={null} linkPath="/projects/source-app/deployments/env/receipts/dep-1" />}
  </AccountNoticeInvestigationBoundary></NavigationTitleChromeProvider>);
  const headerRight = await vi.waitFor(() => {
    const found = navigation.setOptions.mock.calls.map(([options]) => options.headerRight).filter(Boolean).at(-1);
    if (!found) throw new Error('The page published no bar menu');
    return found;
  });
  const bar = await renderScreen(headerRight());
  await bar.pressByTestIdAsync('page-header-actions.trigger');
  await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
  expect(bar.findByTestId(`project-deployments.${page}.menu`)).toBeNull();
  expect(bar.findByTestId(page === 'environment'
    ? 'project-deployments.environment.menu.settings' : 'project-deployments.receipt.menu.copy')).not.toBeNull();
});

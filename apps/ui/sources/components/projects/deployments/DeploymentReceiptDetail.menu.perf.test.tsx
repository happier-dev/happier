import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
  machineRpcWithServerScope: vi.fn(async () => {
    throw new Error('controller_unavailable');
  }),
}));

const { PageHeaderMenu } = await import('@/components/ui/layout/PageHeaderEntityParts');
const pageBackControlModule = await import('@/components/ui/layout/usePageBackControl');
const { DeploymentReceiptDetail } = await import('./DeploymentReceiptDetail');
const { AccountNoticeInvestigationBoundary } = await import('@/hooks/inbox/AccountNoticeInvestigationProvider');

afterEach(standardCleanup);

const scope = {
  serverId: 'home',
  accountId: 'account-owner',
  projectSourceId: 'source-app',
};

describe('DeploymentReceiptDetail header menu render isolation (Item 5)', () => {
  it('does not re-render DeploymentReceiptDetail when toggling the header menu and keeps PageHeaderMenu actions stable', async () => {
    const receiptHeader = createDeploymentReceiptHeaderV1({ state: 'succeeded' });
    const receipt = createDeploymentReceiptDetailV1({
      deployment: { ...receiptHeader, contentArtifactId: receiptHeader.contentArtifactId ?? 'artifact-receipt' },
    });
    const detail = createDeploymentEnvironmentDetailV1();
    const controller = createDeploymentReadControllerV1({
      scope,
      transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: async () => ({ ok: true, value: detail }),
        listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        readReceipt: async () => ({ ok: true, value: receipt }),
      },
    });

    const backControlSpy = vi.spyOn(pageBackControlModule, 'usePageBackControl');
    let triggerParentRerender!: () => void;
    const onBack = () => {};
    const onOpenReceipt = () => {};
    const demand = { mounted: true, visible: true, focused: true };
    const review = { pendingId: null, request: () => {}, open: () => {} };

    function Harness() {
      const [, setTick] = React.useState(0);
      triggerParentRerender = () => setTick(n => n + 1);
      return (
        <AccountNoticeInvestigationBoundary>
          <DeploymentReceiptDetail
            controller={controller}
            environmentId={detail.environment.id}
            deploymentId={receipt.deployment.id}
            environmentName="Staging"
            demand={demand}
            accountId={scope.accountId}
            serverId={scope.serverId}
            readLogs={null}
            onBack={onBack}
            rollback={null}
            cancel={null}
            deploy={null}
            phone={false}
            onOpenReceipt={onOpenReceipt}
            review={review}
            linkPath="/projects/source-app/deployments/env/receipts/dep-1"
          />
        </AccountNoticeInvestigationBoundary>
      );
    }

    const screen = await renderScreen(<Harness />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('project-deployments.receipt.menu')).not.toBeNull());

      const menuBefore = screen.findAllByType(PageHeaderMenu)[0]!;
      const actionsBefore = menuBefore.props.actions;
      const rendersBeforeToggle = backControlSpy.mock.calls.length;

      // Toggle menu open and closed via PageHeaderMenu's onOpenChange
      await act(async () => {
        menuBefore.props.onOpenChange?.(true);
      });
      await act(async () => {
        menuBefore.props.onOpenChange?.(false);
      });

      expect(
        backControlSpy.mock.calls.length - rendersBeforeToggle,
        'toggling the receipt header menu must not re-render DeploymentReceiptDetail',
      ).toBe(0);

      // Unrelated parent re-render should keep PageHeaderMenu actions reference stable
      await act(async () => {
        triggerParentRerender();
      });
      const menuAfter = screen.findAllByType(PageHeaderMenu)[0]!;
      expect(
        menuAfter.props.actions,
        'PageHeaderMenu actions array must be memoized across unrelated renders',
      ).toBe(actionsBefore);
    } finally {
      await screen.unmount();
    }
  });
});

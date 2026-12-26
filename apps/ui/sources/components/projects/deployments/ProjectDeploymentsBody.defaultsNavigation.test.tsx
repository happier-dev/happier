import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { AccountNoticeInvestigationBoundary } from '@/hooks/inbox/AccountNoticeInvestigationProvider';
import {
  readDeploymentProposedServiceEditDraft,
  storeDeploymentProposedServiceEditDraft,
} from './deploymentNavigation';

const viewport = vi.hoisted(() => ({
  width: 1440,
  height: 900,
  scale: 1,
  fontScale: 1,
}));
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    useWindowDimensions: () => viewport,
    Dimensions: { get: () => viewport },
  });
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
const router = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({ params: { deploymentSettings: 'defaults' } });
});
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ renderCustomModals: true }).module;
});
afterEach(standardCleanup);
const { ProjectDeploymentsView } = await import('./ProjectDeploymentsBody');

describe('Project deployment defaults navigation', () => {
  it("opens an Environment where its Automations live, scrolled to them (WAVE-REVIEW F8, D16)", async () => {
    const detail = createDeploymentEnvironmentDetailV1();
    const scope = {
      serverId: 'home',
      accountId: 'account-owner',
      projectSourceId: 'source-app',
    };
    // The deployment transport is the network/content boundary; route, page and controller logic stay real.
    const controller = createDeploymentReadControllerV1({
      scope,
      transport: {
        listEnvironments: async () => ({
          ok: true,
          value: {
            items: [{ environment: detail.environment, title: 'Storefront' }],
            nextCursor: null,
          },
        }),
        readEnvironment: async () => ({ ok: true, value: detail }),
        listHistory: async () => ({
          ok: true,
          value: { ok: true, items: [], nextCursor: null },
        }),
        readReceipt: async () => ({
          ok: true,
          value: createDeploymentReceiptDetailV1(),
        }),
      },
    });
    const lifetime = {
      scope,
      isCurrent: () => true,
      onRetire: () => ({ dispose() {} }),
    };
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <ProjectDeploymentsView
          controller={controller}
          demand={{ mounted: true, visible: true, focused: true }}
          lifetime={lifetime}
          serverId={scope.serverId}
          accountId={scope.accountId}
          sourceId={scope.projectSourceId}
        />
      </AccountNoticeInvestigationBoundary>,
    );
    try {
      const row = `project-deployment-defaults.triggers.${detail.environment.id}`;
      await vi.waitFor(() => expect(screen.findByTestId(row)).not.toBeNull());
      await screen.pressByTestIdAsync(row);
      const params = Object.assign(
        {},
        ...router.spies.setParams.mock.calls.map(([next]) => next),
      ) as Record<string, unknown>;
      expect(params).toMatchObject({
        deploymentEnvironment: detail.environment.id,
        deploymentTab: undefined,
        deploymentSection: 'automations',
      });
      // The Automations close the Overview (dEnvOv KEEP), so the link opens the Overview, not Settings.
      await vi.waitFor(() =>
        expect(
          screen.findByTestId('project-deployments.environment.overview.previewsSection'),
        ).not.toBeNull(),
      );
      expect(screen.findByTestId('project-deployments.environment.settings.lead')).toBeNull();
    } finally {
      await screen.unmount();
      controller.retire();
      router.resetParams();
    }
  });

  it('consumes a pending proposed service edit draft when switching to a different Environment', async () => {
    const detailA = createDeploymentEnvironmentDetailV1();
    const detailB = createDeploymentEnvironmentDetailV1({
      environment: { ...detailA.environment, id: 'env-other-b' },
      content: { ...detailA.content, name: 'Staging' },
    });
    const scope = {
      serverId: 'home',
      accountId: 'account-owner',
      projectSourceId: 'source-app',
    };
    const draftId = storeDeploymentProposedServiceEditDraft({
      serverId: scope.serverId,
      environmentId: detailA.environment.id,
      proposedServiceEdit: {
        expectedRevision: detailA.environment.revision,
        edit: {
          service: 'database',
          change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] },
        },
        redeploy: true,
      },
    });
    router.spies.setParams({
      deploymentSettings: undefined,
      deploymentEnvironment: detailA.environment.id,
      deploymentServiceEditDraftId: draftId,
    });

    const controller = createDeploymentReadControllerV1({
      scope,
      transport: {
        listEnvironments: async () => ({
          ok: true,
          value: {
            items: [
              { environment: detailA.environment, title: 'Production' },
              { environment: detailB.environment, title: 'Staging' },
            ],
            nextCursor: null,
          },
        }),
        readEnvironment: async (_scope, environmentId) => ({
          ok: true,
          value: environmentId === detailB.environment.id ? detailB : detailA,
        }),
        listHistory: async () => ({
          ok: true,
          value: { ok: true, items: [], nextCursor: null },
        }),
        readReceipt: async () => ({
          ok: true,
          value: createDeploymentReceiptDetailV1(),
        }),
      },
    });
    const lifetime = {
      scope,
      isCurrent: () => true,
      onRetire: () => ({ dispose() {} }),
    };
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <ProjectDeploymentsView
          controller={controller}
          demand={{ mounted: true, visible: true, focused: true }}
          lifetime={lifetime}
          serverId={scope.serverId}
          accountId={scope.accountId}
          sourceId={scope.projectSourceId}
        />
      </AccountNoticeInvestigationBoundary>,
    );
    try {
      const otherRow = `project-deployments.rail.row.${detailB.environment.id}`;
      await vi.waitFor(() => expect(screen.findByTestId(otherRow)).not.toBeNull());
      expect(
        readDeploymentProposedServiceEditDraft({
          draftId,
          serverId: scope.serverId,
          environmentId: detailA.environment.id,
        }),
      ).not.toBeNull();

      await screen.pressByTestIdAsync(otherRow);

      expect(
        readDeploymentProposedServiceEditDraft({
          draftId,
          serverId: scope.serverId,
          environmentId: detailA.environment.id,
        }),
      ).toBeNull();
    } finally {
      await screen.unmount();
      controller.retire();
      router.resetParams();
    }
  });
});

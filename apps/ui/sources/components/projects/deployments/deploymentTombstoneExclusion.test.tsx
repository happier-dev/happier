import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { act, renderScreen as renderScreenWithoutAuth, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import {
  buildDeploymentAccountChangeV1,
  DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
  DeploymentActionOutputSchemasV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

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

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { AllDeploymentsView } = await import('./AllDeploymentsScreen');
const { ServicesColumnView } = await import('./ServicesColumn');
const { ProjectDeploymentsView } = await import('./ProjectDeploymentsBody');
const { useDeploymentProject, useServicesDeploymentInventory } = await import('./useDeploymentProject');
const { useDeploymentEnvironment } = await import('./useDeploymentReads');
const { createDeploymentActions } = await import('./deploymentActions');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { AccountNoticeInvestigationBoundary } = await import('@/hooks/inbox/AccountNoticeInvestigationProvider');

function renderScreen(body: React.ReactNode) {
  return renderScreenWithoutAuth(<AuthProvider initialCredentials={null}>{body}</AuthProvider>);
}

const shown = { mounted: true, visible: true, focused: true };

describe('deleted Environment tombstone exclusion', () => {
  beforeEach(() => homes.reset());
  afterEach(() => {
    routerMock.spies.push.mockClear();
    standardCleanup();
  });

  it('excludes a deleted Environment created by deployments.environments.delete from the sidebar, Environment list, and count while keeping the tombstone readable', async () => {
    const serverId = await homes.addHome({
      name: 'Tombstone Home',
      serverUrl: 'https://tombstone-home.test',
      accountId: 'alice',
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const liveA = createDeploymentEnvironmentHeaderV1({
      id: 'env-live-a',
      serverId,
      projectSourceId: 'project-a',
      contentArtifactId: 'artifact-live-a',
      owner: { kind: 'account', accountId: 'alice' },
    });
    const discarded = createDeploymentEnvironmentHeaderV1({
      id: 'env-discarded',
      serverId,
      projectSourceId: 'project-a',
      contentArtifactId: 'artifact-discarded',
      owner: { kind: 'account', accountId: 'alice' },
    });
    const liveB = createDeploymentEnvironmentHeaderV1({
      id: 'env-live-b',
      serverId,
      projectSourceId: 'project-b',
      contentArtifactId: 'artifact-live-b',
      owner: { kind: 'account', accountId: 'alice' },
    });
    const contentBody = JSON.stringify(createDeploymentEnvironmentDetailV1().content);
    await account.createArtifactDocument({
      artifactId: liveA.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
      body: contentBody,
    });
    await account.createArtifactDocument({
      artifactId: discarded.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Preview discard' },
      body: contentBody,
    });
    await account.createArtifactDocument({
      artifactId: liveB.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' },
      body: contentBody,
    });

    const records = new Map<string, DeploymentEnvironmentHeaderV1>([
      [liveA.id, liveA],
      [discarded.id, discarded],
      [liveB.id, liveB],
    ]);

    homes.answer(serverId, '/v1/deployments/environments', {
      select: (_body, request) => {
        const url = new URL(request.url);
        const includeDeleted = url.searchParams.get('includeDeleted') === 'true';
        const projectSourceId = url.searchParams.get('projectSourceId');
        const items = [...records.values()].filter(row =>
          (includeDeleted || row.deletedAtMs === undefined)
          && (projectSourceId === null || row.projectSourceId === projectSourceId),
        );
        return {
          body: {
            ok: true,
            items,
            projectSources: [
              { id: 'project-a', name: 'Alpha' },
              { id: 'project-b', name: 'Beta' },
            ],
            nextCursor: null,
          },
        };
      },
    });
    homes.answer(serverId, `GET /v1/deployments/environments/${discarded.id}`, {
      select: () => ({
        body: { ok: true, environment: records.get(discarded.id)!, targetLinks: [] },
      }),
    });
    homes.answer(serverId, `POST /v1/deployments/environments/${discarded.id}/delete`, {
      select: () => {
        const current = records.get(discarded.id)!;
        const tombstoned: DeploymentEnvironmentHeaderV1 = {
          ...current,
          revision: current.revision + 1,
          deletedAtMs: 1_700_000_000_000,
          updatedAtMs: 1_700_000_000_000,
        };
        records.set(discarded.id, tombstoned);
        return {
          body: DeploymentActionOutputSchemasV1['deployments.environments.delete'].parse({
            ok: true,
            environmentId: discarded.id,
            revision: tombstoned.revision,
            detached: true,
          }),
        };
      },
    });

    let latestTombstone: DeploymentEnvironmentHeaderV1 | null = null;
    function Harness() {
      const servicesRead = useServicesDeploymentInventory(account.accountLifetime, shown);
      const exactRead = useDeploymentEnvironment(servicesRead.controller, discarded.id, shown);
      latestTombstone = exactRead.snapshot.value?.environment ?? null;
      return (
        <>
          <AllDeploymentsView
            read={servicesRead}
            serverId={serverId}
            lifetime={account.accountLifetime}
            controller={servicesRead.controller}
            demand={shown}
          />
          <ServicesColumnView
            read={servicesRead}
            serverId={serverId}
            lifetime={account.accountLifetime}
            selection={{ kind: 'project', projectSourceId: 'project-a' }}
            controller={servicesRead.controller}
            create={null}
            pinnedEnvironmentIds={[]}
            onTogglePinned={() => {}}
            onNavigate={() => {}}
            grouping="project"
            onGroupingChange={() => {}}
          />
        </>
      );
    }

    const screen = await renderScreen(<Harness />);
    try {
      await act(async () => {
        await waitForTestEvent(
          screen.subscribe,
          () => screen.findByTestId(`all-deployments.row.${discarded.id}`),
          node => node !== null,
        );
      });
      expect(screen.findByTestId(`services-column:environment:${discarded.id}`)).not.toBeNull();
      expect(screen.getTextContent()).toContain('3 environments in 2 projects');

      const deleted = await createDeploymentActions(account.accountLifetime, discarded.projectSourceId).deleteEnvironment(
        {
          environmentId: discarded.id,
          expectedRevision: discarded.revision,
          requestKey: 'discard-tombstone',
          detachKeepRunning: true,
        },
        { confirmed: true },
      );
      expect(deleted).toMatchObject({ ok: true, environmentId: discarded.id });

      const change = buildDeploymentAccountChangeV1({
        projectSourceId: discarded.projectSourceId,
        environmentId: discarded.id,
        revision: discarded.revision + 1,
      });
      await act(async () => {
        await publishHomeAccountChange(serverId, [change.entityId], { changeKinds: ['account'] });
      });

      await vi.waitFor(() => {
        expect(latestTombstone?.deletedAtMs).toBe(1_700_000_000_000);
        expect(screen.findByTestId(`all-deployments.row.${discarded.id}`)).toBeNull();
      }, { timeout: 2000 });
      expect(screen.findByTestId(`services-column:environment:${discarded.id}`)).toBeNull();
      expect(screen.findByTestId(`all-deployments.row.${liveA.id}`)).not.toBeNull();
      expect(screen.findByTestId(`all-deployments.row.${liveB.id}`)).not.toBeNull();
      expect(screen.getTextContent()).toContain('2 environments in 2 projects');
      expect(screen.getTextContent()).not.toContain('3 environments in 2 projects');
    } finally {
      await screen.unmount();
      account.dispose();
    }
  });

  it('excludes a deleted Environment from the Project environments page and rail without showing a Removed group', async () => {
    const serverId = await homes.addHome({
      name: 'Project Tombstone Home',
      serverUrl: 'https://project-tombstone.test',
      accountId: 'alice',
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const discarded = createDeploymentEnvironmentHeaderV1({
      id: 'env-only-discarded',
      serverId,
      projectSourceId: 'project-only',
      contentArtifactId: 'artifact-only-discarded',
      owner: { kind: 'account', accountId: 'alice' },
    });
    await account.createArtifactDocument({
      artifactId: discarded.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Discarded' },
      body: JSON.stringify(createDeploymentEnvironmentDetailV1().content),
    });

    let current: DeploymentEnvironmentHeaderV1 = discarded;
    homes.answer(serverId, '/v1/deployments/environments', {
      select: (_body, request) => {
        const includeDeleted = new URL(request.url).searchParams.get('includeDeleted') === 'true';
        return {
          body: {
            ok: true,
            items: includeDeleted || current.deletedAtMs === undefined ? [current] : [],
            nextCursor: null,
          },
        };
      },
    });
    homes.answer(serverId, `GET /v1/deployments/environments/${discarded.id}`, {
      select: () => ({ body: { ok: true, environment: current, targetLinks: [] } }),
    });
    homes.answer(serverId, `POST /v1/deployments/environments/${discarded.id}/delete`, {
      select: () => {
        current = {
          ...current,
          revision: current.revision + 1,
          deletedAtMs: 1_700_000_000_000,
          updatedAtMs: 1_700_000_000_000,
        };
        return {
          body: DeploymentActionOutputSchemasV1['deployments.environments.delete'].parse({
            ok: true,
            environmentId: discarded.id,
            revision: current.revision,
            detached: true,
          }),
        };
      },
    });

    const deleted = await createDeploymentActions(account.accountLifetime, discarded.projectSourceId).deleteEnvironment(
      {
        environmentId: discarded.id,
        expectedRevision: discarded.revision,
        requestKey: 'discard-only-env',
        detachKeepRunning: true,
      },
      { confirmed: true },
    );
    expect(deleted).toMatchObject({ ok: true, environmentId: discarded.id });

    function ProjectHarness() {
      const { controller } = useDeploymentProject(account.accountLifetime, discarded.projectSourceId, shown);
      if (!controller) return null;
      return (
        <AccountNoticeInvestigationBoundary>
          <ProjectDeploymentsView
            controller={controller}
            demand={shown}
            lifetime={account.accountLifetime}
            serverId={serverId}
            accountId="alice"
            sourceId={discarded.projectSourceId}
          />
        </AccountNoticeInvestigationBoundary>
      );
    }

    const screen = await renderScreen(<ProjectHarness />);
    try {
      await vi.waitFor(() => {
        expect(screen.findByTestId('project-deployments.empty')).not.toBeNull();
      }, { timeout: 2000 });
      expect(screen.findByTestId('project-deployments.project.removed')).toBeNull();
      expect(screen.findByTestId(`project-deployments.project.removedRows.row.${discarded.id}`)).toBeNull();
      expect(screen.findByTestId(`project-deployments.project.environments.row.${discarded.id}`)).toBeNull();
    } finally {
      await screen.unmount();
      account.dispose();
    }
  });
});
